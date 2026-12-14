import {mkdir, mkdtemp, readFile, realpath, rename, rm, writeFile} from 'node:fs/promises';
import {isAbsolute, join, relative, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createExamRuntime, sessionName, waitForItems} from './runtime.ts';
import {connect, DshPort} from './dsh-port.ts';
import {NextAgentPort} from './nextagent-port.ts';
import {runDecisions} from './decisions.ts';
import {defaultProfile, parseProfile, type Profile} from './profile.ts';
import {questionKey, renderReport, type Assessment, type Row} from './report.ts';
import {taskPlan, type TaskFile} from './questions.ts';

export const inject = ['tools', 'systemPrompt'];

const output = {
  schema: {type: 'object', additionalProperties: true},
  render: (_args, value) => [{type: 'text', text: JSON.stringify(value, null, 2)}],
};
const itemId = {type: 'string'};
const decision = {oneOf: [
  {type: 'object', properties: {kind: {const: 'Advance'}},
    required: ['kind'], additionalProperties: false},
  {type: 'object', properties: {
    kind: {const: 'AnswerClarificationRequest'}, advance: {type: 'boolean'},
    items: {type: 'array', minItems: 1, items: {
      type: 'object', properties: {item_id: itemId, answers: {type: 'object', additionalProperties: {type: 'string'}}},
      required: ['item_id', 'answers'], additionalProperties: false,
    }},
  }, required: ['kind', 'items'], additionalProperties: false},
  {type: 'object', properties: {kind: {const: 'Approve'}, item_id: itemId, decision: {enum: ['Allow', 'Reject']}},
    required: ['kind', 'item_id', 'decision'], additionalProperties: false},
  ...['Follow', 'Unfollow'].map(kind => ({
    type: 'object', properties: {kind: {const: kind}}, required: ['kind'], additionalProperties: false,
  })),
]};

function connectionSchema(kind: string, key: string, extra: Record<string, object> = {}) {
  return {
    type: 'object',
    properties: {kind: {const: kind}, [key]: key === 'port' ? {type: 'integer', minimum: 1, maximum: 65535} : {type: 'string'}, workspace_dir: {type: 'string'}, ...extra},
    required: ['kind', key],
    additionalProperties: false,
  };
}

function sessionSchema(field: string, required: boolean) {
  return {
    type: 'object',
    minProperties: 1,
    additionalProperties: {
      type: 'object',
      properties: {connection: {type: 'string'}, [field]: {type: 'string'}},
      required: required ? ['connection', field] : ['connection'],
      additionalProperties: false,
    },
  };
}

function sessionWorkspace(root: string, path: string) {
  if (typeof path !== 'string' || !path || isAbsolute(path) || path.split(/[\\/]/).includes('..')) {
    throw Error('ws_rpath 须为 workspace_dir 下的相对路径');
  }
  return resolve(root, path);
}

function isLocal(base: string) {
  return ['127.0.0.1', 'localhost', '[::1]'].includes(new URL(base).hostname);
}

async function prepareLocalWorkspace(root: string, cwd: string) {
  await mkdir(root, {recursive: true});
  const actualRoot = await realpath(root);
  let directory = actualRoot;
  for (const part of relative(root, cwd).split('/').filter(Boolean)) {
    const next = join(directory, part);
    await mkdir(next, {recursive: true});
    directory = await realpath(next);
    const offset = relative(actualRoot, directory);
    if (isAbsolute(offset) || offset === '..' || offset.startsWith('../')) {
      throw Error('ws_rpath 指向 workspace_dir 以外');
    }
  }

}

