import {existsSync} from 'node:fs';
import {join} from 'node:path';
import {rankedStatusIntent} from './adapters/ic-ranking.ts';
import {nativeBindings} from './adapters/native-bindings.ts';
import {createDariTools,statusRequest,nativeRouter} from '@local/dari-model';
import {ENABLE_KNOWLEDGE_SEARCH} from '@local/dari-model';
import {reportExtractDariTool} from '@local/dari-model';
import {moveEntryTool} from '@local/dari-model';
import {removeFileTool,type FilePolicyService} from '@local/dari-model';
import type { PluginConfig } from '@local/dari-model';
import type { ApprovalService, AttachmentsService, LogFn, ToolDefinition, ToolExec } from '@local/dari-model';
import type { Knowledge } from '@local/dari-model';
import type { TimeContext } from '@local/dari-model';
import { renderAsk } from './va.ts';
import type { VaRuntime } from './va.ts';
import { OBJECT_OUTPUT } from '@local/dari-model';

interface AskArgs { query?: string }

/** Public knowledge consultation and DARI lifecycle tools. */
export function createTools({ knowledge, va, timeContext, attachments, approval, filePolicy, config, drillEnabled }: {
  knowledge: Knowledge;
  drillEnabled?: (exec: ToolExec) => boolean;
  filePolicy?:()=>FilePolicyService|undefined;
  attachments?:()=>AttachmentsService|undefined;
  approval?:()=>ApprovalService|undefined;
  va: VaRuntime;
  timeContext: TimeContext;
  log: LogFn;
  config: PluginConfig | undefined;
}): ToolDefinition[] & Omit<ReturnType<typeof createDariTools>, 'tools'> {
  const definitions: ToolDefinition[] = [
    {
      name: 'dari_vocab',
      timeoutMs: 125_000,
      description: 'Align wording from the original user question to domain vocabulary. Returns verbatim ASCII English vocabulary entries grouped by user wording, preserving spelling and case, without knowledge addresses or query plans. Use relevant returned entity/member/value terms with dari_kg_discover for conceptual mappings, to discover actual knowledge IDs, then use dari_kg_info and dari_kg_routes as needed. Include the original question and explicit constraints.'+(ENABLE_KNOWLEDGE_SEARCH?' Use dari_kg_search for scoped lexical searches when needed.':''),
      parameters: {
        type: 'object',
        properties: {
          query: {
            type: 'string',
            description: 'The original user question, including explicit constraints. Preserve its scope rather than preselecting dataset or field IDs.',
          },
        },
        required: ['query'],
        additionalProperties: false,
      },
      output: { schema: OBJECT_OUTPUT, render: renderAsk },
      async execute(args: AskArgs, exec: ToolExec) {
        const query = typeof args?.query === 'string' ? args.query.trim() : '';
        if (query.length === 0) throw new Error(' dari_vocab 需要一个问题（query）。');
        const caller = exec?.agent;
        const key = caller?.session?.id;
        if (typeof key === 'string' && key.startsWith('session-va-')) {
          throw new Error(' 词汇助手不咨询自己。');
        }
        if (caller === undefined || typeof key !== 'string' || key.length === 0) {
          throw new Error(' 无法确定调用方会话，dari_vocab 需要它来登记词汇子会话。');
        }
        const entry = knowledge.ensureWorkspace(exec);
        await knowledge.ensureIndex(entry);
        return va.ask(caller, key, query, exec?.signal, entry.settings);
      },
    },
  ];
  const home=process.env.DSH_HOME;
  const nativeOnMiss=!!home&&!config?.dari?.service&&!config?.dari?.uqlExecutor&&
    existsSync(join(home,'native-on-miss.enabled'));
  const nativeRoute=config&&!config.requireRunApproval?nativeRouter(nativeBindings(knowledge,config),{nativeOnMiss}):undefined;
  const { tools, ...services } = createDariTools({
    nativeRoute,
    intentProvider(session,domain,spec,revision,stamp){
      const intent=statusRequest(session,domain,spec,revision);
      if(spec)return intent;
      const decision=nativeRoute?.(session,domain,stamp);
      // Only the complete ranked projection owns this built-in request.
      return decision?.kind==='plan'&&decision.ranking?rankedStatusIntent(decision.key,decision.ranking):intent;
    },config:config?.dari,knowledge,timeContext,attachments,drillEnabled});
  return Object.assign([...definitions, reportExtractDariTool({knowledge,approval,filePolicy}), removeFileTool({knowledge,approval,filePolicy}), moveEntryTool({knowledge,approval,filePolicy}), ...tools], services);
}
