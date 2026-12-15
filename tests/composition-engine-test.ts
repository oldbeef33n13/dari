import assert from 'node:assert/strict';
import {solveComposition,verifyComposition,type CompositionRequest,type CompositionRule} from '../packages/dari-model/src/composition-engine.ts';
import {searchReduction,searchScore,proven} from '../packages/dari-model/src/composition-adapters.ts';
import type {ScorePolicy} from '../packages/dari-model/src/business-policy.ts';

// A single workshop summary is cheaper directly (4 < 5 + 1); two different
// summaries should instead share the same checked machine/shift input (7 < 8).
const rules:CompositionRule[]=[
  {id:'inspect',inputs:['readings'],output:'checked',cost:5,requires:['valid']},
  {id:'direct-ok',inputs:['readings'],output:'qualified',cost:4},
  {id:'direct-total',inputs:['readings'],output:'machines',cost:4},
  {id:'count-ok',inputs:['checked'],output:'qualified'},
  {id:'count-total',inputs:['checked'],output:'machines'},
  {id:'unsafe',inputs:['readings'],output:'qualified',cost:0,loses:['identity']},
  {id:'premium',inputs:['readings'],output:'machines',cost:0,requires:['premium']},
  {id:'cycle',inputs:['machines'],output:'machines',cost:0},
];
const input:CompositionRequest={sources:['readings'],targets:['qualified','machines'],permissions:['valid','identity'],preserve:['identity'],rules};
const plan=proven(solveComposition(input));
assert.equal(plan.selected.cost,7);
assert.equal(plan.reason,'cost');
assert.equal(plan.candidates,4);
assert.deepEqual(plan.selected.reused,['checked']);
assert.deepEqual(plan.selected.steps.map(r=>r.id),['inspect','count-total','count-ok']);
assert.deepEqual(plan.runnerUp,{cost:8,steps:2});
assert.deepEqual(new Set(plan.pruned.map(d=>d.reason)),new Set(['permission','cycle','loss']));
assert.deepEqual(solveComposition({...input,targets:[...input.targets].reverse(),rules:[...rules].reverse()}),plan);
assert.equal(proven(solveComposition({...input,targets:['machines']})).selected.cost,4);
verifyComposition(input,JSON.parse(JSON.stringify(plan)));
const forged=structuredClone(plan);
forged.selected.steps[0].inputs=[];
assert.throws(()=>verifyComposition(input,forged),/MISMATCH/);
assert.throws(()=>verifyComposition({...input,permissions:[]},plan),/MISMATCH/);

// Extend the graph without adding a planner for this derived question.
const extended=[...rules,{id:'ratio',inputs:['qualified','machines'],output:'yield',requires:['identity']}];
const multi=proven(solveComposition({...input,rules:extended,targets:['yield','machines']}));
assert.equal(multi.selected.cost,8);
assert.deepEqual(multi.selected.steps.at(-1)?.inputs,['qualified','machines']);
assert.ok(multi.selected.reused.includes('machines'));
const bad:CompositionRequest={sources:['raw'],targets:['result'],permissions:['identity'],rules:[
  {id:'collapse',inputs:['raw'],output:'aggregate',loses:['identity']},
  {id:'copy',inputs:['aggregate'],output:'view'},
  {id:'lookup',inputs:['view'],output:'result',requires:['identity']},
]};
const denied=solveComposition(bad);
assert.equal(denied.status,'Blocked');
assert.ok(denied.pruned.some(d=>d.reason==='loss'&&d.rule==='lookup'));
assert.equal(solveComposition({...bad,targets:['view','detail'],rules:[...bad.rules,
  {id:'detail',inputs:['raw'],output:'detail',requires:['identity']}]}).status,'Proven');

const byWeight=searchReduction({value:'reading',statistic:'mean'},{maximum:true,mean:true,repeatMean:true});
assert.equal(byWeight.status,'Ambiguous');
if(byWeight.status==='Ambiguous')assert.deepEqual(new Set(byWeight.options.map(o=>o.weight)),new Set(['sample','subject']));
assert.equal(searchReduction({value:'reading',statistic:'mean',weight:'subject'},
  {maximum:true,mean:true,repeatMean:false}).status,'Blocked');
assert.equal(searchReduction({value:'share',statistic:'max',operator:'>'},
  {maximum:false,mean:true,repeatMean:true}).status,'Blocked');
const meanings:CompositionRequest={sources:['data'],targets:['a','b'],rules:[
  {id:'a1',inputs:['data'],output:'a',decisions:{basis:'valid'},cost:1},
  {id:'a2',inputs:['data'],output:'a',decisions:{basis:'all'},cost:99},
  {id:'b1',inputs:['data'],output:'b',decisions:{basis:'all'}},
]};
assert.equal(proven(solveComposition(meanings)).selected.cost,100);
assert.equal(solveComposition({...meanings,targets:['a']}).status,'Ambiguous');
assert.equal(solveComposition({...meanings,decisions:{basis:'valid'}}).status,'Blocked');

const ties:CompositionRequest={sources:['s'],targets:['t'],rules:[
  {id:'z',inputs:['s'],output:'t',cost:2},{id:'a',inputs:['s'],output:'t',cost:2},
  {id:'half',inputs:['s'],output:'m'},{id:'finish',inputs:['m'],output:'t'},
]};
const tie=proven(solveComposition(ties));
assert.equal(tie.reason,'stable-id');
assert.equal(tie.selected.steps[0].id,'a');
assert.equal(proven(solveComposition({...ties,rules:ties.rules.slice(1)})).reason,'steps');
const limited=solveComposition({...ties,budget:4});
assert.equal(limited.status,'Blocked');
assert.equal(limited.candidates,1);
assert.ok('code' in limited&&limited.code==='SEARCH_LIMIT'&&!('selected' in limited));
for(const r of [{...ties,rules:[...ties.rules,ties.rules[0]]},{...ties,budget:0},{...ties,unexpected:true},
  {...ties,rules:[{...ties.rules[0],require:['notAuthorized']}]},
  {...ties,rules:[{...ties.rules[0],cost:-1}]},{...ties,targets:[]}]){
  const invalid=solveComposition(r);
  assert.ok('code' in invalid&&invalid.code==='INVALID_GRAPH');
}
const cycle=solveComposition({sources:[],targets:['x'],rules:[{id:'x',inputs:['y'],output:'x'},{id:'y',inputs:['x'],output:'y'}]});
assert.ok(cycle.status==='Blocked'&&cycle.pruned.some(d=>d.reason==='cycle'));
assert.ok(solveComposition({...ties,targets:['absent']}).pruned.some(d=>d.reason==='missing'));

const score:ScorePolicy={id:'score',title:'grade',subject:'machine',version:1,result:'score',groupBy:['shift'],
  time:'same',denominator:'same',terms:[{id:'load',version:2,weight:100,complement:false}]};
assert.throws(()=>searchScore(score,[{id:'load',version:1,title:'load',subject:'machine',groupBy:['shift'],
  result:'share',condition:{in:['ok']},exclude:[],eligible:[]}]),/NO_PATH/);
console.log('P20: global choice, reusable dependencies, replay, ambiguity, permission, lineage, version, cycles and budget passed');
