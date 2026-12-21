import {intentInputs,scanSource} from '@local/dari-core';
import {
 decodeTableRows,encodeIntent,proofTarget,same,verifyReceipt,
 type Binding,type CategorySource,type IntentType,type ModelCheckPort,type ModelExecutionPort,type Program,
 type QueryExprType,type SqlRow,type TableSource,type Type
} from '@local/dari-core';
import {deviceProjection,unionPageIntent} from './union-page.ts';

import {deviceKind,entityRule} from './entity-catalog.ts';
import {resourceKinds} from './device-profile.ts';
import {siteAlarmPolicy,siteAlarmShape,type SiteAlarmAddress} from './site-alarm-drill.ts';

export type EntityColumn={domain:string;index:number;kind?:string};
type Selection={id:string}|null;
export type TableProfiles={
 internalBreakdown?:{column:number;groups:SiteAlarmAddress[];declarationAt?:number};
 internalEntities?:(EntityColumn&{ids:(string|null)[];kinds?:(string|null)[]})[];
 // Compatibility for callers of the original internalDevices projection.
 internalProfileColumn?:number;internalDevices?:Selection[];
 internalAlarmColumn?:number;internalAlarms?:Selection[];
};
type Link=EntityColumn&{key:string;kindKey?:string;checkOwner?:boolean};
type Projection={intent:IntentType;hidden:string[];links:Link[];missing?:Link[]};
const unwrap=(e:QueryExprType|undefined)=>e?.kind==='call'&&e.name==='deny_none'?e.args[0]:e;

