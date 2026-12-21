import {csvCells} from './csv.ts';
import {chartPresentation,tablePresentation} from './table-presentation.ts';
function readProjection(row:any,path:readonly string[]):any {
 let value=row;
 for(const segment of path){const unwrap=segment.endsWith('?'),key=unwrap?segment.slice(0,-1):segment;value=value[key];if(unwrap){if(value===null||value?.tag==='None')return null;if(value?.tag==='Some')value=value.value;}}
 return value;
}
import {calendarFunctions,utcBucket,calendarBucket} from './calendar.ts';
import {isCalendarPart} from './calendar.ts';
import {formatValue} from './format.ts';
import type {TimeFormat} from './time-display.ts';
import type {TablePreview,TablePreviewOptions,FigureOutput,LineChartData} from './host.ts';
import {epochMillis,instantFromIso,instantFromEpochMillis,scaleDuration} from './time-values.ts';
import {timeType,sharedTypes} from './shared-types.ts';
import {inSubnet} from './ipv4.ts';
import {same,show,projectionType,type Program,type Type} from './compiler.ts';
import type {Node} from './syntax.ts';
import {renderDiagnostics,type Diagnostic} from './diagnostics.ts';
import type {SqlRow} from './database.ts';
import type {IntentType,ModelExecutionPort,RemoteResult} from './model.ts';
import {storage} from './model.ts';
import {presentationLimit,MAX_RESULT_ROWS} from './plan.ts';
import {createHash,randomUUID} from 'node:crypto';
const TABLE_COUNTS=Symbol('tableCounts');
const TABLE_BOUNDARY_TIE=Symbol('tableBoundaryTie');
function attachTableCounts<T extends unknown[]>(rows:T,total_count:number):T{
 Object.defineProperty(rows,TABLE_COUNTS,{value:{fetched_count:rows.length,total_count},enumerable:false,configurable:true});
 return rows;
}
function attachBoundaryTie<T extends object>(target:T,tie:import('./model.ts').BoundaryTieResult|undefined):T{
 if(tie)Object.defineProperty(target,TABLE_BOUNDARY_TIE,{value:tie,enumerable:false,configurable:true});
 return target;
}
function display(v:any):string{return v&&typeof v==='object'&&typeof v.tag==='string'?(Object.hasOwn(v,'value')?v.tag+'('+String(v.value)+')':v.tag):String(v??'无数据');}
const html=(v:unknown)=>display(v).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('"','&quot;');
const md=(v:unknown)=>display(v).replaceAll('|','\\|').replaceAll('\n',' ');
// The POC's report body is Markdown; support its own emitted headings and links.
const reportHtml=(text:string)=>text.split('\n\n').map(block=>{
 if(block.startsWith('# '))return '<h1>'+html(block.slice(2))+'</h1>';
 if(block.startsWith('## '))return '<h2>'+html(block.slice(3))+'</h2>';
 const image=/^!\[([A-Za-z_0-9]+)\]\(([A-Za-z_0-9]+\.svg)\)$/.exec(block);
 if(image)return '<img alt="'+image[1]+'" src="'+image[2]+'">';
 return '<pre style="white-space:pre-wrap">'+html(block)+'</pre>';
}).join('\n');
export function validateClientTimeZone(p:Program, context:unknown, status:unknown, phase:'check'|'submit'){
 const diagnostics:Diagnostic[]=[];
 for(const [asset,binding] of p.bindings){
  if(binding.ast.k!=='context')continue;
  for(const field of binding.ast.fields){
   if(field.contextKey!=='timeZone')continue;
   const zone=(context as {timeZone?:unknown}|null)?.timeZone;
   let message:string;
   if(status==='mixed')message='Conflicting client time zones for Context::ClientTz';
   else if(status==='invalid')message='Invalid client time zone for Context::ClientTz';
   else if(zone==null)message='Missing client time zone for Context::ClientTz';
   else {
    try{sharedTypes.TimeZone.codec!.parse(zone);continue;}
    catch{message='Invalid client time zone for Context::ClientTz';}
   }
   diagnostics.push({at:field.value.at,asset,message,stage:phase==='check'?'type':'runtime',
    suggestion:'确认用户时区后重试，或使用已确认的 TimeZone 值，例如 TimeZone("Asia/Shanghai")'});
  }
 }
 if(diagnostics.length)throw Error(renderDiagnostics(p.source,diagnostics,phase==='check'?'CheckFailed':'SubmitFailed'));
}

function convert(t:Type,v:any,mode:'parse'|'decode'):any {
 if(t.kind==='option')return v===null?null:convert(t.inner!,v,mode);
 if(t.codec)return t.codec[mode](v);
 if(t.kind==='nominal')return convert(t.inner!,v,mode);
 if(t.kind==='schema'){
  if(v===null||typeof v!=='object'||Array.isArray(v))throw Error('Expected Schema row');
  if(mode==='parse'&&Object.keys(v).some(key=>!Object.hasOwn(t.fields!,key)))throw Error('Input/context Schema contains undeclared fields; check its contract again');
  return Object.fromEntries(Object.entries(t.fields!).map(([key,field])=>[key,convert(field,v[key],mode)]));
 }
 if(mode==='decode'&&t.name==='Bool'&&(v===0||v===1))v=Boolean(v);
 if(!validate(t,v))throw Error('Value violates '+(t.name??t.kind));return v;
}
function validate(t:Type,v:any):boolean {if(t.kind==='option')return v===null||validate(t.inner!,v);if(t.kind==='nominal')return validate(t.inner!,v);if(t.kind==='schema')return v!==null&&typeof v==='object'&&Object.entries(t.fields!).every(([k,t])=>Object.hasOwn(v,k)&&validate(t,v[k]));if(t.name==='Int'||t.name==='EpochMillis')return Number.isSafeInteger(v);if(t.name==='Float')return typeof v==='number'&&Number.isFinite(v);if(t.name==='Bool')return typeof v==='boolean';if(t.name==='Rfc3339')return typeof v==='string'&&/^\d{4}-\d\d-\d\dT.*(?:Z|[+-]\d\d:\d\d)$/.test(v)&&Number.isFinite(Date.parse(v));return typeof v==='string';}

function checkedColumns(name:string,fields:Record<string,Type>,bound:number,result:RemoteResult){
 const expected=Object.entries(fields).map(([name,t])=>({name,...storage(t)}));
 if(!result||!Array.isArray(result.rows)||!Array.isArray(result.columns)||result.max_rows===undefined||!Number.isInteger(result.max_rows)||result.max_rows<0||result.max_rows>bound||result.columns.length!==expected.length||result.columns.some((c,i)=>c.name!==expected[i].name||c.type!==expected[i].type||c.nullable!==expected[i].nullable))throw Error('Model transform contradicts published type/bound: '+name);
 if(result.rows.length>bound||result.rows.length>result.max_rows)throw Error('Model result exceeds published row bound: '+name);
 return expected;
}
/** Decode the result of an independently proved page with the same codecs as the initial render. */
export function decodeTableRows(name:string,fields:Record<string,Type>,bound:number,result:RemoteResult){
 const columns=checkedColumns(name,fields,bound,result);
 return result.rows.map(row=>{
  if(!row||Array.isArray(row)||Object.keys(row).length!==columns.length)throw Error('Unexpected table row');
  return Object.fromEntries(columns.map(({name:key,nullable})=>{
   if(!Object.hasOwn(row,key)||(!nullable&&row[key]===null))throw Error('Invalid table cell');
   const v=convert(fields[key],row[key],'decode');
   return [key,v&&typeof v==='object'&&typeof v.tag==='string'?display(v):v];
  }));
 });
}

// A calendar day is stored as the UTC instant of local midnight. Follow just
// the checked X projection through regroup keys, including device/day means.
function dayZoneParameter(intent:IntentType,key:string):number|undefined{
 if(intent.source.kind==='scan'&&intent.source.pair)return;
 const projection=intent.steps.findLast(step=>step.kind==='project')?.value;
 if(projection?.kind!=='record')return;
 const field=projection.fields[key];
 if(field?.kind==='calendar_bucket'&&field.unit==='Day'&&field.timeZone.kind==='parameter')return field.timeZone.index;
 if(intent.source.kind!=='regroup'||field?.kind!=='output')return;
 const group=intent.steps.find(step=>step.kind==='group_by')?.value;
 const input=group?.kind==='record'?group.fields[field.name]:undefined;
 if(input?.kind==='projected_bucket'&&input.unit==='Day'&&input.timeZone?.kind==='parameter')return input.timeZone.index;
 if(input?.kind==='output')return dayZoneParameter(intent.source.inputs[0],input.name);
}

export type AnswerChart={id:string} & ((LineChartData & {kind?:'line'}) |
 {kind:'figure';title:string;figure:NonNullable<FigureOutput['interactiveFigure']>});
