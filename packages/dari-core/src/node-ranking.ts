import {datasetKeys} from './dataset.ts';
import {Fault,type Node} from './syntax.ts';
import {findDataset,type ModelCheckPort} from './model.ts';

// Materialize the needed members inside the remote plan. The ranking must
// run before later joins, even when a join filters or multiplies the rows.
export function lowerNodeRanking(query:Node,model:ModelCheckPort):Node {
 if(query.input||query.start.k!=='ref')return query;
 const steps:Node[]=query.steps;
 const index=steps.findIndex(s=>['top_per','truncate_per','project','group_by'].includes(s.name));
 const rank=steps[index];
 if(!rank||!['top_per','truncate_per'].includes(rank.name))return query;
 const counted=rank.name==='truncate_per';
 const prefix=steps.slice(0,index);
 const bindings=new Map<string,Node>(query.bindings.map((b:Node)=>[b.name,b]));
 const active=new Set<string>([query.start.path[0]]);
 for(const step of prefix)if(step.name==='connect'||step.name==='exists')
  for(const ref of step.args.slice(1,3))active.add(ref.path[0]);
 const project=(fields:Node[]):Node=>({...rank,name:'project',args:[{k:'object',at:rank.at,fields}]});
 const output=(v:Node,key:string):Node=>({...v,k:'ref',path:['out',key]});
 const columnSet=(tag:string)=>{
  const fields=new Map<string,Node>();
  function add(v:Node):Node{
   const id=v.path.join('.');
   let field=fields.get(id);
   if(!field){
    field={k:'field',name:tag+fields.size,value:v,at:v.at,end:v.end};
    fields.set(id,field);
    projection.args[0].fields.push(field);
   }
   return output(v,field.name);
  }
  const projection=project([]);
  return {add,projection};
 };
 const inputs=columnSet('rank_input_');
 const sources=new Map([...active].map(name=>[name,inputs]));
 let groupedSource:string|undefined;
 function rewrite(v:Node):Node{
  if(v.k==='ref'&&v.path.length===2){
   const source=v.path[0]==='out'?groupedSource:v.path[0];
   const set=source&&sources.get(source);
   if(set)return set.add({...v,path:[source,v.path[1]]});
  }
  if(v.k==='object')return {...v,fields:v.fields.map((f:Node)=>({...f,value:rewrite(f.value)}))};
  if(v.k==='call')return {...v,args:v.args.map(rewrite)};
  if(v.k==='binary')return {...v,left:rewrite(v.left),right:rewrite(v.right)};
  if(v.k==='unary')return {...v,value:rewrite(v.value)};
  if(v.k==='array')return {...v,items:v.items.map(rewrite)};
  return v;
 }
 let ranked=rewrite(rank);
 const partition=rank.args[0];
 if(partition?.k==='ref'&&partition.path.length===1&&active.has(partition.path[0])){
  const name=partition.path[0];
  const symbol=bindings.get(name)?.value.args[0].path[0];
  const union=model.abstractDatasetUnions?.get(symbol);
  const keys=datasetKeys(union)??findDataset(model,symbol)?.identityKeys;
  if(!keys?.length)throw new Fault(rank.name+' requires a published subject or identity. Specify partition columns explicitly',partition.at);
  const fields=keys.map(key=>({k:'field',name:key,at:partition.at,value:{...partition,path:[name,key]}}));
  ranked.args[0]=rewrite({k:'object',fields,at:partition.at});
 }
 const leaf=():Node=>({...query,bindings:[...active].map(name=>bindings.get(name)),steps:[...prefix,inputs.projection]});
 let plan:Node={...query,bindings:[],input:{kind:'regroup',inputs:[leaf()]},steps:[ranked]};
 let projected=false;
 for(let i=index+1;i<steps.length;i++){
  const step=steps[i];
  if(projected){plan.steps.push(step);continue;}
  if(step.name==='connect'){
   if(counted)throw new Fault('connect may change the rows counted by truncate_per. Use top_per before connect',step.at);
   const [,a,b]=step.args;
   const [anchor,peer]=sources.has(a.path[0])?[a,b]:[b,a];
   const name=anchor.path[0],other=peer.path[0];
   const binding=bindings.get(name);
   const dataset=binding&&findDataset(model,binding.value.args[0].path[0]);
   if(!dataset?.grainKeys?.length||!sources.has(name)||sources.has(other))
    throw new Fault('After top_per, connect requires one ranked endpoint with a published row key and one new node',step.at);
   const right=columnSet('rank_peer_'+sources.size+'_');
   const keys=dataset.grainKeys.map((key:string)=>{
    const ref={...anchor,path:[name,key]};
    return {left:sources.get(name)!.add(ref).path[1],right:right.add(ref).path[1]};
   });
   sources.set(other,right);
   const rel=step.args[0],symbol=rel.args?.[0]??rel;
   const relation=model.relations?.[symbol.path?.[0]];
   const cardinality=anchor===a?relation?.toCardinality:relation?.fromCardinality;
   const many=cardinality==='Many0'||cardinality==='Many1';
   if((cardinality==='Many0'||cardinality==='Optional')&&rel===symbol)
    throw new Fault('Connection may have no match; choose allow_none or deny_none',rel.at);
   // Build a detail branch at the finer grain. Preserve unmatched ranked
   // rows at the outer join, never by inserting a nullable join key.
   const required={...symbol,k:'call',name:'deny_none',args:[symbol]};
   const edge={...step,args:[required,a,b]};
   const branch={...query,start:many?peer:anchor,bindings:[binding,bindings.get(other)],steps:[edge,right.projection]};
   const join={...step,name:'identity_join',mode:rel.name==='allow_none'?'expand_optional':'expand',keys};
   plan={...query,bindings:[],input:{kind:'identity_join',inputs:[plan,branch]},steps:[join]};
   // A matched endpoint can supply an aligned row along with the anchor key.
   // Project away the join keys only after expanding the ranked rows.
   const alignment=steps[i+1];
   const outputStep=steps[i+2];
   if(alignment?.unionAlignment&&alignment.current?.path[0]===other&&outputStep?.name==='project'){
    if(rel.name==='allow_none')throw new Fault('Union alignment requires a matched endpoint; the selected node can be absent',alignment.at);
    const fields=outputStep.args[0].fields.map((field:Node)=>{
     if(field.value.k!=='ref'||field.value.path.length!==2)
      throw new Fault('Expected a common member of the aligned endpoint',field.value.at);
     return {...field,value:right.add(field.value)};
    });
    branch.steps.splice(1,0,alignment);
    plan.steps.push({...outputStep,args:[{...outputStep.args[0],fields}]});
    projected=true;
    i+=2;
   }
   continue;
  }
  if(step.unionAlignment)throw new Fault('union_all! requires a proven aligned row after ranking',step.at);
  const next=rewrite(step);
  const key=step.args[0];
  if(step.name==='group_by')groupedSource=undefined;
  if(['group_by','top_per','wide_per','truncate_per'].includes(step.name)&&key?.k==='ref'&&key.path.length===1&&sources.has(key.path[0])){
   const name=key.path[0];
   if(step.name==='group_by')groupedSource=name;
   const symbol=bindings.get(name)?.value.args[0].path[0];
   const keys=datasetKeys(model.abstractDatasetUnions?.get(symbol))??findDataset(model,symbol)?.identityKeys;
   if(!keys?.length)throw new Fault(step.name+' requires a published subject or identity. Specify key columns explicitly',key.at);
   next.args[0]={...key,path:['out'],identityScope:keys.map(column=>sources.get(name)!.add({...key,path:[name,column]}).path[1])};
  }
  if(step.name==='project'){
   projected=true;
   if(counted&&next.args[0]?.k==='object'){
    for(const name of ['partition_total_count','partition_fetched_count']){
     next.args[0].fields.push({k:'field',name,at:step.at,value:output({k:'ref',at:step.at},name)});
    }
   }
  }
  plan.steps.push(next);
 }
 if(!projected)throw new Fault(rank.name+' on model nodes requires a following project',rank.at);
 return plan;
}
