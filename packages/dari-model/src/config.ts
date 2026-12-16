import { wasmModule } from './util.ts';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { errorText } from './host.ts';
import type {RemoteDialect} from './dialect.ts';
import type { WorkspaceProbe } from './host.ts';

// 与机器、模型无关的默认值：部署配置提供默认模型，工作区可覆盖。
export const DEFAULTS = {
  // 墙钟上限：死循环只能靠它兜住——到点 terminate 整个 worker 代并拒掉排队请求，下次请求
  // 再拉起。正常单次请求约 2.5 ms。
  requestTimeoutMs: 60000,
  // 服务只在整批 Intent 通过时才返回 queries；开启后会把没有 Error 的子集再降一次。
  retryAcceptedSubset: true,
  // 只读查询的墙钟上限与被取回的最大行数（node:sqlite 是同步 API，卡住只能靠 terminate）。
  queryTimeoutMs: 30000,
  queryMaxRows: 200,
  requireRunApproval: false,
};

/** 工作区 dari.json 里插件认得的声明。 */
export interface DataSeerDeclaration {
  businessPolicies?: unknown;
  onlinePolicy?: unknown;
  domain?: string;
  model?: string;
  dataFile?: string;
  requestTimeoutMs?: number;
  retryAcceptedSubset?: boolean;
  queryTimeoutMs?: number;
  queryMaxRows?: number;
  requireRunApproval?: boolean;
}

/** 部署 profile 的默认设置与宿主集成配置（VA 配置见 src/va.ts）。 */
export interface PluginConfig extends DataSeerDeclaration {
  /** Deployment-only vocabulary source for the existing capability tools. */
  intentRelease?:{store:string;domain:string};
  /** Deployment-only. Enables the isolated definition tool profile. */
  definitionAccess?:readonly {sessionId:string;domain:string;store:string;snapshot:string;
    tenant:string;permissions:string[];bindings:Record<string,string|number>;preview?:number;webDelivery?:{parallelApproval?:boolean;completion?:'verified'|'model';metrics?:boolean;scope?:{field:string;prefix:string;suffix:string};labels?:Record<string,string>}}[];
  /** `dialect` 缺省由 `postgresEnv` 推导；`uqlExecutor` 是导出 openUqlExecutor 的模块路径，供 uql 方言执行 */
  dari?: { service?:string; integration?:string; postgresEnv?:string; maxConcurrentExecutions?:number; dialect?:RemoteDialect; uqlExecutor?:string; locale?:'zh-CN'|'en-US' };
  /** 仅部署方配置的客户全名到别名的映射，不接受工作区文件覆盖。 */
  tenantAliases?: Readonly<Record<string, readonly string[]>>;
  vocabularyHelper?: boolean;
  vaPreset?: string;
  vaReasoningEffort?: string;
}

/** 解析后的运行设置：domain / model 是必需非空字符串，其余都有落点。 */
export interface Settings {
  intentRevision?:string;
  requestContract?:import('./request-contract.ts').RequestContract;
  businessPolicies?: unknown;
  onlinePolicy?: unknown;
  domain: string;
  model: string;
  dataFile: string | undefined;
  requestTimeoutMs: number;
  retryAcceptedSubset: boolean;
  queryTimeoutMs: number;
  queryMaxRows: number;
  requireRunApproval: boolean;
  workspaceRoot: string;
  workspaceFile: string;
}

interface WorkspaceConfigResult {
  root: string;
  file: string;
  declaration: DataSeerDeclaration;
  model: string | undefined;
  dataFile: string | undefined;
}

