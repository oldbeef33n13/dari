import {validateTraits} from './union-traits.ts';
import {Fault,type Node} from './syntax.ts';
import {findDataset,type ModelCheckPort as ModelPort,type DatasetSymbol,type RelationSymbol} from './model.ts';

export function relationForEndpoints(model:ModelPort, relation:RelationSymbol, from:string, to:string):RelationSymbol|undefined {
 if(relation.from===from&&relation.to===to)return relation;
 const inherited=model.inheritedRelations?.find(candidate=>
  candidate.inherited_from===relation.symbol&&candidate.from===from&&candidate.to===to);
 return inherited&&{...inherited,symbol:relation.symbol,wireSymbol:inherited.symbol};
}

function publicEndpoints(model:ModelPort,symbol:string,currentId?:string){
 const defaults=[...model.abstractDatasetUnions?.values()??[]].filter(candidate=>candidate.all&&candidate.members);
 return defaults.flatMap(candidate=>candidate.relations?.flatMap(edge=>{
  if(edge.symbol!==symbol)return [];
  const member=edge.members.find(item=>item.dataset===currentId&&item.relation);
  return edge.peer===currentId||member?[{candidate,edge,member}]:[];
 })??[]);
}

// Resolve a public edge before the concrete relation checks, including nested exists.
export function resolvePublicEndpoints(query:Node,model:ModelPort):Node {
 const datasets=new Map<string,string>();
 for(const binding of query.bindings){
  const source=binding.value.args?.[0]?.path?.[0];
  const dataset=source&&findDataset(model,source);
  if(dataset)datasets.set(binding.name,dataset.id);
 }
 const steps=query.steps.map((step:Node)=>{
  if(!['connect','exists'].includes(step.name))return step;
  const [arg,from,to,...args]=step.args;
  const symbol=arg?.k==='call'&&['deny_none','allow_none'].includes(arg.name)?arg.args[0]:arg;
  if(symbol?.k!=='ref'||symbol.path.length!==1||model.relations?.[symbol.path[0]])return step;
  const left=datasets.get(from?.path?.[0]),right=datasets.get(to?.path?.[0]);
  if(!left||!right)return step;
  const matches=publicEndpoints(model,symbol.path[0],left).filter(({edge,member})=>member&&edge.peer===right);
  if(matches.length!==1)return step;
  const member=matches[0].member!;
  const concrete={...symbol,path:[member.relation]};
  const policy=arg===symbol?concrete:{...arg,args:[concrete,...arg.args.slice(1)]};
  const parentFrom=member.reversed&&step.parentFrom!==undefined?!step.parentFrom:step.parentFrom;
  return {...step,parentFrom,args:[policy,...(member.reversed?[to,from]:[from,to]),...args]};
 });
 return {...query,steps};
}

export function virtualEndpointSuggestion(model:ModelPort,relation:RelationSymbol,dataset:DatasetSymbol,endpoint?:string):string|undefined {
 const subset=model.virtualSubDatasets?.get(dataset.id);
 if(!subset||(endpoint?subset.parent!==endpoint:![relation.from,relation.to].includes(subset.parent)))return;
 const parent=Object.values(model.datasets).find(candidate=>candidate.id===subset.parent);
 if(!parent)return;
 const {member,equals}=subset.predicate;
 return '将 '+dataset.symbol+' 改为其父数据集 '+parent.symbol+' 以匹配关系端点。'
  +'要保留原子集口径，请在父数据集节点上加筛选 '+member+' == '+equals+'，并显式处理可空谓词。';
}

