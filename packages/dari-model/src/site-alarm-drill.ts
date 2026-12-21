import {scanSource} from '@local/dari-core';
import {
 check,encodeIntent,proofTarget,verifyReceipt,
 type Binding,type IntentType,type QueryExprType as Expr,type QueryOperation,type RemoteResult
} from '@local/dari-core';
import type {Backend,Display,NavDetail,NavLink} from './navigation-types.ts';
import {formatTime} from './time-display.ts';
import type {CheckedInteraction} from '@local/dari-core';
import {rulesFor} from './device-query.ts';

// A scoped rule overrides the global preference. Never infer a different
// drill when the author requested an unsupported target or disabled it.
export function siteAlarmPolicy(interactions:CheckedInteraction[],name:string,field:string,view?:string){
 const rules=rulesFor(interactions,name,field,view);
 const [rule]=rules;
 const enabled=!rules.length||rules.length===1&&rule.valid&&rule.kind==='drill_down'&&
  rule.target==='ic::CurrentAlarm::SOURCE'&&rule.mode!=='off';
 return {rules,enabled,declarationAt:enabled?rule?.targetAt:undefined};
}

export type SiteAlarmAddress={
 domain:'site-alarm-drill';id:string;name:string;count:number;
 binding:string;parameters:unknown[];offset?:number;
};
const pageSize=25;

// Membership tests constrain which events belong to the original group.
// A checked, forward tenant relation contributes no rows or projected keys.
// Keep the exact predicate, including AND/OR of multiple existence slots,
// in both detail and distinct-count proofs. Never convert it to a join.
function tenantGuards(leaf:IntentType,site:number,scope:IntentType['steps']){
 const guards=scope.filter(s=>s.kind==='exists');
 if(!guards.length)return true;
 // Independent exists slots may reuse the same tenant scan alias.
 const slots=new Set<number>();
 for(const [index,guard] of guards.entries()){
  const {relation,from,to,predicate}=guard,tenant=scanSource(leaf).nodes[to]?.dataset;
  const expected=from===site?'ic::SITE_BELONGS_TO_TENANT':from===scanSource(leaf).root?'ic::ALARM_BELONGS_TO_TENANT':undefined;
  if(!expected||relation.symbol!==expected||relation.from!==scanSource(leaf).nodes[from]?.dataset.id||
     tenant?.symbol!=='ic::Tenant::SOURCE'||relation.to!==tenant.id||tenant.identityKeys?.length!==1||tenant.identityKeys[0]!=='tenant_id'||
     !relation.toIdentityDeterminesJoin||!['One','Optional'].includes(relation.toCardinality)||
     guard.parent!==undefined||guard.minCount!==undefined)return false;
  const raw=predicate.kind==='call'&&predicate.name==='unwrap_or'&&predicate.args.length===2&&
   predicate.args[1].kind==='literal'&&predicate.args[1].value===false?predicate.args[0]:predicate;
  if(raw.kind!=='binary'||raw.op!=='=='||raw.left.kind!=='member'||raw.left.node!==to||
     !['tenant_id','tenant_name'].includes(raw.left.member.symbol)||raw.left.member!==tenant.members[raw.left.member.symbol]||
     raw.right.kind!=='parameter'&&raw.right.kind!=='literal')return false;
  if(guard.embedded)slots.add(index);
 }
 function positive(e:Expr){
  if(e.kind==='exists_ref')slots.delete(e.index);
  else if(e.kind==='binary'&&(e.op==='&&'||e.op==='||')){positive(e.left);positive(e.right);}
 }
 for(const step of scope)if(step.kind==='filter')positive(step.predicate);
 return slots.size===0;
}

