import {Temporal} from '@js-temporal/polyfill';
import type {LineChartData} from '@local/dari-core';
import type {DevicePlan} from './device-query.ts';
import type {TrendPlan,TrendSelection,TrendRow,trendQuery} from './trend-query.ts';
import {bindRange,rebindDates,validPageRevision,type ViewRequest} from './view-actions.ts';

type Unit='day'|'hour';
type Item={id:string;mode:Unit|'auto';width:number};
export type TrendRequest={
 action:'trend';from:string;to:string;items:Item[];revision:{instance:string;sequence:number};
};
type Line=LineChartData&{id:string};
type Member={data:Line;imageHref:string;plan:DevicePlan;trend:TrendPlan;dateAction:string};
type Result=NonNullable<ReturnType<typeof trendQuery>>&{limited?:boolean};
const pointLimit=500,eventLimit=600,maxRows=5000,timeoutMs=15000;
const chart=/^chart_(?:[1-9]|1[0-6])$/;
export function validTrendRequest(value:Record<string,unknown>){
 const {action,from,to,items,revision,chartId}=value;
 return Object.keys(value).length===10&&action==='trend'&&validPageRevision(revision)&&
  typeof from==='string'&&typeof to==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(from)&&/^\d{4}-\d{2}-\d{2}$/.test(to)&&from<=to&&
  Array.isArray(items)&&items.length>=1&&items.length<=2&&items[0]?.id===chartId&&
  items.every(i=>i&&typeof i==='object'&&Object.keys(i).length===3&&typeof i.id==='string'&&chart.test(i.id)&&
   ['auto','day','hour'].includes(i.mode)&&Number.isSafeInteger(i.width)&&i.width>=160&&i.width<=4096)&&
  new Set(items.map(i=>i.id)).size===items.length;
}

// Only width is a hint. Neither the browser nor an individual panel sets a
// row limit or decides whether the event as a whole fits the budget.
export function trendBudget(range:TrendPlan['range'],request:TrendRequest){
 const bounds=bindRange(range,request);
 const days=Temporal.PlainDate.from(request.from).until(Temporal.PlainDate.from(request.to)).days+1;
 const hours=(Date.parse(bounds.upper)-Date.parse(bounds.lower))/3600000;
 const planned=request.items.map(({id,mode,width})=>{
  const fit=Math.min(pointLimit,Math.floor(width/4));
  const auto=mode==='auto';
  const unit:Unit=auto?(hours<=fit&&Number.isInteger(hours)?'hour':'day'):mode;
  return {id,unit,auto,fit,reason:auto&&unit==='day'?'按图宽和点数上限显示日均值':''};
 });
 const size=()=>planned.reduce((n,p)=>n+(p.unit==='hour'?hours:days),0);
 // Degrade only automatic selections, in a deterministic order.
 for(const choice of planned.filter(p=>p.auto&&p.unit==='hour').sort((a,b)=>a.fit-b.fit||a.id.localeCompare(b.id))){
  if(size()<=eventLimit)break;
  choice.unit='day';
  choice.reason='两图合计超过 '+eventLimit+' 点，自动改用日均值';
 }
 if(planned.some(p=>p.unit==='hour'&&(!Number.isInteger(hours)||hours>pointLimit)))
  return {error:'小时均值每图最多 '+pointLimit+' 点，请缩短日期范围或改选日均值。'} as const;
 if(days>pointLimit||size()>eventLimit)
  return {error:'一次最多返回 '+eventLimit+' 个点，请缩短日期范围或调整一张图的粒度。'} as const;
 return {bounds,planned,points:size()} as const;
}

// Keep one clock per open instance and affected chart. Independent changes
// may run concurrently. A newer overlapping event cancels the whole prior one.
function revisions(){
 type Entry={sequence:number;work:AbortController};
 const instances=new Map<string,Map<string,Entry>>();
 return (request:TrendRequest)=>{
  const {instance,sequence}=request.revision;
  const clocks=instances.get(instance)??new Map<string,Entry>();
  if(request.items.some(i=>sequence<=(clocks.get(i.id)?.sequence??0)))throw Error('Stale trend event');
  instances.delete(instance);
  if(instances.size>=64){
   const oldest=instances.keys().next().value!;
   for(const item of instances.get(oldest)!.values())item.work.abort();
   instances.delete(oldest);
  }
  instances.set(instance,clocks);
  const work=new AbortController();
  for(const {id} of request.items){
   clocks.get(id)?.work.abort();
   clocks.set(id,{sequence,work});
  }
  return work.signal;
 };
}

