import assert from 'node:assert/strict';
import {icInventory} from '../src/adapters/ic-inventory.ts';
import type {Knowledge} from '@local/dari-model';
const read=icInventory({} as Knowledge,{});
const pair=read('位于测试园的网络设备和服务器分别有几台？');
assert.ok(pair?.kind==='query'&&pair.authorize);
assert.match(pair.source,/NETWORK_DEVICE_LOCATED_AT_SITE/);
assert.match(pair.source,/SERVER_LOCATED_AT_SITE/);
assert.equal(pair.source.match(/"测试园"/g)?.length,2);
assert.equal(pair.source.match(/query_remote!/g)?.length,2);
for(const q of ['位于测试园的租户和网络设备分别有几个','厂商是“某厂”的服务器和站点分别有多少',
  '服务时长原始值大于30的网络设备和服务器分别有几台','名称包含“甲”的服务器按站点统计数量',
  '服务器和位于测试园的网络设备分别有多少台','网络设备和服务器数量，附设备明细',
  '厂商为“甲”的网络设备和厂商为“乙”的服务器分别有多少','站点数量，排除未知区域']){
  assert.ok(!['query','plan'].includes(read(q)?.kind??''),q);
}
assert.equal(read('网络设备与服务器数量')?.kind,'confirm');
assert.equal(read('网络设备与服务器数量','分别统计')?.kind,'query');
assert.equal(read('网络设备与服务器数量','合并统计')?.kind,'manual');
for(const q of ['有多少个设备','设备有几个？','请问目前有多少台设备','多少个设备']){
  assert.equal(read(q)?.kind,'confirm');
  assert.equal(read(q,'猜一个')?.kind,'confirm');
  const result=read(q,'六域设备（含无源分光器）');
  assert.ok(result?.kind==='query'&&result.capability==='all/count'&&result.contract?.unit==='台');
}
const scopedGroup=read('甲乙有限公司按站点统计设备数量','网络设备');
assert.ok(scopedGroup?.kind==='plan'&&scopedGroup.scope==='甲乙有限公司'&&scopedGroup.capability==='network/count/site');
const together=read('站点和设备分别有多少个','网络设备');
assert.ok(together?.kind==='query'&&together.capability==='site/network/count');
const filtered=read('厂商为“甲”的设备有几个','网络设备');
assert.ok(filtered?.kind==='query'&&filtered.source.includes('manufacturer'));
assert.notEqual(read('厂商为“甲”的设备有几个','六域设备（含无源分光器）')?.kind,'query');
assert.notEqual(read('设备和网络设备分别有多少个','网络设备')?.kind,'query');
assert.notEqual(read('有多少处设备','网络设备')?.kind,'query');
