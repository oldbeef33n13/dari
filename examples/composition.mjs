// Run with Node.js 26. One fixed workshop and shift, pressure in kPa.
// All implementations below share the same valid-machine population.
import assert from 'node:assert/strict';
import {solveComposition,verifyComposition} from '../packages/dari-model/src/composition-engine.ts';

const rules=[
  {id:'group',inputs:['samples'],output:'means',requires:['mean'],cost:5},
  {id:'directTotal',inputs:['samples'],output:'machines',cost:4},
  {id:'directQualified',inputs:['samples'],output:'qualified',requires:['mean'],cost:4},
  {id:'count',inputs:['means'],output:'machines'},
  {id:'countQualified',inputs:['means'],output:'qualified'},
  {id:'divide',inputs:['qualified','machines'],output:'share'},
];
function means(samples){
  const groups=new Map();
  for(const {id,value} of samples){
    if(!Number.isFinite(value))continue;
    const row=groups.get(id)??{sum:0,count:0};
    row.sum+=value;
    row.count++;
    groups.set(id,row);
  }
  return [...groups.values()].map(row=>row.sum/row.count);
}
const qualified=values=>values.filter(x=>x<=17).length;
const operations={
  group:means,
  directTotal:samples=>new Set(samples.filter(s=>Number.isFinite(s.value)).map(s=>s.id)).size,
  directQualified:samples=>qualified(means(samples)),
  count:values=>values.length,
  countQualified:qualified,
  divide:(hits,total)=>total===0?null:hits/total,
};
function calculate(samples,targets){
  const request={sources:['samples'],rules,permissions:['mean'],targets};
  const plan=solveComposition(request);
  assert.equal(plan.status,'Proven');
  verifyComposition(request,plan);
  const values=new Map([['samples',samples]]);
  for(const step of plan.selected.steps){
    const args=step.inputs.map(name=>values.get(name));
    values.set(step.output,operations[step.id](...args));
  }
  return {values:Object.fromEntries(targets.map(key=>[key,values.get(key)])),plan};
}
const readings=[{id:'A',value:16},{id:'A',value:18},{id:'B',value:20},{id:'C',value:null}];
const single=calculate(readings,['machines']);
const both=calculate(readings,['qualified','machines']);
const withShare=calculate(readings,['qualified','machines','share']);
assert.equal(single.plan.selected.cost,4);
assert.equal(both.plan.selected.cost,7);
assert.equal(withShare.plan.selected.cost,8);
assert.deepEqual(withShare.values,{qualified:1,machines:2,share:0.5});
assert.equal(calculate([],['share']).values.share,null);
console.log(JSON.stringify({single,both,withShare},null,2));