function project(member:Member,unit:Unit,rows:TrendRow[],bounds:ReturnType<typeof bindRange>){
 const {data,plan,trend}=member;
 const {zone}=trend.range;
 const metric=trend.metric,other=metric==='cpu'?'memory':'cpu';
 const label=(m:string)=>m==='cpu'?'CPU 使用率':'内存使用率';
 const categories=new Set<string>();
 const shifted=unit==='hour'&&Temporal.Instant.from(bounds.lower).toZonedDateTimeISO(zone).offset!==
  Temporal.Instant.from(bounds.upper).toZonedDateTimeISO(zone).offset;
 const evidence:DevicePlan['evidence']=[];
 const points:DevicePlan['points']=[];
 const values=rows.map(row=>{
  const at=Temporal.Instant.from(row.time).toZonedDateTimeISO(zone);
  const category=at.toPlainDate().toString()+(unit==='hour'?' '+String(at.hour).padStart(2,'0')+':00'+(shifted?' '+at.offset:''):'');
  if(categories.has(category)||row.time<bounds.lower||row.time>=bounds.upper)throw Error('Invalid trend bucket');
  categories.add(category);
  const value=row[metric],samples=metric==='cpu'?row.cpuSamples:row.memorySamples;
  evidence.push({samples,...(row[other]!==null&&{related:[{label:label(other),unit:'%',value:row[other]}]})});
  points.push(value===null?null:{start:row.time,end:at.add({days:1}).startOfDay().toInstant().toString({smallestUnit:'millisecond'}),mean:value,samples});
  return {category,series:label(metric),value};
 });
 const line:Line={...data,title:label(metric),rows:values};
 const device={...plan,evidence,points,parameters:rebindDates(bounds)(trend.binding,plan.parameters)};
 return {line,device};
}

// Both entries must have been projected from the very same checked binding.
// An identical date label, title or initial value is never enough to link them.
export function trendHandler(pair:Member[],
 read:(selection:TrendSelection,signal:AbortSignal)=>Promise<Result>,
 daily:(data:Line,imageHref:string,plan:DevicePlan,signal:AbortSignal,previous:string)=>Promise<Record<string,unknown>>){
 if(pair.length!==2)return;
 const [a,b]=pair;
 if(a.trend.metric===b.trend.metric||a.trend.binding!==b.trend.binding||
    JSON.stringify(a.trend.range)!==JSON.stringify(b.trend.range)||
    JSON.stringify(a.trend.parameters)!==JSON.stringify(b.trend.parameters))return;
 const {trend:plan}=a;
 const advance=revisions();
 return async (request:ViewRequest,signal:AbortSignal)=>{
  if(request.action!=='trend'||!validTrendRequest(request))throw Error('Invalid trend request');
  const members=request.items.map(i=>{
   const member=pair.find(m=>m.data.id===i.id);
   if(!member)throw Error('Unknown trend target');
   return member;
  });
  const start=performance.now();
  const elapsed=()=>Math.round(performance.now()-start);
  const budget=trendBudget(plan.range,request);
  const current=advance(request);
  if('error' in budget)return {error:budget.error,stats:{queries:0,batches:0,rows:0,points:0,elapsedMs:elapsed(),reason:budget.error}};
  const {bounds,planned}=budget;
  const deadline=AbortSignal.timeout(timeoutMs);
  const combined=AbortSignal.any([signal,current,deadline]);
  const units=[...new Set(planned.map(p=>p.unit))];
  try{
   combined.throwIfAborted();
   const result=await read({plan,units,maxRows,from:request.from,to:request.to},combined);
   combined.throwIfAborted();
   const {stats}=result;
   if(result.limited||stats.queries!==1||stats.rows>maxRows||stats.batches>10){
    const reason='读取量已达上限，请缩短日期范围或选择日均值。';
    return {error:reason,stats:{...stats,points:0,elapsedMs:elapsed(),reason}};
   }
   const points=planned.reduce((n,p)=>n+(result[p.unit]?.length??0),0);
   const metrics=()=>({...stats,points,elapsedMs:elapsed()});
   if(points>budget.points||planned.some(p=>(result[p.unit]?.length??0)>pointLimit))throw Error('Trend point budget');
   const updates=[];
   for(const [index,member] of members.entries()){
    const {unit,reason}=planned[index],rows=result[unit];
    if(!rows?.length||!rows.some(r=>r[member.trend.metric]!==null)){
     const error='所选日期内缺少有效样本，已保留上次结果。';
     return {error,stats:{...metrics(),points:0,reason:error}};
    }
    const {line,device}=project(member,unit,rows,bounds);
    // Daily buckets keep the original device drill proof with fresh bounds.
    // Hourly buckets must never receive a stale day-level drill ticket.
    const base=unit==='day'?await daily(line,member.imageHref,device,combined,member.dateAction):{
     ...line,imageHref:member.imageHref,metricLabel:'网络设备'+line.title,
     rows:line.rows.map((r,i)=>({...r,...device.evidence[i]}))
    };
    combined.throwIfAborted();
    const range={actionId:member.dateAction,from:request.from,to:request.to,zone:plan.range.zone,limit:plan.range.limit};
    updates.push({chart:{...base,range},unit,reason});
   }
   return {updates,stats:metrics()};
  }catch(error){
   signal.throwIfAborted();
   current.throwIfAborted();
   if(deadline.aborted)return {error:'查询超时，已保留上次结果。请缩短日期范围。'};
   throw error;
  }
 };
}
