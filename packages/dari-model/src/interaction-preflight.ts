import {intentInputs,scanSource} from '@local/dari-core';
import {canLinkCategory,categoryRules,encodeIntent,tableDetail,type Binding,type CheckedInteraction,type Node,type Program} from '@local/dari-core';
import {inspectDrill,rulesFor} from './device-query.ts';
import {canPage} from './table-page.ts';
import {snapshotProjection} from './table-profiles.ts';
import {siteAlarmPolicy,siteAlarmShape} from './site-alarm-drill.ts';
import {trendAxes} from './trend-query.ts';
import {dateParameters} from './view-actions.ts';
import {columnPolicies} from './interaction-manifest.ts';
import {profileTitle} from './entity-catalog.ts';

// Compare only scope and calendar boundaries, never metric names, titles,
// or rendered dates. No parameter text, tenant keys or query data is emitted.
function trendScope(b:Binding,bindings:Program['bindings']){
 const slots=dateParameters(b);
 if(!slots)return;
 const {q,bucket,limit}=slots;
 function reference(node?:Node):unknown{
  if(node?.k==='literal')return ['literal',node.value];
  if(node?.k==='ref'){
   const ref=bindings.get(node.path[0]);
   if(ref?.internal&&node.path.length===1)return reference(ref.ast);
   return ['ref',node.path];
  }
  if(node?.k==='call')return ['call',node.name,node.args.map(reference)];
  throw Error('Unknown static parameter');
 }
 try{
  const {json,constants,parameterTypes}=encodeIntent({...q,steps:q.steps.map(s=>s.kind==='project'?
   {...s,value:{kind:'record',fields:{day:bucket}}}:s)});
  const parameters=Array.from(parameterTypes.keys(),i=>constants.has(i)?['literal',constants.get(i)]:reference(b.parameters?.[i]));
  return JSON.stringify([json,parameters,limit]);
 }catch{return;}
}

type Daily={source:string;binding:Binding;metric:'cpu'|'memory';hasWeight:boolean;eligible:boolean};
function adviseTrends(daily:Daily[],p:Program,notes:Set<string>){
 const grouped=new Map<string,Daily[]>();
 for(const item of daily){
  const group=grouped.get(item.source)??[];
  group.push(item);
  grouped.set(item.source,group);
 }
 const pair=(items:Daily[])=>items.length===2&&items[0].metric!==items[1].metric;
 const hint='用同一份查询只投影日键、avg(k.device_cpu_sample)、count(k.device_cpu_sample)、avg(k.device_memory_sample)、count(k.device_memory_sample)，按日升序并覆盖整个窗口。两张单系列 LineChart 共用该表，各取一个均值列，无需 interaction!。';
 for(const [name,items] of grouped)if(pair(items)){
  if(items.every(i=>i.eligible))notes.add(name+' 可检查两图同步日期和独立采样。需要完整自然日范围和两项有效样本数。');
  else notes.add(name+' 不能同步日期和独立采样。'+(items.some(i=>!i.hasWeight)?'缺少对应指标的有效样本数。':'请核对投影、排序及时间范围。')+hint);
 }
 if(!pair(daily)||grouped.size!==2)return;
 const [a,b]=daily;
 const scope=trendScope(a.binding,p.bindings);
 const prefix=a.source+' 与 '+b.source+' 是独立查询，不能同步日期或切换小时采样。';
 if(!scope||scope!==trendScope(b.binding,p.bindings)){
  notes.add(prefix+'时间或筛选条件无法证明一致，保留各自的范围。');
  return;
 }
 notes.add(prefix+(daily.some(i=>!i.hasWeight)?'缺少对应指标的有效样本数。':'')+
  '两张图使用相同的范围参数。若用户对照同范围的日均趋势，请在提交前改为共享查询并重新检查。'+hint+'若明确要求独立改期，保留原稿。');
}

function siteCountGap(b:Binding){
 const q=b.intent,source=intentInputs(q)?.[0];
 if(q?.source.kind!=='regroup'||source?.source.kind!=='scan'||scanSource(source).nodes[scanSource(source).root]?.dataset.symbol!=='ic::CurrentAlarm::SOURCE')return;
 const group=q.steps[0],input=source.steps.at(-1);
 if(group?.kind!=='group_by'||group.value.kind!=='record'||input?.kind!=='project'||input.value.kind!=='record')return;
 const fields=input.value.fields;
 if(!Object.values(group.value.fields).some(key=>{
  const e=key.kind==='output'&&fields[key.name];
  return e&&e.kind==='member'&&scanSource(source).nodes[e.node]?.dataset.symbol==='ic::Site::SOURCE';
 }))return;
 const project=q.steps.find(s=>s.kind==='project');
 if(project?.value.kind!=='record'||!Object.values(project.value.fields).some(e=>e.kind==='call'&&e.name==='count'))return;
 return source.steps.some(s=>s.kind==='exists')?
  '请核对站点身份分组、count() 和存在性条件。历史明细可核实告警或站点所属租户的 ID、名称等值匹配。保留完整范围，不能为下钻删减条件。':
  '如按站点统计事件，请经 ALARM_SITE_REFERENCE 关联，按站点身份分组，只投影站点 ID、名称、count() 后排序取数。不要改变原指标或范围。';
}

