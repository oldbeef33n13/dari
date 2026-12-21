import {projectedTime} from './projected-time.ts';
import {intentInputs,scanSource} from '@local/dari-core';
import {Temporal} from '@js-temporal/polyfill';
import {
 calendarBucket,check,encodeIntent,MAX_PRESENTATION_ROWS,present,proofTarget,verifyReceipt,
 type Binding,type CheckOptions,type IntentType,type LineSource,type ModelCheckPort,
 type ModelExecutionPort,type QueryExprType as Expr,type QueryOperation,type RemoteResult,type Type
} from '@local/dari-core';

type Fields=Record<string,Expr>;
type Axes={x:string;series?:string;value:string};
type Key=string|number;
type Point={group?:Key;start:string;end:string;mean:number;samples?:number;devices?:number};
type Metric='cpu'|'memory';
type Target='device'|'site';
type Domain='network'|'storage'|'server'|'pon';
type Related={label:string;value:number;unit:string};
type Evidence={samples?:number;related?:Related[]};
export type DevicePlan={binding:string;view?:string;axes:Axes;metric:Metric;parameters:unknown[];points:(Point|null)[];targets:Target[];
 preferred?:boolean;path?:boolean;declarationAt?:number;domain?:Domain;evidence?:(Evidence|null)[];seriesLabel?:string};
export type DeviceSelection=Omit<DevicePlan,'points'|'targets'|'declarationAt'|'evidence'|'seriesLabel'>&{
 point:Point;target:Target;parentSite?:{id:string;tenant:string};page?:number
};
type Detail={id:string;name?:string;mean:number;samples:number};
// Keep tenant keys in the trusted session. Only the public detail rows cross the web route.
export type DevicePage=({devices:Detail[]}|{sites:Detail[];internalSelections?:DeviceSelection[]})&{
 truncated:boolean;page?:number;nextId?:string;previousId?:string;
 internalTenants?:string[];internalNext?:DeviceSelection;internalPrevious?:DeviceSelection
};
const output=(name:string):Expr=>({kind:'output',name});
const record=(fields:Fields):Expr=>({kind:'record',fields});
const steps=(ops:QueryOperation[])=>ops.map((op,i)=>({...op,id:'step_'+i}));
const member=(e:Expr|undefined)=>{
 const m=e?.kind==='call'&&e.name==='deny_none'?e.args[0]:e;
 return m?.kind==='member'?m:undefined;
};
const nodeMember=(q:IntentType,node:number,key:string)=>{
 const m=scanSource(q).nodes[node]?.dataset.members[key];
 if(!m)throw Error('Missing device member');
 return {kind:'member' as const,node,member:m};
};
export function presentation(type?:Type):number|undefined {
 if(!type)return;
 if(type.presentation)return type.presentation.suffix==='%'?type.presentation.multiplier:undefined;
 return presentation(type.inner);
}
function projected(q:IntentType){
 const index=q.steps.findIndex(s=>s.kind==='project'),op=q.steps[index];
 if(op?.kind!=='project'||op.value.kind!=='record'||(q.source.kind==='scan'&&scanSource(q).pair)||
    !q.steps.slice(index+1).every(s=>s.kind==='order_by'||s.kind==='take'))return;
 return {before:q.steps.slice(0,index),fields:op.value.fields};
}

// Only an intact group + projection can be collapsed for the drill. In
// particular an intermediate top(), filter or join would change its population.
function groupingStage(stage:IntentType){
 if(stage.source.kind!=='regroup')return;
 const projection=projected(stage),group=projection?.before[0];
 if(projection?.before.length!==1||group?.kind!=='group_by'||group.value.kind!=='record')return;
 return {fields:projection.fields,keys:group.value.fields,input:stage.source.inputs[0]};
}
const lookup=(fields:Fields,expr?:Expr)=>expr?.kind==='output'?fields[expr.name]:undefined;
function argument(expr:Expr|undefined,name:string){
 return expr?.kind==='call'&&expr.name===name&&expr.args.length===1?expr.args[0]:undefined;
}

