import { DatabaseSync } from 'node:sqlite';
import {resolveTopologyContext} from '@local/dari-model';
import {createDrillRoute} from './device-drill.ts';
import {deviceQuery,trendQuery,navigationQuery,tableQuery,snapshotProfiles,planDeviceDrill,dateRange,planTrend,planTablePage,rebindDates} from '@local/dari-model';
// Workspace-scoped ontology: domain summary, fixed knowledge cards and DARI analysis.
// Vocabulary assistance and standalone help manuals complement model facts.

export { createProjector } from '@local/dari-model';
export type { JsonValue, ProjectRule, Projector } from '@local/dari-model';
export { buildOption, CHART_WIDTH, plotHeight } from '@local/dari-model';
export { renderEchartsSvg } from '@local/dari-model';
export { renderMarkdown } from '@local/dari-model';

import { parentPort, workerData } from 'node:worker_threads';
import { createServiceHandler, runService } from '@local/dari/service';
import { createIntegration, ModelAbiTimeout } from '@local/dari-model';
import { createKnowledge } from '@local/dari-model';
import { loadUqlExecutor } from '@local/dari-model';
import type { ModelDialect } from '@local/dari-model';
import { createManuals, createSkillContent } from './help-files.ts';
import { createTimeContext } from '@local/dari-model';
import { guidedTools } from './guided-tools.ts';
import { sanitizeLosslessJson } from './lossless-json.ts';
import { createTools } from './tools.ts';
import { createVaRuntime } from './va.ts';
import { installVocabularyHelper } from './va-helper.ts';
import type { LogFn, PluginContext } from '@local/dari-model';
import type { PluginConfig } from '@local/dari-model';

export const inject = ['tools', 'systemPrompt'];

export function apply(ctx: PluginContext, config: PluginConfig = {}): void {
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

  const drillEnabled=createDrillRoute(ctx,(...a)=>definitions.drill(...a),(...a)=>definitions.view(...a));
  const definitions = createTools({ drillEnabled, knowledge, va, timeContext, log, config, attachments:()=>ctx.get('attachments'), approval:()=>ctx.get('approval'), filePolicy:()=>ctx.get('sandboxPolicy') });
  ctx.effect(() => definitions.dispose);
  if(definitions.objects&&!config.requireRunApproval&&!config.dari?.uqlExecutor&&ctx.get('connection')){
    const objects=definitions.objects;
    definitions.push(objects.tool);
    ctx.effect(()=>ctx.on('system-prompt/assemble',async (_assembly, context, next)=>{
      const result=await next();
      const session=context.agent?.session;
      if(!session||!objects.hasClick(session))return result;
      return {...result,sections:[...result.sections,{name:'dari:selection',order:900,interpolate:false,
        text:'本轮若指向已打开的档案，先用 dari_object_context({}) 核对选择。用户明确指定的对象优先。'}]};
    }));
  }
  for (const definition of guidedTools(definitions, knowledge, manuals, definitions.infoContracts)) {
    const wrapped = {
      ...definition,
      async execute(raw: never, exec: Parameters<typeof definition.execute>[1]) {
        return sanitizeLosslessJson(await definition.execute(raw, exec));
      },
    };
    const dispose = ctx.tools.register(wrapped);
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
  let integration: Awaited<ReturnType<typeof createIntegration>> | undefined;
  let handle: ReturnType<typeof createServiceHandler> | undefined;
  port.on('message', async ({id, request}) => {
    try {
      integration ??= await createIntegration({
        model: workerData.model,
        postgresEnv: workerData.postgresEnv,
        dialect: workerData.dialect,
        checkOnly: true,
      });
      handle ??= createServiceHandler(integration);
      if (request.method === 'checkDrill') {
        deviceQuery(integration, request.source, request.selection, true);
        port.postMessage({id, result: true});
        return;
      }
      if (request.method !== 'check' && request.method !== 'inspect' && request.method !== 'prepare') throw Error('Invalid model worker method');
      if (request.method === 'prepare') {
        integration.bridge.startProofs();
        try {
          if (request.trend) trendQuery(integration, request.trend, true, request.source);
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
      const abiTimeout = integration?.modelAbiTimeout() ?? (error instanceof ModelAbiTimeout ? error.modelAbiOperation : undefined);
      port.postMessage({id, error: abiTimeout ? 'Model ABI request timed out' : error instanceof Error ? error.message : String(error), abiTimeout});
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
          const result = request.trend ? trendQuery(integration, request.trend, false, request.source)
          : request.profile ? navigationQuery(integration, request.profile, false, request, request.source)
          : request.table ? tableQuery(integration, request.source, request.table, request.page, false)
          : request.method === 'devices' ? deviceQuery(integration, request.source, request.selection, false)
          : await createServiceHandler(integration, request.enableDrill ? line => {
              const plan = planDeviceDrill(line);
              return plan && { ...plan, range: dateRange(line), sourceAt: line.sourceAt, trend: planTrend(line, plan) };
            } : undefined, request.enableDrill ? planTablePage : undefined,
            request.rebind ? rebindDates(request.rebind) : undefined, undefined,
            request.enableDrill ? snapshotProfiles : undefined)(request);

        await integration.close();
        port.postMessage({result});
      } catch (error) {
        await integration.close();
        throw error;
      }
    } catch (error) {
      port.postMessage({error: error instanceof Error ? error.message : String(error)});
    }
  });
}
