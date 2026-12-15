import {provesGrain} from './grain-proof.ts';
import {check,present} from '@local/dari-core';
import type {createIntegration} from './dari-integration.ts';

type Backend=Awaited<ReturnType<typeof createIntegration>>;
type Declaration={dataset:string;role:'scope'|'site'|'owner'|'part';label:string};
type Node=Declaration&{symbol:string;key:string;type:string};
export type Relation={id:string;symbol:string;from:string;to:string;fromCardinality:string;toCardinality:string;
  fromIdentityDeterminesJoin:boolean;toIdentityDeterminesJoin:boolean};
type Step={origin:string;target:string;reverse:boolean;edge:Relation};
type Graph={nodes:Map<string,Node>;scope:Node;site:Node;edges:Relation[]};
const graphs=new WeakMap<Backend,Graph>();
const symbol=/^[A-Za-z_]\w*(::[A-Za-z_]\w*)+$/;
const member=/^[A-Za-z_]\w*$/;
const single=(v:string)=>v==='Optional'||v==='One';
function unique<T>(values:T[]){
  if(values.length!==1)throw Error('关系或身份不唯一');
  return values[0];
}
function graph(b:Backend){
  const cached=graphs.get(b);
  if(cached)return cached;
  const declared:Declaration[]=b.observation('inventory',{});
  if(!Array.isArray(declared))throw Error('模型没有发布台账');
  const nodes=new Map<string,Node>(),relations=new Map<string,Relation>();
  const tables=Object.values(b.checker.datasets);
  for(const d of declared){
    const table=tables.find(t=>t.id===d.dataset);
    if(!table||!symbol.test(table.symbol)||table.identityKeys?.length!==1||
       table.grainKeys?.length!==1||table.identityKeys[0]!==table.grainKeys[0]||
       !d.label?.trim()||/[\p{Cc}\p{Cf}]/u.test(d.label))continue;
    const key=table.identityKeys[0],type=table.members[key]?.type;
    if(!member.test(key)||!type?.modelLogical||type.kind!=='nominal'||!type.displayName||!symbol.test(type.displayName))continue;
    if(nodes.has(d.dataset))throw Error('台账重复发布');
    nodes.set(d.dataset,{...d,symbol:table.symbol,key,type:type.displayName});
    const facts=b.observation('discover',{dataset:d.dataset,metric:'',recipe:'',weight:'',policy:'',steps:[],expected:[],trace:false});
    for(const edge of facts.relations as Relation[]){
      if(!symbol.test(edge.symbol))continue;
      const prior=relations.get(edge.symbol);
      if(prior&&JSON.stringify(prior)!==JSON.stringify(edge))throw Error('关系声明冲突');
      relations.set(edge.symbol,edge);
    }
  }
  const one=(role:string)=>unique([...nodes.values()].filter(n=>n.role===role));
  const result={nodes,scope:one('scope'),site:one('site'),edges:[...relations.values()]};
  graphs.set(b,result);
  return result;
}

// Traversal direction is independent of the endpoint order required by connect.
function outgoing(edges:Relation[],origin:string):Step[]{
  const result:Step[]=[];
  for(const edge of edges){
    if(edge.from===origin&&edge.fromIdentityDeterminesJoin&&single(edge.toCardinality))
      result.push({edge,origin,target:edge.to,reverse:false});
    if(edge.to===origin&&edge.toIdentityDeterminesJoin&&single(edge.fromCardinality))
      result.push({edge,origin,target:edge.from,reverse:true});
  }
  return result;
}

export function ownershipPath(edges:Relation[],part:string,owner:string,parts:Set<string>){
  let level:{node:string;path:Step[]}[]=[{node:part,path:[]}];
  const visited=new Set<string>();
  while(level.length){
    const next:typeof level=[];
    for(const {node,path} of level){
      if(visited.has(node))continue;
      for(const step of outgoing(edges,node)){
        if(step.target!==owner&&!parts.has(step.target)||visited.has(step.target))continue;
        next.push({node:step.target,path:[...path,step]});
        if(next.length>512)throw Error('候选路径过多');
      }
    }
    const found=next.filter(p=>p.node===owner);
    if(found.length)return unique(found).path;
    for(const entry of level)visited.add(entry.node);
    level=next;
  }
  throw Error('未证明单值归属');
}
function direct(g:Graph,from:Node,to:Node){
  return unique(outgoing(g.edges,from.dataset).filter(e=>e.target===to.dataset));
}
function connect(step:Step,a:string,b:string){
  return '|> connect(deny_none('+step.edge.symbol+'),'+(step.reverse?b+','+a:a+','+b)+')';
}

