import {isDeepStrictEqual} from 'node:util';

// A definition is data, not executable code supplied by a caller.
export type Grain='sample'|'subject'|'group';
export type Value='raw'|'reading'|'flag'|'count'|'share';
export type State={grain:Grain;value:Value;statistic?:'mean'|'max';operator?:'>'|'<';weight?:'subject'|'sample'};
export type CapabilityRule={
  op:'Mean'|'Max'|'GreaterThan'|'LessThan'|'CountIfValid'|'Ratio';
  from:Grain;input:Value;to:Grain;output:Value;
  statistic?:'mean'|'max';operator?:'>'|'<';
};
const rules:CapabilityRule[]=[
  ...(['mean','max'] as const).flatMap(statistic=>(['subject','group'] as const).map(to=>({
    op:statistic==='mean'?'Mean' as const:'Max' as const,statistic,from:'sample' as const,input:'raw' as const,to,output:'reading' as const
  }))),
  {op:'Mean',from:'subject',input:'reading',to:'group',output:'reading',statistic:'mean'},
  {op:'GreaterThan',from:'subject',input:'reading',to:'subject',output:'flag',operator:'>'},
  {op:'LessThan',from:'subject',input:'reading',to:'subject',output:'flag',operator:'<'},
  {op:'CountIfValid',from:'subject',input:'flag',to:'group',output:'count'},
  {op:'Ratio',from:'group',input:'count',to:'group',output:'share'},
];
export const capabilityRules=Object.freeze(rules.map(r=>Object.freeze(r)));
// Inputs name roles rather than positions: both counts consume the same distinct set.
type Role='rows'|'distinct'|'numerator'|'denominator'|'share';
type MemberRule={op:string;inputs:readonly Role[];role:Role;requires:readonly string[]};
const members:MemberRule[]=[
  {op:'DistinctIdentity',inputs:['rows'],role:'distinct',requires:['scope','identity']},
  {op:'Count',inputs:['distinct'],role:'denominator',requires:['all']},
  {op:'CountEligible',inputs:['distinct'],role:'denominator',requires:['eligible']},
  {op:'CountIf',inputs:['distinct'],role:'numerator',requires:['predicate']},
  {op:'Ratio',inputs:['numerator','denominator'],role:'share',requires:['samePopulation']},
];
export const memberRules=Object.freeze(members.map(r=>Object.freeze({
  ...r,inputs:Object.freeze(r.inputs),requires:Object.freeze(r.requires),
})));
export function advance(state:State,a:CapabilityRule,maximum:boolean):State|undefined {
  if(a.from!==state.grain||a.input!==state.value||a.statistic==='max'&&!maximum)return;
  if(a.statistic&&state.statistic&&a.statistic!==state.statistic)return;
  return {grain:a.to,value:a.output,...(state.statistic&&{statistic:state.statistic}),
    ...(a.statistic&&{statistic:a.statistic}),...(state.operator&&{operator:state.operator}),
    ...(a.operator&&{operator:a.operator}),...(state.weight&&{weight:state.weight}),
    ...(a.statistic&&{weight:a.from==='sample'?'sample' as const:'subject' as const})};
}

export type Unit={symbol:string;quantity:string;scale:number};
type Base={dataset:string;scope:string;identity:string[];group:string[];projection:string[];traceable:boolean};
export type SampleFacts=Base & {kind:'samples';field:string;clock:string;unit:Unit;rowKeys:string[];
  multiplicity:'preserved'|'expanded';maximum:boolean;mean:boolean;repeatMean:boolean;threshold?:number};
export type MemberFacts=Base & {kind:'members';matches:string[];eligible:string[]};
export type CapabilityFacts=SampleFacts|MemberFacts;
export type Application={op:string;keys:string[]};
type Shape={grain:Grain|'members';value:Value|'entity'|'distinct';keys:string[];unit:Unit|string;
  denominator?:'valid_subjects'|'eligible'|'all';statistic?:State['statistic'];operator?:State['operator'];weight?:State['weight']};
type Transition={op:string;inputs:number[];requires:string[];output:Shape;lost:string[];preserved:string[]};
export type CapabilityProof={version:1;input:CapabilityFacts;initial:Shape;steps:Transition[];output:Shape};

const name=(x:unknown):x is string=>typeof x==='string'&&!!x.trim();
function names(xs:string[],empty=false){
  if(!Array.isArray(xs)||!empty&&!xs.length||!xs.every(name)||new Set(xs).size!==xs.length)
    throw Error('INVALID_KEYS');
}
// Node 0 is the source. Each step adds exactly one node.
function transition(op:string,inputs:number[],previous:Shape,output:Shape,requires:string[]):Transition {
  const lost=previous.keys.filter(k=>!output.keys.includes(k));
  return {op,inputs,requires,output,lost,preserved:previous.keys.filter(k=>output.keys.includes(k))};
}

