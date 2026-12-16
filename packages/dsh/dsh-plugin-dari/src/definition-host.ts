import {createDomainRegistry,definitionPublication,type Authority,type DomainSession,type PluginContext} from '@local/dari-model';
import {installDomainTool} from './domain-tool.ts';

type Package=Parameters<typeof definitionPublication>[0];

// Session identity and access grants come from the embedding host. Neither the
// tool arguments nor a workspace file can authorize a new publication.
export function installDefinitionHost(ctx:PluginContext,refresh?:(session:object)=>Promise<void>){
  const sessions=new Map<object,DomainSession>();
  const generations=new WeakMap<object,object>();
  let disposed=false;
  const delivery=installDomainTool(ctx,session=>sessions.get(session),refresh);
  async function detach(session:object){
    generations.delete(session);
    const previous=sessions.get(session);
    sessions.delete(session);
    await previous?.close();
  }
  async function attach(session:object,tenant:string,packages:Package[],authority:Authority={}){
    if(disposed)throw Error('HOST_CLOSED');
    const generation={};
    generations.set(session,generation);
    const registry=createDomainRegistry();
    const ids=packages.map(input=>{
      const publication=definitionPublication(input);
      registry.register(publication);
      return publication.id;
    });
    const next=await registry.connect(tenant,ids,authority);
    if(disposed||generations.get(session)!==generation){
      await next.close();
      throw Error('STALE_INSTALLATION');
    }
    const previous=sessions.get(session);
    sessions.set(session,next);
    await previous?.close();
  }
  ctx.effect(()=>async()=>{
    disposed=true;
    await Promise.all([...sessions.keys()].map(detach));
  });
  return {attach,detach,begin:delivery.begin};
}