// Classify the checked root and its members, never the title or projected aliases.
type SampleSource={domain:Domain;id:string;tenant:string;time:string;cpu:string;memory:string};
const sources=new Map<string,SampleSource>([
 ['ic::NetworkDeviceKpi::SOURCE',{domain:'network',id:'device_kpi_res_id',tenant:'device_kpi_tenant_id',time:'device_kpi_ts_raw',cpu:'device_cpu_sample',memory:'device_memory_sample'}],
 ['ic::StorageDeviceKpi::SOURCE',{domain:'storage',id:'res_id',tenant:'tenant_id',time:'ts',cpu:'cpu_usage',memory:'memory_usage'}],
 ['ic::ServerKpi::SOURCE',{domain:'server',id:'res_id',tenant:'tenant_id',time:'server_kpi_ts_raw',cpu:'server_cpu_sample',memory:'server_memory_sample'}],
 ['ic::PonDeviceKpi::SOURCE',{domain:'pon',id:'res_id',tenant:'tenant_id',time:'ts',cpu:'cpu_usage',memory:'mem_usage'}],
 ['ic::PonOnuKpi::SOURCE',{domain:'pon',id:'res_id',tenant:'tenant_id',time:'onu_kpi_ts',cpu:'cpu_usage',memory:'mem_usage'}]
]);
const deviceNames=new Map([
 ['ic::NetworkDevice::SOURCE','device_name'],['ic::StorageDevice::SOURCE','name'],['ic::FcSwitch::SOURCE','name'],
 ['ic::ServerDevice::SOURCE','name'],['ic::PonDevice::SOURCE','pon_name'],['ic::PonDevice::ONU','pon_onu_name']
]);
const forwardRelations=new Set([
 'ic::NETWORK_DEVICE_KPI_BELONGS_TO_NETWORK_DEVICE','ic::NETWORK_DEVICE_LOCATED_AT_SITE',
 'ic::SERVER_KPI_OF_SERVER','ic::SERVER_LOCATED_AT_SITE','ic::ONU_KPI_OF_PON_DEVICE','ic::ONU_KPI_OF_ONU_ROLE',
 'ic::PON_DEVICE_BELONGS_TO_SITE','ic::PON_ONU_BELONGS_TO_SITE'
]);
const reverseRelations=new Set([
 'ic::STORAGE_DEVICE_HAS_KPI','ic::FC_SWITCH_HAS_STORAGE_DEVICE_KPI','ic::PON_DEVICE_HAS_KPI'
]);
function metricFor(schema:SampleSource,sample:string):Metric|undefined{
 if(sample===schema.cpu)return 'cpu';
 if(sample===schema.memory)return 'memory';
}

function grouping(q:IntentType,seriesKey:string,fields:Record<string,Expr|undefined>){
 const series=member(fields[seriesKey]);
 if(!series)return;
 const dataset=scanSource(q).nodes[series.node].dataset.symbol;
 if(dataset==='ic::NetworkDevice::SOURCE'&&series.member.symbol==='device_class'){
  return {key:seriesKey,column:series};
 }
 const identity=dataset==='ic::Site::SOURCE'?'site_id':series.node===scanSource(q).root?'project_id':undefined;
 if(!identity)return;
 const key=Object.keys(fields).find(k=>{
  const field=member(fields[k]);
  return field?.node===series.node&&field.member.symbol===identity;
 });
 if(!key)return;
 const column=member(fields[key])!;
 if(series.member!==column.member&&series.member.symbol!=='site_name')return;
 return {key,column};
}

