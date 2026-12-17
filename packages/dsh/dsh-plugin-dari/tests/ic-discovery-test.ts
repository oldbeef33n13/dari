import assert from 'node:assert/strict';
import {nativeRouter,createDariTools,type Knowledge,type SessionLike} from '@local/dari-model';
import {icInventory} from '../src/adapters/ic-inventory.ts';
const knowledge={ensureWorkspace:()=>({settings:{domain:'ic',requireRunApproval:false}})} as unknown as Knowledge;
const match=icInventory(knowledge,{});
const text='甲有限公司，网络设备分站点看，离线的有几台，比例是多少';
const decision=match(text);
assert(decision?.kind==='plan'&&decision.discovery);
assert.deepEqual(decision.ranking?.columns,['site','name','m_offline','m_offline_rate']);
assert(!decision.discovery.catalog.includes('m_clear'));
for(const suffix of ['昨天','排除测试站点','超过百分之十','以及其他设备','不要按站点分','数量'])
  assert.notEqual(match(text+suffix)?.kind,'plan');
const session={id:'example',snapshotEvents:()=>[{seq:1,type:'user/message',data:{
  source:{kind:'user',rpcId:'request'},content:[{type:'text',text}]}}]} as unknown as SessionLike;
const exec={agent:{session}};
const router=nativeRouter(new Map([['ic',match]]));
const a=router(session,'ic'),b=router({...session,id:'another'},'ic');
assert(a?.kind==='plan'&&b?.kind==='plan'&&a.discovery?.request!==b.discovery?.request);
const host=createDariTools({knowledge,config:{},timeContext:{zones:new Map(),install(){}},nativeRoute:router});
try{
 const run=(name:string,args:object)=>host.tools.find(t=>t.name===name)!.execute(args as never,exec) as Promise<{text:string}>;
 assert.match((await run('dari_answer',{})).text,/UNPROVEN_INTENT/);
 assert.match((await run('dari_plan_metrics',{request:'old'})).text,/UNPROVEN_INTENT/);
 assert.match((await run('dari_plan_metrics',{request:'old'})).text,/停止重试/);
 await assert.rejects(run('dari_submit',{src_path:'other.dari'}),/INTENT_ROUTE/);
}finally{host.dispose();}
