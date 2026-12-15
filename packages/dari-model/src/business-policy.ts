import {resolveIntent,type Directory} from './capability-intent.ts';
import {stateSets,stateNames} from './state-policy.ts';
import {isRecord} from './util.ts';

type Common={id:string;version:number;title:string;subject:string;groupBy:string[];result:'share'|'count';denominator?:string};
export type StatePolicy=Common&{condition:{in:string[]};exclude:string[];eligible:string[]};
type DailyPolicy=Common&{metric:string;condition:{statistic:string;operator:string;value:number;unit:string}};
export type BusinessPolicy=StatePolicy|DailyPolicy;
export type ScorePolicy=Omit<Common,'result'|'denominator'>&{
  result:'score';time:'same'|'current_by_day';denominator:'same'|'independent';
  terms:{id:string;version:number;weight:number;complement:boolean;label?:string}[];
};
export type ScoreBinding={policy:ScorePolicy;nodes:(BusinessPolicy|ScorePolicy)[];leaves:LeafBinding[]};
export type Binding=LeafBinding|ScoreBinding;
export type LeafBinding={policy:StatePolicy;population:string}|{policy:DailyPolicy;observation:{goal:string;statistic:string;operator:string;threshold:number}};
export const policyLabel=(p:Common|ScorePolicy)=>p.title+'（'+p.id+' v'+p.version+'）';
export function stateDescription(p:StatePolicy){
  return policyLabel(p)+'。匹配状态为'+stateNames(p.condition.in)+'。'+
    (p.result==='count'?'':p.eligible.length?'分母仅含'+stateNames(p.eligible)+'，不含空状态。':'分母含全部归属设备及空状态。');
}

function header(raw:Record<string,unknown>){
  const {id,version,title,subject}=raw;
  if(typeof id!=='string'||!/^[a-zA-Z][a-zA-Z0-9_-]{0,47}$/.test(id)||
     typeof version!=='number'||!Number.isSafeInteger(version)||version<1||
     typeof title!=='string'||title.trim()!==title||!title||!/^[\p{L}\p{N} _-]{1,48}$/u.test(title))
    throw Error('请核对策略标识、正整数版本和名称。');
  if(typeof subject!=='string'||!subject)throw Error('缺少主体。');
  return {id,version,title,subject};
}

function bind(raw:unknown,directory:Directory):LeafBinding{
  if(!isRecord(raw)||Object.keys(raw).some(k=>!['id','title','version','subject','metric','result','condition','denominator','exclude'].includes(k)))
    throw Error('策略必须为对象且只能含已声明的键。');
  const {id,version,title,subject}=header(raw);
  const {metric,result,condition,denominator,exclude}=raw;
  if(typeof subject!=='string'||!isRecord(condition)||(result!=='share'&&result!=='count')||
     (result==='share'?typeof denominator!=='string':denominator!==undefined||exclude!==undefined))
    throw Error('需要主体、条件和 count 或 share，只有占比必须指定分母。');
  const common:Common={id,version,title,subject,result,groupBy:['site'],...(typeof denominator==='string'&&{denominator})};
  if(Object.hasOwn(condition,'in')){
    if(metric!==undefined||Object.keys(condition).length!==1)throw Error('状态集合不能混用观测条件。');
    const sets=stateSets(condition.in,denominator??'all',exclude);
    const choices=directory.choices.filter(c=>c.label===subject);
    if(choices.length!==1)throw Error('无法唯一绑定台账主体。');
    return {population:choices[0].population,policy:{...common,condition:{in:sets.matches},exclude:sets.exclude,eligible:sets.eligible}};
  }
  if(typeof metric!=='string'||exclude!==undefined)throw Error('按日条件需要指标，不能排除台账状态。');
  const groupBy=['site','day'];
  const matched=resolveIntent({subject,metric,result,groupBy,condition,denominator},directory);
  if(matched.status!=='Matched')throw Error(matched.code+' '+matched.instruction);
  const {goal,statistic,operator,threshold}=matched.params;
  if(typeof goal!=='string'||typeof statistic!=='string'||typeof operator!=='string'||typeof threshold!=='number'||typeof condition.unit!=='string')
    throw Error('缺少已证明的统计条件。');
  return {observation:{goal,statistic,operator,threshold},policy:{...common,groupBy,metric,condition:{statistic,operator,value:threshold,unit:condition.unit}}};
}

