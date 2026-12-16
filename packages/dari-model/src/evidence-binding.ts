import {isDeepStrictEqual as same} from 'node:util';
import {compileRequest,interpretRequest,type RequestContract,type RequestExtension} from './request-contract.ts';
import type {SessionLike} from './host.ts';
import type {DomainProvider,Rows} from './domain-runtime.ts';
import {fingerprint} from './semantic-decision.ts';
import {verifyRatio} from './result-facts.ts';

export type EvidenceBinding={
  group:string[];subject:string;members:string;base:string;witness:string;
  seconds:number;measureFields:string[];measures:{port:string;fields:string[];operator:string;above:number;stream:string;joins:string[]}[];
};
type Plan=ReturnType<DomainProvider['compile']>;
function requireEvidence(test:unknown,code='EVIDENCE_MISMATCH'):asserts test{
  if(!test)throw Error(code);
}
function names(values:unknown){
  return Array.isArray(values)&&values.length>0&&values.length<=16&&new Set(values).size===values.length&&
    values.every(x=>typeof x==='string'&&/^[a-z][a-z0-9_]{0,63}$/.test(x)&&!Object.hasOwn(Object.prototype,x));
}

// Closed binding for a retained population and a nullable witness. Identifiers
// index compiler facts only. They are never interpolated into a query.
export function bindPopulation(request:RequestContract,extension:RequestExtension|undefined,input:EvidenceBinding){
  const spec=compileRequest(request,extension);
  const goals=spec.output?.goals;
  const b=structuredClone(input);
  requireEvidence(Array.isArray(goals)&&goals.length===1&&names(goals)&&Object.keys(spec.output!).length===1&&
    b&&same(Object.keys(b).sort(),['base','group','measureFields','measures','members','seconds','subject','witness'])&&
    names(b.group)&&names(b.measureFields)&&b.measureFields.length===2&&names([...b.group,b.subject,...b.measureFields])&&names([goals[0],b.members,b.base,b.witness])&&
    Number.isSafeInteger(b.seconds)&&b.seconds>0&&Array.isArray(b.measures)&&b.measures.length===2&&
    b.measures.every(m=>m&&same(Object.keys(m).sort(),['above','fields','joins','operator','port','stream'])&&
      names([m.port,m.stream])&&names(m.fields)&&Number.isFinite(m.above)&&['mean','meanRatio','ratioOfSums','max'].includes(m.operator)&&
      Array.isArray(m.joins)&&m.joins.length<=12&&m.joins.every(j=>typeof j==='string'&&j.length<=160))&&
    b.measures[0].port===b.base&&b.measures[1].port!==b.base,'INVALID_EVIDENCE_BINDING');
  const goal=goals[0],identity=[...b.group,b.subject];
  const proofs=new Set(['goal:'+goal,'subject:'+b.subject,'members:'+b.members,'window:'+b.seconds,
    ...b.group.map(k=>'group:'+k),...b.measures.map(m=>'measure:'+m.port)]);
  requireEvidence(Object.values(spec.coverage.links).every(link=>proofs.has(link)),'INVALID_EVIDENCE_PROOF');
  const ratio={value:'share',numerator:'hits',denominator:'total',unknown:'unknown'};
  const receipt={id:spec.id,version:spec.version,digest:fingerprint([spec,b]),group:b.group,
    subject:b.subject,denominator:b.base,missing:'separate',unknownInDenominator:true,seconds:b.seconds,
    thresholds:b.measures.map(m=>({port:m.port,above:m.above}))};
  function verify(plan:Plan,provider:DomainProvider){
    const e=plan.evidence as {keys:string[];bindings:Record<string,unknown>;details:Record<string,string[]>;
      portKeys?:Record<string,string[]>;definition:{recipes:Record<string,{population?:unknown}>}};
    requireEvidence(same(e.keys,b.group)&&same(e.portKeys?.[b.members]??e.keys,b.group)&&
      same(e.details[goal],[b.members])&&plan.drillable.includes(goal)&&
      same(provider.definitions?.ratios?.[goal],ratio)&&
      same(e.definition.recipes[goal]?.population,{port:b.members,subject:b.subject,keys:b.group}));
    const {since,until}=e.bindings;
    requireEvidence(typeof since==='number'&&typeof until==='number'&&Number.isSafeInteger(until)&&
      until%86400===0&&until-since===b.seconds,'WINDOW_MISMATCH');
    const nodes=new Map((plan.operators as {id:string;derivation:Record<string,unknown>}[]).map(o=>[o.id,o.derivation]));
    function node(id:string,operator:string,inputs?:string[],keys?:string[]){
      const d=nodes.get(id);
      requireEvidence(plan.steps.includes(id)&&d?.operator===operator&&(!inputs||same(d.inputs,inputs))&&(!keys||same(d.keys,keys)));
      return d;
    }
    node(goal,'PopulationShare',[b.members],b.group);
    const retained=node(b.members,'LeftWitness',[b.base,b.witness],identity);
    requireEvidence(retained.missing==='separate'&&retained.retained===b.base);
    requireEvidence(node(b.witness,'Exists',[b.measures[1].port],identity).reading===b.measureFields[1]);
    for(const m of b.measures){
      const d=node(m.port,m.operator,[m.stream],m.port===b.base?identity:undefined);
      requireEvidence(same(d.fields,m.fields));
      if(m.port===b.base)requireEvidence(d.reading===b.measureFields[0]);
      const threshold=typeof d.above==='string'?e.bindings[d.above]:d.above;
      requireEvidence(threshold===m.above,'THRESHOLD_MISMATCH');
      requireEvidence(same(node(m.stream,'Window').joins??[],m.joins));
    }
  }
  function key(row:Rows[number],fields:string[]){
    const values=fields.map(k=>row[k]);
    requireEvidence(values.every(v=>typeof v==='string'||Number.isSafeInteger(v)),'INVALID_IDENTITY');
    return JSON.stringify(values);
  }
  function verifyRows(rows:Rows){
    const seen=new Set<string>();
    for(const row of rows){
      const id=key(row,b.group);
      requireEvidence(!seen.has(id),'DUPLICATE_GROUP');
      seen.add(id);
      verifyRatio(row,ratio);
    }
  }
  function verifyMembers(point:Rows[number],members:unknown){
    requireEvidence(Array.isArray(members)&&members.length===point.total,'INVALID_MEMBERS');
    const seen=new Set<string>();
    let hits=0,unknown=0;
    for(const member of members){
      const id=key(member,identity);
      requireEvidence(!seen.has(id)&&b.group.every(k=>member[k]===point[k])&&[0,1,null].includes(member.hit),'INVALID_MEMBERS');
      const left=member[b.measureFields[0]],right=member[b.measureFields[1]];
      requireEvidence(Number.isFinite(left)&&(right===null||Number.isFinite(right)),'INVALID_MEMBERS');
      const expected=right===null?null:Number(left>b.measures[0].above&&right>b.measures[1].above);
      requireEvidence(member.hit===expected,'INVALID_MEMBERS');
      seen.add(id);
      hits+=Number(member.hit===1);unknown+=Number(member.hit===null);
    }
    requireEvidence(hits===point.hits&&unknown===point.unknown,'INVALID_MEMBERS');
  }
  return {goal,receipt,verify,verifyRows,verifyMembers,match:(session:SessionLike)=>interpretRequest(session,spec)};
}
export type PopulationBinding=ReturnType<typeof bindPopulation>;
