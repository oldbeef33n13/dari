import {intentInputs,scanSource} from '@local/dari-core';
import {
 check,decodeTableRows,encodeIntent,MAX_RESULT_ROWS,present,proofTarget,tableDetail,verifyReceipt,
 type Binding,type CheckOptions,type IntentType,type ModelCheckPort,type ModelExecutionPort,type QueryExprType,type RemoteResult,type TableSource
} from '@local/dari-core';
import {tableFormatter} from './dari-host.ts';
import {unionKindIndex,unionPageIntent,unionResultFields} from './union-page.ts';
import {addresses,originalFields,profileProjection,type TableProfiles} from './table-profiles.ts';
import {tableOperations,validTableOptions,type TableOptions,type Column,type TableCell} from './table-options.ts';
import {typedProjection} from './table-projection.ts';
export {validTableOptions,type TableOptions} from './table-options.ts';

const PAGE_SIZE=25;
type DisplayPage={headers:string[];rows:string[][]};
export type TablePage=DisplayPage&TableProfiles&{
 page:number;total:number;locale?:'zh-CN'|'en-US';
 localized?:Partial<Record<'zh-CN'|'en-US',DisplayPage>>;
 columns?:Column[];
 facet?:{field:string;values:TableCell[];limited:boolean};
};
type TableCondition={member:string;value:TableCell};
/** Kept with the signed delivery on the server. Never accept this object from an action request. */
export type TablePlan=Omit<TableSource,'binding'|'ordinal'|'preview'|'serverPage'>&TableOptions&{
 filter?:TableCondition|TableCondition[];
 search?:string;
 allowSmall?:true;
 internalDevices?:true;
 internalProfiles?:true;
};
/** Internal result. Neither a table plan nor a raw row is an attachment. */
export type TableBlock=Pick<TableSource,'ordinal'|'preview'|'original'|'total'>&{plan?:TablePlan;profiles?:TableProfiles};
type OffsetRead=(offset:number,includeTotal?:boolean)=>RemoteResult;
type Backend={checker:ModelCheckPort;executor:ModelExecutionPort;options:CheckOptions;
 snapshot?:<T>(read:()=>T)=>T;
 scanOffsets?:(plan:unknown,parameters:unknown[],consume:(read:OffsetRead)=>void,deviceKindIndex?:number)=>void;
 readOffset:(plan:unknown,parameters:unknown[],offset:number,includeTotal?:boolean,deviceKindIndex?:number)=>RemoteResult};

export function canPage(binding:Binding):boolean{return !!pageIntent(binding);}
export function profileField(binding:Binding,keys:string[]):string|undefined{
 const plan=pageIntent(binding);
 const profile=plan&&profileProjection(plan.intent,keys,plan.deviceBase).links.find(link=>link.domain==='device');
 return profile&&keys[profile.index];
}

// Truncate and fit_to_view request an explicit preview with a proved total. A top,
// an ambiguous join or a missing orderable identity must stay bounded.
function pageIntent(binding?:Binding,count=PAGE_SIZE):{intent:IntentType;deviceBase:boolean}|undefined{
 const q=binding?.intent;
 if(!binding?.includeTotal||binding.pivot||!q)return;
 if(intentInputs(q)||q.steps.some(s=>s.kind==='cast_as')){
  const intent=unionPageIntent(binding,count);
  if(intent)return {intent,deviceBase:true};
  if(q.source.kind!=='regroup')return;
 }
 const detail=tableDetail(q);
 if(!detail)return;
 const {leaf,fields,origin,order}=detail;
 const data=scanSource(leaf).nodes[scanSource(leaf).root]?.dataset;
 if(!data?.identityKeys?.length)return;
 const terms=[...order.terms];
 for(const key of data.identityKeys){
  const member=data.members[key];
  if(!member?.capabilities?.orderable||member.type.kind==='option')return;
  const identity=(expr:QueryExprType)=>{
   const field=origin(expr);
   return field?.kind==='member'&&field.node===scanSource(leaf).root&&field.member.id===member.id;
  };
  if(terms.some(({value})=>identity(value.kind==='output'?fields[value.name]:value)))continue;
  if(q.source.kind==='regroup'){
   const name=Object.keys(fields).find(k=>identity(fields[k]));
   if(!name)return;
   terms.push({direction:'Asc',value:{kind:'output',name}});
  }else terms.push({direction:'Asc',value:{kind:'member',node:scanSource(leaf).root,member}});
 }
 return {intent:{...q,steps:[...q.steps.slice(0,-2),{...order,terms},{...detail.take,kind:'take',count}]},deviceBase:false};
}

