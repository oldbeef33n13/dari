import {collectionCount,selectMembers} from './union-traits.ts';
import {relationForEndpoints} from './node-bindings.ts';
import {findDataset,type ModelCheckPort,type UnionTest} from './model.ts';
import type {Type} from './compiler.ts';
import {Fault,type Node} from './syntax.ts';

function projectInputs(visible:Set<string>,reserved=new Set<string>()){
  const inputs=new Map<string,Node>();
  const aliases=new Map<string,string>();
  const rewrite=(node:Node):Node=>{
   if(node.k==='ref'&&node.path.length===2&&visible.has(node.path[0])){
    const key=node.path.join('.');
    let alias=aliases.get(key);
    if(!alias){
     let index=inputs.size;
     do alias='input_'+index++; while(reserved.has(alias)||inputs.has(alias));
    }
    aliases.set(key,alias);
    inputs.set(alias,node);
    return {...node,path:['out',alias]};
   }
   if(node.k==='array')return {...node,items:node.items.map(rewrite)};
   if(node.k==='call')return {...node,args:node.args.map(rewrite)};
   if(node.k==='object')return {...node,fields:node.fields.map((field:Node)=>({...field,value:rewrite(field.value)}))};
   if(node.k==='binary')return {...node,left:rewrite(node.left),right:rewrite(node.right)};
   if(node.k==='unary')return {...node,value:rewrite(node.value)};
   return node;
  };
  return {inputs,rewrite};
}

function referencesAlias(node:Node,alias:string):boolean {
 if(node.k==='ref')return node.path[0]===alias;
 if(node.k==='binary')return referencesAlias(node.left,alias)||referencesAlias(node.right,alias);
 if(node.k==='unary'||node.k==='field')return referencesAlias(node.value,alias);
 return (node.fields??node.args??node.items??[]).some((child:Node)=>referencesAlias(child,alias));
}

function usesSlot(node:Node,slot:string):boolean{
 if(node.k==='exists_ref')return node.slot===slot;
 if(node.k==='binary')return usesSlot(node.left,slot)||usesSlot(node.right,slot);
 if(node.k==='unary')return usesSlot(node.value,slot);
 return node.k==='call'&&node.args.some((arg:Node)=>usesSlot(arg,slot));
}

function replaceTests(node:Node,tests:Map<string,Node>):Node{
 if(node.k==='exists_ref')return tests.get(node.slot)??node;
 if(node.k==='binary')return {...node,left:replaceTests(node.left,tests),right:replaceTests(node.right,tests)};
 if(node.k==='unary')return {...node,value:replaceTests(node.value,tests)};
 if(node.k==='call')return {...node,args:node.args.map((arg:Node)=>replaceTests(arg,tests))};
 return node;
}

