import assert from 'node:assert/strict';
import {bindRange,dateRange,rebindDates,viewActions} from '../../../dari-model/src/view-actions.ts';
import {snapshot} from '../../../dari-model/src/device-actions.ts';
import type {WorkspaceEntry} from '../../../dari-model/src/knowledge.ts';
import type {SessionLike} from '@local/dari-model';
import type {LineSource} from '@local/dari-core';
import {fileURLToPath} from 'node:url';

const member={symbol:'sampled'};
const bucket={kind:'calendar_bucket',node:0,member,timeZone:{kind:'parameter',index:1},unit:'Day'};
const compare=(op:string,index:number)=>({kind:'binary',op,left:{kind:'member',node:0,member},
 right:{kind:'parameter',type:{name:'DateTimeUtc'},index}});
const predicate={kind:'binary',op:'&&',left:compare('>=',2),right:compare('<',3)};
const steps=[{kind:'filter',predicate},{kind:'project',value:{kind:'record',fields:{day:bucket}}}];
const parameters=['tenant','America/New_York','2026-03-08T05:00:00Z','2026-03-09T04:00:00Z'];
const line={name:'daily',parameters,binding:{result:{maxRows:100},intent:{regroup:true,branches:[{steps}]}}} as unknown as LineSource;
const range=dateRange(line)!;
assert.equal(range.from,'2026-03-08');
assert.equal(range.to,range.from);
const spring=bindRange(range,range);
assert.equal(Date.parse(spring.upper)-Date.parse(spring.lower),23*3600000);
const fall=bindRange(range,{from:'2026-11-01',to:'2026-11-01'});
assert.equal(Date.parse(fall.upper)-Date.parse(fall.lower),25*3600000);
assert.equal(rebindDates(fall)('other',parameters),parameters);
assert.deepEqual(rebindDates(fall)('daily',parameters),[...parameters.slice(0,2),fall.lower,fall.upper]);
assert.equal(parameters[2],'2026-03-08T05:00:00Z');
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
const now=Date.now;
try{
 Date.now=()=>now()+1800001;
 await assert.rejects(registry.run(request,session,signal));
}finally{Date.now=now;}
const revoke=registry.register(identity,'profile',async()=>{settings.requireRunApproval=true;return 42;});
await assert.rejects(registry.run({...request,actionId:revoke},session,signal));
registry.clear();
console.log('date ranges, session isolation, TTL and in-flight revocation passed');