// A checked observation may have several independent, mandatory parents,
// e.g. device → tenant and device → site → tenant. Follow only to-one
// edges from the KPI root. A semi/anti-join constrains membership but never
// contributes a row or a visible identity to the breakdown.
function sampleScope(q:IntentType,before:QueryOperation[]){
 const joined=new Set([scanSource(q).root]);
 let device:ReturnType<typeof scanSource>['nodes'][number]|undefined,site:number|undefined;
 for(const op of before){
  if(op.kind==='filter')continue;
  if(op.kind!=='connect'&&op.kind!=='exists')return;
  const reverse=joined.has(op.to);
  if(reverse===joined.has(op.from))return;
  if(op.kind==='exists')continue;
  const node=scanSource(q).nodes[reverse?op.from:op.to];
  const cardinality=reverse?op.relation.fromCardinality:op.relation.toCardinality;
  if(!node||op.allowMissing||!(cardinality==='One'||(cardinality==='Optional'&&op.required)))return;
  const tenant=!reverse&&node.dataset.symbol==='ic::Tenant::SOURCE';
  if(!tenant&&!(reverse?reverseRelations:forwardRelations).has(op.relation.symbol))return;
  joined.add(node.index);
  if(deviceNames.has(node.dataset.symbol)){
   if(device)return;
   device=node;
  }else if(node.dataset.symbol==='ic::Site::SOURCE'){
   if(site!==undefined||!node.dataset.members.site_id||!node.dataset.members.site_name)return;
   site=node.index;
  }
 }
 return {joined,site,device};
}