// Resolve a projected field back to its checked member. Only identity columns
// that already belong to a group can identify that group. Never change its grain.
export function profileProjection(q:IntentType,keys:string[],union=false,checker?:ModelCheckPort):Projection{
 const out:Projection={intent:q,hidden:[],links:[]};
 if(union){
  const device=deviceProjection(q,keys);
  if(device)out.links.push({...device,domain:'device'});
  return out;
 }
 if(q.source.kind==='scan'?scanSource(q).pair:!['regroup','lookup_identity'].includes(q.source.kind))return out;
 const lookup=q.steps[0];
 if(lookup?.kind==='lookup_identity'&&q.source.kind==='lookup_identity'&&q.steps.slice(1).every(s=>['filter','order_by','take'].includes(s.kind))){
  const index=keys.indexOf(lookup.label);
  const grouped=q.source.inputs[0],source=intentInputs(grouped)?.[0];
  if(index>=0&&intentInputs(grouped)?.length===1&&source?.source.kind==='scan'&&source.source.nodes[scanSource(source).root]?.dataset.symbol==='ic::CurrentAlarm::SOURCE')
   out.links.push({index,key:lookup.identity,kindKey:lookup.domain,domain:'device'});
  return out;
 }
 const leaf=intentInputs(q)?.[0]??q;
 if(leaf.source.kind!=='scan'||scanSource(leaf).pair)return out;
 // Sorting or limiting an already projected join may introduce an outer
 // query with no projection. Its columns are the inner record unchanged.
 // Keep the wrapper (including all predicates and limits) and attach the
 // verified keys to the inner read only. Never cross a regroup or union.
 if(leaf!==q&&q.steps.every(s=>['filter','order_by','take'].includes(s.kind))){
  const projection=profileProjection(leaf,keys,false,checker);
  return {...projection,intent:{...q,source:{kind:'regroup',inputs:[projection.intent]}}};
 }
 const data=scanSource(leaf).nodes[scanSource(leaf).root]?.dataset;
 const project=leaf.steps.find(s=>s.kind==='project'),outer=q.steps.find(s=>s.kind==='project');
 if(!data||project?.value.kind!=='record'||outer?.value.kind!=='record')return out;
 const input=project.value.fields,columns=outer.value.fields;
 const grouped=q.steps.find(s=>s.kind==='group_by');
 const group=grouped?.value.kind==='record'?grouped.value.fields:undefined;
 function field(e:QueryExprType|undefined){
  let ref=unwrap(e);
  if(leaf===q)return ref;
  if(ref?.kind!=='output')return;
  if(grouped)ref=unwrap(group?.[ref.name]);
  return ref?.kind==='output'?unwrap(input[ref.name]):undefined;
 }
 function identity(expression:QueryExprType){
  const ref=field(expression);
  if(ref?.kind!=='member')return;
  const ds=scanSource(leaf).nodes[ref.node]?.dataset;
  if(!ds||ds.id!==ref.member.owner)return;
  const rule=entityRule(ds.symbol,ref.member.symbol);
  const key=rule?.identity??(ds.identityKeys?.length===1?ds.identityKeys[0]:undefined);
  if(rule&&key&&ds.members[key]?.capabilities?.projectable)
   return {domain:rule.domain,node:ref.node,key};
 }
 function mainName(expression:QueryExprType):boolean{
  if(expression?.kind==='call'&&expression.name==='or')return expression.args.every(mainName);
  const match=identity(expression);
  return match?.domain==='device'&&leaf.steps.some(s=>s.kind==='connect'&&s.from===scanSource(leaf).root&&s.to===match.node&&
   s.relation.symbol.startsWith('ic::ALARM_MAIN_')&&['One','Optional'].includes(s.relation.toCardinality));
 }
 const canAdd=!grouped&&[leaf,q].every(part=>part.steps.every(s=>
  ['filter','connect','exists','project','order_by','take'].includes(s.kind)))&&
  ![...Object.keys(input),...Object.keys(columns)].some(key=>key.toLowerCase().startsWith('__dari_entity_'));
 const extra:Record<string,QueryExprType>={},inner:Record<string,QueryExprType>={};
 function projectKey(node:number,key:string):QueryExprType{
  const value:QueryExprType={kind:'member',node,member:nodes[node].dataset.members[key]};
  if(leaf===q)return value;
  const name='__dari_entity_src_'+node+'_'+key;
  inner[name]=value;
  return {kind:'output',name};
 }
 // A link's port DN may refer to a non-network port. The optional model
 // relation proves the port exists, and its parent must match the same end.
 // No extra lookup per row, no change in the number of rows.
 const nodes=scanSource(leaf).nodes.slice(),joins:IntentType['steps']=[];
 const ends=new Map<string,number>();
 type Ref=NonNullable<ReturnType<typeof identity>>;
 function endpoint({node,key}:Ref){
  const end=key==='a_port_dn'?'A':'Z';
  const dataset=checker?.datasets['ic::NetworkPort::SOURCE'];
  const relation=checker?.relations?.['ic::NETWORK_PORT_AT_LINK_'+end+'_END'];
  if(!dataset||relation?.from!==dataset.id||relation.to!==scanSource(leaf).nodes[node].dataset.id||
   !['Optional','One'].includes(relation.fromCardinality)||!relation.toIdentityDeterminesJoin)return;
  const code=node+end;
  let index=ends.get(code);
  if(index===undefined){
   index=nodes.length;
   ends.set(code,index);
   nodes.push({kind:'node',index,id:'node_'+index,dataset});
   joins.push({kind:'connect',relation,from:index,to:node,allowMissing:true,id:''});
  }
  return [projectKey(index,'port_id'),projectKey(index,'ref_parent_ne'),projectKey(node,end.toLowerCase()+'_ne_res_id')];
 }
 function bindPort(index:number,key:string,first:Ref,second?:Ref,condition?:QueryExprType){
  const a=endpoint(first),b=second&&endpoint(second);
  if(!a||second&&!b)return;
  [key,key+'_owner',key+'_device'].forEach((name,i)=>{
   extra[name]=condition&&b?{kind:'call',name:'case_when',args:[condition,a[i],b[i]]}:a[i];
  });
  out.links.push({domain:'port',index,key,checkOwner:true});
 }
 // Aliases and column order may differ between views of the same query.
 // Derive every supplemental key from the source projection order.
 for(const [ordinal,name] of Object.keys(columns).entries()){
  const index=keys.indexOf(name);
  if(index<0)continue;
  const e=columns[name],alias='__dari_entity_'+ordinal;
  if(canAdd&&e.kind==='call'&&e.name==='case_when'&&e.args.length===3){
   // A peer/local port is often a CASE over the A and Z endpoints. Repeat
   // the exact checked predicate over their IDs rather than comparing labels.
   const left=identity(e.args[1]),right=identity(e.args[2]);
   if(left&&right&&left.domain===right.domain&&left.node===right.node&&
      scanSource(leaf).nodes[left.node].dataset.symbol==='ic::PhysicalLink::SOURCE'){
    if(left.domain==='port'){bindPort(index,alias,left,right,e.args[0]);continue;}
    extra[alias]={...e,args:[e.args[0],projectKey(left.node,left.key),projectKey(right.node,right.key)]};
    out.links.push({index,key:alias,domain:left.domain});
   }
   continue;
  }
  const match=data.symbol==='ic::CurrentAlarm::SOURCE'&&mainName(e)?
   {domain:'device',node:scanSource(leaf).root,key:'main_device_id'}:identity(e);
  if(!match)continue;
  const {key,node,domain}=match;
  if(domain==='port'&&scanSource(leaf).nodes[node].dataset.symbol==='ic::PhysicalLink::SOURCE'){
   if(canAdd)bindPort(index,alias,match);
   continue;
  }
  const kind=domain==='device'?deviceKind(scanSource(leaf).nodes[node].dataset.symbol):undefined;
  const projected=(member:string)=>Object.keys(columns).find(k=>{
   const ref=field(columns[k]);
   return ref?.kind==='member'&&ref.node===node&&ref.member.symbol===member;
  });
  const existing=projected(key);
  if(!existing&&!canAdd){
   // A name alone cannot identify a grouped entity. Preflight may explain
   // the missing key but must never add it to the authored grouping.
   (out.missing??=[]).push({index,key,domain});
   continue;
  }
  let kindKey:string|undefined;
  if(domain==='device'&&key==='main_device_id'){
   kindKey=projected('reported_resource_kind');
   if(!kindKey){
    if(!canAdd||!nodes[node].dataset.members.reported_resource_kind?.capabilities?.projectable)continue;
    kindKey=alias+'_kind';
    extra[kindKey]=projectKey(node,'reported_resource_kind');
   }
  }
  if(!existing)extra[alias]=projectKey(node,key);
  out.links.push({index,key:existing??alias,domain,kind,kindKey});
 }
 function append(part:IntentType,fields:Record<string,QueryExprType>):IntentType{
  if(part===leaf&&joins.length){
   const steps=part.steps.slice();
   steps.splice(steps.findIndex(s=>s.kind==='project'),0,...joins);
   part={...part,source:{...scanSource(part),nodes},steps:steps.map((s,i)=>({...s,id:'step_'+i}))};
  }
  return {...part,steps:part.steps.map(s=>s.kind==='project'&&s.value.kind==='record'?
   {...s,value:{...s.value,fields:{...s.value.fields,...fields}}}:s)};
 }
 out.hidden=Object.keys(extra);
 if(out.hidden.length){
  out.intent=append(q,extra);
  if(q.source.kind==='regroup')out.intent.source={kind:'regroup',inputs:[append(leaf,inner)]};
 }
 return out;
}

