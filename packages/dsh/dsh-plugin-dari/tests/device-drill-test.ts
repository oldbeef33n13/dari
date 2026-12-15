import assert from 'node:assert/strict';
import type { PluginContext, SessionLike } from '@local/dari-model';
import { createDrillRoute } from '../src/device-drill.ts';

const session = { id: 'session-1', header: { cwd: '/demo' } } as SessionLike;
const exec = { agent: { session } };
const workspaces = { archivedSessionIds: [] as string[] };
const sessions = new Map([[session.id, session]]);
const handlers = new Map<string, (request: Request) => Promise<Response>>();
const dispose: (() => void)[] = [];
const connection = {
  fetch: {
    register(route: { path: string; methods: string[]; requestBody: string; fetch(request: Request): Promise<Response> }) {
      assert.deepEqual(route.methods, ['POST']);
      assert.equal(route.requestBody, 'buffered');
      if (handlers.has(route.path)) throw Error('duplicate route');
      handlers.set(route.path, route.fetch);
      dispose.push(() => handlers.delete(route.path));
    },
  },
};
const services = new Map<string, unknown>([['sessions', sessions], ['workspaceRegistry', workspaces]]);
const ctx = {
  get: (name: string) => services.get(name),
  effect(install: () => () => void) { dispose.push(install()); },
} as unknown as PluginContext;
const selection = { sessionId: 'session-1', deliveryId: 'd-1', chartId: 'chart_1', version: 1, row: 0, actionId: 'a-1' };
const result = { devices: [{ id: 'a', name: '主机', mean: 0, samples: 2 }], truncated: false };
let calls = 0;
const views: unknown[] = [];
let pause: Promise<void> | undefined;
let pendingSignal: AbortSignal | undefined;
const enable = createDrillRoute(ctx, async (value, live, signal) => {
  calls++;
  assert.equal(live, session);
  if (value.actionId !== selection.actionId) throw Error('private SQL or workspace path');
  assert.deepEqual(value, selection);
  pendingSignal = signal;
  await pause;
  return { ...result, internalTenants: ['never sent'] };
}, async (request, owner) => {
  assert.equal(owner, session);
  views.push(request);
  return { kind: request.action };
});
assert.equal(enable(exec), false, 'no Web transport');
services.set('connection', connection);
assert.equal(enable({}), false);
assert.equal(enable({ agent: { session: { ...session } } }), false, 'session object must match');
assert.equal(handlers.size, 0);
assert(enable(exec));
assert(enable(exec));
assert.equal(handlers.size, 1);
const path = '/api/dari/drill/session-1';
const fetch = handlers.get(path)!;
const headers = { 'Content-Type': 'application/json', 'X-Dari-Action': 'drill', 'Sec-Fetch-Site': 'same-origin' };
function call(body: unknown = selection, init: RequestInit = {}) {
  return fetch(new Request('https://dsh.test' + path, {
    method: 'POST', headers, body: typeof body === 'string' ? body : JSON.stringify(body), ...init,
  }));
}

for (const badHeaders of [
  { 'Content-Type': 'application/json' },
  { ...headers, 'Content-Type': 'text/plain' },
  { ...headers, 'Sec-Fetch-Site': 'cross-site' },
]) assert.equal((await call(selection, { headers: badHeaders })).status, 403);
for (const patch of [
  { sessionId: 'session-2' }, { row: -1 }, { row: 0.5 }, { row: '0' }, { chartId: 'bad' },
  { actionId: '' }, { version: 2 }, { deliveryId: null }, { query: 'unexpected field' }, { target: 'site' },
]) assert.equal((await call({ ...selection, ...patch })).status, 400);
assert.equal((await call('{')).status, 400);
assert.equal((await call('x'.repeat(32769))).status, 413);
const { row, ...identity } = selection;
const searched = { ...identity, chartId: 'table_1', action: 'page', page: 0, search: 'PON 网元_10%' };
const filterRef = { chartId: 'chart_3', index: 1 };
const revision = { instance: 'a'.repeat(32), sequence: 1 };
for (const action of [
  { ...identity, action: 'view', from: '2026-01-01', to: '2026-01-03' },
  { ...identity, action: 'profile' },
  { ...searched, exportOnly: true },
  { ...searched, revision, filter: filterRef },
  { ...identity, action: 'children' },
  { ...identity, chartId: 'table_1', action: 'profile' },
  { ...searched, size: 50, sort: [{field:'column_1',direction:'desc'}],
    columnFilters:[{field:'column_2',op:'contains',value:'服务器'}],filter:[filterRef,{chartId:'chart_1',index:0}] },
  { ...identity, chartId: 'table_1', action: 'page', page: 1 },
  { ...identity, chartId: 'table_2', action: 'page', page: 0, filter: filterRef },
  searched, { ...searched, search: '机' }, { ...searched, search: '机'.repeat(128), page: 1, filter: filterRef },
]) {
  const response = await call(action);
  assert.deepEqual(await response.json(), { kind: action.action });
  assert.deepEqual(views.at(-1), action);
  for (const extra of [{ row }, { tenant: 'supplied' }, { source: '' }, { sessionId: 'other' }])
    assert.equal((await call({ ...action, ...extra })).status, 400);
}
for (const bad of [{ action: 'page', page: 1 }, { chartId: 'table_1', action: 'page', page: -1 },
  { action: 'view', from: 'invalid', to: '2026-01-01' }, { action: 'profile', chartId: 'table_17' },
  { action:'page', chartId:'table_1', page:0, sort:[{field:'raw',direction:'asc'}] },
  { action:'page', chartId:'table_1', page:0, size:9999 },
  { action:'page', chartId:'table_1', page:0, exportOnly:'all' },
  { action:'page', chartId:'table_1', page:0, exportOnly:true, facet:{field:'column_1'} },
  { action:'page', chartId:'table_1', page:0, filter:[filterRef,filterRef] }])
  assert.equal((await call({ ...identity, ...bad })).status, 400);
