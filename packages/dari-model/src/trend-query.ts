import {Temporal} from '@js-temporal/polyfill';
import {
 check,encodeIntent,MAX_RESULT_ROWS,proofTarget,verifyReceipt,
 type Binding,type IntentType,type LineSource,type QueryExprType,type SqlRow
} from '@local/dari-core';
import {planDeviceDrill,recognizeDeviceMetric} from './device-query.ts';
import type {Backend} from './navigation-types.ts';
import {bindRange,dateRange,type DateRange} from './view-actions.ts';

// These inputs are held by the session. HTTP callers may neither supply a
// query binding nor replace a parameter such as the tenant or the time zone.
export type TrendPlan={binding:string;metric:'cpu'|'memory';parameters:unknown[];range:DateRange};
export type TrendSelection={plan:TrendPlan;from:string;to:string;units:('day'|'hour')[];maxRows:number};
export type TrendRow={time:string;cpu:number|null;memory:number|null;cpuSamples:number;memorySamples:number};
export type TrendResult={day?:TrendRow[];hour?:TrendRow[];stats:{queries:number;batches:number;rows:number}};

const maxBatches=10;

// Recover the *two* averages and their independent weights from checked
// expressions, regardless of the names chosen by the author.
function recognize(binding:Binding){
 const q=binding?.intent;
 if(q?.source.kind!=='regroup'||q.steps.length!==4||binding.result?.keyColumns?.length!==1)return;
 const [group,project,sort,limit]=q.steps;
 const x=binding.result.keyColumns[0];
 if(group.kind!=='group_by'||group.value.kind!=='record'||Object.keys(group.value.fields).length!==1||
    project.kind!=='project'||project.value.kind!=='record'||sort.kind!=='order_by'||sort.terms.length!==1||
    sort.terms[0].direction!=='Asc'||sort.terms[0].value.kind!=='output'||sort.terms[0].value.name!==x||
    limit.kind!=='take'||limit.count!==binding.result.maxRows)return;
 const fields=Object.keys(project.value.fields);
 if(fields.length!==5)return;
 const measures=new Map<TrendPlan['metric'],{key:string;count:string;multiplier:number}>();
 for(const key of fields){
  const m=recognizeDeviceMetric(binding,{x,value:key});
  if(m?.domain!=='network')continue;
  measures.set(m.metric,{key,count:m.countKey,multiplier:m.multiplier});
 }
 const cpu=measures.get('cpu'),memory=measures.get('memory');
 if(!cpu||!memory)return;
 return {x,cpu,memory,q,fields};
}

export function trendAxes(binding:Binding){
 const shape=recognize(binding);
 if(shape)return {x:shape.x,cpu:shape.cpu.key,memory:shape.memory.key};
}

export function planTrend(line:LineSource,drill=planDeviceDrill(line)):TrendPlan|undefined{
 const shape=recognize(line.binding);
 if(!shape||line.spec.series||shape.x!==line.spec.x)return;
 const range=dateRange(line);
 if(!range||!drill||shape[drill.metric].key!==line.spec.value)return;
 // An explicitly ranked or truncated subset of the time axis is not a
 // representation of the whole requested window.
 try{bindRange(range,range);}catch{return;}
 return {binding:line.name,metric:drill.metric,parameters:line.parameters,range};
}

// CalendarUnit currently has no Hour. For a finer result keep the checked
// scope, keys, ordering and aggregates, but group at the observed timestamp.
// No device identifiers or raw rows are sent to the browser.
function grouped(q:IntentType,hour:boolean,size:number):IntentType{
 if(q.source.kind!=='regroup')throw Error('Expected grouped trend');
 const [leaf]=q.source.inputs;
 const steps=leaf.steps.map(step=>{
  if(!hour||step.kind!=='project'||step.value.kind!=='record')return step;
  const fields:Record<string,QueryExprType>={...step.value.fields};
  for(const [name,expr] of Object.entries(fields)){
   if(expr.kind==='calendar_bucket'||expr.kind==='utc_bucket')
    fields[name]={kind:'member',member:expr.member,node:expr.node};
  }
  return {...step,value:{...step.value,fields}};
 });
 return {...q,source:{kind:'regroup',inputs:[{...leaf,steps}]},steps:q.steps.map(s=>{
  if(s.kind==='take')return {...s,count:size};
  if(!hour||s.kind!=='group_by'||s.value.kind!=='record')return s;
  const fields=Object.fromEntries(Object.entries(s.value.fields).map(([key,e])=>
    [key,e.kind==='projected_bucket'&&e.unit==='Day'?e.value:e]));
  return {...s,value:{...s.value,fields}};
 })};
}

type Measure={key:string;count:string;multiplier:number};
function add(row:SqlRow,measure:Measure,bucket:TrendRow,key:'cpu'|'memory'){
 const n=row[measure.count],value=row[measure.key];
 if(typeof n!=='number'||!Number.isSafeInteger(n)||n<0||!n&&value!==null)throw Error('Invalid trend sample count');
 if(!n)return;
 if(typeof value!=='number'||!Number.isFinite(value))throw Error('Invalid trend observation');
 const count=key==='cpu'?'cpuSamples':'memorySamples';
 const total=bucket[count]+n;
 const sum=(bucket[key]??0)*bucket[count]+value*measure.multiplier*n;
 if(!Number.isSafeInteger(total)||!Number.isFinite(sum))throw Error('Invalid trend aggregate');
 bucket[key]=sum/total;
 bucket[count]=total;
}

