import {projectedTime} from './projected-time.ts';
import {provesGrain} from './grain-proof.ts';
import {intentInputs,type IntentType} from '@local/dari-core';
import {isDeepStrictEqual} from 'node:util';
import {proveCapability,type SampleFacts} from './capability-model.ts';
import {check,resolve,encodeIntent,proofTarget,verifyReceipt,present,type Type,type QueryExprType,type QueryOperation} from '@local/dari-core';
import {windowFor} from './device-query.ts';
import type {createIntegration} from './dari-integration.ts';
import {meanStages,appendConditionalStages,conditionalTargets,markedBy,type Conditional,type Condition,planReduction,verifyMean,verifyShare,type Reduction,type MeanStep,type Weight} from './metric-reduction.ts';

type Backend=Awaited<ReturnType<typeof createIntegration>>;
type Observation={goal:string;dataset:string;metric:string;label:string;subject:string;clock:string;
  series:{site:string;scope:string;subject_label:string;classifier:string};
  unit:{symbol:string;quantity:string;scale:number}};
const catalogCache=new WeakMap<Backend,Map<string,Observation>>();
const qualified=/^[A-Za-z_]\w*(::[A-Za-z_]\w*)+$/;
const safeLabel=(s:unknown)=>typeof s==='string'&&s.trim().length>0&&s.length<=128&&!/[\p{Cc}\p{Cf}]/u.test(s);
function catalog(backend:Backend){
  const cached=catalogCache.get(backend);
  if(cached)return cached;
  // Models predating the observation catalog can still serve inventory goals.
  let entries:Observation[];
  try { entries=backend.observation('catalog',{}); }
  catch { return new Map<string,Observation>(); }
  if(!Array.isArray(entries))return new Map<string,Observation>();
  const goals=new Map<string,Observation>(),seen=new Set<string>();
  for(const m of entries){
    if(typeof m?.goal!=='string'||!/^\w{1,160}$/.test(m.goal))continue;
    if(seen.has(m.goal)){goals.delete(m.goal);continue;}
    seen.add(m.goal);
    if(!m.series||!m.unit||!Number.isFinite(m.unit.scale)||m.unit.scale<=0||
      ![m.label,m.series.subject_label,m.series.classifier,m.unit.symbol,m.unit.quantity].every(safeLabel))continue;
    goals.set(m.goal,m);
  }
  catalogCache.set(backend,goals);
  return goals;
}
export type ObservationGoal={goal:string;tenant:string;days?:number;zone?:string;weight?:string;reduction?:string;threshold?:number;statistic?:string;operator?:string};
type Field={field:string;symbol:string;reference:string};
type Explanation={candidate:Observation;facts:{subject:string;clock:string;members:Field[];grain:string[];avg:boolean};metric:{result:string;maximum:boolean;statistic:boolean;repeat_mean:boolean};
  result:{status:string;traceable:boolean;evidence:{step:MeanStep}[];state:{lineage:string;weight:string}}};

function proof(backend:Backend,metric:Observation,weight:Weight,reduction:Reduction,condition?:Condition){
  const request={dataset:metric.dataset,metric:metric.metric,recipe:'site_daily',weight,policy:'',
    steps:[],expected:['day',metric.series.site],trace:true};
  const explained=backend.observation('explain',request) as Explanation;
  const {result,facts}=explained;
  if(!isDeepStrictEqual(explained.candidate,metric))throw Error('观测目录与模型声明不一致');
  if(result?.status!=='Proven'||!result.traceable||result.state.lineage!==facts.subject||result.state.weight!==weight||
     metric.clock!==facts.clock||metric.subject!==facts.subject||!explained.metric.result)
    throw Error('无法证明主体身份或权重');
  const prefix=result.evidence.map(e=>e.step).filter(s=>s.op!=='Mean');
  const {path,search}=planReduction(reduction,weight,{mean:facts.avg&&explained.metric.statistic,
    maximum:explained.metric.maximum,repeatMean:explained.metric.repeat_mean},request.expected,metric.subject,condition);
  const aggregates=path.filter(s=>s.op==='Mean'||s.op==='Max').map(s=>({...s,reverse:false}));
  const steps=[...prefix,...aggregates];
  const replay=backend.observation('verify',{...request,recipe:reduction==='mean'?request.recipe:'',steps,expected:aggregates.at(-1)!.keys});
  if(replay.status!=='Proven'||!replay.traceable||replay.state?.expanded!==false||
    replay.state.lineage!==metric.subject)throw Error('统计证明重放失败');
  return {steps,path,search,facts,resultType:explained.metric.result,permission:explained.metric};
}

