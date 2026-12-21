// IC-specific bindings are declared here, outside the renderer. Match the
// checked dataset and source field, never an alias or a translated header.
export type Component={
 domain:string;dataset:string;title:string;name:string;parent:'Server'|'Storage';
 relation:string;attributes:string[];
};
function part(domain:string,dataset:string,source:string,title:string,relation:string,attributes:string,name='name'):Component{
 const parent=dataset.startsWith('SERVER_')?'Server':'Storage';
 const owner=parent==='Server'?'SERVER_DEVICE':'STORAGE_DEVICE';
 return {domain,dataset:'ic::'+source,title,name,parent,relation:'ic::'+(relation||owner+'_HAS_'+dataset),
  attributes:attributes.split(' ')};
}

export const parts=[
 part('serverFan','SERVER_FAN','ServerFan::SOURCE','服务器风扇','FAN_PARENT_SERVER','slot_id server_fan_health server_fan_manufacturer sn','server_fan_name'),
 part('serverPower','SERVER_POWER_SUPPLY','ServerPowerSupply::SOURCE','服务器电源','PSU_PARENT_SERVER','slot_id server_psu_health server_psu_manufacturer product_model rated_power'),
 part('memory','SERVER_MEMORY','ServerMemory::SOURCE','内存条','MEMORY_PARENT_SERVER','server_memory_health capacity frequency manufacturer model','server_memory_name'),
 part('serverDisk','SERVER_DISK','ServerDisk::SOURCE','服务器磁盘','','server_disk_health capacity interface_type media_type manufacturer model'),
 part('adapter','SERVER_NETWORK_ADAPTER','ServerNetworkAdapter::SOURCE','网卡','','server_network_adapter_health card_manufacturer card_model position driver_version'),
 part('processor','SERVER_PROCESSOR','ServerProcessor::SOURCE','处理器','','oper_status admin_status manufacturer model slot_id'),
 part('battery','STORAGE_BACKUP_POWER','StorageBackupPower::SOURCE','备用电源','','health_status running_status location firmware_ver'),
 part('chassis','STORAGE_CHASSIS','StorageChassis::SOURCE','存储机箱','','health_status unified_running_status model temperature'),
 part('controller','STORAGE_CONTROLLER','StorageController::SOURCE','存储控制器','CONTROLLER_BELONGS_TO_STORAGE','health_status running_status role location model'),
 part('storageFan','STORAGE_FAN','StorageFan::SOURCE','存储风扇','','unified_health_status running_status location slot run_level'),
 part('storagePower','STORAGE_POWER_SUPPLY','StoragePowerSupply::SOURCE','存储电源','','unified_health_status running_status manufacturer product_model location'),
 part('storageDisk','STORAGE_DISK','StorageDisk::SOURCE','存储磁盘','','unified_health_status disk_type slot_number total_capacity vendor'),
];

const deviceKinds=new Map([
 ['ic::NetworkDevice::SOURCE','NetworkDevice'],['ic::NetworkDeviceKpi::SOURCE','NetworkDevice'],
 ['ic::StorageDevice::SOURCE','Storage'],['ic::ServerDevice::SOURCE','Server'],['ic::FcSwitch::SOURCE','FcSwitch'],
 ['ic::PonDevice::SOURCE','PonElement'],['ic::PonDevice::OLT','PonElement'],['ic::PonDevice::ONU','PonElement'],
 ['ic::CollaborationDevice::SOURCE','Collaboration']
]);
export const deviceKind=(dataset:string)=>deviceKinds.get(dataset);
export type EntityRule={domain:string;names:string[];identity?:string};
const entry=(domain:string,names:string,identity?:string):EntityRule=>({domain,names:names.split(' '),identity});
const catalog=new Map<string,EntityRule[]>([
 ['ic::CurrentAlarm::SOURCE',[entry('alarm','alarm_name','alarm_csn'),entry('device','alarm_source_name managed_object_name','main_device_id')]],
 ['ic::Site::SOURCE',[entry('site','site_name alias')]],
 ['ic::Tenant::SOURCE',[entry('tenant','tenant_name')]],
 ['ic::NetworkDevice::SOURCE',[entry('device','device_name device_alias')]],
 ['ic::StorageDevice::SOURCE',[entry('device','name')]],
 ['ic::ServerDevice::SOURCE',[entry('device','name')]],
 ['ic::FcSwitch::SOURCE',[entry('device','name')]],
 ['ic::PonDevice::SOURCE',[entry('device','pon_name pon_alias')]],
 ['ic::PonDevice::OLT',[entry('device','pon_olt_name pon_name alias pon_alias')]],
 ['ic::PonDevice::ONU',[entry('device','pon_onu_name pon_name alias pon_alias')]],
 ['ic::CollaborationDevice::SOURCE',[entry('device','name')]],
 ['ic::NetworkDeviceKpi::SOURCE',[entry('device','device_name','device_kpi_res_id')]],
 ['ic::NetworkInterfaceKpi::SOURCE',[entry('port','interface_name','interface_kpi_res_id')]],
 ['ic::TerminalDevice::SOURCE',[entry('terminal','name')]],
 ['ic::NetworkPort::SOURCE',[entry('port','port_name alias')]],
 ['ic::NetworkSlot::SOURCE',[entry('slot','slot_name')]],
 ['ic::NetworkFrame::SOURCE',[entry('frame','frame_name')]],
 ['ic::NetworkOpticalModule::SOURCE',[entry('optical','if_name vendor_sn')]],
 ['ic::ServerOpticalModule::SOURCE',[entry('serverOptical','if_name serial_number vendor_sn')]],
 ['ic::ServerPort::SOURCE',[entry('serverPort','name')]],
 ['ic::StoragePort::SOURCE',[entry('storagePort','name')]],
 ['ic::PhysicalLink::SOURCE',[
  entry('link','physical_link_name alias'),
  entry('device','physical_link_a_ne_name','a_ne_res_id'),entry('device','physical_link_z_ne_name','z_ne_res_id'),
  entry('port','a_port_name a_port_alias','a_port_dn'),entry('port','z_port_name z_port_alias','z_port_dn')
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