// Reconstruct the predicate from checked symbols. Enum tags are the logical
// values published by the model, never a display label or a database code.
function filterIntent(q:IntentType,filter:TableCondition,parameters:unknown[]):IntentType{
 if(q.source.kind==='regroup')return {...q,source:{kind:'regroup',inputs:[filterIntent(q.source.inputs[0],filter,parameters)]}};
 const node=scanSource(q).root,dataset=scanSource(q).nodes[node].dataset;
 const matches=Object.values(dataset.members).filter(m=>m.symbol===filter?.member);
 const member=matches[0];
 if(matches.length!==1||member.owner!==dataset.id||member.kind!=='dimension'||!member.capabilities?.filters.includes('Eq'))
  throw Error('Invalid table filter member');
 const field:QueryExprType={kind:'member',node,member};
 const type=present(member.type),nullable=member.type.kind==='option';
 let base=type;
 while(base.kind==='nominal'&&base.inner)base=base.inner;
 if(!type.codec?.variants&&(base.kind!=='scalar'||!['String','Bool','Int','Float'].includes(base.name??'')))
  throw Error('Invalid table filter type');
 const {value}=filter;
 let predicate:QueryExprType;
 if(value===null){
  if(!nullable)throw Error('Invalid null table filter');
  predicate={kind:'call',name:'is_none',args:[field]};
 }else{
  if(type.codec?.variants){
   if(!type.name||typeof value!=='string'||!type.codec.variants.includes(value))throw Error('Invalid table filter variant');
   predicate={kind:'mapped_comparison',node,member,logical:type.name,value,op:'Eq'};
  }else{
   const valid=base.name==='String'&&typeof value==='string'||
    base.name==='Bool'&&typeof value==='boolean'||base.name==='Int'&&Number.isSafeInteger(value)||
    base.name==='Float'&&Number.isFinite(value);
   if(!valid)throw Error('Invalid table filter value');
   predicate={kind:'binary',op:'==',left:field,right:{kind:'parameter',type,index:parameters.push(value)-1}};
  }
  if(nullable)predicate={kind:'call',name:'unwrap_or',args:[predicate,{kind:'literal',value:false,type:{kind:'scalar',name:'Bool'}}]};
 }
 // Add a conjunct after the original joins/filters, before the leaf's
 // projection. The root dimension need not be a visible column.
 const steps=q.steps.slice();
 steps.splice(steps.findIndex(s=>s.kind==='project'),0,{kind:'filter',id:'',predicate});
 return {...q,steps:steps.map((step,i)=>({...step,id:'step_'+i}))};
}

// Native fit_to_view may end an aggregate, identity join or device union.
// Replay the original checked viewport for visible cells only. Never add
// a projection, category predicate or profile lookup to these result sets.
function orderedViewport(binding?:Binding){
 const q=binding?.intent;
 if(!q||!binding?.viewport||!binding.includeTotal||binding.pivot||binding.result?.container!=='viewport'||
    q.steps.at(-1)?.kind!=='viewport'||!q.steps.some(s=>s.kind==='order_by'))return;
 return q;
}

export function planTablePage(source:TableSource,allowSmall=false):TablePlan|undefined{
 const {binding,name,parameters,spec,total,original,locale,alternateSpec,scales}=source;
 if(source.serverPage===false||!Number.isSafeInteger(total)||total<1||(!allowSmall&&total<=PAGE_SIZE)||!original||(!pageIntent(binding)&&!orderedViewport(binding)))return;
 return {name,parameters,spec,total,original,...(total<=PAGE_SIZE&&{allowSmall:true as const}),
  ...(scales?{scales}:{}),...(locale&&alternateSpec?{locale,alternateSpec}:{})};
}

