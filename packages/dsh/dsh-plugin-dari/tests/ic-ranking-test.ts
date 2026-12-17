import assert from 'node:assert/strict';
import {nativeRouter,type Knowledge,type SessionLike} from '@local/dari-model';
import {icInventory} from '../src/adapters/ic-inventory.ts';
import {rankedStatusIntent} from '../src/adapters/ic-ranking.ts';
const parse=icInventory({} as Knowledge,{});
const q='按站点统计网络设备总数、在线数、告警数、在线率和告警率，按在线率从低到高排列，显示前十个站点，点击数量可以查看对应设备。';
const name='甲有限公司';
const plan=parse(name+q);
assert(plan?.kind==='plan'&&plan.ranking);
assert.equal(plan.ranking.limit,10);
assert.deepEqual(plan.ranking.drills,['total','online','alarm']);
assert.equal(parse(q)?.kind,'confirm');
assert.equal(parse(name+q.replace('从低到高',''))?.kind,'confirm');
for(const variant of ['昨天'+q,q.replace('告警数、','在线数、'),q.replace('网络设备','服务器'),q+'排除离线设备',q.replace('前十','前0')])
  assert.notEqual(parse(name+variant)?.kind,'plan');
const route=nativeRouter(new Map([['ic',parse]]));
const msg=(text:string)=>({type:'user/message',data:{source:{kind:'user',rpcId:text},content:[{type:'text',text}]}});
const session=(...events:unknown[])=>({id:'test',snapshotEvents:()=>events}) as unknown as SessionLike;
assert.equal(route(session(msg(q),msg(name)),'ic')?.kind,'plan');
assert.equal(route(session(msg(q),{type:'assistant/message',data:{text:name}}),'ic')?.kind,'confirm');
assert.equal(route(session(msg(q),{type:'tool/call',data:{name:'ask_user_question',callId:'x',arguments:'{"questions":[{"id":"t"}]}'}},
  {type:'tool/result',data:{message:{toolCallId:'x',content:[{text:JSON.stringify({answers:[{id:'t',custom:name}]})}]}}}),'ic')?.kind,'plan');
assert(rankedStatusIntent('k',plan.ranking).verify({dataset:'wrong'},['site'],plan.ranking.columns,[]).length);
const partial=parse(name+'按站点和厂商统计网络设备告警数、总数，按在线率升序取前3组，点击数量看设备');
assert(partial?.kind==='plan'&&partial.ranking);
assert.deepEqual(partial.ranking.columns,['site','vendor','alarm','total']);
assert.deepEqual(partial.ranking.selection?.dependencies,['alarm','total','online','rate']);
assert.deepEqual(partial.ranking.drills,['alarm','total']);
for(const suffix of ['在线率，点击数量查看设备','告警数前3名','总数按总数降序前3个站点'])
  assert.equal(parse(name+'按站点和厂商统计网络设备'+suffix)?.kind,'confirm');
