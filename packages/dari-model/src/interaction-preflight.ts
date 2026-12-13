import {canLinkCategory,categoryRules,type CheckedInteraction,type Program} from '@local/dari-core';
import {inspectDrill,rulesFor} from './device-query.ts';
import {canPage} from './table-page.ts';
import {snapshotProjection} from './table-profiles.ts';
import {columnPolicies} from './interaction-manifest.ts';
import {profileTitle} from './entity-catalog.ts';

// Only the checked Answer and query shapes are available here. Never execute a query,
// cache a ticket, or certify the actual rows/actions before the runtime proof.
export function preflightInteractions(p:Program):string{
 const figures=p.answerFigures??[],notes=new Set<string>(),seen=new Set<CheckedInteraction>();
 const tables=figures.filter(f=>f.kind==='Table');
 const full=new Set<typeof figures[number]>();
 const label=(f:typeof figures[number])=>f.view??f.source;
 const record=(rules:CheckedInteraction[])=>rules.forEach(r=>seen.add(r));
 const matches=(f:typeof figures[number])=>p.interactions.filter(r=>r.valid&&r.source===f.source&&(!r.view||r.view===f.view));
 const board=(q:NonNullable<import('@local/dari-core').Binding['intent']>):boolean=>
  q.nodes.some(n=>n.dataset.symbol==='ic::NETWORK_BOARD_KPI')||!!q.branches?.some(board);
 for(const [name,b] of p.bindings){
  if(!b.internal&&b.intent&&board(b.intent))notes.add('核对 '+name+' 的对象粒度：NETWORK_BOARD_KPI 是板卡采样。若问网络设备本身，请查 ic::NETWORK_DEVICE_KPI 的 device_cpu_sample / device_memory_sample，不能用板卡样本代替。');
 }
 for(const f of tables){
  const b=p.bindings.get(f.source);
  if(!b?.intent)continue;
  const rules=matches(f).filter(r=>r.kind==='open_profile'||r.kind==='action'||r.kind==='navigate');
  record(rules);
  if(!f.nested&&canPage(b)){
   full.add(f);
   notes.add(label(f)+' 可检查全量分页、搜索和列操作。');
  }else if(b.includeTotal){
   notes.add(label(f)+' 无法证明全量分页。明细须保留身份、稳定排序后 truncate(110)，关联不能放大行数。勿将预览当作全量。');
  }
  const keys=Array.isArray(f.spec.columns)?f.spec.columns:Object.keys(b.result?.element.fields??{});
  const links=f.nested?undefined:snapshotProjection(b,keys,p.model);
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
 for(const f of figures){
  const b=p.bindings.get(f.source);
  if(!b?.intent)continue;
  const {x,value,series,category}=f.spec;
  if(f.kind==='LineChart'&&typeof x==='string'&&typeof value==='string'){
   const rules=rulesFor(p.interactions,f.source,value,f.view);
   record(rules);
   const {targets,reason}=inspectDrill(b,{x,value,...(typeof series==='string'?{series}:{})},rules);
   const prefix=label(f)+' ('+f.source+'.'+value+') ';
   if(targets.length)notes.add(prefix+(rules.some(r=>r.kind==='drill_path')?'逐层下钻候选：站点 → 本站设备':'下钻候选（按优先顺序）：'+targets.map(t=>t==='site'?'站点':'设备').join('、')));
   else if(rules.length)notes.add(prefix+(reason?'无法下钻。'+reason:'已关闭下钻。'));
  }
  const column=f.kind==='BarChart'?category:f.kind==='PieChart'?x:undefined;
  if(typeof column!=='string')continue;
  for(const t of tables){
   const selected=categoryRules({name:f.source,view:f.view,column,interactions:p.interactions},{name:t.source,view:t.view});
   if(!selected||selected.some(r=>!r.valid))continue;
   record(selected);
   const title=label(f)+' → '+label(t);
   if(selected.some(r=>r.mode==='off')){notes.add(title+' 已关闭筛选。');continue;}
   const test=(field?:string)=>canLinkCategory({binding:b,column},{binding:p.bindings.get(t.source)!,field},p.bindings);
   if(full.has(t)&&(selected.length?selected.every(r=>test(r.targetField)):test()))notes.add(title+' 分类筛选候选（'+(selected.length?'显式':'自动')+'）。');
   else if(selected.length)notes.add(title+' 无法确认联动。仅支持同范围的原始分类维度与可全量翻页明细。日期分桶、聚合结果、每组前 N 均不能用作这种联动，保留业务口径并说明限制。');
  }
 }
 for(const r of p.interactions)if(r.valid&&!seen.has(r))
  notes.add(r.source+'.'+r.field+' 未匹配到对应的 Answer 视图。'+(r.kind==='filter'?'分类筛选要求饼图或柱图的原始分组字段，不能从折线或日期分桶筛选峰值采样。':'请核对交互类型、数据列和视图名称。'));
 return notes.size?['交互预检（未读业务行，候选仍需运行时验证，条件分支以实际展示为准）',...Array.from(notes,n=>'- '+n),'请在正式提交前处理问题，保留用户指定的口径与交互。交付后不要重复提交。'].join('\n'):'';
}
