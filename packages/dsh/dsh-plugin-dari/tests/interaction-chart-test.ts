import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {check,resolve} from '@local/dari-core';
import {createDariTools,dariHost} from '@local/dari-model';
import {runService} from '../../../dari/src/service.ts';

// 只用普通稿件的本地表，经过真实的检查、执行、JSONL 服务和附件发布。
if(process.argv[2]==='--integration'){
 await runService(process.argv.slice(2),async()=>({options:{host:dariHost,contextContractId:'dari-context/v2'}}));
}else{
 const days=['2026-11-30','2026-12-01','2026-12-02','2026-12-03','2026-12-04'];
 const sites=['江州高新园区','滨江园区'];
 const cpu=[[57.3,61.5,59.2,72.4,84.18],[48.1,52.6,50.3,59.4,63.8]];
 const rows=days.flatMap((category,d)=>sites.map((series,s)=>({category,series,value:cpu[s][d]})));
 const data='data rows=table(['+rows.map(({category,series,value})=>
  `{day:LocalDate("${category}"),site:"${series}",cpu:Ratio(${value/100}),internal:"not-for-interaction"}`).join(',')+']);';
 const title='各站点 CPU 日均使用率';
 const line=`LineChart(data=rows,spec={title:"${title}",x:$.day,series:$.site,value:$.cpu})`;
 const draft=data+'answer tree! {Answer ['+line+']};';
 const run=(source:string)=>resolve(check(source,undefined,{host:dariHost}));
 const expected={id:'chart_1',title,unit:'%',rows};
 const result=run(draft);
 assert.deepEqual(result.interactionChart,expected);
 assert.equal(result.queries,0);
 assert.match(result.artifacts['chart_1.svg'],/dari-data/);
 assert.match(result.dataDocument,/84\.18/);
 const bar='BarChart(data=rows,spec={category:$.site,value:$.cpu})';
 const mixed=run(data+`report first=tree! {Report [${line}]};answer tree! {Answer [UseReport(ref=first),${bar},${line},${line}]};`);
 assert.deepEqual(mixed.interactionChart,{...expected,id:'chart_2'});
 assert.deepEqual(mixed.interactionCharts.map(c=>c.id),['chart_1','chart_2','chart_3']);
 assert.deepEqual(Object.keys(mixed.artifacts).sort(),['chart_1.svg','chart_2.svg','chart_3.svg','first.html']);
 assert.equal(run(data+`report first=tree! {Report [${line}]};answer tree! {Answer [UseReport(ref=first)]};`).interactionChart,undefined);
 const single='data rows=table([{x:"A",v:0},{x:"B",v:2}]);answer tree! {Answer [LineChart(data=rows,spec={x:$.x,value:$.v,value_label:"利用率"})]};';
 assert.deepEqual(run(single).interactionChart?.rows,[{category:'A',series:'利用率',value:0},{category:'B',series:'利用率',value:2}]);
 assert.equal(run(single.replace('x:"B"','x:"A"')).interactionChart,undefined);
 const time='data rows=table([{x:DateTimeUtc("2026-12-03T16:00:00Z"),v:3}]);answer tree! {Answer [LineChart(data=rows,spec={x:$.x,value:$.v,formats:{x:{time_zone:TimeZone("Asia/Shanghai"),date_style:DateStyle::Date}}})]};';
 assert.equal(run(time).interactionChart?.rows[0].category,'2026-12-04');
 const timed=(last:string)=>time.replace('v:3}', 'v:3},{x:DateTimeUtc("2026-12-04T16:00:00Z"),v:4},{x:DateTimeUtc("'+last+'T16:00:00Z"),v:5}');
 assert.equal(run(timed('2026-12-05')).interactionChart?.rows.length,3);
 assert.equal(run(timed('2026-12-07')).interactionChart,undefined);
 const mapped='data rows=table([{day:"A",site:"s1",cpu:1},{day:"B",site:"s2",cpu:2}]);'+
  'data labels=[{value:"s1",label:"东园"},{value:"s2",label:"西园"}];'+
  'answer tree! {Answer [LineChart(data=rows,spec={x:$.day,series:$.site,value:$.cpu,value_labels:{site:$.site.lookup!(labels) |> unwrap_or("其他")}})]};';
 assert.deepEqual(run(mapped).interactionChart?.rows.map(row=>row.series),['东园','西园']);
 assert.equal(run(mapped.replace('西园','东园')).interactionChart,undefined);
 const fields={x:{kind:'scalar',name:'String'},v:{kind:'option',inner:{kind:'scalar',name:'Float'}}};
 const nullable=(values:(number|null)[])=>{
  const figure=dariHost.renderFigure('LineChart',{x:'x',value:'v'},values.map((v,index)=>({x:String(index),v})),fields);
  assert.equal(figure.kind,'chart');
  return 'lineChart' in figure?figure.lineChart:undefined;
 };
 assert.deepEqual(nullable([0,null,3])?.rows.map(row=>row.value),[0,null,3]);
 assert.equal(nullable([null,null]),undefined);
 assert.equal(nullable([]),undefined);

 const root=mkdtempSync(join(tmpdir(),'dari-interaction-'));
 const files=new Map<string,string>();
 const messages:any[]=[];
 let failJson=false;
 const tools=createDariTools({
  config:{service:fileURLToPath(import.meta.url)},
  knowledge:{ensureWorkspace:()=>({root,settings:{model:'test',dataFile:'unused'}})} as any,
  timeContext:{zones:new Map()} as any,
  attachments:()=>({
   async saveFile({name,data}){
    assert(name);
    if(failJson&&name.endsWith('.json'))throw Error('JSON attachments unavailable');
    files.set(name,Buffer.from(data).toString());
    return {name,attachmentId:name,bytes:data.length};
   },
   fileHostPath:({name})=>'/attachments/'+name
  })
 });
 const submit=tools.tools.find(tool=>tool.name==='dari_submit')!;
 const exec={agent:{session:{id:'test'},inject:(message:unknown)=>messages.push(message)}} as any;
 try{
  writeFileSync(join(root,'example.dari'),draft);
  const args={src_path:'example.dari'} as never;
  await submit.execute(args,exec);
  assert.equal(messages.length,1);
  const message=messages[0],deliveryId=message.id;
  const answer=files.get(deliveryId+'-answer.md')!;
  const interaction=JSON.parse(files.get(deliveryId+'-interaction.json')!);
  assert.equal(message.source.kind,'push-to-user');
  assert.equal(message.source.label,'dari');
  assert(message.source.href.endsWith('/'+deliveryId+'-answer.md'));
  assert.equal(message.source.interaction.version,1);
  assert.equal(message.source.interaction.deliveryId,deliveryId);
  assert(message.source.interaction.href.endsWith('/'+deliveryId+'-interaction.json'));
  const {manifest,...delivery}=interaction;
  assert.deepEqual(delivery,{version:1,deliveryId,chart:{...expected,imageHref:'/attachments/chart_1.svg'}});
  assert.equal(manifest.version,1);
  assert.deepEqual(manifest.blocks.map((b:any)=>b.id),['chart_1']);
  assert.deepEqual(manifest.blocks[0].actions.map((a:any)=>a.kind),['display','select']);
  assert(!JSON.stringify(manifest).includes('actionId'));
  assert.equal(answer,result.answer.replace('chart_1.svg',interaction.chart.imageHref));
  assert.equal(files.get(deliveryId+'-data.md'),result.dataDocument);
  const svg=files.get('chart_1.svg');
  assert(svg);
  failJson=true;
  await submit.execute(args,exec);
  assert.equal(messages.length,2);
  assert.equal(messages[1].source.interaction,undefined);
  assert.equal(files.get(messages[1].id+'-answer.md'),answer);
  failJson=false;
  writeFileSync(join(root,'example.dari'),data+`answer tree! {Answer [${bar}]};`);
  await submit.execute(args,exec);
  assert.equal(messages.length,3);
  const firstBar=JSON.parse(files.get(messages[2].id+'-interaction.json')!).chart;
  assert.equal(firstBar.kind,'figure');
  assert.equal(firstBar.figure.type,'BarChart');
  assert(!JSON.stringify(firstBar).includes('not-for-interaction'));
  // The renderer must keep each Answer table next to its own heading, even
  // with identical columns, a reused binding, or a chart between them.
  const names=['服务器','存储设备','网络设备'];
  const totals=[102,58,84];
  const groups=totals.map((count,i)=>'data part'+i+'=table(['+
   Array.from({length:count},(_,j)=>`{device:"${names[i]}-${j+1}",cpu:Ratio(0.8681),mem:Ratio(0.9418),samples:11,privateId:"private-id"}`).join(',')+']);').join('\n');
  const sections=names.map((title,i)=>`h2 [Lit(value="${title}")],Table(data=part${i},spec={
   columns:[$.device,$.cpu,$.mem,$.samples],labels:{device:"设备",cpu:"CPU 均值(%)",mem:"内存均值(%)",samples:"内存样本数"}})`);
  const send=async (text:string)=>{
   const before=messages.length;
   writeFileSync(join(root,'example.dari'),text);
   await submit.execute(args,exec);
   assert.equal(messages.length,before+1);
   const data=messages.at(-1),id=data.id;
   return {event:{type:'user/message',data},answer:files.get(id+'-answer.md')!,
     interaction:JSON.parse(files.get(id+'-interaction.json')!)};
  };
  const multi=await send(groups+'answer tree! {Answer ['+sections.join(',')+',p [Lit(value="统计口径说明")]]};');
  assert.equal(multi.interaction.table,undefined);
  assert.deepEqual(multi.interaction.tables.map((t:any)=>t.id),['table_1','table_2','table_3']);
  assert(!JSON.stringify(multi.interaction).includes('private-id'));
  for(const [i,t] of multi.interaction.tables.entries()){
   assert.equal(t.total,totals[i]);
   assert.equal(t.rows.length,totals[i]);
   assert.equal(t.snapshot,true);
   assert.equal(t.actionId,undefined);
   assert.equal(t.plan,undefined);
   assert(multi.answer.includes(t.original));
  }
  const both=await send(data+groups+'answer tree! {Answer ['+[sections[0],line,sections[0]].join(',')+']};');
  assert.deepEqual(both.interaction.tables.map((t:any)=>t.id),['table_1','table_2']);
  assert.equal(both.interaction.chart.id,'chart_1');
  assert.equal(both.interaction.tables[0].headers.length,4);
  const slices='data counts=table([{name:"服务器",n:102},{name:"存储设备",n:58},{name:"网络设备",n:84}]);';
  const dashboard=await send(data+groups+slices+'answer tree! {Answer ['+[
   'h1 [Lit(value="运行概览")]',line,sections[0],
   'BarChart(data=counts,spec={title:"设备数量",category:$.name,value:$.n})',
   'p [Lit(value="设备构成说明")]',
   'PieChart(data=counts,spec={title:"设备占比",x:$.name,value:$.n,donut:True})',
   sections[1],line,
   'AreaChart(data=counts,spec={title:"分类汇总",x:$.name,value:$.n})',
   'p [Lit(value="统计口径说明")]'
  ].join(',')+']};');
  assert.equal(dashboard.interaction.chart,undefined);
  assert.deepEqual(dashboard.interaction.charts.map((c:any)=>[c.id,c.figure?.type??'LineChart']),[
   ['chart_1','LineChart'],['chart_2','BarChart'],['chart_3','PieChart'],['chart_4','LineChart'],['chart_5','AreaChart']
  ]);
  assert.deepEqual(dashboard.interaction.tables.map((t:any)=>t.id),['table_1','table_2']);
  assert(!/private-id|not-for-interaction|parameters|binding/.test(JSON.stringify(dashboard.interaction)));
  for(const c of dashboard.interaction.charts)assert(dashboard.answer.includes(']('+c.imageHref+')'));
  const capped=run(slices+'answer tree! {Answer ['+Array(17).fill('PieChart(data=counts,spec={x:$.name,value:$.n})').join(',')+']};');
  assert.equal(capped.interactionCharts.length,16);
  assert(capped.answer.includes('](chart_17.svg)'));
  if(process.argv[2]==='--fixture'){
   const event={type:'user/message',data:message};
   writeFileSync(process.argv[3],JSON.stringify({event,answer,interaction,svg,multi,both,dashboard},null,2)+'\n');
  }
 }finally{
  tools.dispose();
  rmSync(root,{recursive:true,force:true});
 }
 console.log('DARI LineChart: displayed values, unique labels, attachment, message and fallback passed');
}
