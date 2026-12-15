import assert from 'node:assert/strict';
import {meanStages,verifyMean,verifyShare} from '../packages/dari-model/src/metric-reduction.ts';

const parts=[{samples:3,reading:20},{samples:1,reading:80}];
verifyMean(parts,'subject',50,2);
verifyMean(parts,'sample',35,4);
verifyMean([{samples:1,reading:0}],'sample',0,1);
assert.throws(()=>verifyMean(parts,'sample',50,4));
assert.throws(()=>verifyMean(parts,'subject',50,4));
assert.throws(()=>verifyMean([{samples:0,reading:20}],'subject',20,1));
assert.throws(()=>verifyMean([], 'subject',0,0));
assert.throws(()=>verifyMean([{samples:1,reading:NaN}], 'sample',0,1));
verifyShare(0,0,null);
verifyShare(1,4,0.25);
for(const args of [[1,0,null],[0,0,0],[2,1,2],[-1,4,-0.25],[1,4,25],[1.5,4,0.375]])
  assert.throws(()=>verifyShare(args[0],args[1],args[2]));
const steps=[{op:'Mean',field:'sample',keys:['shift','machine']},{op:'Mean',field:'subject',keys:['shift']}];
const labels={shift:'bucket',machine:'unit'};
const {stages}=meanStages(steps,labels,{shift:'r.shift',machine:'r.serial'},'r.load');
assert.match(stages[0],/unit: r.serial/);
assert.match(stages[1],/avg\(stage0.reading\)/);
assert.throws(()=>meanStages(steps,labels,{shift:'r.shift'},'r.load'));
console.log('Metric reduction: weighted means, count reconciliation, empty denominator and identity preservation passed');
