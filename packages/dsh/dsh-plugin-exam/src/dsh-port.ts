import type {CandidatePort, PortEvent, PortQuestion, PortSnapshot, PortTimelineEvent} from './port.ts';
import {randomUUID} from 'node:crypto';

type DshSocket = WebSocket & {clientId?: string};
type Subscription = {clientId(): string | undefined; reconnect(): void};
type DshSocketOptions = {headers: Record<string, string>};
type DshSocketConstructor = new (url: string, options: DshSocketOptions) => DshSocket;
// 每次订阅时取当前全局 WebSocket，便于测试替换。
const dshWebSocket = () => (globalThis as any).WebSocket as DshSocketConstructor;

// DSH 考生驱动。协议细节：/api/<method> RPC、/api/remote.mux WebSocket 事件流、
// $events/result 回投待办结论、session/events 分页拉取轨迹。

export type DshCredentials = {base: string; cookie?: string};

async function rpc(state: DshCredentials, method: string, body: object, signal?: AbortSignal) {
  const res = await fetch(`${state.base}/api/${method}`, {
    method: 'POST',
    signal,
    headers: { 'content-type': 'application/json', cookie: state.cookie ?? '' },
    body: JSON.stringify({ type: 'client-request', rpcId: randomUUID(), method, payload: { args: { request: body } } }),
  });
  if (res.status === 401) throw new Error('401 未认证');
  const json = JSON.parse(await res.text());
  if (!json.result?.ok) throw new Error(`${method}: ${json.result?.error?.code ?? 'unknown'} ${json.result?.error?.message ?? ''}`);
  return json.result.value;
}

const textOf = (ev) => {
  const content = ev?.data?.message?.content ?? ev?.data?.content;
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.filter((p) => p?.type === 'text').map((p) => p.text).join('');
  return '';
};

function findQuestions(node): PortQuestion[] | undefined {
  const queue = [node];
  while (queue.length) {
    const item = queue.shift();
    if (!item || typeof item !== 'object') continue;
    if (Array.isArray(item.questions) && item.questions.length && item.questions[0]?.id) {
      return item.questions.map((q) => ({
        id: String(q.id), text: String(q.question ?? q.header ?? q.id),
        options: (q.options ?? []).map((o) => o.label ?? String(o)), multiSelect: Boolean(q.multiSelect),
      }));
    }
    for (const value of Object.values(item)) if (value && typeof value === 'object') queue.push(value);
  }
  return undefined;
}

function findApproval(node) {
  const queue = [node];
  while (queue.length) {
    const item = queue.shift();
    if (!item || typeof item !== 'object') continue;
    if (item.toolName) {
      return {
        toolName: String(item.toolName),
        reason: String(item.reason ?? item.displayReason ?? ''),
      };
    }
    for (const value of Object.values(item)) if (value && typeof value === 'object') queue.push(value);
  }
  return undefined;
}

export class DshPort implements CandidatePort {
  private readonly loadState: () => DshCredentials;
  private readonly workspaceDir?: string | null;
  constructor(loadState: () => DshCredentials, workspaceDir?: string | null) {
    this.loadState = loadState;
    this.workspaceDir = workspaceDir;
  }

  async createSession(spec: {title?: string; agentPreset?: string; cwd?: string | null}) {
    const created = await rpc(this.loadState(), 'session/create',
      {cwd: spec.cwd ?? this.workspaceDir, agentPreset: spec.agentPreset}, AbortSignal.timeout(5000));
    let title;
    let title_error;
    if (spec.title) {
      try { title = (await rpc(this.loadState(), 'session/rename', {sessionId: created.sessionId, title: spec.title}, AbortSignal.timeout(5000))).title; }
      catch (error) { title_error = String(error?.message ?? error); }
    }
    return {sessionId: created.sessionId, workspace: spec.cwd ?? this.workspaceDir ?? null, title, title_error};
  }