export function originalFields(shape:Type,original:Type,hidden:string[]){
 if(!shape.fields||!original.fields)return;
 const fields={...shape.fields};
 for(const key of hidden){
  if(!Object.hasOwn(fields,key)||Object.hasOwn(original.fields,key))return;
  delete fields[key];
 }
 if(same({...shape,fields},original))return fields;
}

export function addresses({links}:Projection,rows:SqlRow[],keys:string[],legacy=false,checker?:ModelCheckPort):TableProfiles{
 if(!links.length)return {};
 const codec=checker?.types?.['ic::ResourceKind']?.codec;
 const internalEntities=links.map(({domain,index,key,kind,kindKey,checkOwner})=>{
  const kinds=kindKey?rows.map(():string|null=>null):undefined;
  const ids=rows.map((row,i)=>{
   const name=row[keys[index]],id=row[key];
   if(typeof name!=='string'||!name.trim())return null;
   if(checkOwner&&(!row[key+'_owner']||row[key+'_owner']!==row[key+'_device']))return null;
   if(domain==='alarm')return Number.isSafeInteger(id)?String(id):null;
   if(typeof id!=='string'||!id.trim()||id.length>512)return null;
   if(kindKey&&kinds){
    const tag=row[kindKey]!=null?codec?.encode(row[kindKey]):undefined;
    if(typeof tag!=='string'||!resourceKinds.has(tag))return null;
    kinds[i]=tag;
   }
   return id;
  });
  return {domain,index,ids,...(kind&&{kind}),...(kinds&&{kinds})};
 });
 if(!legacy)return {internalEntities};
 const out:TableProfiles={};
 for(const {domain,index,ids} of internalEntities){
  const values=ids.map(id=>id===null?null:{id});
  if(domain==='device'){out.internalProfileColumn=index;out.internalDevices=values;}
  if(domain==='alarm'){out.internalAlarmColumn=index;out.internalAlarms=values;}
 }
 return out;
}

