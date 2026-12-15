import assert from 'node:assert/strict';
import {check,resolve,proofTarget,type IntentType,type ModelPort,type TableSource} from '../packages/dari-core/src/index.ts';
import {chartPresentation} from '../packages/dari-core/src/table-presentation.ts';
import {createFixtureModel} from '../packages/dari-core/src/testing/model.ts';
import {dariHost} from '../packages/dari-model/src/dari-host.ts';
import {planTablePage,tableQuery} from '../packages/dari-model/src/table-page.ts';

const row={status:'A',load:0.347897};
const {model}=createFixtureModel({query:()=>[{...row}]});
const dataset='demo::DeviceKpi',device=model.datasets[dataset];
device.identityKeys=['name'];
device.members.name.capabilities={projectable:true,groupable:true,orderable:true,filters:[]};
model.displayLabels=[
 {dataset,member:'name',zh:'名称',en:'Name',values:[{value:'A',zh:'甲',en:'Alpha'}]},
 {dataset,member:'cpu_usage',zh:'使用率',en:'Usage',format:{multiplier:100,decimals:3,truncate:true,suffix:'%'}}
];
const checker={...model,check_type(...args:Parameters<typeof model.check_type>){
 return {...model.check_type(...args),hasTotal:true};
}};
const executor={...model,execute(plan:unknown,params:unknown[]){
 return {...model.execute(plan,params),total:26};
}};
const options={host:dariHost};
const backend={checker,executor,options,readOffset:executor.execute};
const query='data rows=query_remote! {let d=from(demo::DeviceKpi);let result=d |> project({status:d.name,load:d.cpu_usage});result |> order_by(asc(result.status)) |> truncate(1)};';
function page(spec:string,expected:string){
 const source=query+'answer tree! {Answer [Table(data=rows,spec='+spec+')]};';
 let table:TableSource;
 const result=resolve(check(source,checker,options),{},{model:executor,locale:'en-US',onTable:value=>table=value});
 assert.equal(result.values.rows[0].load,row.load);
 assert.ok(result.answer.includes(expected),result.answer);
 const plan=planTablePage(table!);
 assert.ok(plan);
 const second=tableQuery(backend,source,JSON.parse(JSON.stringify(plan)),1,false);
 assert.deepEqual(second?.rows,[['Alpha',expected]]);
 assert.deepEqual(second?.localized?.['zh-CN']?.rows,[['甲',expected]]);
}
page('{}','34.789%');
page('{scales:{load:{factor:10,unit:"ms"}}}','3.48 ms');
page('{scales:{load:{factor:10,unit:"ms"}},precision:1}','3.5 ms');

// Only a categorical axis or series may inherit enum labels.
function chart(figure:string){
 const source=query.replace('truncate(1)','top(1)')+'answer tree! {Answer ['+figure+']};';
 let captured:Record<string,unknown>;
 const host={...dariHost,renderFigure(...args:Parameters<typeof dariHost.renderFigure>){
  captured=args[1];
  return dariHost.renderFigure(...args);
 }};
 const result=resolve(check(source,checker,{host}),{},{model,locale:'en-US'});
 assert.equal(result.values.rows[0].load,row.load);
 return captured!;
}
const bar=chart('BarChart(data=rows,spec={category:$.status,value:$.load})');
assert.deepEqual((bar.displayFormats as Record<string,unknown>)?.load,model.displayLabels[1].format);
assert.deepEqual((bar.value_labels as Record<string,{entries:unknown}>)?.status.entries,[['A','Alpha']]);
const unsupported=chart('BoxPlot(data=rows,spec={x:$.status,value:$.load})');
assert.equal(unsupported.value_labels,undefined);
assert.throws(()=>chart('BarChart(data=rows,spec={category:$.status,value:$.load,displayFormats:{}})'),/displayFormats/);

