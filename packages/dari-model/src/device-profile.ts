import {check,present,resolve,type CheckOptions,type ModelCheckPort,type ModelExecutionPort,type TablePreview} from '@local/dari-core';

type Integration={checker:ModelCheckPort;executor:ModelExecutionPort;options:CheckOptions};
type InventorySelection={domain:'device';id:string;site?:boolean;tenantInfo?:boolean;alarms?:boolean};
type AlarmSelection={domain:'alarm';id:string};
type ProfileDisplay={locale?:'zh-CN'|'en-US';context?:unknown;clientTimeZoneStatus?:unknown};
export type ProfileSelection={domain:keyof typeof domains;id:string;tenant:string}|InventorySelection|AlarmSelection;

// Each address comes from an authenticated detail result. Storage samples can
// belong to either a storage array or a fibre channel switch.
const kinds={
 NETWORK_DEVICE:['device_id','NetworkDeviceById','device_name','device_manufacturer','product_name','网络设备'],
 STORAGE_DEVICE:['storage_device_id','StorageById','name','manufacturer','product_model','存储设备'],
 FC_SWITCH:['id','FcSwitchById','name','manufacturer','product_model','光纤交换机'],
 SERVER_DEVICE:['id','ServerById','name','server_manufacturer','product_name','服务器'],
 PON_DEVICE:['pon_id','PonElementById','pon_name','manufacturer','product_name','PON 网元']
} as const;
const domains={
 network:['NETWORK_DEVICE'],storage:['STORAGE_DEVICE','FC_SWITCH'],
 server:['SERVER_DEVICE'],pon:['PON_DEVICE']
} as const;
const ponClasses=new Map([['Onu','ONU'],['Olt','OLT'],['Spl','分光器']]);
const statuses=new Map([['Normal','正常'],['Offline','离线'],['Alarm','告警'],['Unregistered','未上线']]);
function label(x:unknown){
 return typeof x==='string'&&x.trim()&&x.length<=512?x.trim():undefined;
}
export const resourceKinds=new Map([
 ['NetworkDevice','网络设备'],['Server','服务器'],['Storage','存储设备'],
 ['FcSwitch','FC 交换机'],['PonElement','PON 网元'],['Collaboration','协作设备']
]);
// Related IDs are consumed by the host while it mints session-bound actions.
// They must not become visible fields in the original read-only profile.
export type RelatedIdentity={
 sourceField?:number;recent?:string[];
 kind?:string;device?:string;tenant?:string;tenantName?:string;site?:string;siteName?:string;siteTenant?:string;splitter?:boolean
};
type Collect=(identity:RelatedIdentity)=>void;
type DeviceScope={kind?:string;tenant?:string};
export function alarmScope({tenant,kind}:DeviceScope,row:'r'|'events'){
 if(kind!==undefined&&!resourceKinds.has(kind))throw Error('Invalid alarm scope');
 return {
  nodes:tenant?'let t=from(ic::TENANT);':'',
  join:tenant?`|> connect(deny_none(ic::ALARM_BELONGS_TO_TENANT),a,t)
     |> filter(t.tenant_id == ic::TenantById(${JSON.stringify(tenant)}))`:'',
  filter:kind?`|> filter((${row}.kind == ic::ResourceKind::${kind}) |> unwrap_or(False))`:''
 };
}
export function inventoryProfile(backend:Integration,selection:InventorySelection,prepare:boolean,collect?:Collect,scope:DeviceScope={}){
 const {id,site,tenantInfo,alarms}=selection;
 if(!label(id)||scope.kind!==undefined&&!resourceKinds.has(scope.kind)||
    Object.keys(selection).some(k=>!['domain','id','site','tenantInfo','alarms'].includes(k))||
    [site,tenantInfo,alarms].some(value=>value!==undefined&&typeof value!=='boolean'))
  throw Error('Invalid device address');
 // A DeviceBase address was proved on the visible result page. Its common
 // identity type exists after the per-dataset cast, not on the source rows.
 // Apply the identity filter there, before limiting the checked result.
 const withSite=collect?site!==false:site,withTenant=!!collect||tenantInfo;
 const related=`${withSite?',site:s.site_name':''}${withTenant?',org:t.tenant_name':''}
       ${collect&&withSite?',sid:s.site_id,site_tenant:s.tenant_id':''}${collect?',tid:t.tenant_id':''}`;
 const source=`data lookup=query_remote! {
   let d=from_union!(ic::DeviceBase,ic::DeviceBase::ALL);
   ${withSite?'let s=from(ic::SITE);':''}
   ${withTenant?'let t=from(ic::TENANT);':''}
   let rows=d
    ${scope.kind?'|> filter(d.resource_kind == ic::ResourceKind::'+scope.kind+')':''}
    ${withSite?'|> connect(allow_none(ic::DEVICE_BELONGS_TO_SITE),d,s)':''}
    ${withTenant?'|> connect(allow_none(ic::DEVICE_BELONGS_TO_TENANT),d,t)':''}
    |> project({id:d.device_id,name:d.name,kind:d.resource_kind,status:d.unified_status,
       ip:d.ip,brand:d.vendor,product:d.model${related}});
   rows |> filter(rows.id == ic::DeviceById(${JSON.stringify(id)})) |> order_by(asc(rows.id)) |> top(2)
  };
  answer tree! { Answer [ Table(data=lookup) ] };`;
 const p=check(source,backend.checker,backend.options);
 // Current alarms can also resolve to a passive splitter. The inventory
 // union includes OLTs and ONUs only, so check this separate typed address.
 const splitter=check(`data lookup=query_remote! {
   let d=from(ic::PON_DEVICE);
   ${withSite?'let s=from(ic::SITE);':''}
   ${withTenant?'let t=from(ic::TENANT);':''}
   let rows=d
    |> filter(d.pon_id == ic::PonElementById(${JSON.stringify(id)}))
    ${withSite?'|> connect(allow_none(ic::PON_DEVICE_BELONGS_TO_SITE),d,s)':''}
    ${withTenant?'|> connect(allow_none(ic::PON_DEVICE_BELONGS_TO_TENANT),d,t)':''}
    |> project({id:d.pon_id,name:d.pon_name,role:d.pon_class,status:d.unified_status,
       ip:d.ip_address,brand:d.manufacturer,product:d.product_name${related}});
   rows |> order_by(asc(rows.id)) |> top(2)
  };
  answer tree! { Answer [ Table(data=lookup) ] };`,backend.checker,backend.options);
 // The ontology resolves main_device_id through its tenant- and kind-scoped
 // main-device relations, excluding ambiguous serials. Do not compare MEDN,
 // a display name or any identifier supplied by the browser.
 const scoped=alarmScope(scope,'events');
 const current=alarms?check(`data latest=query_remote! {
   let a=from(ic::CURRENT_ALARM);${scoped.nodes}
   let events=a ${scoped.join} |> project({id:a.main_device_id,kind:a.resource_kind,
       alarm:a.alarm_name,at:a.alarm_occur_utc_raw,csn:a.alarm_csn});
   events |> filter((events.id == ${JSON.stringify(id)}) |> unwrap_or(False)) ${scoped.filter}
     |> order_by(desc(events.at),desc(events.csn)) |> truncate(3)
  };
  answer tree! { Answer [ Table(data=latest,spec={columns:[$.alarm]}) ] };`,
  backend.checker,backend.options):undefined;
 if(prepare)return;
 const load=(program:typeof p)=>resolve(program,{},{model:backend.executor,contextContractId:backend.options.contextContractId}).values.lookup;
 let program=p,rows=load(p);
 if(Array.isArray(rows)&&rows.length===0&&(!scope.kind||scope.kind==='PonElement')){program=splitter;rows=load(splitter);}
 if(!Array.isArray(rows)||rows.length!==1||rows[0].id!==id)throw Error('No unique device');
 const r=rows[0],fields=program.bindings.get('lookup')!.result!.element.fields!;
 const tag=(key:string)=>{
  const value=r[key]!=null?present(fields[key]).codec?.encode(r[key])??r[key]:undefined;
  return typeof value==='string'?value:'';
 };
 if(program===splitter&&tag('role')!=='Spl')throw Error('No unique device');
 const kindTag=program===splitter?'PonElement':tag('kind');
 const title=label(r.name)??(collect?'未命名设备':undefined),kind=program===splitter?'PON 分光器':resourceKinds.get(kindTag);
 if(!title||!kind)throw Error('Unknown device');
 collect?.({kind:kindTag,tenant:r.tid,tenantName:r.org,site:r.sid,siteName:r.site,siteTenant:r.site_tenant,splitter:program===splitter});
 const showSite=site&&(!collect||!r.tid||r.tid===r.site_tenant);
 const pairs=[['类型',kind],['状态',statuses.get(tag('status'))],['IP 地址',r.ip],
  ['所属站点',showSite?r.site:undefined],['所属租户',tenantInfo?r.org:undefined],['厂商',r.brand],['型号',r.product]];
 if(current){
  let total=-1;
  const events=resolve(current,{},{model:backend.executor,contextContractId:backend.options.contextContractId,
   onTable:table=>{total=table.total;}}).values.latest;
  const kindField=current.bindings.get('latest')!.result!.element.fields!.kind;
  if(!Array.isArray(events)||!Number.isSafeInteger(total)||total<0||events.length!==Math.min(total,3)||
     events.some(event=>event.id!==id||event.kind==null||present(kindField).codec?.encode(event.kind)!==kindTag))
   throw Error('Alarm identity mismatch');
  collect?.({recent:events.map(e=>String(e.csn))});
  pairs.push(['当前告警总数',String(total)]);
  for(const [i,event] of events.entries())pairs.push(['最近告警 '+(i+1),label(event.alarm)??'未命名']);
 }
 return {title,fields:pairs.flatMap(([key,value])=>label(value)?[{label:key,value:label(value)!}]:[])};
}
export function alarmProfile(backend:Integration,selection:AlarmSelection,prepare:boolean,display:ProfileDisplay,collect?:Collect){
 // A repeated alarm name identifies no single occurrence. Recheck the exact
 // CSN carried by the server action and reject missing or duplicate rows.
 const csn=Number(selection.id);
 if(!Number.isSafeInteger(csn)||String(csn)!==selection.id||Object.keys(selection).some(k=>k!=='domain'&&k!=='id'))
  throw Error('Invalid alarm address');
 const source=`data lookup=query_remote! {
   let a=from(ic::CURRENT_ALARM);
   ${collect?'let s=from(ic::SITE); let t=from(ic::TENANT);':''}
   let events=a |> filter(a.alarm_csn == ${csn})
      ${collect?'|> connect(allow_none(ic::ALARM_SITE_REFERENCE),a,s) |> connect(allow_none(ic::ALARM_BELONGS_TO_TENANT),a,t)':''}
      |> project({csn:a.alarm_csn,name:a.alarm_name,severity:a.alarm_severity,
         src:a.alarm_source_name,obj:a.managed_object_name,kind:a.resource_kind,
         ${collect?'device:a.main_device_id,sid:s.site_id,site:s.site_name,site_tenant:s.tenant_id,tid:t.tenant_id,org:t.tenant_name,owner:a.alarm_tenant_id,':''}
         first:to_datetime_utc(a.alarm_occur_utc_raw),latest:to_datetime_utc(a.latest_occur_utc),
         acked:a.acked,cleared:a.alarm_cleared,location:a.location,cause:a.probable_cause});
   events |> order_by(asc(events.csn)) |> top(2)
  };
  answer tree! { Answer [ Table(data=lookup,spec={
   columns:[$.csn,$.severity,$.src,$.obj,$.kind,$.first,$.latest,$.acked,$.cleared,$.location,$.cause]
  }) ] };`;
 const p=check(source,backend.checker,backend.options);
 if(prepare)return;
 // Reuse table presentation so enum labels, nullable times and the viewer's
 // time zone stay consistent with the originating results.
 const {locale,context,clientTimeZoneStatus}=display;
 let preview:TablePreview|undefined;
 const rows=resolve(p,{},{model:backend.executor,contextContractId:backend.options.contextContractId,
  locale,context,clientTimeZoneStatus,onTable:table=>{preview=table.preview;}}).values.lookup;
 if(!Array.isArray(rows)||rows.length!==1||rows[0].csn!==csn||preview?.rows.length!==1)
  throw Error('No unique alarm');
 const title=label(rows[0].name)??(collect?'未命名告警':undefined);
 if(!title)throw Error('Unknown alarm');
 if(collect){
  const r=rows[0],kindField=p.bindings.get('lookup')!.result!.element.fields!.kind;
  const kind=r.kind!=null?present(kindField).codec?.encode(r.kind):undefined;
  collect({device:r.device,kind:typeof kind==='string'?kind:undefined,site:r.sid,siteName:r.site,
   siteTenant:r.site_tenant,tenant:r.owner,tenantName:r.tid===r.owner?r.org:undefined});
 }
 const fallback:Record<string,string>=locale==='en-US'?
  {src:'Alarm source',acked:'Acknowledgment status',cause:'Possible cause'}:
  {src:'告警来源',acked:'确认状态',cause:'可能原因'};
 // CSN and severity precede the source. Missing values are omitted in
 // exactly the same order as in the display below.
 const {headers}=preview;
 if(collect&&label(preview.rows[0][2]))collect({sourceField:preview.rows[0].slice(0,2).filter(label).length});
 const fields=preview.rows[0].flatMap((text,index)=>{
  const key=headers[index].replace(/ [↑↓]$/u,''),value=label(text);
  return value?[{label:fallback[key]??key,value}]:[];
 });
 return {title,fields};
}
export function profileQuery(backend:Integration,selection:ProfileSelection,prepare:boolean,display:ProfileDisplay={}){
 if(selection.domain==='alarm')return alarmProfile(backend,selection,prepare,display);
 if(selection.domain==='device')return inventoryProfile(backend,selection,prepare);
 const {id,tenant,domain}=selection;
 if(!label(id)||!label(tenant)||typeof domain!=='string'||!Object.hasOwn(domains,domain))throw Error('Invalid device address');
 const matches=[];
 for(const dataset of domains[domain]){
  const [key,ctor,name,brand,product,kind]=kinds[dataset];
  const server=dataset==='SERVER_DEVICE';
  const extra=server?'ip:k.ip_address,location:k.location,bios:k.bios_version':
   dataset==='PON_DEVICE'?'ip:k.ip_address,os:k.ne_os_version,role:k.pon_class':'location:k.location,os:k.ne_os_version';
  // SERVER_DEVICE publishes ServerById on its projection. Apply the typed
  // equality to that checked output before limiting duplicate detection.
  const identity=`ic::${ctor}(${JSON.stringify(id)})`;
  // Constant field list, typed literal values and mandatory tenant relation.
  const source=`data lookup=query_remote! {
    let linked=from(ic::${dataset}).as!(k)
      |> connect(deny_none(ic::${server?'SERVER':dataset}_BELONGS_TO_TENANT)).as!(t);
    let details=linked
      ${server?'':`|> filter(k.${key} == ${identity})`}
      |> filter(t.tenant_id == ic::TenantById(${JSON.stringify(tenant)}))
      |> project({id:k.${key},name:k.${name},brand:k.${brand},product:k.${product},
                   ${extra},version:k.version,status:k.unified_status,
                   org_id:t.tenant_id,org:t.tenant_name});
    details ${server?`|> filter(details.id == ${identity})`:''} |> order_by(asc(details.id)) |> top(2)
   };
   answer tree! { Answer [ Table(data=lookup) ] };`;
  const p=check(source,backend.checker,backend.options);
  if(prepare)continue;
  const rows=resolve(p,{},{model:backend.executor,contextContractId:backend.options.contextContractId}).values.lookup;
  if(!Array.isArray(rows)||rows.length>1)throw Error('Ambiguous device');
  if(!rows.length)continue;
  const r=rows[0];
  if(r.id!==id||r.org_id!==tenant)throw Error('Device identity mismatch');
  const fields=p.bindings.get('lookup')!.result!.element.fields!;
  const status=r.status!=null?present(fields.status).codec?.encode(r.status):undefined;
  const role=r.role!=null?present(fields.role).codec?.encode(r.role):undefined;
  const pairs=[['类型',kind],['设备编号',id],['状态',typeof status==='string'?statuses.get(status):undefined],
   ['设备分类',typeof role==='string'?ponClasses.get(role):undefined],['IP 地址',r.ip],
   ['所属租户',r.org],['厂商',r.brand],['型号',r.product],['位置',r.location],['版本',r.version],['BIOS 版本',r.bios]];
  if(label(r.version)!==label(r.os))pairs.push(['系统版本',r.os]);
  matches.push({title:label(r.name)??id,fields:pairs.flatMap(([key,value])=>label(value)?[{label:key,value:label(value)!}]:[])});
 }
 if(prepare)return;
 if(matches.length!==1)throw Error('No unique device');
 return matches[0];
}
