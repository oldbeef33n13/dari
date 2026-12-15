import {check,resolve,type TablePreview} from '@local/dari-core';
import {parts} from './entity-catalog.ts';
import type {Address,Backend,Display,NavDetail,NavLink} from './navigation-types.ts';

// All symbols come from the IC catalog. A click supplies only a previously
// checked identity. No browser field, label or relation enters the query.
type Entity={data:string;key:string;ctor:string;name:string;type:string;fields?:Record<string,string>};
const entities:Record<string,Entity>={
 NetworkDevice:{data:'NetworkDevice::SOURCE',key:'id',ctor:'NetworkDeviceById',name:'device_name',type:'网络设备'},
 Server:{data:'ServerDevice::SOURCE',key:'id',ctor:'ServerById',name:'name',type:'服务器'},
 Storage:{data:'StorageDevice::SOURCE',key:'id',ctor:'StorageById',name:'name',type:'存储设备'},
 FcSwitch:{data:'FcSwitch::SOURCE',key:'id',ctor:'FcSwitchById',name:'name',type:'FC 交换机'},
 PonElement:{data:'PonDevice::SOURCE',key:'id',ctor:'PonElementById',name:'pon_name',type:'PON 网元'},
 terminal:{data:'TerminalDevice::SOURCE',key:'res_id',ctor:'TerminalById',name:'name',type:'终端',
  fields:{status:'运行状态',ip:'IP 地址',ipv6:'IPv6 地址',mac:'MAC 地址',os_name:'操作系统',vendor:'厂商',model:'型号',
   serial_number:'序列号',access_if_name:'接入接口',access_resolution:'接入状态',vlan_id:'VLAN ID'}},
 port:{data:'NetworkPort::SOURCE',key:'port_id',ctor:'PortById',name:'port_name',type:'网络端口',
  fields:{port_index:'端口序号',port_oper_status:'运行状态',admin_state:'管理状态',port_occupancy:'占用情况',
   port_interface_type:'接口类型',ip_address:'IP 地址',if_phys_address:'物理地址',bandwidth:'带宽',duplex_mode:'双工模式',alias:'端口描述'}},
 link:{data:'PhysicalLink::SOURCE',key:'physical_link_id',ctor:'PhysicalLinkById',name:'physical_link_name',type:'物理链路',
  fields:{physical_link_status:'链路状态',physical_link_type:'链路类型',physical_link_direction:'方向',speed:'速率',
   physical_link_a_ne_name:'A 端设备',a_port_name:'A 端端口',physical_link_a_ne_ip:'A 端 IP',
   physical_link_z_ne_name:'Z 端设备',z_port_name:'Z 端端口',z_ne_ip:'Z 端 IP'}},
 frame:{data:'NetworkFrame::SOURCE',key:'frame_dn',ctor:'FrameByDn',name:'frame_name',type:'机框',
  fields:{unified_running_status:'运行状态',admin_state:'管理状态',manufacturer:'厂商',soft_version:'软件版本',remark:'备注'}},
 slot:{data:'NetworkSlot::SOURCE',key:'slot_id',ctor:'NetworkSlotById',name:'slot_name',type:'板卡',
  fields:{unified_health_status:'健康状态',admin_status:'管理状态',manufacturer:'厂商',product_name:'产品名称',
   product_model:'型号',function_type:'功能类型',slot_is_daughter_card:'子卡',soft_version:'软件版本',hard_version:'硬件版本',sn:'序列号'}},
 optical:{data:'NetworkOpticalModule::SOURCE',key:'network_optical_module_id',ctor:'NetworkOpticalModuleById',name:'if_name',type:'网络光模块',
  fields:{vendor_name:'厂商',vendor_pn:'部件号',vendor_sn:'序列号',version:'版本'}},
 serverOptical:{data:'ServerOpticalModule::SOURCE',key:'id',ctor:'ServerOpticalModuleById',name:'if_name',type:'服务器光模块',
  fields:{vendor_name:'厂商',serial_number:'序列号',part_number:'部件号',trans_type:'模块类型',channel_num:'通道数',
   oper_status:'运行状态',admin_status:'管理状态'}},
 serverPort:{data:'ServerPort::SOURCE',key:'id',ctor:'ServerPortById',name:'name',type:'服务器端口',
  fields:{port_type:'端口类型',link_status:'链路状态',mac_address:'MAC 地址'}},
 storagePort:{data:'StoragePort::SOURCE',key:'id',ctor:'StoragePortById',name:'name',type:'存储端口',
  fields:{port_type:'端口类型',health_status:'健康状态',running_status:'运行状态',connect_status:'连接状态',location:'位置',
   ip_address:'IP 地址',mac:'MAC 地址',speed:'速率',max_speed:'最高速率',wwn:'WWN'}},
};

