import {randomUUID} from 'node:crypto';
import {statSync} from 'node:fs';
import {join} from 'node:path';
import type {SessionLike} from './host.ts';
import type {WorkspaceEntry} from './knowledge.ts';
import type {DevicePlan,DeviceSelection,DevicePage} from './device-query.ts';

type Request={version:1;deliveryId:string;chartId:string;actionId:string;sessionId:string;row:number};
type Action={
 session:SessionLike;root:string;stamp:string;deliveryId:string;chartId:string;expires:number;
 plan:DevicePlan;target:DeviceSelection['target'];
 run:(selection:DeviceSelection,signal:AbortSignal)=>Promise<DevicePage>;
};

// IC publishes immutable model/database files by rename. Include SQLite sidecars so that
// a new WAL transaction or a replacement during a query invalidates the old selection.
export function snapshot(entry:WorkspaceEntry){
 if(entry.settings.domain==='ic')return workspaceRevision(entry);
}
export function workspaceRevision(entry:WorkspaceEntry){
 const {dataFile,model,requireRunApproval,domain}=entry.settings;
 if(!dataFile||!model||requireRunApproval||!domain)return;
 try{
  const files=[dataFile,model,dataFile+'.json',dataFile+'-wal',dataFile+'-journal',entry.settings.workspaceFile??join(entry.root,'dari.json')];
  const revisions=files.map((path,i)=>{
   const info=i<2?statSync(path,{bigint:true}):statSync(path,{bigint:true,throwIfNoEntry:false});
   return info?[path,String(info.dev),String(info.ino),String(info.size),String(info.mtimeNs),String(info.ctimeNs)]:null;
  });
  return JSON.stringify([entry.root,domain,entry.modelHash,revisions,entry.settings.intentRevision]);
 }catch{return;}
}

export function deviceActions(workspace:(session:SessionLike)=>WorkspaceEntry){
 const actions=new Map<string,Action>();
 function register(input:Omit<Action,'expires'|'target'>){
  const rows=input.plan.points.flatMap((point,index)=>point?[index]:[]);
  if(!rows.length||!input.stamp||snapshot(workspace(input.session))!==input.stamp)return [];
  const now=Date.now();
  for(const [id,action] of actions)if(action.expires<=now)actions.delete(id);
  return input.plan.targets.map(target=>{
   const actionId=randomUUID();
   // A single delivery can bind 16 lines to both device and site. Leave room for date changes.
   if(actions.size>=128)actions.delete(actions.keys().next().value!);
   actions.set(actionId,{...input,target,expires:now+30*60*1000});
   return {actionId,rows,metric:input.plan.metric,...(target==='device'&&input.plan.targets.length===1?{}:{target})};
  });
 }
 async function drill(request:Request,session:SessionLike,signal:AbortSignal):Promise<DevicePage>{
  signal.throwIfAborted();
  const action=actions.get(request.actionId);
  if(!action||request.version!==1||session!==action.session||!session.id||request.sessionId!==session.id||
     request.deliveryId!==action.deliveryId||request.chartId!==action.chartId||!Number.isSafeInteger(request.row))
   throw Error('Device drill unavailable');
  const {points,targets,evidence,declarationAt,seriesLabel,...rest}=action.plan;
  const point=points[request.row];
  if(!point)throw Error('Unknown point');
  const validate=()=>{
   signal.throwIfAborted();
   const entry=workspace(session);
   if(actions.get(request.actionId)!==action||action.expires<=Date.now()||entry.root!==action.root||snapshot(entry)!==action.stamp){
    actions.delete(request.actionId);
    throw Error('Device drill expired');
   }
  };
  validate();
  const page=await action.run({...rest,point,target:action.target},signal);
  validate();
  return page;
 }
 return {register,drill,forget:(id:string)=>actions.delete(id),clear:()=>actions.clear()};
}
