import {projectedTime} from './projected-time.ts';
import {intentInputs} from '@local/dari-core';
import {randomUUID} from 'node:crypto';
import {Temporal} from '@js-temporal/polyfill';
import type {Binding,LineSource,QueryExprType} from '@local/dari-core';
import {snapshot} from './device-actions.ts';
import type {SessionLike} from './host.ts';
import type {WorkspaceEntry} from './knowledge.ts';
import type {TableOptions} from './table-page.ts';

type Bounds={from:string;to:string};
export type DateRange=Bounds&{binding:string;start:number;end:number;zone:string;limit:number};
export type Rebind=Pick<DateRange,'binding'|'start'|'end'>&{lower:string;upper:string};
type Category={chartId:string;index:number};
type Revision={instance:string;sequence:number};
export function validPageRevision(value:unknown):value is Revision{
 if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).length!==2)return false;
 const {instance,sequence}=value as Revision;
 return typeof instance==='string'&&/^[0-9a-f]{32}$/.test(instance)&&Number.isSafeInteger(sequence)&&sequence>0;
}
type Action=import('./trend-views.ts').TrendRequest|{action:'view';from:string;to:string}|(TableOptions&{action:'page';page:number;filter?:Category|Category[];search?:string;revision?:Revision})|{action:'profile'}|{action:'children'};
export type ViewRequest=Action&{version:1;sessionId:string;deliveryId:string;chartId:string;actionId:string};
type Identity={session:SessionLike;stamp:string;deliveryId:string;chartId:string};
type Handler={kind:Action['action'];run:(request:ViewRequest,signal:AbortSignal)=>Promise<unknown>;onOpen?:()=>()=>void};
type PageWindow={sequence:number;selection:string};
type Ticket=Identity&Handler&{expires:number;windows?:Map<string,PageWindow>};

const datePattern=/^\d{4}-\d{2}-\d{2}$/;
function localDay(value:unknown,zone:string){
 if(typeof value==='number')value=new Date(value).toISOString();
 if(typeof value!=='string')throw Error('Missing date');
 const instant=Temporal.Instant.from(value);
 const day=instant.toZonedDateTimeISO(zone).toPlainDate();
 if(!day.toZonedDateTime(zone).toInstant().equals(instant))throw Error('Partial day');
 return day;
}

// A range is adjustable only for an unambiguous pair of inclusive/exclusive
// parameter comparisons on the precise timestamp used by the checked day bucket.
export function dateParameters(binding:Binding):{q:NonNullable<Binding['intent']>;bucket:Extract<QueryExprType,{kind:'calendar_bucket'|'utc_bucket'}>;start:number;end:number;limit:number}|undefined{
  const root=binding.intent;
  if(root?.source.kind!=='regroup'||!binding.result?.maxRows)return;
  // A device-weighted mean groups samples by device/day first. Only cross
  // that single, unbounded grouping stage; its leaf holds the time predicates.
  const input=root.source.inputs[0];
  if(input.source.kind==='regroup'&&(input.steps.length!==2||
     input.steps[0].kind!=='group_by'||input.steps[1].kind!=='project'))return;
  const q=input.source.kind==='regroup'?input.source.inputs[0]:input;
  if(intentInputs(q))return;
  const projection=q.steps.find(s=>s.kind==='project');
  if(projection?.kind!=='project'||projection.value.kind!=='record')return;
  const buckets=Object.values(projection.value.fields).filter(e=>e.kind==='calendar_bucket'||e.kind==='utc_bucket');
  const group=(input.source.kind==='regroup'?input:root).steps?.find(s=>s.kind==='group_by');
  if(group?.kind==='group_by'&&group.value.kind==='record'){
    for(const key of Object.values(group.value.fields)){
      const time=projectedTime(key,projection.value.fields);
      if(time)buckets.push(time);
    }
  }
  const bucket=buckets[0];
  if(buckets.length!==1||bucket.unit!=='Day'||bucket.conversion)return;
  if(bucket.kind==='calendar_bucket'&&bucket.timeZone.kind!=='parameter')return;
  const lower:number[]=[],upper:number[]=[];
  const timestamp=(e:QueryExprType)=>e.kind==='member'&&e.node===bucket.node&&e.member===bucket.member;
  function interval(e:QueryExprType):boolean{
   if(e.kind!=='binary')return true;
   if(e.op==='&&')return interval(e.left)&&interval(e.right);
   // Rebind only the sample timestamp's exact half-open window. Other
   // predicates, including the tenant's own filters, retain their bindings.
   if(!timestamp(e.left))return true;
   if(e.right.kind!=='parameter'||e.right.type.name!=='Instant')return false;
   if(e.op==='>=')lower.push(e.right.index);
   else if(e.op==='<')upper.push(e.right.index);
   else return false;
   return true;
  }
  for(const step of q.steps)if(step.kind==='filter'&&!interval(step.predicate))return;
  if(lower.length!==1||upper.length!==1||lower[0]===upper[0])return;
  return {q,bucket,start:lower[0],end:upper[0],limit:binding.result.maxRows};
}

