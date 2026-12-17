import {createExecutor,isRecord,resolveDialect,workspaceSnapshot,type Knowledge,type PluginConfig,type ToolExec} from '@local/dari-model';

// Equality is sound only if the same unscoped directory contains exactly
// one such identity. Read at most two matches; do not return raw records.
export async function verifySite(knowledge:Knowledge,config:PluginConfig,exec:ToolExec,name:string){
  exec.signal?.throwIfAborted();
  const remote=config.dari;
  if(config.requireRunApproval||remote?.service||remote?.integration||remote?.postgresEnv||remote?.uqlExecutor||
    resolveDialect({dialect:remote?.dialect})!=='Sqlite')throw Error('SCOPE_UNAVAILABLE');
  const entry=knowledge.ensureWorkspace(exec);
  const stamp=workspaceSnapshot(entry);
  if(!stamp||!(entry.settings.queryMaxRows>=2))throw Error('SCOPE_UNAVAILABLE');
  const directory=(await knowledge.ensureIndex(entry)).knowledge.datasets.site;
  const fields=directory?.fields;
  if(directory?.source!=='V_SITE'||!Array.isArray(directory.scope)||directory.scope.length||
     !isRecord(fields)||!isRecord(fields.site_id)||fields.site_id.column!=='SITE_ID'||
     !isRecord(fields.site_name)||fields.site_name.column!=='NAME')throw Error('SCOPE_UNAVAILABLE');
  exec.signal?.throwIfAborted();
  const executor=createExecutor(entry.settings,()=>{});
  exec.signal?.addEventListener('abort',executor.dispose,{once:true});
  try{
    const page=await executor.send('SELECT SITE_ID AS id FROM V_SITE WHERE NAME = ? LIMIT 2',[name],exec.signal,2);
    exec.signal?.throwIfAborted();
    if(workspaceSnapshot(knowledge.ensureWorkspace(exec))!==stamp)throw Error('STALE_INTENT');
    if(page.truncated||page.rows.length!==1||!page.rows[0].id)
      throw Error('SCOPE_UNPROVEN 站点名未唯一匹配，请用户提供唯一的登记名称或标识，停止本轮查数。');
  }finally{
    exec.signal?.removeEventListener('abort',executor.dispose);
    executor.dispose();
  }
}
