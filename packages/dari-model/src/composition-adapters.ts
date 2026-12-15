import {capabilityRules,memberRules,type MemberFacts,type State} from './capability-model.ts';
import {solveComposition,type CompositionRule,type CompositionResult} from './composition-engine.ts';
import type {BusinessPolicy,ScorePolicy} from './business-policy.ts';

export type Selected=Extract<CompositionResult,{status:'Proven'}>;
export function proven(result:CompositionResult):Selected{
  if(result.status!=='Proven')throw Error(result.code);
  return result;
}

// Each invocation binds a single measure, grain, scope, unit and clock.
// Never merge similarly named columns from independent sources.
type ReductionGoal={
  value:'reading'|'share'|'count';
  statistic?:State['statistic'];operator?:State['operator'];weight?:State['weight'];
};
const sampleRules:CompositionRule[]=capabilityRules.map(r=>{
  const decisions:Record<string,string>={};
  if(r.statistic)decisions.statistic=r.statistic;
  if(r.operator)decisions.operator=r.operator;
  if(r.to==='group'&&r.statistic==='mean')decisions.weight=r.from;
  return {id:[r.op,r.from,r.to].join(':'),inputs:[r.from+'.'+r.input],output:r.to+'.'+r.output,
    requires:[...(r.statistic?[r.statistic]:[]),...(r.from==='subject'&&r.statistic?['repeatMean']:[])],
    loses:r.to==='group'&&r.from!=='group'?['rowIdentity']:[],decisions};
});

export function searchReduction(goal:ReductionGoal,permissions:{maximum:boolean;mean:boolean;repeatMean:boolean}){
  const decisions:Record<string,string>={};
  if(goal.statistic)decisions.statistic=goal.statistic;
  if(goal.operator)decisions.operator=goal.operator;
  if(goal.weight)decisions.weight=goal.weight;
  return solveComposition({sources:['sample.raw'],targets:['group.'+goal.value],rules:sampleRules,
    permissions:[...(permissions.maximum?['max']:[]),...(permissions.mean?['mean']:[]),
      ...(permissions.repeatMean?['repeatMean']:[])],decisions});
}
export function reductionSteps(result:Selected,keys:string[],subject:string){
  return result.selected.steps.map(step=>{
    const rule=capabilityRules[sampleRules.findIndex(r=>r.id===step.id)];
    if(!rule)throw Error('UNKNOWN_REDUCTION');
    return {op:rule.op,keys:rule.to==='subject'?[...keys,subject]:[...keys],
      field:rule.input==='reading'&&rule.statistic?'subject':'sample'};
  });
}

export function searchMembers(input:MemberFacts,kind:string,also?:string[]){
  const permissions=['scope','identity','samePopulation',input.eligible.length?'eligible':'all'];
  if(input.matches.length)permissions.push('predicate');
  const target=kind==='matching'?'numerator':kind==='count'?'denominator':kind==='share'?'share':undefined;
  if(!target)throw Error('UNKNOWN_MEMBER_GOAL');
  const rules:CompositionRule[]=memberRules.map(r=>({id:r.op,inputs:r.inputs,output:r.role,requires:r.requires}));
  const targets=[target];
  if(also){
    if(kind!=='share'||input.eligible.length||!also.length)throw Error('INCOMPATIBLE_POPULATION');
    const alias=(role:string)=>role==='share'||role==='numerator'?role+'.second':role;
    for(const r of memberRules)if(alias(r.role)!==r.role)
      rules.push({id:r.op+'.second',inputs:r.inputs.map(alias),output:alias(r.role),requires:r.requires});
    targets.push(alias(target));
  }
  return proven(solveComposition({sources:['rows'],targets,permissions,rules}));
}

export function memberSteps(result:Selected,second=false){
  return result.selected.steps.filter(s=>second?!['numerator','share'].includes(s.output):!s.output.endsWith('.second'))
    .map(s=>s.id.replace(/\.second$/,''));
}

type Policy=BusinessPolicy|ScorePolicy;
const port=(p:{id:string;version:number})=>p.id+'@'+p.version;
// Versioned policy dependencies are AND inputs. Leaf predicates have already
// passed policyCatalog; ordering here cannot authorize a new policy or join.
export function searchScore(policy:ScorePolicy,nodes:Policy[]){
  const result=proven(solveComposition({sources:[],targets:[port(policy)],
    rules:[...nodes,policy].map(p=>({id:p.id,output:port(p),
      inputs:p.result==='score'?p.terms.map(port):[]}))}));
  const byId=new Map(nodes.map(n=>[n.id,n]));
  const ordered=result.selected.steps.slice(0,-1).map(s=>byId.get(s.id)!);
  if(ordered.length!==nodes.length||ordered.some(n=>!n||n.subject!==policy.subject||n.result==='count'))
    throw Error('INCOMPATIBLE_SCORE_INPUT');
  return {ordered,result};
}
