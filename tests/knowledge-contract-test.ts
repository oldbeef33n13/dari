import assert from 'node:assert/strict';
import {discoverConcepts,renderConcepts} from '../packages/dari-model/src/concept-knowledge.ts';
import {type SemanticGraph} from '../packages/dari-model/src/knowledge-graph.ts';
import {readUnionSets} from '../packages/dari-model/src/abstract-dataset-unions.ts';
import {readReferences} from '../packages/dari-model/src/reference-contracts.ts';
import {readPoints} from '../packages/dari-model/src/point-knowledge.ts';
import {routePoints} from '../packages/dari-model/src/point-navigation.ts';
import {renderInfo} from '../packages/dari-model/src/info-receipt.ts';
import {renderRoutes} from '../packages/dari-model/src/navigation-receipt.ts';

function observation(dataset:string,entity:string,source:string,field:string,label:string){
  const root='datasets/'+dataset+'#';
  return {source,subjects:[{entity:'entities/'+entity,field:root+'fields/id'}],
    fields:{id:{},cpu_usage:{},mem_usage:{}},
    dimensions:{[field]:{type:'Float',names:[label]},mem_usage:{type:'Float'}},
    props:['cpu_usage','mem_usage'].map(name=>({name,field:root+'fields/'+name,
      dimensions:[root+'dimensions/'+(name==='cpu_usage'?field:name)],measures:[],counters:[],types:[]}))};
}
const graph:SemanticGraph={
  entities:{Device:{},Board:{}},types:{},tools:{},items:[],
  datasets:{
    inventory:{fields:{id:{}},dimensions:{ref_id:{}},subjects:[{entity:'entities/Device',field:'datasets/inventory#fields/id'}]},
    sample:observation('sample','Device','NetworkDeviceKPI','device_cpu_sample','整机 CPU 利用率'),
    board:observation('board','Board','BoardKPI','cpu_usage','板卡 CPU 利用率'),
    other:{}
  },
  relations:{reference:{from_dataset:'datasets/inventory',to_dataset:'datasets/other',cardinality:{from:'Many0',to:'Optional'}}}
};
const hasDataset=(id:string)=>Object.hasOwn(graph.datasets,id);
graph.abstractDatasetUnions=readUnionSets([{
  id:'demo::DeviceBase::ALL',all:'demo::DeviceBase::ALL',rowType:'demo::DeviceBase',names:['device'],
  datasets:['inventory'],description:'当前设备台账'
}],hasDataset);
const data=discoverConcepts(graph,{queries:[
  {entity:'device',member:['cpu_usage','cpu']},
  {entity:'network',member:['cpu_usage','utilization']},
  {entity:'kpi',member:['cpu_usage']},
  {entity:'device',member:['整机']},
  {entity:'demo::DeviceBase::ALL',member:['cpu']},
  {entity:'???',member:['???']},
  {entity:'network'}
]});
assert.deepEqual(data, JSON.parse(JSON.stringify(data)));
for(const query of data.queries.slice(0,4)){
  assert(query.results.some(r=>r.dimensions.includes('datasets/sample/dimensions/device_cpu_sample')));
  assert(!query.results.some(r=>r.name==='mem_usage'));
}
assert.deepEqual(data.queries[2].results.map(r=>r.dataset).sort(),['datasets/board','datasets/sample']);
assert.deepEqual(data.queries[4].results,[]);
assert.deepEqual(data.queries[5].results,[]);
assert.deepEqual(data.queries[6].datasets,['datasets/sample']);
const text=renderConcepts({}, {data,contracts:{
  'datasets/sample/dimensions/device_cpu_sample':{dataset:'demo::SAMPLE',symbol:'device_cpu_sample',type:'Float'},
  'datasets/board/dimensions/cpu_usage':{dataset:'demo::BOARD',symbol:'cpu_usage',type:'Float'},
}})[0].text;
assert.match(text,/整机 CPU 利用率/);
assert.match(text,/板卡 CPU 利用率/);
assert.match(text,/当前设备台账/);

const ref={datasetId:'inventory',dataset:'demo::INVENTORY',member:'ref_id',discriminator:'category',resolved:'target',
  description:'多个候选时记录未解析',targets:[
    {relation:'demo::REF',dataset:'demo::OTHER',identity:'id',kind:'demo::Kind::A'},
    {relation:'demo::ALT',dataset:'demo::BOARD',identity:'id',kind:'demo::Kind::B'}
  ]};
assert.throws(()=>readReferences([ref,ref],hasDataset),/Duplicate/);
assert.throws(()=>readReferences([{...ref,targets:[{}]}],hasDataset),/target/);
graph.polymorphicReferences=readReferences([ref],hasDataset);
const info=readPoints(graph,{ids:['datasets/inventory/dimensions/ref_id']});
info.items[0].dari={dataset:ref.dataset,symbol:ref.member,type:'Reference(String)',calculations:['Compare']};
const card=renderInfo({}, {data:info})[0].text;
assert.match(card,/类型计算能力 Compare/);
const endpoints=['datasets/inventory','datasets/other'];
const routes=endpoints.map((from,i)=>renderRoutes({}, {data:routePoints(graph,{from,to:endpoints[1-i]})})[0].text);
for(const output of [card,...routes]){
  assert.match(output,/demo::OTHER::id/);
  assert.match(output,/demo::BOARD::id/);
  assert.match(output,/多个候选时记录未解析/);
}
assert.match(routes[0],/至多一个/);
assert.match(routes[1],/零个或多个/);
assert.equal(routePoints(graph,{from:endpoints[0],to:'datasets/board'}).paths.length,0);