// A dimension survives both aliases. An aggregate deliberately named after a
// catalog member must not inherit that member's labels or percentage format.
let grouped:IntentType;
// v4 codecs expose one default variant label. A localized mapping must
// replace it for both the visible cells and the alternate-language preview.
const codec={variantLabels:{A:'默认名称'},parse:String,encode:String,decode:String};
const groupedModel:ModelPort={
 ...model,
 check_type(intent,encoded){
  grouped=intent;
  return {element:{kind:'schema',fields:{level:{kind:'scalar',name:'String',codec},cpu_usage:{kind:'scalar',name:'Int'}}},
   container:'table',maxRows:10,plan:{},receipt:proofTarget(intent,this.contractId,encoded)};
 },
 execute(){return {rows:[{level:'A',cpu_usage:3}],columns:[
  {name:'level',type:'String',nullable:false},{name:'cpu_usage',type:'Int',nullable:false}
 ],max_rows:10};}
};
const groupedSource=`data alerts=query_remote! {
 let a=from(demo::DeviceKpi);
 let byName=a |> group_by({key:a.name});
 let g=byName |> project({level:byName.key,cpu_usage:count()});
 g |> order_by(desc(g.cpu_usage)) |> top(10)
};
answer tree! {Answer [
 BarChart(data=alerts,spec={category:$.level,value:$.cpu_usage}),
 PieChart(data=alerts,spec={x:$.level,value:$.cpu_usage}),
 Table(data=alerts)
]};`;
const groupedProgram=check(groupedSource,groupedModel,options);
for(const [locale,header,value] of [['zh-CN','名称','甲'],['en-US','Name','Alpha']] as const){
 const tables:TableSource[]=[];
 const result=resolve(groupedProgram,{},{model:groupedModel,locale,onTable:t=>tables.push(t)});
 const [bar,pie]=result.interactionCharts.map(c=>c.kind==='figure'?c.figure.option as any:undefined);
 assert.deepEqual(bar.xAxis.data,[value]);
 assert.deepEqual(bar.series[0].data,[3]);
 assert.deepEqual(pie.series[0].data,[{name:value,value:3}]);
 assert.deepEqual(tables[0].preview.headers,[header,'cpu_usage ↓']);
 assert.deepEqual(tables[0].preview.rows,[[value,'3']]);
 const other=locale==='zh-CN'?'en-US':'zh-CN';
 assert.deepEqual(tables[0].preview.localized?.[other]?.rows,[[locale==='zh-CN'?'Alpha':'甲','3']]);
 assert.deepEqual(result.values.alerts,[{level:'A',cpu_usage:3}]);
}
const fallbackModel={...groupedModel,displayLabels:undefined};
const fallback=resolve(check(groupedSource,fallbackModel,options),{},{model:fallbackModel});
assert.match(fallback.answer,/默认名称/);
const explicit=groupedSource.replace('Table(data=alerts)',
 'Table(data=alerts,spec={value_labels:{level:$.level.lookup!([{value:"A",label:"用户指定"}])}})');
assert.match(resolve(check(explicit,groupedModel,options),{},{model:groupedModel,locale:'en-US'}).answer,/用户指定/);
const mapped=(intent:IntentType)=>chartPresentation(intent,model.displayLabels,{category:'level',value:'cpu_usage'},'zh-CN',undefined,()=>true).value_labels;
assert(grouped?.source.kind==='regroup');
const [input]=grouped.source.inputs;
assert(input.source.kind==='scan');
assert.equal(mapped({...grouped,source:{kind:'union_all',inputs:[input,input]}}),undefined);
assert.equal(mapped({...grouped,source:{kind:'regroup',inputs:[{...input,source:{...input.source,nodes:[...input.source.nodes,...input.source.nodes]}}]}}),undefined);
const transformed=structuredClone(grouped!.steps);
if(transformed[0].kind==='group_by'&&transformed[0].value.kind==='record'){
 const fields=transformed[0].value.fields;
 fields.key={kind:'call',name:'case_when',args:[fields.key]};
}
assert.equal(mapped({...grouped!,steps:transformed}),undefined);
