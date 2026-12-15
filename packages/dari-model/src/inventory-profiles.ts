import {check,present,resolve,type SqlRow,type TablePreview} from '@local/dari-core';
import {deviceIdentity,alarmProfile,alarmScope,inventoryProfile,resourceKinds,type RelatedIdentity} from './device-profile.ts';
import {formatTime} from './time-display.ts';
import {unionKindIndex} from './union-page.ts';
import type {Address,Backend,Display,NavDetail,NavLink} from './navigation-types.ts';

const listTitles=new Map([
 ['site-devices','站点设备'],['tenant-devices','租户设备'],['tenant-sites','租户站点'],
 ['site-alarms','站点当前告警'],['tenant-alarms','租户当前告警'],['device-alarms','设备当前告警'],
 ['device-performance','最近 CPU 和内存采样']
]);
export const inventoryDomains=['device','alarm','site','tenant',...listTitles.keys()];
const pageSize=25;
const valid=(s:unknown):s is string=>typeof s==='string'&&!!s.trim()&&s.length<=512;
const quote=JSON.stringify;
const named=(name:unknown,fallback:string)=>valid(name)?name.trim():fallback;
const link=(label:string,target:Address,group='关联查询'):NavLink=>({label:label.slice(0,512),target,group});

function record(backend:Backend,a:Address,prepare:boolean,display:Display):NavDetail|undefined{
 const {domain,id,site,tenantInfo,alarms}=a;
 const related:RelatedIdentity={};
 const collect=(identity:RelatedIdentity)=>Object.assign(related,identity);
 const result=domain==='device'?
  inventoryProfile(backend,{domain,id,site,tenantInfo,alarms},prepare,collect,a):
  alarmProfile(backend,{domain:'alarm',id},prepare,display,collect);
 if(!result)return;
 const {tenant,tenantName,siteName,siteTenant,kind,device}=related;
 if(a.tenant!==undefined&&tenant!==a.tenant||a.kind!==undefined&&kind!==a.kind)throw Error('Profile identity mismatch');
 const links:NavLink[]=[];
 if(domain==='alarm'&&valid(device)&&valid(kind)&&resourceKinds.has(kind)&&valid(tenant))
  links.push({...link('来源设备档案',{domain:'device',id:device,kind,tenant}),fieldIndex:related.sourceField});
 if(site!==false&&valid(related.site)&&(!tenant||tenant===siteTenant))
  links.push(link('站点 · '+named(siteName,'查看站点'),{domain:'site',id:related.site,tenant:siteTenant??undefined}));
 if(tenantInfo!==false&&valid(tenant)&&valid(tenantName))
  links.push(link('租户 · '+tenantName,{domain:'tenant',id:tenant}));
 if(domain==='device'){
  // Bind the optional summary in its authored field order. Keep the
  // independent list action so it remains possible to inspect older events.
  for(const entry of links){
   const index=result.fields.findIndex(f=>f.label===(entry.target.domain==='site'?'所属站点':'所属租户'));
   if(index>=0)entry.fieldIndex=index;
  }
  if(related.recent)for(const [i,csn] of related.recent.entries()){
   const fieldIndex=result.fields.length-related.recent.length+i;
   links.push({...link('查看告警详情',{domain:'alarm',id:csn,tenant:tenant??undefined}),fieldIndex});
  }
  if(alarms!==false)links.push(link('当前告警列表',{domain:'device-alarms',id,kind,tenant:tenant??undefined}));
  if(!related.splitter&&valid(tenant)&&kind&&Object.hasOwn(metrics,kind))
   links.push(link('最近 CPU 和内存采样',{domain:'device-performance',id,kind,tenant}));
 }
 return {...result,links,...(domain==='device'&&{kind})};
}

