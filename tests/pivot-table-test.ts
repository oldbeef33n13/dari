import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {analyze, check, resolve, proofTarget, type ModelPort} from '../packages/dari-core/src/index.ts';
import {dariHost} from '../packages/dari-model/src/dari-host.ts';

const type = {kind:'scalar',name:'Int'};
const key = {kind:'scalar',name:'String'};
const fields = {hour:type, device:key, rate:type};
const id = 'sample';
let payload:{index:number;cells:[string,number][]}[] = [];
let calls = 0;
const model:ModelPort = {
 contractId:id, implementationId:id,
 datasets:{Sample:{id,symbol:'Sample',kind:'dataset',members:Object.fromEntries(
  Object.entries(fields).map(([name,type])=>[name,{id:name,symbol:name,owner:id,type,kind:name==='rate'?'measure':'dimension'}])
 )}},
 check_type(intent,encoded){
  const step=intent.steps.at(-1);
  assert.equal(step?.kind,'pivot');
  return {container:'table',element:{kind:'schema',fields},maxRows:step.options.max_rows,pivot:step.options,receipt:proofTarget(intent,id,encoded),plan:step.options};
 },
 execute(plan){
  calls++;
  return {rows:[],columns:Object.entries(fields).map(([name,t])=>({name,type:t.name,nullable:false})),max_rows:(plan as {max_rows:number}|undefined)?.max_rows??48,pivot:payload};
 }
};
const source=`data hourly=query_remote! {
 let a=from(Sample);
 let selected=a |> filter(${Array.from({length:12},(_,i)=>'a.device == "d'+i+'"').join(' || ')});
 let grouped=selected |> project({hour:a.hour,device:a.device,rate:a.rate});
 grouped |> pivot({index:$.hour,columns:$.device,values:$.rate,max_rows:48,max_columns:12})
};
report overview=tree! {Report(title="Overview") [Table(data=hourly)]};
answer tree! {Answer [UseReport(ref=overview),LineChart(data=hourly)]};`;
for (const axis of ['$.rate', '$.device + 1']) {
 const invalid = source.replace('LineChart(data=hourly)', 'LineChart(data=hourly, spec={series:'+axis+'})');
 const [diagnostic] = analyze(invalid,model,{host:dariHost}).diagnostics;
 assert.equal(diagnostic.at,invalid.lastIndexOf(axis));
 assert.equal(diagnostic.code,'pivot-line-axes');
 for (const field of ['hour','device','rate']) assert.ok(diagnostic.reason?.includes('$.'+field));
 assert.match(diagnostic.suggestion!,/LineChart\(data = hourly\)/);
}
const unbounded=source.replace(/ let selected=.*;\n/, '').replace('grouped=selected','grouped=a');
const topLevelPivot='data result = pivot(rows, {}); answer tree! {Answer []};';
const [topLevelDiagnostic]=analyze(topLevelPivot,model,{host:dariHost}).diagnostics;
assert.equal(topLevelDiagnostic.code,'plan-operator-context');
assert.match(topLevelDiagnostic.suggestion!,/ops::pivot/);
for (const limit of ['top', 'truncate']) {
 const invalid=source.replace(' grouped |> pivot(', ` let limited=grouped |> order_by(asc(grouped.hour)) |> ${limit}(4);\n limited |> pivot(`);
 const [diagnostic]=analyze(invalid,model,{host:dariHost}).diagnostics;
 assert.equal(diagnostic.code,'pivot-after-row-limit');
 assert.equal(diagnostic.at,invalid.indexOf('pivot('));
 assert.ok(diagnostic.reason?.includes(limit));
 assert.ok(diagnostic.suggestion?.includes('rank_columns: [desc(window_measure($.rate)), asc($.device)]'));
}
assert.throws(()=>check(source.replace('index:$.hour','index:grouped.hour'),model,{host:dariHost}),/pivot index requires a direct projected field selector of the form \$\.field/);
assert.throws(()=>check(source.replace('index:$.hour','x:$.hour'),model,{host:dariHost}),/missing index.*unknown x/);
const nullableAxis:ModelPort={
 ...model,
 datasets:{Sample:{...model.datasets.Sample,members:{...model.datasets.Sample.members,
  device:{...model.datasets.Sample.members.device,type:{kind:'option',inner:key}}}}},
 check_type(intent,encoded){
  const shape=model.check_type(intent,encoded);
  return {...shape,element:{kind:'schema',fields:{...fields,device:{kind:'option',inner:key}}}};
 }
};
assert.throws(()=>check(source,nullableAxis,{host:dariHost}),/pivot columns column device requires a nonnullable type; got Option\(String\)/);
assert.doesNotThrow(()=>check(unbounded,model,{host:dariHost}));
const thirteen=source.replace('a.device == "d11"', 'a.device == "d11" || a.device == "d12"');
assert.doesNotThrow(()=>check(thirteen,model,{host:dariHost}));
const ranked=unbounded.replace('max_columns:12','max_columns:12,rank_columns:[desc(sum($.rate)),asc($.device)]');
assert.doesNotThrow(()=>check(ranked,model,{host:dariHost}));
assert.throws(()=>check(ranked.replace(',asc($.device)',''),model,{host:dariHost}),/Use rank_columns/);
const windowRanked=ranked.replace('sum($.rate)','window_measure($.rate)');
assert.doesNotThrow(()=>check(windowRanked,model,{host:dariHost}));
const nestedAverage=windowRanked.replace('window_measure($.rate)','window_measure(avg($.rate))');
const [windowDiagnostic]=analyze(nestedAverage,model,{host:dariHost}).diagnostics;
assert.equal(windowDiagnostic.code,'pivot-window-measure-input');
assert.equal(windowDiagnostic.at,nestedAverage.indexOf('avg($.rate)'));
assert.match(windowDiagnostic.suggestion!,/window_measure\(\$\.rate\)/);
function closedDeviceModel(size:number):ModelPort {
 const variants=Array.from({length:size},(_,i)=>'d'+i);
 const identity=(value:unknown)=>value;
 const device={...key,codec:{variants,parse:identity,encode:identity,decode:identity}};
 const dataset=model.datasets.Sample;
 return {
  ...model,
  datasets:{Sample:{...dataset,members:{...dataset.members,device:{...dataset.members.device,type:device}}}},
  check_type(intent,encoded){
   const shape=model.check_type(intent,encoded);
   return {...shape,element:{kind:'schema',fields:{...fields,device}}};
  }
 };
}
assert.doesNotThrow(()=>check(unbounded,closedDeviceModel(12),{host:dariHost}));
assert.doesNotThrow(()=>check(unbounded,closedDeviceModel(13),{host:dariHost}));
assert.equal(calls,0);
const program=check(source,model,{host:dariHost});
const db=new DatabaseSync(':memory:');
try{
 const run=()=>resolve(program,{},{model});
 payload=Array.from({length:48},(_,hour)=>({
  index:hour,cells:Array.from({length:12},(_,device)=>['d'+device,hour*100+device])
 }));
 const result=run();
 assert.equal(calls,1);
 const [long,wide]=result.dataDocument.split('```csv\n').slice(1).map(block=>block.split('\n```')[0].split('\n'));
 assert.equal(wide.length,49);
 assert.equal(long.length,577);
 assert.equal(wide[0].split(',').length,13);
 assert.equal((result.artifacts['overview.html'].match(/<th>/g)??[]).length,13);
 const keys=wide[0].split(',').slice(1);
 const expected=wide.slice(1).flatMap(line=>{
  const [hour,...values]=line.split(',');
  return values.map((value,i)=>[hour,keys[i],value].join(','));
 });
 assert.deepEqual(new Set(long.slice(1)),new Set(expected));
 payload=[{index:0,cells:[['d0',0]]},{index:1,cells:[['d1',2]]}];
 const sparse=run();
 assert.match(sparse.dataDocument,/hour,d0,d1\n0,0,\n1,,2/);
 assert.match(sparse.artifacts['overview.html'],/<td>0<\/td><td><\/td>/);
 assert.equal(calls,2);
 const both=check(source.replace('UseReport(ref=overview),LineChart','UseReport(ref=overview),Table(data=hourly),LineChart'),model,{host:dariHost});
 const tables:import('../packages/dari-core/src/index.ts').TableSource[]=[];
 const capture=()=>resolve(both,{},{model,onTable:t=>tables.push(t)});
 capture();
 assert.equal(tables.length,1);
 assert.deepEqual(tables[0].preview,{headers:['hour','d0','d1'],rows:[['0','0',''],['1','','2']]});
 assert.equal(tables[0].serverPage,false);
 payload=Array.from({length:48},(_,index)=>({index,cells:Array.from({length:12},(_,i)=>['d'+i,index*100+i])}));
 assert.match(capture().answer,/共 48 条/);
 assert.equal(tables[1].total,48);
 assert.equal(tables[1].preview?.headers.length,13);
 assert.equal(tables[1].preview?.rows[47][12],'4711');
 assert.throws(()=>check(source.replace('max_columns:12','max_columns:13'),model,{host:dariHost}),/at most 12 data columns/);
 assert.throws(()=>check(source.replace('max_rows:48','max_rows:111'),model,{host:dariHost}),/<= 110/);

 const day={kind:'scalar',name:'DateTimeUtc'};
 const dateModel:ModelPort={
  ...model,
  datasets:{Sample:{...model.datasets.Sample,members:{...model.datasets.Sample.members,
   hour:{...model.datasets.Sample.members.hour,type:day}}}},
  check_type(intent,encoded){
   const shape=model.check_type(intent,encoded);
   return {...shape,element:{kind:'schema',fields:{...fields,hour:day}}};
  },
  execute(){
   const result=model.execute(undefined,[]);
   return {...result,columns:result.columns.map(column=>column.name==='hour'?{...column,type:'DateTimeUtc'}:column),
    pivot:[{index:'2026-12-05T16:00:00.000Z',cells:[['d0',7]]}]};
  }
 };
 const dated='data day_format = {time_zone: TimeZone("Asia/Shanghai"), date_style: DateStyle::Date};\n'+source
  .replace('UseReport(ref=overview),LineChart', 'UseReport(ref=overview),Table(data=hourly),LineChart')
  .replaceAll('data=hourly)', 'data=hourly, spec={formats:{hour:day_format}})');
 const formatted=resolve(check(dated,dateModel,{host:dariHost}),{},{model:dateModel});
 assert.match(formatted.artifacts['overview.html'],/<td>2026-12-06<\/td><td>7<\/td>/);
 assert.match(formatted.answer,/\| 2026-12-06 \| 7 \|/);
 assert.match(formatted.dataDocument,/hour,d0\n2026-12-06,7/);
 assert.match(formatted.dataDocument,/hour,device,rate\n2026-12-06,d0,7/);
 assert.throws(()=>check(dated.replace('formats:{hour:day_format}', 'formats:{device:day_format}'),
  dateModel,{host:dariHost}),/Pivot Table formats can only target the index field hour/);
 assert.throws(()=>check(dated.replace('formats:{hour:day_format}', 'columns:[$.hour]'),
  dateModel,{host:dariHost}),/Unknown Pivot Table option columns/);
}finally{db.close();}

{
 const long=source.replace('max_rows:48','max_rows:500').replace('Table(data=hourly)','LineChart(data=hourly)');
 payload=Array.from({length:500},(_,index)=>({index,cells:[['d0',index]]}));
 const result=resolve(check(long,model,{host:dariHost}),{},{model});
 assert.equal(result.values.hourly.length,500);
}

payload=Array.from({length:13},(_,index)=>({index,cells:[['d'+index,index]]}));
assert.throws(()=>resolve(check(unbounded,model,{host:dariHost}),{},{model}),/Pivot columns exceed max_columns/);