/** 使用最近的 dari.json，并以该文件所在目录解析相对路径。 */
export function loadWorkspaceConfig(root: string): WorkspaceConfigResult {
  let directory = resolve(root);
  for (;;) {
    const file = join(directory, 'dari.json');
    try {
      const declaration = JSON.parse(readFileSync(file, 'utf8')) as DataSeerDeclaration;
      if (!declaration || typeof declaration !== 'object' || Array.isArray(declaration)) {
        throw new Error('配置必须为对象');
      }
      const resolvePath = (value: unknown) =>
        typeof value === 'string' && value.length > 0 ? resolve(directory, value) : undefined;
      return {root, file, declaration, model: resolvePath(declaration.model), dataFile: resolvePath(declaration.dataFile)};
    } catch (cause) {
      if ((cause as NodeJS.ErrnoException).code !== 'ENOENT') {
        throw new Error("无法读取工作区配置，请联系部署管理员。", {cause});
      }
    }
    const parent = dirname(directory);
    if (parent === directory) return {root, file: join(root, 'dari.json'), declaration: {}, model: undefined, dataFile: undefined};
    directory = parent;
  }
}

/** 会话 → 工作区目录。工作区是**会话属性**（会话头里的 cwd），不是进程属性；
 *  取不到就报错，让会话把 cwd 带上。 */
export function workspaceRootFor(exec: WorkspaceProbe | undefined): { root: string; from: string } {
  const session = exec?.agent?.session;
  const probes: Array<[string, () => unknown]> = [
    ['session.meta.cwd', () => session?.meta?.cwd],
    ['session.header.cwd', () => session?.header?.cwd],
    ['session.cwd', () => session?.cwd],
  ];
  for (const [where, pick] of probes) {
    try {
      const value = pick();
      if (typeof value === 'string' && value.length > 0) return { root: value, from: where };
    } catch { /* 这一层取不到，试下一层 */ }
  }
  throw new Error(
    ' 无法确定当前会话的工作区目录（会话头里没有 cwd），因此不知道用哪个模型。'
    + '工作区是会话属性，来源是会话头的 cwd——请让会话带上它。',
  );
}

/** 把一个工作区解析成一份运行设置。缺 domain / model 时报错并给出补法。 */
export function resolveSettings(root: string, config: PluginConfig | undefined): Settings {
  const workspace = loadWorkspaceConfig(root);
  // 工作区显式声明 > 部署 profile 默认配置 > 通用默认值。
  const declared = Object.fromEntries(Object.entries(workspace.declaration).filter(([key, value]) =>
    Object.hasOwn(DEFAULTS, key) && value !== undefined));
  const settings: Settings = {
    ...DEFAULTS,
    ...Object.fromEntries(Object.entries(config ?? {}).filter(([key, value]) => Object.hasOwn(DEFAULTS, key) && value !== undefined)),
    ...declared,
    domain: workspace.declaration.domain ?? config?.domain ?? '',
    model: workspace.model ?? config?.model ?? '',
    dataFile: workspace.dataFile ?? config?.dataFile,
    workspaceRoot: root,
    workspaceFile: workspace.file,
    ...(Object.hasOwn(workspace.declaration,'businessPolicies')&&{businessPolicies:workspace.declaration.businessPolicies}),
    ...(Object.hasOwn(workspace.declaration,'onlinePolicy')&&{onlinePolicy:workspace.declaration.onlinePolicy}),
  };
  // 部署的执行审批策略由管理员控制。
  if(config?.requireRunApproval!==undefined)settings.requireRunApproval=config.requireRunApproval;
  if(typeof settings.requireRunApproval!=='boolean')throw new Error('requireRunApproval must be boolean');
  const missing: string[] = [];
  if (typeof settings.domain !== 'string' || settings.domain.length === 0) missing.push('domain');
  if (typeof settings.model !== 'string' || settings.model.length === 0) missing.push('model');
  if (missing.length > 0) {
    throw new Error(
      ` 当前部署及工作区未配置必要声明: ${missing.join(', ')}。`
      + '请联系部署管理员。',
    );
  }
  return settings;
}

/** 产物里有没有可直接导入的服务快照。 */
export function hasSnapshot(modelPath: string): boolean {
  try {
    const module = new wasmModule(readFileSync(modelPath));
    return wasmModule.customSections(module, 'telora.snapshot').length > 0;
  } catch (cause) {
    throw new Error(`cannot read the knowledge model ${modelPath}: ${errorText(cause)}`);
  }
}