export function dateRange(line:Pick<LineSource,'binding'|'name'|'parameters'>):DateRange|undefined{
 try{
  const {binding,parameters,name}=line;
  const slots=dateParameters(binding);
  if(!slots)return;
  const {bucket,start,end,limit}=slots;
  const zone=bucket.kind==='utc_bucket'?'UTC':bucket.timeZone.kind==='parameter'?parameters[bucket.timeZone.index]:undefined;
  if(typeof zone!=='string')return;
  const from=localDay(parameters[start],zone),until=localDay(parameters[end],zone);
  if(Temporal.PlainDate.compare(from,until)>=0)return;
  return {binding:name,start,end,zone,from:from.toString(),to:until.subtract({days:1}).toString(),limit};
 }catch{return;}
}

export function bindRange(range:DateRange,request:Bounds):Rebind{
 const {from,to}=request;
 if(!datePattern.test(from)||!datePattern.test(to))throw Error('Invalid dates');
 const first=Temporal.PlainDate.from(from),last=Temporal.PlainDate.from(to);
 const days=first.until(last).days+1;
 if(days<1||days>range.limit||first.year<1||last.year>=9999)throw Error('Invalid range');
 const midnight=(day:Temporal.PlainDate)=>day.toZonedDateTime(range.zone).toInstant().toString({smallestUnit:'millisecond'});
 return {binding:range.binding,start:range.start,end:range.end,lower:midnight(first),upper:midnight(last.add({days:1}))};
}

export function rebindDates(input:Rebind){
 return (binding:string,values:unknown[])=>{
  if(binding!==input.binding)return values;
  const params=values.slice();
  params[input.start]=Date.parse(input.lower);
  params[input.end]=Date.parse(input.upper);
  return params;
 };
}

// Opaque, short-lived UI actions. Browser input never supplies dataset names,
// tenant or device keys, model parameters, source, paths or SQL.
export function viewActions(workspace:(s:SessionLike)=>WorkspaceEntry){
 // Allow a delivery with 16 snapshots, each with multiple navigable columns.
 // Profile churn must not eject date/paging actions.
 const general=new Map<string,Ticket>(),profiles=new Map<string,Ticket>();
 const registry=(kind:Handler['kind'])=>kind==='profile'||kind==='children'?profiles:general;
 function register(identity:Identity,kind:Handler['kind'],run:Handler['run'],onOpen?:Handler['onOpen']){
  const tickets=registry(kind);
  const now=Date.now();
  for(const [id,t] of tickets){if(t.expires>now)break;tickets.delete(id);}
  if(tickets.size>=(tickets===profiles?32768:128))tickets.delete(tickets.keys().next().value!);
  const actionId=randomUUID();
  tickets.set(actionId,{...identity,kind,run,onOpen,expires:now+30*60*1000});
  return actionId;
 }
 async function run(req:ViewRequest,session:SessionLike,signal:AbortSignal){
  const tickets=registry(req.action);
  const t=tickets.get(req.actionId);
  if(!t||t.kind!==req.action||req.version!==1||!session.id||req.sessionId!==session.id||t.session!==session||
     t.deliveryId!==req.deliveryId||t.chartId!==req.chartId)throw Error('Invalid action');
  const validate=()=>{
   signal.throwIfAborted();
   if(tickets.get(req.actionId)!==t||!t.stamp||t.expires<=Date.now()||snapshot(workspace(session))!==t.stamp){
    tickets.delete(req.actionId);
    throw Error('Expired action');
   }
  };
  validate();
  // Each ticket already fixes the session, delivery and table. A revision
  // orders full window inputs within one opening of that Answer. Gaps are
  // legal: intermediates may have been cancelled before reaching this host.
  let current: (()=>boolean)|undefined;
  let reading:Promise<unknown>;
  // Reserve the click order only for a verified ticket. Commit the selection
  // after both the async read and the final snapshot check have succeeded.
  const opened=req.action==='profile'?t.onOpen?.():undefined;
  if(req.action==='page'&&req.revision!==undefined){
   const {revision,...page}=req;
   if(!validPageRevision(revision)||page.facet||page.exportOnly)throw Error('Invalid page revision');
   const {instance,sequence}=revision;
   const windows=t.windows??=new Map();
   const previous=windows.get(instance);
   if(sequence<=(previous?.sequence??0))throw Error('Stale page request');
   const filters=page.filter===undefined?[]:Array.isArray(page.filter)?page.filter:[page.filter];
   const selection=JSON.stringify(filters.map(f=>[f.chartId,f.index]).sort());
   // A new chart predicate must enter at its first window. Clearing the
   // last selection may restore the previously saved unfiltered page.
   if(filters.length&&selection!==previous?.selection&&page.page!==0)throw Error('Expected first page');
   // The handler checks the target, identity and dimensions synchronously
   // before it starts reading. A rejected input must not advance the clock.
   reading=t.run(page,signal);
   const expected={sequence,selection};
   // Bound state even if a long-lived answer is repeatedly reopened.
   windows.delete(instance);
   if(windows.size>=64)windows.delete(windows.keys().next().value!);
   windows.set(instance,expected);
   current=()=>windows.get(instance)===expected;
  }else reading=t.run(req,signal);
  const result=await reading;
  validate();
  if(current&&!current())throw Error('Superseded page request');
  opened?.();
  return result;
 }
 return {register,run,forget:(id:string)=>general.delete(id)||profiles.delete(id),clear:()=>{general.clear();profiles.clear();}};
}