// Resolve the compiler's normalized group_by form back to its one sample relation.
// Reject fan-out, extra grouping keys, and transformed measures rather than guessing at lineage.
function recognize(binding:Binding,axes:Axes){
 if(!binding.intent||binding.pivot||!axes.x||!axes.value)return;
 const root=groupingStage(binding.intent);
 if(!root)return;
 const perDevice=groupingStage(root.input);
 if(perDevice&&root.input.steps.length!==2)return;
 const q=perDevice?.input??root.input,leaf=projected(q);
 if(!leaf||intentInputs(q)||q.steps.length!==leaf.before.length+1)return;
 const dataset=scanSource(q).nodes[scanSource(q).root]?.dataset;
 const schema=sources.get(dataset?.symbol);
 if(!schema)return;
 const {domain}=schema;
 if(!dataset.members[schema.id]||!dataset.members[schema.tenant])return;
 // Resolve group keys and measures separately. A displayed AVG may consume
 // either observations directly or one AVG for each device on the same day.
 const lineage=new Map<Expr,Expr|undefined>();
 const fromInput=(e?:Expr)=>{
  const key=perDevice?lookup(perDevice.keys,lookup(perDevice.fields,e)):e;
  if(!key)return;
  if(!lineage.has(key))lineage.set(key,projectedTime(key,leaf.fields)??lookup(leaf.fields,key));
  return lineage.get(key);
 };
 const raw=(e:Expr)=>fromInput(lookup(root.keys,e));
 const aggregate=(e:Expr,name:string)=>{
  const input=argument(e,name);
  if(!perDevice)return member(lookup(leaf.fields,input));
  if(name!=='avg'&&name!=='count')return;
  return member(lookup(leaf.fields,argument(lookup(perDevice.fields,input),'avg')));
 };
 const sample=aggregate(root.fields[axes.value],'avg');
 if(!sample||sample.node!==scanSource(q).root)return;
 const metric=metricFor(schema,sample.member.symbol);
 if(!metric)return;
 const countKey=Object.keys(root.fields).find(k=>{
  const count=aggregate(root.fields[k],'count');
  return count?.node===sample.node&&count.member===sample.member;
 });
 // Only expose proved sibling measures at this very grain. An ID count may include
 // devices without an observation, so it is distinct from the contributing count.
 const related=new Map<string,{key:string;unit:string;multiplier:number}>();
 // COUNT(*) would include devices whose selected measure is entirely NULL.
 if(perDevice&&countKey)related.set('有效设备',{key:countKey,unit:'台',multiplier:1});
 for(const [key,field] of Object.entries(root.fields)){
  const average=aggregate(field,'avg'),unique=aggregate(field,'count_distinct');
  if(unique?.node===scanSource(q).root&&unique.member.symbol===schema.id)
   related.set('去重设备',{key,unit:'台',multiplier:1});
  if(average?.node!==scanSource(q).root)continue;
  const other=metricFor(schema,average.member.symbol);
  const multiplier=presentation(binding.result?.element.fields?.[key]);
  if(other&&other!==metric&&multiplier&&Number.isFinite(multiplier))
   related.set(other==='cpu'?'CPU 均值':'内存均值',{key,unit:'%',multiplier});
 }
 const fields=Object.fromEntries(Object.entries(root.fields).map(([k,e])=>[k,raw(e)]));
 const groups=Object.values(root.keys).map(fromInput);
 const x=fields[axes.x],dimension=axes.series?grouping(q,axes.series,fields):undefined;
 if((axes.series&&!dimension)||(x?.kind!=='calendar_bucket'&&x?.kind!=='utc_bucket')||
    x.node!==scanSource(q).root||x.unit!=='Day'||x.member.symbol!==schema.time||x.conversion)return;
 const column=dimension?.column;
 if(groups.some(e=>{
  if(e===x)return false;
  const m=member(e);
  return !column||!m||m.node!==column.node||(m.member!==column.member&&
    !(column.member.symbol==='site_id'&&m.member.symbol==='site_name'));
 }))return;
 const prefix=leaf.before;
 const scope=sampleScope(q,prefix);
 if(!scope||column&&!scope.joined.has(column.node))return;
 const {device}=scope;
 const site=column?.member.symbol==='device_class'?scope.site:undefined;
 if(perDevice){
  // The inner grain must be exactly the visible keys plus device identity.
  // A rack, interface, hour, or any hidden key would reweight the averages.
  let identity=false;
  for(const field of Object.values(perDevice.keys)){
   const expr=lineage.get(field)??lookup(leaf.fields,field);
   if(!expr)return;
   if(groups.includes(expr))continue;
   const key=member(expr);
   if(!key)return;
   if(key.node===scanSource(q).root&&key.member.symbol===schema.id||
      key.node===device?.index&&device.dataset.identityKeys?.length===1&&device.dataset.identityKeys[0]===key.member.symbol){
    identity=true;
   }else if(!(key.node===scanSource(q).root&&key.member.symbol===schema.tenant||
              key.node===device?.index&&key.member.symbol===deviceNames.get(device.dataset.symbol)))return;
  }
  if(!identity)return;
 }
 const multiplier=presentation(binding.result?.element.fields?.[axes.value]);
 if(!multiplier||!Number.isFinite(multiplier))return;
 return {q,dimension,x,sample,metric,multiplier,prefix,domain,schema,related,device,
  deviceWeighted:!!perDevice,countKey,site:perDevice?undefined:site};
}

// Linked trends need the checked metric and sample weight, never the
// device graph or the internal model nodes used by a device drill.
export function recognizeDeviceMetric(binding:Binding,axes:Axes){
 const match=recognize(binding,axes);
 if(!match||match.dimension||match.deviceWeighted||!match.countKey)return;
 const {domain,metric,countKey,multiplier}=match;
 return {domain,metric,countKey,multiplier};
}
type Match=NonNullable<ReturnType<typeof recognize>>;
export function rulesFor(interactions:LineSource['interactions'],name:string,field:string,view?:string){
 const matches=interactions.filter(i=>(!i.kind||i.kind==='drill_down'||i.kind==='drill_path')&&i.source===name&&i.field===field);
 const specific=matches.filter(i=>i.view&&i.view===view);
 return specific.length?specific:matches.filter(i=>!i.view);
}
function targetsFor(match:Match,chosen:LineSource['interactions']):Target[]{
 const candidates:Target[]=match.site===undefined?['device']:['device','site'];
 if(!chosen.length)return candidates;
 if(chosen.some(i=>!i.valid||i.mode==='off'))return [];
 // Only this refinement has a proof for both levels. Do not turn an
 // unsupported path into a request for just the first hop.
 if(chosen.some(i=>i.kind==='drill_path'&&
    (match.site===undefined||i.path?.length!==2||i.path[0]!=='ic::Site::SOURCE'||i.path[1]!=='ic::NetworkDevice::SOURCE')))return [];
 const device=match.device?.dataset.symbol;
 const selected=candidates.filter(t=>chosen.every(i=>i.target===(t==='site'?'ic::Site::SOURCE':device)));
 if(selected.length&&chosen.every(i=>i.mode==='prefer'))
  return [...selected,...candidates.filter(t=>!selected.includes(t))];
 return selected;
}

