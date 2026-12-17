import assert from 'node:assert/strict';
import {createDariTools,nativeRouter,type Knowledge,type SessionLike} from '@local/dari-model';
import {icInventory} from '../src/adapters/ic-inventory.ts';
const settings={domain:'ic',requireRunApproval:false};
const knowledge={ensureWorkspace:()=>({settings})} as unknown as Knowledge;
const match=icInventory(knowledge,{});
function accept(q:string){
  const result=match(q);
  assert.ok(result?.kind==='manual'&&result.proposal,q);
  return result.proposal.accept;
}
const both=accept('甲乙园区这边，服务器跟网络设备各有几台？');
const pair={subjects:['server','network'],scope:{kind:'site',name:'甲乙园区'}};
const query=both(pair);
assert.deepEqual(both({...pair,subjects:['服务器','网络设备']})?.kind,'query');
for(const subjects of [['服务','网络设备'],['服务器','站点'],['网络设备','服务器'],['服务器','server']])
  assert.equal(both({...pair,subjects}),undefined);
assert.ok(query?.kind==='query'&&query.authorize);
await assert.rejects(query.authorize({}),/SCOPE_UNAVAILABLE/);
for(const change of [{subjects:['server']},{subjects:['network','server']},{scope:{kind:'site',name:'乙园区'}},
  {scope:undefined},{scope:{...pair.scope,id:'1'}},{plan_ref:'x'}])assert.equal(both({...pair,...change}),undefined);
let text='站点名字里带有“新区”但不含“北”的有几个？';
const verify=accept(text);
const a={field:'name',op:'contains',value:'新区'},b={field:'name',op:'excludes',value:'北'};
const candidate={subjects:['site'],filters:[a,b],logic:'and'};
assert.equal(verify(candidate)?.kind,'query');
for(const change of [{logic:'or'},{filters:[a]},{filters:[a,{...b,op:'contains'}]},
  {filters:[a,{...b,value:'南'}]},{filters:[{...a,field:'vendor'},b]}])assert.equal(verify({...candidate,...change}),undefined);
for(const extra of ['昨天','按月','列出详情','且排除离线'])assert.equal(accept(text+extra)(candidate),undefined);
assert.equal(accept('站点名称里带有“新区”字样的站点数量')({subjects:['site'],filters:[a]})?.kind,'query');
assert.equal(accept('站点名称里带有“新区”字样的租户数量')({subjects:['tenant'],filters:[a]}),undefined);
assert.equal(match('帮忙查一查设备台数')?.kind,'confirm');
let rpcId='1';
const session={id:'test',snapshotEvents:()=>[{seq:1,type:'user/message',data:{
  source:{kind:'user',rpcId},content:[{type:'text',text}]}}]} as unknown as SessionLike;
const exec={agent:{session}};
const host=createDariTools({knowledge,config:{},timeContext:{zones:new Map(),install(){}},
  nativeRoute:nativeRouter(new Map([['ic',match]]))});
try{
  const route=host.route(exec);
  assert.ok(route?.kind==='manual'&&route.request);
  const run=()=>host.tools.find(t=>t.name==='dari_plan_count')!.execute({...candidate,request:route.request} as never,exec);
  await assert.rejects(run(),/STALE_INTENT/);
  const help=await host.tools.find(t=>t.name==='dari_plan_count')!.execute({
    request:route.request,subjects:['site'],filters:[{field:'name',op:'contains',value:'forged'}]
  } as never,exec) as {text:string};
  assert.match(help.text,/^UNPROVEN_INTENT/);
  assert.match(help.text,/dari_plan_count/);
  assert.match(help.text,/"op":"excludes"/);
  assert.doesNotMatch(help.text,/ic::|query_remote/);
  const repeated=await host.tools.find(t=>t.name==='dari_plan_count')!.execute({
    request:route.request,subjects:['site']
  } as never,exec) as {text:string};
  assert.match(repeated.text,/停止重试/);
  assert.doesNotMatch(repeated.text,/dari_plan_count/);
  assert.doesNotMatch(help.text,/北|新区|forged|ServerDevice/);
  rpcId='2';
  for(const q of [text,'站点数量','设备数量']){
    text=q;
    const reply=(await run() as {text:string}).text;
    assert.match(reply,/UNPROVEN_INTENT/);
    assert.doesNotMatch(reply,/ic::|query_remote/);
  }
  settings.requireRunApproval=true;
  assert.equal(host.route(exec),undefined);
}finally{host.dispose();}