export function snapshotProjection(b:Binding,keys:string[],checker?:ModelCheckPort){
 const q=b.intent,fields=b.result?.element.fields;
 if(!q||!fields||b.pivot||b.result?.container!=='table')return;
 const cast=unionPageIntent(b,b.result.maxRows??0,true);
 if(!cast)return profileProjection(q,keys,false,checker);
 const out=profileProjection(cast,keys,true);
 for(const {key,kindKey} of out.links){
  if(!Object.hasOwn(fields,key))out.hidden.push(key);
  if(kindKey&&!Object.hasOwn(fields,kindKey))out.hidden.push(kindKey);
 }
 return out;
}

// Keep the original bound inputs and selected group on the server. Labels
// and display order are not identities. Only allow an unambiguous count.
function alarmGroups(source:TableSource|CategorySource,rows:SqlRow[],key:string){
 const shape=siteAlarmShape(source.binding);
 if(!shape||!source.name||key!==shape.count||!rows.length||rows.length>110)return;
 const groups:SiteAlarmAddress[]=[],ids=new Set<string>();
 for(const row of rows){
  const id=row[shape.siteKey],name=row[shape.siteName],count=row[shape.count];
  if(typeof id!=='string'||!id.trim()||id.length>512||ids.has(id)||
     typeof name!=='string'||!name.trim()||name.length>512||
     typeof count!=='number'||!Number.isSafeInteger(count)||count<1)return;
  ids.add(id);
  groups.push({domain:'site-alarm-drill',id,name,count,binding:source.name,parameters:source.parameters});
 }
 return groups;
}

