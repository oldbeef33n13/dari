import {installWebDelivery} from "./web-delivery.ts";
import {readFileSync,statSync} from 'node:fs';
import {isAbsolute} from 'node:path';
import {readRelease,releaseHead,type PluginContext,type PluginConfig} from '@local/dari-model';
import {installDefinitionHost} from './definition-host.ts';

type Access=NonNullable<PluginConfig['definitionAccess']>[number];
function revision(a:Access){
  const {generation,digest}=releaseHead(a.store,a.domain);
  const s=statSync(a.snapshot,{bigint:true});
  if(!s.isFile())throw Error('INVALID_SNAPSHOT');
  return [generation,digest,s.dev,s.ino,s.size,s.mtimeNs,s.ctimeNs].join('/');
}

// Config is supplied by the trusted plugin loader, never from dari.json.
export function installReleasedHost(ctx:PluginContext,access:readonly Access[]){
  const grants=new Map<string,Access>();
  for(const a of structuredClone(access)){
    if(!a.sessionId?.trim()||!a.tenant?.trim()||!a.domain?.trim()||!isAbsolute(a.store)||!isAbsolute(a.snapshot)||
      !Array.isArray(a.permissions)||grants.has(a.sessionId))throw Error('INVALID_DEFINITION_ACCESS');
    grants.set(a.sessionId,a);
  }
  const current=new WeakMap<object,{grant:Access;revision:string}>();
  const loading=new WeakMap<object,Promise<void>>();
  const host=installDefinitionHost(ctx,refresh);
  if(access.some(a=>a.webDelivery))installWebDelivery(ctx,host,id=>grants.get(id)?.webDelivery);
  return {begin:host.begin};
  async function refresh(session:{id?:string}){
    const grant=session.id&&grants.get(session.id);
    if(!grant)throw Error('DOMAIN_UNAUTHORIZED');
    try{
      const pending=loading.get(session);
      if(pending)await pending;
      const rev=revision(grant);
      const prior=current.get(session);
      if(prior?.grant===grant&&prior.revision===rev)return;
      const load=async()=>{
        const {release,bundle}=readRelease(grant.store,grant.domain);
        if(!release.digest)throw Error('DOMAIN_DISABLED');
        const data=JSON.parse(readFileSync(grant.snapshot,'utf8').replace(/^\uFEFF/,''));
        const audit={generation:release.generation,digest:release.digest};
        const {tenant,permissions,bindings,preview}=grant;
        await host.attach(session,tenant,[{...bundle,release:audit,permissions,bindings,data}],{preview});
        if(revision(grant)!==rev||!rev.startsWith(release.generation+'/'))throw Error('STALE_RELEASE');
        current.set(session,{grant,revision:rev});
      };
      const task=load();
      loading.set(session,task);
      try{await task}finally{if(loading.get(session)===task)loading.delete(session)}
    }catch{
      current.delete(session);
      await host.detach(session);
      throw Error('RELEASE_UNAVAILABLE');
    }
  }
}