// Check only the compiled query and declarations. No rows, display labels,
// database or additional model requests are needed for this capability check.
export function inspectDrill(binding:Binding,axes:Axes,rules:LineSource['interactions']):{
 targets:Target[];reason?:string;networkDaily?:{metric:Metric;hasWeight:boolean}
}{
 const unavailable=(reason:string)=>({targets:[],reason});
 if(rules.some(rule=>!rule.valid))return unavailable('下钻声明无效，请核对字段、视图和已关联的设备或站点。');
 if(rules.some(rule=>rule.mode==='off'))return {targets:[]};
 const match=recognize(binding,axes);
 if(!match){
  const root=binding.intent&&groupingStage(binding.intent);
  const leaf=root&&(groupingStage(root.input)?.input??root.input);
  if(leaf?.source.kind==='scan'&&leaf.source.nodes[scanSource(leaf).root]?.dataset.symbol==='ic::NetworkBoardKpi::SOURCE')
   return unavailable('板卡采样不支持设备级日均下钻。请核实需求指定的是板卡还是设备，保持原统计对象。');
  if(root&&!argument(root.fields[axes.value],'avg'))
   return unavailable('当前下钻要求图点为 CPU 或内存日均值。峰值、去重数等指标不能使用均值明细作证。');
  return unavailable('无法验证日均值的采样来源和分组。请按原始采样时间分日，使用同一指标的平均值，只保留能确定归属且不会重复采样的关联。');
 }
 const targets=targetsFor(match,rules);
 if(targets.length){
  if(match.domain==='network'&&!match.dimension&&!match.deviceWeighted)
   return {targets,networkDaily:{metric:match.metric,hasWeight:!!match.countKey}};
  return {targets};
 }
 if(rules.some(rule=>rule.kind==='drill_path'))
  return unavailable('逐层下钻要求按网络设备类型分日，原查询必须已关联设备和站点，依次展开站点与该站点的设备。');
 if(rules.some(rule=>rule.target==='ic::Site::SOURCE')&&match.site===undefined)
  return unavailable('按站点下钻要求按网络设备类型分日，原查询须有明确的设备与站点关联。不要为显示入口改变统计范围。');
 return unavailable('下钻目标须与原查询中明确关联的设备或站点一致，同一位置不能有冲突的声明。');
}

export function windowFor(raw:unknown,zone:string){
 if(typeof raw==='number')raw=new Date(raw).toISOString();
 if(typeof raw!=='string')throw Error('Missing day key');
 const start=calendarBucket(raw,'Day',zone);
 if(typeof start!=='string'||Date.parse(start)!==Date.parse(raw))throw Error('Invalid day key');
 // Match DARI's midnight disambiguation on both sides, including 23- and 25-hour days.
 const noon=Temporal.Instant.from(start).toZonedDateTimeISO(zone).add({days:1}).with({hour:12});
 const end=calendarBucket(noon.toInstant().toString({smallestUnit:'millisecond'}),'Day',zone);
 if(typeof end!=='string'||Date.parse(end)<=Date.parse(start))throw Error('Invalid day interval');
 return {start,end};
}

