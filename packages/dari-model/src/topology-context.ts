import type {DatabaseSync, SQLOutputValue} from 'node:sqlite';

export function portIndexFromMoi(moi:unknown){
 return typeof moi==='string'?moi.trim().match(/^Port\s+ID\s*=\s*(\d{1,20})$/i)?.[1]:undefined;
}

// Only the host chooses a database and converts a verified profile address (or
// an explicitly supplied alarm CSN) to a target. No browser-supplied query,
// label, tenant switch or inferred relationship is accepted here.
export type TopologyTarget={
 domain:'alarm'|'device'|'port'|'link';
 id:string; tenant?:string; kind?:string;
};
type Named={id:string;name:string};
type Port=Named&{index?:string};
type Side='A'|'Z';
type Endpoint={device:Named;port:Port};
type Link=Named&{status:number|null};
type Connection=Link&{localSide:Side;peer:Named;peerPort:Port};
export type TopologyContext={
 status:'resolved'|'not_found'|'ambiguous'|'unsupported';
 note:string;
 tenant?:string;
 alarm?:Named&{moi?:string;portIndex?:string};
 device?:Named;
 port?:Port;
 ports?:Port[];
 link?:Link;
 endpoints?:Record<Side,Endpoint>;
 links?:Connection[];
 multiplePeers?:boolean;
 truncated?:boolean;
 dari:Partial<Record<'alarm'|'device'|'port'|'links',string>>;
};

type Row=Record<string,SQLOutputValue>;
const text=(value:unknown):value is string=>typeof value==='string'&&!!value.trim()&&
 value.length<=256&&!/[\u0000-\u001f\u007f]/u.test(value);
const missing=():TopologyContext=>({status:'not_found',note:'没有唯一且归属可核对的记录。请核对对象和租户。',dari:{}});
const unsupported=():TopologyContext=>({status:'unsupported',note:'此对象不适用网络设备端口定位。请按原模型查询。',dari:{}});
const tables={
 device:'SELECT id,name,tenantId FROM EntNetworkElementView',
 port:'SELECT id,name,tenantId,refParentNE,portIndex FROM EnterpriseNetworkLTP',
 link:'SELECT id,name,tenantId,linkStatus,aNeResId,zNeResId,aPortDn,zPortDn FROM EnterprisePhysicalLink'
};

// Batch-check each key before emitting it as a typed ID. IDs in the IC
// ontology are global within a dataset; a key reused across tenants cannot
// be used safely in the ID-only predicates below, even with a known owner.
function rowsById(db:DatabaseSync,table:keyof typeof tables,ids:string[],tenant?:string){
 const keys=[...new Set(ids.filter(text))],result=new Map<string,Row>();
 if(!keys.length)return result;
 const rows=db.prepare(tables[table]+' WHERE id IN ('+keys.map(()=>'?').join(',')+') ORDER BY id LIMIT ?').all(...keys,keys.length+1);
 if(rows.length>keys.length)return result;
 const seen=new Set<string>();
 for(const r of rows){
  if(!text(r.id))continue;
  if(seen.has(r.id)){result.delete(r.id);continue;}
  seen.add(r.id);
  if(text(r.tenantId)&&(tenant===undefined||r.tenantId===tenant)&&text(r.name))result.set(r.id,r);
 }
 return result;
}
const named=(r:Row):Named=>({id:r.id as string,name:r.name as string});
const portOf=(r:Row):Port=>({...named(r),...(text(r.portIndex)?{index:r.portIndex}:{})});
const linkOf=(r:Row):Link=>({...named(r),status:typeof r.linkStatus==='number'?r.linkStatus:null});

