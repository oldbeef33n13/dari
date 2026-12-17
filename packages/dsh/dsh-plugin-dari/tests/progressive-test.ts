import assert from 'node:assert/strict';
import type {ToolDefinition} from '@local/dari-model';
import {progressive} from '../src/context-page.ts';
import {ledgerDistribution} from '../src/adapters/ic-distribution.ts';
const read=ledgerDistribution(async name=>name);
const tenant='示例有限公司';
for(const question of ['请按站点列出网络设备厂商分布，并分别列出每个厂商的型号分布。',
  '各站点网络设备制造商台数及每个制造商的产品名称数量','网络设备按站点、厂商和型号分组统计台数']){
  const plan=read(tenant+question);
  assert(plan?.kind==='query');
  assert(plan.source.includes('allow_none(d.product_name)')&&!plan.source.includes('type_id'));
  assert(plan.source.includes('u.tenant_name')&&plan.source.includes('t.tenant_name'));
  assert.equal(read(question)?.kind,'confirm');
}
for(const [name,key,n] of [['dari_kg_discover','queries',3],['dari_kg_info','ids',4]] as const){
  const base:ToolDefinition={name,description:'',parameters:{properties:{}},
    async execute(args){return {received:args};},output:{schema:{},render:()=>[{type:'text',text:'full'}]}};
  const tool=progressive(base,true);
  const items=Array.from({length:n+1},(_,i)=>String(i));
  if(key==='ids')assert.deepEqual(await tool.execute({ids:items} as never,{}),{received:{ids:items}});
  for(const page of [1,2]){
    const result=await tool.execute({[key]:items,page} as never,{}) as any;
    assert.deepEqual(result.received[key],items.slice((page-1)*n,page*n));
    const blocks=tool.output.render({} as never,result as never);
    assert.match(blocks[0].text!,new RegExp(page+'/2'));
    assert.equal(blocks[1].text,'full');
  }
  for(const page of [0,1.5,3])await assert.rejects(tool.execute({[key]:items,page} as never,{}),/INVALID_CONTEXT_PAGE/);
  const single=await tool.execute({[key]:['x']} as never,{});
  assert.deepEqual(single,{received:{[key]:['x']}});
  const other={...base,name:'dari_submit'};
  assert.equal(progressive(other),other);
}

assert.equal(read(tenant+'按站点统计网络设备厂商分布和型号分布')?.kind,'confirm');
assert.equal(read(tenant+'按站点统计网络设备厂商分布及')?.kind,'manual');
