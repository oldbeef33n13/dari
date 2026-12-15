import {createHash} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import {verifyCapability,type CapabilityProof} from './capability-model.ts';
import type {RelatedPlan} from './related-queries.ts';
import {selection} from './composition-engine.ts';
import {proven,memberSteps,searchMembers,searchReduction,searchScore,reductionSteps,type Selected} from './composition-adapters.ts';

type Plan={
  search?:Selected;
  also?:string[];
  identity:string[];operations:string[];dataset?:string;metric?:string;unit?:unknown;clock?:string;
  group_key:string|string[];inputKeys?:Record<string,string[]>;days?:number;zone?:string;
  threshold?:number;matches:string[];eligible:string[];weight?:string;scope?:string;
};
type Evidence={plan:Plan;contract?:CapabilityProof;related?:RelatedPlan;checked:string[];actions:string[]};
const equal=(a:unknown,b:unknown)=>{if(!isDeepStrictEqual(a,b))throw Error('CAPABILITY_MISMATCH');};
function keys(xs:string[]){
  if(!Array.isArray(xs)||!xs.length||!xs.every(k=>typeof k==='string'&&k.trim())||new Set(xs).size!==xs.length)
    throw Error('INVALID_KEYS');
  return xs;
}

// The worker supplies an independently compiled projection. Model member IDs
// and the projection aliases are different namespaces, paired by position.
export function capabilityReceipt({plan:p,checked,contract,related,actions}:Evidence) {
  keys(checked);keys(p.identity);
  if(actions.length)keys(actions);
  const base={version:1 as const,keys:[...checked],drill:actions.length?'candidate':'unavailable'};
  if(related){
    if(contract||!p.inputKeys)throw Error('MISSING_INPUTS');
    equal(p.group_key,checked);
    equal(Object.keys(p.inputKeys).sort(),[...keys(related.bindings)].sort());
    const runtime=related.runtimeIdentity??{};
    for(const [name,fields] of Object.entries(runtime)){
      if(!related.bindings.includes(name)||related.result!=='share')throw Error('UNPROVEN_IDENTITY');
      keys(fields);
    }
    for(const binding of related.bindings){
      if(!p.inputKeys[binding].length&&Object.hasOwn(runtime,binding))continue;
      keys(p.inputKeys[binding]);
    }
    const score=related.score;
    if((related.result==='score')!==!!score)throw Error('MISSING_SCORE');
    if(score){
      const {ordered,result}=searchScore(score.policy,score.nodes);
      equal(ordered,score.nodes);
      equal(result,p.search);
      equal(p.inputKeys,score.keys);
      equal(checked,score.policy.groupBy);
      if(!p.operations.includes('WeightedScore')||!score.inputs.length||
        score.inputs.some(x=>!Object.hasOwn(score.keys,x.name)))throw Error('INVALID_SCORE');
      const mixed=[score.policy,...score.nodes].some(n=>n.result==='score'&&n.time==='current_by_day');
      return {...base,search:selection(result),kind:'score',time:mixed?'mixed':related.days?'window':'current',
        value:'score',unit:'points',inputs:related.bindings.length,denominator:score.policy.denominator,
        pending:['membership','weightedContributions']};
    }
    return {...base,kind:'relation',time:related.days?'mixed':'current',inputs:related.bindings.length,
      value:related.result==='inventory'?'count':related.result,
      unit:related.result==='compare'?[related.unit,...(related.units??[])]:related.result==='share'?'ratio':'count',
      ...(related.result==='share'&&{denominator:'all',runtimeIdentity:runtime}),pending:['ownership','identity']};
  }
  if(!contract)throw Error('MISSING_CAPABILITY');
  const {input,output,steps}=contract;
  const ops=steps.map(s=>s.op);
  equal(input.dataset,p.dataset);
  equal(input.identity,p.identity);
  equal(input.group,Array.isArray(p.group_key)?p.group_key:[p.group_key]);
  equal(output.keys,input.group);
  equal(output.grain,'group');
  equal(checked,input.projection);
  let search:Selected;
  if(input.kind==='samples'){
    if(output.value!=='count'&&output.value!=='share'&&output.value!=='reading')throw Error('INVALID_REDUCTION');
    search=proven(searchReduction({value:output.value,statistic:output.statistic,operator:output.operator,
      ...(output.value==='reading'&&output.statistic==='mean'&&{weight:output.weight})},input));
    equal(reductionSteps(search,input.group,input.identity[0]).map(s=>s.op),ops);
    equal([input.clock,input.field,input.unit,input.threshold],[p.clock,p.metric,p.unit,p.threshold]);
    if(p.weight)equal(output.weight,p.weight);
    equal(p.operations.slice(-ops.length),ops);
  }else{
    search=searchMembers(input,output.value==='share'?'share':ops.at(-1)==='CountIf'?'matching':'count',p.also);
    equal(memberSteps(search),ops);
    equal([input.matches,input.eligible,input.scope],[p.matches,p.eligible,p.scope]);
    equal(p.operations.slice(p.operations.indexOf('DistinctIdentity'),-1),ops);
  }
  equal(search,p.search);
  verifyCapability(input,steps.map(s=>({op:s.op,keys:s.output.keys})),contract);
  if(actions.length&&!input.traceable)throw Error('DRILL_UNPROVEN');
  return {...base,search:selection(search),kind:input.kind,time:input.kind==='members'?'current':'window',
    value:output.value,unit:typeof output.unit==='string'?output.unit:output.unit.symbol,
    ...(output.statistic==='mean'&&{weight:output.weight}),
    ...(output.value==='share'&&{denominator:output.denominator}),
    lostKeys:[...new Set(steps.flatMap(s=>s.lost))],traceable:input.traceable,
    pending:actions.length?['detailReconciliation']:[]};
}

// Internal change detector only. The session, TTL, workspace snapshot and
// compiler remain authoritative. No digest or executable proof is accepted from the model.
export function bindCapability(evidence:Evidence,execution:unknown) {
  const receipt=capabilityReceipt(evidence);
  const digest=()=>createHash('sha256').update(JSON.stringify([evidence,execution])).digest('hex');
  const expected=digest();
  return {receipt,replay(){
    equal(digest(),expected);
    equal(capabilityReceipt(evidence),receipt);
  }};
}