type Published={goal:string;title:string;subject:string;unit:string;weights:Weight[];reductions:string[];conditions:Conditional[]};
const published=new WeakMap<Backend,Published[]>();
export function discoverObservations(backend:Backend){
  const cached=published.get(backend);
  if(cached)return cached;
  const result=[...catalog(backend)].flatMap(([goal,metric])=>{
    const weights=(['sample','subject'] as const).filter(weight=>
      planObservation(backend,{goal,weight,days:1,zone:'UTC',tenant:'probe'}).status==='Proven');
    const reductions=weights.length?['mean']:[];
    const probe={goal,days:1,zone:'UTC',tenant:'probe'};
    if(planObservation(backend,{...probe,reduction:'max'}).status==='Proven')reductions.push('max');
    const conditions=[...conditionalTargets()].filter(({result,statistic,operator})=>
      planObservation(backend,{...probe,reduction:result,statistic,operator,threshold:0}).status==='Proven');
    if(conditions.some(c=>c.statistic==='mean'&&c.operator==='>'&&c.result==='share'))reductions.push('above_mean_share');
    return reductions.length||conditions.length?[{goal,title:metric.label,subject:metric.series.subject_label,unit:metric.unit.symbol,weights,reductions,conditions}]:[];
  });
  published.set(backend,result);
  return result;
}

function unitMatches(type:Type|undefined,symbol:string,result:string){
  if(!type||present(type).modelLogical!==result)return false;
  const display=present(type).presentation;
  return display?display.multiplier===1&&display.suffix===symbol:symbol!=='%';
}

