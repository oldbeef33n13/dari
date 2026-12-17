import {createManuals} from '../src/help-files.ts';
import assert from 'node:assert/strict';
import { domainSummary, renderDomainSummary, DOMAIN_SUMMARY_URI } from '@local/dari-model';
import { guidedTools } from '../src/guided-tools.ts';
import type { Knowledge, WorkspaceEntry } from '@local/dari-model';
import type { ToolDefinition } from '@local/dari-model';
import { infoContracts } from '../../../dari-model/src/dari-info-contract.ts';
import { readUnionSets } from '../../../dari-model/src/abstract-dataset-unions.ts';

const graph = {entities:{e:{identity:'types/Id',referenced_by:{datasets:['datasets/d']}}},datasets:{d:{grain:['id'],clock:'ts',dimensions:{id:{type:'Int',referenced_by:['x']}},measures:{n:{unit:'count'}},referenced_by:['x']}},relations:{r:{from_dataset:'datasets/d',to_dataset:'datasets/d',cardinality:{from:'Many',to:'One'},key:{from:'id',to:'id'},guard:null,referenced_by:['x']}},types:{Id:{values:{secret:{}}}},items:[{key:'datasets/d',doc:'Data',names:['Dataset label','vocabulary-secret']}],tools:{pluginSecret:{}}};
const original = JSON.stringify(graph);
const summary = domainSummary(graph,'demo');
assert.equal(summary.datasets.length,1);
assert.deepEqual(summary.datasets[0].dimensions,['id']);
assert.equal(summary.datasets[0].doc,'Data');
assert.deepEqual((summary.relations[0] as any).cardinality,{from:'Many',to:'One'});
assert(!JSON.stringify(summary).includes('secret'));
assert(!JSON.stringify(summary).includes('referenced_by'));
assert.equal(JSON.stringify(graph),original);
assert.deepEqual(domainSummary(graph,'demo'),summary);
const calls: unknown[] = [];
const stub = (name:string):ToolDefinition => ({name,description:'stub',parameters:{type:'object'},output:{schema:{},render(){return [];}},async execute(args){calls.push(args);return args;}});
const knowledge = {ensureWorkspace(){return {modelHash:'demo-test',settings:{domain:'demo'}} as WorkspaceEntry;},async ensureIndex(){return {knowledge:graph};}} as unknown as Knowledge;
const tools=guidedTools(['report_extract_dari','move_entry','remove_file','dari_vocab','dari_check','dari_submit','dari_renew_context'].map(stub),knowledge,createManuals());
const call=async(name:string,args:object)=>tools.find(t=>t.name===name)!.execute(args as never,{});
assert.deepEqual(tools.map(t=>t.name).sort(),['report_extract_dari','move_entry','remove_file','dari_vocab','dari_check','dari_submit','dari_renew_context','dari_kg_discover','dari_kg_routes','dari_kg_info'].sort());
const toolsWithContracts=guidedTools([],knowledge,createManuals(),async points=>infoContracts({
 datasets:{'demo::D':{id:'d',symbol:'demo::D',rowType:'demo::DRow',kind:'dataset',members:{}}},
 contractId:'routes-test',implementationId:'routes-test',check_type(){throw Error('unused');}
},points));
const routes=toolsWithContracts.find(tool=>tool.name==='dari_kg_routes')!;
const boundInfo=toolsWithContracts.find(tool=>tool.name==='dari_kg_info')!;
const ordinaryDataset=await boundInfo.execute({ids:['demo::D']} as never,{});
assert.deepEqual(ordinaryDataset,JSON.parse(JSON.stringify(ordinaryDataset)));
const route=(from:string,to:string,via?:string[])=>routes.execute({from,to,...(via?{via}:{})} as never,{});
const routeValue=await route('demo::D','demo::D',['demo::D']);
const unions = readUnionSets([
 {id:'demo::Base::ALL', all:'demo::Base::ALL', rowType:'demo::Base', names:['base'], datasets:['d']},
 {id:'demo::Base::SUBSET', rowType:'demo::Base', names:['base'], datasets:['d'], members:[{dataset:'d', fields:[]}]},
 {id:'demo::Other', names:['other'], datasets:['d']}
], id => id === 'd');
Object.assign(graph, {abstractDatasetUnions:unions});
const discovery = await call('dari_kg_discover', {queries:[{entity:'base'},{entity:'other'}]});
// structuredClone normalizes null-prototype dictionaries while preserving undefined.
assert.deepEqual(structuredClone(discovery), JSON.parse(JSON.stringify(discovery)));
assert.deepEqual((discovery as any).data.queries.map((q:any) => q.abstractDatasetUnions.map((u:any) => u.id)),
 [['demo::Base::ALL','demo::Base::SUBSET'],['demo::Other']]);
