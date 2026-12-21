import assert from 'node:assert/strict';
import {check,proofTarget,type ModelPort,type Type} from '../packages/dari-core/src/index.ts';
import {preflightInteractions} from '../packages/dari-model/src/interaction-preflight.ts';
import {siteAlarmShape} from '../packages/dari-model/src/site-alarm-drill.ts';
import {dariHost} from '../packages/dari-model/src/dari-host.ts';
import {dateRange} from '../packages/dari-model/src/view-actions.ts';

// Check real DARI syntax with a small read-forbidden model. No runtime
// parameters, clock, SQL or model worker are available to the preflight.
const str:Type={kind:'scalar',name:'String'},int:Type={kind:'scalar',name:'Int'};
const instant:Type={kind:'scalar',name:'Instant',semantic:'Instant'};
const rate:Type={kind:'scalar',name:'Float',presentation:{multiplier:1,suffix:'%'}};
function dataset(symbol:string,key:string,members:Record<string,Type>){
 return {kind:'dataset' as const,symbol,id:symbol,identityKeys:[key],members:Object.fromEntries(
  Object.entries(members).map(([name,type])=>[name,{
   kind:'dimension' as const,owner:symbol,symbol:name,id:name,type,
   capabilities:{projectable:true,groupable:true,orderable:true,filters:['Eq']}
  }]))};
}
const kpi=dataset('ic::NetworkDeviceKpi::SOURCE','device_kpi_res_id',{
 device_kpi_ts_raw:instant,device_kpi_res_id:str,device_kpi_tenant_id:str,
 device_cpu_sample:rate,device_memory_sample:rate
});
const alarm=dataset('ic::CurrentAlarm::SOURCE','alarm_csn',{alarm_csn:int,alarm_name:str,alarm_severity:str});
const model:ModelPort={
 contractId:'fixture',implementationId:'fixture',datasets:{[kpi.symbol]:kpi,[alarm.symbol]:alarm},
 check_type(q,encoded){
  const step=q.steps.find(s=>s.kind==='project');
  assert(step?.value.kind==='record');
  const fields=Object.fromEntries(Object.keys(step.value.fields).map(k=>[k,
   k==='day'?instant:k==='first'||k==='second'?rate:k==='label'||k==='level'||k==='site_id'?str:int]));
  return {container:'table',element:{kind:'schema',fields},maxRows:10,hasTotal:true,
   keyColumns:[Object.hasOwn(fields,'site_id')?'site_id':'day'],plan:{},receipt:proofTarget(q,this.contractId,encoded)};
 },
 execute(){throw Error('Must not read business rows');}
};
const compile=(text:string)=>check(text,model,{host:dariHost});
const inspect=(text:string)=>preflightInteractions(compile(text));
const start=`data zone=TimeZone("Asia/Shanghai");
data lower=Instant("2026-01-01T16:00:00.000Z");
data upper=Instant("2026-01-04T16:00:00.000Z");
data later=Instant("2026-01-05T16:00:00.000Z");`;
const cpu='first:avg(k.device_cpu_sample)',mem='second:avg(k.device_memory_sample)';
const weights='a:count(k.device_cpu_sample),b:count(k.device_memory_sample)';
const daily=(source:string,fields:string,to='upper',tenant='private-scope')=>`
data ${source}=query! {
 from(ic::NetworkDeviceKpi::SOURCE as k)
    |> filter(k.device_kpi_ts_raw>=lower && k.device_kpi_ts_raw<${to})
         |> filter(k.device_kpi_tenant_id=="${tenant}")
    |> group_by({day:time_bucket(k.device_kpi_ts_raw,BucketUnit::Day,zone)})
    |> project({day:$.day,${fields}})
    |> order_by(asc($.day)) |> top(10)
};`;
const charts=(right='left')=>`answer tree! {Answer [
 LineChart(data=left,spec={x:$.day,value:$.first}),
 LineChart(data=${right},spec={x:$.day,series:[{value:$.second,label:"Metric",unit:"%"}]})
]};`;
const shared=start+daily('left',[cpu,mem,weights].join(','))+charts();
assert.match(inspect(shared),/两图同步日期和独立采样/);
assert.match(inspect(start+daily('left',[cpu,mem].join(','))+charts()),/缺少对应指标的有效样本数/);
const split=start+daily('left',cpu)+daily('right',mem)+charts('right');
assert.match(inspect(split),/改为共享查询.*count\(k.device_memory_sample\)/);
assert.doesNotMatch(inspect(split),/private-scope|两图同步日期和独立采样/);
for(const right of [daily('right',mem,'later'),daily('right',mem,'upper','other')]){
 const notes=inspect(start+daily('left',cpu)+right+charts('right'));
 assert.match(notes,/保留各自的范围/);
 assert.doesNotMatch(notes,/改为共享查询/);
}
const bad=shared.replace('device_kpi_ts_raw>=lower','device_kpi_ts_raw>lower');
assert.match(inspect(bad),/无法确认改期入口/);
assert.doesNotMatch(inspect(bad),/可检查两图同步/);
const interval=(text:string,lower='2026-01-01T16:00:00.000Z')=>dateRange({
 name:'left',binding:compile(text).bindings.get('left')!,
 parameters:[lower,'2026-01-04T16:00:00.000Z','Asia/Shanghai']
});
assert.equal(interval(shared)?.from,'2026-01-02');
assert.equal(interval(shared,'2026-01-01T16:00:01.000Z'),undefined);
assert.equal(interval(bad),undefined);

