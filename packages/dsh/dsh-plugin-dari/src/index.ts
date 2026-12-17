import {knowledgePreviewEnabled,withPreview} from './knowledge-preview.ts';
import {progressive} from './context-page.ts';
import {installBudget} from './inference-budget.ts';
import {randomUUID} from 'node:crypto';
export {installWebDelivery} from "./web-delivery.ts";
import {installReleasedHost} from './released-host.ts';
// Workspace-scoped ontology: domain summary, fixed knowledge cards and DARI analysis.
// Vocabulary assistance and standalone help manuals complement model facts.

export { createProjector } from '@local/dari-model';
export { installReleasedHost };
export type {DeliveryFrame,LatestScope} from './delivery.ts';
export { installDomainTool } from './domain-tool.ts';
export type { JsonValue, ProjectRule, Projector } from '@local/dari-model';
export { buildOption, CHART_WIDTH, plotHeight } from '@local/dari-model';
export { renderEchartsSvg } from '@local/dari-model';
export { renderMarkdown } from '@local/dari-model';

import { parentPort, workerData } from 'node:worker_threads';
import { DatabaseSync } from 'node:sqlite';
import { withRollup, groupedCapability, validatedGroupExecutor, readContributors, resolveTopologyContext,checkedDetail,readMean,runRelated } from '@local/dari-model';
import {guidance} from '@local/dari-model';
import { createTenantTool } from './tenant-resolution.ts';
import { createCapabilityTool } from './capability-tool.ts';
import { createServiceHandler, runService } from '@local/dari/service';
import { createIntegration, deviceQuery, planDeviceDrill, planTablePage, tableQuery, navigationQuery, dateRange, rebindDates,
  planTrend, trendQuery } from '@local/dari-model';
import { createKnowledge, preflightInteractions, snapshotProfiles } from '@local/dari-model';
import { loadUqlExecutor } from '@local/dari-model';
import type { ModelDialect } from '@local/dari-model';
import { createManuals, createSkillContent } from './help-files.ts';
import { createTimeContext } from '@local/dari-model';
import { guidedTools } from './guided-tools.ts';
import { createTools } from './tools.ts';
import { createDrillRoute } from './device-drill.ts';
import { createVaRuntime } from './va.ts';
import { installVocabularyHelper } from './va-helper.ts';
import type { LogFn, PluginContext } from '@local/dari-model';
import type { PluginConfig } from '@local/dari-model';

export const inject = ['tools', 'systemPrompt'];

