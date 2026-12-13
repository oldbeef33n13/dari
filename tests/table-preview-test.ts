import assert from 'node:assert/strict';
import {check,resolve,proofTarget,type ModelPort,type TableSource} from '../packages/dari-core/src/index.ts';
import {createFixtureModel} from '../packages/dari-core/src/testing/model.ts';
import {dariHost} from '../packages/dari-model/src/dari-host.ts';

const {model}=createFixtureModel();
const dataset=model.datasets['demo::DeviceKpi'];
const fields={status:dataset.members.name.type,load:dataset.members.cpu_usage.type};
let reads=0;
const backend:ModelPort={
 ...model,
 relations:{'demo::Peer':{kind:'relation',id:'peer',symbol:'demo::Peer',from:dataset.id,to:dataset.id,fromCardinality:'Many0',toCardinality:'One'}},
 displayLabels:[
  {dataset:dataset.symbol,member:'name',zh:'状态',en:'Status',values:[{value:'A',zh:'活跃',en:'Active'}]},
  {dataset:dataset.symbol,member:'cpu_usage',zh:'使用率',en:'Usage',format:{multiplier:100,decimals:2,suffix:'%'}}
 ],
 check_type(intent,encoded){
  const last=intent.steps.at(-1);
  assert.equal(last?.kind,'take');
  return {element:{kind:'schema',fields},container:'table',plan:{},maxRows:1,hasTotal:true,receipt:proofTarget(intent,this.contractId,encoded)};
 },
 execute(_plan,_params,includeTotal){
  reads++;
  return {rows:[{status:'A',load:0.125}],columns:[{name:'status',type:'String',nullable:false},{name:'load',type:'Float',nullable:true}],max_rows:1,...(includeTotal?{total:37}:{})};
 }
};
const source=`
data sample=table([{shown:"a|b",secret:"do-not-send"}]);
data grouped=query_remote! {
 let a=from(demo::DeviceKpi);let b=from(demo::DeviceKpi);
 let linked=a |> connect(demo::Peer,a,b);
 let result=linked |> group_by_identity(b) |> project({status:b.name,load:a.cpu_usage});
 result |> order_by(desc(result.load)) |> top(1)
};
data detail=query_remote! {
 let a=from(demo::DeviceKpi);
 let result=a |> project({status:a.name,load:a.cpu_usage});
 result |> order_by(desc(result.load)) |> truncate(1)
};
report summary=tree! {Report(title="Summary") [Table(data=grouped)]};
answer tree! {Answer [
 UseReport(ref=summary),
 Table(data=sample,spec={columns:[$.shown]}),
 Table(data=grouped,spec={columns:[$.load,$.status]}),
 Table(data=grouped,spec={columns:[$.status]}),
 Table(data=detail)
]};`;
const program=check(source,backend,{host:dariHost});
const tables:TableSource[]=[];
const result=resolve(program,{},{model:backend,locale:'en-US',onTable:table=>tables.push(table)});
assert.equal(reads,2);
assert.deepEqual(tables.map(t=>[t.ordinal,t.name,t.total,t.serverPage]),[
 [1,'sample',1,false],[2,'grouped',1,false],[3,'grouped',1,false],[4,'detail',37,undefined]
]);
for(const t of tables){
 assert.ok(result.answer.includes(t.original));
 assert.ok(t.original.startsWith('**表 '+t.ordinal));
 assert.ok(!JSON.stringify(t.preview).includes('do-not-send'));
}
assert.deepEqual(tables[0].preview,{headers:['shown'],rows:[['a|b']],columns:[{type:'string'}],typedRows:[['a|b']]});
assert.deepEqual(tables[1].preview,{
 headers:['Usage ↓','Status'],rows:[['12.50%','Active']],locale:'en-US',
 columns:[{type:'number'},{type:'string',enum:true}],typedRows:[[12.5,'Active']],
 localized:{'zh-CN':{headers:['使用率 ↓','状态'],rows:[['12.50%','活跃']]}}
});
assert.deepEqual(tables[2].preview?.rows,[['Active']]);
assert.deepEqual(tables[2].preview?.localized?.['zh-CN']?.rows,[['活跃']]);
assert.deepEqual(tables[3].preview?.rows,[['Active','12.50%']]);
const staticResult=resolve(program,{},{model:backend,locale:'en-US'});
assert.equal(staticResult.answer,result.answer);
const fallback=resolve(program,{},{model:backend,locale:'en-US',onTable(){throw Error('optional interaction unavailable');}});
assert.equal(fallback.answer,result.answer);

// Built-in Table rendering also respects explicit projections without a host.
const plain=check('data sample=table([{shown:"a|b",secret:"private"}]);answer tree! {Answer [Table(data=sample,spec={columns:[$.shown]})]};');
const local:TableSource[]=[];
const basic=resolve(plain,{},{onTable:t=>local.push(t)});
assert.deepEqual(local[0].preview,{headers:['shown'],rows:[['a|b']]});
assert.equal(basic.answer,resolve(plain).answer);

// A host that cannot provide previews keeps its original output intact.
const legacy={...dariHost,renderFigure(...args:Parameters<typeof dariHost.renderFigure>){
 const [name,spec,rows,fields,nodes]=args;
 return dariHost.renderFigure(name,spec,rows,fields,nodes);
}};
const supported:TableSource[]=[];
const legacyResult=resolve(check(source,backend,{host:legacy}),{},{model:backend,locale:'en-US',onTable:t=>supported.push(t)});
assert.equal(legacyResult.answer,result.answer);
assert.deepEqual(supported.map(t=>t.ordinal),[4]);