const pair=`data counts=query! {
 from(ic::CurrentAlarm::SOURCE as a)
    |> group_by({by:a.alarm_severity})
    |> project({level:$.by,n:count()})
    |> order_by(desc($.n)) |> top(10)
};
data events=query! {
 from(ic::CurrentAlarm::SOURCE as a)
    |> project({id:a.alarm_csn,label:a.alarm_name,level:a.alarm_severity})
    |> order_by(asc($.id)) |> truncate(10)
};
answer tree! {Answer [
 PieChart(view="pie",data=counts,spec={x:$.level,value:$.n}),
 Table(view="detail",data=events),Table(view="control",data=events)
]};`;
assert.match(inspect(pair),/多张可自动联动/);
const alias=(key:string)=>inspect(pair.replace('id:a.alarm_csn',key+':a.alarm_csn').replace('r.id','r.'+key));
assert.match(alias('index'),/events.index 与 SQLite 关键字冲突/);
assert.doesNotMatch(alias('port_index'),/SQLite 关键字/);
assert.match(inspect(pair),/detail.label 告警详情候选/);
assert.match(inspect(pair.replace('truncate(10)','top(10)')),/未匹配到可联动明细/);
const scoped=inspect(pair.replace('answer tree!',`interaction! {
 on counts.level in pie { filter(target: detail.level); }
} answer tree!`));
assert.match(scoped,/pie → detail 分类筛选候选（显式）/);
assert.doesNotMatch(scoped,/多张可自动联动|pie → control/);
const grouped=pair.slice(0,pair.indexOf('data events')).replace('a.alarm_severity','a.alarm_name')+
 'answer tree! {Answer [Table(data=counts)]};';
assert.match(inspect(grouped),/缺少 alarm_csn/);
const site=dataset('ic::Site::SOURCE','site_id',{site_id:str,site_name:str});
model.datasets[site.id]={...site,identityAttributes:['site_name']};
const ref='ic::ALARM_SITE_REFERENCE';
model.relations={[ref]:{
 kind:'relation',fromRole:'referenced_site',id:ref,symbol:ref,from:alarm.id,to:site.id,fromCardinality:'Many0',
 toCardinality:'Optional',toIdentityDeterminesJoin:true
}};
const groupedSites=grouped.replace('|> group_by({by:a.alarm_name})',
 '|> connect(deny_none(a->referenced_site) as s) |> group_by({by:s.site_name})');
assert.match(inspect(groupedSites),/无法核实站点计数对应的历史告警/);
assert.doesNotMatch(inspect(groupedSites.replace('by:s.site_name','by:a.alarm_name')),/站点计数/);
const tenant=dataset('ic::Tenant::SOURCE','tenant_id',{tenant_id:str,tenant_name:str});
model.datasets[tenant.id]=tenant;
const siteTenant='ic::SITE_BELONGS_TO_TENANT',alarmTenant='ic::ALARM_BELONGS_TO_TENANT';
for(const [symbol,from] of [[siteTenant,site.id],[alarmTenant,alarm.id]]){
 model.relations[symbol]={...model.relations[ref],id:symbol,symbol,from,to:tenant.id,fromRole:"tenant"};
}
const inSite='exists(s->tenant as t,t.tenant_id=="A")';
const inAlarm='exists(a->tenant as t,t.tenant_id=="A")';
const rank=(predicate:string)=>`data rank=query! {
 from(ic::CurrentAlarm::SOURCE as a)
    |> connect(deny_none(a->referenced_site) as s)
    |> filter(${predicate})
    |> group_by(deny_none(s))
    |> project({site_id:s.site_id,label:s.site_name,n:count()})
    |> order_by(desc($.n)) |> top(10)
};
answer tree! {Answer [Table(view="ranking",data=rank),BarChart(view="bars",data=rank,spec={category:$.label,value:$.n})]};`;
const proof=(predicate:string)=>compile(rank(predicate)).bindings.get('rank')!;
for(const guard of [inSite,inAlarm,inSite.replace('tenant_id','tenant_name'),inSite+' || '+inAlarm,inAlarm+' && '+inSite]){
 assert.deepEqual(siteAlarmShape(proof(guard)),{siteKey:'site_id',siteName:'label',count:'n'});
}
const off=inspect(rank(inSite).replace('answer tree!',`interaction! {
 on rank.n in ranking { drill_down(by: ic::CurrentAlarm::SOURCE, mode: off); }
} answer tree!`));
assert.match(off,/ranking.n 已关闭下钻/);
assert.match(off,/bars.n 可检查站点计数的告警明细/);
assert.equal(siteAlarmShape(proof(inSite.replace('==','!='))),undefined);
assert.equal(siteAlarmShape(proof('!'+inSite)),undefined);
for(const fault of ['fanout','wrong relation','wrong key','min count','orphan slot']){
 const source=proof(inAlarm+' || '+inSite);
 assert(source.intent?.source.kind==='regroup');
 const branch=source.intent.source.inputs[0];
 assert(branch.source.kind==='scan');
 const guard=branch.steps.find(s=>s.kind==='exists');
 assert(guard?.kind==='exists');
 if(fault==='fanout')guard.relation={...guard.relation,toCardinality:'Many0'};
 if(fault==='wrong relation')guard.relation={...guard.relation,symbol:siteTenant};
 if(fault==='wrong key')branch.source.nodes[guard.to].dataset={...tenant,identityKeys:['tenant_name']};
 if(fault==='min count')guard.minCount=2;
 if(fault==='orphan slot')branch.steps=branch.steps.filter(s=>s.kind!=='filter');
 assert.equal(siteAlarmShape(source),undefined,fault);
}
console.log('Static interaction advice respects query scope, aggregate weights, identity and declared targets');
