export const domains = new Map([
  ['all', ['ic::AbstractDevice::ALL', '六域设备']],
  ['managed', ['ic::AbstractDevice::MANAGED', '受管设备']],
  ['network', ['network_device', '网络设备']],
  ['server', ['server_device', '服务器']],
  ['storage', ['storage_device', '存储设备']],
  ['port', ['port', '网络端口']],
]);
export const goals = new Map([['online_rate', 'share'], ['alarm_rate','share'], ['online_count', 'matching'], ['count', 'count']]);
export const groupedOptions = {
  goal: [...goals.keys()],
  population: [...domains.keys()],
  online: ['normal_alarm', 'normal'],
  denominator: ['all', 'registered'],
};
// The IC adapter is a closed vocabulary. Neither keys nor expressions come from X.
export const labels={Normal:'正常',Alarm:'告警',Offline:'离线',Unregistered:'未上线'};
export const legacyMatches=(online?:string)=>online==='normal'?['Normal']:['Normal','Alarm'];
export const legacyEligible=(denominator?:string)=>denominator==='registered'?['Normal','Alarm','Offline']:[];
export const defaults={population:'all',online:'normal_alarm',denominator:'all'};
export const alarmStates=['Alarm'];

import type {OnlinePolicy} from '../../online-policy.ts';

export function ledgerRates(targets:string[],subject:string,policy?:OnlinePolicy){
  return targets.flatMap(target=>{
    if(target!=='online_rate'&&target!=='alarm_rate')return [];
    const online=target==='online_rate',p=online?policy:undefined;
    return [{kind:'state' as const,target,title:subject+(online?'在线率':'告警率'),
      condition:{in:online?p?.online??legacyMatches():[...alarmStates]},
      denominator:p?.denominator??'all' as const,exclude:p?.exclude??[],
      ...(p&&{origin:{id:p.id,version:p.version}})}];
  });
}
