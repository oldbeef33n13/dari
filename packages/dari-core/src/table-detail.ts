import {scanSource} from './model.ts';
import type {IntentType,QueryExprType} from './model.ts';

// A joined row retains the identity of its root only when each edge adds
// one new node and has at most one match in the direction actually taken.
// Keep mandatory joins, nullable joins and every predicate exactly as checked.
function detailProjection(q:IntentType){
 if(q.source.kind!=='scan'||scanSource(q).pair||!scanSource(q).nodes[scanSource(q).root])return;
 const connected=new Set([scanSource(q).root]);
 for(const step of q.steps.slice(0,-1)){
  if(step.kind==='filter')continue;
  if(step.kind!=='connect')return;
  const {from,to,relation}=step;
  const forward=connected.has(from);
  if(forward===connected.has(to)||scanSource(q).nodes[from]?.dataset.id!==relation.from||scanSource(q).nodes[to]?.dataset.id!==relation.to)return;
  const cardinality=forward?relation.toCardinality:relation.fromCardinality;
  if(cardinality!=='One'&&cardinality!=='Optional')return;
  connected.add(forward?to:from);
 }
 const project=q.steps.at(-1);
 if(connected.size!==scanSource(q).nodes.length||project?.kind!=='project'||project.value.kind!=='record')return;
 for(const field of Object.values(project.value.fields)){
  const raw=field.kind==='call'&&field.name==='deny_none'&&field.args.length===1?field.args[0]:field;
  if((raw.kind!=='member'&&raw.kind!=='to_datetime_utc')||scanSource(q).nodes.length>1&&raw.member.kind!=='dimension'||
     !connected.has(raw.node)||scanSource(q).nodes[raw.node].dataset.id!==raw.member.owner)return;
 }
 return project.value.fields;
}

// Remote optional fallbacks (e.g. net.name |> or(server.name)) are lowered
// to a single projected branch with a scalar wrapper marked "regroup".
// Do not mistake an actual aggregate, earlier top, or union for that wrapper.
function scalarProjection(field:QueryExprType,source:Record<string,QueryExprType>):boolean{
 if(field.kind==='output')return Object.hasOwn(source,field.name);
 if(field.kind!=='call'||field.args.length!==2||!scalarProjection(field.args[0],source))return false;
 const fallback=field.args[1];
 return field.name==='or'?scalarProjection(fallback,source):
  field.name==='unwrap_or'&&(fallback.kind==='literal'||fallback.kind==='parameter');
}

export function tableDetail(q:IntentType){
 if(q.source.kind==='scan'?scanSource(q).pair:q.source.kind!=='regroup'||q.steps.length!==3)return;
 const take=q.steps.at(-1),order=q.steps.at(-2),project=q.steps.at(-3);
 if((take?.kind!=='take'&&take?.kind!=='viewport')||order?.kind!=='order_by'||!order.terms.length||
    project?.kind!=='project'||project.value.kind!=='record')return;
 const leaf=q.source.kind==='regroup'?q.source.inputs[0]:{...q,steps:q.steps.slice(0,-2)};
 const source=detailProjection(leaf);
 const fields=project.value.fields;
 if(!source||q.source.kind==='regroup'&&Object.values(fields).some(field=>!scalarProjection(field,source)))return;
 const origin=(expr:QueryExprType)=>q.source.kind==='regroup'&&expr?.kind==='output'?source[expr.name]:expr;
 return {leaf,source,fields,origin,order,take};
}
