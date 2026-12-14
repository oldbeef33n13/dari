import {Fault,type Node} from './syntax.ts';
import type {Diagnostic} from './diagnostics.ts';

// Resolve lexical relation bindings to a DAG of ordinary typed query plans.
// This phase resolves names and input dependencies; the compiler/model still owns typing.
type Scope=Map<string,Node>;
type Relation={
 kind:'relation';bindings:Node[];start:Node;steps:Node[];
 branches?:Node[];regroup?:boolean;editorBindings?:Node[];scope:Scope;orderingScope?:Scope;
 existsPeers?:ReadonlySet<string>;projectedInputs?:ReadonlySet<string>;row:Node;projected:boolean;key:object;
};
type Local=Relation|{kind:'value';name:string};
const ref=(name:string,at:number):Node=>({k:'ref',path:[name],at});
const call=(name:string,args:Node[],at:number):Node=>({k:'call',name,args,at});
function fail(n:Node,message:string,details:import('./syntax.ts').FaultDetails={}):never{throw new Fault(message,n.at,details);}
const display=(n:Node)=>String((n.displayPath??n.path)[0]);
const parts=(n:Node)=>n.k==='pipeline'?n:{start:n,steps:[],at:n.at};
const sets=new Set(['union','union_all','intersect','except']);
const joins=new Set(['join','inner_join','left_join','semi_join','anti_join']);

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
 const bind=(name:string)=>{const id='@local/'+next+++'/'+name;names.set(name,id);return id;};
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

export function hasPlanBindings(n:Node):boolean{
 return n.k==='query'&&!n.loweredBindings;
}

