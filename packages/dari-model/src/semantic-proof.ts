import {parse,Fault,type Node} from '@local/dari-core';
import {createHash} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';

import type {Expression} from './count-constraints.ts';
export type BranchIntent={
  hierarchy?:{columns:string[];optional:boolean[];identity:string};
  aggregate?:{operation:string;column?:string;dimension?:{column:string;missing:string;direction:string;limit?:number}};
  source?:string;distinct:boolean;filters:number;
  comparison?:{columns:string[];expression:Expression;index:number};
};
export type QueryContract={reference:string;unit?:string;label?:string;branches:BranchIntent[]};
export type CountContract=QueryContract;
export type SemanticProof=
  |{status:'PROVEN';fingerprint:string}
  |{status:'MISMATCH'|'UNPROVEN'|'AMBIGUOUS';reason:string};
type Scope=Map<string,string>;
const locations=new Set(['at','end','sourceStart','nameAt','keyEnd','sourceText']);

// Normalize only lexical binders. Never rename a dataset, field, projected
// member, operator, external reference or arbitrary string. Reject shadowing.
function bind(scope:Scope,name:string,kind:string){
  if(scope.has(name))throw Error('shadowing');
  const symbol=kind+new Set(scope.values()).size;
  scope.set(name,symbol);
  return symbol;
}
function shape(node:any,scope:Scope):any{
  if(node===null||typeof node!=='object')return node;
  if(Array.isArray(node))return node.map(x=>shape(x,scope));
  if(node.k==='query'){
    const local=new Map(scope);
    const bindings=node.bindings.flatMap((b:Node)=>{
      if(b.value.k==='ref'&&b.value.path.length===1&&local.has(b.value.path[0])){
        if(local.has(b.name))throw Error('shadowing');
        local.set(b.name,local.get(b.value.path[0])!);
        return [];
      }
      const value=shape(b.value,local);
      return shapeRecord({...b,name:bind(local,b.name,'@local')},local,{value});
    });
    return shapeRecord(node,local,{bindings});
  }
  if(node.k==='ref'&&scope.has(node.path[0]))
    return shapeRecord(node,scope,{path:[scope.get(node.path[0]),...node.path.slice(1)]});
  if(node.k==='call'&&node.name==='filter'&&node.args.length===1){
    const predicate=node.args[0];
    if(predicate.k==='call'&&predicate.name==='unwrap_or'&&predicate.args.length===2&&
       predicate.args[1].k==='literal'&&predicate.args[1].value===false)
      return shapeRecord({...node,args:[{...predicate,name:'deny_none',args:[predicate.args[0]]}]},scope);
  }
  return shapeRecord(node,scope);
}
function shapeRecord(node:Node,scope:Scope,overrides:Record<string,unknown>={}){
  return Object.fromEntries(Object.entries(node).filter(([key])=>!locations.has(key))
    .map(([key,value])=>[key,Object.hasOwn(overrides,key)?overrides[key]:shape(value,scope)]));
}
function paragraph(node:Node,contract?:CountContract){
  if(node.k!=='element'||node.name!=='p')return;
  const children:Node[]=[];
  for(const item of node.children){
    const previous=children.at(-1);
    if(previous?.k==='literal'&&previous.literal==='String'&&item.k==='literal'&&item.literal==='String')
      previous.value+=item.value;
    else children.push(item);
  }
  const unit=contract?.unit,label=contract?.label,last=children.at(-1);
  if(unit&&label&&last?.k==='literal'&&last.literal==='String'&&
     (last.value===' '+unit+label||last.value==='0 '+unit+label))last.value=last.value.slice(0,-label.length);
  node.children=children;
}
export function executionContract(source:string,contract?:CountContract){
  if(!source||source.length>65536)throw Error('budget');
  const scope:Scope=new Map();
  return parse(source).map(n=>{
    if(n.k!=='declaration'||!['data','answer'].includes(n.declarationKind))throw Error('unsupported');
    if(n.declarationKind==='answer'&&n.value.k==='tree'){
      for(const child of n.value.root.children??[])if(child.k==='if'){
        for(const item of [...child.yes,...child.no])paragraph(item,contract);
      }
    }
    const value=shape(n.value,scope);
    const name=n.declarationKind==='data'?bind(scope,n.name,'@data'):n.name;
    return shapeRecord(n,scope,{name,value});
  });
}
// Independent check of N's declared public source and the original typed
// comparisons, even when a compiler regression also changes the reference.
function branchMatches(query:Node,intent:BranchIntent){
  const first=query.bindings[0];
  if(intent.source&&(first.value.name!=='from'||first.value.args[0]?.path?.[0]!==intent.source))return false;
  const steps:Node[]=[...query.bindings.flatMap((b:Node)=>b.value.steps??[]),...query.steps];
  const groups=steps.filter(x=>x.name==='group_by');
  const spec=intent.aggregate;
  if(intent.hierarchy){
    const {columns,optional,identity}=intent.hierarchy;
    const keys=groups[0]?.args[0]?.fields,grain=groups[1]?.args[0]?.fields;
    const projects=steps.filter(x=>x.name==='project');
    const measure=projects.at(-1)?.args[0]?.fields?.at(-1)?.value;
    if(!intent.distinct||groups.length!==2||keys?.length!==columns.length+1||
      grain?.length!==columns.length||projects.length!==2||measure?.name!=='count'||measure.args.length||
      !isDeepStrictEqual(keys.at(-1).value.path,[first.name,identity])||
      steps.find(x=>x.name==='order_by')?.args.length!==columns.length||
      columns.some((column,i)=>{
        const expr=keys[i].value;
        const field=expr.name==='allow_none'?expr.args[0]:expr;
        // Normalized aliases differ from source spelling. Bind through declaration order.
        const [alias,key]=column.split('.');
        const owner=query.bindings.find((b:Node)=>b.name===field.path?.[0]);
        return (expr.name==='allow_none')!==optional[i]||!owner||field.path?.[1]!==key||grain[i].value.path?.[1]!=='k'+i||
          owner.name!==(alias==='d'?first.name:query.bindings[1].name);
      }))return false;
  }else if(spec){
    const dim=spec.dimension;
    const fields=steps.find(x=>x.name==='project')?.args[0]?.fields;
    const measure=fields?.at(-1)?.value;
    if(groups.length!==1||fields?.length!==(dim?2:1)||measure?.name!==spec.operation||
       measure.args.length!==(spec.column?1:0)||spec.column&&
       !isDeepStrictEqual(measure.args[0].path,[first.name,spec.column]))return false;
    const keys=groups[0].args[0].fields;
    if(dim){
      const key=keys?.[0]?.value;
      const sort=steps.find(x=>x.name==='order_by')?.args;
      const top=steps.filter(x=>x.name==='top');
      if(keys?.length!==1||key?.name!==dim.missing||
        !isDeepStrictEqual(key.args[0].path,[first.name,dim.column])||
        sort?.length!==2||sort[0].name!==dim.direction||sort[0].args[0].path?.[1]!=='n'||
        sort[1].name!=='asc'||sort[1].args[0].path?.[1]!=='key'||
        top.length!==Number(dim.limit!==undefined)||top[0]?.args[0]?.value!==dim.limit)return false;
    }else if(keys?.length!==0||steps.at(-1)?.name!=='into_opt')return false;
  }else{
    const final=steps.at(-2)?.args[0]?.fields;
    if(groups.length!==(intent.distinct?2:1)||groups.at(-1)?.args[0]?.fields?.length!==0||
       steps.at(-1)?.name!=='into_opt'||steps.at(-2)?.name!=='project'||final?.length!==1||
       final[0].value.name!=='count'||final[0].value.args.length!==0)return false;
  }
  const filters=steps.filter(x=>x.name==='filter');
  if(filters.length!==intent.filters)return false;
  const c=intent.comparison;
  if(!c)return true;
  const terms:unknown[]=[],joins:string[]=[];
  function visit(n:Node):boolean{
    if(n.k==='binary'&&(n.op==='&&'||n.op==='||')){
      if(!visit(n.left))return false;
      joins.push(n.op==='&&'?'and':'or');
      return visit(n.right);
    }
    if(n.k!=='call'||n.name!=='deny_none'||n.args.length!==1)return false;
    const a=n.args[0],binary=a.k==='binary';
    const left=binary?a.left:a.args?.[0],right=binary?a.right:a.args?.[1];
    if(left?.k!=='ref'||left.path.length!==2||left.path[0]!==first.name)return false;
    const op=binary?new Map([['==','eq'],['!=','ne'],['>','gt'],['>=','ge'],['<','lt'],['<=','le']]).get(a.op)
      :a.name==='contains'?'contains':a.name==='not_contains'?'excludes':undefined;
    const value=right?.k==='literal'?right.value:right?.k==='unary'&&right.op==='-'?-right.value.value:undefined;
    terms.push([left.path[1],op,value]);
    return true;
  }
  return visit(filters[c.index].args[0])&&isDeepStrictEqual(joins,c.expression.joins)&&
    isDeepStrictEqual(terms,c.expression.terms.map((t,i)=>[c.columns[i],t.op,t.value]));
}
export function proveQuery(contract:QueryContract|undefined,source:string,question?:string):SemanticProof{
  if(question)return {status:'AMBIGUOUS',reason:question};
  if(!contract)return {status:'UNPROVEN',reason:'缺少完整查询证据，请确认主体、范围、时间及计数口径。'};
  try{
    const expected=executionContract(contract.reference,contract);
    let actual:ReturnType<typeof executionContract>;
    try{
      actual=executionContract(source,contract);
    }catch(error){
      if(!(error instanceof Fault))throw error;
      const prefix=source.slice(0,error.at);
      const line=prefix.split('\n').length,column=prefix.length-prefix.lastIndexOf('\n');
      return {status:'UNPROVEN',reason:'DARI 语法错误 L'+line+':'+column+
        '。用 # 写行注释，不能用 //。每个 data 后须有变量名和赋值，不要单独写 data。修正后重新检查。'};
    }
    if(!expected.length||expected.at(-1)?.declarationKind!=='answer'||!expected.some(n=>(n.value as Node).k==='query'))
      throw Error('invalid contract');
    const queries=actual.map(n=>n.value as Node).filter(n=>n.k==='query');
    if(queries.length!==contract.branches.length||queries.some((q,i)=>!branchMatches(q,contract.branches[i])))
      return {status:'MISMATCH',reason:'主体、聚合、粒度、排序或原文比较不一致，请核对字段、比较方式、值和逻辑。'};
    if(!isDeepStrictEqual(expected,actual)){
      const i=expected.findIndex((n,index)=>!isDeepStrictEqual(n,actual[index]));
      const reason=i<0?'存在多余声明':expected[i].declarationKind==='answer'?'答案引用、空值或单位不一致':
        '第 '+(i+1)+' 个声明不一致，请核对来源、比较、逻辑、分组、身份与聚合';
      return {status:'MISMATCH',reason};
    }
    return {status:'PROVEN',fingerprint:createHash('sha256').update(JSON.stringify(expected)).digest('hex')};
  }catch{
    return {status:'UNPROVEN',reason:'无法解析或超出支持的查询证明范围，请检查原稿，不能省略要求。'};
  }
}

// Compatibility for G28/G29 consumers.
export const proveCount=proveQuery;
