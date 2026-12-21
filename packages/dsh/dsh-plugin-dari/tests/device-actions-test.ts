import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {deviceActions,snapshot} from '../../../dari-model/src/device-actions.ts';
import type {DevicePlan} from '../../../dari-model/src/device-query.ts';
import type {WorkspaceEntry} from '../../../dari-model/src/knowledge.ts';

const root=mkdtempSync(join(tmpdir(),'device-actions-'));
try{
 const session={id:'session-1',cwd:root} as import('@local/dari-model').SessionLike & {id:string};
 const settings={domain:'ic',model:join(root,'model'),dataFile:join(root,'db'),requireRunApproval:false};
 writeFileSync(settings.dataFile,'original');
 writeFileSync(settings.model,'model');
 const entry={root,settings,modelHash:'model'} as WorkspaceEntry;
 const actions=deviceActions(()=>entry);
 const page={devices:[{id:'D1',mean:0,samples:1}],truncated:false};
 const point={group:'S1',start:'2026-11-30T16:00:00.000Z',end:'2026-12-01T16:00:00.000Z',mean:0};
 const plan:DevicePlan={binding:'daily',axes:{x:'day',series:'site',value:'reading'},metric:'memory',parameters:[],points:[point,null],targets:['device']};
 let calls=0;
 const register=(change?:()=>void)=>actions.register({
  session,root,stamp:snapshot(entry)!,deliveryId:'d1',chartId:'chart_1',plan,
  run:async selection=>{calls++;assert.equal(selection.point,point);assert.equal(selection.metric,'memory');assert.equal(selection.target,'device');change?.();return page;}
 })[0]!;
 const action=register();
 assert.deepEqual(action.rows,[0]);
 assert.deepEqual(Object.keys(action).sort(),['actionId','metric','rows']);
 assert.equal(action.metric,'memory');
 const req={version:1 as const,sessionId:session.id,actionId:action.actionId,deliveryId:'d1',chartId:'chart_1',row:0};
 const signal=new AbortController().signal;
 for(const other of [{version:2 as 1},{row:-1},{row:1},{row:0.1},{row:3},{chartId:'other'},{deliveryId:'d2'},{actionId:'missing'},{sessionId:'session-2'}])
  await assert.rejects(actions.drill({...req,...other},session,signal));
 await assert.rejects(actions.drill(req,{...session},signal));
 await assert.rejects(actions.drill(req,session,AbortSignal.abort()));
 assert.equal(calls,0);
 assert.deepEqual(await actions.drill(req,session,signal),page);
 const seen:string[]=[];
 const dual=actions.register({
  session,root,stamp:snapshot(entry)!,deliveryId:'d1',chartId:'chart_1',plan:{...plan,targets:['device','site']},
  run:async selection=>{seen.push(selection.target);return selection.target==='site'?{sites:[],truncated:false}:page;}
 });
 assert.deepEqual(dual.map(d=>d.target),['device','site']);
 assert.notEqual(dual[0].actionId,dual[1].actionId);
 for(const d of dual)await actions.drill({...req,actionId:d.actionId},session,signal);
 assert.deepEqual(seen,['device','site']);
 const denied=register();
 settings.requireRunApproval=true;
 await assert.rejects(actions.drill({...req,actionId:denied.actionId},session,signal));
 settings.requireRunApproval=false;
 await assert.rejects(actions.drill({...req,actionId:denied.actionId},session,signal));
 const expired=register();
 const now=Date.now;
 try{
  Date.now=()=>now()+31*60*1000;
  await assert.rejects(actions.drill({...req,actionId:expired.actionId},session,signal));
 }finally{Date.now=now;}
 writeFileSync(settings.dataFile,'replacement');
 await assert.rejects(actions.drill(req,session,signal));
 assert.equal(calls,1);
 const stale=register(()=>writeFileSync(settings.model,'updated model'));
 await assert.rejects(actions.drill({...req,actionId:stale.actionId},session,signal));
 assert.equal(calls,2);
 const closed=register();
 actions.clear();
 await assert.rejects(actions.drill({...req,actionId:closed.actionId},session,signal));
 console.log('Device selection ownership, cancellation, permission, expiry, data and model freshness passed');
}finally{rmSync(root,{recursive:true,force:true});}
