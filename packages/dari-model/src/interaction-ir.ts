import type {CategoryFilter} from '@local/dari-core';
import {tableOperations,validTableOptions,type Column} from './table-options.ts';
import type {TablePlan} from './table-page.ts';
import type {ViewRequest} from './view-actions.ts';

type Origin='default'|'inferred'|'declared';
type Capability={kind:string;label:string;origin:Origin};
type View={id:string;actions:Capability[];unavailable:string[]};
type WindowState={id:string;type:'Window';initial:{offset:0;size:25}};
type SelectionState={id:string;type:'Option<CategoryRef>';initial:null;member:string};
type TableView=View&{
 coverage:'full'|'preview'|'snapshot';total:number;query?:string;columns?:Column[];
 reads:{window:WindowState;filters:Map<string,SelectionState>};
};
export type Descriptor=View&Partial<Pick<TableView,'coverage'|'total'>>;
type Binding={
 source:string;target:string;dimension:string;origin:'inferred'|'declared';
 event:'selectCategory';transition:{set:SelectionState;resetOffset:WindowState};
 labels:string[];values:CategoryFilter['values'];
};
export type InteractionIR={
 irVersion:1;tables:TableView[];charts:View[];bindings:Binding[];
};
export type PageProof={query:string;filters:CategoryFilter[]};

// A chart index must refer to the same category on every target.
function sameCategories(a:CategoryFilter,b:CategoryFilter){
 return a.member===b.member&&a.values.length===b.values.length&&a.labels.length===b.labels.length&&
  a.values.every((v,i)=>v===b.values[i]&&a.labels[i]===b.labels[i]);
}

// The core's categoryFilters has already checked the raw dimension, predicates,
// bound parameters and declared targets. Bind only the charts that survived
// delivery and tables for which the host successfully prepared the first page.
export function compileInteractions(charts:Record<string,unknown>[],tables:Record<string,unknown>[],
 declared:ReadonlySet<string>,pages:ReadonlyMap<string,PageProof>):InteractionIR{
 const ir:InteractionIR={irVersion:1,tables:[],charts:[],bindings:[]};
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
  if(Array.isArray(table.entities)){
   const available=new Map<string,Origin>();
   for(const {label,column,type} of table.entities){
    if(type==='device-contributors'){
     actions.push({kind:'drill_down',label,origin:'inferred'});
     continue;
    }
    if(type==='site-alarm-drill'){
     actions.push({kind:'drill_down',label:'按原统计范围查看告警明细',origin:declared.has(id+'.'+column)?'declared':'inferred'});
     continue;
    }
    const explicit=declared.has(id+'.'+column);
    if(!available.has(label)||explicit)available.set(label,explicit?'declared':'inferred');
   }
   for(const [label,origin] of available)actions.push({kind:'open_profile',label,origin});
  }
  if(table.site)actions.push({kind:'navigate',label:'查看所属站点',origin:'declared'});
  if(table.tenantInfo)actions.push({kind:'navigate',label:'查看所属租户',origin:'declared'});
  if(table.alarms)actions.push({kind:'action',label:'查看当前告警摘要',origin:'declared'});
  const query=coverage==='full'&&table.actionId?pages.get(id)?.query:undefined;
  ir.tables.push({id,coverage,total:Number(table.total),query,actions,
   columns:Array.isArray(table.columns)?table.columns:undefined,
   reads:{window:{id:id+'.window',type:'Window',initial:{offset:0,size:25}},filters:new Map()},
   unavailable:coverage==='preview'?['仅可操作已交付的预览行。当前结果缺少可复查的完整分页计划。']:[]});
 }
 const dimensions=new Map<string,string>();
 for(const chart of charts){
  const id=String(chart.id);
  const actions:Capability[]=[{kind:'display',label:'显示设置、放大与下载',origin:'default'}];
  const unavailable:string[]=[];
  if(chart.kind!=='figure'){
   actions.push({kind:'select',label:'选点与追问',origin:'default'});
   if(chart.range)actions.push({kind:'range',label:'调整查询日期',origin:'inferred'});
   if(chart.trend)actions.push({kind:'sample',label:'同步日期，分别选择日均或小时均值',origin:'inferred'});
   const drills=Array.isArray(chart.drills)?chart.drills:chart.drill?[chart.drill]:[];
   for(const drill of drills)actions.push({kind:'drill_down',
    label:(drill.target==='site'?'按站点查看':'按设备查看')+(drill.preferred?'（优先）':''),
    origin:declared.has(id)&&(!drills.some(item=>item.preferred)||drill.preferred)?'declared':'inferred'});
   if(!drills.length)unavailable.push('未启用下钻。需有可验证的指标、分组和可用的查询动作。');
   if(chart.path)actions.push({kind:'drill_path',label:'站点明细继续按设备展开',origin:'declared'});
  }
  const type=(chart.figure as {type?:string})?.type;
  if(type==='BarChart'&&chart.breakdown){
   actions.push({kind:'drill_down',label:'按原统计范围查看告警明细',origin:declared.has(id)?'declared':'inferred'});
  }else if(chart.kind==='figure'&&(type==='PieChart'||type==='BarChart')){
   const candidates=ir.tables.flatMap(table=>{
    if(!table.query)return [];
    const matches=pages.get(table.id)!.filters.filter(f=>f.chartId===id);
    return matches.length===1?[{table,proof:matches[0]}]:[];
   });
   const first=candidates[0]?.proof;
   if(first&&first.values.length&&first.values.length===first.labels.length&&
      candidates.every(({proof})=>sameCategories(first,proof))){
    const {member,labels,values}=first;
    const dimension=dimensions.get(member)??'dimension_'+(dimensions.size+1);
    dimensions.set(member,dimension);
    candidates.sort((a,b)=>Number(!!b.proof.preferred)-Number(!!a.proof.preferred));
    for(const {table,proof} of candidates){
     const target=table.id,origin=proof.declarationAt===undefined?'inferred':'declared';
     const {window,filters}=table.reads;
     const state:SelectionState=filters.get(dimension)??{id:target+'.'+dimension,type:'Option<CategoryRef>',initial:null,member};
     filters.set(dimension,state);
     ir.bindings.push({source:id,target,dimension,origin,event:'selectCategory',
      transition:{set:state,resetOffset:window},labels,values});
     actions.push({kind:'filter',label:'筛选表 '+target.slice(6),origin});
    }
   }else unavailable.push('当前回答中没有匹配且可联动的明细表。');
  }
  ir.charts.push({id,actions,unavailable});
 }
 return ir;
}

