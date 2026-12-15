import assert from 'node:assert/strict';
import {conditionalTargets,deriveReduction,markedBy,verifyCounts} from '../packages/dari-model/src/metric-reduction.ts';

const keys=['day','station'];
const options=[...conditionalTargets()];
assert.equal(new Set(options.map(o=>JSON.stringify(o))).size,8);
for(const {statistic,operator,result} of options){
  const condition={statistic,operator};
  const path=deriveReduction(result,'sample',true,keys,'sensor',condition);
  assert.deepEqual(path.map(a=>a.op),[
    statistic==='max'?'Max':'Mean',operator==='<'?'LessThan':'GreaterThan','CountIfValid',
    ...(result==='share'?['Ratio']:[])
  ]);
  for(const [i,step] of path.entries())assert.deepEqual(step.keys,i<2?[...keys,'sensor']:keys);
  if(statistic==='max')assert.throws(()=>deriveReduction(result,'sample',false,keys,'sensor',condition));
  assert.equal(markedBy(operator,30,30),false);
  assert.equal(markedBy(operator,0,30),operator==='<');
  assert.throws(()=>deriveReduction(result,'subject',true,keys,'sensor',condition));
}
assert.throws(()=>deriveReduction('count','sample',true,keys,'sensor'));
assert.throws(()=>deriveReduction('mean','sample',true,keys,'sensor',{statistic:'mean',operator:'>'}));
for(const n of [1.5,-1,3,null,NaN])assert.throws(()=>verifyCounts(n,2));
verifyCounts(0,0);
console.log('Atomic reductions: all goal paths, permissions, lineage, strict comparisons and valid counts passed');