// Postfix bindings name nodes, while the expression continues to carry a plan.
// Lower to the same explicit endpoints consumed by the model proof ABI.
export function lowerNodeBindings(block:Node,model?:ModelPort):Node {
 if(block.k!=='query')return block;
 function unionSource(node:Node):Node {
  if(node.k==='call'&&['from_union!','union_all!'].includes(node.name)){
   const [target,selection]=node.args;
   const unions=[...model?.abstractDatasetUnions?.values()??[]]
    .filter(union=>union.rowType===target.path[0]&&union.members);
   if(node.name==='union_all!'){
    validateTraits(target,unions);
    return node;
   }
   const primary=unions.find(union=>union.all)??unions[0];
   if(!primary){
    const collection=[...model?.abstractDatasetUnions?.values()??[]].find(u=>(u.all??u.id)===target.path[0]);
    const message=collection?.rowType?'from_union! expects row type '+collection.rowType+' as its first argument; '+target.path[0]+' selects members':
     'No Dataset member contract for '+target.path[0];
    throw new Fault(message,target.at,{end:target.end});
   }
   validateTraits(target,unions);
   const named=selection.k==='ref'&&selection.path.length===1
    ?unions.find(u=>(u.all??u.id)===selection.path[0]):undefined;
   if(named)return {...node,name:'from',unionSource:true,args:[{...target,path:[named.id],scope:selection}]};
   if(selection.k!=='array'||!selection.items.length)
    throw new Fault('Use a nonempty static Dataset list or '+unions.map(u=>u.all??u.id).join(', '),selection.at,{end:selection.end});
   const ids=selection.items.map((item:Node)=>item.k==='ref'&&model?findDataset(model,item.path[0])?.id:undefined);
   const scope=unions.find(u=>ids.every((id:string|undefined)=>id&&u.datasets.includes(id)))??primary;
   return {...node,name:'from',unionSource:true,args:[{...target,path:[scope.id],scope:selection},...selection.items]};
  }
  return Object.fromEntries(Object.entries(node).map(([key,value])=>[key,
   Array.isArray(value)?value.map(item=>item&&typeof item==='object'&&'k'in item?unionSource(item):item):
    value&&typeof value==='object'&&'k'in value?unionSource(value as Node):value])) as Node;
 }
 block=unionSource(block);
 const contains=(n:Node):boolean=>n.k==='alias'||Object.values(n).some(v=>Array.isArray(v)?v.some(x=>x&&typeof x==='object'&&'k'in x&&contains(x)):v&&typeof v==='object'&&'k'in v&&contains(v as Node));
 if(!contains(block))return block;
 const fail=(n:Node,message:string):never=>{throw new Fault(message,n.at);};
 const names=new Set(block.bindings.map((b:Node)=>b.name)),nodes:Node[]=[],datasets=new Map<string,DatasetSymbol>(),currents=new Map<string,string>();
 let next=0;
 const ref=(name:string,at:number):Node=>({k:'ref',path:[name],at});
 function add(name:string,dataset:DatasetSymbol,at:number,binding?:Node,source?:Node){
  if(name==='out'||names.has(name))fail(block,'Duplicate or reserved node binding '+name);
  names.add(name);datasets.set(name,dataset);currents.set(name,name);
  nodes.push({k:'let',name,nameAt:binding?.nameAt,displayName:binding?.displayName,value:source??{k:'call',name:'from',args:[ref(dataset.symbol,at)],at},at});
 }
 function dataset(call:Node):DatasetSymbol{
  const arg=call.args[0];
  const union=arg?.k==='ref'&&arg.path.length===1?model?.abstractDatasetUnions?.get(arg.path[0]):undefined;
  if(union?.members)return {id:union.id,symbol:union.id,kind:'dataset',members:{}};
  if(call.args.length!==1||arg.k!=='ref'||arg.path.length!==1||!model)return fail(call,'from requires a published Dataset symbol');
  return findDataset(model,arg.path[0])??fail(call,'from requires a published Dataset symbol');
 }
 function chain(start:Node,steps:Node[]){
  const bound=start.k==='alias'?start:undefined,first=bound?.value??start;
  let current:string,root:Node;
  if(first.k==='call'&&first.name==='from'){
   current=bound?.name??'__node_'+next++;
   const source=dataset(first);
   add(current,source,first.at,bound,model?.abstractDatasetUnions?.has(source.id)?first:undefined);
   root=ref(current,first.at);
  }else if(first.k==='ref'&&first.path.length===1&&currents.has(first.path[0])){
   root=bound??first;current=currents.get(first.path[0])!;
  }else {
   root=bound??first;current='';
  }
  if(bound&&current)currents.set(bound.name,current);
  const result:Node[]=[];
  for(const wrapped of steps){
   const binding=wrapped.k==='alias'?wrapped:undefined,step=binding?.value??wrapped;
   if(step.k!=='call')fail(step,'Expected a plan operation');
   if(step.name!=='connect'){
    result.push(wrapped);if(step.name==='project')current='';
    if(binding&&current)currents.set(binding.name,current);
    continue;
   }
   if(step.args.length===3){
    if(step.args.slice(1).some((n:Node)=>n.k!=='ref'||n.path.length!==1||!datasets.has(currents.get(n.path[0])??n.path[0])))fail(step,'connect(Relation, from_node, to_node) requires two declared model nodes');
    const endpoints=step.args.slice(1).map((n:Node)=>currents.get(n.path[0])??n.path[0]);
    result.push(wrapped);current=endpoints[0]===current?endpoints[1]:endpoints[0];
    if(binding)currents.set(binding.name,current);continue;
   }
   if(step.args.length!==1)fail(step,'Use connect(Relation).as!(peer), or connect(Relation, from_node, to_node) with declared endpoints');
   let policy=step.args[0];
   const symbol=policy.k==='call'&&['allow_none','deny_none'].includes(policy.name)?policy.args[0]:policy;
   if(!symbol)fail(policy,'Missing Relation symbol');
   const union=model?.abstractDatasetUnions?.get(datasets.get(current)?.id??'');
   const unionRelation=union?.relations?.find(relation=>relation.symbol===symbol.path?.[0]);
   if(unionRelation){
    const dataset=Object.values(model!.datasets).find(candidate=>candidate.id===unionRelation.peer);
    if(!dataset)return fail(step,'Relation peer must resolve to a published Dataset');
    const peer=binding?.name??'__node_'+next++;
    add(peer,dataset,step.at,binding);
    result.push({...step,args:[policy,ref(current,step.at),ref(peer,step.at)]});
    current=peer;
    continue;
   }
   let relation=symbol.k==='ref'&&symbol.path.length===1?model?.relations?.[symbol.path[0]]:undefined;
   if(!relation&&model&&symbol.k==='ref'&&symbol.path.length===1){
    const currentId=datasets.get(current)?.id;
    const matches=publicEndpoints(model,symbol.path[0],currentId);
    if(matches.length>1)fail(symbol,'Ambiguous relation endpoint; declare both nodes explicitly');
    if(matches.length){
     const {candidate,edge,member}=matches[0];
     if(edge.peer===currentId){
      if(member)fail(symbol,'Ambiguous relation direction; declare both nodes explicitly');
      const peer=binding?.name??'__node_'+next++;
      const source={k:'call',name:'from',unionSource:true,args:[ref(candidate.id,step.at)],at:step.at};
      add(peer,dataset(source),step.at,binding,source);
      result.push({...step,args:[policy,ref(peer,step.at),ref(current,step.at)]});
      current=peer;
      continue;
     }
     if(member?.relation){
      relation=model.relations?.[member.relation];
      const concrete={...symbol,path:[member.relation]};
      policy=policy===symbol?concrete:{...policy,args:[concrete,...policy.args.slice(1)]};
     }
    }
   }
   if(!relation)fail(step,'connect requires a published Relation symbol');
   const source=datasets.get(current);
   if(!source)fail(step,'connect requires a current model node before projection');
   if(relation!.from===relation!.to)fail(step,'Self Relation requires connect(Relation, from_node, to_node); declare each endpoint with from(Dataset), in the Relation’s published from/to order');
   const forward=relationForEndpoints(model!,relation!,source!.id,relation!.to)!==undefined;
   const reverse=relationForEndpoints(model!,relation!,relation!.from,source!.id)!==undefined;
   if (!forward && !reverse) {
    const publishedDatasets = Object.values(model!.datasets);
    const endpointSymbol = (id: string) => publishedDatasets.find(dataset => dataset.id === id)?.symbol ?? id;
    throw new Fault(
     `Relation does not connect the current Dataset ${source!.symbol}`,
     step.at,
     {
      code: 'relation-endpoint-mismatch',
      reason: `关系 ${relation!.symbol} 的端点为 ${endpointSymbol(relation!.from)} → ${endpointSymbol(relation!.to)}。`,
      suggestion: virtualEndpointSuggestion(model!,relation!,source!)??'单参数 connect 从管道当前节点继续。若要从当前计划中先前接入的节点分支，请声明所需节点，并按关系发布的端点顺序使用 connect(Relation, from_node, to_node)。',
     },
    );
   }
   const peerId=forward?relation!.to:relation!.from;
   const peers=Object.values(model!.datasets).filter(d=>d.id===peerId);
   if(peers.length!==1)fail(step,'Relation peer must resolve to exactly one published Dataset');
   const peer=binding?.name??'__node_'+next++;add(peer,peers[0],step.at,binding);
   const from=ref(forward?current:peer,step.at),to=ref(forward?peer:current,step.at);
   result.push({...step,args:[policy,from,to]});current=peer;
  }
  return {start:root,steps:result,current};
 }
 const bindings:Node[]=[];
 for(const binding of block.bindings){
  if(binding.value.k==='call'&&binding.value.name==='from'){
   datasets.set(binding.name,dataset(binding.value));currents.set(binding.name,binding.name);bindings.push(binding);continue;
  }
  const value=binding.value;
  const part=chain(value.k==='pipeline'?value.start:value,value.k==='pipeline'?value.steps:[]);
  currents.set(binding.name,part.current);
  bindings.push({...binding,value:part.steps.length?{k:'pipeline',start:part.start,steps:part.steps,at:value.at}:part.start});
 }
 const final=chain(block.start,block.steps);
 return {...block,bindings:[...nodes,...bindings],start:final.start,steps:final.steps};
}
