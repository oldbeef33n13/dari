import {randomUUID} from 'node:crypto';
import {markedBy} from './metric-reduction.ts';
import {portIndexFromMoi} from './topology-context.ts';
import type {RelatedPlan} from './related-queries.ts';

export type Row=Record<string,unknown>;
type Cell=string|number|null;
type Field={label:string;value:string};
export type Detail={title:string;fields:Field[];note?:string;children?:{label:string;detail:Detail}[]};
type Members=Record<number,Detail>;
export type TableRow={values:Cell[];members:Members};
const key=(...parts:unknown[])=>JSON.stringify(parts);
function id(value:unknown){
  if(typeof value!=='string'||!value.trim()||/[\p{Cc}\p{Cf}]/u.test(value))throw Error('关联身份无效');
  return value;
}
const number=(v:number)=>String(Number(v.toFixed(4)));
function add<T>(map:Map<string,T[]>,k:string,item:T){
  if(!map.has(k))map.set(k,[]);
  map.get(k)!.push(item);
}
function indexParts(rows:Row[]){
  const samples=new Map<string,string>(),owners=new Map<string,string>(),byDevice=new Map<string,string[]>(),indices=new Map<string,string[]>();
  const seen=new Set<string>();
  for(const row of rows){
    const port=id(row.part??row.port),device=id(row.device);
    if(seen.has(port))throw Error('部件归属或身份冲突，无法安全汇总');
    const sample='sample' in row?row.sample:port;
    if(sample!=null){
      const k=id(sample);
      if(samples.has(k))throw Error('采样身份对应多个部件');
      samples.set(k,port);
    }
    seen.add(port);
    owners.set(port,device);
    add(byDevice,device,port);
    if(typeof row.idx==='string'&&row.idx.trim())add(indices,key(device,row.idx),port);
  }
  return {owners,byDevice,indices,samples};
}
type Ports=ReturnType<typeof indexParts>;

function alarmShares(inputs:Record<string,Row[]>,ports:Ports){
  const groups=new Map<string,Set<string>>();
  for(const s of inputs.sites)groups.set(id(s.site),new Set());
  for(const r of inputs.devices){
    const set=groups.get(id(r.site));
    if(!set)throw Error('站点作用域不一致');
    set.add(id(r.device));
  }
  const affected=new Map<string,Set<string>>();
  const seen=new Map<number,string>();
  let unresolved=0;
  for(const a of inputs.alarms){
    if(typeof a.csn!=='number'||!Number.isSafeInteger(a.csn))throw Error('告警身份无效');
    // Main-device resolution can repeat a CSN on duplicate inventory rows.
    const signature=key(a.device,a.moi);
    if(seen.has(a.csn)){
      if(seen.get(a.csn)!==signature)throw Error('告警身份冲突');
      continue;
    }
    seen.set(a.csn,signature);
    const idx=portIndexFromMoi(a.moi);
    const matches=idx?ports.indices.get(key(a.device,idx)):undefined;
    if(!matches||matches.length!==1){unresolved++;continue;}
    const device=id(a.device);
    if(!affected.has(device))affected.set(device,new Set());
    affected.get(device)!.add(matches[0]);
  }
  const rows:TableRow[]=[];
  for(const [site,devices] of groups){
    const hits:Field[]=[],all:Field[]=[];
    for(const device of devices){
      const matched=affected.get(device);
      const field={label:'网络设备',value:device+(matched?' · 告警端口 '+[...matched].join('、'):' · 无已核实的告警端口')};
      if(matched)hits.push(field);
      all.push(field);
    }
    rows.push({values:[site,hits.length,all.length,all.length?100*hits.length/all.length:null],
      members:{1:{title:site,fields:hits},3:{title:site,fields:all}}});
  }
  return {rows,headers:['站点 ID','有告警端口的设备数','网络设备数','设备占比'],percent:[3],
    note:'按当前台账所属站点去重。未清除的网络设备告警须能唯一定位到设备内端口。未定位到唯一端口的告警有 '+unresolved+' 条，未计入分子。'};
}