for (const invalid of [null, [], 1, {}, { ...revision, instance: 'not-an-instance' },
  { ...revision, sequence: 0 }, { ...revision, sequence: 1.5 }, { ...revision, raw: 'secret' }]) {
  assert.equal((await call({ ...searched, revision: invalid })).status, 400);
}
assert.equal((await call({ ...searched, exportOnly: true, revision })).status, 400);
assert.equal((await call({ ...searched, facet: { field: 'column_1' }, revision })).status, 400);
const accepted = views.length;
for (const filter of [null, [], 'Major', {chartId:'table_1',index:1}, {chartId:'chart_1',index:-1},
  {chartId:'chart_1',index:1.5}, {chartId:'chart_1',index:110}, {chartId:'chart_1',index:1,member:'alarm_severity'}]) {
  assert.equal((await call({...identity, chartId:'table_1', action:'page', page:0, filter})).status,400);
  assert.equal((await call({ ...searched, filter })).status, 400);
}
for (const search of [null, 1, true, [], {}, '', ' ', ' 前缀', '后缀　', 'x\ty', 'x\ny', 'x\0y', 'x\u007fy',
  'x\u0085y', 'x\u2028y', 'x\u2029y', '机'.repeat(129)]) {
  assert.equal((await call({ ...searched, search })).status, 400);
  assert.equal((await call({ ...searched, search, filter: filterRef })).status, 400);
}
for (const action of [selection, { ...identity, action: 'profile' },
  { ...identity, action: 'view', from: '2026-01-01', to: '2026-01-03' }])
  assert.equal((await call({ ...action, search: '机' })).status, 400);
assert.equal((await call(searched, { signal: AbortSignal.abort() })).status, 409);
workspaces.archivedSessionIds.push('session-1');
assert.equal((await call()).status, 409);
assert.equal((await call(searched)).status, 409);
assert.equal(views.length, accepted);
workspaces.archivedSessionIds.length = 0;
sessions.set(session.id, { ...session });
assert.equal((await call()).status, 409);
sessions.set(session.id, session);
assert.equal((await call(selection, { signal: AbortSignal.abort() })).status, 409);
assert.equal(calls, 0);

const ok = await call();
assert.equal(ok.status, 200);
assert.equal(ok.headers.get('cache-control'), 'no-store');
assert.deepEqual(await ok.json(), result);
const failed = await call({ ...selection, actionId: 'expired' });
assert.equal(failed.status, 409);
assert.doesNotMatch(await failed.text(), /private|SQL|workspace/i);

for (const cause of ['cancel', 'replace', 'unload']) {
  const controller = new AbortController();
  let resume!: () => void;
  pause = new Promise<void>(resolve => { resume = resolve; });
  const pending = call(selection, { signal: controller.signal });
  await new Promise<void>(resolve => setImmediate(resolve));
  if (cause === 'cancel') controller.abort();
  if (cause === 'replace') sessions.set(session.id, { ...session });
  if (cause === 'unload') dispose.forEach(remove => remove());
  assert.equal(pendingSignal?.aborted, cause !== 'replace');
  resume();
  assert.equal((await pending).status, 409, 'discard stale results');
  sessions.set(session.id, session);
}
assert.equal(calls, 5);
assert.equal(handlers.size, 0);
assert.equal(enable(exec), false);
console.log('DSH device drill: current session, strict selection, cancellation and disposal passed');