// Align each collection independently, then join its rows on the shared
// bridge grain. Each further endpoint consumes the previous join output.
function joinThroughBridge(query:Node,model:ModelCheckPort,unions:Node[]):Node|undefined {
 const boundary=query.steps.findIndex((step:Node)=>step.name==='group_by'||step.name==='project');
 if(boundary<0)return;
 const prefix:Node[]=query.steps.slice(0,boundary);
 if(prefix.some(step=>!['filter','connect','exists'].includes(step.name)))return;
 // Cut at a shared, required bridge. Each component retains its own joins,
 // including optional descendants, with the original edge order and policies.
 const connections=prefix.filter(step=>step.name==='connect');
 const byBridge=new Map<string,Node[]>();
 for(const edge of connections){
  const [policy,endpoint,peer]=edge.args;
  if(policy.name!=='deny_none'||!unions.some(b=>b.name===endpoint.path[0]))continue;
  const name=peer.path[0];
  if(!byBridge.has(name))byBridge.set(name,[]);
  byBridge.get(name)!.push(edge);
 }
 const cut=[...byBridge].find(([,edges])=>edges.length>1);
 if(!cut)return;
 const [bridgeName,edges]=cut;
 const bridge=query.bindings.find((b:Node)=>b.name===bridgeName);
 const grain=bridge&&findDataset(model,bridge.value.args[0].path[0])?.grainKeys;
 if(!grain?.length)return;
 const endpoints=edges.map(edge=>unions.find(b=>b.name===edge.args[1].path[0])!);
 const owner=new Map(endpoints.map((endpoint,index)=>[endpoint.name,index]));
 if(owner.size!==edges.length)return;
 const remaining=prefix.filter(edge=>edge.name!=='filter'&&!edges.includes(edge));
 // An independent satellite of the bridge is evaluated once, on the first side.
 owner.set(bridgeName,0);
 while(remaining.length){
  const index=remaining.findIndex(edge=>edge.args.slice(1,3).some((arg:Node)=>owner.has(arg.path[0])));
  if(index<0)return;
  const [edge]=remaining.splice(index,1);
  const [a,b]=edge.args.slice(1,3).map((arg:Node)=>arg.path[0]);
  const branch=owner.get(a)??owner.get(b)!;
  if(owner.has(a)&&owner.has(b)&&owner.get(a)!==owner.get(b))return;
  owner.set(a,branch);
  owner.set(b,branch);
 }
 const {inputs,rewrite}=projectInputs(new Set(owner.keys()));
 const witnesses=prefix.filter(step=>step.name==='exists');
 const selections:Node[][]=edges.map(()=>[]);
 const filters:Node[]=[];
 for(const step of prefix){
  if(step.name!=='filter'){
   if(!edges.includes(step))selections[owner.get(step.args[1].path[0])!].push(step);
   continue;
  }
  const sides=new Set([...owner].filter(([name])=>referencesAlias(step,name)).map(([,index])=>index));
  for(const witness of witnesses){
   if(usesSlot(step,witness.slot))sides.add(owner.get(witness.args[1].path[0])!);
  }
  if(sides.size>1&&witnesses.some(w=>usesSlot(step,w.slot)))
   throw new Fault('存在性条件与其他分支的条件引用了不同的关联端点。',step.at);
  if(sides.size===1)selections[[...sides][0]].push(step);
  else filters.push(rewrite(step));
 }
 const result=query.steps.slice(boundary).map(rewrite);
 const leftKey=(index:number)=>'left_key_'+index;
 const rightKey=(branch:number,index:number)=>branch===1?'right_key_'+index:`right_${branch}_key_${index}`;
 const branches=edges.map((edge,index)=>{
  const endpoint=endpoints[index]!;
  const union=model.abstractDatasetUnions!.get(endpoint.value.args[0].path[0])!;
  if(!union.identityKeys?.length)throw new Fault('Joining two collections requires published endpoint identities',edge.at);
  const at=edge.at;
  const ref=(...path:string[])=>({k:'ref',path,at});
  const fields:Node[]=grain.map((key:string,i:number)=>({k:'field',name:index?rightKey(index,i):leftKey(i),value:ref(bridgeName,key),at}));
  for(const key of union.identityKeys)
   fields.push({k:'field',name:'endpoint_'+index+'_'+fields.length,value:ref(endpoint.name,key),at});
  for(const [name,value] of inputs){
   if(owner.get(value.path[0])===index)
    fields.push({k:'field',name,value,at});
  }
  const dimensions={k:'object',fields,at};
  const bindings=query.bindings.filter((b:Node)=>b===bridge||owner.get(b.name)===index);
  return {...query,start:ref(bridgeName),bindings,steps:[edge,...selections[index],
   {k:'call',name:'project',args:[dimensions],at}]};
 });
 const joined=branches.slice(1).reduce<Node>((input,branch,index)=>{
  const keys=grain.map((_:string,i:number)=>({left:leftKey(i),right:rightKey(index+1,i)}));
  const join={k:'call',name:'identity_join',mode:'expand',keys,args:[],at:edges[index+1].at};
  return {...query,bindings:[],input:{kind:'identity_join',inputs:[input,branch]},steps:[join]};
 },branches[0]);
 return {...joined,steps:[...joined.steps,...filters,...result]};
}

// A required match against a unique peer can be reduced to a semijoin
// when the peer only occurs in selection predicates. Keep all predicates
// in one scope so they must hold on the same witness.
function selectUniquePeer(query:Node,edge:Node,alias:string):Node|undefined {
 const predicates:Node[]=[],steps:Node[]=[];
 let index=0;
 for(const step of query.steps){
  if(step===edge){index=steps.length;continue;}
  if(!referencesAlias(step,alias)){steps.push(step);continue;}
  if(step.name!=='filter'||step.args.length!==1)return;
  predicates.push(step.args[0]);
 }
 if(!predicates.length)predicates.push({k:'literal',literal:'Bool',value:true,at:edge.at});
 const predicate=predicates.reduce((left,right)=>({k:'binary',left,right,op:'&&',at:left.at,end:right.end}));
 const [policy,from,to]=edge.args;
 const slot='selection_'+edge.at;

 steps.splice(index,0,{...edge,name:'exists',slot,args:[policy.args[0],from,to,predicate]},
  {k:'call',name:'filter',at:edge.at,args:[{k:'exists_ref',slot,at:edge.at}]});
 return {...query,start:to,steps};
}