// Group keys are the projected dimension keys. Identity survives as lineage in
// input even after the corresponding columns are no longer present in output.
export function proveCapability(facts:CapabilityFacts,path:Application[]):CapabilityProof {
  const input=structuredClone(facts);
  const {identity,group,scope,dataset}=input;
  if(!name(dataset)||!name(scope)||typeof input.traceable!=='boolean')throw Error('INVALID_SCOPE');
  names(identity);names(group);names([...group,...identity]);
  names(input.projection);
  if(group.length!==input.projection.length)throw Error('INVALID_PROJECTION');
  const keys=[...group,...identity];
  const steps:Transition[]=[];
  let initial:Shape;
  if(input.kind==='samples'){
    const {clock,field,unit,threshold}=input;
    if(!name(clock)||!name(field)||!name(unit?.symbol)||!name(unit.quantity)||!Number.isFinite(unit.scale)||unit.scale<=0)
      throw Error('INVALID_MEASURE');
    if(input.multiplicity!=='preserved')throw Error('FAN_OUT');
    let state:State={grain:'sample',value:'raw'};
    names(input.rowKeys);
    initial={...state,keys:[...new Set([...input.rowKeys,...keys])],unit};
    let previous=initial;
    for(const step of path){
      const rule=capabilityRules.find(a=>a.op===step.op&&a.from===state.grain&&a.input===state.value&&
        isDeepStrictEqual(step.keys,a.to==='group'?group:keys));
      const next=rule&&advance(state,rule,input.maximum===true);
      if(!rule||!next||rule.statistic==='mean'&&input.mean!==true)throw Error('UNPROVEN_STEP '+step.op);
      if(rule.statistic==='mean'&&rule.from==='subject'&&input.repeatMean!==true)throw Error('REAGGREGATION_DENIED');
      if(rule.operator&&!Number.isFinite(threshold))throw Error('MISSING_THRESHOLD');
      if(rule.op==='Ratio'&&previous.denominator!=='valid_subjects')throw Error('MISSING_DENOMINATOR');
      const output:Shape={...next,keys:[...step.keys],
        unit:next.value==='reading'?unit:next.value==='share'?'ratio':next.value==='flag'?'boolean':'count',
        ...((next.value==='count'||next.value==='share')&&{denominator:'valid_subjects' as const})};
      const requires=rule.statistic?['preservedMultiplicity',rule.statistic,rule.from==='subject'?'subjectMean':'sample']:
        rule.operator?['subjectIdentity','thresholdInSourceUnit']:rule.op==='Ratio'?['samePopulation','validCount']:['subjectIdentity','validReading'];
      steps.push(transition(step.op,[steps.length],previous,output,requires));
      state=next;previous=output;
    }
    if((threshold!==undefined)!==!!state.operator)throw Error('UNUSED_THRESHOLD');
  }else if(input.kind==='members'){
    names(input.matches,true);names(input.eligible,true);
    if(input.eligible.length&&input.matches.some(x=>!input.eligible.includes(x)))throw Error('OUTSIDE_POPULATION');
    initial={grain:'members',value:'entity',keys,unit:'entity'};
    const nodes=new Map<Role,number>([['rows',0]]);
    for(const {op,keys:target} of path){
      const rule=memberRules.find(r=>r.op===op);
      if(!rule||nodes.has(rule.role))throw Error('UNPROVEN_STEP '+op);
      const inputs=rule.inputs.map(role=>{
        const index=nodes.get(role);
        if(index===undefined)throw Error('MISSING_INPUT '+role);
        return index;
      });
      for(const requirement of rule.requires){
        if(requirement==='all'&&input.eligible.length||
          requirement==='eligible'&&!input.eligible.length||
          requirement==='predicate'&&!input.matches.length)throw Error('INVALID_POPULATION');
      }
      const previous=inputs[0]===0?initial:steps[inputs[0]-1].output;
      const denominator=input.eligible.length?'eligible' as const:'all' as const;
      const output:Shape=rule.role==='distinct'?{grain:'subject',value:'distinct',keys,unit:'entity'}:
        rule.role==='share'?{grain:'group',value:'share',keys:group,unit:'ratio',denominator}:
        {grain:'group',value:'count',keys:group,unit:'count',...(rule.role==='denominator'&&{denominator})};
      if(!isDeepStrictEqual(output.keys,target))throw Error('INVALID_KEYS');
      steps.push(transition(op,inputs,previous,output,[...rule.requires]));
      nodes.set(rule.role,steps.length);
    }
  }else throw Error('UNKNOWN_INPUT');
  const output=steps.at(-1)?.output;
  if(!output)throw Error('EMPTY_PATH');
  return {version:1,input,initial,steps,output};
}

// Replay uses independent facts and the selected path, not claims from the proof.
export function verifyCapability(input:CapabilityFacts,path:Application[],proof:unknown) {
  if(!isDeepStrictEqual(proveCapability(input,path),proof))throw Error('CAPABILITY_MISMATCH');
}