export type CategorySource={
 name?:string;view?:string;interactions?:Program['interactions'];
 chartId:string;binding:import('./compiler.ts').Binding;parameters:unknown[];
 column:string;valueColumn?:string;rows:SqlRow[];categories:NonNullable<FigureOutput['categoryRows']>;
};
/** Available only to the trusted host. Never include raw rows or bindings in a chart attachment. */
export type LineSource={
 name:string;
 sourceAt?:number;
 binding:import('./compiler.ts').Binding;
 interactions:Program['interactions'];
 parameters:unknown[];
 rows:SqlRow[];
 spec:Record<string,unknown>;
 chart:import('./host.ts').LineChartData&{id?:string};view?:string;
};
/** Server-only source. Only the original Markdown and display cells may reach the client. */
export type TableSource={
 view?:string;
 name:string;binding:import('./compiler.ts').Binding;parameters:unknown[];spec:Record<string,unknown>;
 ordinal?:number;preview?:TablePreview;serverPage?:false;
 locale?:'zh-CN'|'en-US';alternateSpec?:Record<string,unknown>;
 scales?:Record<string,NonNullable<Type['presentation']>>;
 total:number;original:string;
};
type Execution = {tableStatistics?:boolean;locale?:'zh-CN'|'en-US';context?:unknown;clientTimeZoneStatus?:unknown;contextContractId?:string;model?:ModelExecutionPort;onLine?:(source:LineSource)=>void;onLineBlock?:(source:LineSource,chartId:string)=>void;onCategory?:(source:CategorySource)=>void;onTable?:(source:TableSource)=>void;bindParameters?:(name:string,values:unknown[])=>unknown[]};

export function resolve(p:Program,inputs:Record<string,unknown>={},execution:Execution={}){
 return runtime(p,inputs,execution).renderAnswer();
}

export class DeferredParameter {
 readonly sources:string[];
 constructor(sources:string[]){this.sources=sources;}
}

// Follow scalar aliases to the remote results or missing inputs they consume.
// Stop at the query boundary: dependencies of each query have their own section.
function parameterSources(p:Program,node:Node,inputs:Record<string,unknown>){
 const sources=new Set<string>();
 const visited=new Set<string>();
 function visit(n:Node,locals:Set<string>){
  if(n.k==='ref' && !n.enumVariant){
   const name=n.path[0];
   if(locals.has(name)||visited.has(name))return;
   visited.add(name);
   const binding=p.bindings.get(name);
   if(!binding)return;
   if(binding.kind==='model'||(binding.ast.name==='input'&&!Object.hasOwn(inputs,name)))sources.add(name);
   else visit(binding.ast,new Set());
   return;
  }
  if(n.k==='do'){
   const scope=new Set(locals);
   for(const b of n.bindings){visit(b.value,scope);scope.add(b.name);}
   visit(n.result,scope);
   return;
  }
  if(n.k==='field'){visit(n.base,locals);return;}
  for(const child of n.args??n.items??[])visit(child,locals);
  for(const field of n.fields??[])visit(field.value,locals);
  if(n.k==='binary'){visit(n.left,locals);visit(n.right,locals);}
  if(n.k==='unary')visit(n.value,locals);
 }
 visit(node,new Set());
 return [...sources];
}

// Evaluate first so a known lazy branch does not create a deferred parameter.
export function queryParameters(p:Program,inputs:Record<string,unknown>,context:unknown){
 const evaluator=runtime(p,inputs,{context,contextContractId:p.contextContractId},true);
 return (nodes:Node[])=>nodes.map(node=>{
  try{return evaluator.value(node);}
  catch(error){
   if(!(error instanceof DeferredParameter))throw error;
   const sources=parameterSources(p,node,inputs);
   return sources.length?new DeferredParameter(sources):error;
  }
 });
}

