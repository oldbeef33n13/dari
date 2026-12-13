import type {CheckedInteraction} from '@local/dari-core';

type Origin='default'|'inferred'|'declared';
type Capability={kind:string;label:string;origin:Origin};
type Descriptor={id:string;coverage?:'full'|'preview'|'snapshot';total?:number;actions:Capability[];unavailable:string[]};
type EntityPolicy={enabled:boolean;site?:boolean;tenantInfo?:boolean;alarms?:boolean;declared:boolean};

// The IC host owns this read-only action catalog. No method, URL or field
// mapping in a manuscript is ever executed as an implementation.
export function devicePolicy(rules:CheckedInteraction[],field:string|undefined,notices:string[]):EntityPolicy{
 const policy:EntityPolicy={enabled:true,declared:false};
 const choices=new Map<string,CheckedInteraction[]>();
 for(const rule of rules){
  if(rule.field!==field){
   notices.push('交互未启用。设备档案必须绑定到已核实身份的设备名称列。');continue;
  }
  const target=rule.kind==='navigate'?rule.target:undefined;
  const site=target==='ic::SITE'&&rule.via==='ic::DEVICE_BELONGS_TO_SITE'||
   rule.kind==='action'&&rule.target==='ic::device_site';
  const tenantInfo=target==='ic::TENANT'&&rule.via==='ic::DEVICE_BELONGS_TO_TENANT'||
   rule.kind==='action'&&rule.target==='ic::device_tenant';
  const alarms=rule.kind==='action'&&rule.target==='ic::current_alarms';
  const key=site?'site':tenantInfo?'tenantInfo':alarms?'alarms':
   rule.kind==='open_profile'||rule.kind==='action'&&rule.target==='ic::device_profile'?'enabled':undefined;
  if(!key){
   notices.push('交互未启用。没有已发布且允许读取的实体动作或关联路径。');continue;
  }
  const group=choices.get(key)??[];
  group.push(rule);
  choices.set(key,group);
 }
 for(const key of ['enabled','site','tenantInfo','alarms'] as const){
  const candidates=choices.get(key);
  if(!candidates)continue;
  const local=candidates.filter(c=>c.view);
  const selected=local.length?local:candidates;
  const disabled=selected.some(c=>c.mode==='off');
  if(disabled&&selected.some(c=>c.mode!=='off'))notices.push('同一视图上的设备动作声明冲突，已停用这一项。');
  policy[key]=!disabled;
  if(key==='enabled')policy.declared=true;
 }
 return policy;
}

// Build this list from actual deliveries, after all model preflights and
// fallback decisions. Never expose query symbols, values, plans or tickets.
export function describeInteractions(charts:Record<string,unknown>[],tables:Record<string,unknown>[],declared:Set<string>){
 const blocks:Descriptor[]=[];
 for(const table of tables){
  const id=String(table.id);
  const coverage=table.snapshot?(table.matchedTotal?'preview':'snapshot'):'full';
  const actions:Capability[]=[
   {kind:'page',label:'分页',origin:'default'},
   {kind:'search',label:'搜索',origin:'default'}
  ];
  if(Array.isArray(table.columns))actions.push(
   {kind:'sort',label:'多列排序',origin:'default'},
   {kind:'filter',label:'按列筛选',origin:'default'}
  );
  actions.push({kind:'export',label:Array.isArray(table.columns)?'导出匹配结果':'导出当前页',origin:'default'});
  if(table.profileColumn!==undefined){
   actions.push({kind:'open_profile',label:'查看设备档案',origin:declared.has(id)?'declared':'inferred'});
   if(table.site)actions.push({kind:'navigate',label:'查看所属站点',origin:'declared'});
   if(table.tenantInfo)actions.push({kind:'navigate',label:'查看所属租户',origin:'declared'});
   if(table.alarms)actions.push({kind:'action',label:'查看当前告警摘要',origin:'declared'});
  }
  blocks.push({id,coverage,total:Number(table.total),actions,unavailable:coverage==='preview'?
   ['仅可操作已交付的预览行。当前结果缺少可复查的完整分页计划。']:[]});
 }
 for(const chart of charts){
  const id=String(chart.id);
  const actions:Capability[]=[{kind:'display',label:'显示设置、放大与下载',origin:'default'}];
  const unavailable:string[]=[];
  if(chart.kind!=='figure'){
   actions.push({kind:'select',label:'选点与追问',origin:'default'});
   if(chart.range)actions.push({kind:'range',label:'调整查询日期',origin:'inferred'});
   const drills=Array.isArray(chart.drills)?chart.drills:chart.drill?[chart.drill]:[];
   for(const drill of drills)actions.push({kind:'drill_down',
    label:(drill.target==='site'?'按站点查看':'按设备查看')+(drill.preferred?'（优先）':''),
    origin:declared.has(id)&&(!drills.some(item=>item.preferred)||drill.preferred)?'declared':'inferred'});
   if(!drills.length)unavailable.push('未启用下钻。需有可验证的指标、分组和可用的查询动作。');
   if(chart.path)actions.push({kind:'drill_path',label:'站点明细继续按设备展开',origin:'declared'});
  }
  if(chart.link){
   const {targets,explicit}=chart.link as {targets:string[];explicit?:string[]};
   for(const t of targets)actions.push({kind:'filter',label:'筛选表 '+t.slice(6),origin:explicit?.includes(t)?'declared':'inferred'});
  }else if(['PieChart','BarChart'].includes((chart.figure as {type?:string})?.type??'')){
   unavailable.push('当前回答中没有匹配且可联动的明细表。');
  }
  blocks.push({id,actions,unavailable});
 }
 const lines=blocks.map(b=>b.id.replace('chart_','图 ').replace('table_','表 ')+
  (b.coverage?'（'+({full:'全量',preview:'预览',snapshot:'结果集'})[b.coverage]+' '+b.total+' 条）':'')+
  ' · '+b.actions.map(a=>a.label+(a.origin==='declared'?'（声明）':'')).join('、')+
  (b.unavailable.length?'。'+b.unavailable.join(''):''));
 return {manifest:{version:1,blocks},receipt:['交互能力',...lines].join('\n')};
}