export function tableQuery(integration:Backend,source:string,plan:TablePlan,page:number,prepare:boolean):TablePage|undefined{
 const {name,spec,filter,search}=plan;
 if(search!==undefined&&(typeof search!=='string'||!search||search.length>128||search.trim()!==search||/[\p{Cc}\u2028\u2029]/u.test(search)))
  throw Error('Invalid table search');
 const {size=PAGE_SIZE,sort,columnFilters,facet,language}=plan;
 if(!validTableOptions({size,sort,columnFilters,facet,language}))throw Error('Invalid table options');
 const scan=!!(search||sort?.length||columnFilters?.length||facet);

 const parameters=[...plan.parameters];
 if(!Number.isSafeInteger(plan.total)||plan.total<1||(!plan.allowSmall&&plan.total<=PAGE_SIZE)||
    !Number.isSafeInteger(page)||page<0||page>=Math.ceil(plan.total/size))
  throw Error('Invalid table page');
 const {checker,executor,options}=integration;
 const binding=check(source,checker,options).bindings.get(name),base=pageIntent(binding,scan?MAX_RESULT_ROWS:size);
 const viewport=base?undefined:orderedViewport(binding);
 const batchSize=scan?Math.min(MAX_RESULT_ROWS,viewport?binding!.viewport!.max_limit:MAX_RESULT_ROWS):size;
 if(!binding?.result||(!base&&!viewport)||binding.parameters?.length!==parameters.length)throw Error('Table source changed');
 const deviceBase=base?.deviceBase??false;
 if(viewport&&filter!==undefined)throw Error('Invalid viewport filter');
 if(deviceBase&&filter!==undefined)throw Error('Invalid union filter');
 const conditions=filter===undefined?[]:Array.isArray(filter)?filter:[filter];
 if((filter!==undefined&&!conditions.length)||conditions.length>16||conditions.some(f=>!f?.member))
  throw Error('Invalid table filter');
 // One selection per dimension. Preserve every independently selected dimension.
 const facets=new Map(conditions.map(c=>[c.member,c]));
 let intent=base?.intent??viewport!;
 for(const condition of facets.values())intent=filterIntent(intent,condition,parameters);
 const keys=(spec.columns as string[]|undefined)??Object.keys(binding.result.element.fields!);
 const profiles=!viewport&&(plan.internalProfiles||plan.internalDevices)&&!facet?profileProjection(intent,keys,deviceBase,checker):undefined;
 if(profiles)intent=profiles.intent;
 const encoded=encodeIntent(intent,undefined,checker.supportsLiteralFalse);
 const expected=proofTarget(intent,checker.contractId,encoded);
 const shape=checker.check_type(intent,encoded);
 verifyReceipt(shape.receipt,expected);
 const fields=deviceBase?unionResultFields(binding,shape.element):
  originalFields(shape.element,binding.result.element,profiles?.hidden??[]);
 if((viewport?shape.container!=='viewport'||!shape.viewport||batchSize>shape.viewport.max_limit||!shape.hasTotal:
     shape.container!=='table'||shape.maxRows!==batchSize)||shape.pivot||(filter&&!shape.hasTotal)||!fields)
  throw Error('Unexpected table query result');
 // The rechecked query has the original member types. Reapply authored
 // scales only to the presentation copy, just as the compiler does.
 const displayFields={...fields};
 for(const [key,presentation] of Object.entries(plan.scales??{})){
  const field=fields[key];
  if(!field)throw Error('Table scale field changed');
  displayFields[key]=field.kind==='option'?{...field,inner:{...field.inner!,presentation}}:{...field,presentation};
 }
 const projection=typedProjection(spec,displayFields,keys);
 const operations=tableOperations(plan,projection.columns);
 if(prepare)return;
 if(executor.contractId!==checker.contractId||executor.implementationId!==checker.implementationId)throw Error('Table model changed');
 // Both translations are projections of one authorized read. During a scan
 // format just the filter/sort keys; numeric predicates use typed values.
 // Only search and final page rendering need every visible field.
 const primary=tableFormatter(spec,displayFields);
 const alternate=plan.locale&&plan.alternateSpec?
  tableFormatter({...spec,labels:plan.alternateSpec.labels,value_labels:plan.alternateSpec.value_labels},displayFields):undefined;
 function headers({columns,labels}:typeof primary){
  if(keys.length!==columns.length||columns.some((column,i)=>column!==keys[i]))throw Error('Table projection changed');
  return columns.map(key=>Object.hasOwn(labels,key)?labels[key]:key);
 }
 const other=plan.locale==='en-US'?'zh-CN':'en-US';
 const preferAlternate=!!alternate&&language===other;
 const mapped=(labels:unknown,key:string)=>!!labels&&typeof labels==='object'&&Object.hasOwn(labels,key);
 const bilingual=keys.map(key=>mapped(spec.value_labels,key)||mapped(plan.alternateSpec?.value_labels,key));
 const needed=keys.map((_,i)=>!!search||operations.used.has(i)&&['string','date'].includes(projection.columns[i].type));
 type RawRow=ReturnType<typeof decodeTableRows>[number];
 function render(data:RawRow,full:boolean){
  const row=keys.map((key,i)=>full||needed[i]?String(primary.format(key,data[key])??''):'');
  const alt=alternate&&keys.map((key,i)=>bilingual[i]&&(full||needed[i])?String(alternate.format(key,data[key])??''):row[i]);
  return {row,alt};
 }
 const output:TablePage={page,total:0,headers:headers(primary),rows:[],columns:projection.columns};
 const translated=alternate&&{headers:headers(alternate),rows:[] as string[][]};
 if(translated){
  output.locale=plan.locale;
  output.localized={[other]:translated};
 }
 const selected:RawRow[]=[];
 function append(data:RawRow){
  const {row,alt}=render(data,true);
  output.rows.push(row);
  translated?.rows.push(alt!);
  if(profiles)selected.push(data);
 }
 // The fast path still takes a single bounded read. When a visible projection
 // must be searched/filtered/sorted, inspect every checked batch, reusing the
 // original tie-break order. Never apply a browser predicate to a hidden key.
 type Row={data:RawRow;typed:TableCell[]};
 const ordered:Row[]=[];
 const compare=(a:Row,b:Row)=>operations.rank(a.typed,b.typed);
 const start=page*size;
 let count=plan.total;
 // With a known match count, retain the shorter end for deep sorted pages.
 const known=!search&&!columnFilters?.length;
 function collect(read:OffsetRead){
  let offset=scan?0:start;
  do{
   const withCount=!!filter&&(offset===0||!scan);
   const result=read(offset,withCount);
   if(withCount)count=result.total!;
   if(!Number.isSafeInteger(count)||count<0||count>plan.total||start>0&&start>=count)throw Error('Invalid table page');
   const bound=viewport?shape.viewport!.max_limit:batchSize;
   if(result.max_rows!==bound||result.pivot||result.rows.length!==Math.min(batchSize,count-offset))throw Error('Invalid table query page');
   const decoded=decodeTableRows(name,shape.element.fields!,bound,result);
   if(!scan){
    output.total=count;
    decoded.forEach(append);
    return;
   }
   for(const data of decoded){
    const {row,alt}=render(data,false);
    const shown=preferAlternate?alt!:row;
    const typed=projection.cells(data,shown);
    if(!operations.include(typed,shown,preferAlternate?row:alt))continue;
    const n=output.total++;
    if(sort?.length)ordered.push({data,typed});
    else if(n>=start&&n<start+size)append(data);
   }
   // Stable sort preserves the authorized input order on tied keys. Keep
   // only raw rows and typed keys, not two copies of every formatted row.
   const keep=known?Math.min(start+size,count-start):start+size;
   if(keep>0&&ordered.length>2*keep){
    ordered.sort(compare);
    if(keep<start+size)ordered.splice(0,ordered.length-keep);
    else ordered.length=keep;
   }
   offset+=batchSize;
  }while(offset<count);
 }
 const tie=deviceBase&&(intentInputs(intent)?.length??0)>1?unionKindIndex(shape.element):undefined;
 if(viewport){
  const run=()=>collect(offset=>executor.execute(shape.plan,parameters,false,{limit:batchSize,offset}));
  if(integration.snapshot)integration.snapshot(run);
  else run();
 }else if(scan&&integration.scanOffsets)integration.scanOffsets(shape.plan,parameters,collect,tie);
 else collect((offset,withCount)=>integration.readOffset(shape.plan,parameters,offset,withCount,tie));
 if(start&&start>=output.total)throw Error('Invalid table page');
 if(sort?.length){
  const index=known&&count-start<start+size?ordered.length-(count-start):start;
  ordered.sort(compare).slice(index,index+size).forEach(({data})=>append(data));
 }
 if(facet)output.facet=operations.candidates();
 if(profiles)Object.assign(output,addresses(profiles,selected,keys,!plan.internalProfiles,checker));
 return output;
}
