import assert from 'node:assert/strict';
import {policyCatalog,stateDescription} from '../packages/dari-model/src/business-policy.ts';
import {resolveIntent,type Directory} from '../packages/dari-model/src/capability-intent.ts';

const directory:Directory={choices:[{label:'资产',population:'all',targets:['count']}],
  observations:[{title:'温度',goal:'temp',subject:'传感器',unit:'°C',weights:[],reductions:[],
    conditions:[{statistic:'mean',operator:'<',result:'share'}]}]};
const rule={id:'test',title:'异常率',subject:'资产',version:1,result:'share',
  condition:{in:['Offline','Alarm']},denominator:'known',exclude:['Unregistered']};
const temp={id:'cool',title:'低温占比',subject:'传感器',version:1,result:'share',metric:'温度',
  condition:{operator:'<',statistic:'mean',value:-1,unit:'°C'},denominator:'valid_subjects'};
const compile=(raw:unknown)=>policyCatalog(raw,directory,()=>true);
const valid=compile([rule,temp]);
assert.deepEqual(valid.diagnostics,[]);
const [state,daily]=valid.bindings;
assert.ok('population' in state&&'observation' in daily);
assert.deepEqual(state.policy.eligible,['Normal','Alarm','Offline']);
assert.match(stateDescription(state.policy),/告警、离线/);
assert.deepEqual(daily.observation,{goal:'temp',threshold:-1,operator:'<',statistic:'mean'});
assert.equal(compile([rule,{...rule,version:2},temp]).bindings.length,1);
assert.equal(compile([rule,{...rule,id:'other'}]).bindings.length,0);
assert.equal(compile([rule,{...rule,title:'另一个'}]).bindings.length,0);
assert.equal(policyCatalog([rule],directory,()=>false).bindings.length,0);
for(const input of [null,{},Array(65).fill(rule),[null],...[
  {version:0},{id:'a()'},{title:'bad"]'},{subject:'未知'},{condition:{in:[]}},{condition:{in:['Offline'],sql:'x'}},
  {condition:{in:['Unknown']}},{exclude:['Alarm']},{denominator:'all'},{denominator:undefined},
  {result:'count'},{metric:'温度'},{result:'sum'},{sql:'x'},
].map(p=>[{...rule,...p}]),...[
  {condition:{...temp.condition,statistic:'max'}},{condition:{...temp.condition,unit:'%'}},
  {condition:{...temp.condition,value:Infinity}},{metric:'未知'},{denominator:'all'},{exclude:[]},
].map(p=>[{...temp,...p}])]){
  assert.equal(compile(input).bindings.length,0,JSON.stringify(input));
  assert.ok(compile(input).diagnostics.length);
}
const ref={policy:{id:rule.id,version:1},subject:'资产',groupBy:['site'],result:'share'};
const bind=(patch:object)=>resolveIntent({...ref,...patch},{...directory,businessPolicies:valid.bindings.map(b=>b.policy)});
const match=bind({drill:['numerator','denominator']});
assert.equal(match.status,'Matched');
if(match.status==='Matched')assert.deepEqual(match.required,['matched','rate']);
for(const patch of [{policy:{...ref.policy,sql:'x'}},{policy:{id:'cool',version:1}},{policy:{id:'test',version:0}},
  {drill:['contributors']},{statuses:['alarm']},{related:{}},{condition:rule.condition},{result:'count'},{groupBy:['site','device']}]){
  assert.equal(bind(patch).status,'Blocked');
}
console.log('Business policy validation, isolation, intent and effective sets passed');
