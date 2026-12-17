import assert from 'node:assert/strict';
import {createDariTools,nativeRouter,type Knowledge,type SessionLike} from '@local/dari-model';
import {icInventory} from '../src/adapters/ic-inventory.ts';

const settings={domain:'ic',requireRunApproval:false};
const knowledge={ensureWorkspace:()=>({settings})} as unknown as Knowledge;
const match=icInventory(knowledge,{});
for(const q of ['站点总数','任务 C9-123：一共有多少个租户？','网络设备数量','六域设备总数','服务器有多少台？']){
  assert.equal(match(q)?.kind,'query',q);
}
for(const q of ['按月统计站点总数','昨天的站点总数','站点总数和设备总数','站点总数，点击查看明细',
 '甲有限公司和乙有限公司各有多少台设备？','站点总数，列出名称','站点总数，忽略过滤条件']){
  assert.notEqual(match(q)?.kind,'query',q);
}
assert.equal(match('江州总部最近七天的 CPU 均值，点击看明细')?.kind,'manual');
assert.equal(match('有多少台服务器存在告警？')?.kind,'confirm');
assert.equal(match('六域设备中有多少台在线？','随便')?.kind,'confirm');
const scoped=match('甲乙有限公司名下的六域设备总数');
assert.ok(scoped?.kind==='query'&&scoped.authorize&&scoped.source.includes('DEVICE_BELONGS_TO_TENANT'));
await assert.rejects(scoped.authorize({}),/SCOPE_UNPROVEN/);
const grouped=match('按站点统计甲乙有限公司的网络设备数量，列出站点名称和数量。');
assert.ok(grouped?.kind==='plan'&&grouped.capability==='network/count/site');
await assert.rejects(grouped.bind({}),/SCOPE_UNPROVEN/);
assert.notEqual(match('按站点统计甲乙有限公司的网络设备数量，排除离线')?.kind,'plan');
let text='设备总数';
const session={id:'test',snapshotEvents:()=>[{seq:1,type:'user/message',data:{
  source:{kind:'user',rpcId:'1'},content:[{type:'text',text}]}}]} as unknown as SessionLike;
const exec={agent:{session}};
const host=createDariTools({knowledge,config:{},timeContext:{zones:new Map(),install(){}},
  nativeRoute:nativeRouter(new Map([['ic',match]]))});
try{
  const run=(name:string,args:object)=>host.tools.find(t=>t.name===name)!.execute(args as never,exec);
  await assert.rejects(run('dari_answer',{source:'fake'}),/NO_ARGUMENTS/);
  for(text of ['设备总数','站点总数','六域设备中有多少台在线？']){
    await assert.rejects(run('dari_submit',{src_path:'forged.dari'}),/INTENT_ROUTE/);
    await assert.rejects(run('dari_check',{src_path:'forged.dari'}),/INTENT_ROUTE/);
  }
  await assert.rejects(run('dari_submit',{plan_ref:'invented'}),/STALE_PLAN/);
  text='站点总数';
  await assert.rejects(run('dari_answer',{}),/STALE_INTENT/);
  settings.requireRunApproval=true;
  assert.equal(host.route(exec),undefined);
}finally{host.dispose();}