// Emit distinct identity pairs only. No measure is aggregated on an expanded join.
function query(g:Graph,root:Node,path:Step[],tenant:string,projection:Record<string,string>){
  if(typeof tenant!=='string'||!/^[-\w.]+$/.test(tenant))throw Error('租户无效');
  const nodes=[root,...path.map(s=>g.nodes.get(s.target)!)];
  const definitions:string[]=[],links:string[]=[],filters:string[]=[];
  for(const [i,n] of nodes.entries()){
    const a='node'+i,t='scope'+i;
    definitions.push('let '+a+'=from('+n.symbol+'); let '+t+'=from('+g.scope.symbol+');');
    if(i)links.push(connect(path[i-1],'node'+(i-1),a));
    links.push(connect(direct(g,n,g.scope),a,t));
    filters.push(t+'.'+g.scope.key+'=='+g.scope.type+'("'+tenant+'")');
  }
  const keys=Object.keys(projection);
  return 'query_remote! { '+definitions.join('\n')+'\nlet scoped=node0 '+links.join('\n')+
    '\n |> filter('+filters.join(' && ')+');\nlet grouped=scoped |> group_by({'+
    Object.entries(projection).map(([k,v])=>k+':'+v).join(',')+'});\nlet rows=grouped |> project({'+
    keys.map(k=>k+':grouped.'+k).join(',')+'});\nrows |> order_by('+keys.map(k=>'asc(rows.'+k+')').join(',')+') |> truncate(110) }';
}

export function bindInventory(b:Backend,ownerId:string,partId:string,tenant:string){
  const g=graph(b),owner=g.nodes.get(ownerId),part=g.nodes.get(partId);
  if(owner?.role!=='owner'||part?.role!=='part')throw Error('台账角色不匹配');
  const parts=new Set([...g.nodes.values()].filter(n=>n.role==='part').map(n=>n.dataset));
  const path=ownershipPath(g.edges,partId,ownerId,parts);
  const site=direct(g,owner,g.site);
  const devices=query(g,owner,[site],tenant,{site:'node1.'+g.site.key,device:'node0.'+owner.key});
  const inventory=query(g,owner,[],tenant,{device:'node0.'+owner.key});
  const children=(sampleKey?:string)=>query(g,part,path,tenant,{part:'node0.'+part.key,
    device:'node'+path.length+'.'+owner.key,...(sampleKey&&sampleKey!==part.key&&{sample:'node0.'+sampleKey})});
  return {owner,part,path,site,devices,inventory,children};
}

// A sample can reference an alternate identity. Map through a published nominal
// member of its target, never by equality of unrelated encoded strings.
export function sampleKey(b:Backend,dataset:string,target:Node){
  const g=graph(b);
  const step=unique(outgoing(g.edges,dataset).filter(e=>e.target===target.dataset));
  const tables=Object.values(b.checker.datasets);
  const source=unique(tables.filter(t=>t.id===dataset)),dest=unique(tables.filter(t=>t.id===target.dataset));
  const ref=source.members[unique([...(source.identityKeys??[])])]?.type.modelLogical;
  if(!ref?.startsWith('Reference(types/'))throw Error('缺少采样身份引用类型');
  if(ref==='Reference('+dest.members[target.key].type.modelLogical+')')return {key:target.key,step};
  const key=unique(Object.keys(dest.members).filter(k=>member.test(k)&&
    ref==='Reference('+present(dest.members[k].type).modelLogical+')'));
  return {key,step};
}

export function inventoryDirectory(b:Backend){
  let g:Graph;
  try{g=graph(b);}catch{return [];}
  const nodes=[...g.nodes.values()];
  const paths=[];
  for(const owner of nodes.filter(n=>n.role==='owner'))for(const part of nodes.filter(n=>n.role==='part')){
    try{
      const plan=bindInventory(b,owner.dataset,part.dataset,'probe');
      for(const [query,keys] of [[plan.devices,'site,device'],[plan.children(),'part,device']]){
        const source='data result='+query+'; answer tree! { Answer [Table(data=result)] };';
        const r=check(source,b.checker,b.options).bindings.get('result')?.result;
        if(r?.maxRows!==110||!provesGrain(r,keys.split(','),[keys==='site,device'?'device':'part']))throw Error('台账键未证明');
      }
      paths.push({subject:owner.label,part:part.label,ownerId:owner.dataset,partId:part.dataset,
        route:plan.path.map(s=>({symbol:s.edge.symbol,reverse:s.reverse}))});
    }catch{continue;}
  }
  return paths;
}