export function apply(ctx: PluginContext, config: PluginConfig = {}): void {
  const governed=installBudget(ctx);
  if(config.definitionAccess!==undefined){
    installReleasedHost(ctx,config.definitionAccess);
    return;
  }
  const log: LogFn = (message) => {
    try {
      const logger = ctx.logger;
      if (logger?.info) logger.info(message);
      else console.error(message);
    } catch {
      console.error(message);
    }
  };

  const manuals = createManuals();
  const skillContent = config.vocabularyHelper ? undefined : createSkillContent(manuals);
  const knowledge = createKnowledge({ ctx, log, config, skillContent });
  ctx.effect(() => knowledge.dispose);
  if (config.vocabularyHelper === true) {
    installVocabularyHelper({ ctx, knowledge, log, config });
    return;
  }

  ctx.systemPrompt?.suppressRuntimeContext?.();
  const timeContext = createTimeContext({ ctx, log });
  timeContext.install();

  const va = createVaRuntime({ ctx, log, config });

  const drillEnabled = createDrillRoute(ctx, (...args) => definitions.drill(...args), (...args) => definitions.view(...args));
  const definitions = createTools({ knowledge, va, timeContext, log, config, drillEnabled, attachments:()=>ctx.get('attachments'), approval:()=>ctx.get('approval'), filePolicy:()=>ctx.get('sandboxPolicy') });
  ctx.effect(() => definitions.dispose);
  const {objects} = definitions;
  if (objects && !config.dari?.uqlExecutor && !config.requireRunApproval) {
    definitions.push(createTenantTool(knowledge, config), objects.tool,
      createCapabilityTool(knowledge,config,definitions.capability,()=>ctx.get('approval'),()=>ctx.get('attachments')));
    // DSH assembles its complete persona before persisting this turn's RPC.
    // Preview the incoming message here. Tools re-read persisted events only.
    ctx.on('agent/pre-step',async(payload,next)=>{
      const decision=await next();
      const session=payload.agent?.session;
      if(!session||decision?.kind!=='enter'||payload.signal?.aborted)return decision;
      const messages=decision.messages??payload.messages??[];
      const incoming=messages.filter(m=>m.source?.kind==='user'&&m.source.rpcId);
      if(governed&&messages.length===1&&messages[0].source?.kind==='push-to-user'){
        const card=messages[0] as {id?:string;source?:{interaction?:{deliveryId?:string}}};
        if(session.id&&card.id&&card.source?.interaction?.deliveryId===card.id&&definitions.takeNativeCard({agent:{session}},card.id))
          governed.noteCard(session.id,card.id);
        if(card.id&&card.source?.interaction?.deliveryId===card.id&&definitions.canFinish({agent:{session}},card.id))
          return {...decision,[Symbol.for('dataseer.delivered.v1')]:card.id};
      }
      if(incoming.length!==1)return decision;
      try{
        const route=definitions.route({agent:{session}},incoming[0]);
        if(!route)return decision;
        const text=guidance(route);
        const hint={role:'user',id:randomUUID(),source:{kind:'dari-route',form:'notice'},
          content:[{type:'text',text:'<system-reminder>'+text+'</system-reminder>'}]};
        if(governed&&route.receipts?.length&&session.id&&incoming[0].source?.rpcId)
          governed.focus(session.id,incoming[0].source.rpcId,hint.id,route.receipts);
        return {...decision,messages:[...messages,hint]};
      }catch{return decision;}
    });
    // No raw data, names or IDs in the system prompt. The tool must recheck
    // the current session and snapshot after a user follows up on a click.
    const dispose = ctx.on('system-prompt/assemble', async (_assembly, context, next) => {
      const result = await next();
      const session = context.agent?.session;
      if (!session || !objects.hasClick(session)) return result;
      return {...result, sections:[...result.sections, {
        name:'dari:selection', interpolate:false,
        text:'用户在本会话打开过一个档案。若本轮指向所选对象，先用 dari_object_context({}) 核对最近选择。用户明确指定的对象优先，不把上次选择套用到新问题。'
      }]};
    });
    ctx.effect(() => dispose);
  }
  const published=guidedTools(definitions, knowledge, manuals, definitions.infoContracts);
  const preview=!!governed&&knowledgePreviewEnabled(process.env.DSH_DARI_KNOWLEDGE_PREVIEW);
  for (const definition of preview?withPreview(published):published) {
    const dispose = ctx.tools.register(governed?progressive(definition,preview):definition);
    if (typeof dispose === 'function') ctx.effect(() => dispose);
  }

}

// Finite host capabilities consumed by the isolated DARI service.
export {dariHost} from '@local/dari-model';

export {createIntegration} from '@local/dari-model';

// 同一个 bundle 既是 DSH 插件，也是它拉起的 DARI service；由环境变量区分角色。
if (process.env.DARI_SERVICE === '1') {
  // 先清掉标记：--integration 若指向本文件，导入时不能再次进入 service 模式。
  delete process.env.DARI_SERVICE;
  const argv = process.argv.slice(2);
  const custom = argv.includes('--integration');
  await runService(argv, custom ? undefined : async (flags) => {
    const options = JSON.parse(flags.options ?? '{}') as { model?: string; postgresEnv?: string; dialect?: ModelDialect; uqlExecutor?: string };
    return createIntegration({ model: options.model, database: flags.database, postgresEnv: options.postgresEnv, dialect: options.dialect,
      uql: await loadUqlExecutor(options.uqlExecutor, { model: options.model }) });
  });
}

