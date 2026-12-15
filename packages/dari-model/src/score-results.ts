import {Temporal} from '@js-temporal/polyfill';
import {policyLabel,stateDescription,type BusinessPolicy,type ScorePolicy} from './business-policy.ts';
import type {ScorePlan} from './related-queries.ts';
import type {Detail,Row,TableRow} from './related-results.ts';
import {isRecord} from './util.ts';

type Member={key:string;label:string;value:string;hit:boolean};
type Value={ratio:number|null;members?:Member[];cohort?:Set<string>;detail:Detail};
const key=(...parts:string[])=>JSON.stringify(parts);
const fmt=(n:number)=>String(Number(n.toFixed(4)));
function id(v:unknown){
  if(typeof v!=='string'||!v.trim()||/[\p{Cc}\p{Cf}]/u.test(v))throw Error('组合分项身份无效');
  return v;
}
function daysBefore(context:unknown,days?:number,zone?:string){
  if(days===undefined)return [''];
  if(!zone||!isRecord(context)||typeof context.epochMillis!=='number'||!Number.isInteger(days)||days<1||days>31)
    throw Error('组合缺少有效日期窗口');
  const today=Temporal.Instant.fromEpochMilliseconds(context.epochMillis).toZonedDateTimeISO(zone).toPlainDate();
  return Array.from({length:days},(_,i)=>today.subtract({days:days-i}).toString());
}

// One row per full ledger identity or per sampled subject and local day.
function index(policy:BusinessPolicy,rows:Row[],keys:string[],zone:string|undefined,dates:string[],sites:Set<string>,ledger:Set<string>){
  const groups=new Map<string,Member[]>(),seen=new Set<string>();
  for(const row of rows){
    const site=id(row.site);
    let day='',member:Member;
    if('metric' in policy){
      day=Temporal.Instant.from(id(row.day)).toZonedDateTimeISO(zone!).toPlainDate().toString();
      if(!dates.includes(day))throw Error('采样日期超出组合窗口');
      const subject=id(row.subject),c=policy.condition;
      const identity=key(site,day,subject);
      if(seen.has(identity))throw Error('组合采样主体重复');
      seen.add(identity);
      sites.add(site);
      if(row.valid===0&&row.reading===null)continue;
      if(typeof row.valid!=='number'||!Number.isSafeInteger(row.valid)||row.valid<1||
         typeof row.reading!=='number'||!Number.isFinite(row.reading))throw Error('观测证据不完整');
      member={key:subject,label:subject,hit:c.operator==='>'?row.reading>c.value:row.reading<c.value,
        value:(c.statistic==='mean'?'日均':'日峰值')+fmt(row.reading)+c.unit+' · '+row.valid+' 个有效采样'};
    }else{
      if(!ledger.has(site))throw Error('台账站点未通过作用域核对');
      const ids=keys.slice(1).map(k=>id(row[k]));
      const identity=key(site,...ids);
      if(!ids.length||seen.has(identity))throw Error('台账主体重复');
      seen.add(identity);
      const flag=(v:unknown)=>{
        if(typeof row.copies!=='number'||!Number.isSafeInteger(row.copies)||row.copies<1||
           (v!==0&&v!==row.copies))throw Error('台账状态冲突');
        return v===row.copies;
      };
      const hit=flag(row.matched);
      if(policy.eligible.length&&!flag(row.total)){
        if(hit)throw Error('分子不在有效总体内');
        continue;
      }
      member={key:key(...ids),label:ids.join(' · '),hit,value:'当前台账'};
    }
    const group=key(site,day);
    if(!groups.has(group))groups.set(group,[]);
    groups.get(group)!.push(member);
  }
  return groups;
}

function leafValue(p:BusinessPolicy,members:Member[],title:string):Value{
  const hits=members.reduce((n,m)=>n+Number(m.hit),0);
  const note='metric' in p?p.metric+(p.condition.statistic==='mean'?'日均':'日峰值')+p.condition.operator+p.condition.value+p.condition.unit+'，分母为当日有有效采样的主体。':stateDescription(p);
  return {ratio:members.length?hits/members.length:null,members,cohort:new Set(members.map(m=>m.key)),detail:{title:policyLabel(p)+' · '+title,
    note:note+hits+'/'+members.length+'。',fields:members.map(m=>({label:m.label,value:m.value+(m.hit?' · 计入':' · 未计入')}))}};
}

