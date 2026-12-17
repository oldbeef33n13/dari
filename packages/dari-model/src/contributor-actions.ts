import type {ContributorPlan,GroupRow,Member} from './grouped.ts';
import {resourceKinds} from './device-profile.ts';

type Register=(run:(signal:AbortSignal)=>Promise<unknown>)=>string;
type Load=(row:GroupRow,set:ContributorPlan['actions'][number]['set'],signal:AbortSignal,metric:ContributorPlan['actions'][number]['metric'])=>Promise<Member[]>;
const size=25;

// Bind by the actual displayed site key, never the site name or a UI row index.
export function contributorActions(plan:ContributorPlan, groups:GroupRow[], rows:readonly (readonly string[])[],
    register:Register,load:Load){
  if(!groups||groups.length!==rows.length)return [];
  const date=new Intl.DateTimeFormat('sv-SE',{timeZone:plan.zone??'UTC'});
  const key=(site:string,day?:string)=>JSON.stringify([site,day]);
  const slice=(row:GroupRow)=>plan.dimension?String(row[plan.dimension as keyof GroupRow]??''):undefined;
  const bySite=new Map(groups.map(row=>[key(row.site,slice(row)??(row.day?date.format(new Date(row.day)):undefined)),row]));
  const cellKey=(cells:readonly string[])=>key(cells[0],plan.weight||plan.dimension?cells[1]:undefined);
  if(new Set(rows.map(cellKey)).size!==rows.length||rows.some(r=>!bySite.has(cellKey(r))))return [];
  return plan.actions.flatMap(({column,label,metric,set})=>{
    const ids=rows.map(cells=>{
      const row=bySite.get(cellKey(cells))!;
      if(!cells[column]||row[metric]==null||!(Number(plan.weight&&set!=='hits'?row.valid:row[set])>0))return null;
      const page=(offset:number):string=>register(async signal=>{
        const members=await load(row,set,signal,metric);
        signal.throwIfAborted();
        const end=Math.min(offset+size,members.length);
        const links=[];
        if(offset>0)links.push({label:'上一页',profileId:page(offset-size)});
        if(end<members.length)links.push({label:'下一页',profileId:page(end)});
        const unit=' '+(plan.classifier??'台');
        const alarm=metric==='alarm_rate'||metric==='alarm'||row.online===undefined;
        const peak=plan.reduction==='max',predicate=plan.condition;
        const statistic=peak||predicate?.statistic==='max'?'峰值':'均值';
        const comparison=predicate?.operator==='<'?'低于':'超过';
        const hit=predicate?.operator==='<'?'低于阈值':'超阈值';
        return {title:label+' · '+row.site+(plan.dimension?' · '+slice(row):'')+(row.day?' · '+cells[1]:''),
          note:(plan.policyLabel?plan.policyLabel+'。':'')+'共 '+members.length+unit+'，第 '+(offset+1)+'–'+end+unit+'。'+
            (peak?'已复算最大值，列出达到峰值的主体。':predicate?'已核对'+statistic+'严格'+comparison+plan.threshold+plan.unit+' 的主体数和有效主体数。':plan.weight?(plan.weight==='sample'?'有效采样等权':'主体等权')+'，已核对平均值。':'按资源种类和设备 ID 区分。'),
          fields:members.slice(offset,end).map(({kind,id,matched,reading,samples})=>({
            label:resourceKinds.get(kind)??kind,value:id+(reading!==undefined?' · '+statistic+' '+Number(reading.toFixed(4))+plan.unit+' · '+samples+' 个有效采样'+(predicate?' · '+(matched?'':'未')+hit:''):
              matched===undefined?'':plan.policyLabel?(matched?' · 符合条件':' · 不符合条件'):' · '+(matched?'计入':'未计入')+(alarm?'告警':'在线'))
          })),...(links.length&&{links})};
      });
      return page(0);
    });
    return ids.some(Boolean)?[{column,label,type:'device-contributors',ids}]:[];
  });
}