// The v1 request contains a complete selection for this target, not a delta.
// A null raw value is a selected category. No reference means no predicate.
export function pageInputs(ir:InteractionIR,req:Extract<ViewRequest,{action:'page'}>){
 const {page,search,filter,chartId,sessionId,action,deliveryId,actionId,version,...options}=req;
 const table=ir.tables.find(t=>t.id===chartId);
 if(!table?.query||table.coverage!=='full'||!validTableOptions(options)||
    !Number.isSafeInteger(page)||page<0||page>=Math.ceil(table.total/(options.size??table.reads.window.initial.size)))
  throw Error('Invalid table page');
 if(search!==undefined&&(typeof search!=='string'||!search||search.length>128||search.trim()!==search||/[\p{Cc}\u2028\u2029]/u.test(search)))
  throw Error('Invalid table search');
 if(options.sort?.length||options.columnFilters?.length||options.facet)tableOperations(options,table.columns??[]);
 if(filter===undefined)return {page,search,options,filter:undefined};
 const refs=Array.isArray(filter)?filter:[filter];
 if(!refs.length||refs.length>table.reads.filters.size)throw Error('Invalid chart selection');
 const seen=new Set<SelectionState>();
 const conditions:TablePlan['filter']=[];
 for(const ref of refs){
  const binding=ir.bindings.find(b=>b.target===chartId&&b.source===ref?.chartId);
  if(!binding||Object.keys(ref).length!==2||!Number.isSafeInteger(ref.index)||ref.index<0||
     ref.index>=binding.values.length||seen.has(binding.transition.set))throw Error('Invalid chart selection');
  const state=binding.transition.set;
  seen.add(state);
  conditions.push({member:state.member,value:binding.values[ref.index]});
 }
 return {page,search,options,filter:conditions.length===1?conditions[0]:conditions};
}
