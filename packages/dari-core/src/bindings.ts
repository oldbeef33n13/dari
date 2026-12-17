import {columnDataset,datasetKeys,evidenceMembers,inferDataset,joinDataset,sourceDataset,type Dataset} from './dataset.ts';
import {findDataset,type ModelCheckPort} from './model.ts';
import {Fault,type Node} from './syntax.ts';
import {checkBindings,type Diagnostic} from './diagnostics.ts';

// Resolve lexical relation bindings to a DAG of ordinary typed query plans.
// This phase resolves names and input dependencies; the compiler/model still owns typing.
type Scope=Map<string,Node>;
export type PlanInput=
 {kind:'regroup'|'lookup_identity';inputs:[Node]}|
 {kind:'identity_join';inputs:[Node,Node]}|
 {kind:'union_all';inputs:Node[]};

type Stage={
 projected?:boolean;
 ordered?:boolean;
 limit?:Node;
 closed?:boolean;
 expanded?:boolean;
 grouped?:boolean;
};
const partitionOperators=new Set(['top_per','wide_per','truncate_per']);
function advanceStage(stage:Stage,operation:Node,expands=false):Stage {
 const name=operation.name;
 return {
  ...stage,
  projected:stage.projected||name==='project'||name==='cast_as',
  ordered:name==='order_by'||stage.ordered&&['project','top','truncate','nth'].includes(name),
  limit:stage.limit??(['top','truncate','nth'].includes(name)?operation:undefined),
  closed:stage.closed||['top','truncate','nth','count_distinct'].includes(name),
  expanded:stage.expanded||expands,
  grouped:stage.grouped||name==='group_by'||name==='identity_group',
 };
}
function requiresInput(stage:Stage,hasInput:boolean,operation:Node):boolean {
 const name=operation.name;
 if(name==='into_opt')return false;
 // Counted selection is rendered with its output projection so both results
 // use the same counted input. Other closed plans compose as ordinary inputs.
 if(stage.closed)return stage.limit?.name!=='truncate'||name!=='project'||!hasInput;
 if(!hasInput&&name==='distinct')return true;
 if(!hasInput&&stage.projected){
  return partitionOperators.has(name)||['group_by','project','filter'].includes(name)||
   name==='count_distinct'&&stage.ordered||
   name==='order_by'&&(stage.ordered||!!stage.expanded&&!stage.grouped);
 }
 return false;
}
export type Selection={
 origin?:Node;
 source:string; names:Map<string,string>; fields:Node[]; columns:Set<string>; reserved?:Set<string>;
};
export function selectMember(selection:Selection,value:Node):string{
 const {source,names,fields,columns,reserved}=selection;
 const member=value.path[1];
 const prior=names.get(member);
 if(prior)return prior;
 let name=member;
 while(reserved?.has(name)||columns.has(name))name='input_'+name;
 reserved?.add(name);
 names.set(member,name);
 columns.add(name);
 fields.push({k:'field',name,at:value.at,value:{...value,path:[source,member]}});
 return name;
}
type Relation={
 kind:'relation';bindings:Node[];start:Node;steps:Node[];stage:Stage;
 dataset:Dataset;input?:PlanInput;editorBindings?:Node[];scope:Scope;orderingScope?:Scope;
 existsPeers?:ReadonlySet<string>;projectedInputs?:ReadonlySet<string>;row:Node;key:object;
};
type Local=Relation|{kind:'value';name:string}|{kind:'rowExpression';expression:Node};
const ref=(name:string,at:number):Node=>({k:'ref',path:[name],at});
const call=(name:string,args:Node[],at:number):Node=>({k:'call',name,args,at});
function fail(n:Node,message:string,details:import('./syntax.ts').FaultDetails={}):never{throw new Fault(message,n.at,details);}
export const displayBinding=(n:Node)=>String((n.displayPath??n.path)[0]).replace(/^@local\/\d+\/\d+\//,'');
const parts=(n:Node)=>n.k==='pipeline'?n:{start:n,steps:[],at:n.at};
const sets=new Set(['union','union_all','intersect','except']);

function findExists(node:Node):Node|undefined{
 if(node.k==='call'&&node.name==='not_exists')
  fail(node,'Use !exists(...) inside filter',{code:'exists-negation',end:node.end});
 if(node.k==='call')return node.name==='exists'?node:findIn(node.args);
 if(node.k==='binary')return findExists(node.left)??findExists(node.right);
 if(node.k==='unary'||node.k==='alias')return findExists(node.value);
 if(node.k==='object')return findIn(node.fields.map((field:Node)=>field.value));
 if(node.k==='array')return findIn(node.items);
 if(node.k==='pipeline')return findExists(node.start)??findIn(node.steps);
 function findIn(nodes:Node[]):Node|undefined{
  for(const child of nodes){
   const found=findExists(child);
   if(found)return found;
  }
 }
}

// Give every lexical binding its own identity before plans are expanded or
// model nodes are hoisted. Resolve each RHS before publishing its new name.
export function resolvePlanNames(block:Node,report?:(diagnostic:Diagnostic)=>void):Node{
 if(block.k!=='query'||block.loweredBindings||block.resolvedNames)return block;
 const names=new Map<string,string>();let next=0;
 const bind=(name:string)=>{const id='@local/'+block.at+'/'+next+++'/'+name;names.set(name,id);return id;};
 function expression(n:Node):Node{
  if(n.k==='ref'){const name=names.get(n.path[0]);return name?{...n,path:[name,...n.path.slice(1)],displayPath:n.displayPath??n.path}:n;}
  if(n.k==='alias'){const value=expression(n.value);return {...n,value,displayName:n.name,name:bind(n.name)};}
  if(n.k==='pipeline'){const start=expression(n.start),steps=n.steps.map(expression);return {...n,start,steps};}
  if(n.k==='call'){
   const args=n.args.map(expression);
   return {...n,args};
  }
  if(n.k==='binary')return {...n,left:expression(n.left),right:expression(n.right)};
  if(n.k==='unary')return {...n,value:expression(n.value)};
  if(n.k==='object')return {...n,fields:n.fields.map((f:Node)=>({...f,value:expression(f.value)}))};
  if(n.k==='array')return {...n,items:n.items.map(expression)};
  return n;
 }
 const bindings=block.bindings.map((b:Node)=>{
  const value=expression(b.value);
  if(report){
   const aliases:Node[]=[],used=new Set<string>();
   function scan(n:Node){
    if(n.k==='alias'&&n.displayName===b.name)aliases.push(n);
    if(n.k==='ref')used.add(n.path[0]);
    for(const v of Object.values(n)){
     if(Array.isArray(v)){for(const item of v)if(item&&typeof item==='object'&&'k'in item)scan(item);}
     else if(v&&typeof v==='object'&&'k'in v)scan(v as Node);
    }
   }
   scan(value);
   for(const alias of aliases){
    if(alias===value||value.k==='pipeline'&&alias===value.steps.at(-1))continue;
    const unused=!used.has(alias.name);
    report({at:alias.nameAt??alias.at,stage:'type',code:'let-alias-shadow',
     message:'let '+b.name+' shadows .as!('+b.name+') after its initializer'+(unused?'; the postfix binding is unused':''),
     reason:'let 在右侧计划处理完成后发布新绑定，遮蔽右侧同名的 .as! 绑定；后续 '+b.name+' 指向整个计划的当前结果，可能已是其他节点',
     suggestion:'源节点与计划使用不同名称，例如 let rows = from(...).as!('+b.name+') |> filter('+b.name+'.field < value); 若只需源节点，写 let '+b.name+' = from(...);'});
   }
  }
  return {...b,value,displayName:b.name,name:bind(b.name)};
 });
 const start=expression(block.start),steps=block.steps.map(expression);
 return {...block,bindings,start,steps,resolvedNames:true};
}

// A named query used as a relation denotes its plan. Only a value consumer
// needs a separately materialized result. Resolve local names before sharing
// plans so that extracting a subquery cannot capture a caller's bindings.
export function composeRemotePlans(declarations:Node[],warn:(name:string,d:Diagnostic)=>void):Node[]{
 const plans=new Map<string,Node>();
 const dependencies=new Map<Node,Set<Node>>();
 const consumed=new Set<Node>();
 const materialized=new Set<Node>();
 const declared=new Set<string>();
 function visit(value:unknown,reference:(node:Node)=>void){
  if(!value||typeof value!=='object')return;
  if('k' in value&&value.k==='ref'){reference(value as Node);return;}
  for(const child of Object.values(value))visit(child,reference);
 }
 for(const declaration of declarations){
  const {name,value}=declaration;
  const duplicate=declared.has(name);
  declared.add(name);
  if(duplicate&&plans.has(name))materialized.add(plans.get(name)!);
  if(declaration.k!=='declaration')continue;
  const query=value.k==='query';
  if(query)declaration.value=resolvePlanNames(value,d=>warn(name,d));
  const inputs=new Set<Node>();
  visit(declaration.value,node=>{
   const source=plans.get(node.path[0]);
   if(!source)return;
   if(!query||typeof node.path[1]==='number'||['total_count','fetched_count'].includes(node.path[1])){
    materialized.add(source);
    return;
   }
   inputs.add(source);
   consumed.add(source);
   node.displayPath=node.path;
   node.path=['@plan/'+source.name,...node.path.slice(1)];
  });
  if(inputs.size)dependencies.set(declaration,inputs);
  if(!query||duplicate||declaration.declarationKind!=='data'||declaration.annotation)continue;
  if(!['into_opt','pivot'].includes(value.steps.at(-1)?.name))plans.set(name,declaration);
 }
 const outputs=declarations.filter(d=>!consumed.has(d)||materialized.has(d));
 return outputs.map(d=>{
  if(!dependencies.has(d))return d;
  const bindings:Node[]=[];
  const seen=new Set<Node>();
  function include(plan:Node){
   if(seen.has(plan))return;
   seen.add(plan);
   for(const source of dependencies.get(plan)??[])include(source);
   const {start,steps,bindings:locals,at}=plan.value;
   const value=steps.length?{k:'pipeline',start,steps,at:start.at}:start;
   bindings.push(...locals,{k:'let',name:'@plan/'+plan.name,displayName:plan.name,value,at,nameAt:plan.at});
  }
  for(const source of dependencies.get(d)!)include(source);
  return {...d,value:{...d.value,bindings:[...structuredClone(bindings),...d.value.bindings]}};
 });
}

export function hasPlanBindings(n:Node):boolean{
 return n.k==='query'&&!n.loweredBindings;
}

export function lowerPlanBindings(declaration:Node,fresh:()=>string,globals:ReadonlySet<string>,model:ModelCheckPort,report:(error:unknown)=>void,settle:<T,R>(items:T[],work:(item:T)=>R)=>R[],expandGroup:(origin:Node,group:Node,project:Node,selections:Map<string,Selection>)=>Node[]):Node[]{
 const block=declaration.value,locals=new Map<string,Local>(),definitions:Node[]=[];
 let aliasIndex=0;const captures=new Map<string,string>();
 const alias=(at:number)=>ref('r'+aliasIndex++,at);
 function emit(value:Node,label:string):string{
  const name=fresh();definitions.push({k:'internal_plan',name,value,at:value.at,internal:true,owner:declaration.owner??declaration.name,label});return name;
 }
 function ast(r:Relation):Node{return {k:'query',bindings:r.bindings,start:r.start,input:r.input,steps:r.steps,editorBindings:r.editorBindings,at:block.at,end:block.end,loweredBindings:true};}
 function observe(r:Relation,b:Node){
  if(b.nameAt===undefined)return;
  r.editorBindings=[...r.editorBindings??[],{k:'ref',path:r.row.path,displayPath:[b.displayName??b.name],at:b.nameAt,after:r.steps.length}];
 }
 // A row expression closes over lexical node names. Resolve their column
 // aliases in the consuming plan, where the row scope is known.
 function usesRow(n:Node):boolean{
  if(n.k==='ref'){
   const local=locals.get(n.path[0]);
   return local?.kind==='rowExpression'||(local?.kind==='relation'&&n.path.length>1);
  }
  if(n.k==='binary')return usesRow(n.left)||usesRow(n.right);
  if(n.k==='unary')return usesRow(n.value);
  if(n.k==='call')return n.args.some(usesRow);
  return false;
 }
 function rewrite(n:Node,scope:Scope,onMissing?:(reference:Node,local:Relation)=>void):Node{
  const child=(value:Node)=>rewrite(value,scope,onMissing);
  if(n.k==='ref'){
   if(n.internalMarker)return n;
   const replacement=scope.get(n.path[0]);
   if(replacement?.selection&&n.path.length===2){
    const member=n.path[1];
    const name=replacement.explicit?.has(member)?member:selectMember(replacement.selection,n);
    return {...n,path:['out',name],displayPath:n.displayPath??n.path};
   }
   if(replacement?.columns&&!replacement.peerPrefix&&n.path.length>1&&!replacement.columns.has(n.path[1]))
    fail(n,'Expected a column projected by '+displayBinding(n),{end:n.end});
   if(replacement?.columns&&n.path.length===1)
    return {...n,path:replacement.path,identityScope:[...replacement.columns],displayPath:n.displayPath??n.path};
   if(replacement?.peerPrefix&&n.path.length===2)
    return {...n,path:['out',replacement.peerPrefix+n.path[1]],displayPath:n.displayPath??n.path};
   if(replacement)return {...n,path:[...replacement.path,...n.path.slice(1)],displayPath:n.displayPath??n.path};
   const local=locals.get(n.path[0]);
   if(local?.kind==='rowExpression'){
    if(n.path.length!==1)fail(n,'Expected a scalar row expression');
    return child(local.expression);
   }
   if(local?.kind==='value')return {...n,path:[local.name,...n.path.slice(1)],displayPath:n.displayPath??n.path};
   if(local?.kind==='relation'){
    onMissing?.(n,local);
    fail(n,'Relation '+displayBinding(n)+' is not an input of this plan',{code:'relation-scope',end:n.end});
   }
   if(globals.has(n.path[0])){
    let name=captures.get(n.path[0]);if(!name){name=emit(ref(n.path[0],n.at),n.path[0]);captures.set(n.path[0],name);}
    return {...n,path:[name,...n.path.slice(1)],displayPath:n.displayPath??n.path};
   }
   if(n.path[0]==='out')fail(n,'Unknown binding out; bind a project result with let and use that name');
   return n;
  }
  if(n.k==='call')return {...n,args:n.args.map(child)};
  if(n.k==='binary')return {...n,left:child(n.left),right:child(n.right)};
  if(n.k==='unary')return {...n,value:child(n.value)};
  if(n.k==='object')return {...n,fields:settle(n.fields,(f:Node)=>({...f,value:child(f.value)}))};
  if(n.k==='array')return {...n,items:n.items.map(child)};
  return {...n};
 }
 function groupStart(n:Node):never{
  const input=n.args[0],name=input?.k==='ref'?(input.displayPath??input.path).join('.'):'rows';
  throw new Fault('group_by requires a pipeline input',n.at,{
   code:'group-by-input',reason:'group_by 是关系计划算子；输入关系放在 |> 左侧，括号内填写身份节点或分组键对象',
   suggestion:'按键分组写为 '+name+' |> group_by({key: '+name+'.field})，随后 |> project({...})；全表计数使用 '+name+' |> group_by({}) |> project({n: count()})'
  });
 }
 function useRelation(name:string,n:Node):Relation{
  const local=locals.get(name);
  if(!local||local.kind!=='relation')fail(n,'Unknown relation binding '+displayBinding(n),{code:'relation-input',reason:'此算子需要当前查询块中的关系绑定',suggestion:'在当前查询块中用 let 绑定模型 Dataset 或已有查询管道，再传入该绑定。'});
  // Bindings are immutable: composing a plan never alters its sibling branches.
  // A deferred projection shares its field array with the input plan. Fork
  // that graph together so a sibling cannot add fields to this consumer.
  if(local.row.selection||[...local.scope.values()].some(row=>row.selection))
   return {...structuredClone(local),key:local.key};
  return {...local,scope:new Map(local.scope),steps:[...local.steps],bindings:[...local.bindings]};
 }
 function inputForProjection(n:Node):Relation{
  const found=new Set<string>();
  function scan(v:Node){
   if(v.k==='ref'&&v.path.length>1&&locals.get(v.path[0])?.kind==='relation')found.add(v.path[0]);
   if(v.k==='call')v.args.forEach(scan);
   if(v.k==='object')v.fields.forEach((f:Node)=>scan(f.value));
   if(v.k==='binary'){scan(v.left);scan(v.right);}if(v.k==='unary')scan(v.value);if(v.k==='array')v.items.forEach(scan);
  }
  n.args.forEach(scan);
  if(found.size!==1)fail(n,found.size?'project references multiple input relations; bind their join/Relation explicitly, then use joined |> project({...})':'project has no unambiguous input relation; use input |> project({...})');
  const name=[...found][0];return useRelation(name,n);
 }
 function pair(left:Relation,n:Node):Relation{
  const right=n.args[0];
  if(n.args.length!==1||right?.k!=='ref'||right.path.length!==1)fail(n,'pair requires a pipeline input and a bound right relation');
  const inputs=[left,useRelation(right.path[0],right)];
  if(inputs[0].key===inputs[1].key||inputs.some(r=>r.dataset.schema==='columns'||r.steps.length))fail(n,'pair requires two independent bound model nodes',{
   reason:'pair 对齐两个独立总体的分组聚合。两端须分别从原始模型节点开始。',
   suggestion:'若只需筛选共同引用相同实体的行，两侧投影完整引用后可用 filter(exists(right))，见 faq::JOIN_AFTER_PROJECT。'
  });
  const scope=new Map<string,Node>(),bindings=inputs.flatMap(r=>r.bindings);
  inputs.forEach(r=>{for(const [key,value]of r.scope)scope.set(key,value);});
  return {kind:'relation',bindings,start:call('pair',inputs.map(r=>r.row),n.at),steps:[],stage:{},scope,row:inputs[0].row,dataset:sourceDataset,key:{}};
 }
 // Export the identity and the members read by subsequent consumers. All
 // aliases of one node share a selection, scoped to this input of the join.
 function asColumns(input:Relation,site:Node,reserved?:Set<string>,matchIdentity=false):Relation{
  if(input.dataset.container!=='table')fail(site,'Identity matching requires a table');
  if(input.dataset.schema==='columns')return input;
  const fields:Node[]=[];
  const columns=new Set<string>();
  const scope=new Map<string,Node>();
  const rows=new Map<string,Node>();
  const origin=ast(input);
  function exportRow(row:Node):Node{
   const id=row.path[0];
   const existing=rows.get(id);
   if(existing)return existing;
   const selection:Selection={origin,source:id,names:new Map(),fields,columns,reserved};
   const identity=new Set<string>();
   const source=input.bindings.find(b=>b.name===id)?.value.args[0].path[0];
   if(!source)fail(site,'Project the grouped keys before matching a grouped input');
   const dataset=findDataset(model,source),union=model.abstractDatasetUnions?.get(source);
   const primary=datasetKeys(union)??dataset?.identityKeys;
   const identityMembers=primary?.length?new Set(primary):evidenceMembers(dataset,union,false);
   for(const key of evidenceMembers(dataset,union,matchIdentity&&!site.wireSymbol)){
    const column=selectMember(selection,{...ref(id,site.at),path:[id,key]});
    if(identityMembers.has(key))identity.add(column);
   }
   const result={...ref('out',site.at),selection,columns:identity};
   rows.set(id,result);
   return result;
  }
  const row=exportRow(input.row);
  for(const [name,source] of input.scope)scope.set(name,exportRow(source));
  if(matchIdentity&&!columns.size)fail(site,'Matching a model input requires a published identity');
  const project=call('project',[{k:'object',fields,at:site.at}],site.at);
  return {...input,scope,row,steps:[...input.steps,project],stage:advanceStage(input.stage,project),dataset:{...columnDataset,columns,alignedType:input.dataset.alignedType}};
 }
 function derivedRelation(left:Relation,operation:Node):Relation|undefined{
  const connecting=operation.name==='connect';
  const predicate=operation.args[0];
  const negative=predicate?.k==='unary'&&predicate.op==='!';
  const op=connecting?operation:negative?predicate.value:predicate;
  if(!connecting&&(operation.name!=='filter'||operation.args.length!==1||op?.k!=='call'||op.name!=='exists'))return;
  if(op.args.length<1||op.args.length>2)return;
  const policy=connecting?op.args[0]:undefined;
  if(connecting&&(policy.k!=='call'||!['allow_none','deny_none'].includes(policy.name)||policy.args.length!==1))
   fail(op,'Projected connect requires connect(deny_none(right)) or connect(allow_none(right))');
  const byValue=!connecting&&op.args.length===2&&op.args.every((arg:Node)=>arg.k==='ref'&&arg.path.length===2);
  const edge=!byValue&&op.args.length===2?(connecting?policy.args[0]:op.args[0]):undefined;
  if(edge&&(edge.k!=='ref'||edge.path.length!==1))fail(edge,'Expected a published Relation symbol');
  const peer=byValue?ref(op.args[1].path[0],op.args[1].at):connecting&&!edge?policy.args[0]:op.args.at(-1);
  if(peer.k!=='ref'||peer.path.length!==1)fail(peer,'Expected a projected result binding');
  if(!connecting&&!edge&&peer.path[0].includes('::'))
   fail(peer,'exists requires bound endpoints for a named relation',{code:'exists-endpoints',
    reason:'单参数 exists 的输入是已绑定的结果集。',
    suggestion:'使用 filter(exists('+peer.path[0]+', from_node, to_node, predicate))，按关系方向绑定两端并给出对端条件。'});
  if(op.anchor&&!left.scope.has(op.anchor.path[0]))
   fail(op.anchor,'Relation endpoint '+displayBinding(op.anchor)+' is not in the input scope');
  const target=useRelation(peer.path[0],peer);
  // Both sides can export members lazily, in either order. Allocate each
  // (source occurrence, member) once in the joined row's namespace.
  const reserved=new Set([...left.dataset.columns??[],...target.dataset.columns??[]]);
  for(const side of [left,target]){
   for(const row of side.scope.values()){
    if(row.selection)row.selection.reserved=reserved;
   }
  }
  left=asColumns(left,op,reserved,!byValue);
  const right=asColumns(target,peer,reserved);
  const mode=connecting?(policy.name==='allow_none'?'left_join':'inner_join'):(negative?'anti_join':'semi_join');
  const columnName=(column:Node,side:Relation)=>{
   const output=rewrite(column,side.scope);
   if(output.path?.[0]!=='out'||output.path.length!==2)fail(column,'Expected one column of the matching input');
   return output.path[1];
  };
  const keys=byValue?[{left:columnName(op.args[0],left),right:columnName(op.args[1],right)}]:op.bridgeKeys?.map(({left:column,right}:Node)=>({
   left:column.path[0]==='out'?column.path[1]:rewrite(column,left.scope).path[1],right
  }))??[];
  const step={...op,name:'identity_join',keys,mode:connecting&&keys.length?(policy.name==='allow_none'?'expand_optional':'expand'):mode,edge,args:[],peerRow:right.row};
  // A derived join publishes one flat row. Preserve qualified references
  // only for columns actually projected by that side of the join.
  const scope=new Map(left.scope);
  if(connecting){
   for(const side of op.wirePeer?[left]:[left,right]){
    for(const [name,row] of side.scope){
     scope.set(name,row.columns||!side.dataset.columns?row:{...row,columns:side.dataset.columns});
    }
   }
  }
  if(op.witness){
   step.peerRow={...ref('out',op.at),peerPrefix:op.witness.prefix};
   scope.set(op.witness.role,step.peerRow);
  }
  let row=left.row;
  if(connecting){
   const selected=left.row.selection?left:right;
   const explicit=selected===left?right:left;
   row=selected.row.selection?{...selected.row,explicit:explicit.dataset.columns,columns:undefined}:ref('out',op.at);
  }
  return {...left,row,bindings:[],input:{kind:'identity_join',inputs:[ast(left),ast(right)]},steps:[step],stage:advanceStage({},step),
   scope,dataset:connecting?joinDataset(left.dataset,right.dataset):left.dataset,orderingScope:undefined,key:{}};
 }
 function remoteUnsupported(operation:Node):never{
  return fail(operation,'Unsupported remote query operator '+operation.name,{
   code:'remote-unsupported-operator',end:operation.end
  });
 }
 // Bind each independent peer in its own scope, leaving a Boolean reference
 // in the original predicate. Slots are resolved after abstract expansion.
 let nextSlot=0;
 function existenceFilter(input:Relation,filter:Node,term:Node):Relation{
  let rows=input;
  let marked=false;
  function bind(node:Node,parent?:string):Node{
   const child=(v:Node)=>bind(v,parent);
   if(node.k==='call'&&node.name==='exists'){
    if(node.args.length===1||node.args.length===2){
     if(parent)fail(node,'A projected existence check cannot reference a nested model peer');
     rows=derivedRelation(rows,{...filter,args:[node]})!;
     const step=rows.steps[0];
     let marker='exists_match_'+nextSlot++;
     while(rows.dataset.columns?.has(marker))marker+='_';
     step.marker=marker;
     marked=true;
     return {...ref('out',node.at),path:['out',marker],internalMarker:true};
    }
    const slot=String(nextSlot++);
    const args=[...node.args];
    const endpoints=args.slice(1,3).map(v=>v.path?.[0]);
    const anchors=endpoints.filter(name=>parent?name===parent:input.scope.has(name));
    if(parent&&anchors.length!==1)fail(node,'Nested exists must bind the enclosing peer',{code:'nested-exists',end:node.end});
    if(!parent&&endpoints.length===2&&endpoints.every(Boolean)&&anchors.length===0)
     fail(node,'exists requires an endpoint from the input relation',{code:'exists-endpoints',end:node.end,
      reason:'两个端点都在当前输入作用域之外。',
      suggestion:'从关系的一端开始管道，用 let 声明另一端，并按发布的关系方向传入两个端点。'});
    const peer=endpoints.find(name=>name!==anchors[0]);
    if(args[3]&&findExists(args[3])){
     if(!peer||anchors.length!==1)fail(node,'Expected one input and one independent peer');
     args[3]=bind(args[3],peer);
    }
    rows=apply(rows,{...node,args,slot,...(parent?{parentFrom:endpoints[0]===parent}:{})});
    return {k:'exists_ref',slot,at:node.at,end:node.end};
   }
   if(node.k==='binary')return {...node,left:child(node.left),right:child(node.right)};
   if(node.k==='unary')return {...node,value:child(node.value)};
   if(node.k==='call')return {...node,args:node.args.map(child)};
   if(findExists(node))fail(node,'Expected a Boolean filter expression');
   return node;
  }
  const predicate=bind(term);
  const filtered=apply(rows,{...filter,args:[predicate]});
  if(!marked)return filtered;
  const columns=rows.dataset.columns;
  if(!columns)fail(filter,'Projected existence requires named input columns');
  // Downstream member references can still extend an implicit projection.
  const project=call('project',[{k:'object',fields:[],retainColumns:columns,at:filter.at}],filter.at);
  filtered.steps.push(project);
  filtered.stage=advanceStage(filtered.stage,project);
  return filtered;
 }
 function apply(input:Relation,operation:Node):Relation{
  if(operation.name==='exists'&&!operation.slot)
   fail(operation,'Use filter(exists(...)) for an existence predicate',{code:'exists-expression',end:operation.end});
  if(operation.name==='not_exists')
   fail(operation,'Use filter(!exists(...)) for a negative existence predicate',{code:'exists-negation',end:operation.end});
  const key=operation.args[0];
  if(operation.name==='group_by'&&operation.args.length===1&&key?.k==='ref'&&key.path.length===2){
   const field={k:'field',name:key.path[1],at:key.at,value:key};
   operation={...operation,args:[{k:'object',fields:[field],at:key.at,end:key.end}]};
  }
  if(input.dataset.schema==='members'&&['order_by','count_distinct'].includes(operation.name))input=asColumns(input,operation);
  const dataset=inferDataset(input.dataset,operation);
  if(operation.name==='connect'||operation.name==='filter'){
   const derived=derivedRelation(input,operation);
   if(derived)return derived;
  }
  if(operation.name==='filter'&&operation.args.length===1&&findExists(operation.args[0]))
   return existenceFilter(input,operation,operation.args[0]);
  if(operation.name==='union_all'){
   fail(operation,'Remote union_all requires an explicit row type',{
    code:'remote-union-type',end:operation.end,
    suggestion:'同一公共类型的多个数据集用 from_union!(Type, [Dataset, ...])。分支需要独立筛选时，用 union_all!(Type, [a, b, ...])，随后投影公共字段。'
   });
  }
  if(operation.name==='pair')return pair(input,operation);
  if(sets.has(operation.name))return remoteUnsupported(operation);
  if(operation.name==='pivot'){
   const limit=input.stage.limit;
   if(limit){
    const options=operation.args[0];
    const fields:Node[]=options?.k==='object'?options.fields:[];
    const hasRanking=fields.some(field=>field.name==='rank_columns');
    const series=fields.find(field=>field.name==='columns')?.value;
    const metric=fields.find(field=>field.name==='values')?.value;
    const ranking=series?.k==='projection'&&series.path.length===1&&metric?.k==='projection'&&metric.path.length===1
     ?'rank_columns: [desc(window_measure($.'+metric.path[0]+')), asc($.'+series.path[0]+')]'
     :'rank_columns，见 ops::pivot';
    fail(operation,'Remote pivot cannot follow '+limit.name+' in the same query',{
     code:'pivot-after-row-limit',end:operation.end,
     reason:'前面的 '+limit.name+' 限制的是整个结果的行数。按时间桶和序列分组时，每行只代表一个时间桶中的一个序列。',
     suggestion:'若要按完整窗口选线，移除 pivot 前的全局排序和限行，用 max_rows 和 max_columns 声明输出上界。'+
      (hasRanking?'保留 pivot 已声明的 rank_columns。':'按窗口度量排名可用 '+ranking+'。')
    });
   }
  }
  let r={...input,steps:[...input.steps],scope:new Map(input.scope)};
  if(operation.name==='lookup_identity'){
   if(r.dataset.schema==='members')
    fail(operation,'lookup_identity requires a projected remote result');
   const step=rewrite(operation,r.scope);
   // A keyed label lookup preserves rows. Keep counted selection on the final
   // relation so the count and its parameters use the same input as the page.
   const counted=r.steps.at(-1)?.name==='truncate'&&r.steps.at(-2)?.name==='order_by';
   const source=counted?{...r,steps:r.steps.slice(0,-2)}:r;
   const steps=counted?[step,...r.steps.slice(-2)]:[step];
   return {...r,dataset,bindings:[],input:{kind:'lookup_identity',inputs:[ast(source)]},steps,
    stage:steps.reduce((stage,step)=>advanceStage(stage,step),{}),key:{}};
  }
  if(operation.name==='distinct'&&operation.args.length)fail(operation,'distinct accepts no arguments');
  const endpoints=new Set<string>();
  if((operation.name==='connect'||operation.name==='exists')&&r.dataset.schema==='members'){
   const args=operation.args;
   if((operation.name==='exists'?![4,5].includes(args.length):args.length!==3)||args.slice(1,3).some((v:Node)=>v.k!=='ref'||v.path.length!==1))fail(operation,operation.name+' requires a Relation symbol and two bound nodes'+(operation.name==='exists'?' followed by a peer predicate':''));
   for(const endpoint of args.slice(1,3)){
    const name=endpoint.path[0];
    if(!r.scope.has(name)){
     if(operation.name==='exists'&&locals.get(name)?.kind!=='relation')
      fail(endpoint,'Unknown exists endpoint '+displayBinding(endpoint),{code:'exists-endpoints',end:endpoint.end,
       suggestion:'先用 let 和 from(Dataset) 声明该端点，再按发布的关系方向传入。'});
     const other=useRelation(name,endpoint);
     if(other.dataset.schema==='columns'||other.steps.length)fail(endpoint,operation.name+' endpoints must be bound model nodes');
     if(operation.name==='connect'&&input.existsPeers?.has(name)){
      // The predicate's witness and the subsequently joined row have independent scopes.
      const fresh='__connected_'+r.bindings.length;
      const binding=other.bindings.find((item:Node)=>item.name===other.row.path[0])!;
      r.bindings.push({...binding,name:fresh});
      r.scope.set(name,ref(fresh,endpoint.at));
     }else{
      r.bindings.push(...other.bindings.filter((b:Node)=>!r.bindings.some((a:Node)=>a.name===b.name)));
      r.scope.set(name,other.row);
     }
    }
    endpoints.add(name);
   }
  }
  const countPair=operation.name==='count_distinct'&&r.start.name==='pair';
  if(r.dataset.schema==='columns'&&(countPair||requiresInput(r.stage,!!r.input,operation))){
   // Sort preserves rows. Carry it into the projected plan so the consumer
   // sees the same order and the sort keys remain in scope.
   const counted=r.dataset.counts==='page'&&operation.name==='project';
   const selection=counted?r.steps.findIndex(step=>step.name==='truncate'):r.steps.length;
   const before=r.steps[selection-1];
   const carrySort=before?.name==='order_by'&&before.args.every((term:Node)=>term.args[0]?.path?.[0]==='out');
   const boundary=selection-(carrySort?1:0);
   const steps=r.steps.slice(boundary);
   const source={...r,steps:r.steps.slice(0,boundary)};
   r={...r,bindings:[],input:{kind:'regroup',inputs:[ast(source)]},steps,stage:steps.reduce((state,step)=>advanceStage(state,step),{})};
  }
  const operationScope=operation.name==='order_by'?new Map([...r.orderingScope??[],...r.scope]):r.scope;
  const predicateScope=new Map(operationScope);
  // Implicit projections are transparent to grouping. Keep the lexical
  // sources until identity and dimension keys have been proved together.
  const prior=r.steps.at(-1);
  const grouping=operation.name==='group_by'||(operation.name==='project'&&prior?.name==='group_by');
  const selections=new Map<string,Selection>();
  const groupKey=key?.k==='call'&&['allow_none','deny_none'].includes(key.name)?key.args[0]:key;
  const origin=operation.name==='group_by'
   ?(groupKey?.k==='ref'?r.scope.get(groupKey.path[0]):r.row)?.selection?.origin
   :prior?.groupOrigin;
  if(grouping&&origin){
   for(const [name,row] of predicateScope){
    const selection:Selection|undefined=row.selection;
    if(!selection||selection.origin!==origin)continue;
    selections.set(selection.source,selection);
    predicateScope.set(name,ref(selection.source,row.at));
   }
  }
  const step=rewrite(operation,predicateScope,(reference)=>{
   const name=reference.path[0];
   if(input.existsPeers?.has(name))fail(reference,'The exists endpoint '+displayBinding(reference)+' is only in scope inside its predicate',{
    code:'exists-peer-scope',end:reference.end,
    reason:'exists 只按是否存在匹配筛选输入行，对端绑定仅在谓词内可见。',
    suggestion:'需要对端明细时用 connect 引入对端，并核对一对多关系是否会展开输入行。'
   });
   if(input.projectedInputs?.has(name))fail(reference,'Relation '+displayBinding(reference)+' is not an input of this plan',{
    code:'relation-scope',end:reference.end,
    reason:'投影后的字段属于新的结果，投影前的模型节点已离开当前作用域。',
    suggestion:'绑定 project 的结果，再用该绑定引用投影列。'
   });
  });
  if(operation.name==='order_by'&&r.stage.projected){
   const projection=r.steps.findLast(step=>step.name==='project');
   const fields:Node[]=projection?.args[0]?.fields??[];
   step.args=step.args.map((term:Node)=>{
    const ref=term.args?.[0];
    if(ref?.k!=='ref'||ref.path.length!==2||ref.path[0]==='out')return term;
    const field=fields.find(({value})=>value.k==='ref'&&value.path.length===2&&
     value.path[0]===ref.path[0]&&value.path[1]===ref.path[1]);
    if(field)return {...term,args:[{...ref,path:['out',field.name]}]};
    if(r.input||r.bindings.some(binding=>binding.value.unionSource))
     fail(ref,'排序字段 '+(ref.displayPath??ref.path).join('.')+' 未投影，请先将该成员投影为结果列。',{end:ref.end});
    return term;
   });
  }
  if(operation.name==='exists'){
   const removed=new Set(input.existsPeers);
   for(const name of endpoints){
    if(input.scope.has(name))continue;
    removed.add(name);
    r.scope.delete(name);
   }
   if(removed.size)r.existsPeers=removed;
  }
  if(operation.name==='connect'&&operation.peerName)r.row=r.scope.get(operation.peerName)!;
  if(grouping&&origin&&operation.name==='project'){
   r.steps.pop();
   r.steps.push(...expandGroup(origin,prior!,step,selections));
  }else r.steps.push(grouping&&origin?{...step,groupOrigin:origin}:step);
  const symbol=operation.name==='connect'&&operation.args[0];
  const relation=symbol&&model.relations?.[(symbol.k==='call'?symbol.args[0]:symbol).path?.[0]];
  const expands=relation&&(
   input.scope.has(operation.args[1]?.path?.[0])?relation.toCardinality:relation.fromCardinality
  ).startsWith('Many');
  r.stage=advanceStage(r.stage,step,!!expands);
  if(operation.name==='group_by')r.row=ref('out',operation.at);
  if(['project','cast_as','count_distinct','wide_per'].includes(operation.name)){
   r.projectedInputs=new Set([...r.projectedInputs??[],...r.scope.keys()]);
   r.orderingScope=r.scope;r.row=ref('out',operation.at);
   // A projected relation has only its own named output; source row names
   // remain lexical bindings but cannot silently turn into projected columns.
   r.scope=new Map();
  }
  if(operation.name!=='project'&&operation.name!=='order_by')r.orderingScope=undefined;
  r.dataset=dataset;
  r.key={};return r;
 }
 function expression(value:Node):Relation{
  const part=parts(value),binding=part.start.k==='alias'?part.start:undefined;
  const start=binding?.value??part.start,steps=part.steps;let relation:Relation;
  if(start.k==='call'&&start.name==='group_by')groupStart(start);
  if(start.k==='alias')relation=expression(start);
  else if(start.k==='ref'&&start.path.length===1)relation=useRelation(start.path[0],start);
  else if(start.k==='call'&&start.name==='union_all!'){
   const [target,list]=start.args;
   if(start.args.length!==2||target.k!=='ref'||target.path.length!==1||
      list.k!=='array'||list.items.length<2)
    fail(start,'Use union_all!(Type, [branch_a, branch_b, ...]) in query_remote!');
   const branches=list.items.map((branch:Node)=>{
    if(branch.k!=='ref'||branch.path.length!==1)fail(branch,'Bind the query branch with let before passing it to union_all!');
    const input=useRelation(branch.path[0],branch);
    if(input.dataset.alignedType===target.path[0]&&!target.traits?.length&&!input.dataset.counts&&input.dataset.container==='table'){
     const aligned=asColumns(input,branch);
     return {...ast(aligned),alignedSelection:aligned.row.selection,at:branch.at,end:branch.end};
    }
    if(input.input||input.dataset.schema==='columns'||input.start.k!=='ref')
     fail(branch,'union_all! requires a remote Dataset branch at its source identity grain',{
      code:'union-alignment',end:branch.end,
      suggestion:'在合并前为各数据集编写筛选，合并后再投影公共字段。'
     });
    const cast={...call('cast_as',[target],branch.at),end:branch.end,unionAlignment:true,branch,current:input.row};
    const plan=ast(apply(input,cast));
    return {...plan,at:branch.at,end:branch.end};
   });
   if(start.unionId&&branches.every((branch:Node)=>branch.bindings.length===1&&branch.steps.at(-1)?.unionAlignment&&
      branch.steps.slice(0,-1).every((step:Node)=>step.name==='filter'))){
    const row=alias(start.at);
    const selection=branches.map((branch:Node)=>({...branch.bindings[0].value.args[0],
     branchAlias:branch.start.path[0],branchFilters:branch.steps.slice(0,-1)}));
    const source={...start,name:'from',unionSource:true,args:[{...target,path:[start.unionId]},...selection]};
    relation={kind:'relation',bindings:[{k:'let',name:row.path[0],value:source,at:start.at}],start:row,steps:[],stage:{},
     scope:new Map(),row,dataset:{...sourceDataset,alignedType:target.path[0]},key:{}};
   }else relation={kind:'relation',bindings:[],start,input:{kind:'union_all',inputs:branches},steps:[],stage:{},
    scope:new Map(),row:ref('out',start.at),dataset:columnDataset,key:{}};
  }
  else if(start.k==='call'&&start.name==='from'){
   const alignedType=model.abstractDatasetUnions?.get(start.args[0]?.path?.[0])?.rowType;
   const a=alias(start.at);relation={kind:'relation',bindings:[{k:'let',name:a.path[0],value:start,at:start.at}],start:a,steps:[],stage:{},scope:new Map(),row:a,dataset:alignedType?{...sourceDataset,alignedType}:sourceDataset,key:{}};
  }else if(start.k==='call'&&start.name==='project')relation=apply(inputForProjection(start),start);
  else if(start.k==='call'&&start.name==='union_all')
   fail(start,'Use union_all!(Type, [branch_a, branch_b, ...]) in query_remote!');
  else if(start.k==='call'&&(sets.has(start.name)||start.name==='pair'))fail(start,start.name+' requires a pipeline input; use left |> '+start.name+'(right'+')');
  else fail(start,'A relation plan starts with a bound relation, from(...) or an unambiguous project({...})');
  if(binding){
   relation.scope.set(binding.name,relation.row);observe(relation,binding);locals.set(binding.name,relation);
  }
  for(const operation of steps){
   let step=operation;const bindings:Node[]=[];
   while(step.k==='alias'){bindings.unshift(step);step=step.value;}
   if(bindings.some(binding=>binding.peerPrefix))step={...step,wirePeer:true};
   relation=apply(relation,step);
   for(const binding of bindings){
    const peer=step.name==='connect'?relation.steps.at(-1)?.peerRow:undefined;
    const row=binding.peerPrefix
     ?{...ref('out',binding.at),peerPrefix:binding.peerPrefix,columns:binding.peerColumns}
     :peer??relation.row;
    relation.scope.set(binding.name,row);
    observe(relation,binding);
    locals.set(binding.name,relation);
   }
  }
  return relation;
 }
 const result=checkBindings(block,binding=>{
  const {start}=parts(binding.value);
  const plan= binding.value.k==='pipeline'||start.k==='alias'||start.k==='call'&&['from','project','pair','union_all!',...sets].includes(start.name)||start.k==='ref'&&start.path.length===1&&locals.get(start.path[0])?.kind==='relation';
  if(!plan&&usesRow(binding.value)){
   locals.set(binding.name,{kind:'rowExpression',expression:binding.value});
   return;
  }
  if(!plan){if(start.k==='call'&&start.name==='group_by')groupStart(start);const name=emit(rewrite(binding.value,new Map()),binding.name);definitions.at(-1)!.editorBinding=binding;locals.set(binding.name,{kind:'value',name});return;}
  const relation=expression(binding.value);
  relation.scope.set(binding.name,relation.row);
  observe(relation,binding);locals.set(binding.name,relation);
 },report,()=>expression({k:'pipeline',start:block.start,steps:block.steps,at:block.at}));
 if(result.dataset.schema==='members'||result.row.selection)fail(block,'Return a projected relation with named output fields');
 function finalizeSelections(plan:Node){
  for(const branch of plan.input?.inputs??[])finalizeSelections(branch);
  for(const step of plan.steps){
   const record=step.args?.[0];
   if(!record?.retainColumns)continue;
   record.fields=Array.from(record.retainColumns,(name)=>({k:'field',name,at:step.at,value:{k:'ref',path:['out',name],at:step.at}}));
   delete record.retainColumns;
  }
 }
 const plan=ast(result);
 finalizeSelections(plan);
 return [...definitions,{...declaration,value:plan}];
}
