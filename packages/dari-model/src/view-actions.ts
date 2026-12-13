import {randomUUID} from 'node:crypto';
import {Temporal} from '@js-temporal/polyfill';
import type {LineSource,QueryExprType} from '@local/dari-core';
import {snapshot} from './device-actions.ts';
import type {SessionLike} from './host.ts';
import type {WorkspaceEntry} from './knowledge.ts';
import type {TableOptions} from './table-page.ts';

type Bounds={from:string;to:string};
export type DateRange=Bounds&{binding:string;start:number;end:number;zone:string;limit:number};
export type Rebind=Pick<DateRange,'binding'|'start'|'end'>&{lower:string;upper:string};
type Category={chartId:string;index:number};
type Action={action:'view';from:string;to:string}|(TableOptions&{action:'page';page:number;filter?:Category|Category[];search?:string})|{action:'profile'}|{action:'children'};
export type ViewRequest=Action&{version:1;sessionId:string;deliveryId:string;chartId:string;actionId:string};
type Identity={session:SessionLike;stamp:string;deliveryId:string;chartId:string};
type Handler={kind:Action['action'];run:(request:ViewRequest,signal:AbortSignal)=>Promise<unknown>};
type Ticket=Identity&Handler&{expires:number};

const datePattern=/^\d{4}-\d{2}-\d{2}$/;
function localDay(value:unknown,zone:string){
 if(typeof value!=='string')throw Error('Missing date');
 const instant=Temporal.Instant.from(value);
 const day=instant.toZonedDateTimeISO(zone).toPlainDate();
 if(!day.toZonedDateTime(zone).toInstant().equals(instant))throw Error('Partial day');
 return day;
}

// A range is adjustable only for an unambiguous pair of inclusive/exclusive
// parameter comparisons on the precise timestamp used by the checked day bucket.
export function dateRange(line:LineSource):DateRange|undefined{
 try{
  const {binding,parameters,name}=line;
  const root=binding.intent;
  if(!root?.regroup||root.branches?.length!==1||!binding.result?.maxRows)return;
  // A device-weighted mean groups samples by device/day first. Only cross
  // that single, unbounded grouping stage; its leaf holds the time predicates.
  const input=root.branches[0];
  if(input.regroup&&(input.branches?.length!==1||input.steps.length!==2||
     input.steps[0].kind!=='group_by'||input.steps[1].kind!=='project'))return;
  const q=input.regroup?input.branches![0]:input;
  if(q.branches)return;
  const projection=q.steps.find(s=>s.kind==='project');
  if(projection?.kind!=='project'||projection.value.kind!=='record')return;
  const buckets=Object.values(projection.value.fields).filter(e=>e.kind==='calendar_bucket'||e.kind==='utc_bucket');
  const bucket=buckets[0];
  if(buckets.length!==1||bucket.unit!=='Day'||bucket.conversion)return;
  const zone=bucket.kind==='utc_bucket'?'UTC':bucket.timeZone.kind==='parameter'?parameters[bucket.timeZone.index]:undefined;
  if(typeof zone!=='string')return;
  const lower:number[]=[],upper:number[]=[];
  const timestamp=(e:QueryExprType)=>e.kind==='member'&&e.node===bucket.node&&e.member===bucket.member;
  function interval(e:QueryExprType){
   if(e.kind!=='binary')return;
   if(e.op==='&&'){interval(e.left);interval(e.right);return;}
   // Rebind only the sample timestamp's exact half-open window. Other
   // predicates, including the tenant's own filters, retain their bindings.
   if(!timestamp(e.left))return;
   if(e.right.kind!=='parameter'||e.right.type.name!=='DateTimeUtc')throw Error('Unsupported date comparison');
   if(e.op==='>=')lower.push(e.right.index);
   else if(e.op==='<')upper.push(e.right.index);
   else throw Error('Unsupported date interval');
  }
  for(const step of q.steps)if(step.kind==='filter')interval(step.predicate);
  if(lower.length!==1||upper.length!==1||lower[0]===upper[0])return;
  const from=localDay(parameters[lower[0]],zone),until=localDay(parameters[upper[0]],zone);
  if(Temporal.PlainDate.compare(from,until)>=0)return;
  return {binding:name,start:lower[0],end:upper[0],zone,from:from.toString(),to:until.subtract({days:1}).toString(),limit:binding.result.maxRows};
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
  params[input.start]=input.lower;
  params[input.end]=input.upper;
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
 function register(identity:Identity,kind:Handler['kind'],run:Handler['run']){
  const tickets=registry(kind);
  const now=Date.now();
  for(const [id,t] of tickets){if(t.expires>now)break;tickets.delete(id);}
  if(tickets.size>=(tickets===profiles?32768:128))tickets.delete(tickets.keys().next().value!);
  const actionId=randomUUID();
  tickets.set(actionId,{...identity,kind,run,expires:now+30*60*1000});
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
  const result=await t.run(req,signal);
  validate();
  return result;
 }
 return {register,run,forget:(id:string)=>general.delete(id)||profiles.delete(id),clear:()=>{general.clear();profiles.clear();}};
}
