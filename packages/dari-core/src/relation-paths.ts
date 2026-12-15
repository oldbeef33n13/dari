import type {ModelCheckPort} from './model.ts';
import {Fault,type Node} from './syntax.ts';

// Every path has the same source and endpoint. Only the common outer
// aggregation consumes their combined rows; the backend proves root identity.
export function expandRelationPaths(query:Node,model:ModelCheckPort):Node {
  if(query.input?.kind!=='regroup'||query.steps[0]?.name!=='group_by')return query;
  const [branch]=query.input.inputs;
  for(const [index,step] of branch.steps.entries()){
    if(step.name!=='connect')continue;
    const [policy,root,peer]=step.args;
    if(policy?.name!=='deny_none'||policy.args.length!==1||step.args.length!==3)continue;
    const [symbol]=policy.args;
    if(symbol.k!=='ref'||root.k!=='ref'||peer.k!=='ref')continue;
    const relation=model.relations?.[symbol.path?.[0]];
    if(!relation?.paths)continue;
    if(symbol.path.length!==1||root.path?.length!==1||root.path[0]!==branch.start.path?.[0]||peer.path?.length!==1)
      throw new Fault('Multi-path relation requires the source as the query root',step.at);
    const branches=relation.paths.map(([left,right])=>{
      const first=model.relations?.[left], second=model.relations?.[right];
      const dataset=Object.values(model.datasets).find(d=>d.id===first?.to);
      if(!first||!second||!dataset||first.from!==relation.from||second.to!==relation.to||first.to!==second.from)
        throw new Fault('Invalid model relationship path for '+relation.symbol,symbol.at);
      const name='@path_'+index;
      const ref=(key:string)=>({k:'ref',path:[key],at:symbol.at,end:symbol.end});
      const binding={name,value:{k:'call',name:'from',args:[ref(dataset.symbol)],at:symbol.at},at:symbol.at};
      const connect=(key:string,from:Node,to:Node)=>({...step,args:[{...policy,args:[ref(key)]},from,to]});
      const steps=[...branch.steps];
      steps.splice(index,1,connect(left,root,ref(name)),connect(right,ref(name),peer));
      return {...branch,bindings:[...branch.bindings,binding],steps};
    });
    return {...query,input:{kind:branches.length===1?'regroup':'union_all',inputs:branches}};
  }
  return query;
}