function score(raw:Record<string,unknown>,lookup:(id:string)=>Binding):ScoreBinding{
  const common=header(raw);
  const {time,denominator,terms}=raw;
  if(Object.keys(raw).some(k=>!['id','version','title','subject','result','time','denominator','terms'].includes(k))||
     !Array.isArray(terms)||terms.length<2||terms.length>8||(time!=='same'&&time!=='current_by_day')||
     (denominator!=='same'&&denominator!=='independent'))throw Error('组合需要 2 至 8 项及明确的时间与分母策略。');
  const refs=new Set<string>(),grains=new Set<number>();
  const nodes=new Map<string,BusinessPolicy|ScorePolicy>(),leaves=new Map<string,LeafBinding>();
  const parts=terms.map(t=>{
    if(!isRecord(t)||Object.keys(t).some(k=>!['id','version','weight','complement','label'].includes(k))||
       typeof t.id!=='string'||typeof t.weight!=='number'||!Number.isInteger(t.weight)||t.weight<=0||
       (t.label!==undefined&&(typeof t.label!=='string'||!t.label.trim()||!/^[\p{L}\p{N} %°（）()_.-]{1,48}$/u.test(t.label)))||
       (t.complement!==undefined&&typeof t.complement!=='boolean')||refs.has(t.id))throw Error('组合引用重复或权重、补集参数无效。');
    refs.add(t.id);
    const b=lookup(t.id),p=b.policy;
    if(t.version!==p.version||p.subject!==common.subject||p.result==='count')throw Error('依赖版本、主体或结果不兼容。');
    grains.add(p.groupBy.length);
    if('nodes' in b){
      for(const child of b.nodes)nodes.set(child.id,child);
      for(const leaf of b.leaves)leaves.set(leaf.policy.id,leaf);
    }else leaves.set(p.id,b);
    nodes.set(p.id,p);
    return {id:p.id,version:p.version,weight:t.weight,complement:t.complement===true,...(typeof t.label==='string'&&{label:t.label})};
  });
  if(parts.reduce((n,t)=>n+t.weight,0)!==100)throw Error('组合权重之和必须为 100。');
  if((grains.size===2)!==(time==='current_by_day'))throw Error('时间粒度不一致，混合当前与按日项必须显式确认。');
  const inputs=[...leaves.values()];
  if(denominator==='same'&&new Set(inputs.map(b=>'population' in b?
    JSON.stringify(['current',b.population,b.policy.eligible]):JSON.stringify(['daily',b.observation.goal]))).size!==1)
    throw Error('不能证明分母相同。');
  const policy:ScorePolicy={...common,result:'score',terms:parts,time,denominator,groupBy:grains.has(2)?['site','day']:['site']};
  return {policy,leaves:inputs,nodes:[...nodes.values()]};
}

// Resolve forward references once. Failed nodes never enter the published directory.
export function policyCatalog(raw:unknown,directory:Directory,prove:(b:Binding)=>boolean){
  const bindings:Binding[]=[];
  const diagnostics:{index:number;reason:string}[]=[];
  if(raw===undefined)return {bindings,diagnostics};
  if(!Array.isArray(raw)||raw.length>64)return {bindings,diagnostics:[{index:-1,reason:'businessPolicies 应为最多 64 条声明的数组。'}]};
  const done=new Map<number,Binding>(),visiting=new Set<number>(),errors=new Map<number,Error>();
  function visit(index:number):Binding{
    if(index<0)throw Error('引用的策略不存在。');
    if(visiting.has(index))throw Error('策略存在循环依赖。');
    if(errors.has(index))throw errors.get(index);
    if(done.has(index))return done.get(index)!;
    visiting.add(index);
    const item=rawList[index];
    try{
      if(isRecord(item)&&rawList.some((other,i)=>i!==index&&isRecord(other)&&
        (typeof item.id==='string'&&item.id===other.id||typeof item.title==='string'&&item.title===other.title)))
        throw Error('策略标识或名称重复。');
      const binding=isRecord(item)&&item.result==='score'?
        score(item,id=>visit(rawList.findIndex(r=>isRecord(r)&&r.id===id))):bind(item,directory);
      if(!prove(binding))throw Error('当前模型无法证明主体、条件或统计粒度。');
      done.set(index,binding);
      return binding;
    }catch(error){
      errors.set(index,error instanceof Error?error:Error('无效策略'));
      throw error;
    }finally{visiting.delete(index);}
  }
  const rawList:unknown[]=raw;
  rawList.forEach((_,index)=>{
    try{bindings.push(visit(index));}
    catch{diagnostics.push({index,reason:errors.get(index)?.message??'无效策略'});}
  });
  return {bindings,diagnostics};
}
