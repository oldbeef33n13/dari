import {isRecord} from './util.ts';

export type Directory={
  businessPolicies?:{id:string;version:number;subject:string;groupBy:string[];result:string}[];
  policyError?:string;
  onlinePolicy?:{denominator:string};
  inventory?:{subject:string;part:string;ownerId:string;partId:string;daily:string[];metrics:string[]}[];
  related?:{results:string[];metrics:string[]};
  observations:{title:string;subject:string;unit:string;weights:string[];reductions:string[];conditions?:{statistic:string;operator:string;result:string}[];goal:string}[];
  choices:{label:string;population:string;targets:string[];pair?:string[]}[];
};
type Params=Record<string,string|number>;
type Match={status:'Matched';params:Params;required:string[];intent:Record<string,unknown>};
type Failure={status:'Ambiguous'|'Blocked';code:string;field:string;instruction:string;candidates?:string[]};
const fail=(field:string,code:string,instruction:string,candidates?:string[]):Failure=>
  ({status:candidates?'Ambiguous':'Blocked',field:'intent.'+field,code,instruction,...(candidates&&{candidates})});
const enums=(...values:string[])=>({type:'string',enum:values});
const list=(...values:string[])=>({type:'array',items:enums(...values),minItems:1,uniqueItems:true});
const text={type:'string',minLength:1,maxLength:128};
const properties={
  policy:{type:'object',additionalProperties:false,required:['id','version'],properties:{id:text,version:{type:'integer',minimum:1}}},
  subject:{...text,description:'复制 observations.subject 或 choices.label'},
  groupBy:list('site','day','device'),
  related:{type:'object',required:['subject','attribution'],additionalProperties:false,properties:{
    subject:text,attribution:enums('current'),predicate:enums('uncleared_alarm'),weight:enums('subject'),
    metrics:{type:'array',items:text,minItems:2,maxItems:2,uniqueItems:true}}},
  result:enums('mean','max','share','count','compare','score'),
  metric:{...text,description:'观测用 observations.title 原文。当前设备台账省略。'},
  weight:{...enums('sample','subject'),description:'只在 result=mean 时传。condition.statistic=mean 不指定 weight。'},
  condition:{type:'object',additionalProperties:false,required:['statistic','operator','value','unit'],
    properties:{statistic:enums('mean','max'),operator:enums('>','<'),value:{type:'number'},unit:text}},
  denominator:enums('valid_subjects','all','registered'),
  statuses:list('online','alarm'),
  online:enums('normal_alarm','normal'),
  drill:list('contributors','numerator','denominator'),
};
export const intentSchema={type:'object',additionalProperties:false,anyOf:[{required:['policy']},{required:['subject','groupBy','result']}],properties,
  description:'只描述业务结果，与旧 goal 参数互斥。按站点和日分组用观测，按站点分组用当前台账。drill 为必需的下钻能力。'};

function validList(value:unknown,schema:ReturnType<typeof list>):value is string[]{
  return Array.isArray(value)&&value.length>0&&new Set(value).size===value.length&&
    value.every(v=>schema.items.enum.includes(v));
}
function named(value:unknown):value is string{
  return typeof value==='string'&&value.trim().length>0&&value.length<=128;
}
const unique=(names:string[])=>[...new Set(names)];
const unknown=(obj:Record<string,unknown>,allowed:object)=>Object.keys(obj).find(k=>!Object.hasOwn(allowed,k));

