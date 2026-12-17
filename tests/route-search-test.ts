import assert from 'node:assert/strict';
import {routePoints} from '../packages/dari-model/src/point-navigation.ts';
import type {SemanticGraph} from '../packages/dari-model/src/knowledge-graph.ts';

function graph(nodes:string[],edges:[string,string][]):SemanticGraph {
  return {
    datasets:Object.fromEntries(nodes.map(node=>[node,{}])),
    relations:Object.fromEntries(edges.map(([from,to],index)=>[
      'edge'+String(index).padStart(3,'0'),
      {from_dataset:'datasets/'+from,to_dataset:'datasets/'+to}
    ])),
    types:{},tools:{},items:[]
  };
}

const intermediates=Array.from({length:25},(_,index)=>'m'+index);
const unionGraph=graph(['a','b','owner'],[]);
unionGraph.abstractDatasetUnions=new Map([['demo::Base',{id:'demo::Base',names:[],datasets:['a','b'],
  relations:[{symbol:'demo::OWNER',peer:'owner',members:[]}]}]]);
for(const [from,to] of [['demo::Base','datasets/owner'],['datasets/owner','demo::Base']]){
  const path=routePoints(unionGraph,{from,to}).paths[0];
  assert.deepEqual(path.nodes,[from,to]);
  assert.equal(path.edges[0].relation,'demo::OWNER');
}
const parallel=graph(['start','end','isolated',...intermediates],
  intermediates.flatMap(node=>[['start',node],[node,'end']] as [string,string][]));
const routes=routePoints(parallel,{from:'datasets/start',to:'datasets/end'});
assert.equal(routes.status,'connected');
assert.equal(routes.paths.length,20);
assert.equal(routes.truncated,true);
assert.deepEqual(routes.paths.map(path=>path.nodes[1]),intermediates.slice(0,20).map(node=>'datasets/'+node));
assert.equal(routePoints(parallel,{from:'datasets/start',to:'datasets/isolated'}).status,'not_connected');

const bridge=graph(['device','site','label'],[['device','site'],['device','label']]);
bridge.relations.edge000.cardinality={from:'Many0',to:'One'};
bridge.relations.edge001.cardinality={from:'Optional',to:'Many1'};
const device='datasets/device',site='datasets/site',label='datasets/label';
for(const via of [[],[site]]){
  const withinType=routePoints(bridge,{from:device,to:device,via});
  assert.equal(withinType.status,'connected');
  assert.deepEqual(withinType.paths.map(path=>path.nodes),[[device,site,device]]);
  assert.deepEqual(withinType.paths[0].edges.map(edge=>edge.relation),['relations/edge000','relations/edge000']);
}
assert.equal(routePoints(bridge,{from:device,to:device,via:[label]}).status,'not_connected');
assert.equal(routePoints(bridge,{from:site,to:site}).status,'not_connected');
assert.deepEqual(routePoints(bridge,{from:label,to:label}).paths.map(path=>path.nodes),[[label,device,label]]);
const cycle=graph(['a','b','c'],[['a','b'],['b','c'],['c','a']]);
assert.deepEqual(routePoints(cycle,{from:'datasets/a',to:'datasets/a',via:['datasets/b','datasets/c']})
  .paths.map(path=>path.nodes),[['datasets/a','datasets/b','datasets/c','datasets/a']]);

const branch=graph(['start','hub','waypoint','end'],[['start','hub'],['hub','waypoint'],['hub','end']]);
const query={from:'datasets/start',to:'datasets/end',via:['datasets/waypoint']};
assert.equal(routePoints(branch,query).status,'not_connected');
const connectedBranch=graph(['start','hub','waypoint','end'],[['start','hub'],['hub','waypoint'],['hub','end'],['waypoint','end']]);
assert.deepEqual(routePoints(connectedBranch,query).paths.map(path=>path.nodes),[
  ['datasets/start','datasets/hub','datasets/waypoint','datasets/end']
]);

const denseNodes=Array.from({length:12},(_,index)=>'n'+index);
const dense=graph([...denseNodes,'waypoint','end'],[
  ...denseNodes.flatMap((node,index)=>denseNodes.slice(index+1).map(other=>[node,other] as [string,string])),
  ['n0','waypoint'],['n0','end']
]);
const incomplete=routePoints(dense,{...query,from:'datasets/n1'});
assert.equal(incomplete.status,'search_incomplete');
assert.deepEqual(incomplete.paths,[]);

