import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {DEFAULTS,type Knowledge} from '@local/dari-model';
import {icInventory} from '../src/adapters/ic-inventory.ts';
import {verifySite} from '../src/adapters/site-scope.ts';

const root=mkdtempSync(join(tmpdir(),'g24-'));
const dataFile=join(root,'test.db'),model=join(root,'test.wasm');
try{
  writeFileSync(model,'test');
  const db=new DatabaseSync(dataFile);
  db.exec("CREATE TABLE V_SITE(SITE_ID TEXT, NAME TEXT); INSERT INTO V_SITE VALUES('1','东区'),('2','西区'),('3','西区')");
  db.close();
  const entry={root,settings:{...DEFAULTS,domain:'ic',model,dataFile},modelHash:'snapshot'};
  const site={source:'V_SITE',scope:[] as string[],fields:{site_id:{column:'SITE_ID'},site_name:{column:'NAME'}}};
  const kg={ensureWorkspace:()=>entry,ensureIndex:async()=>({knowledge:{datasets:{site}}})} as unknown as Knowledge;
  const read=icInventory(kg,{});
  const scoped=read('请问“东区”站点现在登记了几台网络设备？');
  assert.ok(scoped?.kind==='query'&&scoped.authorize&&scoped.source.includes('NETWORK_DEVICE_LOCATED_AT_SITE'));
  await scoped.authorize({});
  for(const n of ['西区','北区',"东区' OR 1=1 --"])await assert.rejects(verifySite(kg,{}, {},n),/SCOPE_UNPROVEN/);
  await assert.rejects(verifySite(kg,{requireRunApproval:true},{},'东区'),/SCOPE_UNAVAILABLE/);
  site.scope.push('filtered');
  await assert.rejects(scoped.authorize({}),/SCOPE_UNAVAILABLE/);
  for(const q of ['站点数排除测试','不要查站点总数','站点总数按月展示','只算该站点的网络设备数量',
      '网络设备数和服务器数','不在线的六域设备有几台','这三个站点的服务器数量','“东区”站点和“西区”站点的网络设备数量',
      '未知域网络设备数量','网络设备数量，点击看明细','仅服务器多少台','服务器有几处']){
    assert.ok(!['plan','query'].includes(read(q)?.kind??''),q);
  }
  const server=read('服务器有几个');
  assert.ok(server?.kind==='query'&&server.capability==='server/count'&&server.contract?.unit==='台');
  assert.equal(read('设备在册的有几台？')?.kind,'confirm');
  assert.equal(read('在线的六域设备共几台？','应该都算')?.kind,'confirm');
  assert.equal(read('目前六域设备几台在线','仅正常')?.kind,'query');
}finally{rmSync(root,{recursive:true,force:true});}