// Only the checked Answer and query shapes are available here. Never execute a query,
// cache a ticket, or certify the actual rows/actions before the runtime proof.
export function preflightInteractions(p:Program):string{
 const figures=p.answerFigures??[],notes=new Set<string>(),seen=new Set<CheckedInteraction>();
 const tables=figures.filter(f=>f.kind==='Table');
 const full=new Set<typeof figures[number]>();
 const label=(f:typeof figures[number])=>f.view??f.source;
 const record=(rules:CheckedInteraction[])=>rules.forEach(r=>seen.add(r));
 function alarmDrill(f:typeof figures[number],count:string){
  const {rules,enabled}=siteAlarmPolicy(p.interactions,f.source,count,f.view);
  record(rules);
  const prefix=label(f)+'.'+count+' ';
  notes.add(prefix+(enabled?'可检查站点计数的告警明细，沿用原查询范围（'+(rules.length?'显式':'自动')+'）。':
   rules.some(r=>r.mode==='off')?'已关闭下钻。':'站点计数仅支持下钻到 ic::CurrentAlarm::SOURCE，请核对声明。'));
 }
 const matches=(f:typeof figures[number])=>p.interactions.filter(r=>r.valid&&r.source===f.source&&(!r.view||r.view===f.view));
 const board=(q:NonNullable<Binding['intent']>):boolean=>
  q.source.kind==='scan'&&scanSource(q).nodes.some(n=>n.dataset.symbol==='ic::NetworkBoardKpi::SOURCE')||!!intentInputs(q)?.some(board);
 for(const [name,b] of p.bindings){
  // The SQLite adapter can emit an unquoted projection alias. Flag collisions
  // before the execution step, without reading a business row or changing SQL.
  if(!b.internal&&b.intent)for(const key of Object.keys(b.result?.element.fields??{})){
   if(/^(index|select|table|where|group|order|join|limit|distinct|union|having|from|as|into|values|default|constraint)$/i.test(key))
    notes.add(name+'.'+key+' 与 SQLite 关键字冲突，可能无法执行。请用业务含义明确的投影别名（如 port_index），同步更新引用，再检查。');
  }
  if(!b.internal&&b.intent&&board(b.intent))notes.add('核对 '+name+' 的对象粒度：NETWORK_BOARD_KPI 是板卡采样。若问网络设备本身，请查 ic::NetworkDeviceKpi::SOURCE 的 device_cpu_sample / device_memory_sample，不能用板卡样本代替。');
 }
 for(const f of tables){
  const b=p.bindings.get(f.source);
  if(!b?.intent)continue;
  const rules=matches(f).filter(r=>r.kind==='open_profile'||r.kind==='action'||r.kind==='navigate');
  record(rules);
  if(!f.nested&&canPage(b)){
   full.add(f);
   notes.add(label(f)+' 可检查全量分页、搜索和列操作。');
  }else if(b.includeTotal&&b.intent.steps.some(s=>s.kind==='group_by')){
   notes.add(label(f)+' 是分组结果。truncate 保留分组总数，不能保证全量明细翻页。请保留原分组口径。');
  }else if(b.includeTotal){
   notes.add(label(f)+' 无法证明全量分页。明细须保留身份、稳定排序后 truncate(110)，关联不能放大行数。勿将预览当作全量。');
  }
  const keys=Array.isArray(f.spec.columns)?f.spec.columns:Object.keys(b.result?.element.fields??{});
  const shape=!f.nested&&siteAlarmShape(b);
  if(shape&&keys.includes(shape.count))alarmDrill(f,shape.count);
  const links=f.nested?undefined:snapshotProjection(b,keys,p.model);
  for(const {index,key,domain} of links?.missing??[])
   notes.add(label(f)+'.'+keys[index]+' 缺少 '+key+'，无法核实'+profileTitle(domain)+'身份。若按对象分组，保留该标识并在 columns 隐藏。若按名称汇总，不要拆分原分组。');
  if(!links?.links.length){
   if(rules.length)notes.add(label(f)+' 无法核实档案身份。请保留唯一标识，并把动作绑定到对应的原始名称列。');
   continue;
  }
  const warnings:string[]=[];
  const policies=columnPolicies(rules,links.links,keys,warnings);
  for(const w of warnings)notes.add(label(f)+' '+w);
  for(const {index,domain} of links.links){
   const d=policies.get(index)!;
   const message=d.enabled?profileTitle(domain)+'候选'+(d.site?'、站点':'')+(d.tenantInfo?'、租户':'')+(d.alarms?'、当前告警':''):'已关闭档案';
   notes.add(label(f)+'.'+keys[index]+' '+message);
  }
 }
 const daily:Daily[]=[];
 for(const f of figures){
  const b=p.bindings.get(f.source);
  if(!b?.intent)continue;
  const {x,value,series,category}=f.spec;
  if(f.kind==='LineChart'&&typeof x==='string'&&typeof value==='string'){
   const rules=rulesFor(p.interactions,f.source,value,f.view);
   record(rules);
   const {targets,reason,networkDaily}=inspectDrill(b,{x,value,...(typeof series==='string'?{series}:{})},rules);
   if(targets.length&&!f.nested&&!series){
    const range=dateParameters(b);
    if(!range)notes.add(label(f)+' 无法确认改期入口。按完整自然日查询时，分桶时间列应使用 >= 起日当地零点和 < 末日次日当地零点。若用户要求部分日期，保留原窗口。');
    if(networkDaily){
     const axes=trendAxes(b);
     daily.push({...networkDaily,source:f.source,binding:b,eligible:!!range&&axes?.x===x&&axes[networkDaily.metric]===value});
    }
   }
   const prefix=label(f)+' ('+f.source+'.'+value+') ';
   if(targets.length)notes.add(prefix+(rules.some(r=>r.kind==='drill_path')?'逐层下钻候选：站点 → 本站设备':'下钻候选（按优先顺序）：'+targets.map(t=>t==='site'?'站点':'设备').join('、')));
   else if(rules.length)notes.add(prefix+(reason?'无法下钻。'+reason:'已关闭下钻。'));
  }
  const shape=!f.nested&&(f.kind==='BarChart'||f.kind==='Table')&&siteAlarmShape(b);
  if(shape&&f.kind==='BarChart'&&!series&&shape.siteName===category&&shape.count===value)alarmDrill(f,shape.count);
  if(!f.nested&&(f.kind==='BarChart'||f.kind==='Table')&&!shape){
   const gap=siteCountGap(b);
   if(gap)notes.add(f.source+' 无法核实站点计数对应的历史告警。'+gap+'站点档案的当前告警不能替代原范围明细。');
  }
  const column=f.kind==='BarChart'?category:f.kind==='PieChart'?x:undefined;
  if(typeof column!=='string')continue;
  let automatic=0,missing=false;
  const source=intentInputs(b.intent)?.[0],dataset=source?.source.kind==='scan'?source.source.nodes[scanSource(source).root]?.dataset:undefined;
  for(const t of tables){
   const selected=categoryRules({name:f.source,view:f.view,column,interactions:p.interactions},{name:t.source,view:t.view});
   if(!selected||selected.some(r=>!r.valid))continue;
   record(selected);
   const title=label(f)+' → '+label(t);
   if(selected.some(r=>r.mode==='off')){notes.add(title+' 已关闭筛选。');continue;}
   const test=(field?:string)=>canLinkCategory({binding:b,column},{binding:p.bindings.get(t.source)!,field},p.bindings);
   if(full.has(t)&&(selected.length?selected.every(r=>test(r.targetField)):test())){
    notes.add(title+' 分类筛选候选（'+(selected.length?'显式':'自动')+'）。');
    if(!selected.length)automatic++;
   }
   else if(selected.length)notes.add(title+' 无法确认联动。仅支持同范围的原始分类维度与可全量翻页明细。日期分桶、聚合结果、每组前 N 均不能用作这种联动，保留业务口径并说明限制。');
   else if(dataset&&!f.nested&&!t.nested){
    const q=p.bindings.get(t.source)?.intent,detail=q&&tableDetail(q);
    if(detail&&scanSource(detail.leaf).nodes[scanSource(detail.leaf).root]?.dataset.id===dataset.id)missing=true;
   }
  }
  if(automatic>1)notes.add(label(f)+' 有多张可自动联动的明细表。若用户只允许筛某张表，给各表独立 view，在 interaction! 中用 filter(target: 目标视图.原始分类列) 限定。未指定目标时由用户选择。');
  if(missing&&!automatic&&!shape&&!matches(f).some(r=>r.kind==='filter'))
   notes.add(label(f)+' 未匹配到可联动明细。若要求点图筛选，核对原始分组维度、两边的筛选条件和参数。全量明细稳定排序后用 truncate(110)，保留用户指定的前 N 条或独立范围。');
 }
 adviseTrends(daily,p,notes);
 for(const r of p.interactions)if(r.valid&&!seen.has(r))
  notes.add(r.source+'.'+r.field+' 未匹配到对应的 Answer 视图。'+(r.kind==='filter'?'分类筛选要求饼图或柱图的原始分组字段，不能从折线或日期分桶筛选峰值采样。':'请核对交互类型、数据列和视图名称。'));
 return notes.size?['交互预检（未读业务行，候选仍需运行时验证，条件分支以实际展示为准）',...Array.from(notes,n=>'- '+n),'请在正式提交前处理问题，保留用户指定的口径与交互。交付后不要重复提交。'].join('\n'):'';
}
