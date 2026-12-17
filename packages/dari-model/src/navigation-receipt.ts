import {matchCount,referenceLines} from './reference-contracts.ts';
import type {RenderBlock} from './host.ts';
import type {searchPoints,routePoints} from './point-navigation.ts';
import {semanticId} from './semantic-id.ts';
const line=(s:string)=>s.replace(/[\r\n]+/g,' ');
export function renderSearch(_args:unknown,value:{data:ReturnType<typeof searchPoints>}):RenderBlock[]{
  const sections=value.data.results.map(result=>{
    const lines=[`# ${line(result.q)}`,''];
    const groups=new Map<string,typeof result.items>();
    for(const item of result.items){const parent=item.id.slice(0,item.id.lastIndexOf('/'));const group=groups.get(parent)??[];group.push(item);groups.set(parent,group);}
    for(const [parent,items] of groups){
      lines.push(`## ${parent}`,'');
      for(const item of items){const name=item.id.slice(item.id.lastIndexOf('/')+1),root=['datasets','entities','types'].includes(parent);
        lines.push(`- ${name}${root?(item.doc?': '+item.doc:''):': '+(item.type??'未声明类型')+(item.doc?' — '+item.doc:'')}`);
      }
      lines.push('');
    }
    if(!result.items.length)lines.push('✗ 无命中');
    if(result.truncated)lines.push('结果已截断；请缩小范围或细化 q');
    return lines.join('\n').trim();
  });
  return [{type:'text',text:sections.join('\n\n')}];
}
const ref=(v:unknown):string=>{
  if(typeof v==='string'){try{return semanticId(v);}catch{return JSON.stringify(v);}}
  return JSON.stringify(v);
};
function keyText(value:any):string{
  if(value?.op==='eq'&&Object.hasOwn(value,'from')&&Object.hasOwn(value,'to'))return `${ref(value.from)} = ${ref(value.to)}`;
  return JSON.stringify(value);
}
export function renderRoutes(_args:unknown,value:
  | {data:ReturnType<typeof routePoints>;labels?:Record<string,string>}
  | {error: Pick<import('./dataset-routes.ts').RouteInputError, 'code' | 'parameter' | 'message'>}
):RenderBlock[]{
  if ('error' in value) return [{type:'text', text:`[${value.error.code}] ${value.error.message}`}];
  const label=(id:string)=>value.labels?.[id]??id;
  const r=value.data,lines=[`## ${label(r.from)} → ${label(r.to)}`,''];
  for(const ref of r.references??[])lines.push(...referenceLines(ref),'');
  if(r.via.length)lines.push(`必经节点（依次）：${r.via.map(label).join(' → ')}`,'');
  for(const path of r.compositions??[]){
    lines.push('- 组合关系 `'+path.symbol+'`。'+path.description+' 仅用于按目标分组后去重统计来源，详见 info。','');
  }
  for(let i=0;i<r.paths.length;i++){
    const p=r.paths[i];if(r.paths.length>1)lines.push(`### 路径 ${i+1}`,'');
    if(r.from!==p.nodes[0]&&!p.filters?.some(filter=>filter.endpoint==='from'))lines.push(`起点承载：${label(r.from)} in ${label(p.nodes[0])}`,'');
    if(!p.edges.length)lines.push(`- 同一数据集：${label(p.nodes[0])}（无需跨表连接）`);
    p.edges.forEach((edge,j)=>{
      const forward=edge.from===p.nodes[j],card=edge.cardinality;
      const cardinality=card?`${card[forward?'from':'to']}→${card[forward?'to':'from']}，沿路径每行匹配${matchCount(card[forward?'to':'from'])}对端记录`:'未声明';
      const published=label(edge.relation)!==edge.relation||edge.relation.includes('::');
      lines.push(`- ${label(p.nodes[j])} ${forward?'--[':'<--['}${label(edge.relation)}${forward?']-->':']--'} ${label(p.nodes[j+1])} · ${cardinality}${published?'':' · key: '+keyText(edge.key)}`);
      if(edge.guard!==null)lines.push(published?'  关系带有模型限定条件。':`  guard: ${JSON.stringify(edge.guard)}`);
      if(!published&&(edge.from_role||edge.to_role))lines.push(`  roles: ${edge.from_role??'未声明'} → ${edge.to_role??'未声明'}`);
    });
    if(r.to!==p.nodes.at(-1)&&!p.filters?.some(filter=>filter.endpoint==='to'))lines.push('',`终点承载：${label(r.to)} in ${label(p.nodes.at(-1)!)}`);
    for(const {endpoint,predicate} of p.filters??[]){
      const dataset=endpoint==='from'?p.nodes[0]:p.nodes.at(-1)!;
      const requested=endpoint==='from'?r.from:r.to;
      lines.push(`  ${label(requested)} 的父数据集为 ${label(dataset)}。在该数据集节点应用 \`${predicate.member} == ${predicate.equals}\`。`);
    }
    lines.push('');
  }
  if(r.status==='search_incomplete')lines.push('达到搜索预算，路径搜索未完成。可缩小范围后重试。');
  else if(!r.paths.length)lines.push('✗ 未找到满足约束的关系路径');
  else if(r.truncated)lines.push('路径超过返回上限，最多展示 20 条');
  return [{type:'text',text:lines.join('\n').trim()}];
}
