import {evidenceMembers} from './dataset.ts';
import type {DatasetSymbol} from './model.ts';
import type {Node} from './syntax.ts';

// A source is a lexical node, not a dataset id. Two occurrences of the same
// dataset cannot contribute different parts of a composite identity.
type Origin = {source:string; member:string};
type Columns = Map<string,Origin|undefined>;
export type RowLineage = {
 columns:Columns;
 peers:string[];
};

export function rowLineage(datasets:ReadonlyMap<string,DatasetSymbol>,sources:ReadonlyMap<string,string>){
 const rows=new Map<string,RowLineage>();
 const groups=new Map<string,Columns>();

 function origin(value:Node):Origin|undefined {
  if(value.k==='call'&&['allow_none','deny_none'].includes(value.name))return value.args[0]&&origin(value.args[0]);
  if(value.k!=='ref'||value.path.length<2)return;
  const [name,...path]=value.path;
  const group=groups.get(name);
  if(group)return group.get(path.join('.'));
  const row=rows.get(name);
  if(row)return row.columns.has(path[0])?row.columns.get(path[0]):peerOrigin(row,path[0])??undefined;
  const source=sources.get(name)??name;
  if(datasets.has(source))return {source,member:path[0]};
 }

 function peerOrigin(row:RowLineage,member:string){
  const matches=row.peers.filter(source=>Object.hasOwn(datasets.get(source)!.members,member));
  if(matches.length>1)return null;
  if(matches.length===1)return {source:matches[0],member};
 }

 function sourceRow(source:string):RowLineage {
  const columns:Columns=new Map();
  for(const member of evidenceMembers(datasets.get(source)))columns.set(member,{source,member});
  return {columns,peers:[]};
 }

 function join(left:RowLineage,right:RowLineage,identityMatch:boolean):RowLineage {
  const columns=new Map([...right.columns,...left.columns]);
  // Only an inner identity match with a single role on each side identifies
  // both occurrences. Outer joins and named edges keep independent roles.
  if(identityMatch){
   const a=endpoints(left),b=endpoints(right);
   if(a.length===1&&b.length===1&&a[0].dataset.id===b[0].dataset.id){
    for(const [alias,column] of columns){
     if(column?.source===b[0].name)columns.set(alias,{...column,source:a[0].name});
    }
   }
  }
  // A shared join key is emitted once, using the left column's provenance.
  return {columns,peers:[...left.peers,...right.peers]};
 }

 function grouping(arg:Node):Columns {
  const columns:Columns=new Map();
  function add(name:string,value:Node):void{
   if(value.k==='call'&&['deny_none','allow_none'].includes(value.name)&&value.args.length===1)return add(name,value.args[0]);
   if(value.k==='object'){
    for(const field of value.fields)add(name?name+'.'+field.name:field.name,field.value);
   }else if(value.k==='ref'&&value.path.length===1){
    const source=sources.get(value.path[0])??value.path[0];
    const projected=rows.get(value.path[0]);
    if(projected){
     for(const [key,column] of projected.columns)columns.set(name?name+'.'+key:key,column);
     return;
    }
    const keys=datasets.get(source)?.identityKeys??[];
    if(name&&keys.length===1)columns.set(name,{source,member:keys[0]});
    for(const member of keys){
     columns.set(name?name+'.'+member:member,{source,member});
    }
   }else columns.set(name,origin(value));
  }
  add('',arg);
  // A unique flat spelling denotes the same component as the nested key.
  // Never substitute a component for a declared top-level field.
  const flat:Columns=new Map();
  for(const field of arg.fields??[]){
   const value=field.value;
   const record=value.k==='call'&&['deny_none','allow_none'].includes(value.name)?value.args[0]:value;
   for(const part of record?.fields??[]){
    const key=part.name;
    flat.set(key,flat.has(key)?undefined:columns.get(field.name+'.'+key));
   }
  }
  for(const [key,column] of flat)if(!columns.has(key))columns.set(key,column);
  return columns;
 }

 function project(record:Node):RowLineage {
  const columns:Columns=new Map();
  for(const field of record?.fields??[])columns.set(field.name,origin(field.value));
  return {columns,peers:[]};
 }

 // Candidates only. The model verifies nullability, key provenance and
 // multiplicity independently on the compiled inputs.
 function endpoints(row:RowLineage){
  const bySource=new Map<string,Map<string,string>>();
  for(const [alias,column] of row.columns){
   if(!column)continue;
   const keys=bySource.get(column.source)??new Map<string,string>();
   keys.set(column.member,alias);
   bySource.set(column.source,keys);
  }
  const result=row.peers.map(name=>({dataset:datasets.get(name)!,name,keys:new Map<string,string>()}));
  for(const [name,keys] of bySource){
   const dataset=datasets.get(name)!;
   if(dataset.identityKeys?.length&&dataset.identityKeys.every(key=>keys.has(key)))result.push({dataset,name,keys});
  }
  return result;
 }
 return {rows,groups,grouping,project,endpoints,peerOrigin,join,sourceRow};
}