// Only an intact site-identity group over alarm events is reversible. A
// grouping by a display name, a different measure or an earlier cut is not.
function recognize(binding:Binding){
 const q=binding?.intent;
 if(q?.source.kind!=='regroup'||binding.pivot||binding.result?.container!=='table')return;
 const [group,projection,order,limit,...tail]=q.steps;
 if(group?.kind!=='group_by'||group.value.kind!=='record'||projection?.kind!=='project'||projection.value.kind!=='record'||
    order?.kind!=='order_by'||limit?.kind!=='take'||tail.length)return;
 const [leaf]=q.source.inputs;
 if(leaf.source.kind!=='scan')return;
 const root=scanSource(leaf).nodes[scanSource(leaf).root]?.dataset,input=leaf.steps.at(-1);
 if(scanSource(leaf).pair||root?.symbol!=='ic::CurrentAlarm::SOURCE'||root.identityKeys?.length!==1||
    root.identityKeys[0]!=='alarm_csn'||input?.kind!=='project'||input.value.kind!=='record')return;
 const scope=leaf.steps.slice(0,-1);
 if(scope.some(s=>s.kind!=='filter'&&s.kind!=='connect'&&s.kind!=='exists'))return;
 const joins=scope.filter(s=>s.kind==='connect');
 const [reference,tenant]=joins;
 if(joins.length>2||!reference?.required||reference.from!==scanSource(leaf).root||reference.relation.symbol!=='ic::ALARM_SITE_REFERENCE'||
    tenant&&(tenant.from!==reference.to||tenant.relation.symbol!=='ic::SITE_BELONGS_TO_TENANT'))return;
 for(const {relation,from,to} of joins){
  if(relation.from!==scanSource(leaf).nodes[from]?.dataset.id||relation.to!==scanSource(leaf).nodes[to]?.dataset.id||
     !['One','Optional'].includes(relation.toCardinality)||!relation.toIdentityDeterminesJoin)return;
 }
 const site=scanSource(leaf).nodes[reference.to].dataset;
 if(site.symbol!=='ic::Site::SOURCE'||site.identityKeys?.length!==1||site.identityKeys[0]!=='site_id'||
    !site.members.site_id?.capabilities?.filters.includes('Eq')||!tenantGuards(leaf,reference.to,scope))return;
 const keys=group.value.fields,fields=projection.value.fields;
 if(Object.keys(keys).length!==2||Object.keys(fields).length!==3)return;
 let siteKey:string|undefined,siteName:string|undefined,count:string|undefined;
 for(const [alias,expr] of Object.entries(fields)){
  if(expr.kind==='call'&&expr.name==='count'&&!expr.args.length){count=alias;continue;}
  const key=expr.kind==='output'&&keys[expr.name];
  const ref=key&&key.kind==='output'&&input.value.fields[key.name];
  if(!ref||ref.kind!=='member'||ref.node!==reference.to||ref.member.owner!==site.id)return;
  if(ref.member.id===site.members.site_id.id)siteKey=alias;
  if(ref.member.id===site.members.site_name?.id)siteName=alias;
 }
 if(!siteKey||!siteName||!count||binding.result.keyColumns?.length!==1||binding.result.keyColumns[0]!==siteKey)return;
 return {shape:{siteKey,siteName,count},leaf,scope,site:reference.to};
}

export function siteAlarmShape(binding:Binding){
 return recognize(binding)?.shape;
}

