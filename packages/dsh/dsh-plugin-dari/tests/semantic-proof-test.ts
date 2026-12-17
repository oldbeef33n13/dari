import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createDariTools,nativeRouter,proveCount,type Knowledge,type SessionLike} from '@local/dari-model';
import {icInventory} from '../src/adapters/ic-inventory.ts';
const root=mkdtempSync(join(tmpdir(),'proof-'));
const settings={domain:'ic',requireRunApproval:false,dataFile:join(root,'absent.db')};
const knowledge={ensureWorkspace:()=>({root,settings})} as unknown as Knowledge;
const match=icInventory(knowledge,{});
let text='服务器里有多少台是甲乙生产的？';
const expected=match(text);
assert.ok(expected?.kind==='manual'&&expected.proposal?.contract);
const c=expected.proposal.contract;
const wrong=c.reference.replace('d.manufacturer == "甲乙"','contains(d.manufacturer, "甲乙")');
assert.equal(proveCount(c,wrong).status,'MISMATCH');
for(const q of ['昨天'+text,text+'按日展示',text.replace('甲乙','非甲乙'),text.replace('甲乙','甲或乙'),
 '有几个站点的名字能搜到“甲乙”这三个字？']){
 const choice=match(q);
 assert.ok(choice?.kind==='manual'&&!choice.proposal?.contract,q);
}
for(const q of ['网络设备和服务器分别有多少台','位于测试园的服务器总数','六域设备总数',
  '服务时长原始值大于-50的服务器有多少台']){
 const choice=match(q);
 assert.ok(choice?.kind==='query');
 assert.equal(proveCount(choice.contract,choice.source).status,'PROVEN',q);
 const changed=choice.source.replace(/query_remote!|group_by\(d\)/,'broken!');
 assert.notEqual(proveCount(choice.contract,changed).status,'PROVEN');
}
const union=match('六域设备总数');
assert.ok(union?.kind==='query');
assert.notEqual(proveCount(union.contract,union.source.replace('group_by(d)','group_by({})')).status,'PROVEN');
const session={id:'proof',snapshotEvents:()=>[{seq:1,type:'user/message',data:{
 source:{kind:'user',rpcId:'user'},content:[{type:'text',text}]}}]} as unknown as SessionLike;
const host=createDariTools({knowledge,config:{},timeContext:{zones:new Map(),install(){}},
 nativeRoute:nativeRouter(new Map([['ic',match]]))});
try{
 const flexible=nativeRouter(new Map([['ic',match]]),{nativeOnMiss:true});
 const decision=()=>flexible(session,'ic');
 const known=decision();
 assert.ok(known?.kind==='manual'&&known.proposal?.contract&&!known.nativeMiss);
 const prior=text;
 text='按月展示服务器数量，附明细';
 const miss=decision();
 assert.ok(miss?.kind==='manual'&&miss.nativeMiss);
 text='有多少个设备';
 assert.equal(decision()?.kind,'confirm');
 text='站点和租户合并统计数量';
 const unproven=decision();
 assert.ok(unproven?.kind==='manual'&&unproven.proofRequired&&!unproven.nativeMiss);
 text=prior;
 const run=(tool:string)=>host.tools.find(t=>t.name===tool)!.execute({src_path:'candidate.dari'} as never,{agent:{session}});
 const file=join(root,'candidate.dari');
 writeFileSync(file,c.reference);
 // No real workspace revision in this fixture. A matching draft alone is insufficient.
 await assert.rejects(run('dari_check'),/STALE_INTENT/);
 writeFileSync(file,wrong);
 for(const tool of ['dari_check','dari_submit'])await assert.rejects(run(tool),/SEMANTIC_MISMATCH/);
 text='昨天'+text;
 await assert.rejects(run('dari_submit'),/SEMANTIC_UNPROVEN/);
 text='设备总数';
 await assert.rejects(run('dari_submit'),/AMBIGUOUS/);
 text='网络设备和服务器要分开统计还是合并统计？请先确认。';
 await assert.rejects(run('dari_submit'),/AMBIGUOUS/);
}finally{host.dispose();rmSync(root,{recursive:true,force:true});}