/** This value stays between the execution worker and the owning session. */
export function planDeviceDrill({name,binding,parameters,rows,spec,chart,interactions,view=chart.id}:LineSource):DevicePlan|undefined{
 try{
  const axes={x:spec.x,series:spec.series??undefined,value:spec.value} as Axes;
  const match=recognize(binding,axes);
  if(!match||chart.unit!=='%'||chart.rows.length!==rows.length)return;
  const rules=rulesFor(interactions,name,axes.value,view);
  const targets=targetsFor(match,rules);
  if(!targets.length)return;
  const {dimension,domain,metric,countKey,x,multiplier}=match;
  const zone=x.kind==='utc_bucket'?'UTC':x.timeZone.kind==='parameter'?parameters[x.timeZone.index]:undefined;
  if(typeof zone!=='string')return;
  const groups=new Map<string,Key>();
  const evidence:(Evidence|null)[]=rows.map(()=>null);
  const points=rows.map((row,i)=>{
   const mean=row[axes.value],shown=chart.rows[i];
   let group:Key|undefined;
   if(dimension){
    const raw=row[dimension.key];
    if(raw==null)return null;
    const key=dimension.column.member.symbol==='device_class'?
     present(dimension.column.member.type).codec?.encode(raw):raw;
    if((typeof key!=='string'&&typeof key!=='number')||key==='')return null;
    if(groups.has(shown.series)&&groups.get(shown.series)!==key)throw Error('Ambiguous group label');
    groups.set(shown.series,key);
    group=key;
   }
   if(typeof mean!=='number'||!Number.isFinite(mean)||Number((mean*multiplier).toPrecision(12))!==shown.value)return null;
   const count=countKey?row[countKey]:undefined;
   if(count!==undefined&&(typeof count!=='number'||!Number.isSafeInteger(count)||count<=0))return null;
   const observationCount=typeof count==='number'&&!match.deviceWeighted?{samples:count}:{};
   const related:Related[]=[];
   for(const [label,{key,multiplier,unit}] of match.related){
    const value=row[key];
    if(typeof value==='number'&&Number.isFinite(value*multiplier))
     related.push({label,unit,value:Number((value*multiplier).toPrecision(12))});
   }
   if(count!==undefined||related.length)evidence[i]={...observationCount,...(related.length?{related}:{})};
   return {group,...windowFor(row[axes.x],zone),mean,...observationCount,
    ...(match.deviceWeighted&&typeof count==='number'?{devices:count}:{})};
  });
  const declarationAt=rules[0]?.targetAt;
  const key=dimension?.column.member.symbol;
  const seriesLabel=key==='device_class'?'设备类型':key==='site_id'?'站点':key==='project_id'?'项目':undefined;
  return points.some(Boolean)?{binding:name,view,axes,metric,parameters,points,targets,declarationAt,domain,evidence,seriesLabel,
   ...(rules[0]?.mode==='prefer'&&{preferred:true}),...(rules[0]?.kind==='drill_path'&&{path:true})}:undefined;
 }catch{return;}
}

