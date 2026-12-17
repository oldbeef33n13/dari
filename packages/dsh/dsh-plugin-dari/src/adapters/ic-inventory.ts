import {semanticPlanner} from '@local/dari-model';
import {editLanguage} from './ic-edits.ts';
import {ledgerDistribution} from './ic-distribution.ts';
import {siteRanking} from './ic-ranking.ts';
import {inventory,type Knowledge,type PluginConfig,type ToolExec,type Population} from '@local/dari-model';
import {resolveTenant} from '../tenant-resolution.ts';

import {vocabulary,assistance,aggregates} from './ic-lexicon.ts';
import {verifySite} from './site-scope.ts';

// N: the ledger uses distinct cross-domain identities. No site join for totals.
export function icInventory(knowledge:Knowledge,config:PluginConfig){
  async function resolve(name:string,exec:ToolExec){
    const r=await resolveTenant(knowledge,config,exec,name);
    if(r.status!=='unique'||r.candidates[0]?.name!==name)
      throw Error('SCOPE_UNPROVEN 请用户确认唯一的租户登记全名，不得扩大查询。');
    return r.candidates[0].id;
  }
  const bySite=(population:string)=>({site:{scope:'tenant',bind:async(name:string,exec:ToolExec)=>({
    goal:'count',population,tenant:await resolve(name,exec)
  })}});
  const text=(column:string):NonNullable<Population['fields']>[string]=>({
    column,type:'text',allow:['eq','ne','contains','excludes']
  });
  const named={name:text('name')};
  const equipment={...named,vendor:text('manufacturer')};
  const located=(relation:string):Population['scopes']=>({site:name=>({
    expression:'let s = from(ic::Site::SOURCE);',
    predicate:'exists('+relation+', d, s, deny_none(s.site_name == '+JSON.stringify(name)+'))',
    authorize:exec=>verifySite(knowledge,config,exec,name)
  })});
  const ordinary=inventory({
    site:{from:'from(ic::Site::SOURCE)',publicCount:{source:'ic::Site::SOURCE',fields:['name']},fields:{name:text('site_name')}},
    tenant:{from:'from(ic::Tenant::SOURCE)',publicCount:{source:'ic::Tenant::SOURCE',fields:['name']},fields:{name:text('tenant_name')}},
    network:{groups:bySite('network'),from:'from(ic::NetworkDevice::SOURCE)',
      publicCount:{source:'ic::NetworkDevice::SOURCE',fields:['name','vendor']},fields:equipment,
      scopes:located('ic::NETWORK_DEVICE_LOCATED_AT_SITE')},
    server:{groups:bySite('server'),from:'from(ic::ServerDevice::SOURCE)',publicCount:{source:'ic::ServerDevice::SOURCE',fields:['name','vendor','duration']},
      scopes:located('ic::SERVER_LOCATED_AT_SITE'),
      aggregate:{grain:'one-per-subject',
        measures:{duration:{allow:['avg','sum','min','max'],label:'服务时长原始值',unit:''},
          vendor:{allow:['count_distinct'],label:'厂商',unit:'家'}},
        dimensions:{vendor:{label:'厂商',missing:'include'}}},
      fields:{...equipment,duration:{column:'service_duration',type:'integer',allow:['gt','ge','lt','le','eq','ne']}}},
    all:{
      groups:bySite('all'),
      from:'from_union!(ic::AbstractDevice, ic::AbstractDevice::ALL)',
      identity:'{kind:g.resource_kind, id:g.device_id}',
      scopes:{tenant:name=>({
        expression:'let t = from(ic::Tenant::SOURCE);',
        predicate:'exists(ic::DEVICE_BELONGS_TO_TENANT, d, t, deny_none(t.tenant_name == '+JSON.stringify(name)+'))',
        async authorize(exec){await resolve(name,exec);}
      })},
      conditions:{
        normal:'deny_none(d.unified_status == ic::DeviceStatus::Normal)',
        online:'deny_none(d.unified_status == ic::DeviceStatus::Normal || d.unified_status == ic::DeviceStatus::Alarm)',
      },
    },
  },vocabulary,assistance,aggregates);
  const ranked=siteRanking(resolve);
  const distribution=ledgerDistribution(resolve);
  const read=(text:string,choice?:string)=>{
    const prior=ranked(text,choice)??ordinary(text,choice);
    if(config.dari?.service||prior&&prior.kind!=='manual')return prior;
    const candidate=distribution(text,choice);
    return candidate?.kind==='manual'&&prior?{...prior,reason:prior.reason+' '+candidate.reason}:candidate??prior;
  };
  return semanticPlanner(editLanguage,{read,lower:frame=>frame.levels?
    frame.subject==='ic::NetworkDevice::SOURCE'&&!config.dari?.service?
      distribution.lower(frame.scope,frame.levels,frame.metrics.includes('subtotal')):undefined
    :ranked.lower(frame)});
}