export function lowerPlanBindings(declaration:Node,fresh:()=>string,globals:ReadonlySet<string>=new Set(),isAbstractUnion:(symbol:string)=>boolean=()=>false):Node[]{
 const block=declaration.value,locals=new Map<string,Local>(),definitions:Node[]=[];
 let aliasIndex=0;const captures=new Map<string,string>();
 const alias=(at:number)=>ref('r'+aliasIndex++,at);
 function emit(value:Node,label:string):string{
  const name=fresh();definitions.push({k:'internal_plan',name,value,at:value.at,internal:true,owner:declaration.owner??declaration.name,label});return name;
 }
 function ast(r:Relation):Node{return {k:'query',bindings:r.bindings,start:r.start,branches:r.branches,regroup:r.regroup,steps:r.steps,editorBindings:r.editorBindings,at:block.at,end:block.end,loweredBindings:true};}
 function observe(r:Relation,b:Node){
  if(b.nameAt===undefined)return;
  r.editorBindings=[...r.editorBindings??[],{k:'ref',path:r.row.path,displayPath:[b.displayName??b.name],at:b.nameAt,after:r.steps.length}];
 }
 function rewrite(n:Node,scope:Scope,onMissing?:(reference:Node,local:Relation)=>void):Node{
  const child=(value:Node)=>rewrite(value,scope,onMissing);
  if(n.k==='ref'){
   const replacement=scope.get(n.path[0]);
   if(replacement)return {...n,path:[...replacement.path,...n.path.slice(1)],displayPath:n.displayPath??n.path};
   const local=locals.get(n.path[0]);
   if(local?.kind==='value')return {...n,path:[local.name,...n.path.slice(1)]};
   if(local?.kind==='relation'){
    onMissing?.(n,local);
    fail(n,'Relation '+display(n)+' is not an input of this plan',{code:'relation-scope',end:n.end});
   }
   if(globals.has(n.path[0])){
    let name=captures.get(n.path[0]);if(!name){name=emit(ref(n.path[0],n.at),n.path[0]);captures.set(n.path[0],name);}
    return {...n,path:[name,...n.path.slice(1)]};
   }
   if(n.path[0]==='out')fail(n,'Unknown binding out; bind a project result with let and use that name');
   return n;
  }
  if(n.k==='call')return {...n,args:n.args.map(child)};
  if(n.k==='binary')return {...n,left:child(n.left),right:child(n.right)};
  if(n.k==='unary')return {...n,value:child(n.value)};
  if(n.k==='object')return {...n,fields:n.fields.map((f:Node)=>({...f,value:child(f.value)}))};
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
  if(!local||local.kind!=='relation')fail(n,'Unknown relation binding '+display(n),{code:'relation-input',reason:'此算子需要当前查询块中的关系绑定',suggestion:'在当前查询块中用 let 绑定模型 Dataset 或已有查询管道，再传入该绑定。'});
  // Bindings are immutable: composing a plan never alters its sibling branches.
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
 function combine(left:Relation,n:Node):Relation{
  const pair=n.name==='pair',joined=joins.has(n.name),right=n.args[0];
  if(n.args.length!==(joined?2:1)||right?.k!=='ref'||right.path.length!==1)fail(n,n.name+' requires a pipeline input and a bound right relation'+(joined?', followed by a condition':''),{code:'relation-input',suggestion:'将左侧关系放在管道上，并使用当前查询块中的绑定 a |> '+n.name+'(b'+(joined?', a.id == b.id':'')+')'});
  const inputs=[left,useRelation(right.path[0],right)];
  if(inputs[0].key===inputs[1].key)fail(n,'Use distinct bound relation inputs; introduce a separate from(...) binding for a self join');
  if(pair){
   if(inputs.some(r=>r.projected||r.steps.length))fail(n,'pair requires two independent bound model nodes');
   const scope=new Map<string,Node>(),bindings=inputs.flatMap(r=>r.bindings);
   inputs.forEach(r=>{for(const [key,value]of r.scope)scope.set(key,value);});
   return {kind:'relation',bindings,start:call('pair',inputs.map(r=>r.row),n.at),steps:[],scope,row:inputs[0].row,projected:false,key:{}};
  }
  if(['semi_join','anti_join','inner_join','left_join'].includes(n.name)&&inputs.every(r=>r.projected)){
   const keys:Array<{left:string;right:string}>=[];
   function collect(condition:Node):void{
    if(condition.k==='binary'&&condition.op==='&&'){
     collect(condition.left);collect(condition.right);return;
    }
    if(condition.k!=='binary'||condition.op!=='==')
     fail(condition,'Remote identity joins require equality between projected key columns');
    const a=condition.left,b=condition.right;
    if(a.k!=='ref'||b.k!=='ref'||a.path.length!==2||b.path.length!==2)
     fail(condition,'Remote identity joins require equality between projected key columns');
    const forward=left.scope.has(a.path[0])&&inputs[1].scope.has(b.path[0]);
    const reverse=left.scope.has(b.path[0])&&inputs[1].scope.has(a.path[0]);
    if(forward===reverse)fail(condition,'Each join key comparison must identify one column from each input');
    keys.push(forward?{left:a.path[1],right:b.path[1]}:{left:b.path[1],right:a.path[1]});
   }
   collect(n.args[1]);
   const step={...n,name:'identity_join',keys,mode:n.name};
   return {...left,bindings:[],branches:inputs.map(ast),regroup:true,steps:[step],scope:['left_join','inner_join'].includes(n.name)?new Map():left.scope,orderingScope:undefined,key:{}};
  }
  return remoteUnsupported(n);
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
  function bind(node:Node,parent?:string):Node{
   const child=(v:Node)=>bind(v,parent);
   if(node.k==='call'&&node.name==='exists'){
    const slot=String(nextSlot++);
    const args=[...node.args];
    const endpoints=args.slice(1,3).map(v=>v.path?.[0]);
    const anchors=endpoints.filter(name=>parent?name===parent:input.scope.has(name));
    if(parent&&anchors.length!==1)fail(node,'Nested exists must bind the enclosing peer',{code:'nested-exists',end:node.end});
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
  return apply(rows,{...filter,args:[predicate]});
 }
 function apply(input:Relation,operation:Node):Relation{
  if(operation.name==='exists'&&!operation.slot)
   fail(operation,'Use filter(exists(...)) for an existence predicate',{code:'exists-expression',end:operation.end});
  if(operation.name==='not_exists')
   fail(operation,'Use filter(!exists(...)) for a negative existence predicate',{code:'exists-negation',end:operation.end});
  if(operation.name==='filter'&&operation.args.length===1&&findExists(operation.args[0]))
   return existenceFilter(input,operation,operation.args[0]);
  if(operation.name==='union_all'){
   fail(operation,'Remote union_all requires an explicit row type',{
    code:'remote-union-type',end:operation.end,
    suggestion:'同一公共类型的多个数据集用 from_union!(Type, [Dataset, ...])。分支需要独立筛选时，用 union_all!(Type, [a, b, ...])，随后投影公共字段。'
   });
  }
  if(input.steps.at(-1)?.name==='into_opt')fail(operation,'into_opt must end the query');
  if(joins.has(operation.name)||sets.has(operation.name)||operation.name==='pair')return combine(input,operation);
  if(input.steps.some(s=>s.name==='pivot'))fail(operation,'pivot is terminal');
  if(operation.name==='pivot'){
   const limit=input.steps.find(step=>step.name==='nth'||step.name==='top'||step.name==='truncate');
   if(limit){
    const options=operation.args[0];
    const fields:Node[]=options?.k==='object'?options.fields:[];
    const hasRanking=fields.some(field=>field.name==='rank_columns');
    const series=fields.find(field=>field.name==='columns')?.value;
    const metric=fields.find(field=>field.name==='values')?.value;
    const ranking=series?.k==='projection'&&series.path.length===1&&metric?.k==='projection'&&metric.path.length===1
     ?'rank_columns: [desc(window_measure($.'+metric.path[0]+')), asc($.'+series.path[0]+')]'
     :'rank_columns，见 help::FIGURES_SERIES';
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
   if(!r.projected)
    fail(operation,'lookup_identity requires a projected remote result');
   const step=rewrite(operation,r.scope);
   // A keyed label lookup preserves rows. Keep counted selection on the final
   // relation so the count and its parameters use the same input as the page.
   const counted=r.steps.at(-1)?.name==='truncate'&&r.steps.at(-2)?.name==='order_by';
   const source=counted?{...r,steps:r.steps.slice(0,-2)}:r;
   return {...r,bindings:[],branches:[ast(source)],regroup:true,
    steps:counted?[step,...r.steps.slice(-2)]:[step],key:{}};
  }
  if(operation.name==='distinct'&&r.projected&&
     !r.steps.some(step=>['top','nth','truncate','take_opt'].includes(step.name))){
   if(operation.args.length)fail(operation,'distinct accepts no arguments');
   if(r.branches)return {...r,steps:[...r.steps,operation],key:{}};
   return {...r,bindings:[],branches:[ast(r)],regroup:true,steps:[operation],key:{}};
  }
  if(operation.name==='filter'&&r.steps.some(step=>step.name==='truncate_per')){
   fail(operation,'Use top_per when filtering the selected rows',{
    code:'remote-ranked-filter',end:operation.end,
    reason:'truncate_per 报告每组截取前的总数和实际展示数，筛掉入选行后会改变实际展示数。'
   });
  }
  const endpoints=new Map<string,Node>();
  if((operation.name==='connect'||operation.name==='exists')&&!r.projected){
   const args=operation.args;
   if((operation.name==='exists'?![4,5].includes(args.length):args.length!==3)||args.slice(1,3).some((v:Node)=>v.k!=='ref'||v.path.length!==1))fail(operation,operation.name+' requires a Relation symbol and two bound nodes'+(operation.name==='exists'?' followed by a peer predicate':''));
   for(const endpoint of args.slice(1,3)){
    const name=endpoint.path[0];
    if(!r.scope.has(name)){
     const other=useRelation(name,endpoint);
     if(other.projected||other.steps.length)fail(endpoint,'connect endpoints must be bound model nodes');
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
    endpoints.set(name,endpoint);
   }
  }
  if(r.projected){
   const last=r.steps.at(-1)?.name;
   const clause=operation.name;
   const followsSelection=r.steps.some(step=>['truncate','top','nth','take_opt'].includes(step.name));
   const projectedLeaf=!followsSelection&&!r.branches&&last==='project'&&['group_by','project','filter','top_per','truncate_per'].includes(clause);
   if(projectedLeaf)r={...r,bindings:[],branches:[ast(r)],regroup:true,steps:[]};
   const projectedOperators=['order_by','top_per','truncate_per','cast_as','truncate','top','nth','take_opt','pivot','count_distinct'];
   const consumesBranches=r.branches&&['group_by','project','filter'].includes(clause);
   const selectsCastFields=clause==='project'&&last==='cast_as';
   const selectsRankedFields=clause==='project'&&(last==='top'||last==='truncate');
   if(clause!=='into_opt'&&!selectsRankedFields&&(followsSelection||(!projectedOperators.includes(clause)&&!consumesBranches&&!selectsCastFields))){
    remoteUnsupported(operation);
   }
  }
  const operationScope=operation.name==='order_by'?new Map([...r.orderingScope??[],...r.scope]):r.scope;
  const step=rewrite(operation,operationScope,(reference,local)=>{
   const name=reference.path[0];
   const endpoint=[...endpoints].find(([key])=>operationScope.get(key)?.path[0]===local.row.path[0])?.[1];
   if(endpoint)fail(reference,'Use the registered endpoint '+display(endpoint)+' in '+operation.name,{
    code:'relation-endpoint-alias',end:reference.end,
    reason:display(reference)+' 和 '+display(endpoint)+' 指向同一个节点。当前操作通过端点名 '+display(endpoint)+' 引入该节点。',
    suggestion:'在当前操作中用 '+display(endpoint)+' 引用该端点。'
   });
   if(input.existsPeers?.has(name))fail(reference,'The exists endpoint '+display(reference)+' is only in scope inside its predicate',{
    code:'exists-peer-scope',end:reference.end,
    reason:'exists 只按是否存在匹配筛选输入行，对端绑定仅在谓词内可见。',
    suggestion:'需要对端明细时用 connect 引入对端，并核对一对多关系是否会展开输入行。'
   });
   if(input.projectedInputs?.has(name))fail(reference,'Relation '+display(reference)+' is not an input of this plan',{
    code:'relation-scope',end:reference.end,
    reason:'投影后的字段属于新的结果，投影前的模型节点已离开当前作用域。',
    suggestion:'绑定 project 的结果，再用该绑定引用投影列。'
   });
  });
  if(operation.name==='exists'){
   const removed=new Set(input.existsPeers);
   for(const name of endpoints.keys()){
    if(input.scope.has(name))continue;
    removed.add(name);
    r.scope.delete(name);
   }
   if(removed.size)r.existsPeers=removed;
  }
  if(operation.name==='connect'){
   const endpoints=step.args.slice(1);
   const peer=endpoints.find((v:Node)=>v.path[0]!==r.row.path[0]);
   if(peer)r.row=peer;
  }
  r.steps.push(step);
  if(operation.name==='group_by')r.row=ref('out',operation.at);
  if(operation.name==='project'||operation.name==='cast_as'){
   r.projectedInputs=new Set([...r.projectedInputs??[],...r.scope.keys()]);
   r.orderingScope=r.scope;r.projected=true;r.row=ref('out',operation.at);
   // A projected relation has only its own named output; source row names
   // remain lexical bindings but cannot silently turn into projected columns.
   r.scope=new Map();
  }
  if(operation.name!=='project'&&operation.name!=='order_by')r.orderingScope=undefined;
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
    if(input.branches||input.projected||input.start.k!=='ref')
     fail(branch,'union_all! requires a remote Dataset branch at its source identity grain',{
      code:'union-alignment',end:branch.end,
      suggestion:'在合并前为各数据集编写筛选，合并后再投影公共字段。'
     });
    const cast={...call('cast_as',[target],branch.at),end:branch.end,unionAlignment:true,branch,current:input.row};
    const plan=ast(apply(input,cast));
    return {...plan,at:branch.at,end:branch.end};
   });
   relation={kind:'relation',bindings:[],start,branches,steps:[],
    scope:new Map(),row:ref('out',start.at),projected:true,key:{}};
  }
  else if(start.k==='call'&&start.name==='from'){
   const a=alias(start.at);relation={kind:'relation',bindings:[{k:'let',name:a.path[0],value:start,at:start.at}],start:a,steps:[],scope:new Map(),row:a,projected:false,key:{}};
  }else if(start.k==='call'&&start.name==='project')relation=apply(inputForProjection(start),start);
  else if(start.k==='call'&&start.name==='union_all')
   fail(start,'Use union_all!(Type, [branch_a, branch_b, ...]) in query_remote!');
  else if(start.k==='call'&&(joins.has(start.name)||sets.has(start.name)||start.name==='pair'))fail(start,start.name+' requires a pipeline input; use left |> '+start.name+'(right'+(joins.has(start.name)?', condition':'')+')');
  else fail(start,'A relation plan starts with a bound relation, from(...) or an unambiguous project({...})');
  if(binding){
   relation.scope.set(binding.name,relation.row);observe(relation,binding);locals.set(binding.name,relation);
  }
  for(const operation of steps){
   let step=operation;const bindings:Node[]=[];
   while(step.k==='alias'){bindings.unshift(step);step=step.value;}
   relation=apply(relation,step);
   for(const binding of bindings){relation.scope.set(binding.name,relation.row);observe(relation,binding);locals.set(binding.name,relation);}
  }
  return relation;
 }
 for(const binding of block.bindings){
  const {start}=parts(binding.value);
  const plan= binding.value.k==='pipeline'||start.k==='alias'||start.k==='call'&&['from','project','pair','union_all!',...joins,...sets].includes(start.name)||start.k==='ref'&&locals.get(start.path[0])?.kind==='relation';
  if(!plan){if(start.k==='call'&&start.name==='group_by')groupStart(start);const name=emit(rewrite(binding.value,new Map()),binding.name);definitions.at(-1)!.editorBinding=binding;locals.set(binding.name,{kind:'value',name});continue;}
  const relation=expression(binding.value);
  relation.scope.set(binding.name,relation.row);
  observe(relation,binding);locals.set(binding.name,relation);
 }
 const result=expression({k:'pipeline',start:block.start,steps:block.steps,at:block.at});
 if(!result.projected)fail(block,'Return a projected relation with named output fields');
 return [...definitions,{...declaration,value:ast(result)}];
}