type Edge=[from:string,to:string,relation:string,label:string];
const lists:Record<string,Edge>={
 ports:['NetworkDevice','port','PORT_BELONGS_TO_NETWORK_DEVICE','网络端口'],
 networkLinks:['NetworkDevice','link','PHYSICAL_LINK_ATTACHED_DEVICE','物理链路'],
 frames:['NetworkDevice','frame','FRAME_BELONGS_TO_NETWORK_DEVICE','机框'],
 slots:['NetworkDevice','slot','NETWORK_DEVICE_HAS_NETWORK_SLOT','板卡'],
 optics:['NetworkDevice','optical','NETWORK_DEVICE_HAS_NETWORK_OPTICAL_MODULE','光模块'],
 serverPorts:['Server','serverPort','SERVER_DEVICE_HAS_SERVER_PORT','服务器端口'],
 serverOptics:['Server','serverOptical','SERVER_DEVICE_HAS_SERVER_OPTICAL_MODULE','光模块'],
 serverLinks:['Server','link','PHYSICAL_LINK_ATTACHED_SERVER','物理链路'],
 storagePorts:['Storage','storagePort','STORAGE_DEVICE_HAS_STORAGE_PORT','存储端口'],
 storageLinks:['Storage','link','STORAGE_DEVICE_ATTACHED_LINK','物理链路'],
 fcPorts:['FcSwitch','storagePort','FC_SWITCH_HAS_STORAGE_PORT','端口'],
 fcLinks:['FcSwitch','link','FC_SWITCH_ATTACHED_LINK','物理链路'],
 ponLinks:['PonElement','link','PON_DEVICE_ATTACHED_LINK','物理链路'],
 networkTerminals:['NetworkDevice','terminal','TERMINAL_DEVICE_ACCESSED_THROUGH_NETWORK_DEVICE','接入终端'],
 ponTerminals:['PonElement','terminal','TERMINAL_DEVICE_ACCESSED_THROUGH_PON_DEVICE','接入终端'],
 frameSlots:['frame','slot','NETWORK_FRAME_HAS_NETWORK_SLOT','板卡'],
 portLinks:['port','link','NETWORK_PORT_ATTACHED_LINK','相连链路'],
};
const single:Edge[]=[
 ['terminal','NetworkDevice',lists.networkTerminals[2],'接入设备'],
 ['terminal','PonElement',lists.ponTerminals[2],'接入设备'],
 ['port','NetworkDevice',lists.ports[2],'所属设备'],
 ['port','optical','NETWORK_PORT_HAS_NETWORK_OPTICAL_MODULE','光模块'],
 ['optical','port','NETWORK_PORT_HAS_NETWORK_OPTICAL_MODULE','所属端口'],
 ['optical','NetworkDevice',lists.optics[2],'所属设备'],
 ['slot','frame',lists.frameSlots[2],'所属机框'],
 ['slot','NetworkDevice',lists.slots[2],'所属设备'],
 ['frame','NetworkDevice',lists.frames[2],'所属设备'],
 ['serverPort','Server',lists.serverPorts[2],'所属设备'],
 ['serverOptical','Server',lists.serverOptics[2],'所属设备'],
 ['storagePort','Storage',lists.storagePorts[2],'所属设备'],
 ['storagePort','FcSwitch',lists.fcPorts[2],'所属设备']
];
const attributeLabels:Record<string,string>={
 slot_id:'槽位',server_fan_health:'健康状态',server_fan_manufacturer:'厂商',sn:'序列号',
 server_psu_health:'健康状态',server_psu_manufacturer:'厂商',product_model:'产品型号',rated_power:'额定功率',
 server_memory_health:'健康状态',capacity:'容量',frequency:'频率',manufacturer:'厂商',model:'型号',
 server_disk_health:'健康状态',interface_type:'接口类型',media_type:'介质类型',server_network_adapter_health:'健康状态',
 card_manufacturer:'厂商',card_model:'网卡型号',position:'位置',driver_version:'驱动版本',oper_status:'运行状态',
 admin_status:'管理状态',health_status:'健康状态',running_status:'运行状态',location:'位置',firmware_ver:'固件版本',
 unified_running_status:'运行状态',temperature:'温度',role:'角色',unified_health_status:'健康状态',slot:'槽位',
 run_level:'运行级别',disk_type:'磁盘类型',slot_number:'槽位号',total_capacity:'总容量',vendor:'厂商'
};
for(const part of parts){
 const relation=part.relation.slice(4);
 lists[part.domain+'List']=[part.parent,part.domain,relation,part.title];
 single.push([part.domain,part.parent,relation,'所属设备']);
}
function entity(backend:Backend,domain:string):Entity{
 if(Object.hasOwn(entities,domain))return entities[domain];
 const part=parts.find(p=>p.domain===domain);
 if(!part)throw Error('Unknown component');
 const source=backend.checker.datasets[part.dataset];
 const key=source?.identityKeys?.length===1?source.identityKeys[0]:undefined;
 const type=key&&source.members[key]?.type;
 const ctor=type&&type.kind==='nominal'?type.displayName:undefined;
 if(!key||!ctor||!/^ic::[A-Za-z0-9_]+ById$/.test(ctor))throw Error('Missing component identity');
 return {data:part.dataset.slice(4),key,ctor:ctor.slice(4),name:part.name,type:part.title,
  fields:Object.fromEntries(part.attributes.map(k=>[k,attributeLabels[k]]))};
}
const pageSize=25;
const listDomain='topologyList';
export const topologyDomains=[...Object.keys(entities).filter(k=>entities[k].fields),...parts.map(p=>p.domain),listDomain];