// Generate hints from the verified keys only. They are ordinary DARI
// bindings; users' answers still go through the regular checker and executor.
function hints(context:TopologyContext){
 const {dari,alarm,device,port,link,links}=context;
 if(alarm)dari.alarm=`data ctx_alarm=query_remote! {
 let a=from(ic::CURRENT_ALARM);
 let rows=a |> filter(a.alarm_csn == ${alarm.id}) |> project({csn:a.alarm_csn,alarm:a.alarm_name,device:a.alarm_source_name,moi:a.moi});
 rows |> order_by(asc(rows.csn)) |> top(1)
};`;
 if(device)dari.device=`data ctx_device=query_remote! {
 let d=from(ic::NETWORK_DEVICE);
 let rows=d |> filter(d.id == ic::NetworkDeviceById(${JSON.stringify(device.id)})) |> project({id:d.id,device:d.device_name});
 rows |> order_by(asc(rows.id)) |> top(1)
};`;
 if(port)dari.port=`data ctx_port=query_remote! {
 let p=from(ic::NETWORK_PORT);
 let rows=p |> filter(p.port_id == ic::PortById(${JSON.stringify(port.id)})) |> project({id:p.port_id,port:p.port_name,port_index:p.port_index});
 rows |> order_by(asc(rows.id)) |> top(1)
};`;
 const verified=link?[link]:links;
 if(verified?.length){
  // Compare link identities, never labels: endpoints often have identical
  // names. A direct link selection has no local end, so show both ends.
  const ids=(items:Link[])=>items.map(item=>'ic::PhysicalLinkById('+JSON.stringify(item.id)+')').join(',');
  const localA=links?.filter(item=>item.localSide==='A');
  const peer=(a:string,z:string)=>!localA?.length?a:localA.length===verified.length?z:
   `case_when(l.physical_link_id in [${ids(localA)}],${z},${a})`;
  const endpoints=link?'a_device:l.physical_link_a_ne_name,a_port:l.a_port_name,z_device:l.physical_link_z_ne_name,z_port:l.physical_link_z_port_name':
   `peer_device:${peer('l.physical_link_a_ne_name','l.physical_link_z_ne_name')},peer_port:${peer('l.a_port_name','l.physical_link_z_port_name')}`;
  dari.links=`data ctx_links=query_remote! {
 let l=from(ic::PHYSICAL_LINK);
 let rows=l |> filter(l.physical_link_id in [${ids(verified)}])
   |> project({id:l.physical_link_id,link:l.physical_link_name,status:l.physical_link_status,${endpoints}});
 rows |> order_by(asc(rows.id)) |> top(${verified.length})
};`;
 }
 return context;
}

function endpoints(db:DatabaseSync,tenant:string,links:Row[]){
 const ids=(a:string,z:string)=>links.flatMap(r=>[r[a],r[z]].filter(text));
 const devices=rowsById(db,'device',ids('aNeResId','zNeResId'),tenant);
 const ports=rowsById(db,'port',ids('aPortDn','zPortDn'),tenant);
 function end(row:Row,side:'a'|'z'):Endpoint|undefined{
  const device=devices.get(row[side+'NeResId'] as string),port=ports.get(row[side+'PortDn'] as string);
  if(device&&port&&device.id===port.refParentNE)return {device:named(device),port:portOf(port)};
 }
 return links.map(row=>({row,A:end(row,'a'),Z:end(row,'z')}));
}

function connections(db:DatabaseSync,context:TopologyContext,limit:number){
 const {port,device,tenant}=context;
 if(!port||!device||!tenant)return missing();
 const keys=db.prepare(`SELECT id FROM EnterprisePhysicalLink WHERE tenantId=? AND
  ((aNeResId=? AND aPortDn=?) OR (zNeResId=? AND zPortDn=?)) ORDER BY id LIMIT ?`)
  .all(tenant,device.id,port.id,device.id,port.id,limit+1);
 const rows=rowsById(db,'link',keys.slice(0,limit).map(r=>r.id as string),tenant);
 const links:Connection[]=[];
 for(const {row,A,Z} of endpoints(db,tenant,[...rows.values()])){
  if(!A||!Z||A.device.id===Z.device.id)continue;
  // A and Z can have identical display names and port indices.
  const localSide=A.device.id===device.id&&A.port.id===port.id?'A':
   Z.device.id===device.id&&Z.port.id===port.id?'Z':undefined;
  if(!localSide)continue;
  const peer=localSide==='A'?Z:A;
  links.push({...linkOf(row),localSide,peer:peer.device,peerPort:peer.port});
 }
 context.links=links.sort((a,b)=>a.id.localeCompare(b.id));
 context.multiplePeers=new Set(links.map(l=>l.peer.id)).size>1;
 context.note='仅按本端设备与端口身份识别链路。localSide 是本端，另一端是对端。';
 if(context.alarm)context.note+='告警 MOI 的 Port ID 是本设备内的 port_index，不能直接当作 port_id 或 native_id。';
 if(keys.length>limit){context.truncated=true;context.note+='仅核对前 '+limit+' 条链路。';}
 if(links.length<Math.min(keys.length,limit))context.note+='部分端点的归属不能核实，已略过。';
 context.note+=context.multiplePeers||context.truncated?'请展示已核实的候选和链路状态，不能推断唯一对端或故障根因。':
  links.length?'链路状态不能证明告警根因。':'未核实到关联的网络设备对端。';
 return hints(context);
}

