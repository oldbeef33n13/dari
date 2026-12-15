import {bindPopulation,type EvidenceBinding} from './evidence-binding.ts';
import {bindRequest} from './adapters/request-bindings.ts';
import type {RequestContract,RequestExtension} from './request-contract.ts';
import {semanticPublication,type SemanticManifest} from './snapshot-publication.ts';
import type {Expression} from './semantic-expression.ts';
import {fingerprint,type Intent,type Ratio} from './semantic-decision.ts';

type Indicator={label:string;expression:Expression};
export type DomainDefinition=Omit<SemanticManifest,'bindings'|'permissions'|'indicators'|'definitions'> & {
  evidenceBinding?:EvidenceBinding;requestContract?:RequestContract;permissions?:string[];indicators?:Record<string,Indicator>;intents?:Record<string,Intent>;rules?:Record<string,unknown>;
};
export type Extension={
  domain:string;baseVersion:string;version:string;requestExtension?:RequestExtension;
  indicators?:Record<string,Indicator>;labels?:Record<string,string>;
  intents?:Record<string,Intent>;defaults?:Record<string,string>;
};
type Inputs={release?:{generation:number;digest:string};domain:DomainDefinition;extension?:Extension;data:Parameters<typeof semanticPublication>[1];
  bindings:SemanticManifest['bindings'];permissions:string[]};
function ensure(ok:unknown,code:string):asserts ok{if(!ok)throw Error(code)}
function fields(o:unknown,allowed:string[]){
  ensure(o&&Object.getPrototypeOf(o)===Object.prototype&&Object.keys(o).every(k=>allowed.includes(k)),'INVALID_DEFINITION');
}
function name(s:string){
  ensure(typeof s==='string'&&/^[a-z][a-z0-9_]{0,63}$/.test(s)&&!Object.hasOwn(Object.prototype,s)&&
    !['expression','temporal'].includes(s)&&!s.startsWith('named_'),'INVALID_NAME');
}
function label(s:string){
  ensure(typeof s==='string'&&s.trim()&&s.length<=256&&!/[\p{Cc}\p{Cf}]/u.test(s),'INVALID_LABEL');
}
function dictionary(o:unknown){
  ensure(o!==null&&typeof o==='object'&&Object.getPrototypeOf(o)===Object.prototype,'INVALID_DEFINITION');
  for(const key of Object.keys(o))name(key);
}