// Use the same checked and rendered rows as a normal table, including enum,
// percentage and time-zone formatting. One extra row proves a continuation.
// OFFSET may be applied only to this server-created plan, after its filters.
function read(backend:Backend,body:string,columns:string[],prepare:boolean,display:Display,offset=0,devices=false){
 const source=`data lookup=query_remote! { ${body} };
  answer tree! { Answer [ Table(data=lookup,spec={columns:[${columns.map(k=>'$.'+k).join(',')}]}) ] };`;
 const program=check(source,backend.checker,backend.options);
 if(prepare)return;
 const {executor,readOffset}=backend;
 if(offset&&!readOffset)throw Error('Profile pagination unavailable');
 const order=devices?unionKindIndex(program.bindings.get('lookup')!.result!.element):undefined;
 const model=readOffset&&(offset||devices)?
  {...executor,execute:(plan:unknown,params:unknown[])=>readOffset(plan,params,offset,false,order)}:executor;
 let preview:TablePreview|undefined;
 const {locale,context,clientTimeZoneStatus}=display;
 const rows=resolve(program,{},{locale,context,clientTimeZoneStatus,model,contextContractId:backend.options.contextContractId,
  onTable:t=>{preview=t.preview;}}).values.lookup;
 if(!Array.isArray(rows)||!preview||rows.length!==preview.rows.length)throw Error('Invalid profile result');
 const fields=program.bindings.get('lookup')!.result!.element.fields!;
 // Post-projection filters can hide the source's display metadata. A typed
 // instant still uses the same viewer zone as the original answer.
 const zone=(context as {timeZone?:string}|null)?.timeZone;
 const at=columns.indexOf('at');
 if(at>=0&&clientTimeZoneStatus==='resolved'&&valid(zone)){
  for(const [i,row] of rows.entries())preview.rows[i][at]=String(formatTime(fields.at,row.at,{time_zone:zone}));
 }
 const tag=(row:SqlRow,key:string)=>{
  const value=row[key]!=null?present(fields[key]).codec?.encode(row[key]):undefined;
  return typeof value==='string'?value:undefined;
 };
 return {rows:rows as SqlRow[],shown:preview.rows,tag};
}

function organization(backend:Backend,a:Address,prepare:boolean,display:Display):NavDetail|undefined{
 const site=a.domain==='site';
 const source=site?`
  let s=from(ic::Site::SOURCE);let t=from(ic::Tenant::SOURCE);
  let r=s |> filter(s.site_id == ic::SiteById(${quote(a.id)}))
   |> connect(allow_none(ic::SITE_BELONGS_TO_TENANT),s,t)
   |> project({id:s.site_id,name:s.site_name,alias:s.alias,kind:s.site_type,org:t.tenant_name,tid:t.tenant_id});
  r |> order_by(asc(r.id)) |> top(2)`:`
  let t=from(ic::Tenant::SOURCE);
  let r=t |> filter(t.tenant_id == ic::TenantById(${quote(a.id)}))
   |> project({id:t.tenant_id,name:t.tenant_name});
  r |> order_by(asc(r.id)) |> top(2)`;
 const result=read(backend,source,site?['name','kind']:['name'],prepare,display);
 if(!result)return;
 const r=result.rows[0];
 if(result.rows.length!==1||r.id!==a.id||a.tenant!==undefined&&(site?r.tid:r.id)!==a.tenant)
  throw Error('No unique organization');
 const title=named(r.name,site?'未命名站点':'未命名租户');
 const fields=[{label:'类型',value:site?'站点':'租户'}],links:NavLink[]=[];
 const tenant=site?(valid(r.tid)?r.tid:undefined):a.id;
 if(site){
  if(valid(r.alias)&&r.alias!==r.name)fields.push({label:'别名',value:r.alias});
  if(valid(result.shown[0][1]))fields.push({label:'站点类型',value:result.shown[0][1]});
  if(tenant&&a.tenantInfo!==false)links.push(link('所属租户 · '+named(r.org,'查看租户'),{domain:'tenant',id:tenant}));
 }else if(a.site!==false)links.push(link('站点列表',{domain:'tenant-sites',id:a.id}));
 links.push(link('设备列表',{domain:a.domain+'-devices',id:a.id,tenant}));
 if(a.alarms!==false)links.push(link('当前告警列表',{domain:a.domain+'-alarms',id:a.id,tenant}));
 return {title,fields,links};
}