function readings(rows:Row[]){
  const seen=new Set<string>();
  return rows.flatMap(r=>{
    const subject=id(r.subject),site=id(r.site),day=id(r.day);
    const k=key(site,day,subject);
    if(seen.has(k))throw Error('采样主体重复');
    seen.add(k);
    if(r.valid===0&&r.reading===null)return [];
    if(typeof r.valid!=='number'||!Number.isSafeInteger(r.valid)||r.valid<=0||typeof r.reading!=='number'||!Number.isFinite(r.reading))
      throw Error('采样证据不完整');
    return [{site,day,subject,value:r.reading,samples:r.valid}];
  });
}
function daily(spec:RelatedPlan,inputs:Record<string,Row[]>,ports:Ports){
  const label=spec.part??'端口';
  const inventory=new Set(inputs.inventory.map(r=>id(r.device)));
  const date=new Intl.DateTimeFormat('sv-SE',{timeZone:spec.zone});
  const rows:TableRow[]=[];
  const count=spec.result==='count';
  const measures=spec.labels.map((_,i)=>{
    const groups=new Map<string,ReturnType<typeof readings>>();
    for(const r of readings(inputs['measure'+i])){
      const part=ports.samples.get(r.subject);
      const device=part&&ports.owners.get(part);
      if(device&&part)add(groups,key(r.site,r.day,device),{...r,subject:part});
    }
    return groups;
  });
  for(const r of readings(inputs.anchor)){
    if(count&&!markedBy(spec.operator!,r.value,spec.threshold!))continue;
    const device=r.subject,day=date.format(new Date(r.day));
    const title=[r.site,day,device].join(' · ');
    const members:Members={};
    const values:Cell[]=[r.site,day,device,r.value];
    if(count){
      const ids=ports.byDevice.get(device)??[];
      values.push(inventory.has(device)?ids.length:null);
      members[4]={title,fields:ids.map(value=>({label:label+' ID',value}))};
    }else{
      for(const [i,groups] of measures.entries()){
        const parts=groups.get(key(r.site,r.day,device))??[];
        const mean=parts.length?parts.reduce((n,p)=>n+p.value,0)/parts.length:null;
        if(mean!==null&&!Number.isFinite(mean))throw Error('部件均值无效');
        values.push(mean);
        members[4+i]={title,fields:parts.map(p=>({label:label+' ID',value:p.subject+' · 均值 '+number(p.value)+(spec.units?.[i]??'%')+' · '+p.samples+' 个有效采样'}))};
      }
    }
    rows.push({values,members});
  }
  const primary=spec.title+(spec.statistic==='max'?'日最大值':'日均值');
  return {rows,headers:['站点 ID','日期',(spec.owner??'网络设备')+' ID',primary+(spec.unit==='%'?'':'（'+spec.unit+'）'),
    ...(count?['当前'+label+'数']:spec.labels.map((name,i)=>name+'日均值'+(spec.units?.[i]&&spec.units[i]!=='%'?'（'+spec.units[i]+'）':'')))],
    percent:[...(spec.unit==='%'?[3]:[]),...(count?[]:[4,5].filter(col=>(spec.units?.[col-4]??'%')==='%'))],
    note:'最近 '+spec.days+' 个完整自然日（'+spec.zone+'）。以设备采样记录的站点为准，'+label+'归属按当前台账。'+
    (count?primary+(spec.operator==='>'?'严格超过':'严格低于')+spec.threshold+spec.unit+'。台账无匹配设备时数量留空。':
      '按相同站点和日期对齐。每个'+label+'先按有效采样求日均，再按有数据的'+label+'等权。缺测留空，仅供对照。')};
}

function current(spec:RelatedPlan,inputs:Record<string,Row[]>,parts:Ports){
  const rows:TableRow[]=inputs.devices.map(r=>{
    const site=id(r.site),device=id(r.device);
    const ids=parts.byDevice.get(device)??[];
    return {values:[site,device,ids.length],members:{2:{title:site+' · '+device,
      fields:ids.map(value=>({label:spec.part+' ID',value}))}}};
  });
  return {rows,headers:['站点 ID',spec.owner+' ID','当前'+spec.part+'数'],percent:[] as number[],
    note:'按当前台账统计归属该站点的每台'+spec.owner+'，按'+spec.part+'身份去重。同一设备在每个归属站点各列一次。'};
}

export function composeRelated(spec:RelatedPlan,inputs:Record<string,Row[]>){
  const ports=indexParts(inputs.parts??inputs.ports);
  const {rows,headers,note,percent}=spec.result==='inventory'?current(spec,inputs,ports):spec.result==='share'?alarmShares(inputs,ports):daily(spec,inputs,ports);
  const width=spec.result==='share'?1:spec.result==='inventory'?2:3;
  return renderRelated({rows,headers,note,percent},width);
}

export function renderRelated({rows,headers,note,percent}:{rows:TableRow[];headers:string[];note:string;percent:number[]},width:number){
  const identities=new Set(rows.map(r=>key(...r.values.slice(0,width))));
  if(identities.size!==rows.length)throw Error('关联结果粒度不唯一');
  const preview=rows.slice(0,110);
  const display=preview.map(r=>r.values.map((v,i)=>v===null?'':typeof v==='number'?number(v)+(percent.includes(i)?'%':''):v));
  const markdown=(s:string)=>s.replace(/[\\|`*_[\]<>]/g,'\\$&');
  const original=[headers,headers.map(()=>'---'),...display].map(row=>'| '+row.map(markdown).join(' | ')+' |').join('\n');
  const answer=markdown(note)+'\n\n'+original;
  const columns=headers.map((_,i)=>({type:i<width?'string':'number'}));
  return {answer,dataDocument:answer,artifacts:{},deliveryId:randomUUID(),
    tableBlocks:[{ordinal:1,total:rows.length,original,preview:{headers,rows:display,columns,typedRows:preview.map(r=>r.values)}}],
    relatedMembers:preview.map(r=>r.members),...(rows.length>110&&{groupRows:rows.map(r=>Object.fromEntries(headers.map((h,i)=>[h,r.values[i]])))})};
}

export function relatedActions(members:Members[],actions:{column:number;label:string}[],register:(run:(s:AbortSignal)=>Promise<unknown>)=>string){
  return actions.flatMap(({column,label})=>{
    const ids=members.map(row=>{
      const detail=row[column];
      if(!detail)throw Error('关联明细缺失');
      const page=(offset:number,current=detail,caption=label):string=>register(async signal=>{
        const {fields,title}=current;
        signal.throwIfAborted();
        const links=[];
        if(offset>0)links.push({label:'上一页',profileId:page(offset-25,current,caption)});
        if(offset+25<fields.length)links.push({label:'下一页',profileId:page(offset+25,current,caption)});
        for(const child of current.children??[])links.push({label:child.label,profileId:page(0,child.detail,child.label)});
        return {title:caption+' · '+title,note:(current.note??'')+'共 '+fields.length+' 项，按本次查询快照核对。',fields:fields.slice(offset,offset+25),...(links.length&&{links})};
      });
      return detail.fields.length?page(0):null;
    });
    return ids.some(Boolean)?[{column,label,type:'device-contributors',ids}]:[];
  });
}
