import {ledgerRates} from './adapters/ic/ledger.ts';
import {createHash} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import {isRecord} from './util.ts';
import {stateNames} from './state-policy.ts';
import type {OnlinePolicy} from './online-policy.ts';
import type {Directory} from './capability-intent.ts';
import type {BusinessPolicy,ScorePolicy} from './business-policy.ts';

type Published=BusinessPolicy|ScorePolicy;
export type Catalog=Omit<Directory,'businessPolicies'|'onlinePolicy'>&{businessPolicies:Published[];onlinePolicy?:OnlinePolicy};
const text={type:'string',minLength:1,maxLength:128};
const options=(...values:string[])=>({type:'string',enum:values});
const factor={target:{...text,description:'复制候选的 target。'},label:{...text,maxLength:48,description:'可选展示名称。'},weight:{type:'integer',minimum:1,maximum:99},complement:{type:'boolean',description:'台账和具名项必传，原值 false、补集 true。观测项禁止传，用 operator 表达希望计入的条件。'},
  statistic:options('mean','max'),operator:{...options('>','<','>=','<='),description:'观测按业务原意传，不等号带等号时平台自动取严格相反条件的补集。'},value:{type:'number'},unit:text};
export const designSchema={type:'object',additionalProperties:false,required:['subject','title'],properties:{
  title:text,subject:text,time:options('same','current_by_day'),denominator:options('same','independent'),
  factors:{type:'array',maxItems:8,items:{type:'object',required:['target'],additionalProperties:false,properties:factor}}}};
const validName=(v:unknown):v is string=>typeof v==='string'&&v.trim()===v&&/^[\p{L}\p{N} _-]{1,48}$/u.test(v);
const hash=(value:unknown)=>'derived_'+createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0,16);
const blocked=(code:string,field:string,instruction:string)=>({status:'Blocked' as const,code,field,instruction});

export function candidates(d:Catalog,subject:string){
  const current=d.choices.find(c=>c.label===subject)?.targets??[];
  const rates=ledgerRates(current,subject,d.onlinePolicy);
  const observations=d.observations.filter(o=>o.subject===subject).flatMap(o=>{
    const conditions=o.conditions?.filter(c=>c.result==='share').flatMap(c=>[c,{...c,operator:c.operator==='>'?'<=':'>='}])??[];
    return conditions.length?[{kind:'daily' as const,target:'metric/'+o.goal,title:o.title,unit:o.unit,conditions}]:[];
  });
  const published=d.businessPolicies.filter(p=>p.subject===subject&&p.result!=='count')
    .map(policy=>({kind:'policy' as const,target:'policy/'+policy.id,title:policy.title,policy}));
  return [...rates,...observations,...published];
}

