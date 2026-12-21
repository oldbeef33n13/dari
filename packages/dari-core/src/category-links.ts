import {scanSource} from './model.ts';
import {present,type Binding} from './compiler.ts';
import {encodeIntent,type IntentType,type QueryExprType} from './model.ts';
import {directDimension} from './table-presentation.ts';
import {tableDetail} from './table-detail.ts';
import type {CategorySource,TableSource} from './runtime.ts';
import type {Node} from './syntax.ts';

// Only the chart ID and captions cross the DSH boundary. The verified member
// and its values are stored with the original table action on the server.
export type CategoryFilter={
 declarationAt?:number;
 preferred?:boolean;
 chartId:string;member:string;labels:string[];values:(string|number|boolean|null)[];
};

function scalar(value:unknown):string|number|boolean|null{
 if(value===null)return null;
 if(typeof value==='boolean'||typeof value==='string'||typeof value==='number'&&Number.isFinite(value))return value;
 throw Error('Not a scalar filter');
}

// Preflight has no runtime values. Only equate identical parameter references,
// literals and constructor expressions. Execution always uses the bound values.
function parameter(node:Node,bindings?:ReadonlyMap<string,Binding>):unknown{
 if(node?.k==='literal')return ['literal',scalar(node.value)];
 if(node?.k==='ref'){
  // A shared input may get a different local @block alias in each query.
  // Follow only compiler-created aliases, never equate different user names.
  const alias=bindings?.get(node.path[0]);
  if(alias?.internal&&node.path.length===1)return parameter(alias.ast,bindings);
  return ['ref',node.path];
 }
 if(node?.k==='call')return ['call',node.name,node.args.map((arg:Node)=>parameter(arg,bindings))];
 throw Error('Unverified category parameter');
}
function rootOnly(e:QueryExprType):boolean{
 if('node' in e)return e.node===0;
 if(e.kind==='call')return e.args.every(rootOnly);
 if(e.kind==='binary')return rootOnly(e.left)&&rootOnly(e.right);
 if(e.kind==='unary'||e.kind==='subnet')return rootOnly(e.value);
 return e.kind==='parameter'||e.kind==='literal';
}
type Input={binding:Binding;parameters?:unknown[];bindings?:ReadonlyMap<string,Binding>};
// Compare checked predicates and bound parameters. A proved optional to-one
// lookup may enrich each row, but a required match or predicate on the joined
// side changes the population and must not be silently discarded.
function scope(q:IntentType,input:Input,nonNullKey?:string){
 if(q.source.kind!=='scan'||scanSource(q).root!==0||scanSource(q).pair)throw Error('Ambiguous scope');
 const steps=q.steps.filter(s=>{
  if(s.kind==='connect'&&(!s.allowMissing||s.required))throw Error('Required join');
  if(s.kind!=='filter')return false;
  const e=s.predicate;
  if(!rootOnly(e))throw Error('Dependent filter');
  // A non-null category already implies this exact predicate. Keep all
  // other predicates intact, including null checks on unrelated columns.
  return !(nonNullKey&&e.kind==='call'&&e.name==='is_some'&&e.args.length===1&&
   e.args[0].kind==='member'&&e.args[0].node===scanSource(q).root&&e.args[0].member.id===nonNullKey);
 }).map((s,i)=>({...s,id:'filter_'+i}));
 const encoded=encodeIntent({...q,source:{...q.source,nodes:[{...scanSource(q).nodes[0],id:'source'}]},steps});
 const values=Array.from(encoded.parameterTypes,([i,type])=>{
  if(encoded.constants.has(i))return [i,scalar(encoded.constants.get(i))];
  if(!input.parameters)return [i,parameter(input.binding.parameters![i],input.bindings)];
  const value=input.parameters[i],codec=present(type).codec;
  return [i,scalar(codec&&value!=null?codec.encode(value):value)];
 });
 return JSON.stringify([encoded.json,values]);
}

