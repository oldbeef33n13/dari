import {candidates,type Catalog} from './derive-policy.ts';
import {stateNames} from './state-policy.ts';
import {isRecord} from './util.ts';

const purposes=['score','policy','observation','status','inventory'];
const word={type:'string',minLength:1,maxLength:128};
export const focusSchema={type:'object',additionalProperties:false,required:['purpose'],properties:{
  purpose:{type:'string',enum:purposes,description:'设计评分选 score，复用已发布指标选 policy，采样统计选 observation，当前状态选 status，设备部件选 inventory。'},
  subject:{...word,description:'被统计的实体类型，如网络设备、服务器或网络端口。不能填公司、租户或站点名。未知时省略。'},
  terms:{type:'array',items:word,minItems:1,maxItems:8,uniqueItems:true,description:'仅放分项名或指标关键词，一个指标一个短词。不要重复主体，不填站点、日期、负载等修饰词。新评分不传待创建名称，复用时传已发布名称。'}
}};
const norm=(s:string)=>s.normalize('NFKC').toLowerCase().replace(/\s+/g,'');
const valid=(s:unknown):s is string=>typeof s==='string'&&s.length<=128&&!!s.trim();
type Policy=Catalog['businessPolicies'][number];
type Option=ReturnType<typeof candidates>[number];

function meaning(c:Option){
  if(c.kind==='state')return '按当前台账，匹配'+stateNames(c.condition.in)+'。'+
    (c.denominator==='all'?'分母包括空状态。':'仅含已知状态。'+(c.exclude.length?'排除'+stateNames(c.exclude)+'。':''));
  if(c.kind==='daily'){
    const has=(s:string)=>c.conditions.some(x=>x.statistic===s);
    return [has('mean')?'看全天水平可用日均。':'',has('max')?'看是否出现尖峰可用日峰值。':'',
      '分母只含当天本站有有效采样的主体。'].join('');
  }
  return '已有定义可直接复用，版本 '+c.policy.version+'。';
}

function summarize(p:Policy,all:Policy[]){
  const component=(id:string)=>{
    const source=all.find(n=>n.id===id);
    if(!source||source.result==='score')return {source:source?.title??id};
    return {source:source.title,condition:source.condition,denominator:source.denominator,
      ...('metric' in source?{metric:source.metric}:{exclude:source.exclude})};
  };
  const summary=p.result==='score'?{
    components:p.terms.map(t=>({...component(t.id),label:t.label,version:t.version,weight:t.weight,complement:t.complement})),
    time:p.time,denominator:p.denominator,
    note:p.time==='current_by_day'?'台账用当前值，在各日期复用。仅观测按日计算。缺项留空。':'同粒度评分，缺项留空。'
  }:'metric' in p?{metric:p.metric,condition:p.condition,denominator:p.denominator}:
    {condition:p.condition,denominator:p.denominator,exclude:p.exclude};
  return {title:p.title,subject:p.subject,result:p.result,groupBy:p.groupBy,policy:{id:p.id,version:p.version},...summary};
}

