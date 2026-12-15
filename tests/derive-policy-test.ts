import assert from 'node:assert/strict';
import {derivePolicy} from '../packages/dari-model/src/derive-policy.ts';
import {policyCatalog} from '../packages/dari-model/src/business-policy.ts';
import {parseOnlinePolicy} from '../packages/dari-model/src/online-policy.ts';

const subject='网络设备';
const directory={businessPolicies:[],choices:[{label:subject,population:'network',targets:['alarm_rate','online_rate']}],
  observations:[{goal:'temperature',subject,title:'温度',unit:'°C',weights:[],reductions:[],
    conditions:[{result:'share',statistic:'max',operator:'<'}]}]};
const base={subject,title:'日评分'};
const state={target:'online_rate',weight:60,complement:false};
const measure={target:'metric/temperature',weight:40,unit:'°C',value:-10,statistic:'max',operator:'>='};
const goal={...base,factors:[state,measure],time:'current_by_day',denominator:'independent'};
const derive=(input:unknown)=>derivePolicy(input,directory);
const initial=derive(base);
assert.equal(initial.status,'Ambiguous');
if(initial.status==='Ambiguous'){
  assert.equal(initial.choices.length,3);
  const obs=initial.choices.find(c=>c.kind==='daily');
  assert.deepEqual(obs?.conditions.map(c=>c.operator),['<','>=']);
}
const labeled=derive({...goal,factors:[state,{...measure,label:'达标率（%）'}]});
assert.equal(labeled.status,'Candidate');
if(labeled.status==='Candidate')assert.deepEqual(policyCatalog(labeled.additions,directory,()=>true).diagnostics,[]);
for(const patch of [{subject:'其他'},{sql:'x'},{denominator:'same'},{time:'same'},{factors:[state,state]},
  ...[{target:'metric/missing'},{value:Infinity},{statistic:'mean'},{unit:'%'},{label:'bad")'},{weight:50},{sql:'x'},{complement:true}].map(p=>({factors:[state,{...measure,...p}]}))]){
  assert.equal(derive({...goal,...patch}).status,'Blocked',JSON.stringify(patch));
}
for(const patch of [{time:undefined},{denominator:undefined},{factors:[state,{target:'metric/temperature'}]},
  {factors:[{...state,complement:undefined},measure]}])assert.equal(derive({...goal,...patch}).status,'Ambiguous');
const proposal=derive(goal);
assert.equal(proposal.status,'Candidate');
if(proposal.status!=='Candidate')throw Error('Expected candidate');
assert.equal(proposal.root.terms[1].complement,true);
assert.deepEqual(proposal.additions[1].condition,{operator:'<',statistic:'max',value:-10,unit:'°C'});
assert.deepEqual(derive(goal),proposal);
const compiled=policyCatalog(proposal.additions,directory,()=>true);
assert.deepEqual(compiled.diagnostics,[]);
const loaded={...directory,businessPolicies:compiled.bindings.map(b=>b.policy)};
assert.equal(derivePolicy(goal,loaded).status,'Blocked');
const next=derivePolicy({...goal,title:'温度与状态'},loaded);
assert.equal(next.status,'Candidate');
if(next.status==='Candidate'){
  assert.equal(next.additions.length,1);
  assert.equal(next.reused.length,2);
}
const onlinePolicy=parseOnlinePolicy({id:'strict',version:3,online:['Normal'],denominator:'known',exclude:['Alarm']});
const strict=derivePolicy(goal,{...directory,onlinePolicy});
assert.equal(strict.status,'Candidate');
if(strict.status==='Candidate'){
  assert.deepEqual(strict.additions[0].condition,{in:['Normal']});
  assert.deepEqual(strict.additions[0].exclude,['Alarm']);
  assert.match(strict.explanations[0],/strict v3/);
}
const nest=derivePolicy({...goal,title:'复合评分',factors:[state,{target:'policy/'+proposal.root.id,weight:40,complement:false}]},loaded);
assert.equal(nest.status,'Candidate');
if(nest.status==='Candidate')assert.equal(nest.mixed,true);
console.log('Reverse planning: discovery, clarification, negative threshold, complements, reuse and overrides passed');