function text(raw:unknown){
 return typeof raw==='string'&&raw.trim()&&raw.length<=512?raw.trim():undefined;
}
function listAddress(id:string,kind:string,offset=0):Address{
 return {domain:listDomain,id,kind,offset};
}
export function deviceTopologyLinks(id:string,kind:string):NavLink[]{
 return Object.entries(lists).flatMap(([key,[from,,,label]])=>from===kind?
  [{group:'部件与链路',label,target:listAddress(id,key)}]:[]);
}

function query(backend:Backend,prepare:boolean,display:Display,body:string,columns=['id'],offset=0){
 const source=`data rows=query_remote! { ${body} };
 answer tree! { Answer [ Table(data=rows,spec={columns:[${columns.map(k=>'$.'+k).join(',')}]}) ] };`;
 const p=check(source,backend.checker,backend.options);
 if(prepare)return;
 const {executor,readOffset}=backend;
 if(offset&&!readOffset)throw Error('Paging unavailable');
 const model=offset?{...executor,execute:(plan:unknown,params:unknown[])=>readOffset!(plan,params,offset)}:executor;
 let preview:TablePreview|undefined;
 const rows=resolve(p,{},{...display,model,contextContractId:backend.options.contextContractId,
  onTable:table=>{preview=table.preview;}}).values.rows;
 if(!Array.isArray(rows)||!preview||preview.rows.length!==rows.length)throw Error('Invalid topology result');
 return {rows,preview};
}