// Add typed equality and day bounds to the original predicates. Neither titles nor
// display labels participate in the query. An extra group detects a truncated page.
function detailIntent(match:Match,point:Point,parameters:unknown[],target:Target,parentSite?:DeviceSelection['parentSite']){
 const {q,dimension,x,sample,prefix}=match;
 const k=(key:string)=>nodeMember(q,scanSource(q).root,key);
 const compare=(left:ReturnType<typeof nodeMember>,op:string,value:Key):Expr=>({
  kind:'binary',op,left,right:{kind:'parameter',index:parameters.push(value)-1,type:present(left.member.type)}
 });
 const stamp=nodeMember(q,scanSource(q).root,x.member.symbol);
 const groupPredicate=():Expr=>{
  if(!dimension||point.group===undefined)throw Error('Missing group');
  const {column}=dimension;
  if(column.member.symbol!=='device_class')return compare(column,'==',point.group);
  const type=present(column.member.type);
  if(!type.name||typeof point.group!=='string'||!type.codec?.variants?.includes(point.group))
   throw Error('Invalid device class');
  const equals:Expr={kind:'mapped_comparison',node:column.node,member:column.member,logical:type.name,value:point.group,op:'Eq'};
  // An unclassified device never belongs to a selected class.
  return column.member.type.kind==='option'
   ?{kind:'call',name:'unwrap_or',args:[equals,{kind:'literal',value:false,type:{kind:'scalar',name:'Bool'}}]}
   :equals;
 };
 const filters:QueryOperation[]=[...prefix];
 if(dimension)filters.push({kind:'filter',predicate:groupPredicate()});
 filters.push(
  {kind:'filter',predicate:compare(stamp,'>=',Date.parse(point.start))},
  {kind:'filter',predicate:compare(stamp,'<',Date.parse(point.end))},
  {kind:'filter',predicate:{kind:'call',name:'is_some',args:[sample]}},
 );
 const tenant=k(match.schema.tenant);
 if(parentSite){
  // The child retains all chart predicates and the exact tenant and site
  // returned by the first lookup. Never resolve a parent by display name.
  filters.push(
   {kind:'filter',predicate:compare(nodeMember(q,match.site!,'site_id'),'==',parentSite.id)},
   {kind:'filter',predicate:compare(tenant,'==',parentSite.tenant)}
  );
 }
 const tail:QueryOperation[]=[
  {kind:'order_by',terms:[{direction:'Desc',value:output('mean')},{direction:'Asc',value:output('id')},{direction:'Asc',value:output('tenant')}]},
  {kind:'take',count:MAX_PRESENTATION_ROWS+1}
 ];
 const {device}=match;
 const keys:Fields=target==='site'
  ?{id:nodeMember(q,match.site!,'site_id'),tenant,name:nodeMember(q,match.site!,'site_name')}
  :{id:k(match.schema.id),tenant};
 if(target==='device'&&device)keys.name=nodeMember(q,device.index,deviceNames.get(device.dataset.symbol)!);
 const outputs=Object.fromEntries(Object.keys(keys).map(key=>[key,output(key)]));
 const leaf={...q,steps:steps([...filters,{kind:'project',value:record({...keys,sample})}])};
 const aggregates:Fields={
  mean:{kind:'call',name:'avg',args:[output('sample')]},
  samples:{kind:'call',name:'count',args:[output('sample')]}
 };
 return {source:{kind:'regroup' as const,inputs:[leaf] as [IntentType]},steps:steps([
  {kind:'group_by',value:record(outputs)},
  {kind:'project',value:record({...outputs,...aggregates})},...tail
 ])};
}

type Backend={checker:ModelCheckPort;executor:ModelExecutionPort;options:CheckOptions;
 readOffset?:(plan:unknown,parameters:unknown[],offset:number)=>RemoteResult};
