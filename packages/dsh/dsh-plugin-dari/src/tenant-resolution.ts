import {
  createExecutor, isRecord, OBJECT_OUTPUT, resolveDialect, workspaceSnapshot,
  type Knowledge, type PluginConfig, type ToolDefinition, type ToolExec,
} from '@local/dari-model';

type Candidate = {id: string; name: string; match: 'exact' | 'alias' | 'short' | 'fuzzy'};
type Status = 'unique' | 'ambiguous' | 'suggestion' | 'not_found' | 'incomplete' | 'unavailable';
const instructions: Record<Status, string> = {
  unique: '说明原称呼对应的登记全名，使用该租户的精确身份，保留原有归属、时间和权限范围。不要改成包含匹配。',
  ambiguous: '有多个可能的租户，仅展示候选供用户确认。不要自动选择或合并。',
  suggestion: '仅为相似拼写。先请用户确认登记全名，不能直接作为查询条件。',
  not_found: '当前目录没有匹配的租户。请用户核对名称，不要视为业务记录为零。',
  incomplete: '目录读取未覆盖所有候选，无法确认唯一身份。请用户补充登记全名或租户标识。',
  unavailable: '当前工作区不能使用租户候选查询。请用户确认准确名称或标识，保留所有原有约束。',
};
const result = (status: Status, candidates: Candidate[] = []) =>
  ({status, candidates: candidates.slice(0, 5), more: candidates.length > 5, instruction: instructions[status]});

const normalize = (text: string) => text.normalize('NFKC').toLowerCase().replace(/\s+/gu, '');
const stem = (text: string) => text.replace(/(?:股份有限公司|有限责任公司|有限公司|股份公司|集团公司|公司|集团)$/u, '');

// One insertion, deletion, substitution or transposition is a spelling hint only.
// Short fragments and the common legal suffix alone are not evidence of a typo.
function similar(a: string, b: string): boolean {
  const x = Array.from(a), y = Array.from(b);
  if (Math.min(x.length, y.length) < 3 || Math.abs(x.length - y.length) > 1) return false;
  let i = 0;
  while (i < x.length && x[i] === y[i]) i++;
  const equalTail = (p: number, q: number) => x.slice(p).join('') === y.slice(q).join('');
  if (x.length !== y.length) return equalTail(i + Number(x.length > y.length), i + Number(y.length > x.length));
  return equalTail(i + 1, i + 1) ||
    (x[i] === y[i + 1] && x[i + 1] === y[i] && equalTail(i + 2, i + 2));
}

function matchDirectory(input: string, rows: Record<string, unknown>[], aliases: PluginConfig['tenantAliases']) {
  const key = normalize(input), short = stem(key);
  const matches: Candidate[] = [];
  const seen = new Set<string>();
  for (const {id, name} of rows) {
    if (typeof id !== 'string' || !id || typeof name !== 'string' || !name.trim() ||
        id.length > 160 || name.length > 256 || /[\p{Cc}\p{Cf}]/u.test(id + name)) return result('incomplete');
    if (seen.has(id)) return result('incomplete');
    seen.add(id);
    const registered = normalize(name), title = stem(registered);
    const configured = aliases && Object.hasOwn(aliases, name) ? aliases[name] : [];
    const match = registered === key ? 'exact'
      : configured.some(alias => normalize(alias) === key) ? 'alias'
      : (key === short || registered !== title) && title.includes(short) ? 'short'
      : similar(key, registered) || similar(short, title) ? 'fuzzy' : undefined;
    if (match) matches.push({id, name, match});
  }
  // Full names take precedence over longer names that merely contain them.
  // An explicit alias colliding with a registered name still needs confirmation.
  const exact = matches.some(c => c.match === 'exact');
  const strong = matches.filter(c => c.match === 'exact' || c.match === 'alias' || (!exact && c.match === 'short'));
  if (strong.length) return result(strong.length === 1 ? 'unique' : 'ambiguous', strong);
  return result(matches.length ? 'suggestion' : 'not_found', matches);
}

