import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {snapshot} from '../packages/dari-model/src/device-actions.ts';
import {createObjectContext} from '../packages/dari-model/src/object-context.ts';
import type {Knowledge,WorkspaceEntry} from '../packages/dari-model/src/knowledge.ts';
import type {ExecutionPool} from '../packages/dari-model/src/execution-pool.ts';
import type {TopologyTarget} from '../packages/dari-model/src/topology-context.ts';

function dataset(source:string,columns:Record<string,string>){
 return {source,scope:[] as string[],fields:Object.fromEntries(Object.entries(columns).map(([k,column])=>[k,{column}]))};
}
const base={id:'id',name:'name',tenant_id:'tenantId'};
const datasets={
 current_alarm:dataset('T_CURRENT_ALARM',{csn:'CSN',alarm_name:'ALARMNAME',res_id:'MEDN',resource_kind:'MECATEGORY',tenant_id:'TENANTID',moi:'MOI'}),
 network_device:dataset('EntNetworkElementView',{...base,sn:'sn'}),
 port:dataset('EnterpriseNetworkLTP',{...base,ref_parent_ne:'refParentNE',port_index:'portIndex'}),
 physical_link:dataset('EnterprisePhysicalLink',{...base,link_status:'linkStatus',a_ne_res_id:'aNeResId',z_ne_res_id:'zNeResId',a_port_dn:'aPortDn',z_port_dn:'zPortDn'}),
};
const root=mkdtempSync(join(tmpdir(),'object-context-'));
const now=Date.now;
try{
 const dataFile=join(root,'db'),model=join(root,'model');
 writeFileSync(dataFile,'a');
 writeFileSync(model,'b');
 const settings={dataFile,model,domain:'ic',queryTimeoutMs:2000,queryMaxRows:4,requireRunApproval:false};
 const entry={root,settings} as unknown as WorkspaceEntry;
 const stamp=snapshot(entry)!;
 const knowledge={ensureWorkspace:()=>entry,ensureIndex:async()=>({knowledge:{datasets}})} as unknown as Knowledge;
 const reads:TopologyTarget[]=[];
 let hook:(()=>void)|undefined;
 const pool={async request({target,maxRows}:{target:TopologyTarget;maxRows:number}){
   assert.equal(maxRows,4);
   reads.push(target);
   hook?.();
   return {status:target.id==='99'?'not_found':'resolved',device:{id:'d1',name:'access'}};
 }} as unknown as ExecutionPool;
 const ctx=createObjectContext(knowledge,pool);
 const direct=(text:string,kind='user')=>({type:'user/message',data:{source:{kind,rpcId:'rpc'},content:[{type:'text',text}]}});
 const sessionWith=(...events:ReturnType<typeof direct>[])=>({id:'same-id',seq:events.length,eventAt:(i:number)=>events[i]});
 const a=sessionWith(direct('11、99')),b=sessionWith(direct('12'));
 const call=(args:unknown={},session=a,signal?:AbortSignal)=>ctx.tool.execute(args,{agent:{session},signal}) as Promise<{status:string;origin?:string;selected?:string}>;
 assert.equal((await call()).status,'no_context');
 assert.equal((await call({alarm_csn:11},{...a,id:'session-va-test'})).status,'unavailable');
 for(const invalid of [{alarm_csn:0},{alarm_csn:1.5},{alarm_csn:1,clear:true},{target:'injected'},null])
   await assert.rejects(call(invalid));
 for(const other of [sessionWith(),sessionWith(direct('11'),direct('那边呢')),sessionWith(direct('111 11.2 2026-11-01'),direct('11','push-to-user'))]){
   assert.equal((await call({alarm_csn:11},other)).status,'no_context');
   assert.equal((await call({},other)).status,'no_context');
 }
 assert.equal(reads.length,0);
 assert.equal((await call({alarm_csn:11})).origin,'question');
 assert.equal((await call({},b)).status,'no_context');
 await call({alarm_csn:12},b);
 await call();
 assert.equal(reads.at(-1)?.id,'11');
 // A newer successful profile wins even if an old request finishes last.
 const slow=ctx.opening(a,stamp,{domain:'port',id:'p1'});
 ctx.opening(a,stamp,{domain:'network',id:'d1'},{domain:'alarm',id:'22'})();
 slow();
 assert.ok(ctx.hasClick(a));
 assert.equal((await call()).selected,'device');
 assert.equal(reads.at(-1)?.id,'22');
 ctx.opening(a,stamp,{domain:'device',id:'other'},{domain:'alarm',id:'22'})();
 assert.equal((await call()).status,'unavailable');
 ctx.opening(a,stamp,{domain:'link',id:'l1'})();
 assert.equal((await call()).selected,'link');
 hook=()=>ctx.opening(a,stamp,{domain:'port',id:'p2'})();
 assert.equal((await call({alarm_csn:11})).status,'stale');
 hook=undefined;
 assert.equal((await call()).selected,'port');
 assert.equal((await call({alarm_csn:99})).status,'not_found');
 assert.equal((await call()).status,'no_context');
 await call({},b);
 assert.equal(reads.at(-1)?.id,'12');
 const count=reads.length;
 settings.requireRunApproval=true;
 assert.equal((await call({alarm_csn:11})).status,'unavailable');
 settings.requireRunApproval=false;
 datasets.port.scope.push('tenant_id');
 assert.equal((await call({alarm_csn:11})).status,'unavailable');
 datasets.port.scope.pop();
 await assert.rejects(call({alarm_csn:11},a,AbortSignal.abort()),{name:'AbortError'});
 assert.equal(reads.length,count);
 await call({alarm_csn:11});
 await call({clear:true});
 assert.equal((await call()).status,'no_context');
 ctx.opening(a,stamp,{domain:'alarm',id:'11'})();
 Date.now=()=>now()+30*60*1000+1;
 assert.equal((await call()).status,'no_context');
 Date.now=now;
 ctx.opening(a,stamp,{domain:'alarm',id:'11'})();
 writeFileSync(dataFile,'new-version');
 assert.equal((await call()).status,'no_context');
 assert.equal((await call({},b)).status,'no_context');
 console.log('Object context isolates sessions and rejects stale, unverified and scoped reads');
}finally{
 Date.now=now;
 rmSync(root,{recursive:true,force:true});
}
