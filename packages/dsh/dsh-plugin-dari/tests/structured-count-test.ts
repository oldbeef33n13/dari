import assert from 'node:assert/strict';
import {guidance,proveCount,type Knowledge} from '@local/dari-model';
import {icInventory} from '../src/adapters/ic-inventory.ts';
const read=icInventory({} as Knowledge,{});
for(const [text,subject,field,op,value] of [
  ['当前服务器里有几台由甲乙制造的？','server','vendor','eq','甲乙'],
  ['站点的名字能搜到“东城”这两个字的数量','site','name','contains','东城'],
  ['租户名称可检索到“北方”的共有几家？','tenant','name','contains','北方']
]){
  const route=read(text);
  assert.ok(route?.kind==='manual'&&route.proposal?.contract&&route.proposal.shape,text);
  const hint=guidance({...route,request:'bound'});
  assert.ok(!hint.includes(value)&&!hint.includes('ic::')&&!hint.includes('query_remote'));
  const args={subjects:[subject],filters:[{field,op,value}]};
  const accepted=route.proposal.accept(args);
  assert.ok(accepted?.kind==='query'&&accepted.semantic);
  assert.equal(proveCount(route.proposal.contract,accepted.source).status,'PROVEN');
  for(const term of [{field,op:'ne',value},{field,op,value:'其他'},{field,op:op==='eq'?'contains':'eq',value}]){
    assert.equal(route.proposal.accept({...args,filters:[term]}),undefined);
  }
  for(const suffix of ['昨天','仅限在线','列出明细']){
    const different=read(text+suffix);
    assert.ok(different?.kind==='manual'&&!different.proposal?.shape&&!different.proposal?.accept(args));
  }
}
assert.equal(read('设备有几台')?.kind,'confirm');
assert.equal(read('网络设备跟服务器台数')?.kind,'confirm');
