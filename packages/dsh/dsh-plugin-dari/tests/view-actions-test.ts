import assert from 'node:assert/strict';
import {bindRange,dateRange,rebindDates,viewActions} from '../../../dari-model/src/view-actions.ts';
import {snapshot} from '../../../dari-model/src/device-actions.ts';
import {trendBudget,validTrendRequest,type TrendRequest} from '../../../dari-model/src/trend-views.ts';
import type {WorkspaceEntry} from '../../../dari-model/src/knowledge.ts';
import type {SessionLike} from '@local/dari-model';
import type {LineSource} from '@local/dari-core';
import {fileURLToPath} from 'node:url';

const member={symbol:'sampled'};
const bucket={kind:'calendar_bucket',node:0,member,timeZone:{kind:'parameter',index:1},unit:'Day'};
const compare=(op:string,index:number)=>({kind:'binary',op,left:{kind:'member',node:0,member},
 right:{kind:'parameter',type:{name:'Instant'},index}});
const predicate={kind:'binary',op:'&&',left:compare('>=',2),right:compare('<',3)};
const steps=[{kind:'filter',predicate},{kind:'project',value:{kind:'record',fields:{day:bucket}}}];
const parameters=['tenant','America/New_York','2026-03-08T05:00:00Z','2026-03-09T04:00:00Z'];
const line={name:'daily',parameters,binding:{result:{maxRows:100},intent:{source:{kind:'regroup',inputs:[{source:{kind:'scan',nodes:[],root:0},steps}]}}}} as unknown as LineSource;
const range=dateRange(line)!;
assert.equal(range.from,'2026-03-08');
assert.equal(range.to,range.from);
const spring=bindRange(range,range);
assert.equal(Date.parse(spring.upper)-Date.parse(spring.lower),23*3600000);
const fall=bindRange(range,{from:'2026-11-01',to:'2026-11-01'});
assert.equal(Date.parse(fall.upper)-Date.parse(fall.lower),25*3600000);
assert.equal(rebindDates(fall)('other',parameters),parameters);
assert.deepEqual(rebindDates(fall)('daily',parameters),[...parameters.slice(0,2),Date.parse(fall.lower),Date.parse(fall.upper)]);
assert.equal(parameters[2],'2026-03-08T05:00:00Z');
const trends:TrendRequest={
 action:'trend',from:'2026-11-01',to:'2026-11-01',revision:{instance:'c'.repeat(32),sequence:1},
 items:[{id:'chart_1',mode:'hour',width:160},{id:'chart_2',mode:'day',width:4096}]
};
assert.equal(trendBudget(range,trends).points,26);
assert.equal(trendBudget(range,{...trends,from:range.from,to:range.to}).points,24);
const both:TrendRequest={...trends,from:'2026-11-02',to:'2026-11-15',
 items:trends.items.map(i=>({...i,mode:'hour'}))};
assert.match(trendBudget(range,both).error!,/600/);
const automatic=trendBudget(range,{...both,items:both.items.map(i=>({...i,mode:'auto',width:2000}))});
assert.equal(automatic.points,350);
assert.deepEqual(automatic.planned!.map(i=>i.unit),['day','hour']);
assert.match(automatic.planned![0].reason,/600/);
const {planned}=trendBudget(range,{...trends,to:'2026-11-04',items:trends.items.map(i=>({...i,mode:'auto'}))});
assert.deepEqual(planned!.map(i=>i.unit),['day','hour']);
const wire={...trends,chartId:'chart_1',sessionId:'s',deliveryId:'d',actionId:'ticket',version:1};
assert.equal(validTrendRequest(wire),true);
for(const patch of [{items:[]},{items:[trends.items[0],trends.items[0]]},{items:[{...trends.items[0],width:Infinity}]},
 {items:[{...trends.items[0],mode:'raw'}]},{items:[{...trends.items[0],binding:'other'}]},{revision:undefined},{chartId:'chart_2'}])
 assert.equal(validTrendRequest({...wire,...patch}),false);
