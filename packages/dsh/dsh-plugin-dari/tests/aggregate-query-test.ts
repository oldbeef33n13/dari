import assert from 'node:assert/strict';
import {proveQuery,type Knowledge} from '@local/dari-model';
import {icInventory} from '../src/adapters/ic-inventory.ts';
const read=icInventory({} as Knowledge,{});
for(const [text,op] of [
 ['按厂商统计服务器数量，升序取前3名','group_count'],['服务器服务时长原始值平均值','avg'],
 ['厂商为“甲”的服务器服务时长原始值总和','sum'],['服务器服务时长原始值最小值','min'],
 ['服务器服务时长原始值最高值','max'],['服务器厂商去重数量','count_distinct']]){
 const q=read(text);
 assert.ok(q?.kind==='query',text);
 assert.equal(q.semantic?.operation,op);
 assert.equal(proveQuery(q.contract,q.source).status,'PROVEN');
}
for(const text of ['服务器服务时长原始值','按厂商统计服务器数量前3名']){
 const pending=read(text);
 assert.ok(pending?.kind==='confirm');
 assert.equal(read(text,'猜一个')?.kind,'confirm');
 for(const choice of pending.choices)assert.equal(read(text,choice)?.kind,'query');
}
for(const text of ['服务器厂商平均值','上周服务器服务时长原始值平均值','服务器和网络设备服务时长原始值总和',
 '服务器服务时长原始值最大值按天','按厂商统计服务器台数升序降序','服务器服务时长原始值求和并显示明细'])
 assert.notEqual(read(text)?.kind,'query',text);
const pending=read('服务器服务时长原始值平均值分组');
assert.ok(pending?.kind==='confirm');
for(const [choice,layout] of [['厂商','table'],['不分组','scalar']]){
 const plan=read('服务器服务时长原始值平均值分组',choice);
 assert.ok(plan?.kind==='query'&&plan.semantic?.layout===layout);
}
for(const q of ['服务器CPU最大值','服务器过去七天CPU平均值']){
 const other=read(q);
 assert.ok(!other||other.kind==='manual'&&!other.proofRequired&&!other.proposal);
}