// This adapter requires the published, unscoped IC tenant directory. A scoped
// model, custom integration or another dialect must not fall back to local SQL.
export async function resolveTenant(knowledge: Knowledge, config: PluginConfig, exec: ToolExec, name: string) {
  exec.signal?.throwIfAborted();
  if (typeof name !== 'string' || name.length > 128 || /[\p{Cc}\p{Cf}]/u.test(name) ||
      (stem(normalize(name)).match(/[\p{Letter}\p{Number}]/gu)?.length ?? 0) < 2) {
    throw Error('请提供可区分的租户全名、简称或别名，至少包含两个有效字符。');
  }
  try {
    const remote = config.dari;
    if (remote?.service || remote?.integration || remote?.postgresEnv || remote?.uqlExecutor ||
        resolveDialect({dialect: remote?.dialect}) !== 'Sqlite' || config.requireRunApproval) return result('unavailable');
    const entry = knowledge.ensureWorkspace(exec);
    const stamp = workspaceSnapshot(entry);
    const {queryMaxRows, queryTimeoutMs} = entry.settings;
    if (!stamp || !Number.isSafeInteger(queryMaxRows) || queryMaxRows < 1 ||
        !Number.isSafeInteger(queryTimeoutMs) || queryTimeoutMs < 1) return result('unavailable');
    const directory = (await knowledge.ensureIndex(entry)).knowledge.datasets.tenant;
    exec.signal?.throwIfAborted();
    const fields = directory?.fields;
    if (directory?.source !== 'V_TENANT' || !Array.isArray(directory.scope) || directory.scope.length ||
        !isRecord(fields) || !isRecord(fields.id) || !isRecord(fields.name) ||
        fields.id.column !== 'REL_TENANT_ID' || fields.name.column !== 'TENANT_NAME') return result('unavailable');

    // Fresh read-only handle per invocation, so a replaced database cannot be
    // mistaken for a previously opened SQLite connection at the same path.
    const limit = Math.min(200, queryMaxRows);
    const executor = createExecutor(entry.settings, () => {});
    exec.signal?.addEventListener('abort', executor.dispose, {once: true});
    try {
      const page = await executor.send(
        'SELECT REL_TENANT_ID AS id, TENANT_NAME AS name FROM V_TENANT LIMIT ?',
        [limit + 1], exec.signal, limit);
      exec.signal?.throwIfAborted();
      if (workspaceSnapshot(knowledge.ensureWorkspace(exec)) !== stamp) return result('unavailable');
      if (page.truncated) return result('incomplete');
      return matchDirectory(name, page.rows, config.tenantAliases);
    } finally {
      exec.signal?.removeEventListener('abort', executor.dispose);
      executor.dispose();
    }
  } catch {
    exec.signal?.throwIfAborted();
    return result('unavailable');
  }
}

export function createTenantTool(knowledge: Knowledge, config: PluginConfig): ToolDefinition {
  return {
    name: 'dari_resolve_tenant',
    description: 'Resolve a company or customer name against this IC workspace before filtering by tenant. Pass the original full name, short name or alias. Only unique can establish a tenant. For ambiguous or spelling suggestions ask the user. This lookup never changes the analysis or its scope.',
    parameters: {type:'object', properties:{name:{type:'string', minLength:2, maxLength:128}}, required:['name'], additionalProperties:false},
    output: {schema:OBJECT_OUTPUT, render:(_args:never, value:unknown) => [{type:'text', text:JSON.stringify(value)}]},
    async execute(raw: unknown, exec) {
      if (!isRecord(raw) || !Object.hasOwn(raw,'name') || Object.keys(raw).length !== 1 || typeof raw.name !== 'string')
        throw Error('仅接受租户名称 name。');
      return resolveTenant(knowledge, config, exec, raw.name);
    },
  };
}