export function siteAlarmDrill(backend:Backend,a:SiteAlarmAddress,prepare:boolean,display:Display,source:string):NavDetail|undefined{
 const {checker,executor,options}=backend;
 const offset=a.offset??0;
 if(a.domain!=='site-alarm-drill'||typeof a.id!=='string'||!a.id||typeof a.name!=='string'||
    !Number.isSafeInteger(a.count)||a.count<1||!Number.isSafeInteger(offset)||offset<0||offset%pageSize||offset>=a.count)
  throw Error('Invalid site alarm selection');
 const binding=check(source,checker,options).bindings.get(a.binding);
 const match=binding&&recognize(binding);
 if(!match||!Array.isArray(a.parameters)||a.parameters.length!==(binding.parameters?.length??0))
  throw Error('Site alarm source changed');
 const {leaf,scope,site}=match;
 const member=(node:number,key:string):Expr=>({kind:'member',node,member:scanSource(leaf).nodes[node].dataset.members[key]});
 const siteKey=member(site,'site_id'),csn=member(scanSource(leaf).root,'alarm_csn'),at=member(scanSource(leaf).root,'alarm_occur_utc_raw');
 const parameters=[...a.parameters,a.id];
 // Keep every checked predicate and join before the group. Ranking and
 // truncation selected the site, never a subset of the site's alarm rows.
 const filter:QueryOperation={kind:'filter',predicate:{kind:'binary',op:'==',left:siteKey,
  right:{kind:'parameter',index:a.parameters.length,type:scanSource(leaf).nodes[site].dataset.members.site_id.type}}};
 function prove(fields:Record<string,Expr>,...tail:QueryOperation[]){
  const project:QueryOperation={kind:'project',value:{kind:'record',fields}};
  const steps=[...scope,filter,project,...tail].map((step,i)=>({...step,id:'step_'+i}));
  const intent:IntentType={...leaf,steps};
  const encoded=encodeIntent(intent,undefined,checker.supportsLiteralFalse);
  const expected=proofTarget(intent,checker.contractId,encoded);
  const shape=checker.check_type(intent,encoded);
  verifyReceipt(shape.receipt,expected);
  if(shape.container!=='table'||shape.pivot)throw Error('Unexpected site alarm result');
  return shape;
 }
 const detail=prove({csn,name:member(scanSource(leaf).root,'alarm_name'),at},
  {kind:'order_by',terms:[{value:at,direction:'Desc'},{value:csn,direction:'Desc'}]},
  {kind:'take',count:pageSize});
 const unique=prove({csn},{kind:'count_distinct',column:'csn'});
 if(!detail.hasTotal||detail.maxRows!==pageSize||Object.keys(detail.element.fields??{}).join(',')!=='csn,name,at'||
    unique.maxRows!==1||unique.element.fields?.count?.name!=='Int')throw Error('Unexpected site alarm proof');
 if(prepare)return;
 if(executor.contractId!==checker.contractId||executor.implementationId!==checker.implementationId)
  throw Error('Site alarm model changed');

 // Verify the whole group, including duplicate event keys across pages.
 // The SQLite adapter wraps both checked reads in the same read snapshot.
 let page:RemoteResult|undefined;
 function fetchPage(read:(offset:number,includeTotal?:boolean)=>RemoteResult){
  const ids=executor.execute(unique.plan,parameters);
  if(ids.rows.length!==1||ids.rows[0].count!==a.count)throw Error('Site alarm identity count mismatch');
  page=read(offset,true);
 }
 if(backend.scanOffsets)backend.scanOffsets(detail.plan,parameters,fetchPage);
 else if(backend.readOffset)fetchPage((start,total)=>backend.readOffset!(detail.plan,parameters,start,total));
 if(!page||page.total!==a.count||page.max_rows!==pageSize||page.rows.length!==Math.min(pageSize,a.count-offset)||
    page.columns.map(c=>c.name).join(',')!=='csn,name,at')throw Error('Site alarm count mismatch');
 const zone=(display.context as {timeZone?:string})?.timeZone;
 const time_zone=display.clientTimeZoneStatus==='resolved'&&zone?zone:'UTC';
 const english=display.locale==='en-US';
 const links:NavLink[]=page.rows.map(row=>{
  if(!Number.isSafeInteger(row.csn)||!Number.isSafeInteger(row.at))throw Error('Invalid site alarm event');
  const time=formatTime(detail.element.fields!.at,row.at,{time_zone});
  const name=row.name||(english?'Unnamed alarm':'未命名告警');
  return {group:english?'Alarms':'告警',label:[name,time,'#'+row.csn].join(' · '),target:{domain:'alarm',id:String(row.csn)}};
 });
 function cursor(label:string,offset:number){
  const target:SiteAlarmAddress={...a,offset};
  links.push({label,group:english?'Pages':'翻页',target});
 }
 if(offset)cursor(english?'Previous':'上一页',offset-pageSize);
 if(offset+pageSize<a.count)cursor(english?'Next':'下一页',offset+pageSize);
 const range=(offset+1)+'–'+(offset+page.rows.length);
 return {title:a.name+(english?' · Historical alarms':' · 历史告警明细'),links,fields:[{
  label:english?'Original scope':'原统计范围',value:english?range+' of '+a.count:'第 '+range+' 条，共 '+a.count+' 条'
 }]};
}
