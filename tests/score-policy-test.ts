import assert from 'node:assert/strict';
import {policyCatalog} from '../packages/dari-model/src/business-policy.ts';
import {scoreTable} from '../packages/dari-model/src/score-results.ts';
import {resolveIntent} from '../packages/dari-model/src/capability-intent.ts';
const directory={choices:[{label:'资产',population:'all',targets:['count']},{label:'其他',population:'network',targets:['count']}],
  observations:[{title:'温度',goal:'temp',subject:'资产',unit:'°C',weights:[],reductions:[],
    conditions:[{statistic:'mean',operator:'>',result:'share'}]}]};
const a={id:'a',title:'正常率',version:1,result:'share',subject:'资产',denominator:'all',condition:{in:['Normal']}};
const b={...a,id:'b',title:'告警率',condition:{in:['Alarm']}};
const d={...a,id:'d',title:'温度超限率',metric:'温度',condition:{statistic:'mean',operator:'>',value:80,unit:'°C'},denominator:'valid_subjects'};
const term=(id:string,weight=50)=>({id,weight,version:1});
const root={id:'r',version:1,title:'总分',subject:'资产',result:'score',denominator:'same',time:'same',
  terms:[term('a'),{...term('b'),complement:true}]};
const child={...root,id:'x',title:'子分',terms:[term('b'),term('a')]};
const nested={...root,terms:[term('x'),term('a')]};
const catalog=(raw:unknown[])=>policyCatalog(raw,directory,()=>true);
const graph=catalog([nested,a,child,b]);
assert.deepEqual(graph.diagnostics,[]);
const binding=graph.bindings[0];
assert.ok('nodes' in binding);
assert.equal(binding.leaves.length,2);
assert.deepEqual(binding.nodes.map(n=>n.id),['b','a','x']);
const intent={subject:'资产',groupBy:['site'],result:'score',drill:['contributors'],policy:{id:'r',version:1}};
assert.equal(resolveIntent(intent,{...directory,businessPolicies:[binding.policy]}).status,'Matched');
assert.equal(resolveIntent({...intent,policy:undefined},directory).status,'Blocked');
const cycle=catalog([nested,{...child,terms:[term('r'),term('b')]},a,b]);
assert.equal(cycle.diagnostics.length,2);
assert.match(cycle.diagnostics[0].reason,/循环/);
for(const patch of [{terms:[term('a'),term('missing')]},{terms:[term('a'),term('a')]},
  {terms:[term('a',0),term('b',100)]},{terms:[term('a',10),term('b',80)]},
  {terms:[term('a'),{...term('b'),version:2}]},{terms:[term('a'),term('d')]},
  {time:'current_by_day'},{denominator:'sum'},{terms:[term('a'),{...term('b'),sql:'x'}]}]){
  assert.equal(catalog([{...root,...patch},a,b,d]).diagnostics.length,1);
}
for(const alternative of [{...b,subject:'其他'},{...b,result:'count',denominator:undefined},{...b,denominator:'known'}])
  assert.equal(catalog([root,a,alternative]).diagnostics.length,1);
const keys={a:['site','key0'],b:['site','key0'],d:['day','site','subject']};
const spec={policy:binding.policy,nodes:binding.nodes,keys,inputs:binding.leaves.map(({policy:{id}})=>({id,name:id}))};
const row={site:'S',key0:'n',copies:2,matched:2};
const inputs={sites:[{site:'S'}],a:[row],b:[{...row,matched:0}]};
assert.equal(scoreTable(spec,inputs,{}).rows[0].values[1],75);
assert.throws(()=>scoreTable(spec,{...inputs,b:[{...row,key0:'different'}]},{}),/集合/);
assert.throws(()=>scoreTable(spec,{...inputs,a:[{...row,matched:1}]},{}),/冲突/);
assert.throws(()=>scoreTable(spec,{...inputs,b:[row,row]},{}),/重复/);
const mixed={...root,time:'current_by_day',denominator:'independent',terms:[term('a'),{...term('d'),complement:true}]};
const daily=catalog([mixed,a,d]).bindings[0];
assert.ok('nodes' in daily);
const data={...inputs,d:[{site:'S',day:'2026-03-08T05:00:00.000Z',subject:'n',valid:2,reading:80}]};
const byDay=scoreTable({...spec,policy:daily.policy,nodes:daily.nodes,inputs:[{id:'a',name:'a'},{id:'d',name:'d'}]},data,
  {epochMillis:Date.parse('2026-03-10T13:00:00Z')},2,'America/New_York');
assert.deepEqual(byDay.rows.map(r=>r.values),[['S','2026-03-08',100,100,100],['S','2026-03-09',null,100,null]]);
console.log('Policy DAG, forward and shared references, cycle isolation, cohorts, DST and missing days passed');