// Only the verified directory may bind business names to execution targets.
export function resolveIntent(input:unknown,directory:Directory):Match|Failure{
  if(!isRecord(input)||unknown(input,properties)!==undefined)
    return fail('','INVALID_INTENT','只接受已声明的业务属性，不能提供计划或字段。');
  const ref=input.policy;
  const bound=isRecord(ref)?directory.businessPolicies?.find(p=>p.id===ref.id):undefined;
  if(ref!==undefined){
    if(!isRecord(ref)||unknown(ref,properties.policy.properties)!==undefined||
       Object.keys(input).some(k=>!['subject','groupBy','result','drill','policy'].includes(k)))
      return fail('policy','POLICY_OVERRIDE','具名策略只传 id 与 version，不能覆盖条件或分母。');
    if(!bound)return fail('policy','UNKNOWN_POLICY','未发布此策略，请重新发现并核对诊断。');
    if(bound.version!==ref.version)return fail('policy','STALE_POLICY','策略版本已变化，请重新发现并核对口径。');
  }
  const {subject=bound?.subject,metric,result=bound?.result,condition,groupBy=bound?.groupBy,weight,denominator,statuses,online,drill}=input;
  if(!validList(groupBy,properties.groupBy)||!groupBy.includes('site'))
    return fail('groupBy','INVALID_GRAIN','当前台账按站点，历史观测按站点和完整自然日分组。');
  if(typeof result!=='string'||!properties.result.enum.includes(result))
    return fail('result','INVALID_RESULT','请指定所需的业务结果。');
  if(drill!==undefined&&!validList(drill,properties.drill))
    return fail('drill','INVALID_DRILL','请核对所需的下钻集合。');
  const requested=validList(drill,properties.drill)?drill:[];
  const daily=groupBy.includes('day');
  if(bound){
    const rule=bound;
    if(subject!==rule.subject||result!==rule.result||groupBy.length!==rule.groupBy.length||!rule.groupBy.every(k=>groupBy.includes(k)))
      return fail('policy','INCOMPATIBLE_POLICY','主体、粒度及结果须与已发布策略一致。');
    const hit=daily?'hits':'matched';
    return match({goal:'business_policy',policyId:rule.id,policyVersion:rule.version,...(daily&&{reduction:result})},
      result==='score'?{contributors:['score']}:result==='count'?{contributors:[hit]}:{numerator:[hit],denominator:[daily?'reading':'rate']});
  }
  if(result==='score')return fail('policy','UNKNOWN_POLICY','组合分数必须引用已发布策略。');
  const labels=unique(daily?directory.observations.map(o=>o.subject):[...directory.choices.map(c=>c.label),...(input.related!==undefined?directory.inventory?.map(p=>p.subject)??[]:[])]);
  if(subject===undefined)return fail('subject','SUBJECT_REQUIRED','请确认统计主体。',labels);
  if(!named(subject)||!labels.includes(subject))
    return fail('subject','UNKNOWN_SUBJECT','当前粒度没有该主体，请核对 discover。');
  function match(params:Params,actions:Record<string,string[]>):Match|Failure{
    const required:string[]=[];
    for(const role of requested){
      if(!Object.hasOwn(actions,role))return fail('drill','UNSUPPORTED_DRILL','该结果没有所需的下钻集合。');
      required.push(...actions[role]);
    }
    return {status:'Matched',params,required,intent:structuredClone(input as Record<string,unknown>)};
  }

  const link=input.related;
  if(link!==undefined){
    const bad=()=>fail('related','UNSUPPORTED_RELATION','请核对发现目录中的主体、部件、分组与当前归属口径。');
    if(!isRecord(link)||unknown(link,properties.related.properties)!==undefined||!named(link.subject)||
       link.attribution!=='current'||statuses!==undefined||online!==undefined||weight!==undefined)return bad();
    const port=subject==='网络设备'&&link.subject==='网络端口'&&directory.related?.results.includes(result);
    if(result==='share'){
      if(!port||groupBy.length!==1||metric!==undefined||condition!==undefined||denominator!=='all'||
        link.predicate!=='uncleared_alarm'||link.metrics!==undefined||link.weight!==undefined)return bad();
      return match({goal:'count',population:'network',related:result},{numerator:['hits'],denominator:['total']});
    }
    if(!groupBy.includes('device')||denominator!==undefined||link.predicate!==undefined)return bad();
    const matches=directory.inventory?.filter(p=>p.subject===subject&&p.part===link.subject)??[];
    if(matches.length>1)return fail('related','AMBIGUOUS_RELATION','相同名称对应多条台账路径，请核对模型。',[link.subject]);
    const path=matches[0];
    const binding:Params=path?{ownerId:path.ownerId,partId:path.partId}:{};
    if(!daily){
      if(!path||result!=='count'||condition!==undefined||metric!==undefined||link.metrics!==undefined||link.weight!==undefined)return bad();
      return match({...binding,goal:'count',related:'inventory'},{contributors:['parts']});
    }
    if(!path&&(!port||directory.inventory?.length))return bad();
    if(path&&metric!==undefined&&(!named(metric)||!path.daily.includes(metric)))return bad();
    const query={subject,metric,groupBy:['site','day']};
    if(result==='count'){
      if(link.metrics!==undefined||link.weight!==undefined)return bad();
      const base=resolveIntent({...query,result,condition},directory);
      if(base.status!=='Matched')return base;
      return match({...base.params,...binding,related:result},{contributors:[path?'parts':'ports']});
    }
    const names=link.metrics;
    if(result!=='compare'||condition!==undefined||link.weight!=='subject'||!Array.isArray(names)||
       names.length!==2||names[0]===names[1]||!names.every(n=>(path?.metrics??directory.related?.metrics??[]).includes(n)))return bad();
    const base=resolveIntent({...query,result:'mean',weight:'sample'},directory);
    if(base.status!=='Matched')return base;
    const portGoals=names.map(metric=>resolveIntent({...query,metric,subject:link.subject,result:'mean',weight:'subject'},directory));
    const [left,right]=portGoals;
    if(left.status!=='Matched'||right.status!=='Matched')return bad();
    return match({...base.params,...binding,related:result,left:left.params.goal,right:right.params.goal},{contributors:['measure0','measure1']});
  }
  if(groupBy.includes('device')||result==='compare')return fail('groupBy','INVALID_GRAIN','需要明确声明端口关系。');
  if(daily){
    if(online!==undefined||statuses!==undefined)
      return fail('result','INCOMPATIBLE_GRAIN','日采样不能回答当前设备状态或台账计数。');
    const candidates=directory.observations.filter(o=>o.subject===subject);
    if(metric===undefined)return fail('metric','METRIC_REQUIRED','请确认观测指标。',unique(candidates.map(o=>o.title)));
    if(!named(metric))return fail('metric','INVALID_METRIC','请使用业务名称。');
    const matches=candidates.filter(o=>o.title===metric);
    if(!matches.length)return fail('metric','UNKNOWN_METRIC','该主体未发布此指标，请核对指标与主体。');
    if(matches.length>1)return fail('metric','AMBIGUOUS_METRIC','同名指标无法唯一绑定，请核对目录。',matches.map(o=>o.title+'（'+o.unit+'）'));
    const m=matches[0];
    const conditional=result==='share'||result==='count';
    if(!conditional&&!m.reductions.includes(result))return fail('result','UNSUPPORTED_REDUCTION','该观测未通过所需统计的验证。');
    if(result!=='mean'&&weight!==undefined)
      return fail('weight','INCOMPATIBLE_POLICY','移除 intent.weight。仅 result=mean 接受权重。条件计数或占比保留 intent.condition（statistic、operator、value、unit），不要在外层传 threshold。');
    if(!conditional&&condition!==undefined||result!=='share'&&denominator!==undefined)
      return fail('result','INCOMPATIBLE_POLICY','均值需要权重，条件计数和占比需要阈值，只有占比接受分母。');
    const params:Params={goal:m.goal,reduction:result};
    if(result==='mean'){
      if(weight===undefined)return fail('weight','WEIGHT_REQUIRED','确认采样等权或主体等权。',m.weights);
      if(typeof weight!=='string'||!m.weights.includes(weight))return fail('weight','UNSUPPORTED_WEIGHT','请核对可用权重。');
      params.weight=weight;
    }
    if(!conditional)return match(params,{contributors:['reading']});
    if(result==='share'&&denominator===undefined)return fail('denominator','DENOMINATOR_REQUIRED','请确认按当天有有效采样的主体作分母。',['valid_subjects']);
    if(result==='share'&&denominator!=='valid_subjects')return fail('denominator','INCOMPATIBLE_POLICY','当前仅支持当天本站点有有效采样的主体作分母。');
    if(condition===undefined)return fail('condition','CONDITION_REQUIRED','请确认主体日统计、比较方向、阈值及单位。',[m.unit]);
    if(!isRecord(condition)||unknown(condition,properties.condition.properties)!==undefined||
      (condition.statistic!=='mean'&&condition.statistic!=='max')||(condition.operator!=='>'&&condition.operator!=='<'))
      return fail('condition','UNSUPPORTED_CONDITION','只支持主体日均或日最大值严格大于或小于阈值，不能放宽原条件。');
    if(condition.unit!==m.unit)return fail('condition.unit','UNIT_MISMATCH','请按指标原单位 '+m.unit+' 表达。');
    const value=condition.value;
    if(typeof value!=='number'||!Number.isFinite(value)||Math.abs(value)>Number.MAX_SAFE_INTEGER||m.unit==='%'&&(value<0||value>100))
      return fail('condition.value','INVALID_THRESHOLD','请核对阈值范围和原单位。');
    const {statistic,operator}=condition;
    if(!m.conditions?.some(c=>c.statistic===statistic&&c.operator===operator&&c.result===result))
      return fail('condition','UNSUPPORTED_REDUCTION','该指标没有通过所需统计、比较和结果的组合验证。');
    return match({...params,statistic,operator,threshold:value},result==='count'?
      {contributors:['hits']}:{numerator:['hits'],denominator:['reading']});
  }

  if(metric!==undefined||condition!==undefined||weight!==undefined||!['count','share'].includes(result))
    return fail('groupBy','INCOMPATIBLE_GRAIN','当前台账只支持按站点计数和状态占比，采样需要日期键。');
  const choices=directory.choices.filter(c=>c.label===subject);
  if(choices.length!==1)return fail('subject','AMBIGUOUS_SUBJECT','台账主体无法唯一绑定。',labels);
  const c=choices[0];
  if(statuses!==undefined&&!validList(statuses,properties.statuses))
    return fail('statuses','INVALID_STATUS','请核对状态集合。');
  const selected=validList(statuses,properties.statuses)?statuses:[];
  const alarm=selected.includes('alarm'),active=selected.includes('online');
  if(active&&directory.policyError)return fail('statuses','INVALID_ONLINE_POLICY',directory.policyError);
  if(active&&alarm&&directory.onlinePolicy?.denominator==='known')
    return fail('statuses','INCOMPATIBLE_POLICY','工作区在线率与告警率分母不同，请分开查询。');
  if(online!==undefined&&(!active||typeof online!=='string'||!properties.online.enum.includes(online)))
    return fail('online','INCOMPATIBLE_POLICY','请核对在线状态口径。');
  const base={population:c.population,...(typeof online==='string'&&{online})};
  if(result==='count'){
    if(denominator!==undefined||alarm)return fail('result','INCOMPATIBLE_POLICY','当前只支持总数或在线数。');
    const goal=active?'online_count':'count';
    if(!c.targets.includes(goal))return fail('result','UNSUPPORTED_RESULT','主体未发布该计数。');
    return match({...base,goal},{contributors:[active?'online':'total']});
  }
  if(!statuses)return fail('statuses','STATUS_REQUIRED','请确认所求状态占比。',['online','alarm']);
  if(denominator!==undefined&&denominator!=='all'&&(denominator!=='registered'||alarm))
    return fail('denominator','INCOMPATIBLE_POLICY','告警率固定以全部归属设备作分母，在线率可另选 registered。');
  const rates=[...(active?['online_rate']:[]),...(alarm?['alarm_rate']:[])];
  if(!rates.every(rate=>c.targets.includes(rate)&&(rates.length===1||c.pair?.includes(rate))))
    return fail('statuses','UNSUPPORTED_RESULT','当前总体未发布所需状态组合。');
  return match({...base,goal:rates[0],...(rates[1]&&{also:rates[1]}),...(typeof denominator==='string'&&{denominator})},
    {numerator:selected,denominator:rates.length===2?['rate','alarm_rate']:['rate']});
}