export function planObservation(backend:Backend,q:ObservationGoal,policyLabel?:string){
  const metric=catalog(backend).get(q.goal);
  const {zone,days,threshold}=q;
  const legacy=q.reduction==='above_mean_share';
  const reduction=legacy?'share':q.reduction??'mean';
  const share=reduction==='share',count=reduction==='count',peak=reduction==='max';
  const statistic=legacy?'mean':q.statistic,operator=legacy?'>':q.operator;
  let condition:Condition|undefined;
  if((!share&&!count&&!peak&&reduction!=='mean')||(reduction!=='mean'&&q.weight!==undefined)||
     (legacy&&(q.statistic!==undefined||q.operator!==undefined)))
    return {status:'Blocked',reason:'统计目标与条件或权重不匹配'};
  if(share||count){
    if((statistic!=='mean'&&statistic!=='max')||(operator!=='>'&&operator!=='<')||
       typeof threshold!=='number'||!Number.isFinite(threshold)||Math.abs(threshold)>Number.MAX_SAFE_INTEGER||
       (metric?.unit.symbol==='%'&&(threshold<0||threshold>100)))
      return {status:'Blocked',reason:'统计条件或阈值不匹配'};
    condition={statistic,operator};
  }else if(statistic!==undefined||operator!==undefined||threshold!==undefined)
    return {status:'Blocked',reason:'统计目标不接受阈值'};
  const weight=reduction==='mean'?q.weight:'sample';
  if(!metric||typeof q.tenant!=='string'||!/^[-\w.]+$/.test(q.tenant)||typeof zone!=='string'||!/^[-\w+/.]+$/.test(zone)||
    !days||!Number.isInteger(days)||days<1||days>31||(weight!=='sample'&&weight!=='subject'))
    return {status:'Blocked',reason:'缺少时间范围、时区或权重'};
  try{
    new Intl.DateTimeFormat('zh',{timeZone:zone});
    const {steps,path,search,facts,resultType,permission}=proof(backend,metric,weight,reduction,condition);
    const {site,scope,subject_label:subject,classifier}=metric.series;
    const id=facts.subject,unit=metric.unit.symbol;
    const dataset=Object.values(backend.checker.datasets).find(d=>d.id===metric.dataset);
    if(!dataset||!qualified.test(dataset.symbol))throw Error('未发布的数据集');
    const field=(name:string)=>{
      const symbol=facts.members.find(m=>m.field===name)?.symbol;
      if(!symbol||!/^\w+$/.test(symbol))throw Error('缺少模型成员');
      return 'k.'+symbol;
    };
    const clock=field(facts.clock);
    const labels={day:'day',[site]:'site',[id]:'subject'};
    const columns={day:'calendar_bucket('+clock+',CalendarUnit::Day,zone)',[site]:field(site),[id]:field(id)};
    const scopeType=dataset.members[field(scope).slice(2)]?.type.displayName;
    if(!scopeType||!qualified.test(scopeType))throw Error('未发布的作用域类型');
    const title=metric.label+(peak?'日最大值':'日均值')+(unit==='%'?'':'（'+unit+'）');
    const detailPeak=peak||condition?.statistic==='max';
    const comparison=operator==='<'?'低于':'超过';
    const note=condition?metric.label+(detailPeak?'日最大值':'日均值')+'严格'+comparison+threshold+unit+' 的'+subject+
      (share?'占当日有有效采样的'+subject+'的比例。':'数量。'):peak?'取有效采样最大值。':(weight==='sample'?'有效采样':subject)+'等权。';
    const render=(detail:boolean,nominal?:string)=>{
      const aggregation=detail?[{op:detailPeak?'Max':'Mean',field:'sample',keys:['day',site,id]}]:steps;
      let {input,stages}=meanStages(aggregation,labels,columns,field(metric.metric));
      if(!detail&&condition){
        if(!nominal||!qualified.test(nominal))throw Error('未发布的比较类型');
        input=appendConditionalStages(path,input,stages,nominal,threshold!);
      }
      const validLabel=!condition&&weight==='sample'?'有效样本数':'有效'+subject+'数';
      const windowSource=`data ctx = context! { now: Context::Now };
data zone = TimeZone("${zone}");
data days = time_windows({epoch_millis: ctx.now, time_zone: zone},
  {unit: TimeUnit::Day, count: ${days}, mode: WindowMode::Complete});
data start = days[0].start.date_time_utc;
data end = days[${days-1}].end.date_time_utc;`;
      const query=`query_remote! {
    let samples = from(${dataset.symbol}).as!(k);
    let scoped = samples
        |> filter(${clock} >= start && ${clock} < end)
        |> filter(${field(scope)} == ${scopeType}("${q.tenant}"));
${stages.join('\n')}
    ${input} |> order_by(asc(${input}.day), asc(${input}.site)${detail?', asc('+input+'.subject)':''}) |> truncate(110)
}`;
      const source=`${windowSource}
data rows = ${query};
answer tree! { Answer [
    p [${JSON.stringify((policyLabel?policyLabel+'。':'')+'最近 '+days+' 个完整自然日（'+zone+'），按采样记录的站点归属，'+note+'空采样不参与。')}],
    ${detail?'Table(data=rows)':`Table(data=rows,spec={columns:[$.site,$.day,${count?'$.hits':'$.reading'},$.valid${share?', $.hits':''}],
      labels:{site:"站点 ID",day:"日期",${count?'hits':'reading'}:${JSON.stringify(policyLabel??(condition?comparison+'阈值'+(share?'占比':'数量'):title))},valid:${JSON.stringify(validLabel)}${share?',hits:"'+comparison+'阈值数量"':''}},
      formats:{day:{time_zone:zone,date_style:DateStyle::Date}}})`}
] };`;
      return {source,windowSource,query};
    };
    const {source:detail,windowSource,query}=render(true);
    const detailRows=checkedDetail(backend,detail).program.bindings.get('rows')?.result;
    const detailType=detailRows?.element.fields?.reading;
    if(detailRows?.maxRows!==110||detailRows.keyColumns?.join(',')!=='day,site,subject'||
       !unitMatches(detailType,unit,resultType))throw Error('明细粒度或单位未证明');
    const {source}=render(false,detailType&&present(detailType).displayName);
    const summary=check(source,backend.checker,backend.options).bindings.get('rows')?.result;
    if(summary?.maxRows!==110||summary.keyColumns?.join(',')!=='day,site')
      throw Error('汇总粒度或分页上界未证明');
    const fields=summary.element.fields;
    if(condition){
      if(!fields?.hits||!fields.valid||share&&(!fields.reading||present(fields.reading).presentation?.multiplier!==100))
        throw Error('缺少比例或计数证明');
    }else if(!unitMatches(fields?.reading,unit,resultType))throw Error('统计结果类型或单位不匹配');
    // The model verified the aggregate prefix. Replay the entire reduction on the same keys.
    const input:SampleFacts={kind:'samples',dataset:metric.dataset,scope,group:['day',site],identity:[id],
      field:metric.metric,unit:metric.unit,clock:facts.clock,traceable:true,multiplicity:'preserved',
      projection:[labels.day,labels[site]],rowKeys:facts.grain,mean:facts.avg&&permission.statistic,maximum:permission.maximum,
      repeatMean:permission.repeat_mean,...(condition&&{threshold})};
    const contract=proveCapability(input,path);
    if(contract.output.grain!=='group'||contract.output.value!==(condition?reduction:'reading')||
      contract.output.statistic!==(condition?.statistic??reduction)||contract.output.operator!==condition?.operator||
      contract.output.weight!==weight)throw Error('统计能力与目标不一致');
    const hitAction={column:count?2:4,metric:'hits',set:'hits',label:(operator==='<'?'查看低于阈值':'查看超阈值')+subject};
    const actions=count?[hitAction]:[{column:2,metric:'reading',set:'reading',label:(peak?'查看峰值':share?'查看有效':'查看贡献')+subject},
      ...(share?[hitAction]:[])];
    return {status:'Proven',source,contract,leaf:{windowSource,query},contributors:{policyLabel,detail,domain:subject,union:false,actions,weight,zone,unit,classifier,reduction,threshold,condition},
      plan:{search,dataset:metric.dataset,metric:metric.metric,subject:id,clock:facts.clock,weight:reduction==='mean'?weight:undefined,zone,days,unit:metric.unit,reduction:legacy?q.reduction:reduction,threshold,condition,
        identity:[id],group_key:['day',site],operations:[...steps.filter(s=>s.op!=='Mean'&&s.op!=='Max'),...path].map(s=>s.op),route:[],matches:[],eligible:[]},
      evidence:[{kind:'Declared',dataset:metric.dataset,field:metric.metric,subject:id,clock:facts.clock},
        {kind:'Derived',steps,path,reduction,threshold,condition,weight,zone,days},{kind:'Checked',keys:['day','site'],implementation:backend.checker.implementationId}]};
  }catch(e){return {status:'Blocked',reason:e instanceof Error?e.message:String(e)};}
}