if (parentPort && workerData?.dariModelWorker === true) {
  const port = parentPort;
  const integration = await createIntegration({
    model: workerData.model,
    postgresEnv: workerData.postgresEnv,
    dialect: workerData.dialect,
    checkOnly: true,
  });
  const handle = createServiceHandler(integration, undefined, undefined, undefined, preflightInteractions);
  port.on('message', async ({id, request}) => {
    try {
      if (request.method === 'capability') {
        port.postMessage({id, result: groupedCapability(integration, request.goal, request.onlinePolicy, request.businessPolicies, request.directory, request.ranking)});
        return;
      }
      if (request.method === 'checkDrill') {
        deviceQuery(integration, request.source, request.selection, true);
        port.postMessage({id, result: true});
        return;
      }
      if (request.method !== 'check' && request.method !== 'inspect' && request.method !== 'prepare') throw Error('Invalid model worker method');
      if (request.method === 'prepare') {
        integration.bridge.startProofs();
        try {
          if (request.meanDetail) checkedDetail(integration,request.source);
          else if (request.trend) trendQuery(integration, request.trend, true, request.source);
          else if (request.profile) navigationQuery(integration, request.profile, true, request, request.source);
          else if (request.table) tableQuery(integration, request.source, request.table, request.page, true);
          else if (request.selection) deviceQuery(integration, request.source, request.selection, true);
          else await createServiceHandler(integration, undefined, undefined, undefined, undefined,
            request.enableDrill ? snapshotProfiles : undefined)({...request, method: 'check'});
          port.postMessage({id, result: integration.bridge.proofs()});
        } finally {
          integration.bridge.resetProofs();
        }
      } else {
        port.postMessage({id, result: await handle(request)});
      }
    } catch (error) {
      port.postMessage({id, error: error instanceof Error ? error.message : String(error)});
    }
  });
}

if (parentPort && workerData?.dariExecutionWorker === true) {
  const port = parentPort;
  port.on('message', async ({request}) => {
    try {
      if (request.method === 'topologyContext') {
        if (workerData.dialect !== 'Sqlite' || workerData.postgresEnv || workerData.uqlExecutor) throw Error('IC SQLite required');
        const db = new DatabaseSync(request.database, {readOnly:true, allowExtension:false});
        try {
          db.exec('PRAGMA query_only=ON; PRAGMA trusted_schema=OFF; BEGIN');
          const result = resolveTopologyContext(db, request.target, request.maxRows);
          port.postMessage({result});
        } finally { db.close(); }
        return;
      }
      const integration = await createIntegration({
        proofs: request.proofs,
        database: request.database,
        postgresEnv: workerData.postgresEnv,
        dialect: workerData.dialect,
        uql: await loadUqlExecutor(workerData.uqlExecutor, { model: request.model }),
      });
      try {
        const scan = request.grouped && !request.related && request.method === 'resolve' ? validatedGroupExecutor(integration,request.ranking) : undefined;
        const result = request.related ? runRelated(integration,request.source,request.context,request.related)
          : request.method==='meanDetail' ? readMean(integration,request.source,request.context,request.contributors)
          : request.method==='contributors' ? readContributors(integration,request.source,request.contributors)
          : request.trend ? trendQuery(integration, request.trend, false, request.source)
          : request.profile ? navigationQuery(integration, request.profile, false, request, request.source)
          : request.table ? tableQuery(integration, request.source, request.table, request.page, false)
          : request.method === 'devices' ? deviceQuery(integration, request.source, request.selection, false)
          : await createServiceHandler(request.rollup ? withRollup(integration,request.rollup) : scan ? {...integration, executor:scan.model} : integration, request.enableDrill ? line => {
              const plan = planDeviceDrill(line);
              return plan && { ...plan, range: dateRange(line), sourceAt: line.sourceAt, trend: planTrend(line, plan) };
            } : undefined, request.enableDrill && !request.ranking && !request.rollup ? planTablePage : undefined,
            request.rebind ? rebindDates(request.rebind) : undefined, undefined,
            request.enableDrill ? snapshotProfiles : undefined)(request);
        await integration.close();
        if (scan && result && typeof result === 'object') Object.assign(result,{
          groupPreview:scan.preview, ...(scan.truncated && {groupRows:scan.rows})
        });
        port.postMessage({result});
      } catch (error) {
        await integration.close();
        if (request.trend && error instanceof Error && error.message === 'Trend row budget' && 'stats' in error) {
          port.postMessage({result: {limited: true, stats: error.stats}});
          return;
        }
        throw error;
      }
    } catch (error) {
      port.postMessage({error: error instanceof Error ? error.message : String(error)});
    }
  });
}

export {installDefinitionHost} from './definition-host.ts';