function combine(p:ScorePolicy,values:Map<string,Value>,names:Map<string,string>,title:string){
  const parts=p.terms.map(t=>{
    const source=values.get(t.id);
    if(!source)throw Error('组合依赖未绑定');
    const label=t.label??((t.complement?'1 − ':'')+names.get(t.id)!);
    const ratio=source.ratio===null?null:t.complement?1-source.ratio:source.ratio;
    let detail=source.detail;
    if(t.complement&&source.members){
      detail={title:label+' · '+title,note:'按原分母取补集，计入 '+source.members.filter(m=>!m.hit).length+'/'+source.members.length+'。原条件为 '+source.detail.note,
        fields:source.members.map(m=>({label:m.label,value:m.value+(m.hit?' · 未计入':' · 计入')}))};
    }
    const count=source.members?.length;
    const text=ratio===null?'缺项':fmt(ratio*100)+'%'+(count?'（'+Math.round(ratio*count)+'/'+count+'）':'');
    return {label,ratio,detail,source,field:{label,value:text+' × '+t.weight+'%'+(ratio===null?'':' = '+fmt(ratio*t.weight)+' 分')}};
  });
  const first=parts[0].source.cohort;
  const cohort=first&&parts.every(({source:{cohort:c}})=>c&&c.size===first.size&&[...c].every(k=>first.has(k)))?first:undefined;
  if(p.denominator==='same'&&!cohort)throw Error('组合分母设备集合不一致');
  const ratio=parts.some(t=>t.ratio===null)?null:parts.reduce((sum,t,i)=>sum+t.ratio!*p.terms[i].weight,0)/100;
  const value:Value={ratio,cohort,detail:{title:policyLabel(p)+' · '+title,note:ratio===null?'缺少分项，不重分权重。':'按未舍入比例计算。',
    fields:parts.map(t=>t.field),children:parts.filter(t=>t.detail.fields.length).map(t=>({label:t.label,detail:t.detail}))}};
  return {value,parts};
}

export function scoreTable(spec:ScorePlan,inputs:Record<string,Row[]>,context:unknown,days?:number,zone?:string){
  const {policy,nodes}=spec,dates=daysBefore(context,days,zone);
  const sites=new Set(inputs.sites.map(r=>id(r.site)));
  const ledger=new Set(sites);
  const names=new Map(nodes.map(n=>[n.id,n.title]));
  const leaves=new Map<string,Map<string,Member[]>>();
  for(const {id:ref,name} of spec.inputs){
    const p=nodes.find(n=>n.id===ref);
    if(!p||p.result==='score')throw Error('未找到分项');
    leaves.set(ref,index(p,inputs[name],spec.keys[name],zone,dates,sites,ledger));
  }
  const width=policy.groupBy.length,rows:TableRow[]=[];
  if(sites.size*dates.length>11000)throw Error('组合输出超过读取上限，请缩小窗口');
  for(const site of [...sites].sort())for(const day of dates){
    const title=site+(day?' · '+day:'');
    const values=new Map<string,Value>();
    for(const n of nodes){
      if(n.result==='score')values.set(n.id,combine(n,values,names,title).value);
      else values.set(n.id,leafValue(n,leaves.get(n.id)!.get(key(site,'metric' in n?day:''))??[],title));
    }
    const {value,parts}=combine(policy,values,names,title);
    const members:TableRow['members']={};
    if(rows.length<110){
      members[width]=value.detail;
      parts.forEach((part,i)=>members[width+i+1]=part.detail);
    }
    rows.push({values:[site,...(day?[day]:[]),...[value,...parts].map(v=>v.ratio===null?null:v.ratio*100)],members});
  }
  const headers=['站点 ID',...(days?['日期']:[]),policy.title+'（分）',...policy.terms.map((t,i)=>
    (i+1)+'. '+(t.label??((t.complement?'1 − ':'')+names.get(t.id)))+'（权重 '+t.weight+'%）')];
  const mixed=nodes.some(n=>n.groupBy.length===1)&&days;
  const note=policyLabel(policy)+'。'+(days?'最近 '+days+' 个完整自然日（'+zone+'）。':'当前台账。')+
    (mixed?'混合时间口径，当前台账值在各日复用，采样指标按当日站点统计，不能视作历史台账。':'')+
    (policy.denominator==='same'?'核对相同设备集合。':'各分项使用自身分母。')+'缺项或空分母时总分留空，权重不变。';
  const formula=policy.terms.map(t=>(t.label?t.label+' = ':'')+(t.complement?'1 − ':'')+names.get(t.id)).join('，');
  const conditions=nodes.filter(n=>'metric' in n).map(n=>
    n.title+'按'+n.metric+(n.condition.statistic==='mean'?'日均':'日峰值')+n.condition.operator+n.condition.value+n.condition.unit+'，分母为当日有效采样主体。').join('');
  return {rows,headers,note:note+formula+'。'+conditions,percent:policy.terms.map((_,i)=>width+1+i)};
}