export function deviceQuery(integration:Backend,source:string,selection:DeviceSelection,prepare:boolean):DevicePage|undefined{
 const {checker,executor,options}=integration;
 const program=check(source,checker,options);
 const {binding,axes,point,page=0}=selection;
 const offset=page*MAX_PRESENTATION_ROWS;
 if(!Number.isSafeInteger(page)||page<0||!Number.isSafeInteger(offset+MAX_PRESENTATION_ROWS+1))
  throw Error('Invalid device query page');
 const match=recognize(program.bindings.get(binding)!,axes);
 if(!match||match.metric!==selection.metric||(selection.domain!==undefined&&selection.domain!==match.domain))throw Error('Device source changed');
 const rules=rulesFor(program.interactions,binding,axes.value,selection.view);
 const targets=targetsFor(match,rules);
 const canExpand=targets.includes('site')&&rules.some(i=>i.kind==='drill_path');
 const target=selection.target===undefined&&targets.length===1&&targets[0]==='device'?'device':selection.target;
 const {parentSite}=selection;
 if(parentSite!==undefined){
  if(!canExpand||target!=='device'||!parentSite||typeof parentSite.id!=='string'||!parentSite.id||
     typeof parentSite.tenant!=='string'||!parentSite.tenant)throw Error('Invalid drill target');
 }else if(!targets.includes(target))throw Error('Invalid drill target');
 const parameters=[...selection.parameters];
 const intent=detailIntent(match,point,parameters,target,parentSite);
 const encoded=encodeIntent(intent,undefined,checker.supportsLiteralFalse);
 const expected=proofTarget(intent,checker.contractId,encoded);
 const shape=checker.check_type(intent,encoded);
 verifyReceipt(shape.receipt,expected);
 const bound=MAX_PRESENTATION_ROWS+1;
 const columns=match.device?'id,tenant,name,mean,samples':'id,tenant,mean,samples';
 if(shape.container!=='table'||shape.maxRows!==bound||shape.pivot||
    Object.keys(shape.element.fields??{}).join(',')!==columns||
    presentation(shape.element.fields?.mean)!==match.multiplier)throw Error('Unexpected device query result');
 if(prepare)return;
 if(executor.contractId!==checker.contractId||executor.implementationId!==checker.implementationId)throw Error('Device model changed');
 // Only a server-held selection can advance a page. The checked limit and
 // order (mean, id, tenant) stay identical, and the extra group starts the next page.
 const result=offset?integration.readOffset?.(shape.plan,parameters,offset):executor.execute(shape.plan,parameters);
 if(!result||result.max_rows!==bound||result.rows.length>bound||(offset&&!result.rows.length)||
    result.columns.map(c=>c.name).join(',')!==columns)
  throw Error('Invalid device query page');
 let sum=0,total=0;
 const seen=new Set<string>();
 const identity=(value:unknown)=>{
  if((typeof value==='string'&&value.length)||(typeof value==='number'&&Number.isSafeInteger(value)))return String(value);
  throw Error('Missing device identity');
 };
 const internalTenants:string[]=[];
 const internalSelections:DeviceSelection[]=[];
 const details=result.rows.slice(0,MAX_PRESENTATION_ROWS).map(row=>{
  const id=identity(row.id);
  const tenant=identity(row.tenant);
  internalTenants.push(tenant);
  if(seen.has(id))throw Error('Ambiguous device');
  seen.add(id);
  const {mean,samples}=row;
  if(typeof mean!=='number'||!Number.isFinite(mean)||typeof samples!=='number'||!Number.isSafeInteger(samples)||samples<1)
   throw Error('Invalid device samples');
  const weight=match.deviceWeighted?1:samples;
  sum+=mean*weight;
  total+=weight;
  if(canExpand&&target==='site')internalSelections.push({
   binding,axes,view:selection.view,metric:match.metric,domain:match.domain,parameters:selection.parameters,
   point:{...point,mean,samples},target:'device',parentSite:{id,tenant}
  });
  return {id,...(typeof row.name==='string'?{name:row.name}:{}),mean:mean*match.multiplier,samples};
 });
 const truncated=result.rows.length>MAX_PRESENTATION_ROWS;
 if(!page&&!truncated&&(!Number.isSafeInteger(total)||!total||!Number.isFinite(sum)||
    (point.samples!==undefined&&total!==point.samples)||(point.devices!==undefined&&details.length!==point.devices)||
    Math.abs(sum/total-point.mean)>1e-8*Math.max(1,Math.abs(point.mean))))
  throw Error('Device observations do not match the selected aggregate');
 const paging={truncated,...(page||truncated?{page}:{}),
  ...(truncated&&integration.readOffset&&{internalNext:{...selection,page:page+1}}),
  ...(page>0&&{internalPrevious:{...selection,page:page-1}})
 };
 return target==='site'?{sites:details,...paging,...(canExpand?{internalSelections}:{internalTenants})}:{devices:details,...paging,internalTenants};
}