export function apply(ctx) {
  ctx.systemPrompt.section({
    name: 'exam-tools',
    order: 100,
    interpolate: false,
    text: [
      '用 exam_connect 的对象键命名连接。kind 为 local-dsh-port 时填 port，工作区默认是部署目录下的 exam_ws。kind 为 dsh 时填 url，工作区默认是考官工作区下的 .exam-ws。kind 为 nextagent 时填 url，可选 agentId；该连接不接受 workspace_dir，也不为会话指定工作区。回执的 driver 标明考生框架。',
      '用 exam_create_sessions 的对象键命名考生会话。每项填 connection，ws_rpath 默认是会话名。显式指定相同的相对路径可共用工作区。会话名在当前考官会话内唯一。',
      '用 exam_attach_sessions 接入已有会话，每项填 connection 和 session_id。exam_list_managed_sessions 查看管理中的会话。',
      '创建或接入会话成功后即可用 exam_enqueue_tasks 追加任务，作答时也可追加到队尾，当前问继续作答。任务按数组顺序排列，path 相对于考官工作区，name 可以重复。_OPENING 通常放首位，文件全文作为一问。入队只追加，成功返回 sessions:[{session_name,queued}]，queued 是该会话的新增任务数。插件未设条数上限，可一次入队整卷。先解析全部文件再追加；追加阶段某会话失败时，其他会话可能已追加。',
      '首次用 exam_decide({items:{s1:{kind:"Advance"}}}) 派发队列首项，有 _OPENING 就先派开场白。作答中和有阻塞待办时拒绝 Advance。收到 Completed 后推进一次，未收到新的 Completed 前勿再次推进。澄清或审批待办优先处理。decisions 中 progress 为 dispatched 表示已派发，为 finished 表示队列耗尽并自动取消关注。再次入队后直接用 Advance 派发并恢复关注。',
      '按 pending 数组处理全部待办。session_name 是具名会话名，item_id 是待办 ID，kind 是 Completed、Clarification 或 Approval。context 记录从 0 开始的 task_index、task_id、从 0 开始的 question_number 和包含首问的 question_count，未绑定任务时可为 null。省略 items 表示等待，timeout 为 0–300 秒，默认 300。',
      '多条澄清优先用一个 AnswerClarificationRequest，items 逐条填写 item_id 和按问题 ID 索引的 answers。普通澄清省略 advance 或传 false，可只回复部分待办。只有当前文件还有追问时，才可回答全部澄清并附 advance: true。单问题在完成后用 Advance 进入下一文件。',
      '临时单题也用任务文件入队。手动 ask、submit、ack 已移除。先检查整个 pending，按会话汇总本轮所有可处理的待办，尽可能用一次 exam_decide 调用提交。重复处理后续回执，直到每个会话都返回 finished。暂时无待办时调用 exam_decide({}) 等待。',
      '创建考生前可用 exam_configure({path: "profiles/exam.json"}) 加载本轮配置。',
      '所有考生完成后调用 exam_report({})，在配置的目录生成报告。可用 sessions 指定会话。',
      '审批用 Approve，item_id 填审批待办 ID，decision 仅接受 Allow 或 Reject，区分大小写。Unfollow 取消关注，Follow 主动关注。',
    ].join('\n'),
  });
  const repository = fileURLToPath(new URL('../../../../../', import.meta.url));
  type Connection = {runtime: ReturnType<typeof createExamRuntime>; base: string; workspaceDir: string; driver: 'dsh' | 'nextagent'};
  type Examiner = {connections: Map<string, Connection>; sessions: Map<string, string>; reportFilename?: string; configuration?: {path: string; profile: Profile}};
  const examiners = new Map<string, Examiner>();

  function examiner(exec): Examiner {
    const id = exec?.agent?.session?.id;
    if (!id) throw Error('无法识别考官会话');
    let state = examiners.get(id);
    if (!state) {
      state = {connections: new Map(), sessions: new Map()};
      examiners.set(id, state);
    }
    return state;
  }

  ctx.effect(() => () => {
    for (const state of examiners.values()) {
      for (const {runtime} of state.connections.values()) runtime.close();
    }
    examiners.clear();
  });

  // 工具回执必须能无损序列化为 JSON，剔除值为 undefined 的字段。
  function compact(value) {
    if (Array.isArray(value)) return value.map(compact);
    if (value && typeof value === 'object') {
      return Object.fromEntries(Object.entries(value).filter(([, item]) => item !== undefined).map(([key, item]) => [key, compact(item)]));
    }
    return value;
  }

  async function dispatch(connection: Connection, method: string, path: string, session, payload, signal?: AbortSignal) {
    signal?.throwIfAborted();
    const {code, body} = await connection.runtime.dispatch(method, path, session, payload, signal);
    if (code >= 400 || body.error) throw Error(body.error ?? 'HTTP ' + code);
    return compact(body);
  }

  async function manageSessions(entries, exec, attach: boolean) {
    const state = examiner(exec);
    const requests = Object.entries(entries).map(([name, value]) => {
      const spec = value as {connection: string; ws_rpath?: string; session_id?: string};
      sessionName(name);
      const connection = state.connections.get(spec.connection);
      if (!connection) throw Error('连接不存在：' + spec.connection);
      if (state.sessions.has(name)) throw Error('会话名已存在：' + name);
      // NextAgent 的工作区由框架决定，不传 cwd。
      const cwd = attach || connection.driver === 'nextagent' ? undefined : sessionWorkspace(connection.workspaceDir, spec.ws_rpath ?? name);
      return {name, spec, connection, cwd};
    });
    for (const {name, spec} of requests) state.sessions.set(name, spec.connection);
    const sessions = await Promise.all(requests.map(async ({name, spec, connection, cwd}) => {
      try {
        if (cwd && isLocal(connection.base)) await prepareLocalWorkspace(connection.workspaceDir, cwd);
        const result = await dispatch(connection, 'POST', attach ? '/attach' : '/new-session', name,
          attach ? {sessionId: spec.session_id} : {cwd, title: name, agentPreset: state.configuration?.profile.agentPreset}, exec?.signal);
        // NextAgent 的工作区由框架决定，回执不带 cwd。
        const {cwd: createdCwd, ...rest} = result;
        return {name, connection: spec.connection, driver: connection.driver, ...(connection.driver === 'nextagent' ? rest : result)};
      } catch (error) {
        state.sessions.delete(name);
        return {name, connection: spec.connection, error: error.message};
      }
    }));
    return {sessions};
  }

  const tools = [{
    name: 'exam_connect',
    timeoutMs: 10_000,
    description: '建立具名考生连接。DSH 考生可按本机端口或登录 URL 连接，NextAgent 考生按服务地址连接。',
    parameters: {
      type: 'object',
      minProperties: 1,
      additionalProperties: {oneOf: [
        connectionSchema('dsh', 'url'),
        connectionSchema('local-dsh-port', 'port'),
        connectionSchema('nextagent', 'url', {agentId: {type: 'string', minLength: 1}}),
      ]},
    },
    output,
    async execute(entries, exec) {
      const state = examiner(exec);
      const callerWorkspace = exec?.agent?.session?.header?.cwd;
      const requests = Object.entries(entries).map(([name, value]) => {
        sessionName(name);
        if (state.connections.has(name)) throw Error('连接名已存在：' + name);
        const spec = value as {kind: string; url?: string; port?: number; workspace_dir?: string; agentId?: string};
        let deployment: string | undefined;
        if (spec.kind === 'local-dsh-port') {
          if (!Number.isInteger(spec.port) || spec.port < 1 || spec.port > 65535) throw Error('port 须为 1 至 65535 的整数');
          deployment = join(repository, '.deploy', String(spec.port));
        } else if (spec.kind !== 'dsh' && spec.kind !== 'nextagent') {
          throw Error('未知连接类型：' + spec.kind);
        }
        if (spec.kind === 'nextagent' && spec.workspace_dir !== undefined) throw Error('NextAgent 连接不接受 workspace_dir，稿件配置由考生侧部署自举');
        // NextAgent 的工作区由框架决定，这里只用占位路径满足 DSH 侧的目录约束。
        const workspaceDir = spec.kind === 'nextagent' ? callerWorkspace ?? '/'
          : spec.workspace_dir ?? (deployment ? join(deployment, 'exam_ws') : callerWorkspace && join(callerWorkspace, '.exam-ws'));
        if (typeof workspaceDir !== 'string' || !isAbsolute(workspaceDir)) throw Error('workspace_dir 需要绝对路径');
        return {name, spec, deployment, workspaceDir: resolve(workspaceDir)};
      });
      const connections = await Promise.all(requests.map(async ({name, spec, deployment, workspaceDir}) => {
        try {
          const signal = exec?.signal;
          if (spec.kind === 'nextagent') {
            if (!spec.url?.trim()) throw Error('NextAgent 连接需要 url');
            const port = new NextAgentPort({url: spec.url.trim(), agentId: spec.agentId});
            const probe = await fetch(spec.url.trim().replace(/\/+$/, '') + '/api/v1/health', {signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(5000)]) : AbortSignal.timeout(5000)});
            await probe.body?.cancel();
            if (!probe.ok) throw Error('NextAgent 连接验证失败（HTTP ' + probe.status + '）');
            if (state.connections.has(name)) throw Error('连接名已存在：' + name);
            const runtime = createExamRuntime({port, defaultCwd: workspaceDir});
            state.connections.set(name, {runtime, base: spec.url.trim(), workspaceDir, driver: 'nextagent'});
            return {name, driver: 'nextagent', base: spec.url.trim(), workspace_mode: 'agent-defined'};
          }
          const url = deployment
            ? (await readFile(join(deployment, 'dsh', 'token'), {encoding: 'utf8', signal})).trim()
            : spec.url;
          if (deployment) {
            const address = URL.parse(url);
            if (!address || !isLocal(address.origin) || Number(address.port) !== spec.port || !address.searchParams.get('token')) {
              throw Error('部署登录 URL 无效或与指定端口不匹配');
            }
          }
          const credentials = await connect(url, signal);
          signal?.throwIfAborted();
          if (state.connections.has(name)) throw Error('连接名已存在：' + name);
          const runtime = createExamRuntime({port: new DshPort(() => credentials, workspaceDir)});
          state.connections.set(name, {runtime, base: credentials.base, workspaceDir, driver: 'dsh'});
          return {name, driver: 'dsh', base: credentials.base, workspace_dir: workspaceDir};
        } catch (error) {
          return {name, error: error.message};
        }
      }));
      return {connections};
    },
  }, {
    name: 'exam_list_managed_sessions',
    description: '列出当前考官管理的具名考生会话、所属连接及关注状态。',
    parameters: {type: 'object', properties: {}, additionalProperties: false},
    output,
    async execute(_args, exec) {
      const state = examiner(exec);
      const entries = await Promise.all([...state.connections].map(async ([name, connection]) => {
        const body = await dispatch(connection, 'GET', '/sessions', undefined, undefined, exec?.signal);
        return body.sessions.map(session => ({...session, connection: name}));
      }));
      return {sessions: entries.flat()};
    },
  }, {
    name: 'exam_decide',
    timeoutMs: 305_000,
    description: '尽可能在一次调用中提交 pending 里所有可处理的待办，再等待下一批。items 以具名会话名为键。每个会话提交一个决定，多条澄清放入 AnswerClarificationRequest.items。省略 items 表示等待。',
    parameters: {
      type: 'object',
      properties: {
        items: {
          type: 'object',
          description: '以会话名为键的对象，例如 {"R1m":{"kind":"AnswerClarificationRequest","items":[{"item_id":"待办 ID","answers":{"bucket":"按自然日"}}]}}。澄清条目数组放在对应会话的决定内。',
          additionalProperties: decision,
        },
        timeout: {type: 'number', minimum: 0, maximum: 300},
      },
      additionalProperties: false,
    },
    output,
    execute({items = {}, timeout = 300}, exec) {
      if (!Number.isFinite(timeout) || timeout < 0 || timeout > 300) throw Error('timeout 须在 0 至 300 秒之间');
      const state = examiner(exec);
      return runDecisions({
        items, timeout,
        request(method, path, session, payload) {
          const connection = state.connections.get(state.sessions.get(session));
          if (!connection) throw Error('会话未接入：' + session);
          return dispatch(connection, method, path, session, payload, exec?.signal);
        },
        wait: timeout => waitForItems(timeout, () => {
          const pending = [...state.connections].map(([connection, {runtime}]) => {
            const {active, items} = runtime.pending();
            return {active, items: items.map(item => ({...item, connection}))};
          });
          return {active: pending.some(entry => entry.active), items: pending.flatMap(entry => entry.items)};
        }, exec?.signal),
      });
    },
  }, {
    name: 'exam_attach_sessions',
    timeoutMs: 15_000,
    description: '按具名会话名、连接名和 DSH 会话 ID 接入既有考生会话。',
    parameters: sessionSchema('session_id', true),
    output,
    execute: (entries, exec) => manageSessions(entries, exec, true),
  }, {
    name: 'exam_enqueue_tasks',
    description: '将任务按顺序追加到具名会话。path 相对于考官工作区，_OPENING 使用文件全文。',
    parameters: {
      type: 'object', minProperties: 1,
      additionalProperties: {
        type: 'array', minItems: 1,
        items: {
          type: 'object',
          properties: {name: {type: 'string', minLength: 1}, path: {type: 'string', minLength: 1}},
          required: ['name', 'path'],
          additionalProperties: false,
        },
      },
    },
    output,
    async execute(entries: Record<string, TaskFile[]>, exec) {
      const state = examiner(exec);
      const requests = Object.entries(entries).map(([session, tasks]) => {
        const connection = state.connections.get(state.sessions.get(session));
        if (!connection) throw Error('会话未接入：' + session);
        return {session, connection, plan: taskPlan(exec?.agent?.session?.header?.cwd, tasks)};
      });
      const sessions = await Promise.all(requests.map(async ({session, connection, plan}) => ({
        session_name: session,
        ...await dispatch(connection, 'POST', '/enqueue-tasks', session, {plan}, exec?.signal),
      })));
      return {sessions};
    },
  }, {
    name: 'exam_configure',
    description: '从考官工作区读取本轮的统计及评分 JSON 配置。',
    parameters: {
      type: 'object', additionalProperties: false, required: ['path'],
      properties: {path: {type: 'string', minLength: 1}},
    },
    output,
    async execute({path}, exec) {
      const state = examiner(exec);
      const cwd = exec?.agent?.session?.header?.cwd;
      if (typeof cwd !== 'string' || !isAbsolute(cwd)) throw Error('无法识别考官工作区');
      if (isAbsolute(path)) throw Error('配置路径须相对于考官工作区');
      const root = await realpath(cwd);
      const file = await realpath(resolve(root, path));
      const offset = relative(root, file);
      if (offset === '..' || offset.startsWith('../') || isAbsolute(offset)) throw Error('配置须位于考官工作区内');
      const profile = parseProfile(await readFile(file, {encoding: 'utf8', signal: exec?.signal}));
      if (state.sessions.size) throw Error('请在创建或接入考生会话前加载配置');
      state.configuration = {path: offset, profile};
      return {path: offset, version: profile.version};
    },
  }, {
    name: 'exam_report',
    timeoutMs: 120_000,
    description: '生成带时间戳的考官报告，汇总考生会话的逐问耗时及各阶段工具调用。',
    parameters: {
      type: 'object', additionalProperties: false,
      properties: {
        sessions: {type: 'array', minItems: 1, uniqueItems: true, items: {type: 'string'}},
        assessments: {type: 'array', items: {
          type: 'object', additionalProperties: false,
          required: ['session', 'task_index', 'question_number', 'verdict'],
          properties: {session: {type: 'string'}, task_index: {type: 'integer', minimum: 0},
            question_number: {type: 'integer', minimum: 0},
            verdict: {enum: ['correct', 'incorrect', 'incomplete']}, reason: {type: 'string'}},
        }},
      },
    },
    output,
    async execute({sessions, assessments = []}, exec) {
      const state = examiner(exec);
      const workspace = exec?.agent?.session?.header?.cwd;
      if (typeof workspace !== 'string' || !isAbsolute(workspace)) throw Error('无法识别考官工作区');
      const profile = state.configuration?.profile ?? defaultProfile;
      const rows: Row[] = [];
      for (const session of sessions ?? state.sessions.keys()) {
        const connection = state.connections.get(state.sessions.get(session));
        if (!connection) throw Error('会话未接入：' + session);
        const report = await dispatch(connection, 'GET', '/report', session, {profile}, exec?.signal);
        rows.push(...report.rows.map(row => ({...row, session})));
      }
      const keys = new Set(rows.map(row => questionKey(row.session, row.task_index, row.question_number)));
      const verdicts = new Map<string, Assessment>();
      for (const {session, task_index, question_number, verdict, reason} of assessments) {
        const key = questionKey(session, task_index, question_number);
        if (!keys.has(key) || verdicts.has(key)) throw Error('判定题项不存在或重复：' + key);
        verdicts.set(key, {verdict, reason});
      }
      if (!state.reportFilename) {
        const now = new Date();
        const pad = (value: number) => String(value).padStart(2, '0');
        const date = [now.getFullYear(), pad(now.getMonth() + 1), pad(now.getDate())].join('');
        const time = [now.getHours(), now.getMinutes(), now.getSeconds()].map(pad).join('');
        state.reportFilename = 'exam-' + date + '-' + time + '.md';
      }
      const directory = resolve(workspace, profile.reportDir ?? '.');
      const path = join(directory, state.reportFilename);
      await mkdir(directory, {recursive: true});
      const temporary = await mkdtemp(join(directory, '.exam-report-'));
      try {
        const draft = join(temporary, state.reportFilename);
        await writeFile(draft, renderReport(rows, profile, state.configuration?.path, verdicts),
          {encoding: 'utf8', signal: exec?.signal});
        exec?.signal?.throwIfAborted();
        await rename(draft, path);
      } finally {
        await rm(temporary, {recursive: true, force: true});
      }
      return {path, questions: rows.length};
    },
  }, {
    name: 'exam_create_sessions',
    timeoutMs: 15_000,
    description: '并行创建具名会话。每项指定 connection，ws_rpath 默认是具名会话名。',
    parameters: sessionSchema('ws_rpath', false),
    output,
    execute: (entries, exec) => manageSessions(entries, exec, false),
  }];
  for (const tool of tools) {
    const dispose = ctx.tools.register(tool);
    if (typeof dispose === 'function') ctx.effect(() => dispose);
  }
}