function detail(backend:Backend,selection:Address,prepare:boolean,display:Display,fieldIndices:Map<string,number>):NavDetail|undefined{
 const {id,domain}=selection,e=entity(backend,domain),labels=e.fields!;
 const columns=Object.keys(labels);
 const result=query(backend,prepare,display,`
  let t=from(ic::${e.data});
  let items=t |> project({id:t.${e.key},name:t.${e.name},${columns.map(k=>k+':t.'+k).join(',')}});
  items |> filter(items.id == ic::${e.ctor}(${JSON.stringify(id)}))
    |> order_by(asc(items.id)) |> top(2)`,columns);
 if(!result)return;
 const {rows,preview}=result;
 if(rows.length!==1||rows[0].id!==id)throw Error('No unique topology object');
 const title=text(rows[0].name)??text(rows[0].ip)??text(rows[0].mac)??text(rows[0].vendor_sn)??text(rows[0].serial_number)??e.type;
 const fields=[{label:'类型',value:e.type}];
 for(const [i,field] of columns.entries()){
  const value=text(preview.rows[0][i]);
  if(value){
   fieldIndices.set(field,fields.length);
   fields.push({label:display.locale==='en-US'?preview.headers[i]:labels[field]??preview.headers[i],value});
  }
 }
 return {title,fields};
}

// Project the typed owner key before filtering. Some owners only publish
// equality on the projected key. Both parts of an optical port reference
// and the choice of A/Z end are determined by the model's relation.
function related(backend:Backend,id:string,edge:Edge,prepare:boolean,display:Display,page?:Address):NavLink[]{
 const [from,to,relation,group]=edge,owner=entity(backend,from),target=entity(backend,to);
 const extra=to==='link'?',a:peer.physical_link_a_ne_name,z:peer.physical_link_z_ne_name':
  to==='optical'?',serial:peer.vendor_sn':to==='serverOptical'?',serial:peer.serial_number':
  to==='terminal'?',ip:peer.ip,mac:peer.mac':'';
 const result=query(backend,prepare,display,`
  let src=from(ic::${owner.data}).as!(base);
  let items=src |> connect(deny_none(ic::${relation})).as!(peer)
   |> project({owner:base.${owner.key},id:peer.${target.key},name:peer.${target.name}${extra}});
  items |> filter(items.owner == ic::${owner.ctor}(${JSON.stringify(id)}))
    |> order_by(asc(items.name),asc(items.id)) |> top(${page?pageSize+1:2})`,['name'],page?.offset);
 if(!result)return [];
 if(!page&&result.rows.length!==1)return [];
 const links:NavLink[]=[];
 for(const r of result.rows.slice(0,pageSize)){
  if(r.owner!==id||!text(r.id))throw Error('Unverified relation');
  const title=text(r.name)??text(r.ip)??text(r.mac)??text(r.serial)??target.type;
  const ends=to==='link'?[text(r.a),text(r.z)].filter(Boolean).join(' ↔ '):undefined;
  const label=ends?title+' · '+ends:title;
  links.push({label:label.slice(0,512),group,target:target.fields?{domain:to,id:r.id}:{domain:'device',id:r.id,kind:to}});
 }
 if(page&&result.rows.length>pageSize&&backend.readOffset)
  links.push({label:'下一页',group,target:listAddress(id,page.kind!,(page.offset??0)+pageSize)});
 return links;
}