// A top-N snapshot has no page action. Capture its identity in the very
// same read as the visible rows, preserving the authored order and limit.
// Never put supplemental columns into the program, Markdown or attachment.
export function snapshotProfiles(program:Program,executor?:ModelExecutionPort&{profileExecutor?:ModelExecutionPort}){
 const checker=program.model;
 const reads=new Map<unknown,ModelExecutionPort['execute']>();
 const captured=new Map<string,SqlRow[]>();
 const fulfilledDrills=new Set<number>();
 function breakdown(source:CategorySource|TableSource,rows:SqlRow[],key:string){
  if(!source.name)return;
  const {enabled,declarationAt}=siteAlarmPolicy(program.interactions,source.name,key,source.view);
  if(!enabled)return;
  const groups=alarmGroups(source,rows,key);
  return groups&&{groups,...(declarationAt!==undefined&&{declarationAt})};
 }
 for(const f of program.answerFigures??[]){
  if(!checker||f.kind!=='Table'||f.nested)continue;
  const b=program.bindings.get(f.source);
  if(!b?.result?.element.fields||!b.modelPlan||reads.has(b.modelPlan))continue;
  const keys=Object.keys(b.result.element.fields);
  const projection=snapshotProjection(b,keys,checker);
  if(!projection?.hidden.length)continue;
  const {intent,hidden}=projection;
  try{
   const encoded=encodeIntent(intent,undefined,checker.supportsLiteralFalse);
   const shape=checker.check_type(intent,encoded);
   verifyReceipt(shape.receipt,proofTarget(intent,checker.contractId,encoded));
   if(shape.container!=='table'||shape.pivot||b.includeTotal&&!shape.hasTotal||!shape.maxRows||shape.maxRows!==b.result.maxRows||
      !originalFields(shape.element,b.result.element,hidden))continue;
   reads.set(b.modelPlan,(plan,params,total)=>{
    try{
     const result=(executor?.profileExecutor??executor!).execute(shape.plan,params,total);
     const rows=decodeTableRows(f.source,shape.element.fields!,shape.maxRows!,result);
     captured.set(f.source,rows);
     return {...result,columns:result.columns.filter(c=>!hidden.includes(c.name)),
      rows:result.rows.map(row=>Object.fromEntries(keys.map(key=>[key,row[key]])))};
    }catch{return executor!.execute(plan,params,total);}
   });
  }catch{/* An optional projection cannot prevent an otherwise valid result. */}
 }
 return {
  model:executor&&reads.size?{contractId:executor.contractId,implementationId:executor.implementationId,
   execute(plan:unknown,parameters:unknown[],total?:boolean,viewport?:import("@local/dari-core").ViewportSlice){
    if(viewport)return executor.execute(plan,parameters,total,viewport);
    const read=reads.get(plan);
    return read?read(plan,parameters,total):executor.execute(plan,parameters,total);
   }}:executor,
  fulfilledDrills,
  collectCategory(source:CategorySource){
   const {valueColumn,column,rows,categories}=source;
   if(!valueColumn||siteAlarmShape(source.binding)?.siteName!==column||
      source.interactions?.some(i=>i.kind==='filter'&&i.source===source.name&&i.field===column&&(!i.view||i.view===source.view)))return;
   const drill=breakdown(source,rows,valueColumn);
   if(!drill||!categories.length||new Set(categories.map(c=>c.index)).size!==categories.length||
      new Set(categories.map(c=>c.label)).size!==categories.length||
      categories.some(c=>!drill.groups[c.index]))return;
   if(drill.declarationAt!==undefined)fulfilledDrills.add(drill.declarationAt);
   return {...drill,labels:categories.map(c=>c.label),groups:categories.map(c=>drill.groups[c.index])};
  },
  collect(source:TableSource,values:unknown){
   const rows=captured.get(source.name)??values;
   if(!source.preview||!Array.isArray(rows)||!rows.length||rows.length!==source.preview.rows.length)return;
   const keys=(source.spec.columns as string[]|undefined)??Object.keys(source.binding.result?.element.fields??{});
   const projection=snapshotProjection(source.binding,keys,checker);
   if(!projection||keys.length!==source.preview.headers.length)return;
   const profiles=addresses(projection,rows,keys,false,checker);
   const shape=siteAlarmShape(source.binding);
   if(shape){
    const column=keys.indexOf(shape.count);
    const drill=column<0?undefined:breakdown(source,rows,shape.count);
    if(drill){
     if(drill.declarationAt!==undefined)fulfilledDrills.add(drill.declarationAt);
     profiles.internalBreakdown={column,...drill};
    }
   }
   if(profiles.internalBreakdown||profiles.internalEntities?.some(column=>column.ids.some(Boolean)))return profiles;
  }
 };
}