function mapping(source:Input&{column:string},table:Input,targets:string[],nonNull:boolean){
 const q=source.binding.intent,detail=table.binding.intent&&tableDetail(table.binding.intent);
 if(!q||!detail||!table.binding.includeTotal||table.binding.pivot||q.source.kind!=='regroup')return;
 const [group,projection,...tail]=q.steps;
 if(group?.kind!=='group_by'||group.value.kind!=='record'||Object.keys(group.value.fields).length!==1||
    projection?.kind!=='project'||projection.value.kind!=='record'||tail.some(s=>s.kind!=='order_by'&&s.kind!=='take'))return;
 const field=projection.value.fields[source.column];
 const column=field&&directDimension(q,field);
 if(!column)return;
 const {member}=column;
 const {leaf,fields,origin}=detail;
 if(!member.capabilities?.filters.includes('Eq')||scanSource(leaf).nodes[scanSource(leaf).root]?.dataset.id!==member.owner)return;
 for(const target of targets){
  const field=origin(fields[target]);
  const ref=field?.kind==='call'&&field.name==='deny_none'?field.args[0]:field;
  if(ref?.kind!=='member'||ref.node!==scanSource(leaf).root||ref.member.id!==member.id)return;
 }
 const nonNullKey=nonNull?member.id:undefined;
 for(const projected of Object.values(detail.source)){
  if(projected.kind!=='call'||projected.name!=='deny_none')continue;
  const ref=projected.args[0];
  if(ref.kind!=='member'||ref.node!==scanSource(leaf).root||ref.member.id!==nonNullKey)return;
 }
 if(scope(q.source.inputs[0],source,nonNullKey)!==scope(leaf,table,nonNullKey))return;
 const type=present(member.type);
 let base=type;
 while(base.kind==='nominal'&&base.inner)base=base.inner;
 const variants=type.codec?.variants;
 if(!variants&&!(base.kind==='scalar'&&['String','Bool','Int','Float'].includes(base.name??'')))return;
 return {member,type,variants};
}

export function canLinkCategory(source:{binding:Binding;column:string},target:{binding:Binding;field?:string},
 bindings?:ReadonlyMap<string,Binding>):boolean{
 try{
  const type=source.binding.result?.element.fields?.[source.column];
  return !!mapping({...source,bindings},{...target,bindings},target.field===undefined?[]:[target.field],!!type&&type.kind!=='option');
 }catch{return false;}
}

// Select exactly the same scope for static advice and for the runtime proof.
export function categoryRules(source:Pick<CategorySource,'name'|'column'|'view'|'interactions'>,table:Pick<TableSource,'name'|'view'>){
 const rules=(source.interactions??[]).filter(i=>i.kind==='filter'&&i.source===source.name&&i.field===source.column);
 const local=rules.filter(i=>i.view&&i.view===source.view);
 const selected=local.length?local:rules.filter(i=>!i.view);
 const matching=selected.filter(i=>i.target===table.name||i.target===table.view);
 if(!matching.length&&selected.some(i=>i.mode!=='off'&&i.mode!=='prefer'))return;
 return matching;
}

function match(source:CategorySource,table:TableSource):CategoryFilter|undefined{
 if(table.serverPage===false)return;
 // A declaration may narrow a proved mapping. Matching two labels or
 // projecting a different dimension from the same dataset is insufficient.
 const matching=categoryRules(source,table);
 if(!matching||matching.some(i=>!i.valid||i.mode==='off'))return;
 const nonNull=source.categories.every(({index})=>source.rows[index][source.column]!=null);
 const proof=mapping(source,table,matching.map(rule=>rule.targetField!),nonNull);
 if(!proof)return;
 const {member,type,variants}=proof;
 const values=source.categories.map(({index})=>{
  const raw=source.rows[index][source.column];
  const value=scalar(raw!=null&&type.codec?type.codec.encode(raw):raw);
  if(value===null?member.type.kind!=='option':variants&&(typeof value!=='string'||!variants.includes(value)))
   throw Error('Invalid grouping value');
  return value;
 });
 if(!values.length||new Set(values).size!==values.length)return;
 return {chartId:source.chartId,member:member.symbol,labels:source.categories.map(c=>c.label),values,
  ...(matching.length?{declarationAt:matching[0].targetAt}:{}),
  ...(matching.some(rule=>rule.mode==='prefer')?{preferred:true}:{})};
}

export function categoryFilters(sources:CategorySource[],table:TableSource):CategoryFilter[]{
 return sources.flatMap(source=>{
  try{const filter=match(source,table);return filter?[filter]:[];}
  catch{return [];} // Optional linkage must not affect the original query or table.
 });
}
