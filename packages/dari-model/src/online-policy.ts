import {isRecord} from './util.ts';
import {stateSets,stateNames} from './state-policy.ts';

export {legacyMatches,legacyEligible} from './adapters/ic/ledger.ts';

export function parseOnlinePolicy(raw:unknown){
  if(raw===undefined)return undefined;
  if(!isRecord(raw)||Object.keys(raw).some(k=>!['id','version','online','denominator','exclude'].includes(k))||
     typeof raw.id!=='string'||!/^[a-zA-Z][a-zA-Z0-9_-]{0,47}$/.test(raw.id)||
     typeof raw.version!=='number'||!Number.isSafeInteger(raw.version)||raw.version<1||
     (raw.denominator!=='all'&&raw.denominator!=='known'))
    throw Error('请核对 onlinePolicy 的字段、标识、正整数版本和分母类型。');
  const {matches:online,exclude,eligible}=stateSets(raw.online,raw.denominator,raw.exclude);
  return {id:raw.id,version:raw.version,online,denominator:raw.denominator,exclude,eligible};
}
export type OnlinePolicy=NonNullable<ReturnType<typeof parseOnlinePolicy>>;
export function describeOnline(policy:OnlinePolicy,rate:boolean){
  const base=policy.denominator==='all'?'全部归属设备，含空状态':'仅含'+stateNames(policy.eligible)+'，不含空状态';
  return '策略 '+policy.id+' v'+policy.version+'。'+stateNames(policy.online)+'计为在线。'+(rate?'分母'+base+'。':'');
}