for(const dates of [['2026-01-01','2026-12-31'],['2026-02-29','2026-03-01'],['2026-03-10','2026-03-09']])
 assert.throws(()=>bindRange(range,{from:dates[0],to:dates[1]}));
assert.equal(dateRange({...line,parameters:[...parameters.slice(0,3),'2026-03-09T04:01:00Z']}),undefined);
predicate.op='||';
assert.equal(dateRange(line),undefined);

const session={id:'s'} as SessionLike;
const model=fileURLToPath(import.meta.url);
const settings={domain:'ic',model,dataFile:model,requireRunApproval:false};
const entry={root:fileURLToPath(new URL('.',import.meta.url)),settings,modelHash:'hash'} as WorkspaceEntry;
const registry=viewActions(()=>entry);
const identity={session,stamp:snapshot(entry)!,deliveryId:'delivery',chartId:'chart_1'};
const actionId=registry.register(identity,'profile',async()=>42);
const request={actionId,action:'profile',sessionId:'s',version:1,deliveryId:'delivery',chartId:'chart_1'} as const;
const signal=new AbortController().signal;
for(const patch of [{chartId:'other'},{sessionId:'other'},{action:'page' as const,page:0},{deliveryId:'other'}])
 await assert.rejects(registry.run({...request,...patch},session,signal));
await assert.rejects(registry.run(request,{...session},signal));
await assert.rejects(registry.run(request,session,AbortSignal.abort()));
assert.equal(await registry.run(request,session,signal),42);
// Delay the first page independently of fetch cancellation. The old A in
// A → B → A cannot win, even if another instance and another table finish too.
let finish!:()=>void;
const delayed=new Promise<void>(resolve=>{finish=resolve;});
let reads=0;
function registerPage(chartId:string){
 return registry.register({...identity,chartId},'page',async req=>{
  assert.equal(req.action,'page');
  assert.ok(!('revision' in req));
  if(++reads===1)await delayed;
  return req.page;
 });
}
const firstTable=registerPage('table_1'),secondTable=registerPage('table_2');
const load=(sequence:number,page:number,instance='a'.repeat(32),actionId=firstTable)=>
 registry.run({...request,action:'page',actionId,chartId:actionId===firstTable?'table_1':'table_2',
  page,revision:{instance,sequence}},session,signal);
const late=load(1,0);
assert.equal(await load(2,1),1);
assert.equal(await load(3,0),0);
assert.equal(await load(1,2,'b'.repeat(32)),2);
assert.equal(await load(1,3,undefined,secondTable),3);
finish();
await assert.rejects(late,/Superseded/);
await assert.rejects(load(2,1),/Stale/);
await assert.rejects(load(3,0),/Stale/);
await assert.rejects(load(4,0,'invalid'),/Invalid/);
assert.equal(reads,5);
assert.equal(await load(5,0),0); // retry after a cancelled request
const filtered={...request,action:'page',actionId:firstTable,chartId:'table_1',page:1,
 filter:{chartId:'chart_1', index:0},revision:{instance:'a'.repeat(32),sequence:6}} as const;
await assert.rejects(registry.run(filtered,session,signal),/Expected first page/);
assert.equal(await registry.run({...filtered,page:0},session,signal),0);
assert.equal(await registry.run({...filtered,revision:{...filtered.revision,sequence:7}},session,signal),1);
assert.equal(await load(8,2),2);
const now=Date.now;
try{
 Date.now=()=>now()+1800001;
 await assert.rejects(registry.run(request,session,signal));
}finally{Date.now=now;}
const revoke=registry.register(identity,'profile',async()=>{settings.requireRunApproval=true;return 42;});
await assert.rejects(registry.run({...request,actionId:revoke},session,signal));
registry.clear();
console.log('date ranges, session isolation, TTL and in-flight revocation passed');