// The caller holds a read-only SQLite snapshot for this whole traversal.
// Do not retain row objects or selection state between conversations.
export function resolveTopologyContext(db:DatabaseSync,target:TopologyTarget,maxRows=20):TopologyContext{
 if(!Number.isSafeInteger(maxRows)||maxRows<1)throw Error('Invalid topology row limit');
 const limit=Math.min(maxRows,50);
 if(!target||!text(target.id)||target.tenant!==undefined&&!text(target.tenant))return missing();
 const {id,domain,kind}=target;
 if(kind!==undefined&&kind!=='NetworkDevice')return unsupported();
 if(!['alarm','device','port','link'].includes(domain))return unsupported();
 const context:TopologyContext={status:'resolved',note:'',dari:{}};
 let tenant=target.tenant,deviceId=id,selectedPort:Row|undefined;
 if(domain==='link'){
  const row=rowsById(db,'link',[id],tenant).get(id);
  if(!row)return missing();
  tenant=row.tenantId as string;
  const [{A,Z}]=endpoints(db,tenant,[row]);
  if(!A||!Z||A.port.id===Z.port.id)return missing();
  return hints({...context,tenant,link:linkOf(row),endpoints:{A,Z},note:'A、Z 是物理位置。未指定本端时请并列展示两端，不能推断方向或故障根因。'});
 }
 if(domain==='port'){
  selectedPort=rowsById(db,'port',[id],tenant).get(id);
  if(!selectedPort||!text(selectedPort.refParentNE))return missing();
  tenant=selectedPort.tenantId as string;
  deviceId=selectedPort.refParentNE;
 }
 if(domain==='alarm'){
  const csn=Number(id);
  if(!Number.isSafeInteger(csn)||csn<0||String(csn)!==id)return missing();
  const alarms=db.prepare(`SELECT CSN,ALARMNAME,MEDN,MECATEGORY,TENANTID,MOI
    FROM T_CURRENT_ALARM WHERE CSN=? LIMIT 2`).all(csn);
  const a=alarms[0];
  if(alarms.length!==1||a.CSN!==csn||!text(a.ALARMNAME)||!text(a.TENANTID)||
     tenant!==undefined&&tenant!==a.TENANTID||!text(a.MEDN))return missing();
  if(a.MECATEGORY!=='NetworkElement')return unsupported();
  tenant=a.TENANTID;
  // Match the IC alarm_main_network_device policy: prefer an exact ID,
  // otherwise a unique serial within THIS tenant. No name-based fallback.
  const matches=db.prepare('SELECT id FROM EntNetworkElementView WHERE tenantId=? AND id=? LIMIT 2').all(tenant,a.MEDN);
  const devices=matches.length?matches:db.prepare('SELECT id FROM EntNetworkElementView WHERE tenantId=? AND sn=? LIMIT 2').all(tenant,a.MEDN);
  if(devices.length!==1||!text(devices[0].id))return missing();
  deviceId=devices[0].id;
  const moi=text(a.MOI)?a.MOI:undefined;
  const portIndex=portIndexFromMoi(moi);
  context.alarm={id,name:a.ALARMNAME,moi,portIndex};
 }
 const device=rowsById(db,'device',[deviceId],tenant).get(deviceId);
 if(!device)return missing();
 context.tenant=device.tenantId as string;
 context.device=named(device);
 if(selectedPort){
  context.port=portOf(selectedPort);
  return connections(db,context,limit);
 }
 const index=context.alarm?.portIndex;
 if(context.alarm&&!index)return hints({...context,note:'告警未给出可核实的端口索引。请保留设备身份，不要猜测端口。'});
 const where=index?' AND portIndex=?':'';
 const keys=db.prepare('SELECT id FROM EnterpriseNetworkLTP WHERE tenantId=? AND refParentNE=?'+where+' ORDER BY id LIMIT ?')
  .all(context.tenant,deviceId,...(index?[index]:[]),limit+1);
 const ports=rowsById(db,'port',keys.slice(0,limit).map(r=>r.id as string),context.tenant);
 if(index&&keys.length===1&&ports.size===1){
  context.port=portOf(ports.get(keys[0].id as string)!);
  return connections(db,context,limit);
 }
 context.ports=[...ports.values()].map(portOf);
 if(keys.length>limit)context.truncated=true;
 if(index&&keys.length>1)context.status='ambiguous';
 context.note=index?'该设备的端口索引未唯一匹配。请核实端口，不能据此推断对端。':'仅列出该设备下可核实的网络端口。请按端口身份继续。';
 if(context.truncated)context.note+='仅核对前 '+limit+' 条。';
 return hints(context);
}