function listing(a:Address){
 const {id,domain,tenant}=a;
 const bySite=domain.startsWith('site-');
 const scope=bySite?`ic::SiteById(${quote(id)})`:`ic::TenantById(${quote(id)})`;
 const join=(root:string,siteRel:string,tenantRel:string)=>`
  ${bySite?`|> connect(deny_none(ic::${siteRel}),${root},s) |> filter(s.site_id == ${scope})`:''}
  ${!bySite||tenant?`|> connect(deny_none(ic::${tenantRel}),${root},t)
    |> filter(t.tenant_id == ic::TenantById(${quote(bySite?tenant:id)}))`:''}`;
 const nodes=(bySite?'let s=from(ic::Site::SOURCE);':'')+(!bySite||tenant?'let t=from(ic::Tenant::SOURCE);':'');
 const limit=pageSize+1;
 if(domain==='tenant-sites')return {
  source:`let s=from(ic::Site::SOURCE);let t=from(ic::Tenant::SOURCE);
    let r=s |> connect(deny_none(ic::SITE_BELONGS_TO_TENANT),s,t)
     |> filter(t.tenant_id == ${scope})
     |> project({id:s.site_id,name:s.site_name,kind:s.site_type,owner:t.tenant_id});
    r |> order_by(asc(r.name),asc(r.id)) |> top(${limit})`,columns:['name','kind'],target:'site'
 };
 if(domain.endsWith('-devices'))return {
  source:`let d=from_union!(ic::DeviceBase,ic::DeviceBase::ALL);${nodes}
    let r=d ${join('d','DEVICE_BELONGS_TO_SITE','DEVICE_BELONGS_TO_TENANT')}
     |> project({id:d.device_id,name:d.name,kind:d.resource_kind,ip:d.ip,owner:${bySite?'s.site_id':'t.tenant_id'}});
    r |> order_by(asc(r.name),asc(r.id)) |> top(${limit})`,columns:['name','kind','ip'],target:'device'
 };
 const device=domain==='device-alarms',scoped=alarmScope(a,'r');
 return {
  source:`let a=from(ic::CurrentAlarm::SOURCE);${device?scoped.nodes:nodes}
    let r=a ${device?scoped.join:join('a','ALARM_SITE_REFERENCE','ALARM_BELONGS_TO_TENANT')}
     |> project({id:a.alarm_csn,name:a.alarm_name,at:to_datetime_utc(a.alarm_occur_utc_raw),severity:a.alarm_severity,
      owner:${device?'a.main_device_id':bySite?'s.site_id':'t.tenant_id'},kind:a.resource_kind,org:a.alarm_tenant_id});
    r ${device?`|> filter((r.owner == ${deviceIdentity(id)}) |> unwrap_or(False)) ${scoped.filter}`:''}
     |> order_by(desc(r.at),desc(r.id)) |> top(${limit})`,columns:['name','severity','at'],target:'alarm'
 };
}

function pageLinks(a:Address,count:number,size:number):NavLink[]{
 const offset=a.offset??0,links:NavLink[]=[];
 if(offset)links.push(link('上一页',{...a,offset:offset-size},'翻页'));
 if(count>size)links.push(link('下一页',{...a,offset:offset+size},'翻页'));
 return links;
}

function list(backend:Backend,a:Address,prepare:boolean,display:Display):NavDetail|undefined{
 const {source,columns,target}=listing(a);
 const result=read(backend,source,columns,prepare,display,a.offset,target==='device');
 if(!result)return;
 const {rows,shown,tag}=result,offset=a.offset??0;
 if(offset&&!rows.length)throw Error('No related page');
 const links=rows.slice(0,pageSize).map((r,i)=>{
  if(r.owner!==a.id)throw Error('Related identity mismatch');
  const kind=tag(r,'kind');
  if(target==='alarm'){
   if(!Number.isSafeInteger(r.id)||a.tenant!==undefined&&r.org!==a.tenant||a.kind!==undefined&&kind!==a.kind)
    throw Error('Alarm identity mismatch');
   const value=[named(r.name,'未命名告警'),shown[i][1],shown[i][2],'#'+r.id].filter(Boolean).join(' · ');
   return link(value,{domain:'alarm',id:String(r.id),tenant:a.tenant},'告警');
  }
  if(!valid(r.id))throw Error('Invalid record identity');
  const name=named(r.name,target==='site'?'未命名站点':'未命名设备');
  if(target==='site')return link([name,shown[i][1]].filter(Boolean).join(' · '),{domain:target,id:r.id,tenant:a.id},'站点');
  if(!kind||!resourceKinds.has(kind))throw Error('Unknown device kind');
  return link([name,shown[i][1],shown[i][2]].filter(Boolean).join(' · '),{domain:target,id:r.id,kind,tenant:a.tenant},'设备');
 });
 const value=links.length?'第 '+(offset+1)+'–'+(offset+links.length)+' 条':'暂无匹配记录';
 return {title:listTitles.get(a.domain)!,fields:[{label:'结果',value}],links:[...links,...pageLinks(a,rows.length,pageSize)]};
}

