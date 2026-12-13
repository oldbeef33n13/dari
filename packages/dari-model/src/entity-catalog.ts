// IC-specific bindings are declared here, outside the renderer. Match the
// checked dataset and source field, never an alias or a translated header.
export type Component={
 domain:string;dataset:string;title:string;name:string;parent:'Server'|'Storage';
 relation:string;attributes:string[];
};
function part(domain:string,dataset:string,title:string,relation:string,attributes:string,name='name'):Component{
 const parent=dataset.startsWith('SERVER_')?'Server':'Storage';
 const owner=parent==='Server'?'SERVER_DEVICE':'STORAGE_DEVICE';
 return {domain,dataset:'ic::'+dataset,title,name,parent,relation:'ic::'+(relation||owner+'_HAS_'+dataset),
  attributes:attributes.split(' ')};
}

export const parts=[
 part('serverFan','SERVER_FAN','服务器风扇','FAN_PARENT_SERVER','slot_id server_fan_health server_fan_manufacturer sn','server_fan_name'),
 part('serverPower','SERVER_POWER_SUPPLY','服务器电源','PSU_PARENT_SERVER','slot_id server_psu_health server_psu_manufacturer product_model rated_power'),
 part('memory','SERVER_MEMORY','内存条','MEMORY_PARENT_SERVER','server_memory_health capacity frequency manufacturer model','server_memory_name'),
 part('serverDisk','SERVER_DISK','服务器磁盘','','server_disk_health capacity interface_type media_type manufacturer model'),
 part('adapter','SERVER_NETWORK_ADAPTER','网卡','','server_network_adapter_health card_manufacturer card_model position driver_version'),
 part('processor','SERVER_PROCESSOR','处理器','','oper_status admin_status manufacturer model slot_id'),
 part('battery','STORAGE_BACKUP_POWER','备用电源','','health_status running_status location firmware_ver'),
 part('chassis','STORAGE_CHASSIS','存储机箱','','health_status unified_running_status model temperature'),
 part('controller','STORAGE_CONTROLLER','存储控制器','CONTROLLER_BELONGS_TO_STORAGE','health_status running_status role location model'),
 part('storageFan','STORAGE_FAN','存储风扇','','unified_health_status running_status location slot run_level'),
 part('storagePower','STORAGE_POWER_SUPPLY','存储电源','','unified_health_status running_status manufacturer product_model location'),
 part('storageDisk','STORAGE_DISK','存储磁盘','','unified_health_status disk_type slot_number total_capacity vendor'),
];

const deviceKinds=new Map([
 ['ic::NETWORK_DEVICE','NetworkDevice'],['ic::NETWORK_DEVICE_KPI','NetworkDevice'],
 ['ic::STORAGE_DEVICE','Storage'],['ic::SERVER_DEVICE','Server'],['ic::FC_SWITCH','FcSwitch'],
 ['ic::PON_DEVICE','PonElement'],['ic::PON_OLT','PonElement'],['ic::PON_ONU','PonElement'],
 ['ic::COLLABORATION_DEVICE','Collaboration']
]);
export const deviceKind=(dataset:string)=>deviceKinds.get(dataset);
export type EntityRule={domain:string;names:string[];identity?:string};
const entry=(domain:string,names:string,identity?:string):EntityRule=>({domain,names:names.split(' '),identity});
const catalog=new Map<string,EntityRule[]>([
 ['ic::CURRENT_ALARM',[entry('alarm','alarm_name','alarm_csn'),entry('device','alarm_source_name managed_object_name','main_device_id')]],
 ['ic::SITE',[entry('site','site_name alias')]],
 ['ic::TENANT',[entry('tenant','tenant_name')]],
 ['ic::NETWORK_DEVICE',[entry('device','device_name device_alias')]],
 ['ic::STORAGE_DEVICE',[entry('device','name')]],
 ['ic::SERVER_DEVICE',[entry('device','name')]],
 ['ic::FC_SWITCH',[entry('device','name')]],
 ['ic::PON_DEVICE',[entry('device','pon_name pon_alias')]],
 ['ic::PON_OLT',[entry('device','pon_olt_name pon_name alias pon_alias')]],
 ['ic::PON_ONU',[entry('device','pon_onu_name pon_name alias pon_alias')]],
 ['ic::COLLABORATION_DEVICE',[entry('device','name')]],
 ['ic::NETWORK_DEVICE_KPI',[entry('device','device_name','device_kpi_res_id')]],
 ['ic::NETWORK_INTERFACE_KPI',[entry('port','interface_name','interface_kpi_res_id')]],
 ['ic::TERMINAL_DEVICE',[entry('terminal','name')]],
 ['ic::NETWORK_PORT',[entry('port','port_name alias')]],
 ['ic::NETWORK_SLOT',[entry('slot','slot_name')]],
 ['ic::NETWORK_FRAME',[entry('frame','frame_name')]],
 ['ic::NETWORK_OPTICAL_MODULE',[entry('optical','if_name vendor_sn')]],
 ['ic::SERVER_OPTICAL_MODULE',[entry('serverOptical','if_name serial_number vendor_sn')]],
 ['ic::SERVER_PORT',[entry('serverPort','name')]],
 ['ic::STORAGE_PORT',[entry('storagePort','name')]],
 ['ic::PHYSICAL_LINK',[
  entry('link','physical_link_name alias'),
  entry('device','physical_link_a_ne_name','a_ne_res_id'),entry('device','physical_link_z_ne_name','z_ne_res_id'),
  entry('port','a_port_name a_port_alias','a_port_dn'),entry('port','physical_link_z_port_name z_port_alias','z_port_dn')
 ]],
 ...parts.map(p=>[p.dataset,[entry(p.domain,p.name)]] as [string,EntityRule[]])
]);

const titles=new Map<string,string>([
 ['device','设备档案'],['alarm','告警详情'],['site','站点详情'],['tenant','租户详情'],
 ['link','物理链路详情'],['port','端口详情'],['serverPort','服务器端口详情'],['storagePort','存储端口详情'],
 ['frame','机框详情'],['slot','板卡详情'],['optical','光模块详情'],['serverOptical','服务器光模块详情'],
 ['terminal','终端详情'],...parts.map(p=>[p.domain,p.title+'详情'] as [string,string])
]);
export function profileTitle(domain:string){return titles.get(domain)??'对象详情';}
export function entityRule(dataset:string,member:string){
 return catalog.get(dataset)?.find(rule=>rule.names.includes(member));
}