  async attachSession(sessionId: string) {
    const view = await rpc(this.loadState(), 'session/state', {sessionId}, AbortSignal.timeout(5000));
    const phase = view.running || view.queue?.length || view.pendingInput?.length ? 'running' as const : 'idle' as const;
    return {phase, cursor: Number(view.cursor ?? 0), workspace: view.cwd ?? view.header?.cwd ?? null};
  }

  async snapshot(sessionId: string, signal?: AbortSignal): Promise<PortSnapshot> {
    const view = await rpc(this.loadState(), 'session/state', {sessionId}, signal ? AbortSignal.any([signal, AbortSignal.timeout(5000)]) : AbortSignal.timeout(5000));
    return {running: Boolean(view.running || view.queue?.length || view.pendingInput?.length), cursor: view.cursor};
  }

  async sendPrompt(sessionId: string, requestId: string, text: string) {
    await rpc(this.loadState(), 'session/prompt', {
      requestId, sessionId, mode: 'queue', content: [{type: 'text', text}], clientTimeZone: 'Asia/Shanghai',
    }, AbortSignal.timeout(5000));
  }

  subscribe(sessionId: string, sink: (event: PortEvent) => void) {
    // 事件流必须能自愈：DSH 重启会关掉旧的 WebSocket，不重连就再也收不到澄清请求。
    let ws: DshSocket | undefined;
    let stopped = false;
    this.subscriptions.set(sessionId, {
      clientId: () => ws?.clientId,
      reconnect: () => { if (ws?.clientId) ws.close(); },
    });
    const open = () => {
      if (stopped) return;
      // 每次重连都重新读 state：cookie 可能已更换。
      const fresh = this.loadState();
      const socket = new (dshWebSocket())(
        `${fresh.base.replace(/^http/, 'ws')}/api/remote.mux`, { headers: { cookie: fresh.cookie ?? '' } });
      ws = socket;
      socket.addEventListener('open', () => socket.send(JSON.stringify({ type: 'open', streamId: randomUUID(), endpoint: '$events', payload: { args: {} } })));
      socket.addEventListener('message', (message) => {
        if (socket !== ws) return;
        let frame;
        try { frame = JSON.parse(String(message.data)); } catch { return; }
        const value = frame?.value;
        if (!value) return;
        if (value.type === 'ready') { socket.clientId = value.clientId; return; }
        if (value.type === 'cancel') { sink({type: 'pending-cancelled', pendingId: String(value.eventId)}); return; }
        if (value.type !== 'waterfall' || !socket.clientId || String(value.agentId ?? value.request?.agentId) !== sessionId) return;
        if (value.event === 'user-questions/request') {
          const questions = findQuestions(value.request);
          if (questions) sink({type: 'question-raised', pendingId: String(value.eventId), questions});
        } else if (value.event === 'approval/request') {
          const view = findApproval(value.request);
          if (view) sink({type: 'approval-raised', pendingId: String(value.eventId), toolName: view.toolName, reason: view.reason});
        }
      });
      socket.addEventListener('error', () => { try { socket.close(); } catch {} });
      socket.addEventListener('close', () => {
        if (socket !== ws) return;
        ws = undefined;
        if (!stopped) {
          sink({type: 'stream-broken'});
          setTimeout(open, 1000);
        }
      });
    };
    open();
    return () => { stopped = true; this.subscriptions.delete(sessionId); try { ws?.close(); } catch {} };
  }

  recoverPending(sessionId: string) {
    this.subscriptions.get(sessionId)?.reconnect();
  }

  async settle(sessionId: string, cursor: number, timeoutMs: number) {
    const result = await rpc(this.loadState(), 'session/wait', {
      sessionId, afterSeq: cursor, timeoutMs, maxMessages: 20,
    }, AbortSignal.timeout(timeoutMs + 3000));
    const state = result.state;
    if (result.reason === 'input-required' || state.pendingInput?.length) return {phase: 'pending' as const};
    if (result.reason === 'idle' && !state.queue?.length && state.cursor > cursor) {
      return {phase: 'idle' as const, reply: result.output.records.map((record) => textOf(record.event)).find(Boolean) ?? ''};
    }
    return {phase: 'running' as const};
  }

