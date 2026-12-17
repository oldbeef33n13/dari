import {describeCount} from './count-plan.ts';
import {countKnowledge} from './count-knowledge.ts';
import {isDeepStrictEqual} from 'node:util';
import {countReader,type Reading,type Vocabulary} from './semantic-count.ts';
import type {Decision} from './native-route.ts';
import type {Population} from './inventory.ts';

const key={type:'string'};
export const proposalSchema={
  type:'object',additionalProperties:false,required:['request','subjects'],
  properties:{
    request:key,
    subjects:{type:'array',maxItems:6,items:key},
    scope:{type:'object',additionalProperties:false,required:['kind','name'],
      properties:{kind:key,name:key}},
    filters:{type:'array',maxItems:8,items:{type:'object',additionalProperties:false,
      required:['field','op','value'],properties:{field:key,op:key,value:{anyOf:[key,{type:'integer'}]}}}},
    logic:{type:'string',enum:['and','or']}
  }
};
export type Proposal={catalog:string;unmatched?:boolean;scopePossible?:boolean;shape?:string;contract?:import('./semantic-proof.ts').CountContract;knowledge:()=>string|undefined;accept:(candidate:unknown)=>Decision|undefined};
export type Assistance={
  language:Vocabulary;
  proofLanguage?:Vocabulary;
  implicitScopes:string[];
  signals:string[];
};
function record(value:unknown,keys:string[]):value is Record<string,unknown>{
  return !!value&&typeof value==='object'&&!Array.isArray(value)&&Object.getPrototypeOf(value)===Object.prototype&&
    Object.keys(value).every(k=>keys.includes(k));
}

// The model nominates a semantic interpretation. It cannot supply an
// executable expression, rewrite the question, authorize itself or skip spans.
export function assistedCounts(populations:Record<string,Population>,settings:Assistance,
  compile:(frame:Reading,choice?:string)=>Decision|undefined){
  const {language:v,implicitScopes,signals}=settings;
  const read=countReader(v);
  const evidence=settings.proofLanguage&&countReader(settings.proofLanguage);
  // Exact catalog labels are aliases only when unambiguous across both
  // namespaces. An alias can never override the independently read subject.
  const symbols=new Map<string,string|null>();
  for(const id of Object.keys(populations)){
    for(const name of [id,...v.nouns[id].labels]){
      symbols.set(name,symbols.has(name)&&symbols.get(name)!==id?null:id);
    }
  }
  const catalog=JSON.stringify({
    subjects:Object.fromEntries(Object.entries(populations).map(([id,p])=>[id,{
      labels:v.nouns[id].labels,scopes:Object.keys(p.scopes??{}),fields:Object.keys(p.fields??{})
    }])),
    fields:v.constraints?.fields,ops:v.constraints?.comparisons
  });
  return (text:string,choice?:string):Decision|undefined=>{
    if(!signals.some(word=>text.includes(word))||!Object.values(v.nouns).some(n=>n.labels.some(w=>text.includes(w))))return;
    const gaps=new Set<number>();
    const gap=(i:number)=>gaps.add(i);
    const unbound=read(text,undefined,gap);
    if(unbound){
      const initial=compile(unbound,choice);
      if(initial?.kind==='confirm'||choice)return initial;
    }
    // Only original text may authorize a native reference. The model cannot
    // supply a scope lookup, selection or any of its own filters as evidence.
    const original=unbound??evidence?.(text,undefined,gap);
    // Only invite a model to resolve a missing scope when a legal span
    // would complete the grammar. This probe never selects or resolves it.
    function possibleScope(){
      for(const offset of gaps){
        const part=text.slice(offset).match(/^[\p{L}\p{N}_-]{2,64}/u)?.[0];
        if(!part)continue;
        for(const kind of implicitScopes)for(let n=2;n<=part.length;n++){
          const ref={kind,name:part.slice(0,n)};
          const f=read(text,ref)??evidence?.(text,ref);
          if(f?.scope?.name===ref.name&&!f.group&&!f.predicate&&!f.expr?.ambiguous&&
            f.subjects.every(id=>Object.hasOwn(populations[id]?.scopes??{},kind)))return true;
        }
      }
      return false;
    }
    const expected=original&&compile(original,choice);
    if(expected?.kind==='confirm'||choice&&expected)return expected;
    const contract=expected?.kind==='query'&&!expected.authorize?expected.contract:undefined;
    const shape=expected?.kind==='query'&&expected.semantic?.operation==='count'&&!original?.expr?.ambiguous
      ?describeCount(expected.semantic):undefined;
    const accept=(candidate:unknown)=>{
      if(!record(candidate,['request','subjects','scope','filters','logic']))return;
      const {scope,subjects,filters,logic}=candidate;
      if(!Array.isArray(subjects)||!subjects.length||subjects.length>6)return;
      const canonical=subjects.map(name=>typeof name==='string'?symbols.get(name):undefined);
      if(canonical.some(id=>!id))return;
      let reference;
      if(scope!==undefined){
        if(!record(scope,['kind','name'])||typeof scope.name!=='string'||typeof scope.kind!=='string'||
           !/^[\p{L}\p{N}_-]{2,64}$/u.test(scope.name)||!text.includes(scope.name))return;
        if(implicitScopes.includes(scope.kind))reference={kind:scope.kind,name:scope.name};
      }
      // When the ordinary grammar already covers the scope it always takes
      // precedence. A bare entity mention needs the proposed span and a real
      // domain resolver; no fuzzy or partial directory match is allowed.
      const frame=original??(reference&&(read(text,reference)??evidence?.(text,reference)));
      if(!frame||frame.group||frame.predicate||frame.expr?.ambiguous||
         !isDeepStrictEqual(canonical,frame.subjects)||
         !isDeepStrictEqual(scope,frame.scope?{kind:frame.scope.value,name:frame.scope.name}:undefined)||
         !isDeepStrictEqual(filters,frame.expr?.terms)||logic!==frame.expr?.joins[0])return;
      if(reference&&frame.subjects.some(id=>!Object.hasOwn(populations[id]?.scopes??{},reference.kind)))return;
      // The proposal never replaces original evidence. Rebuild the typed
      // plan from the verified frame, including any required scope resolver.
      const verified=compile(frame);
      return verified?.kind==='query'?verified:undefined;
    };
    return {kind:'manual',reason:'候选无法证明时保留全部用户要求，使用原生查询。',proposal:{catalog,unmatched:!original,scopePossible:!original&&possibleScope(),shape,contract,accept,knowledge:()=>countKnowledge(text,v,populations)}};
  };
}
