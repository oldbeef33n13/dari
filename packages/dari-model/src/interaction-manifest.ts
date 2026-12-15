import type {CheckedInteraction} from '@local/dari-core';
import type {Descriptor,InteractionIR} from './interaction-ir.ts';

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
  const site=target==='ic::Site::SOURCE'&&rule.via==='ic::DEVICE_BELONGS_TO_SITE'||
   rule.kind==='action'&&rule.target==='ic::device_site';
  const tenantInfo=target==='ic::Tenant::SOURCE'&&rule.via==='ic::DEVICE_BELONGS_TO_TENANT'||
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

// One action per proven column. A view override only changes that column,
// including when a physical link presents two independent device names.
export function columnPolicies(rules:CheckedInteraction[],columns:{index:number;domain:string}[],keys:string[],notices:string[]){
 const policies=new Map<number,EntityPolicy>();
 for(const {index,domain} of columns){
  const field=keys[index],applicable=rules.filter(r=>r.field===field);
  if(domain==='device'){
   policies.set(index,devicePolicy(applicable,field,notices));
   continue;
  }
  const choices=applicable.filter(r=>r.kind==='open_profile');
  if(choices.length!==applicable.length)notices.push('交互未启用。此对象未登记所指定的关联动作。');
  const scoped=choices.filter(r=>r.view);
  const selected=scoped.length?scoped:choices;
  const enabled=!selected.some(r=>r.mode==='off');
  if(!enabled&&selected.some(r=>r.mode!=='off'))notices.push('同一视图上的档案动作声明冲突，已停用这一项。');
  policies.set(index,{enabled,declared:!!selected.length});
 }
 if(rules.some(r=>!columns.some(c=>keys[c.index]===r.field)))
  notices.push('交互未启用。请将动作绑定到能核实身份的名称列。');
 return policies;
}

// Only project public fields. The plan also holds query references and
// typed category values that must never be serialized into a delivery.
export function describeInteractions(ir:InteractionIR){
 const blocks:Descriptor[]=[
  ...ir.tables.map(({id,coverage,total,actions,unavailable})=>({id,coverage,total,actions,unavailable})),
  ...ir.charts.map(({id,actions,unavailable})=>({id,actions,unavailable}))
 ];
 const reactive={version:1,bindings:ir.bindings.map(({source,target,dimension,origin})=>({source,target,dimension,origin}))};
 const chartLinks=new Map<string,{targets:string[];labels:string[];dimension:string;explicit:string[]}>();
 const tableLinks=new Map<string,{chartId:string;labels:string[];dimension:string}[]>();
 for(const {source,target,dimension,origin,labels} of ir.bindings){
  const link=chartLinks.get(source)??{targets:[],labels,dimension,explicit:[]};
  link.targets.push(target);
  if(origin==='declared')link.explicit.push(target);
  chartLinks.set(source,link);
  const links=tableLinks.get(target)??[];
  links.push({chartId:source,labels,dimension});
  tableLinks.set(target,links);
 }
 const lines=blocks.map(b=>b.id.replace('chart_','图 ').replace('table_','表 ')+
  (b.coverage?'（'+({full:'全量',preview:'预览',snapshot:'结果集'})[b.coverage]+' '+b.total+' 条）':'')+
  ' · '+b.actions.map(a=>a.label+(a.origin==='declared'?'（声明）':'')).join('、')+
  (b.unavailable.length?'。'+b.unavailable.join(''):''));
 return {chartLinks,tableLinks,reactive,manifest:{version:1,blocks},receipt:['交互能力',...lines].join('\n')};
}
