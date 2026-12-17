import assert from 'node:assert/strict';
import {afterDelivery} from '../src/history-projection.ts';
import {InferenceBudget} from '../src/inference-budget.ts';
import {icInventory} from '../src/adapters/ic-inventory.ts';
import {nativeRouter,type Knowledge,type SessionLike} from '@local/dari-model';
import {guidance} from '../../../dari-model/src/native-route.ts';
const router=nativeRouter(new Map([['ic',icInventory({} as Knowledge,{})]]),{nativeOnMiss:true});
const match=(text:string)=>router({id:'demo',snapshotEvents:()=>[{seq:1,type:'user/message',data:{source:{kind:'user',rpcId:'q'},content:[{type:'text',text}]}}]} as unknown as SessionLike,'ic');
const extra=match('最近一个季度各站点网络设备的离线率和 CPU 平均值，显示趋势');
assert(!extra||extra.kind==='manual'&&!extra.proofRequired);
const implicit=match('甲乙园区这边，服务器跟网络设备各有几台？');
assert.ok(implicit?.kind==='manual'&&implicit.proposal?.scopePossible);
assert.match(guidance(implicit),/dari_plan_count/);
const miss=match('有多少个站点，列出按站点编码排序的前五条明细');
assert.ok(miss?.kind==='manual'&&miss.nativeMiss);
assert.match(guidance(miss),/dari-work/);
assert.doesNotMatch(guidance(miss),/dari_plan_count/);
assert.equal(match('有多少个设备')?.kind,'confirm');
const user=(kind:string,id:string)=>({role:'user',id,source:{kind,rpcId:id},content:[{type:'text',text:id}]});
const call=(name:string,id:string)=>({role:'assistant',content:[{type:'tool-call',id,name}]});
const reply=(callId:string,text:string)=>({role:'tool',source:{callId},toolCallId:callId,isError:false,content:[{type:'text',text}]});
const card=user('push-to-user','card'),q=user('user','q'),a=call('dari_submit','a'),r=reply('a','Succeed\n-------\n- answer message: card\nrows');
const lookup=call('dari_kg_info','k'),detail=reply('k','knowledge');
const input=[q,lookup,detail,a,r,card],raw=JSON.stringify(input);
assert.deepEqual(afterDelivery(input,'card')?.messages,[q,a,r,card]);
assert.equal(JSON.stringify(input),raw);
for(const other of [[q,a,r,card,card],[q,a,r,q,card],[q,a,{...r,isError:true},card],[q,a,reply('b','card'),card],[q,a,reply('a','ok'),card],[q,call('other','a'),r,card]]){
  assert.equal(afterDelivery(other,'card'),undefined);
}
for(const tool of ['ask_user_question','write','dari_check']){
  assert.equal(afterDelivery([q,call(tool,'k'),detail,a,r,card],'card')?.removed,0);
}
const b=new InferenceBudget(':memory:',{batchId:'test'});
b.bind('s',1);b.noteCard('s','card');
assert.equal(b.project('other',input),input);
assert.deepEqual(b.project('s',input),[q,a,r,card]);
assert(b.delivered('s'));assert.throws(()=>b.reserve('s',100000,1),/TURN_LIMIT/);
assert(b.delivered('s'));
b.bind('s',2);assert(!b.delivered('s'));assert.equal(b.project('s',input),input);
b.db.close();
import {afterCheck} from '../src/history-projection.ts';
const write=call('write','w'),saved=reply('w','saved'),check=call('dari_check','c'),ok=reply('c','Succeed\n-------\ntypes');
const transcript=[q,lookup,detail,write,saved,check,ok];
assert.deepEqual(afterCheck(transcript)?.messages,[q,write,saved,check,ok]);
for(const msgs of [[q,lookup,detail,check,ok],[...transcript,q],[...transcript.slice(0,-1),{...ok,isError:true}],
  [q,lookup,detail,write,saved,check,reply('c','check failed')],[q,lookup,detail,write,saved,card,check,ok]]){
  assert.equal(afterCheck(msgs),undefined);
}
