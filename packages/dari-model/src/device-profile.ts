import {check,present,resolve,type CheckOptions,type ModelCheckPort,type ModelExecutionPort} from '@local/dari-core';

type Integration={checker:ModelCheckPort;executor:ModelExecutionPort;options:CheckOptions};
type InventorySelection={domain:'device';id:string;site?:boolean;tenantInfo?:boolean;alarms?:boolean};
export type ProfileSelection={domain:keyof typeof domains;id:string;tenant:string}|InventorySelection;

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
const resourceKinds=new Map([
 ['NetworkDevice','网络设备'],['Server','服务器'],['Storage','存储设备'],
 ['FcSwitch','FC 交换机'],['PonElement','PON 网元'],['Collaboration','协作设备']
]);
function inventoryProfile(backend:Integration,selection:InventorySelection,prepare:boolean){
 const {id,site,tenantInfo,alarms}=selection;
 if(!label(id)||Object.keys(selection).some(k=>!['domain','id','site','tenantInfo','alarms'].includes(k))||
    [site,tenantInfo,alarms].some(value=>value!==undefined&&typeof value!=='boolean'))
  throw Error('Invalid device address');
 // A DeviceBase address was proved on the visible result page. Its common
 // identity type exists after the per-dataset cast, not on the source rows.
 // Apply the identity filter there, before limiting the checked result.
 const source=`data lookup=query_remote! {
   let d=from_union!(ic::DeviceBase,ic::DeviceBase::ALL);
   ${site?'let s=from(ic::SITE);':''}
   ${tenantInfo?'let t=from(ic::TENANT);':''}
   let rows=d
    ${site?'|> connect(allow_none(ic::DEVICE_BELONGS_TO_SITE),d,s)':''}
    ${tenantInfo?'|> connect(allow_none(ic::DEVICE_BELONGS_TO_TENANT),d,t)':''}
    |> project({id:d.device_id,name:d.name,kind:d.resource_kind,status:d.unified_status,
       ip:d.ip,brand:d.vendor,product:d.model
       ${site?',site:s.site_name':''}${tenantInfo?',org:t.tenant_name':''}});
   rows |> filter(rows.id == ic::DeviceById(${JSON.stringify(id)})) |> order_by(asc(rows.id)) |> top(2)
  };
  answer tree! { Answer [ Table(data=lookup) ] };`;
 const p=check(source,backend.checker,backend.options);
 // The ontology resolves main_device_id through its tenant- and kind-scoped
 // main-device relations, excluding ambiguous serials. Do not compare MEDN,
 // a display name or any identifier supplied by the browser.
 const current=alarms?check(`data latest=query_remote! {
   let a=from(ic::CURRENT_ALARM);
   let events=a |> project({id:a.main_device_id,kind:a.resource_kind,
       alarm:a.alarm_name,at:a.alarm_occur_utc_raw,csn:a.alarm_csn});
   events |> filter((events.id == ${JSON.stringify(id)}) |> unwrap_or(False))
     |> order_by(desc(events.at),desc(events.csn)) |> truncate(3)
  };
  answer tree! { Answer [ Table(data=latest,spec={columns:[$.alarm]}) ] };`,
  backend.checker,backend.options):undefined;
 if(prepare)return;
 const rows=resolve(p,{},{model:backend.executor,contextContractId:backend.options.contextContractId}).values.lookup;
 if(!Array.isArray(rows)||rows.length!==1||rows[0].id!==id)throw Error('No unique device');
 const r=rows[0],fields=p.bindings.get('lookup')!.result!.element.fields!;
 const tag=(key:string)=>{
  const value=r[key]!=null?present(fields[key]).codec?.encode(r[key])??r[key]:undefined;
  return typeof value==='string'?value:'';
 };
 const title=label(r.name),kind=resourceKinds.get(tag('kind'));
 if(!title||!kind)throw Error('Unknown device');
 const pairs=[['类型',kind],['状态',statuses.get(tag('status'))],['IP 地址',r.ip],
  ['所属站点',r.site],['所属租户',r.org],['厂商',r.brand],['型号',r.product]];
 if(current){
  let total=-1;
  const events=resolve(current,{},{model:backend.executor,contextContractId:backend.options.contextContractId,
   onTable:table=>{total=table.total;}}).values.latest;
  const kindField=current.bindings.get('latest')!.result!.element.fields!.kind;
  if(!Array.isArray(events)||!Number.isSafeInteger(total)||total<0||events.length!==Math.min(total,3)||
     events.some(event=>event.id!==id||event.kind==null||present(kindField).codec?.encode(event.kind)!==tag('kind')))
   throw Error('Alarm identity mismatch');
  pairs.push(['当前告警总数',String(total)]);
  for(const [i,event] of events.entries())pairs.push(['最近告警 '+(i+1),label(event.alarm)??'未命名']);
 }
 return {title,fields:pairs.flatMap(([key,value])=>label(value)?[{label:key,value:label(value)!}]:[])};
}
export function profileQuery(backend:Integration,selection:ProfileSelection,prepare:boolean){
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