Object.assign(graph,{abstractDatasetUnions:new Map([['demo::Base::ALL',{
 id:'demo::Base::ALL',all:'demo::Base::ALL',rowType:'demo::Base',datasets:['d'],names:[],
 relations:[{symbol:'demo::OWNER',peer:'d',members:[]}]
}]])});
for(const [from,to] of [['demo::D','demo::Base::ALL'],['demo::Base','demo::D']]){
 const result=await route(from,to);
 assert.deepEqual(result,JSON.parse(JSON.stringify(result)));
 assert.match(routes.output.render({} as never,result as never)[0].text!,/demo::OWNER/);
}
Reflect.deleteProperty(graph,'abstractDatasetUnions');
assert.match(routes.output.render({} as never,routeValue as never)[0].text!,/demo::D → demo::D/);
for(const [from,to,via,code] of [
 ['datasets/d','demo::D',undefined,'route-invalid-symbol'],
 ['datasets/demo::D','demo::D',undefined,'route-invalid-symbol'],
 ['demo::DRow','demo::D',undefined,'route-unknown-dataset'],
 ['demo::D','demo::D',['datasets/d'],'route-invalid-symbol'],
] as const){
 const receipt=await route(from,to,via&&[...via]) as {ok:boolean;error:{code:string}};
 assert.deepEqual(receipt, JSON.parse(JSON.stringify(receipt)));
 assert.equal(receipt.ok,false);
 assert.equal(receipt.error.code,code);
}
const info=await call('dari_kg_info',{ids:['datasets/d']}) as any;
assert.equal(info.data.items[0].dataset,'d');assert(!('dimensions' in info.data.items[0].facts));
assert.equal(((await call('dari_kg_routes',{dataset:'d'})) as any).error.code,'route-invalid-arguments');
assert.equal((await call('dari_kg_info',{ids:['datasets/d/dimensions/id']}) as any).data.items[0].dimension,'id');
const aliases=guidedTools([],knowledge,createManuals(),async points=>Object.fromEntries(points.map(point=>[
 point.id,point.kind==='Symbol'?{knowledgeId:'datasets/d'}:{dataset:'demo::D',rowType:'demo::DRow'},
]))).find(tool=>tool.name==='dari_kg_info')!;
const aliasInfo=await aliases.execute({ids:['demo::DRow','demo::D','datasets/d']} as never, {}) as typeof info;
assert.deepEqual(aliasInfo.data.items.map((item:{id:string})=>item.id),['datasets/d']);
const aliasText=aliases.output.render({} as never,aliasInfo as never).map(block=>block.text).join('');
assert.match(aliasText,/^## demo::D$/m);
assert.match(aliasText,/Dataset\(demo::DRow\)/);
const {apply}=await import('../src/index.ts');
const registered:ToolDefinition[]=[];const disposers:(()=>void)[]=[];
apply({get(){},logger:{info(){}},tools:{register(t:ToolDefinition){registered.push(t);}},effect(fn:()=>unknown){const d=fn();if(typeof d==='function')disposers.push(d as ()=>void);},on(){return ()=>{};}} as never,{});
try {
 assert.deepEqual(registered.map(t=>t.name).sort(),[...tools.map(t=>t.name),'dari_resolve_tenant','dari_object_context','dari_capability','dari_answer','dari_plan_count','dari_plan_metrics'].sort());
 const infoTool=registered.find(t=>t.name==='dari_kg_info')!;
 const infoValue=await call('dari_kg_info',{ids:['datasets/d/dimensions/id']});
 const infoText=infoTool.output.render({} as never,infoValue as never).map(b=>b.text??'').join('');
 assert.match(infoText,/## datasets\/d\/dimensions\/id/);assert.match(infoText,/dimension="id"/);
 const check=registered.find(t=>t.name==='dari_check')!;
 const receipt={ok:true,text:'## unresolved-node-types\n\n## inspect-node-types\n- data.facts: Table({n:Int})'};
 assert.equal(check.output.render({} as never,receipt as never).map(b=>b.text??'').join(''),receipt.text);
} finally {disposers.reverse().forEach(d=>d());}
console.log('Public knowledge tools: exact surface, domain boundaries, search/routes/info and full result rendering passed');

// An enum or abstract field can be published without a physical knowledge node.
const sourceType={kind:'nominal' as const,name:'types/Kind',displayName:'demo::Kind',codec:{variants:['Switch']}};
const publicModel={
 contractId:'scope',implementationId:'scope',check_type(){throw Error('unused');},
 types:{'demo::Kind':sourceType,'demo::Category':{...sourceType,name:'types/Category',displayName:'demo::Category',codec:{variants:['NetworkSwitch']}}},
 datasets:{'demo::Device::SOURCE':{id:'d',symbol:'demo::Device::SOURCE',rowType:'demo::Device',kind:'dataset',members:{
   kind:{kind:'dimension',id:'kind',owner:'d',symbol:'kind',type:sourceType,variantSourceCounts:{Switch:2}}
 }}},
 castTargets:new Map([['demo::Base',{sources:['demo::Device::SOURCE'],dimensions:[{name:'category',type_name:'Option(demo::Category)'}],measures:[]}]]),
 abstractDatasetUnions:readUnionSets([{id:'demo::Base::ALL',all:'demo::Base::ALL',rowType:'demo::Base',names:['base'],datasets:['d'],members:[
   {dataset:'d',fields:[['category','kind']],variants:[['category',[['Switch','NetworkSwitch']]]]}
 ]}],()=>true)
};
const publicTool=guidedTools([],knowledge,createManuals(),async points=>infoContracts(publicModel as any,points)).find(t=>t.name==='dari_kg_info')!;
const ids=['demo::Base::category','demo::Kind::Switch','demo::Category::NetworkSwitch'];
const cards=await publicTool.execute({ids} as never,{});
assert.deepEqual(cards,JSON.parse(JSON.stringify(cards)));
const rendered=JSON.stringify(publicTool.output.render({ids} as never,cards as never));
assert.match(rendered,/已归一化 2 个来源值/);
assert.match(rendered,/demo::Device::kind/);
assert.match(rendered,/对应 `demo::Base::category` 的 `demo::Category::NetworkSwitch`/);
assert.doesNotMatch(rendered,/读取失败/);

import {progressive} from '../src/context-page.ts';
const paged=progressive(boundInfo);
const batch=['demo::D','demo::A','demo::B','demo::C','demo::E'];
const page=await paged.execute({ids:batch} as never,{}) as any;
assert.equal(page.contextPage.end,4);
assert(!JSON.stringify(page).includes('demo::E'));
const blocks=paged.output.render({} as never,page as never);
assert.match(blocks[0].text!,/page=2/);
const lastPage=await paged.execute({ids:batch,page:2} as never,{});
assert(JSON.stringify(lastPage).includes('demo::E'));