const pon = graph(['alarm','pon','olt','tenant'], [['alarm','tenant'], ['tenant','olt'], ['alarm','pon']]);
const predicate = {member:'pon_class', equals:'ic::PonClass::Olt'};
pon.virtualSubDatasets = new Map([['olt', {dataset:'olt', parent:'pon', predicate}]]);
const toOlt = routePoints(pon,{from:'datasets/alarm',to:'datasets/olt'});
assert.equal(toOlt.to,'datasets/olt');
assert.deepEqual(toOlt.paths.map(path=>({nodes:path.nodes,filters:path.filters})),[
  {nodes:['datasets/alarm','datasets/pon'],filters:[{endpoint:'to',predicate}]},
  {nodes:['datasets/alarm','datasets/tenant','datasets/olt'],filters:undefined}
]);
assert.deepEqual(routePoints(pon,{from:'datasets/olt',to:'datasets/alarm'}).paths[0].filters,[
  {endpoint:'from',predicate}
]);

const routeGraph = graph(['start','waypoint','end','isolated'],[['start','waypoint'],['waypoint','end']]);
routeGraph.abstractDatasetUnions = new Map([['lab::Base', {
  id:'lab::Base', all:'lab::Base::ALL', rowType:'lab::Row', names:[], datasets:['start','end'],
  relations:[{symbol:'lab::OWNER',peer:'waypoint',members:[]}]
}]]);
const requests: string[][] = [];
const inspectRoutes = async (points: import('../packages/dari-model/src/dari-info-contract.ts').InfoPoint[]) => {
  requests.push(points.map(point => point.id));
  return Object.fromEntries(points.map(point => [point.id,
    point.kind === 'DatasetSymbol'
      ? ['lab::start','lab::waypoint','lab::end','lab::isolated'].includes(point.id)
        ? {knowledgeId:'datasets/'+point.id.slice(5)} : {available:false}
      : {symbol:point.relation ? 'lab::'+point.relation : 'lab::'+point.dataset}
  ]));
};
const {routesByDatasetSymbol,isRouteInputError} = await import('../packages/dari-model/src/dataset-routes.ts');
const request = {from:'lab::start',to:'lab::end',via:['lab::waypoint','lab::waypoint']};
const published = await routesByDatasetSymbol(routeGraph,request,inspectRoutes);
assert.equal(published.data.status,'connected');
assert.deepEqual(requests[0],['lab::start','lab::end','lab::waypoint']);
assert.equal(published.labels['relations/edge000'],'lab::edge000');
assert.equal((await routesByDatasetSymbol(routeGraph,{from:request.from,to:'lab::isolated'},inspectRoutes)).data.status,'not_connected');
// Load the same Markdown text that the plugin bundler embeds.
const {registerHooks} = await import('node:module');
const {readFileSync} = await import('node:fs');
const markdown = registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('.md')) return nextLoad(url, context);
    const text = readFileSync(new URL(url), 'utf8');
    return {format:'module', shortCircuit:true, source:`export default ${JSON.stringify(text)}`};
  }
});
const {guidedTools} = await import('../packages/dsh/dsh-plugin-dari/src/guided-tools.ts');
markdown.deregister();
const knowledge = {
  ensureWorkspace: () => ({modelHash:'test'}),
  ensureIndex: async () => ({knowledge:routeGraph}),
} as unknown as Parameters<typeof guidedTools>[1];
const tool = guidedTools([], knowledge, new Map(), inspectRoutes).find(t => t.name === 'dari_kg_routes')!;
const exec = {} as Parameters<typeof tool.execute>[1];
for (const from of ['lab::Base', 'lab::Row', 'lab::Base::ALL']) {
  const args = {from, to:'lab::waypoint', via:['lab::Base::ALL']};
  const result = await tool.execute(args as never, exec);
  const receipt = JSON.stringify(tool.output.render(args as never, result as never));
  assert.match(receipt, /lab::Base::ALL/);
  assert.match(receipt, /lab::OWNER/);
}
for (const [args, parameter, code] of [
  [{...request,from:'datasets/start'},'from','route-invalid-symbol'],
  [{...request,to:'lab::missing'},'to','route-unknown-dataset'],
  [{...request,via:['lab::waypoint','datasets/end']},'via[1]','route-invalid-symbol'],
  [{...request,via:'lab::end'},'via','route-invalid-arguments'],
] as const) {
  await assert.rejects(routesByDatasetSymbol(routeGraph,args,inspectRoutes),error =>
    isRouteInputError(error) && error.parameter === parameter && error.code === code);
  const result = await tool.execute(args as never, exec);
  const receipt = JSON.stringify(tool.output.render(args as never, result as never));
  assert.ok(receipt.includes(code) && receipt.includes(parameter), receipt);
}
const inspectionError = new Error('inspection failure');
await assert.rejects(routesByDatasetSymbol(routeGraph,request,async () => { throw inspectionError; }),
  error => error === inspectionError);
const failingTool = guidedTools([], knowledge, new Map(), async () => { throw inspectionError; })
  .find(t => t.name === 'dari_kg_routes')!;
await assert.rejects(failingTool.execute(request as never, exec), error => error === inspectionError);