// Work backward from the requested score. Only directory entries can introduce predicates.
export function derivePolicy(input:unknown,d:Catalog){
  if(!isRecord(input)||Object.keys(input).some(k=>!Object.hasOwn(designSchema.properties,k))||
    !validName(input.title)||typeof input.subject!=='string')return blocked('INVALID_DESIGN','design','请提供主体和新评分名称，不接受策略或查询文本。');
  const {subject,title,factors=[],time}=input;
  let denominator=input.denominator;
  const choices=candidates(d,subject);
  if(!choices.length)return blocked('NO_CANDIDATE','subject','该主体没有已证明的分项，请核对 discover。');
  if(d.businessPolicies.some(p=>p.title===title))return blocked('EXISTING_POLICY','title','已有同名策略，请核对其版本或选择不同名称。');
  if(!Array.isArray(factors)||factors.length>8)return blocked('INVALID_DESIGN','factors','选择 2 至 8 个分项。');
  const inferred:{field:string;value:string|number;reason:string}[]=[];
  const selected=factors.map(f=>isRecord(f)?choices.find(c=>c.target===f.target):undefined);
  const missingWeights=factors.filter(f=>isRecord(f)&&f.weight===undefined).length;
  const remainder=100-factors.reduce((n,f)=>n+(isRecord(f)&&typeof f.weight==='number'?f.weight:0),0);
  const questions:{field:string;instruction:string}[]=[];
  const ask=(field:string,instruction:string)=>questions.push({field,instruction});
  const additions:Record<string,unknown>[]=[];
  const terms:ScorePolicy['terms']=[];
  const grains=new Set<number>();
  const reused:Published[]=[];
  const explanations:string[]=[];
  if(factors.length<2)ask('factors','从候选中选择至少两个分项。');
  for(const [i,f] of factors.entries()){
    const path='factors.'+i+'.';
    if(!isRecord(f)||Object.keys(f).some(k=>!Object.hasOwn(factor,k)))
      return blocked('INVALID_FACTOR',path,'分项只接受已声明的业务参数。');
    if(f.label!==undefined&&(typeof f.label!=='string'||!f.label.trim()||!/^[\p{L}\p{N} %°（）()_.-]{1,48}$/u.test(f.label)))
      return blocked('INVALID_FACTOR',path+'label','请省略 label 或只使用文字、数字、空格、% 和括号，勿在名称里写比较符。比较方向写入 operator。');
    const c=choices.find(x=>x.target===f.target);
    if(!c)return {...blocked('UNKNOWN_FACTOR',path+'target','只能使用该主体的候选分项。'),choices};
    let weight=f.weight;
    if(weight===undefined&&missingWeights===1&&factors.length>1){
      weight=remainder;
      inferred.push({field:path+'weight',value:remainder,reason:c.title+'是唯一未分配权重的分项，按合计 100% 补足。'});
    }
    if(weight===undefined)ask(path+'weight','希望'+c.title+'占多少权重？');
    else if(typeof weight!=='number'||!Number.isInteger(weight)||weight<1||weight>99)
      return blocked('INVALID_WEIGHT',path+'weight','各项权重必须为正整数且总计 100。');
    let complement=false;
    let rule:Record<string,unknown>|undefined,ref:Published|undefined;
    const base={subject,result:'share',version:1};
    if(c.kind==='daily'){
      grains.add(2);
      if(f.complement!==undefined)return blocked('INVALID_FACTOR',path+'operator','请直接选择比较方向，不另传补集。');
      const missing=['statistic','operator','unit','value'].filter(k=>f[k]===undefined);
      if(missing.length){
        ask(path+missing.join(','),'确认'+c.title+'的日统计、比较方向、阈值及原单位 '+c.unit+'。');
        continue;
      }
      if(f.unit!==c.unit)return blocked('UNIT_MISMATCH',path+'unit','需要原单位 '+c.unit);
      if(typeof f.value!=='number'||!Number.isFinite(f.value)||Math.abs(f.value)>Number.MAX_SAFE_INTEGER||
         c.unit==='%'&&(f.value<0||f.value>100))return blocked('INVALID_THRESHOLD',path+'value','阈值超出可用范围。');
      complement=f.operator==='<='||f.operator==='>=';
      const operator=f.operator==='<='?'>':f.operator==='>='?'<':f.operator;
      if(!c.conditions.some(x=>x.statistic===f.statistic&&x.operator===operator))
        return blocked('UNSUPPORTED_CONDITION',path,'该统计或比较未由模型证明。');
      const condition={statistic:f.statistic,operator,value:f.value,unit:c.unit};
      rule={...base,metric:c.title,condition,denominator:'valid_subjects'};
      ref=d.businessPolicies.find(p=>'metric' in p&&p.subject===subject&&p.result==='share'&&p.metric===c.title&&isDeepStrictEqual(p.condition,condition));
      explanations.push(c.title+(f.statistic==='mean'?'日均':'日峰值')+f.operator+f.value+c.unit+'，分母为当日有效采样主体');
    }else{
      grains.add(c.kind==='state'?1:c.policy.groupBy.length);
      if(['statistic','operator','unit','value'].some(k=>Object.hasOwn(f,k)))return blocked('INVALID_FACTOR',path,'已有比例或评分不能覆盖条件。');
      if(f.complement===undefined)ask(path+'complement',c.title+'越高越好，还是越低越好？');
      else if(typeof f.complement!=='boolean')return blocked('INVALID_FACTOR',path+'complement','补集选项必须为布尔值。');
      complement=f.complement===true;
      if(c.kind==='policy')ref=c.policy;
      else{
        rule={...base,condition:c.condition,denominator:c.denominator,exclude:c.exclude};
        ref=d.businessPolicies.find(p=>'eligible' in p&&p.subject===subject&&p.result==='share'&&p.denominator===c.denominator&&
          isDeepStrictEqual(p.condition,c.condition)&&isDeepStrictEqual(p.exclude,c.exclude));
      }
      const basis=c.kind==='state'?'，匹配'+stateNames(c.condition.in)+'，分母'+
        (c.denominator==='all'?'含全部归属设备及空状态':'仅含'+stateNames(d.onlinePolicy!.eligible))+
        (c.origin?'（'+c.origin.id+' v'+c.origin.version+'）':''):' v'+c.policy.version;
      explanations.push((complement?'1 − ':'')+c.title+basis);
    }
    if(ref)reused.push(ref);
    const id=ref?.id??hash(rule);
    if(terms.some(t=>t.id===id))return blocked('DUPLICATE_FACTOR',path,'多个分项绑定到相同口径。');
    if(!ref){
      const name=c.kind==='daily'?c.title+'条件占比':c.title;
      const clean=name.replace(/[^\p{L}\p{N} _-]/gu,'').slice(0,36).trim();
      additions.push({...rule,id,title:clean+' '+id.slice(-8)});
    }
    terms.push({id,version:ref?.version??1,weight:Number(weight),complement,...(f.label&&{label:String(f.label)})});
  }
  if(factors.length>=2){
    if(denominator===undefined){
      const populations=selected.map(c=>c?.kind==='state'?JSON.stringify([c.denominator,c.exclude]):
        c?.kind==='policy'&&'eligible' in c.policy?JSON.stringify([c.policy.denominator,c.policy.exclude]):undefined);
      if(populations[0]&&populations.every(v=>v===populations[0])){
        denominator='same';
        inferred.push({field:'denominator',value:'same',reason:'各项均按同一台账主体和相同状态范围计算，执行时还会核对设备身份。'});
      }else ask('denominator','是否允许各项按自己的有效范围计算？');
    }
    if(grains.size>1&&time===undefined)ask('time','台账只有当前值，是否接受在各日复用，采样仍按当天计算？');
    if(grains.size===1&&time===undefined)inferred.push({field:'time',value:'same',reason:'各项粒度相同，无需转换时间。'});
  }
  if(questions.length){
    const decisions=new Map<string,string[]>();
    for(const {field,instruction} of questions){
      const i=field.startsWith('factors.')?Number(field.split('.')[1]):-1;
      const name=selected[i]?.title??'整体口径';
      if(!decisions.has(name))decisions.set(name,[]);
      decisions.get(name)!.push(instruction);
    }
    return {status:'Ambiguous' as const,code:'DECISIONS_REQUIRED',questions,inferred,
      decisions:[...decisions].map(([topic,items])=>({topic,items})),
      choices:factors.length>=2?selected:choices};
  }
  if(terms.reduce((n,t)=>n+t.weight,0)!==100)return blocked('INVALID_WEIGHT','factors','所有分项权重必须合计 100。');
  const alignment=grains.size>1?'current_by_day':'same';
  if(time!==undefined&&time!==alignment)return blocked('TIME_CONFLICT','time','时间粒度需要 '+alignment+'，请确认。');
  if(denominator!=='independent'&&denominator!=='same'||grains.size>1&&denominator==='same')
    return blocked('DENOMINATOR_CONFLICT','denominator','不能证明相同分母，请保留用户约束并澄清。');
  const body={title,subject,result:'score',time:alignment,denominator,terms};
  const root={...body,id:hash(body),version:1};
  const sources=new Set<string>();
  function visit(p:Published){
    if(sources.has(p.id))return;
    sources.add(p.id);
    if(p.result==='score')for(const term of p.terms){
      const child=d.businessPolicies.find(b=>b.id===term.id&&b.version===term.version);
      if(child)visit(child);
    }
  }
  reused.forEach(visit);
  const mixed=alignment==='current_by_day'||d.businessPolicies.some(p=>sources.has(p.id)&&p.result==='score'&&p.time==='current_by_day');
  additions.push(root);
  const intent={subject,result:'score',policy:{id:root.id,version:1},drill:['contributors'],groupBy:grains.has(2)?['site','day']:['site']};
  return {status:'Candidate' as const,root,additions,reused,intent,explanations,mixed,inferred};
}