export type MeanGroup={site:string;day:string;reading?:number|null;valid:number;hits?:number};
// Extend the checked leaf using the actual reference type, never a converted
// identity or a displayed site name. Keep all original window and scope filters.
export function checkedDetail(backend:Backend,source:string){
  const {checker}=backend;
  const program=check(source,checker,backend.options);
  const binding=program.bindings.get('rows');
  const q=binding?.intent;
  const leaf=intentInputs(q)?.[0];
  const projection=leaf?.steps.find(s=>s.kind==='project');
  const group=q?.steps.find(s=>s.kind==='group_by');
  if(!q||q.source.kind!=='regroup'||!leaf||intentInputs(leaf)||!binding?.parameters||projection?.value.kind!=='record'||group?.kind!=='group_by'||group.value.kind!=='record')
    throw Error('缺少原始分组');
  const fields=projection.value.fields;
  const original=(key:QueryExprType)=>{
    const time=projectedTime(key,fields);
    if(time)return time;
    if(key.kind!=='output'||!fields[key.name])throw Error('分组没有原始列');
    return fields[key.name];
  };
  const site=original(group.value.fields.site),day=original(group.value.fields.day);
  if(site.kind!=='member'||day.kind!=='calendar_bucket'||day.unit!=='Day')throw Error('缺少站点或日期');
  const time={kind:'member' as const,node:day.node,member:day.member};
  let index=binding.parameters.length;
  const filter=(left:typeof time,op:string):QueryOperation=>({kind:'filter',
    predicate:{kind:'binary',left,op,right:{kind:'parameter',index:index++,type:left.member.type}}});
  const ops:QueryOperation[]=[...leaf.steps];
  ops.splice(leaf.steps.indexOf(projection),0,filter(site,'=='),filter(time,'>='),filter(time,'<'));
  const intent={...q,source:{kind:"regroup" as const,inputs:[{...leaf,steps:ops.map((op,i)=>({...op,id:'step_'+i}))}] as [IntentType]}};
  const encoded=encodeIntent(intent,undefined,checker.supportsLiteralFalse);
  const shape=checker.check_type(intent,encoded);
  verifyReceipt(shape.receipt,proofTarget(intent,checker.contractId,encoded));
  // The equality filter above fixes site. The checker may omit that constant from the unique key.
  if(shape.maxRows!==110||!provesGrain(shape,['day','site','subject'],['day','subject'])||
     !shape.element.fields?.reading||!binding.result?.element.fields?.reading||
     present(shape.element.fields.reading).modelLogical!==present(binding.result.element.fields.reading).modelLogical)throw Error('明细键或单位不一致');
  return {program,plan:shape.plan};
}
export function readMean(backend:Backend,source:string,context:unknown,
  {row,domain,weight,zone,reduction,threshold,condition,set}:{row:MeanGroup;condition?:Condition;reduction?:Reduction;threshold?:number;set?:string;domain:string;weight:Weight;zone:string}){
  const {program,plan}=checkedDetail(backend,source);
  const {start,end}=windowFor(row.day,zone);
  const parts:{kind:string;id:string;reading:number;samples:number}[]=[];
  const seen=new Set<string>();
  const model:Backend['executor']={...backend.executor,execute(_,parameters){
    return backend.scanOffsets(plan,[...parameters,row.site,start,end],read=>{
      let first;
      for(let i=0;i<100;i++){
        const page=read(seen.size);
        if(page.max_rows!==110||page.rows.length>110)throw Error('明细分页契约不匹配');
        first??=page;
        for(const {day,site,subject,reading,valid} of page.rows){
          const key=JSON.stringify([day,subject]);
          if(site!==row.site||typeof subject!=='string'||!subject||seen.has(key))throw Error('主体身份冲突');
          seen.add(key);
          if(day!==row.day)throw Error('日期不一致');
          if(valid===0&&reading===null)continue;
          if(typeof reading!=='number'||typeof valid!=='number')throw Error('均值证据不完整');
          parts.push({kind:domain,id:subject,reading,samples:valid});
        }
        if(page.rows.length<110)return {...first,total:seen.size};
      }
      throw Error('明细超出读取上限');
    });
  }};
  resolve(program,{},{model,context,contextContractId:backend.options.contextContractId});
  if(reduction==='share'||reduction==='count'){
    if(!condition||!Number.isFinite(threshold)||parts.some(p=>!Number.isFinite(p.reading)||!Number.isSafeInteger(p.samples)||p.samples<1))
      throw Error('阈值明细无效');
    const marked=parts.map(p=>({...p,matched:markedBy(condition!.operator,p.reading,threshold!)}));
    if(marked.length!==row.valid||marked.filter(p=>p.matched).length!==row.hits)throw Error('阈值计数复算不一致');
    if(reduction==='share')verifyShare(row.hits,row.valid,row.reading);
    return set==='hits'?marked.filter(p=>p.matched):marked;
  }
  const reading=row.reading;
  if(typeof reading!=='number')throw Error('缺少汇总统计值');
  if(reduction==='max'){
    const peaks=parts.filter(p=>p.reading===reading);
    if(!peaks.length||parts.some(p=>!Number.isFinite(p.reading)||p.reading>reading||!Number.isSafeInteger(p.samples)||p.samples<1)||
       parts.reduce((n,p)=>n+p.samples,0)!==row.valid)throw Error('峰值复算不一致');
    return peaks;
  }
  verifyMean(parts,weight,reading,row.valid);
  return parts;
}