export function lowerAbstractUnion(query:Node,model:ModelCheckPort,observe:(alias:string,type:Type)=>void):Node {
 const unions=query.bindings.filter((entry:Node)=>model.abstractDatasetUnions?.get(entry.value.args?.[0]?.path?.[0])?.members);
 const binding=unions[0];
 if(!binding)return query;
 const joined=joinThroughBridge(query,model,unions);
 if(joined)return joined;
 const [source,...selection]=binding.value.args as Node[];
 const union=model.abstractDatasetUnions!.get(source.path[0])!;
 const fail=(node:Node,message:string):never=>{throw new Fault(message,node.at,{code:'abstract-union'});};
 if(!binding.value.unionSource)fail(source,'Use from_union!('+union.rowType+', '+(union.all??'[Dataset, ...]')+')');
 const touchesUnion=(step:Node)=>['connect','exists'].includes(step.name)&&
  step.args.slice(1,3).some((arg:Node)=>arg.path?.[0]===binding.name);
 const connection=query.steps.find((step:Node)=>step.name==='connect'&&touchesUnion(step));
 const incoming=query.start.path?.[0]!==binding.name&&connection;
 // Left joining each member would duplicate unmatched source rows.
 if(incoming){
  const [policy,root]=incoming.args;
  if(policy.name!=='deny_none')fail(policy,'Connecting to '+union.id+' requires deny_none to expand matching rows');
  if(root.path[0]!==binding.name)fail(root,'The first endpoint of this relation must be the union node');
 }
 const reverse=!incoming&&query.start.k==='ref'&&query.start.path[0]!==binding.name;
 if(query.start.k!=='ref')fail(source,'Expected a union source or an independent exists endpoint');
 const members=union.members!;
 const traits:Node[]=source.traits??[];
 const requested=selection.length?selection.map(node=>{
  const dataset=node.k==='ref'&&node.path.length===1?findDataset(model,node.path[0]):undefined;
  return members.find(member=>member.dataset===dataset?.id)??fail(node,'Select a concrete member of '+union.id);
 }):members.filter(member=>union.datasets.includes(member.dataset));
 if(new Set(requested).size!==requested.length)fail(source,'Select each member of '+union.id+' at most once');
 const sources=new Map(Object.values(model.datasets).map(dataset=>[dataset.id,dataset]));
 const selected=selectMembers(requested,traits,source.scope??source);
 // A parent and its virtual child can emit the same identity twice.
 // Only disjoint restrictions preserve the public cardinality under UNION ALL.
 const disjoint=selected.every(({dataset},index)=>{
  const child=model.virtualSubDatasets?.get(dataset);
  return selected.slice(0,index).every(other=>{
   const sibling=model.virtualSubDatasets?.get(other.dataset);
   if((child?.parent??dataset)!==(sibling?.parent??other.dataset))return true;
   return child&&sibling&&child.predicate.member===sibling.predicate.member&&child.predicate.equals!==sibling.predicate.equals;
  });
 });
 if(!disjoint)fail(source.scope??source,'集合成员的身份范围重叠或无法证明互斥，请选择父集或互斥的子集');
 if(connection?.args[0]?.name==='deny_none'&&connection.args[1].path[0]===binding.name){
  const edge=union.relations?.find(r=>r.symbol===connection.args[0].args[0].path[0]);
  if(['Optional','One'].includes(edge?.cardinality?.from??'')&&query.steps.every((step:Node)=>
    step===connection||!['connect','exists','pair'].includes(step.name))){
   const selection=selectUniquePeer(query,connection,binding.name);
   if(selection)return lowerAbstractUnion(selection,model,observe);
  }
 }
 const mappings=selected.map(member=>new Map(member.fields));
 const fieldsByName:Record<string,Type>=Object.create(null);
 for(const {name,type_name:typeName} of model.castTargets?.get(union.rowType??'')?.dimensions??[]){
  const sourceTypes=selected.map((member,index)=>sources.get(member.dataset)?.members[mappings[index].get(name)??'']?.type);
  if(!mappings.some(mapping=>mapping.has(name)))continue;
  const nameWithoutOption=typeName.replace(/^Option\((.+)\)$/,'$1');
  const declared=model.types?.[nameWithoutOption]??Object.values(model.types??{}).find(t=>
   t.modelLogical==='types/'+encodeURIComponent(nameWithoutOption));
  const observed=sourceTypes.find((type):type is Type=>!!type);
  const base=declared??(observed?.kind==='option'?observed.inner:observed)??{kind:'scalar',name:nameWithoutOption};
  const nullable=mappings.some(mapping=>!mapping.has(name))||sourceTypes.some(type=>type?.kind==='option')||
   (!observed&&typeName.startsWith('Option('));
  fieldsByName[name]=nullable?{kind:'option',inner:base}:base;
 }
 observe(binding.name,{kind:'schema',fields:fieldsByName});
 const directGroup=query.steps.findIndex((step:Node)=>step.name==='group_by');
 const firstProject=query.steps.findIndex((step:Node)=>step.name==='project');
 if(!reverse&&directGroup>=0&&directGroup<firstProject){
  const group=query.steps[directGroup],output=query.steps[directGroup+1];
  if(group.args.length!==1||group.args[0].k!=='object'||output?.name!=='project')
   fail(group,'group_by requires named keys and a following project');
  const visible=new Set([binding.name,...query.steps.slice(0,directGroup)
   .filter((s:Node)=>s.name==='connect').map((s:Node)=>s.args[2]?.path?.[0])]);
  const {inputs,rewrite}=projectInputs(visible);
  const grouped=rewrite(group),projected=rewrite(output);
  const firstField=Object.keys(fieldsByName)[0];
  if(!inputs.size){
   if(!firstField)fail(group,'No published attributes for '+union.id);
   inputs.set(firstField,{k:'ref',path:[binding.name,firstField],at:group.at});
  }
  const input={k:'call',name:'project',at:group.at,args:[{k:'object',at:group.at,fields:
   [...inputs].map(([name,value])=>({k:'field',name,value,at:value.at}))}]};
  query={...query,steps:[...query.steps.slice(0,directGroup),input,grouped,projected,...query.steps.slice(directGroup+2)]};
 }
 const projectionIndex=query.steps.findIndex((step:Node)=>step.name==='project');
 const projection=query.steps[projectionIndex];
 if(projection?.args.length!==1||projection.args[0].k!=='object')
  fail(projection??query.steps.at(-1)?.branch??query.steps.at(-1)??source,projection?'project requires a named record of fields':
   query.steps.at(-1)?.unionAlignment?'union_all! requires concrete Dataset branches; this branch already starts from '+union.id:
   'The '+union.id+' branch ends before project; project the required fields before consuming the branch');
 // Compute row expressions after branch alignment. The branch inputs keep
 // their native types and include each referenced peer member only once.
 const scalarFields=projection.args[0].fields;
 const calculated=scalarFields.some(({value}:Node)=>{
  const inner=['deny_none','allow_none'].includes(value.name)?value.args[0]:value;
  return inner.k==='binary'||inner.k==='unary'||(inner.k==='call'&&!collectionCount(inner,binding.name,traits,members));
 });
 if(!reverse&&calculated){
  const {inputs,rewrite}=projectInputs(new Set(query.bindings.map((b:Node)=>b.name)));
  const result=rewrite(projection);
  const fields=[...inputs].map(([name,value])=>({k:'field',name,value,at:value.at}));
  if(!fields.length)fail(projection,'A calculated union projection requires a source column');
  const sourceProject={...projection,args:[{...projection.args[0],fields}]};
  return lowerAbstractUnion({...query,steps:[...query.steps.slice(0,projectionIndex),sourceProject,result,...query.steps.slice(projectionIndex+1)]},model,observe);
 }
 const filters:Node[]=query.steps.slice(0,projectionIndex);
 const tail:Node[]=query.steps.slice(projectionIndex+1);
 if(!reverse)for(const step of filters){
  if(step.name!=='filter'&&step.name!=='connect'&&step.name!=='exists')
   fail(step,'Use filter or connect before projecting '+union.id);
 }
 if(!reverse)for(const step of tail){
  if(!['filter','group_by','project','order_by','top','nth','truncate','top_per','wide_per','truncate_per','count_distinct','include_empty'].includes(step.name))
   fail(step,'Use projected columns for filtering, grouping or ranking '+union.id);
 }
 // A member constant exists only after alignment. Keep literal pruning on the
 // source, but evaluate a dynamic predicate on the aligned columns.
 const deferred:Node[]=[];
 const tests:UnionTest[]=[],nodes:Node[]=[];
 const indices=new Map<Node,number>();
 function bindTest(node:Node):number{
  const test:UnionTest={op:'opaque',field:'',choices:[],lhs:-1,rhs:-1};
  const {left,right,op}=node;
  if(node.k==='binary'&&(op==='&&'||op==='||')){
   test.op=op;
   test.lhs=bindTest(left);
   test.rhs=bindTest(right);
  }else if(node.k==='binary'&&left.k==='ref'&&left.path.length===2&&left.path[0]===binding.name){
   const field=fieldsByName[left.path[1]];
   const type=(field?.kind==='option'?field.inner:field)?.name;
   const choices=op==='in'&&right.k==='array'?right.items:['==','!='].includes(op)?[right]:[];
   if(type&&choices.length&&choices.every((choice:Node)=>{
    if(choice.k!=='ref'||choice.path.length!==1)return false;
    const path=choice.path[0].split('::'),variant=path.pop();
    const actual=model.types?.[path.join('::')];
    return actual?.name===type&&actual?.codec?.variants?.includes(variant);
   }))Object.assign(test,{op,field:left.path[1],choices:choices.map((choice:Node)=>choice.path[0])});
  }
  if(node.k==='call'){
   const [value]=node.args.map(bindTest);
   const fallback=node.args[1];
   if(node.name==='deny_none'||(node.name==='unwrap_or'&&fallback?.k==='literal'&&fallback.value===false)){
    const inner=tests[value];
    if(inner?.op==='in'||inner?.op==='==')Object.assign(test,{...inner,op:'reject_missing'});
   }
  }
  if(node.k==='unary')bindTest(node.value);
  indices.set(node,tests.length);
  nodes.push(node);
  return tests.push(test)-1;
 }
 const roots=reverse?[]:filters.filter(s=>s.name==='filter').flatMap(s=>s.args.map(bindTest));
 const edgeSteps=filters.filter(touchesUnion);
 const concreteEdges=filters.filter(step=>!touchesUnion(step)&&(step.name==='connect'||step.name==='exists'));
 const bindingByName=new Map<string,Node>(query.bindings.map((node:Node)=>[node.name,node]));
 const edges=edgeSteps.map(step=>{
  if(reverse&&step.args[3])bindTest(step.args[3]);
  const arg=step.args[0],symbol=(arg?.args?.[0]??arg)?.path?.[0];
  if(!union.relations?.some(r=>r.symbol===symbol))fail(arg??step,'Use a published relation of '+union.id);
  return {symbol,retain_absent:step.name==='exists'||arg.name==='allow_none'};
 });
 const expansion=model.expandUnion?.({id:union.id,datasets:selected.map(m=>m.dataset),tests,roots,edges});
 if(!expansion&&(edges.length||tests.some(t=>t.op!=='opaque')))fail(source,'Missing model union expansion');
 const candidates=selected.map((member,index)=>{
  const dataset=sources.get(member.dataset)!;
  const mapping=mappings[index];
  const branch=expansion?.[index];
  if(expansion&&branch?.dataset!==member.dataset)fail(source,'Invalid model union expansion');
  function fold(node:Node):Node{
   const decision=branch?.decisions[indices.get(node)!];
   if(!decision)return node;
   if(typeof decision.literal==='boolean')return {k:'literal',literal:'Bool',at:node.at,end:node.end,value:decision.literal};
   const residual=nodes[decision.index];
   if(residual!==node)return fold(residual);
   if(node.k==='call'){
    const args=node.args.map(fold);
    if(['unwrap_or','deny_none','allow_none'].includes(node.name)&&args[0]?.literal==='Bool'&&node.args[0].k!=='literal')return args[0];
    return {...node,args};
   }
   if(node.k==='unary')return {...node,value:fold(node.value)};
   return node.k==='binary'?{...node,left:fold(node.left),right:fold(node.right)}:node;
  }
  // At a predicate boundary the caller explicitly chooses a truth value for
  // NULL. Push that choice through the three-valued Boolean operators.
  function specialize(node:Node,missing?:boolean):Node {
   const bool=(value:boolean)=>({k:'literal',literal:'Bool',value,at:node.at,end:node.end});
   const absent=(arg:Node)=>arg?.k==='ref'&&arg.path[0]===binding.name&&arg.path.length===2&&
    fieldsByName[arg.path[1]]?.kind==='option'&&!mapping.has(arg.path[1]);
   if(node.k==='call'){
    const [value,fallback]=node.args;
    if(['is_some','is_none'].includes(node.name)&&absent(value))return bool(node.name==='is_none');
    if(['deny_none','allow_none'].includes(node.name)||node.name==='unwrap_or'&&fallback?.literal==='Bool'){
     const simplified=specialize(value,node.name==='allow_none'||fallback?.value===true);
     if(simplified.literal==='Bool')return simplified;
     return {...node,args:[simplified,...node.args.slice(1)]};
    }
    if(missing!==undefined&&['contains','not_contains','starts_with','ends_with','in_subnet','not_in_subnet'].includes(node.name)&&absent(value))return bool(missing);
   }
   if(node.k==='unary'&&node.op==='!'){
    const value=specialize(node.value,missing===undefined?undefined:!missing);
    return value.literal==='Bool'?bool(!value.value):{...node,value};
   }
   if(node.k!=='binary')return node;
   if(node.op!=='&&'&&node.op!=='||'){
    // Pull a comparison against a common enum back to the concrete enum.
    // Several concrete cases may have the same image in the public type.
    if(node.left.path?.[0]===binding.name&&['==','in'].includes(node.op)){
     const key=node.left.path[1];
     const variants=member.variants?.find(([name])=>name===key)?.[1];
     const choices:Node[]=node.op==='in'?node.right.items??[]:[node.right];
     const field=fieldsByName[key];
     const target=field?.kind==='option'?field.inner:field;
     const type=dataset.members[mapping.get(key)??'']?.type;
     const native=type?.kind==='option'?type.inner:type;
     if(variants&&native?.name&&target?.name&&choices.length&&choices.every(choice=>{
      const path=choice.path?.[0]?.split('::')??[];
      const variant=path.pop();
      return model.types?.[path.join('::')]?.name===target.name&&target.codec?.variants?.includes(variant);
     })){
      const values=variants.flatMap(([name,value])=>{
       const choice=choices.find(c=>c.path[0].endsWith('::'+value));
       return choice?[{...choice,path:[(native.displayName??native.name)+'::'+name]}]:[];
      });
      if(!values.length&&missing===false)return bool(false);
      if(values.length===1)return {...node,op:'==',right:values[0]};
      if(values.length)return {...node,op:'in',right:{k:'array',items:values,at:node.right.at}};
     }
    }
    if(missing!==undefined&&['==','!=','<','>','<=','>=','in'].includes(node.op)&&(absent(node.left)||absent(node.right)))return bool(missing);
    return node;
   }
   const left=specialize(node.left,missing),right=specialize(node.right,missing);
   const neutral=node.op==='&&';
   if(left.literal==='Bool')return left.value===neutral?right:left;
   if(right.literal==='Bool')return right.value===neutral?left:right;
   return {...node,left,right};
  }
  function lowerPredicate(node:Node,alias=binding.name):Node{
   if(node.k==='ref'&&node.path[0]===binding.name){
    const name=node.path[1],member=node.path.length===2&&mapping.get(name);
    if(!member)return fail(node,'Attribute '+name+' has no filter mapping for '+dataset.symbol);
    return {...node,path:[alias,member]};
   }
   if(node.k==='binary')return {...node,left:lowerPredicate(node.left,alias),right:lowerPredicate(node.right,alias)};
   if(node.k==='unary')return {...node,value:lowerPredicate(node.value,alias)};
   if(node.k==='call')return {...node,args:node.args.map((arg:Node)=>lowerPredicate(arg,alias))};
   if(node.k==='array')return {...node,items:node.items.map((arg:Node)=>lowerPredicate(arg,alias))};
   return node;
  }
  const input=selection[requested.indexOf(member)];
  function branchFilters(alias:string):Node[]{
   const rewrite=(node:Node):Node=>{
    if(node.k==='ref'&&node.path[0]===input.branchAlias)return {...node,path:[alias,...node.path.slice(1)]};
    if(node.k==='binary')return {...node,left:rewrite(node.left),right:rewrite(node.right)};
    if(node.k==='unary')return {...node,value:rewrite(node.value)};
    if(node.args)return {...node,args:node.args.map(rewrite)};
    if(node.items)return {...node,items:node.items.map(rewrite)};
    return node;
   };
   return input?.branchFilters?.map(rewrite)??[];
  }
  return {member,dataset,mapping,lowerPredicate,fold,branch,branchFilters,specialize};
 });
 if(!reverse){
  // A predicate belongs after alignment when a branch supplies a constant,
  // lacks the attribute, or uses a different nominal type for its value.
  const aligned=new Set(Object.keys(fieldsByName).filter(key=>selected.some((member,index)=>{
   const source=mappings[index].get(key);
   const type=source&&sources.get(member.dataset)?.members[source]?.type;
   const target=fieldsByName[key];
   return !type||(type.kind==='option'?type.inner!:type).name!==(target.kind==='option'?target.inner!:target).name;
  })));
  const needsAlignment=(node:Node):boolean=>{
   if(node.k==='ref')return node.path[0]===binding.name&&aligned.has(node.path[1]);
   if(node.k==='binary')return needsAlignment(node.left)||needsAlignment(node.right);
   if(node.k==='unary')return needsAlignment(node.value);
   return (node.args??node.items??[]).some(needsAlignment);
  };
  for(const step of filters){
   if(step.name==='filter'&&candidates.some(c=>step.args.some((arg:Node)=>needsAlignment(c.fold(arg)))))
    deferred.push(step);
  }
 }
 const prepared=candidates.map(candidate=>{
  const predicates=reverse?[]:filters.filter(step=>step.name==='filter'&&!deferred.includes(step))
   .map(step=>({...step,args:step.args.map(candidate.fold)}));
  const empty=predicates.find(step=>step.args.length===1&&step.args[0].k==='literal'&&step.args[0].value===false);
  return {...candidate,predicates,empty};
 });
 const survivors=prepared.filter(candidate=>!candidate.empty);
 const relations=edgeSteps.map((step,edgeIndex)=>{
  const [argument,root,peer]=step.args;
  const policy=step.name==='connect'&&argument?.k==='call'&&['allow_none','deny_none'].includes(argument.name)?argument:undefined;
  if(policy&&policy.args.length!==1)fail(policy,'Relation policy requires one published relation');
  const symbol=policy?policy.args[0]:argument;
  const relation=union.relations?.find(relation=>relation.symbol===symbol?.path?.[0]);
  if(!relation||root?.path?.[0]!==binding.name) return fail(step,'Use a published '+union.id+' relation with the union as the first endpoint');
  const peerBinding=query.bindings.find((node:Node)=>node.name===peer?.path?.[0]);
  if(!peerBinding||findDataset(model,peerBinding.value.args[0]?.path?.[0])?.id!==relation.peer)
   return fail(peer??step,'Invalid peer Dataset for '+relation.symbol+'; expected '+(sources.get(relation.peer)?.symbol??relation.peer));
  const mappings=new Map(prepared.flatMap(({branch})=>{
   const entry=branch?.edges[edgeIndex];
   return entry?[[entry.dataset,entry] as const]:[];
  }));
  const uncovered=survivors.filter(({member})=>!mappings.has(member.dataset)).map(({dataset})=>dataset.symbol);
  if(uncovered.length)throw new Fault('Relation '+relation.symbol+' is not modeled for '+uncovered.join(', '),symbol.at,{
   code:'abstract-union-relation-coverage',end:symbol.end,
   reason:'所选成员中，'+uncovered.join('、')+' 尚未发布该关系的映射。',
   suggestion:'用 dari_kg_info 查看 '+union.id+' 的关系覆盖范围。题意允许缩小范围时，在 from 中显式选择已有映射的成员。'
  });
  if(step.name==='connect'&&!policy&&survivors.some(({member})=>mappings.get(member.dataset)?.absent))
   fail(symbol,'Connection may have no match; choose allow_none or deny_none for '+relation.symbol);
  return {step,relation,peerBinding,mappings,symbol,policy};
 });
 if(reverse){
  if(!relations.length)fail(source,'An abstract peer must be bound by exists');
  const bindings=query.bindings.filter((item:Node)=>item!==binding);
  const tests=new Map<string,Node>();
  // A nested relation with the union as its parent must use the same
  // concrete witness as the outer relation, including its direction.
  const children=relations.filter(item=>item.step.parentFrom===true);
  const steps=query.steps.flatMap((step:Node)=>{
   const match=relations.find(item=>item.step===step);
   if(!match)return [replaceTests(step,tests)];
   if(children.includes(match))return [];
   const [,root,peer,predicate,minimum]=step.args;
   const refs:Node[]=[];
   const alternatives=survivors.flatMap<Node>(({member,dataset,lowerPredicate,fold,branchFilters,specialize})=>{
    const entry=match.mappings.get(member.dataset)!;
    if(entry.absent)return [];
    const condition=specialize(fold(predicate));
    if(condition.k==='literal'&&condition.value===false)return [];
    const name=binding.name+'_peer_'+bindings.length;
    bindings.push({...binding,name,value:{...binding.value,unionSource:false,args:[{...source,path:[dataset.symbol]}]}});
    const target={...root,path:[name]};
    const symbol={...match.symbol,path:[entry.relation]};
    const nested:Node[]=[];
    const refsBySlot=new Map<string,Node>();
    for(const child of children){
     const slot=child.step.slot;
     if(!usesSlot(condition,slot))continue;
     const mapping=child.mappings.get(member.dataset)!;
     if(mapping.absent){
      refsBySlot.set(slot,{k:'literal',literal:'Bool',value:false,at:child.step.at});
      continue;
     }
     const childSlot=slot+'_'+name;
     refsBySlot.set(slot,{k:'exists_ref',slot:childSlot,at:child.step.at});
     const [, ,other,...tail]=child.step.args;
     const edge={...child.symbol,path:[mapping.relation]};
     nested.push({...child.step,slot:childSlot,parentFrom:!mapping.reversed,
      args:[edge,...(mapping.reversed?[other,target]:[target,other]),...tail]});
    }
    const combined=branchFilters(name).reduce((left,filter)=>({k:'binary',op:'&&',left,right:filter.args[0],at:filter.at}),lowerPredicate(replaceTests(condition,refsBySlot),name));
    const args=[symbol,...(entry.reversed?[peer,target]:[target,peer]),combined];
    const slot=step.slot+'_'+refs.length;
    refs.push({k:'exists_ref',slot,at:step.at,end:step.end});
    return [...nested,{...step,slot,args,...(step.parentFrom===undefined?{}:{parentFrom:!!entry.reversed})}];
   });
   if(minimum&&(minimum.k!=='literal'||minimum.value!==1))
    return fail(minimum,'A union peer supports existence only, not a cross-member minimum count');
   tests.set(step.slot,refs.length?refs.reduce((left,right)=>({k:'binary',op:'||',left,right,at:step.at,end:step.end})):
    {k:'literal',literal:'Bool',value:false,at:step.at,end:step.end});
   return alternatives;
  });
  return lowerAbstractUnion({...query,bindings,steps},model,observe);
 }
 const connectedPeers=new Set(relations.filter(({step})=>step.name==='connect').map(({peerBinding})=>peerBinding.name));
 for(const step of concreteEdges){
  if(step.name==='connect')for(const endpoint of step.args.slice(1,3))connectedPeers.add(endpoint.path[0]);
 }
 // Apply projection policies once, after member alignment has established nullability.
 const policies=new Set<string>();
 const original=projection.args[0].fields;
 const {inputs,rewrite}=projectInputs(new Set([binding.name]),new Set<string>(original.map((f:Node)=>f.name)));
 const alignedFilters=deferred.map(rewrite);
 const extra=[...inputs].map(([name,value])=>({k:'field',name,value,at:value.at}));
 const fields=[...original,...extra].map((field:Node)=>{
  let value=field.value;
  if(value.k==='call'&&['deny_none','allow_none'].includes(value.name)){
   if(value.args.length!==1)fail(value,value.name+' requires one argument');
   if(value.name==='deny_none')policies.add(field.name);
   value=value.args[0];
   field={...field,value};
  }
  const count=collectionCount(value,binding.name,traits,members);
  if(count)return {...field,value:count};
  if(value.k!=='ref'||value.path.length!==2)fail(value,'Project a direct '+union.id+' attribute or connected member');
  if(connectedPeers.has(value.path[0]))return field;
  if(value.path[0]!==binding.name)fail(value,'Project a direct '+union.id+' attribute or connected member');
  const name=value.path[1];
  if(!mappings.some(mapping=>mapping.has(name)))
   fail(value,'Attribute '+name+' has no mapping in the selected members of '+union.id);
  return {...field,value:{...value,path:['out',name]}};
 });
 const projected={...projection,args:[{...projection.args[0],fields}]};
 if(policies.size||extra.length){
  const outputs=projection.args[0].fields.map((field:Node)=>{
   const ref={k:'ref',path:['out',field.name],at:field.value.at,end:field.value.end};
   return {...field,value:policies.has(field.name)?{...field.value,args:[ref]}:ref};
  });
  tail.unshift({...projection,args:[{...projection.args[0],fields:outputs}]});
 }
 tail.unshift(...alignedFilters);
 const derived=selected.some(member=>member.fields.some(([key,source])=>
  !source&&!member.constants?.some(([name])=>name===key)));
 const composed=derived||policies.size>0||tail[0]?.name==='group_by'||tail[0]?.name==='filter';
 const matched=survivors.filter(({branch})=>branch?.retain!==false);
 const branches=(matched.length?matched:[prepared[0]]).map(({member,dataset,lowerPredicate,predicates,empty,branchFilters})=>{
  const cast:Node={k:'call',name:'cast_as',args:[{...source,path:[union.rowType]}],at:source.at,...(incoming?{current:incoming.args[1]}:{})};
  const branchSource={...binding.value,args:[{...source,path:[dataset.symbol]}]};
  const peers=new Set<Node>();
  const missingPeers=new Map<string,string>();
  const conditions=matched.length?predicates.flatMap(step=>{
   if(step.args.length===1&&step.args[0].k==='literal'&&step.args[0].value===true)return [];
   return [lowerPredicate(step)];
  }):[{k:'call',name:'filter',at:(empty??source).at,args:[{k:'literal',literal:'Bool',value:false,at:(empty??source).at}]}];
  const tests=new Map<string,Node>();
  for(const {step,relation,peerBinding,mappings,symbol,policy} of relations){
   if(!matched.length&&step.name!=='connect')continue;
   const entry=mappings.get(member.dataset);
   if(!entry||entry.absent){
    if(step.slot&&entry?.absent)tests.set(step.slot,{k:'literal',literal:'Bool',value:false,at:step.at,end:step.end});
    if(step.name==='connect'&&entry?.absent&&(policy?.name==='allow_none'||!matched.length)){
     missingPeers.set(peerBinding.name,relation.peer);
     continue;
    }
    if(step.name==='connect')fail(symbol,'Cannot project an unmapped endpoint of '+relation.symbol+' for '+dataset.symbol);
    continue;
   }
   const concrete=entry.relation?model.relations?.[entry.relation]:undefined;
   const [from,to]=entry.reversed?[relation.peer,dataset.id]:[dataset.id,relation.peer];
   if(!concrete||!relationForEndpoints(model,concrete,from,to))
    fail(step,'Invalid '+relation.symbol+' mapping for '+dataset.symbol);
   const [,root,peer,...args]=step.args;
   peers.add(peerBinding);
   const concreteSymbol={...symbol,path:[entry.relation]};
   conditions.push({...step,args:[policy?{...policy,args:[concreteSymbol]}:concreteSymbol,...(entry.reversed?[peer,root]:[root,peer]),...args]});
  }
  // Nested predicates are bound before their parents. Only keep descendants
  // of surviving predicates, in binding order, including their concrete nodes.
  const activeSlots=new Set<string>();
  function collectSlots(node:Node){
   if(node.k==='exists_ref')activeSlots.add(node.slot);
   if(node.k==='binary'){collectSlots(node.left);collectSlots(node.right);}
   if(node.k==='unary')collectSlots(node.value);
   if(node.k==='call')node.args.forEach(collectSlots);
  }
  for(const step of conditions)collectSlots(replaceTests(step,tests));
  const nested:Node[]=[];
  for(const step of concreteEdges.slice().reverse()){
   if(step.name==='exists'&&!activeSlots.has(step.slot))continue;
   if(step.name==='exists')collectSlots(step.args[3]);
   for(const endpoint of step.args.slice(1,3)){
    const peer=bindingByName.get(endpoint.path[0]);
    if(peer)peers.add(peer);
   }
   nested.unshift(step);
  }
  const branchFields=fields.map((field:Node)=>{
   const peer=missingPeers.get(field.value.path?.[0]);
   if(!peer)return field;
   const dataset=sources.get(peer);
   const member=dataset?.members[field.value.path[1]];
   if(!dataset||!member||member.kind!=='dimension'||member.capabilities?.projectable===false)
    return fail(field.value,'Project a published dimension of the optional endpoint');
   return {...field,value:{...field.value,k:'cast_null',dataset:dataset.symbol,member:member.symbol}};
  });
  const branchProject={...projected,args:[{...projected.args[0],fields:branchFields}]};
  const steps=[...branchFilters(binding.name),...nested,...conditions.filter(s=>s.name!=='filter'),
   ...conditions.filter(s=>s.name==='filter').map(s=>replaceTests(s,tests)),cast,branchProject];
  return {...query,bindings:[{...binding,value:branchSource},...peers],steps,
   editorBindings:undefined};
 });
 if(branches.length===1&&!composed&&!relations.some(({step})=>step.name==='connect'))return {...branches[0],steps:[...branches[0].steps,...tail]};
 return {...query,bindings:[],input:{kind:branches.length===1?'regroup':'union_all',inputs:branches},steps:tail,editorBindings:undefined};
}