// Never let a focus become an authorization or an executable binding.
export function focusedCapabilities(input:unknown,d:Catalog&{policyDiagnostics?:unknown[]}){
  if(!isRecord(input)||Object.keys(input).some(k=>!Object.hasOwn(focusSchema.properties,k))||
    typeof input.purpose!=='string'||!purposes.includes(input.purpose)||
    input.subject!==undefined&&!valid(input.subject)||
    input.terms!==undefined&&(!Array.isArray(input.terms)||!input.terms.length||input.terms.length>8||
      !input.terms.every(valid)||new Set(input.terms.map(norm)).size!==input.terms.length))
    return {status:'Blocked',code:'INVALID_FOCUS',instruction:'请只传用途、可选主体和 1 至 8 个不同的业务词。'};
  const purpose=input.purpose,subject=typeof input.subject==='string'?input.subject:undefined;
  const terms:string[]=Array.isArray(input.terms)?input.terms:[];
  const subjects=[...new Set([
    ...d.choices.map(c=>c.label),...d.observations.map(m=>m.subject),
    ...d.businessPolicies.map(p=>p.subject),...(d.inventory??[]).map(r=>r.subject)
  ])];
  if(subject!==undefined&&!subjects.includes(subject))
    return {status:'Blocked',code:'UNKNOWN_SUBJECT',subjects,instruction:'请从 subjects 选择被统计的实体类型，租户只在 plan 中提供，不能用作主体。'};
  if(!subject&&!terms.length&&purpose!=='policy')
    return {status:'Proven',subjects,instruction:'按问题中的主体继续发现。不要向用户询问技术参数。'};
  const within=(name:string)=>!subject||subject===name;
  const relevant=d.businessPolicies.filter(p=>within(p.subject));
  const missing:string[]=[],ambiguous:string[]=[];
  function select<T>(items:T[],words:(x:T)=>string[]){
    if(!terms.length)return items;
    const selected=new Set<T>();
    for(const term of terms){
      const q=norm(term);
      const exact=items.filter(x=>words(x).some(w=>norm(w)===q));
      const matches=exact.length?exact:items.filter(x=>words(x).some(w=>norm(w).includes(q)));
      if(!matches.length)missing.push(term);
      if(matches.length>1)ambiguous.push(term);
      for(const m of matches)selected.add(m);
    }
    return [...selected];
  }
  function result(count:number,body:object){
    return {status:!count?'Blocked':missing.length||ambiguous.length?'Ambiguous':'Proven',purpose,count,
      ...(missing.length&&{missing,instruction:'有业务词未匹配，不能丢弃。请缩短关键词或核对主体。'}),
      ...(ambiguous.length&&{ambiguous,disambiguation:'先按问题中的主体、名称和单位区分，仍有多个业务含义时才询问。'}),
      ...(!count&&{code:'NO_MATCH'}),...body};
  }
  if(purpose==='policy'){
    const policies=select(relevant,p=>[p.title]).map(p=>summarize(p,d.businessPolicies));
    return result(policies.length,{policies,policyDiagnostics:d.policyDiagnostics,
      guidance:'按现有定义使用 plan.intent.policy 的 id 和 version，自动恢复主体、结果和粒度。只补下钻要求和必要的外层时间窗。'});
  }
  if(purpose==='observation'){
    const observations=select(d.observations.filter(m=>within(m.subject)),m=>[m.title]);
    return result(observations.length,{observations,guidance:'按站点和日查询。条件占比传 intent.condition 和 denominator=valid_subjects。即便按日均作判断也不要传 weight，只有 result=mean 允许该参数。'});
  }
  if(purpose==='inventory'){
    const inventory=select((d.inventory??[]).filter(r=>within(r.subject)),r=>[r.part]);
    return result(inventory.length,{inventory,related:d.related,guidance:'仅使用已验证的部件归属。历史指标关联的是当前台账。'});
  }
  const choices=subjects.filter(within).flatMap(s=>candidates(d,s).map(c=>({...c,subject:s})));
  const entries=choices.filter(c=>purpose==='score'||c.kind==='state');
  const selected=select(entries,c=>c.kind!=='state'?[c.title]:[c.title,...(c.target==='alarm_rate'?
    ['告警率','当前告警率','无告警率','当前无告警率']:['在线率','当前在线率'])]);
  const mixed=selected.some(c=>c.kind==='daily')&&selected.some(c=>c.kind==='state');
  const factors=selected.map(c=>({subject:c.subject,target:c.target,title:c.title,basis:meaning(c),
    ...(c.kind==='daily'&&{unit:c.unit,conditions:c.conditions.map(v=>v.statistic+' '+v.operator)}),
    ...(c.kind==='policy'&&{definition:summarize(c.policy,d.businessPolicies)})}));
  const status=d.choices.filter(c=>within(c.label));
  if(purpose==='status')return result(terms.length?factors.length:status.length,{choices:status,factors,onlinePolicy:d.onlinePolicy,policyError:d.policyError});
  if(!factors.length)return result(0,{guidance:'没有匹配分项。请核对主体和指标名称，不能自动替换指标。'});
  return result(factors.length,{factors,existingScores:relevant.filter(p=>p.result==='score').map(p=>p.title),
    recommendation:{
      approach:'按站点先分别计算各项占比，再按业务权重合成。占比消除设备规模差异。'+
        (selected.some(c=>c.target==='alarm_rate')?'若分数越高表示越好，可用无告警率，按当前告警率的补集计算。':''),
      limitation:mixed?'台账只能取当前值。若按日展示，需确认各日复用当前值、各项保留自身分母。缺项不补零。':'不能用未发布的历史状态替代当前台账。',
      next:'只核对尚未明确的分项、方向、权重和观测阈值。不要把技术字段或候选标识发给用户。'
    },guidance:'用上述 target 填写 derive 的 design.factors。台账和具名比例显式给 complement。观测传 statistic、operator、value、unit，保留业务原意，支持 <= 和 >=，不传 complement。'});
}
