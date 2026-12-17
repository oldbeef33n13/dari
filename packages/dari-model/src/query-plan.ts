import {generateCount,type CountPlan} from './count-plan.ts';
import {compileConstraint,type Expression} from './count-constraints.ts';
import type {Population,Vocabulary} from './inventory.ts';
import type {Decision} from './native-route.ts';

export type NumericOp='avg'|'min'|'max'|'sum';
export type MeasureOp=NumericOp|'count_distinct';
export type AggregateOp=MeasureOp|'group_count';
export type AggregateBinding={
  grain:'one-per-subject';
  measures:Record<string,{allow:MeasureOp[];label:string;unit:string}>;
  dimensions:Record<string,{label:string;missing:'include'|'exclude'}>;
};
type AggregatePlan={
  subjects:[string];
  where?:Expression;
  precedence?:'and'|'or';
} & ({operation:MeasureOp;field:string}|{operation:'group_count';field?:never}) &
  ({layout:'scalar';group?:never}|{layout:'table';group:{field:string;direction:'asc'|'desc';limit?:number}});
export type SemanticQueryPlan=CountPlan|AggregatePlan;
export type AggregateLanguage={
  operations:Partial<Record<AggregateOp,string[]>>;
  fields:Record<string,string[]>;
  group:string[];
  split?:{words:string[];question:string;overall:string};
  direction:Record<'asc'|'desc',string[]>;
  rank:RegExp;
  modifiers:string[];
  labels:Record<AggregateOp,string>;
  order:{question:string;asc:string;desc:string;defaultDisplay:'asc'|'desc'};
  choose:string;
  empty:string;
  unsupported:string;
};
const name=/^[a-z][a-z0-9_]*$/;
const own=<T>(map:Record<string,T>|undefined,key:string)=>map&&Object.hasOwn(map,key)?map[key]:undefined;
const allowed=new Set(['avg','sum','min','max','count_distinct','group_count']);

// The plan contains semantic keys. Only the published population can supply
// a source, a column, per-subject grain and the allowable operations.
export function generateQuery(plan:SemanticQueryPlan,populations:Record<string,Population>,v:Vocabulary,
  language?:AggregateLanguage):Extract<Decision,{kind:'query'}>|undefined{
  if(plan.operation==='count')return generateCount(plan,populations,v);
  const {operation,where,group}=plan,id=plan.subjects[0];
  const pop=own(populations,id),binding=pop?.aggregate;
  if(!language||!pop||!binding||binding.grain!=='one-per-subject'||pop.identity||!pop.publicCount||
    pop.from!=='from('+pop.publicCount.source+')'||plan.subjects.length!==1||!allowed.has(operation)||
    plan.layout!==(group?'table':'scalar')||!Object.hasOwn(v.nouns,id))return;
  const lookup=(key:string)=>{
    const spec=own(pop.fields,key);
    return spec&&name.test(spec.column)&&pop.publicCount!.fields.includes(key)?spec:undefined;
  };
  const measure=plan.field&&own(binding.measures,plan.field);
  const field=plan.field&&lookup(plan.field);
  if(operation==='group_count'){
    if(!group||plan.field!==undefined)return;
  }else if(!measure||!field||!measure.allow.includes(operation)||
    operation!=='count_distinct'&&field.type!=='integer')return;
  if(where&&(where.terms.length>8||where.terms.some(t=>!lookup(t.field)||
     typeof t.value==='number'&&!Number.isSafeInteger(t.value))||
     where.joins.some(op=>op!=='and'&&op!=='or')||
     where.ambiguous!==(new Set(where.joins).size>1)))return;
  const predicate=where&&compileConstraint(where,pop.fields,plan.precedence);
  if(where&&!predicate)return;
  const aggregate=operation==='group_count'?'count':operation;
  const column=field?field.column:undefined;
  const value=aggregate+'('+(column?'d.'+column:'')+')';
  const label=language.labels[operation];
  const unit=measure?measure.unit:v.nouns[id].unit;
  const begin='data result = query_remote! {\n  let d = '+pop.from+';\n  let rows = d'+
    (predicate?' |> filter('+predicate+')':'')+';\n';
  let source:string;
  let dimension;
  if(group){
    const spec=own(binding.dimensions,group.field),key=lookup(group.field);
    const {limit,direction}=group;
    if(!spec||!key||!['include','exclude'].includes(spec.missing)||!['asc','desc'].includes(direction)||
      limit!==undefined&&(!Number.isSafeInteger(limit)||limit<1||limit>100))return;
    const missing=spec.missing==='include'?'allow_none':'deny_none';
    dimension={column:key.column,missing,direction,limit};
    const title=(measure?measure.label:v.nouns[id].labels[0])+label+(unit?' ('+unit+')':'');
    source=begin+'  let g = rows |> group_by({key:'+missing+'(d.'+key.column+')});\n'+
      '  let ranked = g |> project({key:g.key, n:'+value+'});\n'+
      '  ranked |> order_by('+direction+'(ranked.n), asc(ranked.key))'+(limit?' |> top('+limit+')':'')+'\n};\n'+
      'answer tree! { Answer [Table(data=result, spec={columns:[$.key,$.n], labels:{key:'+
      JSON.stringify(spec.label)+', n:'+JSON.stringify(title)+'}})] };';
  }else{
    const suffix=unit?' '+unit:'';
    const empty=operation==='count_distinct'?'0'+suffix:language.empty;
    source=begin+'  let g = rows |> group_by({});\n  g |> project({n:'+value+'}) |> into_opt()\n};\n'+
      'data val = map_opt(result, $.n);\nanswer tree! { Answer [if is_some(val) [p [UseValue(ref=val)'+
      (suffix?', '+JSON.stringify(suffix):'')+']] else [p ['+JSON.stringify(empty)+']]] };';
  }
  return {kind:'query',semantic:plan,source,capability:[id,operation,plan.field,group?.field].filter(Boolean).join('/'),
    contract:{reference:source,branches:[{source:pop.publicCount.source,distinct:false,filters:where?1:0,
      aggregate:{operation:aggregate,column,dimension},
      comparison:where?{expression:where,index:0,columns:where.terms.map(t=>pop.fields![t.field].column)}:undefined}]}};
}