export function trendQuery(backend:Backend,selection:TrendSelection,prepare:boolean,source:string):TrendResult|undefined{
 const {checker,executor,options}=backend;
 const {plan,units,maxRows}=selection;
 if(!Array.isArray(units)||!units.length||new Set(units).size!==units.length||units.some(u=>u!=='day'&&u!=='hour'))
  throw Error('Invalid trend units');
 if(!Number.isSafeInteger(maxRows)||maxRows<1||maxRows>maxBatches*MAX_RESULT_ROWS)throw Error('Trend row budget');
 const program=check(source,checker,options);
 const binding=program.bindings.get(plan.binding);
 const shape=binding&&recognize(binding);
 if(!shape||!Array.isArray(plan.parameters)||plan.parameters.length!==(binding.parameters?.length??0)||
    plan.metric!=='cpu'&&plan.metric!=='memory')throw Error('Trend source changed');
 const range=dateRange({binding,name:plan.binding,parameters:plan.parameters});
 if(!range||!plan.range||(Object.keys(range) as (keyof DateRange)[]).some(k=>range[k]!==plan.range[k]))
  throw Error('Trend range changed');
 const {lower,upper}=bindRange(range,selection);
 const parameters=[...plan.parameters];
 parameters[range.start]=Date.parse(lower);
 parameters[range.end]=Date.parse(upper);
 const hourly=units.includes('hour');
 const size=Math.min(hourly?MAX_RESULT_ROWS:range.limit,maxRows);
 const intent=grouped(shape.q,hourly,size);
 const encoded=encodeIntent(intent,undefined,checker.supportsLiteralFalse);
 const expected=proofTarget(intent,checker.contractId,encoded);
 const proof=checker.check_type(intent,encoded);
 verifyReceipt(proof.receipt,expected);
 if(proof.container!=='table'||proof.pivot||proof.maxRows!==size||
    proof.keyColumns?.length!==1||proof.keyColumns[0]!==shape.x||
    Object.keys(proof.element.fields??{}).join(',')!==shape.fields.join(','))
  throw Error('Unexpected trend proof');
 if(prepare)return;
 if(!backend.scanOffsets||executor.contractId!==checker.contractId||executor.implementationId!==checker.implementationId)
  throw Error('Trend model changed');

 const stats={queries:1,batches:0,rows:0};
 const result:TrendResult={stats};
 for(const unit of units)result[unit]=[];
 const start=Date.parse(lower),end=Date.parse(upper);
 let previous=-Infinity;
 const append=(row:SqlRow)=>{
  const value=row[shape.x];
  const raw=typeof value==='number'?new Date(value).toISOString():value;
  if(typeof raw!=='string')throw Error('Invalid trend timestamp');
  const zoned=Temporal.Instant.from(raw).toZonedDateTimeISO(range.zone);
  const ms=zoned.epochMilliseconds;
  if(ms<start||ms>=end||ms<=previous)throw Error('Invalid trend order');
  previous=ms;
  for(const unit of units){
   // Preserve the actual offset across a repeated hour during DST fall-back.
   const floor=unit==='day'?zoned.startOfDay():zoned.with({minute:0,second:0,millisecond:0,microsecond:0,nanosecond:0});
   if(floor.epochMilliseconds>ms||!hourly&&floor.epochMilliseconds!==ms)throw Error('Invalid trend bucket');
   const time=floor.toInstant().toString({smallestUnit:'millisecond'});
   const rows=result[unit]!;
   let target=rows.at(-1);
   if(target?.time!==time){
    target={time,cpu:null,memory:null,cpuSamples:0,memorySamples:0};
    rows.push(target);
   }
   add(row,shape.cpu,target,'cpu');
   add(row,shape.memory,target,'memory');
  }
 };
 // A proof of one row per calendar day bounds the daily query. At timestamp
 // resolution a full final batch cannot prove completeness without room for
 // another read. Fail instead of attributing partial averages to a bucket.
 const days=Temporal.PlainDate.from(selection.from).until(Temporal.PlainDate.from(selection.to)).days+1;
 backend.scanOffsets(proof.plan,parameters,read=>{
  for(;;){
   if(stats.batches>=maxBatches||stats.rows+size>maxRows)
    throw Object.assign(Error('Trend row budget'),{stats});
   const page=read(stats.rows);
   stats.batches++;
   if(page.max_rows!==size||page.rows.length>size||page.columns.map(c=>c.name).join(',')!==shape.fields.join(','))
    throw Error('Invalid trend batch');
   stats.rows+=page.rows.length;
   for(const row of page.rows)append(row);
   if(page.rows.length<size||!hourly&&stats.rows===days)break;
  }
 });
 return result;
}
