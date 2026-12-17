import {assistedCounts,type Assistance} from './assisted-count.ts';
import type {Reading} from './semantic-count.ts';
import {aggregateReader} from './aggregate-reader.ts';
import {generateQuery,type AggregateBinding,type AggregateLanguage} from './query-plan.ts';
import type {Fields} from './count-constraints.ts';
import {countReader,type Vocabulary} from './semantic-count.ts';
import type {Decision,Interpretation} from './native-route.ts';
import type {ToolExec} from './host.ts';

// N supplies trusted expressions, never generated from user or model fragments.
export interface Population {
  from:string;
  aggregate?:AggregateBinding;
  publicCount?:{source:string;fields:string[]};
  fields?:Fields;
  identity?:string;
  groups?:Record<string,{scope:string;bind:(scope:string,exec:ToolExec)=>Promise<Record<string,string|number>>}>;
  scopes?:Record<string,(name:string)=>{expression:string;predicate:string;authorize:(exec:ToolExec)=>Promise<void>}>;
  conditions?:Record<string,string>;
}
export type {Vocabulary} from './semantic-count.ts';

export function inventory(populations:Record<string,Population>,v:Vocabulary,assistance?:Assistance,language?:AggregateLanguage):Interpretation{
  const read=countReader(v);
  for(const [id,noun] of Object.entries(v.nouns)){
    if(!noun.labels.length||!noun.unit||!Object.hasOwn(populations,id)&&!v.decisions?.[id])throw Error('INVALID_POPULATION');
  }
  for(const q of Object.values(v.decisions??{})){
    if(!q.question||Object.keys(q.options).length<2)throw Error('INVALID_DECISION');
    for(const value of Object.values(q.options)){
      if(value&&(!Object.hasOwn(populations,value.population)||!v.nouns[value.population]||
         value.condition&&!Object.hasOwn(populations[value.population].conditions??{},value.condition)))throw Error('INVALID_DECISION');
    }
  }
  const aggregate=language&&aggregateReader(populations,v,language);
  const assist=assistance&&assistedCounts(populations,assistance,compile);
  return (text,choice):Decision|undefined=>{
    const frame=read(text);
    if(!frame){
      const measure=aggregate?.(text,choice);
      if(measure)return measure;
      const proposal=assist?.(text,choice);
      if(proposal)return proposal;
      const reason=v.manual(text);
      if(reason)return {kind:'manual',reason};
      return;
    }
    return compile(frame,choice);
  };
  function compile(frame:Reading,choice?:string):Decision|undefined{
    const unsupported:Decision={kind:'manual',proofRequired:true,reason:'UNPROVEN 无法证明全部计数要求。请保留原文并向用户确认无法确定的范围和口径。'};
    const {subject,subjects,group,scope:ref,predicate,expr,mode}=frame;
    const multi=subjects.length>1;
    let precedence:'and'|'or'|undefined;
    if(expr?.ambiguous){
      const q=v.clarification?.precedence;
      if(!q)return unsupported;
      if(choice!==q.and&&choice!==q.or)
        return {kind:'confirm',question:q.question,choices:[q.and,q.or]};
      precedence=choice===q.and?'and':'or';
    }
    if(mode==='ask'){
      const q=v.clarification?.mode;
      if(!q||choice===q.combined)return unsupported;
      if(choice!==q.separate)return {kind:'confirm',question:q.question,choices:[q.separate,q.combined]};
    }
    if(mode==='combined')return unsupported;
    // Resolve at most one open slot per explicit choice. Do not apply one
    // answer to multiple branches or infer a combined denominator.
    const open=subjects.filter(id=>Object.hasOwn(v.decisions??{},id));
    if(multi&&open.length>1)return unsupported;
    const slot=multi?open[0]:subject;
    let id=subject;
    let condition:string|undefined;
    const decision=slot?v.decisions?.[predicate?slot+'/'+predicate:slot]:undefined;
    if(decision){
      if(!choice||!Object.hasOwn(decision.options,choice))
        return {kind:'confirm',question:decision.question,choices:Object.keys(decision.options)};
      const selected=decision.options[choice];
      if(!selected)return unsupported;
      id=selected.population;
      condition=selected.condition;
    }else if(predicate){
      const pending=v.decisions?.[subject];
      if(pending)return {kind:'confirm',question:pending.question+' 请同时说明条件的判定口径。',choices:[]};
      return unsupported;
    }
    if(!Object.hasOwn(populations,id))return unsupported;
    const pop=populations[id];
    if(group){
      const target=pop.groups?.[group];
      if(expr||!target||!ref?.name||ref.value!==target.scope||condition)return unsupported;
      const name=ref.name;
      return {kind:'plan',capability:[id,'count',group].join('/'),scope:name,bind:exec=>target.bind(name,exec)};
    }
    if(ref&&!ref.name)return unsupported;
    return generateQuery({operation:'count',subjects:multi?subjects.map(key=>key===slot?id:key):[id],
      layout:multi?'separate':'single',condition,where:expr,precedence,
      scope:ref?.name?{kind:ref.value,name:ref.name}:undefined},populations,v)??unsupported;
  };
}