  private async result(clientId: string | undefined, eventId: string, value: unknown) {
    const res = await fetch(`${this.loadState().base}/api/$events/result`, {
      signal: AbortSignal.timeout(5000),
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: this.loadState().cookie ?? '' },
      body: JSON.stringify({ type: 'client-request', rpcId: randomUUID(), method: '$events/result',
        payload: { args: { clientId, eventId, outcome: { kind: 'result', value } } } }),
    });
    const text = await res.text().catch(() => '');
    let body;
    try { body = JSON.parse(text); } catch { body = undefined; }
    if (!res.ok || body?.result?.ok !== true) {
      throw new Error(`回答未被接受（HTTP ${res.status}）：${(body?.result?.error?.message ?? text).slice(0, 200)}`);
    }
  }

  async answerQuestion(sessionId: string, pendingId: string, answers: Record<string, string>) {
    // DSH 的问题带原始 id，这里保持原样回投。
    const value = Object.entries(answers).map(([id, custom]) => ({id, selected: [], custom}));
    await this.result(this.clientOf(sessionId), pendingId, {answers: value});
  }

  async answerApproval(sessionId: string, pendingId: string, decision: 'allow' | 'reject') {
    await this.result(this.clientOf(sessionId), pendingId, decision === 'allow' ? 'allowed-once' : 'rejected');
  }

  // $events/result 使用当前订阅的 clientId。
  private readonly subscriptions = new Map<string, Subscription>();
  private clientOf(sessionId: string) { return this.subscriptions.get(sessionId)?.clientId(); }

  async timeline(sessionId: string, after: number, signal?: AbortSignal): Promise<PortTimelineEvent[]> {
    const events = new Map<number, PortTimelineEvent>();
    let throughSeq: number | undefined;
    let beforeSeq: number | undefined;
    for (;;) {
      const page = await rpc(this.loadState(), 'session/events', {
        address: {kind: 'session', sessionId}, throughSeq, beforeSeq, maxMessages: 100,
      }, signal ? AbortSignal.any([signal, AbortSignal.timeout(10000)]) : AbortSignal.timeout(10000));
      throughSeq ??= page.cursor;
      const records = page.records.map((record) => record.event);
      for (const event of records) if (event.seq > after) events.set(event.seq, event);
      if (!page.hasMore || records.some((event) => event.seq <= after)) break;
      const oldest = records[0]?.seq;
      if (oldest === undefined || (beforeSeq !== undefined && oldest >= beforeSeq)) throw Error('DSH 轨迹分页未推进');
      beforeSeq = oldest;
    }
    return [...events.values()].sort((a, b) => a.seq - b.seq);
  }

  close() {}
}

export async function connect(target, signal) {
  const address = new URL(target);
  if (!['http:', 'https:'].includes(address.protocol) || address.username || address.password) {
    throw Error('请提供 DSH 的 HTTP 地址或本机端口');
  }
  const timeout = AbortSignal.timeout(5000);
  const requestSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;
  let cookie;
  if (address.searchParams.has('token')) {
    const response = await fetch(address, {redirect: 'manual', signal: requestSignal});
    const cookies = response.headers.getSetCookie();
    if (!cookies.length) throw Error('DSH 登录链接未返回认证 Cookie');
    cookie = cookies.map(value => value.split(';', 1)[0]).join('; ');
    await response.body?.cancel();
  }
  const base = address.origin;
  const response = await fetch(base, {redirect: 'manual', signal: requestSignal, headers: cookie ? {cookie} : {}});
  await response.body?.cancel();
  if (!response.ok) throw Error('DSH 连接验证失败（HTTP ' + response.status + '），需要认证时请提供登录链接');
  return {base, cookie};
}