// A link endpoint can reference several device classes. Check each published
// relation in a single lookup. A missing or ambiguous endpoint stays text.
function endpoint(backend:Backend,id:string,side:'A'|'Z',prepare:boolean,display:Display):NavLink[]{
 const result=query(backend,prepare,display,`
  let l=from(ic::PhysicalLink::SOURCE);
  let n=from(ic::NetworkDevice::SOURCE);
  let f=from(ic::FcSwitch::SOURCE);
  let s=from(ic::ServerDevice::SOURCE);
  let p=from(ic::PonDevice::SOURCE);
  let d=from(ic::StorageDevice::SOURCE);
  let t=from(ic::NetworkPort::SOURCE);
  let items=l |> filter(l.physical_link_id == ic::PhysicalLinkById(${JSON.stringify(id)}))
   |> connect(allow_none(ic::PHYSICAL_LINK_${side}_DEVICE),l,n)
   |> connect(allow_none(ic::FC_SWITCH_AT_LINK_${side}_END),f,l)
   |> connect(allow_none(ic::SERVER_DEVICE_AT_LINK_${side}_END),s,l)
   |> connect(allow_none(ic::PON_DEVICE_AT_LINK_${side}_END),p,l)
   |> connect(allow_none(ic::STORAGE_DEVICE_AT_LINK_${side}_END),d,l)
   |> connect(allow_none(ic::NETWORK_PORT_AT_LINK_${side}_END),t,l)
   |> project({id:l.physical_link_id,net:n.id,netName:n.device_name,fc:f.id,fcName:f.name,
     server:s.id,serverName:s.name,pon:p.id,ponName:p.pon_name,storage:d.id,
     storageName:d.name,port:t.port_id,portName:t.port_name,parent:t.ref_parent_ne});
  items |> order_by(asc(items.id)) |> top(2)`);
 if(!result||result.rows.length!==1)return [];
 const r=result.rows[0];
 if(r.id!==id)throw Error('Unverified link');
 const kinds:Record<string,string>={net:'NetworkDevice',fc:'FcSwitch',server:'Server',pon:'PonElement',storage:'Storage'};
 const deviceKeys=Object.keys(kinds).filter(k=>text(r[k]));
 const links:NavLink[]=[];
 if(deviceKeys.length===1){
  const key=deviceKeys[0],label=text(r[key+'Name']);
  if(label)links.push({label,group:side+' 端设备',target:{domain:'device',id:r[key],kind:kinds[key]}});
 }
 if(text(r.port)&&text(r.portName)&&text(r.parent)&&r.parent===r.net&&deviceKeys.length===1)
  links.push({label:r.portName,group:side+' 端端口',target:{domain:'port',id:r.port}});
 return links;
}

export function topologyQuery(backend:Backend,selection:Address,prepare:boolean,display:Display={}):NavDetail|undefined{
 const {id,domain,kind,offset=0}=selection;
 if(!text(id)||!topologyDomains.includes(domain))throw Error('Invalid topology address');
 if(domain===listDomain){
  if(!kind||!Object.hasOwn(lists,kind)||!Number.isSafeInteger(offset)||offset<0||offset%pageSize||
     Object.keys(selection).some(k=>!['domain','id','kind','offset'].includes(k)))throw Error('Invalid topology page');
  const edge=lists[kind],links=related(backend,id,edge,prepare,display,selection);
  if(prepare)return;
  const count=links.filter(l=>l.target.domain!==listDomain).length;
  return {title:edge[3],fields:[{label:'当前范围',value:count?'第 '+(offset+1)+'–'+(offset+count)+' 条':'暂无关联记录'}],links};
 }
 if(Object.keys(selection).some(k=>!['domain','id'].includes(k)))throw Error('Invalid topology address');
 const indices=new Map<string,number>();
 const record=detail(backend,selection,prepare,display,indices);
 const links=single.filter(([from])=>from===domain).flatMap(edge=>related(backend,id,edge,prepare,display));
 if(domain==='link')for(const side of ['A','Z'] as const){
  for(const entry of endpoint(backend,id,side,prepare,display)){
   const member=entry.target.domain==='port'?(side==='A'?'a_port_name':'z_port_name'):
    (side==='A'?'physical_link_a_ne_name':'physical_link_z_ne_name');
   const index=indices.get(member);
   if(index!==undefined&&record?.fields[index]?.value===entry.label)entry.fieldIndex=index;
   links.push(entry);
  }
 }
 for(const [key,edge] of Object.entries(lists)){
  if(edge[0]===domain)links.push(...related(backend,id,edge,prepare,display,listAddress(id,key)));
 }
 if(record)return {...record,links};
}