// Install only from the host. X can describe business expressions over N's
// published fields, but cannot introduce source columns, permissions or SQL.
export function definitionPublication(input:Inputs){
  const {domain:n,extension:x,bindings,permissions}=structuredClone({
    domain:input.domain,extension:input.extension,bindings:input.bindings,permissions:input.permissions});
  fields(n,['permissions','id','version','catalog','tables','temporal','semantics','indicators','intents','rules','requestContract','evidenceBinding']);
  name(n.id);label(n.version);
  ensure(Array.isArray(permissions)&&(n.permissions??[]).every(p=>permissions.includes(p)),'MISSING_PERMISSION');
  if(x!==undefined){
    fields(x,['domain','baseVersion','version','indicators','labels','intents','defaults','requestExtension']);
    ensure(x.domain===n.id&&x.baseVersion===n.version,'EXTENSION_MISMATCH');
    label(x.version);
  }
  const bound=n.evidenceBinding===undefined?undefined:bindPopulation(n.requestContract!,x?.requestExtension,n.evidenceBinding);
  if(!bound&&(n.requestContract!==undefined||x?.requestExtension!==undefined)){
    bindRequest(n.id,n.requestContract,x?.requestExtension);
  }
  for(const map of [n.catalog,n.indicators,n.intents,x?.indicators,x?.intents,x?.labels,x?.defaults]){
    if(map!==undefined)dictionary(map);
  }
  const catalog={...n.catalog};
  const indicators:Record<string,Expression>={};
  const ratios:Record<string,Ratio>={};
  const share={value:'share',numerator:'hits',denominator:'total',unknown:'unknown'};
  for(const key of Object.keys(catalog))if(Object.hasOwn(n.semantics.shares,key))ratios[key]=share;
  if(n.semantics.expressions)ratios.expression=share;
  for(const source of [n.indicators,x?.indicators]){
    for(const [key,item] of Object.entries(source??{})){
      fields(item,['label','expression']);
      ensure(!Object.hasOwn(catalog,key),'DUPLICATE_INDICATOR');
      catalog[key]=item.label;
      indicators[key]=item.expression;
      ratios[key]=share;
    }
  }
  for(const [key,text] of Object.entries(x?.labels??{})){
    ensure(Object.hasOwn(catalog,key),'UNKNOWN_GOAL');
    catalog[key]=text;
  }
  ensure(Object.keys(catalog).length&&Object.keys(catalog).length<=128,'INVALID_CATALOG');
  Object.values(catalog).forEach(label);
  const intents:Record<string,Intent>={...n.intents};
  for(const [key,intent] of Object.entries(x?.intents??{})){
    ensure(!Object.hasOwn(intents,key),'DUPLICATE_INTENT');
    intents[key]=intent;
  }
  const managed=new Set<string>();
  for(const [key,intent] of Object.entries(intents)){
    fields(intent,['question','kind','preferred','options','compare']);
    label(intent.question);
    ensure(Array.isArray(intent.options)&&intent.options.length<=16&&
      (intent.compare===undefined||typeof intent.compare==='boolean')&&
      (intent.kind===undefined||['NeedsDecision','Ambiguous','NeedsInput'].includes(intent.kind)),'INVALID_DECISION');
    const choices=new Set<string>();
    for(const option of intent.options){
      fields(option,['goal','label','effect']);
      label(option.label);label(option.effect);
      ensure(Object.hasOwn(catalog,option.goal)&&!choices.has(option.goal),'INVALID_DECISION');
      ensure(!managed.has(option.goal),'DUPLICATE_DECISION_TARGET');
      managed.add(option.goal);
      choices.add(option.goal);
    }
    if(intent.preferred!==undefined)ensure(choices.has(intent.preferred),'INVALID_DEFAULT');
    if(Object.hasOwn(x?.defaults??{},key))ensure(choices.has(x!.defaults![key]),'INVALID_DEFAULT');
  }
  for(const key of Object.keys(x?.defaults??{}))ensure(Object.hasOwn(intents,key),'UNKNOWN_INTENT');
  const {since,until}=bindings;
  const thresholds=Object.fromEntries(Object.entries(n.semantics.measures)
    .filter(([,metric])=>metric.above!==undefined)
    .map(([id,metric])=>[id,typeof metric.above==='string'?bindings[metric.above]:metric.above]));
  const definitions={version:n.version,ratios,intents,defaults:x?.defaults,
    rules:{...(input.release&&{release:input.release}),domain:n.rules??{},extension:x?.version,revision:fingerprint([n,x,thresholds]),since,until,thresholds,
      time:n.semantics.current?'current':'window',group:n.semantics.group,subject:n.semantics.subject,indicators,labels:catalog,missing:'three-valued expressions'}};
  const publication=semanticPublication({...n,catalog,indicators,bindings,permissions,definitions},input.data);
  return {...publication,async open(tenant:string){
    const provider=await publication.open(tenant);
    try{
      if(bound){
        ensure(Object.hasOwn(catalog,bound.goal)&&!managed.has(bound.goal),'INVALID_EVIDENCE_TARGET');
        provider.request=bound;
      }
      for(const goal of Object.keys(catalog)){
        const plan=provider.compile([goal]);
        if(bound?.goal===goal)bound.verify(plan,provider);
      }
      for(const spec of Object.values(intents)){
        if(spec.compare&&spec.options.length>1)provider.compile(spec.options.map(o=>o.goal));
      }
      return provider;
    }catch(e){await provider.close();throw e}
  }};
}