// Resolve the same typed device and tenant as the selected inventory record.
// Storage and FC rows carry a tenant reference, compared against the device's
// own reference. An array and FC switch may share an ID. Exclude their
// samples if the same tenant owns both and the source cannot disambiguate.
const metrics={
 NetworkDevice:['NetworkDeviceKpi::SOURCE','NetworkDevice::SOURCE','NETWORK_DEVICE_KPI_BELONGS_TO_NETWORK_DEVICE',
  'id','NetworkDeviceById','device_kpi_tenant_id','device_kpi_ts_raw','device_cpu_sample','device_memory_sample'],
 Server:['ServerKpi::SOURCE','ServerDevice::SOURCE','SERVER_KPI_OF_SERVER',
  'id','ServerById','tenant_id','server_kpi_ts_raw','server_cpu_sample','server_memory_sample'],
 Storage:['StorageDeviceKpi::SOURCE','StorageDevice::SOURCE','STORAGE_DEVICE_HAS_KPI',
  'id','StorageById','tenant_id','ts','cpu_usage','memory_usage'],
 FcSwitch:['StorageDeviceKpi::SOURCE','FcSwitch::SOURCE','FC_SWITCH_HAS_STORAGE_DEVICE_KPI',
  'id','FcSwitchById','tenant_id','ts','cpu_usage','memory_usage'],
 PonElement:['PonDeviceKpi::SOURCE','PonDevice::SOURCE','PON_DEVICE_HAS_KPI',
  'id','PonElementById','tenant_id','ts','cpu_usage','mem_usage']
} as const;
function performance(backend:Backend,a:Address,prepare:boolean,display:Display):NavDetail|undefined{
 if(!a.kind||!Object.hasOwn(metrics,a.kind)||!valid(a.tenant))throw Error('Invalid performance scope');
 const [dataset,device,relation,identity,ctor,tenant,time,cpu,memory]=metrics[a.kind as keyof typeof metrics];
 const storage=dataset==='StorageDeviceKpi::SOURCE';
 const reversed=storage||dataset==='PonDeviceKpi::SOURCE';
 const other=storage?metrics[a.kind==='Storage'?'FcSwitch':'Storage']:undefined;
 const owner=device==='NetworkDevice::SOURCE'?'device_tenant_id':'tenant_id';
 const size=12;
 const body=`let k=from(ic::${dataset});let d=from(ic::${device});
   ${other?'let alt=from(ic::'+other[1]+');':''}
   let r=k |> connect(deny_none(ic::${relation}),${reversed?'d,k':'k,d'})
    ${other?'|> connect(allow_none(ic::'+other[2]+'),alt,k)':''}
    |> project({id:d.${identity},org:k.${tenant},owner:d.${owner},${other?'other:alt.tenant_id,':''}at:k.${time},cpu:k.${cpu},mem:k.${memory}});
   r |> filter(r.id == ic::${ctor}(${quote(a.id)}))
    |> filter(${storage?'(r.org == r.owner) |> unwrap_or(False)':`r.org == ic::TenantId(${quote(a.tenant)})`})
    ${other?'|> filter((r.org != r.other) |> unwrap_or(True))':''}
    |> order_by(desc(r.at)) |> top(${size+1})`;
 const result=read(backend,body,['at','cpu','mem'],prepare,display,a.offset);
 if(!result)return;
 const {rows,shown}=result;
 if(a.offset&&!rows.length||rows.some(r=>r.org!==a.tenant||r.owner!==a.tenant||r.id!==a.id))throw Error('Performance identity mismatch');
 const fields=shown.slice(0,size).map(([time,cpu,memory])=>({
  label:time,value:'CPU '+(cpu||'—')+' · 内存 '+(memory||'—')
 }));
 if(!fields.length)fields.push({label:'结果',value:'暂无该设备的采样记录'});
 return {title:listTitles.get(a.domain)!,fields,links:pageLinks(a,rows.length,size)};
}

export function inventoryQuery(backend:Backend,a:Address,prepare:boolean,display:Display={}):NavDetail|undefined{
 const {domain,id,offset,tenant,kind,site,tenantInfo,alarms}=a;
 if(!inventoryDomains.includes(domain)||!valid(id)||tenant!==undefined&&!valid(tenant)||
    kind!==undefined&&!resourceKinds.has(kind)||
    offset!==undefined&&(!listTitles.has(domain)||!Number.isSafeInteger(offset)||offset<0||offset%(domain==='device-performance'?12:pageSize)!==0)||
    [site,tenantInfo,alarms].some(v=>v!==undefined&&typeof v!=='boolean')||
    Object.keys(a).some(k=>!['domain','id','kind','tenant','offset','site','tenantInfo','alarms'].includes(k)))
  throw Error('Invalid inventory address');
 if(domain==='device'||domain==='alarm')return record(backend,a,prepare,display);
 if(domain==='site'||domain==='tenant')return organization(backend,a,prepare,display);
 if(domain==='device-performance')return performance(backend,a,prepare,display);
 return list(backend,a,prepare,display);
}