function runtime(p:Program,inputs:Record<string,unknown>,execution:Execution,parametersOnly=false){
 const model=execution.model;
 if(!parametersOnly&&p.model&&(!model||model.contractId!==p.modelContractId||model.implementationId!==p.modelImplementationId||p.model.contractId!==p.modelContractId||p.model.implementationId!==p.modelImplementationId))throw Error(renderDiagnostics(p.source,[{at:0,message:'Model contract changed; check the plan again',stage:'runtime',code:'stale-model-proof',reason:'当前模型身份或实现与检查时不同，已有查询证明不能复用',suggestion:'对同一稿件重新执行检查，再提交；不要修改业务口径或放宽类型'}],'SubmitFailed'));
 if(p.contextContractId!==execution.contextContractId)throw Error(renderDiagnostics(p.source,[{at:0,message:'Context contract changed; check the plan again',stage:'runtime',code:'stale-context-proof',reason:'当前 context 的类型契约与检查时不同',suggestion:'确认上下文契约后重新检查同一稿件，再提交'}],'SubmitFailed'));
 const context=execution.context;
 validateClientTimeZone(p,context,execution.clientTimeZoneStatus,'submit');
 let chartSerial=0;
 let interactionChart:(LineChartData & {id:string})|undefined;
 const interactionCharts:AnswerChart[]=[];
 let dataScope='answer';
 const dataSections=new Map<string,string[]>(),includedReports=new Set<string>();
 const recordData=(key:string,text:string)=>{const parts=dataSections.get(dataScope)??[];parts.push('## '+dataScope+'/'+key+'\n\n'+text);dataSections.set(dataScope,parts);};
 const valueKeys=new Set<string>(),valueSections=new Map<string,string[]>();
 function recordValue(n:Node,text:unknown){const a=Object.fromEntries(n.attrs.map((f:Node)=>[f.name,f.value]));const key=a.ref.path.join('.');const full=dataScope+'/'+key+'/'+String(text);if(!valueKeys.has(full)){valueKeys.add(full);const lines=valueSections.get(dataScope)??[];lines.push('- '+key+': '+md(text));valueSections.set(dataScope,lines);}}

 const cache=new Map<string,any>();const artifacts:Record<string,string>={};let queries=0;
 const runId=randomUUID(),startedAt=new Date().toISOString();
 let scopes:Record<string,any>[]=[];
 let contextSnapshot:any;let contextLoaded=false;
 const acquisitions:{binding:string;kind:'remote';parameters:unknown[];startedAt:string;elapsedMillis:number;rowCount:number}[]=[];
 const tableTotals=new Map<string,number>();
 const tableBoundaryTies=new Map<string,import('./model.ts').BoundaryTieResult>();
 const remoteRows=new Map<string,SqlRow[]>();
 const viewportRows=new Map<string,{rows:SqlRow[];total:number;viewport:import('./model.ts').ViewportSlice}>();
 function remoteViewport(name:string,viewport:import('./model.ts').ViewportSlice){
  const b=p.bindings.get(name)!,vp=b.viewport!;
  const key=name+':'+viewport.limit+':'+viewport.offset;
  const cached=viewportRows.get(key);if(cached)return cached;
  if(!Number.isSafeInteger(viewport.limit)||viewport.limit<1||viewport.limit>vp.max_limit)throw Error('Viewport limit out of bounds: '+name);
  if(!Number.isSafeInteger(viewport.offset)||viewport.offset<0)throw Error('Viewport offset must be non-negative: '+name);
  const parameters=b.parameters!.map(value),startedAt=new Date().toISOString(),start=performance.now();queries++;
  const result=model!.execute(b.modelPlan,parameters,true,viewport);
  const wire=b.result!.element;
  const expected=Object.entries(wire.fields!).map(([name,t])=>({name,...storage(t)}));
  if(!result||!Array.isArray(result.rows)||!Array.isArray(result.columns)||result.max_rows===undefined||!Number.isInteger(result.max_rows)||result.max_rows<0||result.max_rows>vp.max_limit||result.columns.length!==expected.length||result.columns.some((c,i)=>c.name!==expected[i].name||c.type!==expected[i].type||c.nullable!==expected[i].nullable))throw Error('Model transform contradicts published viewport type/bound: '+name);
  const total=result.total;
  if(total===undefined||!Number.isSafeInteger(total)||total<0||result.rows.length>viewport.limit||result.rows.length!==Math.min(viewport.limit,Math.max(0,total-viewport.offset)))throw Error('Model transform contradicts published viewport total row count: '+name);
  tableTotals.set(name,total);
  const fields=wire.fields!;
  for(const row of result.rows)if(!row||typeof row!=='object'||Array.isArray(row)||Object.keys(row).length!==expected.length||Object.keys(row).some(key=>!Object.hasOwn(fields,key)))throw Error('Model result Schema does not match the published fields: '+name);
  const rows=attachTableCounts(result.rows.map((row,index)=>decodeRemoteRow(name,wire,row,index+1)),total);
  acquisitions.push({binding:name,kind:'remote',parameters,startedAt,elapsedMillis:performance.now()-start,rowCount:rows.length});
  const entry={rows,total,viewport};viewportRows.set(key,entry);return entry;
 }
 function viewportTotal(name:string):number {
  const cached=tableTotals.get(name);if(cached!==undefined)return cached;
  const b=p.bindings.get(name)!;
  return remoteViewport(name,{limit:b.viewport!.default_limit,offset:0}).total;
 }
 function remote(name:string):SqlRow[]{
  const cached=remoteRows.get(name);if(cached)return cached;
  const b=p.bindings.get(name)!,bound=b.result?.maxRows;
  if(bound===undefined||bound>MAX_RESULT_ROWS)throw Error('Remote execution requires a proven bound <= '+MAX_RESULT_ROWS+': '+name);
  const values=b.parameters!.map(value),parameters=execution.bindParameters?.(name,values)??values,startedAt=new Date().toISOString(),start=performance.now();queries++;
  const result=model!.execute(b.modelPlan,parameters,b.includeTotal);
  const wire=b.result!.element;
  const expected=checkedColumns(name,wire.fields!,bound,result);
  if(b.pivot){
   const {index,columns,values,max_rows,max_columns}=b.pivot;
   const packed=result.pivot;
   if(!Array.isArray(packed)||packed.length>max_rows||result.rows.length)throw Error('Invalid pivot payload: '+name);
   const indices=new Set<unknown>(),keys=new Set<unknown>(),rows:SqlRow[]=[];
   for(const row of packed){
    if(row.index==null||indices.has(row.index)||!Array.isArray(row.cells)||!row.cells.length||row.cells.length>max_columns)throw Error('Invalid pivot index or cells: '+name);
    indices.add(row.index);
    const seen=new Set<unknown>();
    for(const cell of row.cells){
     if(!Array.isArray(cell)||cell.length!==2||cell[0]==null||seen.has(cell[0]))throw Error('Invalid or duplicate pivot column: '+name);
     seen.add(cell[0]);keys.add(cell[0]);
     if(keys.size>max_columns)throw Error('Pivot columns exceed max_columns ('+max_columns+'), got '+keys.size+': add rank_columns, filter series keys, or increase max_columns in pivot(...)');
     rows.push(decodeRemoteRow(name,b.result!.element,{[index]:row.index,[columns]:cell[0],[values]:cell[1]},rows.length+1));
    }
   }
   acquisitions.push({binding:name,kind:'remote',parameters,startedAt,elapsedMillis:performance.now()-start,rowCount:packed.length});
   attachTableCounts(rows,rows.length);
   remoteRows.set(name,rows);return rows;
  }
  if(result.pivot!==undefined)throw Error('Unexpected pivot payload: '+name);
  if(b.includeTotal){
   const total=result.total;
   if(total===undefined||!Number.isSafeInteger(total)||total<0||result.rows.length!==Math.min(b.ast.steps.find((step:Node)=>step.name==='truncate').args[0].value,total))throw Error('Model transform contradicts published total row count: '+name);
   tableTotals.set(name,total);
  }
  if(result.boundaryTie!==undefined){
   const bt=result.boundaryTie;
   if(!bt||typeof bt.tied!=='boolean'||!Number.isSafeInteger(bt.rank)||bt.rank<1||!Array.isArray(bt.keys))throw Error('Model transform contradicts published boundary tie contract: '+name);
   tableBoundaryTies.set(name,bt);
  }
  const fields=wire.fields!;
  for(const row of result.rows)if(!row||typeof row!=='object'||Array.isArray(row)||Object.keys(row).length!==expected.length||Object.keys(row).some(key=>!Object.hasOwn(fields,key)))throw Error('Model result Schema does not match the published fields: '+name);
  const rows=attachBoundaryTie(attachTableCounts(result.rows.map((row,index)=>decodeRemoteRow(name,wire,row,index+1)),tableTotals.get(name)??result.rows.length),tableBoundaryTies.get(name));
  acquisitions.push({binding:name,kind:'remote',parameters,startedAt,elapsedMillis:performance.now()-start,rowCount:rows.length});
  remoteRows.set(name,rows);return rows;
 }
 function decodeRemoteRow(name:string,element:Type,row:SqlRow,rowNumber:number):SqlRow {
  const binding=p.bindings.get(name)!;
  return Object.fromEntries(Object.entries(element.fields!).map(([column,type])=>{
   const raw=row[column];
   try{
    if(raw===null&&type.kind!=='option')throw new TypeError('Unexpected NULL');
    return [column,convert(type,raw,'decode')];
   }catch(error){
    const actual=raw===null?'NULL':Array.isArray(raw)?'array':typeof raw;
    const location=binding.ast.at;
    throw new Error(renderDiagnostics(p.source,[{
     at:location,asset:binding.ast.owner??name,stage:'runtime',code:'remote-result-type-mismatch',
     message:`预期数据类型失配（远端结果第 ${rowNumber} 行，列 "${column}"）`,
     reason:`模型预期 ${show(type)}，远端返回 ${actual}`,
     suggestion:'核对模型字段的可空性和远端结果编码'
    }],'SubmitFailed'),{cause:error});
   }
  }));
 }
 function expressionType(n:Node):Type|undefined {
  if(n.resolvedType)return n.resolvedType;
  if(n.k==='call')return p.types.get(n.name);
  if(n.k!=='ref')return;
  let t=p.bindings.get(n.path[0])?.type;
  for(const key of n.path.slice(1))t=t?.fields?.[key];
  return t;
 }
 function encodeValue(t:Type|undefined,v:any):any {
  if(v===null||!t)return v;
  if(t.kind==='option')return encodeValue(t.inner,v);
  return t.codec?t.codec.encode(v):typeof v==='boolean'?Number(v):v;
 }
 const operand=(n:Node)=>{const v=value(n);let t=expressionType(n);if(t?.kind==='option')t=t.inner;return t&&timeType(t)&&v!==null?epochMillis(v):t?.codec?.variants?encodeValue(t,v):v;};
 function convert(t:Type,v:any,mode:'parse'|'decode'):any {
  if(t.kind==='option')return v===null?null:convert(t.inner!,v,mode);
  if(t.codec)return t.codec[mode](v);
  if(t.kind==='nominal')return convert(t.inner!,v,mode);
  if(t.kind==='schema'){
   if(v===null||typeof v!=='object'||Array.isArray(v))throw Error('Expected Schema row');
   if(mode==='parse'&&Object.keys(v).some(key=>!Object.hasOwn(t.fields!,key)))throw Error('Input/context Schema contains undeclared fields; check its contract again');
   return Object.fromEntries(Object.entries(t.fields!).map(([key,field])=>[key,convert(field,v[key],mode)]));
  }
  if(mode==='decode'&&t.name==='Bool'&&(v===0||v===1))v=Boolean(v);
  if(!validate(t,v))throw Error('Value violates '+(t.name??t.kind));return v;
 }
 function validate(t:Type,v:any):boolean {if(t.kind==='option')return v===null||validate(t.inner!,v);if(t.kind==='nominal')return validate(t.inner!,v);if(t.kind==='schema')return v!==null&&typeof v==='object'&&Object.entries(t.fields!).every(([k,t])=>Object.hasOwn(v,k)&&validate(t,v[k]));if(['Int','Instant','Duration','EpochMillis'].includes(t.name??''))return Number.isSafeInteger(v);if(t.name==='Float')return typeof v==='number'&&Number.isFinite(v);if(t.name==='Bool')return typeof v==='boolean';if(t.name==='Rfc3339')return typeof v==='string'&&/^\d{4}-\d\d-\d\dT.*(?:Z|[+-]\d\d:\d\d)$/.test(v)&&Number.isFinite(Date.parse(v));return typeof v==='string';}
 function value(n:Node):any {
  if(n.k==='field'){const target=value(n.base);if(['fetched_count','total_count'].includes(n.field)&&Array.isArray(target))return ((target as any)[TABLE_COUNTS]??{fetched_count:target.length,total_count:target.length})[n.field];if(n.field==='has_boundary_tie'){if(target&&typeof target==='object'&&TABLE_BOUNDARY_TIE in target)return Boolean((target as any)[TABLE_BOUNDARY_TIE]?.tied);if(Array.isArray(target))return false;}return target[n.field];}
  if(n.k==='ref'&&n.path.length===2&&n.path[1]==='has_boundary_tie'){
   const scope=scopes.findLast(s=>Object.hasOwn(s,n.path[0]));
   if(scope){
    const target=scope[n.path[0]];
    if(target&&typeof target==='object'&&TABLE_BOUNDARY_TIE in target)return Boolean((target as any)[TABLE_BOUNDARY_TIE]?.tied);
    if(Array.isArray(target))return false;
   }
   const val=binding(n.path[0]);
   return Boolean((val as any)?.[TABLE_BOUNDARY_TIE]?.tied??tableBoundaryTies.get(n.path[0])?.tied??false);
  }
  if(n.k==='ref'&&n.path.length===2&&['fetched_count','total_count'].includes(n.path[1])){
   const scope=scopes.findLast(s=>Object.hasOwn(s,n.path[0]));
   if(scope&&Array.isArray(scope[n.path[0]])){
    const target=scope[n.path[0]];
    return ((target as any)[TABLE_COUNTS]??{fetched_count:target.length,total_count:target.length})[n.path[1] as 'fetched_count'|'total_count'];
   }
   if(!scope&&p.bindings.get(n.path[0])?.type.kind==='viewport'&&n.path[1]==='total_count'){
    return viewportTotal(n.path[0]);
   }
   if(!scope&&p.bindings.get(n.path[0])?.type.kind==='table'){
    return tableCounts(n.path[0])[n.path[1] as 'fetched_count'|'total_count'];
   }
  }
  if(n.calendarBucketUnit){const res=calendarBucket(value(n.args[0]),n.calendarBucketUnit,value(n.args[2]));return res===null||isCalendarPart(n.calendarBucketUnit)?res:epochMillis(res);}
  if(n.utcBucketUnit){const res=utcBucket(value(n.args[0]),n.utcBucketUnit);return res===null||isCalendarPart(n.utcBucketUnit)?res:epochMillis(res);}
  if(n.calendarFunction)return calendarFunctions[n.name].run(n.args.map(value));
  if(n.k==='call'&&n.name==='convert!'){
   const input=operand(n.args[0]);
   if(input===null)return null;
   const output=input*n.conversionFactor;
   if(!Number.isFinite(output))throw Error('convert! result exceeds the floating-point range');
   return output;
  }
  if(n.k==='call'&&['in_subnet','not_in_subnet'].includes(n.name)){
   const a=value(n.args[0]),b=value(n.args[1]);if(a===null||b===null)return null;
   const result=inSubnet(a,b);return result===null?null:n.name==='in_subnet'?!!result:!result;
  }
  if(n.k==='call'&&['contains','not_contains','starts_with','ends_with','contains_exact','starts_with_exact','ends_with_exact'].includes(n.name)){
   const a=value(n.args[0]),b=value(n.args[1]);if(a===null||b===null)return null;
   if(n.name==='contains_exact')return a.includes(b);
   if(n.name==='starts_with_exact')return a.startsWith(b);
   if(n.name==='ends_with_exact')return a.endsWith(b);
   // Match SQLite lower(): only ASCII letters are case folded.
   const lower=(s:string)=>s.replace(/[A-Z]/g,c=>c.toLowerCase()),x=lower(a),y=lower(b);
   return n.name==='contains'?x.includes(y):n.name==='not_contains'?!x.includes(y):n.name==='starts_with'?x.startsWith(y):x.endsWith(y);
  }
  if(n.k==='call'&&n.name==='into_opt'){
   const rows=value(n.args[0]);
   if(!Array.isArray(rows)||rows.length>1)throw Error('into_opt requires at most one row');
   return rows.length?{tag:'Some',value:rows[0]}:{tag:'None'};
  }
  if(n.k==='call'&&n.name==='into_one'){
   const rows=value(n.args[0]);
   if(!Array.isArray(rows)||rows.length!==1)throw Error('into_one requires exact single-row result');
   return rows[0];
  }
  if(n.k==='call'&&n.name==='map_opt'){
   const row=value(n.args[0]),projection=n.args[1],contract=projection.checkedType;
   if(contract?.kind!=='projection'||!same(contract.output,projectionType(contract.input,projection.path)))throw Error('Optional projection does not match its checked contract');
   if(row===null||row?.tag==='None')return null;return readProjection(row?.tag==='Some'?row.value:row,projection.path);
  }
  if(n.k==='call'&&n.name==='instant_from_epoch_millis')return instantFromEpochMillis(value(n.args[0]));
  if(n.k==='call'&&['milliseconds','seconds','minutes','hours','days'].includes(n.name)){const factors:Record<string,number>={milliseconds:1,seconds:1000,minutes:60000,hours:3600000,days:86400000};return scaleDuration(value(n.args[0]),factors[n.name],n.name);}
  if(n.k==='call'&&p.types.get(n.name)?.kind==='scalar'&&['Instant','LocalDate','TimeZone'].includes(p.types.get(n.name)!.name!))return p.types.get(n.name)!.name==='Instant'?instantFromIso(value(n.args[0])):convert(p.types.get(n.name)!,value(n.args[0]),'parse');
  if(n.k==='call'&&p.host?.functions[n.name])return p.host.functions[n.name].run(n.args.map(value));
  if(n.k==='call'&&['difference','ratio','growth_rate'].includes(n.name)){
   const a=value(n.args[0]),rawB=value(n.args[1]);if(a===null||rawB===null)return null;
   const b=n.rightScale!==undefined?rawB*n.rightScale:rawB;
   return n.name==='difference'?a-b:n.name==='ratio'?b===0?null:a/b:b>0?(a-b)/b:null;
  }
  if(n.k==='call'&&['is_some','is_none'].includes(n.name)){const v=value(n.args[0]),some=v!==null&&v!==undefined&&v?.tag!=='None';return n.name==='is_some'?some:!some;}
  if(n.k==='call'&&['unwrap_or','or'].includes(n.name)){
   const left=value(n.args[0]);
   if(left===null||left?.tag==='None')return value(n.args[1]);
   return n.name==='unwrap_or'&&left?.tag==='Some'?left.value:left;
  }
  if(n.k==='call'&&n.name==='case_when')return value(n.args[value(n.args[0])?1:2]);
  if(n.k==='call'&&n.name==='round'){const v=value(n.args[0]);return v===null?null:Number(v.toFixed(n.args[1]?.value??0));}
  if(n.k==='call'&&n.name==='concat'){const args=n.args.map(value);return args.includes(null)?null:args.join('');}
  if(n.k==='context'){
   if(!contextLoaded){contextSnapshot=structuredClone(context);contextLoaded=true;}
   return Object.fromEntries(n.fields.map((field:Node)=>[field.name,convert(field.resolvedType,contextSnapshot?.[field.contextKey],'parse')]));
  }
  if(n.k==='do'){const local:Record<string,any>={};scopes.push(local);try{for(const binding of n.bindings)local[binding.name]=value(binding.value);return value(n.result);}finally{scopes.pop();}}
  if(n.enumVariant)return n.enumVariant.type.codec.parse(n.enumVariant.name);
  if(n.k==='call'&&n.name==='lookup'){
   const input=operand(n.args[0]);if(input===null)return null;
   for(const entry of n.args[1].items){const key=entry.fields.find((f:Node)=>f.name==='value').value;if(input===operand(key))return value(entry.fields.find((f:Node)=>f.name==='label').value);}return null;
  }
  return plainValue(n);
 }
 function plainValue(n:Node):any {if(n.k==='array')return n.items.map(value);if(n.k==="unary"){const v=operand(n.value);return v===null?null:n.op==='!'?!v:-v;}if(n.k==="binary"){
  const read=(node:Node)=>{
   const result=operand(node);
   return n.instantOperands&&result!==null?epochMillis(result):result;
  };
  const a=read(n.left),rawB=read(n.right);
  if(n.op==='&&'||n.op==='||'){
   const decisive=n.op==='||';
   if(a===decisive||rawB===decisive)return decisive;
   return a===null||rawB===null?null:!decisive;
  }
  if(a===null||rawB===null)return null;
  const b=n.rightScale!==undefined?rawB*n.rightScale:rawB;
  switch(n.op){case "+":return a+b;case "-":return a-b;case "*":return a*b;case "/":return b===0?null:a/b;case "%":return b===0?null:a%b;case "==":return a===b;case "!=":return a!==b;case "<":return a<b;case ">":return a>b;case "<=":return a<=b;case ">=":return a>=b;}}if(n.k==='literal')return n.value;if(n.k==='ref'){const scope=scopes.findLast(s=>Object.hasOwn(s,n.path[0]));let v=scope?scope[n.path[0]]:binding(n.path[0]);for(const k of n.path.slice(1))v=v[k];return v;}if(n.k==='object')return Object.fromEntries(n.fields.map((f:Node)=>[f.name,value(f.value)]));if(n.k==='call'&&n.name==='is_empty')return value(n.args[0]).length===0;if(n.k==='call'&&p.types.get(n.name)?.kind==='nominal')return convert(p.types.get(n.name)!,value(n.args[0]),'parse');throw Error('Unsupported runtime expression '+n.k);}
 function binding(name:string):any {
  const saved=scopes;scopes=[];
  try{return globalBinding(name);}catch(error){
   if(error instanceof DeferredParameter)throw error;
   const message=(error as Error).message,b=p.bindings.get(name);
   if(!b||/^(SubmitFailed|CheckFailed)\n/.test(message))throw error;
   const contract=/Model (transform contradicts|result exceeds|result Schema does not match)|projection does not match|contract changed|no such function:|Unsupported SQL (function|expression)/i.test(message);
   throw Error(renderDiagnostics(p.source,[{at:b.pivot?(b.ast.steps.at(-1)?.at??b.ast.at):b.ast.at,message,stage:'runtime',asset:b.ast.owner??name,code:contract?'runtime-contract':b.ast.name==='input'?'runtime-input':'runtime-value',...(contract?{reason:'运行实现或结果违背检查期已证明的契约',suggestion:'核对模型及宿主版本并修复实现；不要通过放宽类型或上界掩盖此错误'}:b.ast.name==='input'?{reason:'运行期输入不符合声明的类型或编码',suggestion:'核对输入字段、业务类型编码及可空性；不要修改 Schema 来掩盖错误值'}:{})}],'SubmitFailed'));
  }finally{scopes=saved;}

 }
 function tableCounts(name:string):{fetched_count:number;total_count:number}{
  const rows=binding(name),fetched_count=rows.length;
  return {fetched_count,total_count:(rows as any)[TABLE_COUNTS]?.total_count??tableTotals.get(name)??fetched_count};
 }
 function globalBinding(name:string):any {
  if(cache.has(name))return cache.get(name);const b=p.bindings.get(name)!;let v:any;
  if(parametersOnly && b.kind==='model')throw new DeferredParameter([name]);
  if(parametersOnly && b.ast.k==='call' && b.ast.name==='input' && !Object.hasOwn(inputs,name))throw new DeferredParameter([name]);
  if(b.kind==='model'){v=remote(name);if(b.type.kind==='option'){v=attachBoundaryTie(v.length?{tag:'Some',value:v[0]}:{tag:'None'},tableBoundaryTies.get(name));}else if(b.type.kind==='schema'){if(v.length!==1)throw Error('Model transform contradicts published exact single-row contract: '+name);v=v[0];}else if(b.type.kind==='scalar'){if(v.length!==1||typeof v[0]?.count!=='number')throw Error('Model transform contradicts published scalar count contract: '+name);v=v[0].count;}}
  else if(b.ast.k==='call'&&b.ast.name==='input'){try{v=convert(b.type,inputs[name],'parse');}catch(e){throw Error('Invalid input '+name+': '+(e as Error).message);}}
  else if(b.kind==='tree'){const previous=dataScope;dataScope=name===p.answer?'answer':'reports/'+name;try{v=render(b.ast.root);}finally{dataScope=previous;}}
  else if(b.kind==='literal_table'){
   if(b.result!.maxRows!>500)throw Error('Materialization requires a proven bound <= 500');
   const rows=b.ast.args[0].items.map((row:Node)=>convert(b.type.inner!,value(row),'parse'));
   v=attachTableCounts(rows,rows.length);
  }
  else v=value(b.ast);cache.set(name,v);return v;
 }
 type FigureNumbers={charts:number;tables:number};
 const answerNumbers:FigureNumbers={charts:0,tables:0};
 const figureLabel=(kind:'chart'|'table',numbers:FigureNumbers)=>kind==='table'?'表 '+(++numbers.tables):'图 '+(++numbers.charts);
 function reportNode(n:Node,numbers:FigureNumbers):string {
  if(n.k==='literal')return html(n.value);
  if(n.k==='if')return (value(n.test)?n.yes:n.no).map((c:Node)=>reportNode(c,numbers)).join('');
  if(n.k==='iflet'){const v=value(n.test),yes=v!==null&&v!==undefined&&v?.tag!=='None';if(!yes)return n.no.map((c:Node)=>reportNode(c,numbers)).join('');scopes.push({[n.name]:v?.tag==='Some'?v.value:v});try{return n.yes.map((c:Node)=>reportNode(c,numbers)).join('');}finally{scopes.pop();}}
  const attrs=Object.fromEntries(n.attrs.map((a:Node)=>[a.name,a.value]));
  if(n.name==='UseValue'){
   const reference=attrs.ref.path.join('.');
   const shown=componentValue(n);recordValue(n,shown);
   const title=n.attrs.find((a:Node)=>a.name==='ref').sourceText??reference;
   return '<span data-oks-ref="'+html(reference)+'" title="'+html(title)+'">'+html(shown)+'</span>';
  }
  if(n.checkedSpec||n.name==='ColumnChart'){
   const figure=renderChart(n);
   const label=figureLabel(figure.kind,numbers);recordData((figure.kind==='table'?'tables/':'figures/')+(figure.kind==='table'?numbers.tables:numbers.charts),figure.dataText??(figure.kind==='table'?figure.content:''));
   return '<figure>'+(figure.kind==='table'?figure.html:figure.content)+'<figcaption><span class="item-no">'+label+'</span>'+html(figure.title??'')+'</figcaption></figure>';
  }
  const tag=n.name==='Report'?'article':n.name;
  const attributes=Object.entries(attrs).filter(([key])=>n.name!=='Report'||key!=='title').map(([key,node]:[string,any])=>' '+key+'="'+html(node.value)+'"').join('');
  return '<'+tag+attributes+'>'+n.children.map((c:Node)=>reportNode(c,numbers)).join('')+(['br','hr'].includes(tag)?'':'</'+tag+'>');
 }
 function presented(t:Type|undefined,v:any,digits?:number,format?:TimeFormat):any {
  if(t?.kind==='option')return presented(t.inner,v?.tag==='Some'?v.value:v?.tag==='None'?null:v,digits,format);
  const labels=t?.codec?.variantLabels;
  if(labels&&v!=null&&Object.hasOwn(labels,display(v)))return labels[display(v)];
  return p.host?.formatValue?p.host.formatValue(t,v,digits,format):formatValue(t,v,digits,format);
 }
 function resolvedTimeFormat(format:any):TimeFormat|undefined {return format?{...(format.date_style?{date_style:format.date_style}:{}),...(format.time_zone?{time_zone:value(format.time_zone)}:{})}:undefined;}
 const tables=new Map<Node,ReturnType<typeof tablePresentation>>();
 function previewOptions(n:Node):TablePreviewOptions|undefined{
  if(!execution.onTable||dataScope!=='answer'||n.name!=='Table')return;
  const table=tables.get(n)!;
  return 'locale' in table?{locale:table.locale,alternateSpec:table.alternateSpec}:{};
 }
 const viewerZone=execution.clientTimeZoneStatus==='resolved'?(context as {timeZone?:string}|null)?.timeZone:undefined;
 function presentationSpec(n:Node):any {
  const cached=tables.get(n);
  if(cached)return cached.spec;
  const spec={...n.checkedSpec,...(n.checkedTimeFormats?{formats:Object.fromEntries(Object.entries(n.checkedTimeFormats).map(([key,format])=>[key,resolvedTimeFormat(format)]))}:{})};
  // This channel is populated from model metadata only, never from a tree.
  delete spec.displayFormats;
  const sort=model?.finalOrder??n.checkedSortHeader;
  const defaults=Object.entries((n.checkedFields??{}) as Record<string,Type>).flatMap(([key,type])=>{
   const labels=(type.kind==='option'?type.inner:type)?.codec?.variantLabels;
   return labels&&Object.keys(labels).length?[[key,{entries:Object.entries(labels)}]]:[];
  });
  // An enum codec supplies a single default name. Explicit lookups and the
  // locale-specific catalog take priority in each rendered language.
  function withDefaults<T extends {value_labels?:Record<string,unknown>}>(target:T):T{
   if(defaults.length)target.value_labels={...Object.fromEntries(defaults),...target.value_labels};
   return target;
  }
  if(n.checkedValueLabels){
   spec.value_labels={...spec.value_labels,...Object.fromEntries(Object.entries(n.checkedValueLabels).map(([key,config])=>{
    const {entries,fallback,keyColumn='value',labelColumns}=config as {entries:Node;fallback?:Node;keyColumn?:string;labelColumns?:string[]};
    const rows=labelColumns?binding(entries.path[0]):entries.items.map((entry:Node)=>Object.fromEntries(
     entry.fields.map((field:Node)=>[field.name,value(field.value)])));
    const labels=new Map<unknown,string>();
    for(const row of rows){
     const input=row[keyColumn];
     const labelKey=input&&typeof input==='object'&&typeof input.tag==='string'?display(input):input;
     if(labels.has(labelKey))throw Error('Duplicate display label key for '+key);
     labels.set(labelKey,labelColumns?labelColumns.map(column=>row[column]).join(' / '):row.label);
    }
    return [key,{fallback:fallback?value(fallback):undefined,entries:[...labels]}];
   }))};
  }
  const name=n.attrs.find((a:Node)=>a.name==='data')?.value.path[0];
  const source=p.bindings.get(name);
  const intent=source?.pivot?undefined:source?.intent;
  if(n.name==='LineChart'&&intent&&typeof spec.x==='string'&&!Object.hasOwn(spec.formats??{},spec.x)){
   const index=dayZoneParameter(intent,spec.x);
   const zone=index===undefined?undefined:acquisitions.find(item=>item.binding===name)?.parameters[index];
   if(typeof zone==='string')spec.formats={...spec.formats,[spec.x]:{time_zone:zone,date_style:'Date'}};
  }
  const locale=execution.locale==='en-US'?'en-US':'zh-CN';
  if(n.name==='Table'){
   const presentation=tablePresentation(intent,p.model?.displayLabels,spec,sort,locale,viewerZone,
    n.checkedFields,source?.type.inner?.fields);
   withDefaults(presentation.spec);
   if('alternateSpec' in presentation)withDefaults(presentation.alternateSpec);
   tables.set(n,presentation);
   return presentation.spec;
  }
  if(!intent||!p.model?.displayLabels?.length||!p.host)return withDefaults(spec);
  return withDefaults(chartPresentation(intent,p.model.displayLabels,spec,locale,viewerZone,key=>{
   // Let the host decide whether the checked axis is categorical and the
   // component accepts this mapping. Reuse compiler-style empty lookup samples.
   const value_labels={...n.checkedSpec.value_labels,[key]:{entries:[]}};
   try{p.host!.checkFigure(n.name,{...n.checkedSpec,value_labels},n.checkedFields);return true;}
   catch{return false;}
  }));
 }
 function componentValue(n:Node):any {
  const attrs=Object.fromEntries(n.attrs.map((a:Node)=>[a.name,a.value]));
  return presented(expressionType(attrs.ref),value(attrs.ref),n.checkedPrecision,resolvedTimeFormat(n.checkedTimeFormat));
 }
 function pivotCell(value:unknown):unknown{
  if(!value||typeof value!=='object'||!('tag' in value))return value;
  if(value.tag==='Some'&&'value' in value)return value.value;
  if(value.tag==='None')return null;
  return value;
 }
 function mappedLabel(mapping:{entries:[unknown,string][];fallback?:string}|undefined,rawValue:unknown):string|undefined{
  if(!mapping)return undefined;
  const identity=rawValue&&typeof rawValue==='object'&&'tag' in rawValue?display(rawValue):rawValue;
  return mapping.entries.find(([k])=>k===identity)?.[1]??mapping.fallback;
 }
 function pivotLabels(rows:SqlRow[],column:string,index:string,labelMapping?:{entries:[unknown,string][];fallback?:string}):Map<string,string>{
  const labels=new Map<string,string>(),used=new Set([index]);
  for(const row of rows){
   const key=JSON.stringify(row[column]);
   if(labels.has(key))continue;
   const label=mappedLabel(labelMapping,row[column])??display(row[column]);
   let unique=label;
   for(let suffix=2;used.has(unique);suffix++)unique=label+' ('+suffix+')';
   labels.set(key,unique);used.add(unique);
  }
  return labels;
 }
 function tableStatistics(n:Node,rows:SqlRow[]):string {
  if(!rows.length)return '';
  const fields:Record<string,Type>=n.checkedFields;
  const spec=n.checkedSpec;
  const lines:string[]=[];
  for(const key of spec.columns??Object.keys(fields)){
   const field=fields[key];
   const type=field?.kind==='option'?field.inner:field;
   if(type?.kind!=='scalar'||(type.name!=='Int'&&type.name!=='Float'))continue;
   if(n.checkedValueLabels?.[key]||spec.scales?.[key]||type.presentation)continue;
   const values=rows.map(row=>readProjection(row,key.split('.'))).filter(value=>value!=null);
   if(!values.every(Number.isFinite))continue;
   const zeros=values.filter(value=>value===0).length;
   const stats=[`非空 ${values.length}`,`零值 ${zeros}`,`非零 ${values.length-zeros}`];
   if(values.length){
    stats.push(`最小 ${Math.min(...values)}`,`最大 ${Math.max(...values)}`);
    if(type.name==='Int'&&values.every(Number.isSafeInteger)){
     const sum=values.reduce((total:bigint,value:number)=>total+BigInt(value),0n);
     stats.push(`合计 ${sum}`);
    }else if(type.name==='Float'){
     const sum=values.reduce((total:number,value:number)=>total+value,0);
     if(Number.isFinite(sum))stats.push(`合计约 ${Number(sum.toPrecision(12))}`);
    }
   }
   lines.push('- '+md(spec.labels?.[key]??key)+'　'+stats.join('，'));
  }
  return lines.length?'\n\n仅统计已展示的 '+rows.length+' 行，按原始数值计算\n\n'+lines.join('\n'):'';
 }
 function renderChart(n:Node):import('./host.ts').FigureOutput {
  const a=Object.fromEntries(n.attrs.map((f:Node)=>[f.name,f.value]));const ref=(key:string)=>a[key].path[0];
  const input=p.bindings.get(ref('data'))!;
  const viewportData=input.viewport?remoteViewport(ref('data'),n.checkedViewport??{limit:Math.min(input.viewport.max_limit,n.name==='Table'?20:100),offset:0}):undefined;
  const limit=presentationLimit(n.name,!!input.pivot);
  if(!viewportData){
   for(const key of ['data','nodes'])if(a[key]){const b=p.bindings.get(ref(key));if(b?.result?.maxRows===undefined||b.result.maxRows>limit||(!b.pivot&&binding(ref(key)).length>limit))throw Error('Presentation requires a proven and actual bound <= '+limit);}
  }else if(viewportData.rows.length>viewportData.viewport.limit||viewportData.viewport.limit>input.viewport!.max_limit){
   throw Error('Viewport presentation exceeds viewport bound');
  }
  const dataRows=(name:string)=>viewportData&&name===ref('data')?viewportData.rows:binding(name);
  const withTotal=(figure:import('./host.ts').FigureOutput,pivotRows?:number):import('./host.ts').FigureOutput=>{
   const tie=!viewportData?(dataRows(ref('data')) as any)?.[TABLE_BOUNDARY_TIE] as import('./model.ts').BoundaryTieResult|undefined:undefined;
   const rawSpec=n.checkedSpec;
   const tieKeyLabel=(key:string):string=>{
    const tableLabel=rawSpec?.labels&&Object.hasOwn(rawSpec.labels,key)?rawSpec.labels[key]:undefined;
    if(typeof tableLabel==='string'&&tableLabel.trim())return tableLabel.trim();
    if(rawSpec?.value===key&&typeof rawSpec.value_label==='string'&&rawSpec.value_label.trim())return rawSpec.value_label.trim();
    if(rawSpec?.x===key&&typeof rawSpec.x_label==='string'&&rawSpec.x_label.trim())return rawSpec.x_label.trim();
    if(rawSpec?.y===key&&typeof rawSpec.y_label==='string'&&rawSpec.y_label.trim())return rawSpec.y_label.trim();
    if(Array.isArray(rawSpec?.metrics)){
     const matched=rawSpec.metrics.find((m:any)=>m?.value===key&&typeof m.label==='string'&&m.label.trim());
     if(matched)return matched.label.trim();
    }
    if(Array.isArray(rawSpec?.series)){
     const matched=rawSpec.series.find((s:any)=>s?.value===key&&typeof s.label==='string'&&s.label.trim());
     if(matched)return matched.label.trim();
    }
    return key;
   };
   const tieNote=tie?.tied?`第 ${tie.rank} 位按 ${tie.keys.map(tieKeyLabel).join('、')} 存在榜单外并列项`:'';
   if(figure.kind!=='table'){
    if(!viewportData){
     if(!tieNote)return figure;
     return {...figure,title:figure.title?figure.title+'（'+tieNote+'）':tieNote,dataText:tieNote+'\n\n'+(figure.dataText??'')};
    }
    const fetched=viewportData.rows.length,total=viewportData.total,offset=viewportData.viewport.offset;
    const summary=offset===0
     ?(fetched<total?`共 ${total} 条，展示前 ${fetched} 条`:`共 ${total} 条`)
     :(fetched>0?`共 ${total} 条，展示第 ${offset+1}–${offset+fetched} 条`:`共 ${total} 条（第 ${offset+1} 条起无数据）`);
    return {...figure,title:figure.title?figure.title+'（'+summary+'）':summary,dataText:summary+'\n\n'+(figure.dataText??'')};
   }
   const fetched_count=pivotRows??(viewportData?viewportData.rows.length:tableCounts(ref('data')).fetched_count);
   const total_count=pivotRows??(viewportData?viewportData.total:tableCounts(ref('data')).total_count);
   const offset=viewportData?viewportData.viewport.offset:0;
   const baseSummary=viewportData
    ?offset===0
     ?(fetched_count<total_count?`共 ${total_count} 条，展示前 ${fetched_count} 条`:`共 ${total_count} 条`)
     :(fetched_count>0?`共 ${total_count} 条，展示第 ${offset+1}–${offset+fetched_count} 条`:`共 ${total_count} 条（第 ${offset+1} 条起无数据）`)
    :(fetched_count<total_count?`共 ${total_count} 条，展示 ${fetched_count} 条`:`共 ${total_count} 条`);
   const summary=tieNote?`${baseSummary}（${tieNote}）`:baseSummary;
   const statistics=execution.tableStatistics&&!input.pivot?tableStatistics(n,dataRows(ref('data'))):'';
   return {...figure,content:summary+'\n\n'+figure.content,
    html:'<p>'+html(summary)+'</p>'+(figure.html??''),dataText:summary+'\n\n'+(figure.dataText??figure.content)+statistics};
  };
  const pivot=input.pivot;
  if(pivot&&n.name==='Table'){
   const {index,columns,values}=pivot;
   const rows:SqlRow[]=binding(ref('data'));
   const spec=presentationSpec(n);
   const fields=input.result!.element.fields!;
   const indexMapping=spec.value_labels?.[index],columnMapping=spec.value_labels?.[columns];
   const keys=pivotLabels(rows,columns,index,columnMapping);
   const byIndex=new Map<string,{axis:unknown;cells:Map<string,unknown>}>();
   for(const row of rows){
    const key=JSON.stringify(row[index]);
    let item=byIndex.get(key);
    if(!item){
     item={axis:row[index],cells:new Map()};
     byIndex.set(key,item);
    }
    item.cells.set(JSON.stringify(row[columns]),row[values]);
   }
   const dataKeys=[...keys.keys()];
   const headers=[index,...keys.values()];
   const indexFormat=spec.formats?.[index];
   const formatAxis=(axis:unknown)=>mappedLabel(indexMapping,axis)??presented(fields[index],axis,undefined,indexFormat);
   const displayRows=[...byIndex.values()].map(({axis,cells})=>[
    formatAxis(axis),
    ...dataKeys.map(key=>presented(fields[values],cells.get(key)))
   ]);
   const policy=(fields[values].kind==='option'?fields[values].inner:fields[values])?.presentation;
   const csvRows=[...byIndex.values()].map(({axis,cells})=>[
    formatAxis(axis),
    ...dataKeys.map(key=>{
     const v=pivotCell(cells.get(key));
     return policy&&typeof v==='number'?Number((v*policy.multiplier).toPrecision(12)):v;
    })
   ]);
   const csvHeaders=policy?.suffix?[index,...[...keys.values()].map(label=>label+' ('+policy.suffix+')')]:headers;
   const markdownRow=(row:unknown[])=>'| '+row.map(value=>value==null?'':md(value)).join(' | ')+' |';
   const content=[markdownRow(headers),markdownRow(headers.map(()=> '---')),...displayRows.map(markdownRow)].join('\n')+(rows.length?'':'\n\n无数据');
   const tableHtml='<table><thead><tr>'+headers.map(header=>'<th>'+html(header)+'</th>').join('')+'</tr></thead><tbody>'+
    displayRows.map(row=>'<tr>'+row.map(value=>'<td>'+ (value==null?'':html(value))+'</td>').join('')+'</tr>').join('')+'</tbody></table>';
   const csv=csvCells([csvHeaders,...csvRows]);
   const fence='`'.repeat(Math.max(3,...(csv.match(/`+/g)??[]).map(run=>run.length+1)));
   const tablePreview=previewOptions(n)?{headers,rows:displayRows.map(row=>row.map(cell=>String(cell??'')))}:undefined;
   return withTotal({kind:'table',content,html:tableHtml+(rows.length?'':'<p>无数据</p>'),title:spec.title,dataText:fence+'csv\n'+csv+'\n'+fence,tablePreview},displayRows.length);
  }
  if(n.checkedSpec&&p.host){
   const rows=(name:string)=>dataRows(name).map((row:any)=>Object.fromEntries(Object.entries(row).map(([k,v]:[string,any])=>[k,v&&typeof v==='object'&&typeof v.tag==='string'?display(v):v])));
   // Resolve inputs outside the rendering catch: an upstream failure keeps its own location.
   const data=rows(ref('data')).map((row:any)=>({...row,...Object.fromEntries((n.checkedPaths??[]).map((path:string[])=>[path.join('.'),readProjection(row,path)]))})),nodes=a.nodes?rows(ref('nodes')):undefined;
   if(pivot){
    const raw:SqlRow[]=binding(ref('data'));
    const labels=pivotLabels(raw,pivot.columns,pivot.index);
    for(const [i,row] of data.entries()){
     row[pivot.columns]=labels.get(JSON.stringify(raw[i][pivot.columns]));
     row[pivot.values]=pivotCell(raw[i][pivot.values]);
    }
   }
   try{
    const spec=presentationSpec(n);
    return withTotal(p.host.renderFigure(n.name,spec,data,n.checkedFields,nodes,previewOptions(n)));
   }
   catch(error){
    const asset=[...p.bindings].filter(([,b])=>b.kind==='tree'&&b.ast.root.at<=n.at).sort((a,b)=>b[1].ast.root.at-a[1].ast.root.at)[0]?.[0];
    const message=n.name+'(data = '+ref('data')+'): '+(error as Error).message;
    throw Error(renderDiagnostics(p.source,[{at:n.at,message,stage:'runtime',asset}],'SubmitFailed'));
   }
  }
  const field=(key:string)=>{const projection=a[key],contract=projection.checkedType,row=p.bindings.get(ref('data'))!.result!.element;if(contract?.kind!=='projection'||!same(contract.input,row)||!same(contract.output,projectionType(row,projection.path)))throw Error('Field projection does not match its checked row contract');return projection.path.join('.');};
  if(n.name==='Table'){
   const spec=presentationSpec(n),fields=n.checkedFields,rows=dataRows(ref('data')),columns=spec.columns??Object.keys(fields);
   const cell=(row:SqlRow,key:string,spec:any)=>{
    const mapping=Object.hasOwn(spec.value_labels??{},key)?spec.value_labels[key]:undefined;
    const input=Object.hasOwn(row,key)?row[key]:readProjection(row,key.split('.'));
    const identity=input&&typeof input==='object'&&'tag' in input?display(input):input;
    return mapping?.entries.find(([value]:[unknown,string])=>value===identity)?.[1]
     ??mapping?.fallback??presented(fields[key],input,spec.precision,spec.formats?.[key]);
   };
   const cells=(presentation:any)=>({
    headers:columns.map((key:string)=>presentation.labels?.[key]??key),
    rows:rows.map((row:SqlRow)=>columns.map((key:string)=>display(cell(row,key,presentation))))
   });
   const shown=cells(spec);
   const content='| '+shown.headers.map(md).join(' | ')+' |\n| '+columns.map(()=>'---').join(' | ')+' |\n'+shown.rows.map((row:string[])=>'| '+row.map(md).join(' | ')+' |').join('\n');
   const tableHtml='<table><thead><tr>'+shown.headers.map((key:string)=>'<th>'+html(key)+'</th>').join('')+'</tr></thead><tbody>'+shown.rows.map((row:string[])=>'<tr>'+row.map(value=>'<td>'+html(value)+'</td>').join('')+'</tr>').join('')+'</tbody></table>';
   const figure=withTotal({kind:'table',content,html:tableHtml+(rows.length?'':'<p>无数据</p>'),title:spec.title});
   const options=previewOptions(n);
   if(!options)return figure;
   try{
    const {locale,alternateSpec}=options;
    const tablePreview:TablePreview=shown;
    if(locale&&alternateSpec){
     tablePreview.locale=locale;
     tablePreview.localized={[locale==='en-US'?'zh-CN':'en-US']:cells({...spec,...alternateSpec})};
    }
    return {...figure,tablePreview};
   }catch{return figure;}
  }
  if(n.name==='ColumnChart'){
   const rows=dataRows(ref('data')).map((row:any)=>({...row,...Object.fromEntries(['x','value'].map(key=>[a[key].path.join('.'),readProjection(row,a[key].path)]))})),x=field('x'),y=field('value'),width=Math.max(320,rows.length*80),height=240,max=Math.max(1,...rows.map((r:any)=>Number(r[y]??0)));
   const bars=rows.map((r:any,i:number)=>{const h=Math.max(0,Number(r[y]??0))/max*170;return `<rect x="${i*80+20}" y="${190-h}" width="45" height="${h}" fill="#3977b8"/><text x="${i*80+20}" y="210">${html(r[x])}</text>`;}).join('');
   return {kind:'chart' as const,content:`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><metadata>${html(JSON.stringify({spec:{x,y},data:rows}))}</metadata>${bars}</svg>`};
  }

  throw Error('Unknown chart component '+n.name);
 }
 function render(n:Node,numbers:FigureNumbers=answerNumbers):any {
  if(n.k==='literal')return md(n.value);
  if(n.k==='iflet'){const v=value(n.test);const yes=v?.tag==='Some'||v!==null&&v!==undefined&&v?.tag!=='None';if(!yes)return n.no.map((c:Node)=>render(c,numbers)).join('\n\n');scopes.push({[n.name]:v?.tag==='Some'?v.value:v});try{return n.yes.map((c:Node)=>render(c,numbers)).join('\n\n');}finally{scopes.pop();}}
  if(n.k==='if')return (value(n.test)?n.yes:n.no).map((c:Node)=>render(c,numbers)).join('\n\n');
  const a=Object.fromEntries(n.attrs.map((f:Node)=>[f.name,f.value]));
  const ref=(key:string)=>a[key].path[0];
  if(n.name==='Report')return {kind:'report',title:a.title?.value,html:reportNode(n,{charts:0,tables:0})};
  if(n.checkedSpec||n.name==='ColumnChart'){
   const figure=renderChart(n),label=figureLabel(figure.kind,numbers),caption=label+(figure.title?'：'+figure.title:'');recordData((figure.kind==='table'?'tables/':'figures/')+(figure.kind==='table'?numbers.tables:numbers.charts),figure.dataText??(figure.kind==='table'?figure.content:''));
   if(figure.kind==='table'){
    const original='**'+md(caption)+'**\n\n'+figure.content;
    if(execution.onTable&&dataScope==='answer'&&n.name==='Table'){
     const data=ref('data'),binding=p.bindings.get(data),total=tableTotals.get(data);
     const acquisition=acquisitions.find(item=>item.binding===data);
     const serverPage=binding?.intent&&!binding.pivot&&binding.includeTotal&&acquisition&&total!==undefined&&!n.checkedPaths?.length;
     const preview=figure.tablePreview;
     if(binding&&(serverPage||preview)){
      try{
       execution.onTable({name:data,view:n.checkedView,binding,parameters:acquisition?.parameters??[],...tables.get(n)!,
        ordinal:numbers.tables,total:total??preview!.rows.length,original:original.trimEnd(),
        ...(serverPage?{}:{serverPage:false}),...(preview?{preview}:{})});
      }catch{/* An optional interaction must not suppress the rendered table. */}
     }
    }
    return original;
   }
   const name='chart_'+(++chartSerial);
   artifacts[name+'.svg']=figure.content;
   if(dataScope==='answer'&&numbers.charts<=16){
    if(figure.lineChart){
     const line={id:name,...figure.lineChart};
     interactionCharts.push(line);
     // A declaration scopes drill permissions, never the visibility of neighbouring charts.
     const data=ref('data');
     const spec=n.lineSourceSpec??n.checkedSpec;
     const declarations=p.interactions.filter(i=>i.valid&&(i.kind==='drill_down'||i.kind==='drill_path'));
     const eligible=!declarations.length||declarations.some(i=>i.source===data&&i.field===spec.value&&(!i.view||i.view===n.checkedView));
     if(eligible&&!interactionChart)interactionChart=line;
     const first=interactionChart===line;
     if(execution.onLineBlock||first&&execution.onLine){
      const binding=p.bindings.get(data),rows=remoteRows.get(data);
      const acquisition=acquisitions.find(item=>item.binding===data);
      if(binding?.intent&&rows&&acquisition&&rows.length===figure.lineChart.rows.length){
       try{
        const source={name:data,view:n.checkedView,sourceAt:n.at,binding,interactions:p.interactions,rows,parameters:acquisition.parameters,spec,chart:line};
        execution.onLineBlock?.(source,name);
        if(first)execution.onLine?.(source);
       }catch{/* Unavailable actions do not invalidate a visible figure. */}
      }
     }
    }else if(figure.interactiveFigure){
     interactionCharts.push({id:name,kind:'figure',title:figure.title||label,figure:figure.interactiveFigure});
     if(execution.onCategory&&figure.categoryRows){
      const data=ref('data'),binding=p.bindings.get(data),rows=remoteRows.get(data);
      const acquisition=acquisitions.find(item=>item.binding===data);
      const column=n.name==='BarChart'?n.checkedSpec.category:n.checkedSpec.x;
      if(binding?.intent&&rows&&acquisition&&typeof column==='string')
       execution.onCategory({chartId:name,name:data,view:n.checkedView,interactions:p.interactions,binding,
        parameters:acquisition.parameters,column,rows,categories:figure.categoryRows,
        ...(n.name==='BarChart'&&typeof n.checkedSpec.value==='string'?{valueColumn:n.checkedSpec.value}:{})});
     }
    }
   }
   return '!['+md(caption)+']('+name+'.svg)\n\n'+md(caption);
  }

  const children=()=>n.children.map((c:Node)=>render(c,numbers)).join(['p','span','a','code','pre','li','h1','h2','h3','strong','em'].includes(n.name)?'':'\n\n');
  if(n.name==='br')return '  \n';
  if(n.name==='hr')return '\n\n---\n\n';
  if(n.name==='ul'||n.name==='ol')return n.children.map((child:Node,index:number)=>(n.name==='ol'?String(index+1)+'. ':'- ')+render(child,numbers).replaceAll('\n','\n  ')).join('\n');
  if(n.name==='blockquote')return children().split('\n').map((line:string)=>'> '+line).join('\n');
  if(n.name==='pre'){const text=children(),fence='`'.repeat(Math.max(3,...(text.match(/`+/g)??[]).map((s:string)=>s.length+1)));return fence+'\n'+text+'\n'+fence;}
  if(n.name==='code'){const text=children(),fence='`'.repeat(Math.max(1,...(text.match(/`+/g)??[]).map((s:string)=>s.length+1)));return fence+' '+text+' '+fence;}
  if(n.name==='a')return '['+children()+']('+a.href.value.replaceAll(' ','%20').replaceAll('(','%28').replaceAll(')','%29')+')';
  if(n.name==='UseValue'){
   const shown=componentValue(n);recordValue(n,shown);
   const text=display(shown).replace(/([\\`*_\[\]<>|])/g,'\\$1').replace(/\r?\n/g,' ');
   return text?'*'+text+'*':'';
  }
  if(n.name==='UseReport'){
   const name=ref('ref'),report=binding(name),json=(v:unknown)=>JSON.stringify(v).replaceAll('<','\\u003c');
   includedReports.add('reports/'+name);
   const captured=contextLoaded?contextSnapshot:context??null;
   const archive={version:1,context:{run:runId,batch:runId,sourceHash:createHash('sha256').update(p.source).digest('hex'),startedAt,model:p.model?{hash:p.modelImplementationId,domain:p.modelContractId}:null,captures:[{binding:'context',at:{line:1,column:1},value:captured},{binding:'input',at:{line:1,column:1},value:inputs}],acquisitions}};
   const source=p.source.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
   artifacts[name+'.html']='<!doctype html><meta charset="utf-8"><title>'+html(report.title??name)+'</title><style>'+(p.host?.reportStyle??'')+'</style>'+report.html+'\n<script type="text/plain" id="dari-source">'+source+'</script>\n<script type="application/json" id="dari-context">'+json(archive)+'</script>';
   const label=display(report.title??name).replace(/([\\`*_\[\]<>|])/g,'\\$1').replace(/\r?\n/g,' ');
   return '['+label+']('+name+'.html)';
  }
  const s=children();return /^h[123]$/.test(n.name)?'#'.repeat(Number(n.name[1]))+' '+s:n.name==='strong'?'**'+s+'**':n.name==='em'?'*'+s+'*':s;
 }
 function renderAnswer(){
 const answer=binding(p.answer);const dataDocument=['answer',...includedReports].flatMap(scope=>{const values=valueSections.get(scope);return [...(dataSections.get(scope)??[]),...(values?.length?['## '+scope.replace(/^reports\//,'report/')+'/values\n\n'+values.join('\n')]:[])];}).join('\n\n');
 return {answer,artifacts,queries,dataDocument,deliveryId:runId,...(interactionChart?{interactionChart}:{}),
  interactionCharts,values:Object.fromEntries([...cache].filter(([name])=>!p.bindings.get(name)?.internal))};
 }
 return {renderAnswer,value};
}
