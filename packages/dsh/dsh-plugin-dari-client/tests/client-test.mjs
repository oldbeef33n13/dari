import assert from 'node:assert/strict';
import fs from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { test } from 'node:test';
import vm from 'node:vm';

import { createInteractionRuntime } from '../src/reactive-runtime.ts';
import { pairTrends } from '../src/trend-runtime.ts';

// Provide the same runtime binding that tsdown inlines in the browser bundle.
const code = stripTypeScriptTypes(fs.readFileSync(new URL('../src/client.ts', import.meta.url), 'utf8'))
  .replace(/^import .* from "\.\/(?:reactive|trend)-runtime\.js";/gm, '');
const imageHref = '/attachments/%E5%9B%BE%20%28a%29%23%3F%25/chart_2.svg';
const original = '![图 2：CPU\\|日均](' + imageHref + ')';
const before = '前文\n\n![图 1](chart_1.svg)';
const after = '图 2：CPU\\|日均\n\n[明细报告](/attachments/report.html)';
const answer = [before, original, after].join('\n\n');
const interaction = { version: 1, deliveryId: 'run', href: 'file:///attachments/%E4%BA%A4%E4%BA%92%20a.json' };
const source = { kind: 'push-to-user', label: 'dari', href: '/answer.md', interaction };
const payload = {
  version: 1, deliveryId: 'run',
  chart: { id: 'chart_2', imageHref, title: 'CPU', unit: '%', rows: [{ category: '周一', series: '园区', value: 0 }] },
};
const tick = () => new Promise(resolve => setImmediate(resolve));

// Replay one immutable message. Flush effects only after the pending DOM ref is attached.
function client({ message = source, text = answer, json = JSON.stringify(payload), adapter = true, mount, draft, chat, reply = {} } = {}) {
  let plugin, definition, view, cursor, tree, report, destroyed = 0;
  const requests = [], hooks = [], effects = [], cleanup = [], timers = new Set(), mounts = [];
  const React = {
    useState(value) {
      const i = cursor++;
      if (!(i in hooks)) hooks[i] = value;
      return [hooks[i], next => { hooks[i] = typeof next === 'function' ? next(hooks[i]) : next; }];
    },
    useRef(value) { return hooks[cursor++] ??= { current: value }; },
    useLayoutEffect(fn) { this.useEffect(fn); },
    useEffect(fn) {
      const i = cursor++;
      if (!(i in hooks)) { hooks[i] = fn; effects.push(fn); }
    },
    createElement(type, props, ...children) {
      if (typeof type === 'function') return type(props);
      if (props?.ref) props.ref.current ??= {};
      return { type, props, children };
    },
  };
  const context = {
    URL, AbortController, AbortSignal, createInteractionRuntime, pairTrends,
    window: {
      location: { href: 'https://demo.test/chat', origin: 'https://demo.test' },
      __ModuleLoader__: { load({ factory }) { plugin = factory(id => id === 'react' ? React : { MarkdownText: 'md' }); } },
    },
    setTimeout(fn) { timers.add(fn); return fn; },
    clearTimeout(fn) { timers.delete(fn); },
    async fetch(url, options) {
      requests.push({ url: new URL(url), ...options });
      const body = requests.length === 1 ? text : json;
      return { ok: true, text: async () => body, json: async () => reply };
    },
  };
  if (adapter) context.__DARI_LINE_UI__ = {
    mount(element, data, onStatus, drill, host) {
      mounts.push({ element, data, host, drill, onStatus });
      report = onStatus;
      mount?.(onStatus, data);
      return { destroy() { destroyed++; } };
    },
  };
  vm.runInNewContext(code, context);
  if (draft) for (const service of ['sessions', 'conversation']) assert.ok(plugin.inject.includes(service));
  plugin.apply({
    sessions: { binding: id => ({ id }) },
    conversation: { input: { requestDraftInitialization: draft } },
    uiConversation: { events: { register(d) { definition = d; } } },
    slots: { inject(_s, f) { f(); }, register(_s, v) { view = v; } },
  });
  const event = { type: 'user/message', seq: 1, data: {
    id: 'run', role: 'user', source: message, content: [{ type: 'text', text: 'inline' }],
  } };
  const match = definition.match['user/message'];
  assert.equal(match({ ...event, data: { ...event.data, source: { kind: 'user' } } }), null);
  assert.equal(match(event).exclusive, true);
  const state = definition.start({}, { event });
  const node = definition.buildViewNode({ state, key: 'node', id: 'view-node', start: { event, location: chat?.location } });
  function render() {
    cursor = 0;
    tree = view({ node, sessionId: 'session-1', ...chat?.hooks });
    for (const effect of effects.splice(0)) cleanup.push(effect());
  }
  function elements(root) {
    return root?.children ? [root, ...root.children.flatMap(elements)] : [];
  }
  render();
  return {
    requests, mounts,
    get destroyed() { return destroyed; },
    get root() { return tree; },
    get markdown() { return elements(tree).filter(n => n.type === 'md').map(n => n.props.text); },
    get target() { return elements(tree).find(n => n.props?.ref)?.props; },
    get originalLink() { return elements(tree).find(n => n.type === 'summary')?.children[0]; },
    get originalLinks() { return elements(tree).filter(n => n.type === 'summary').map(n => n.children[0]); },
    async flush() { await tick(); render(); await tick(); render(); },
    status(value, index) { (index === undefined ? report : mounts[index].onStatus)(value); render(); },
    expire() { for (const timer of [...timers]) timer(); render(); },
    dispose() { for (const effect of cleanup.reverse()) effect?.(); assert.equal(timers.size, 0); },
  };
}

function chatTurn(text) {
  const turn = { turn: 4, status: 'closed', start: {}, end: { data: { reason: { kind: 'completed' } } } };
  const finalNode = { seq: 6, turn: 4, messageId: 'final' };
  const closing = { status: 'settled', turn: 4, finalNode, blocks: [{ kind: 'reasoning', text: '…' }, { kind: 'text', text }] };
  const keys = ['question', 'process', 'node', 'reply', 'tail'];
  const nodes = new Map([
    ['question', { kind: 'user' }], ['process', { kind: 'turn-process' }],
    ['node', { kind: 'push-to-user' }],
    ['reply', { kind: 'assistant-step', visibility: 'visible', data: closing }],
    ['tail', { kind: 'turn-tail' }],
  ]);
  const chat = {
    keys, nodes, turn, closing, finalNode, location: { kind: 'step', turn },
    tail: { turn: 4, branchUnavailable: false, closing },
    hooks: {
      useTurnData(key) { assert.equal(key, 'turn-tail'); return chat.tail; },
      useChat(select) {
        return select({ nodes, locations: { getTurn: id => id === 4 ? keys : [] },
          timeline: { turns: new Map([[4, turn]]) } });
      },
    },
  };
  return chat;
}

test('only a settled adjacent duplicate scalar folds the original DARI source, also on replay', async () => {
  const message = { ...source, interaction: undefined };
  for (const [text, reply] of [['*48.97%*', '48.97%'], ['0', '**0**'], ['\n-3.00\n', '-3.00']]) {
    const chat = chatTurn(reply);
    const tail = chat.tail;
    chat.tail = undefined;
    const ui = client({ message, text, chat });
    await ui.flush();
    assert.equal(ui.root.type, 'div');
    chat.tail = tail;
    await ui.flush();
    assert.equal(ui.root.type, 'details');
    assert.equal(ui.originalLink, 'dari · 查看原始交付');
    assert.deepEqual(ui.markdown, [text]);
    assert.equal(ui.requests.length, 1);
    assert.equal(chat.closing.blocks[1].text, reply);
    ui.dispose();
    const replay = client({ message, text, chat });
    await replay.flush();
    assert.equal(replay.root.type, 'details');
    replay.dispose();
  }
});

test('ordinary answers, different values, intervening input and uncertain turn evidence stay visible', async () => {
  const message = { ...source, interaction: undefined };
  async function visible(changes, alter = () => {}) {
    const chat = chatTurn('48.97%');
    alter(chat);
    const ui = client({ message, chat, text: '*48.97%*', ...changes });
    await ui.flush();
    assert.equal(ui.root.type, 'div');
    ui.dispose();
  }
  for (const text of ['48.98%', '48.970%', '48.97', '内存 48.97%', '48.97%\n48.97%', '![图](a.svg)', '|48.97%|']) {
    await visible({ text });
    await visible({ chat: chatTurn(text) });
  }
  await visible({ chat: undefined });
  await visible({ message: { ...message, label: 'other' } });
  await visible({ message: source });
  for (const alter of [
    c => { c.closing.status = 'running'; }, c => { c.tail.branchUnavailable = true; },
    c => { c.turn.end.data.reason.kind = 'aborted'; }, c => { c.turn.status = 'open'; },
    c => { c.tail.turn++; }, c => { c.finalNode.turn++; }, c => { c.finalNode.interrupted = true; },
    c => { c.finalNode.seq = 1; }, c => { delete c.finalNode.messageId; },
    c => { c.closing.blocks.push({ kind: 'image' }); }, c => { c.nodes.get('reply').visibility = 'hidden'; },
    c => { c.keys.splice(3, 0, 'extra'); c.nodes.set('extra', { kind: 'steering' }); },
    c => { c.keys.unshift('other'); c.nodes.set('other', { kind: 'push-to-user' }); },
    c => { c.keys.splice(2, 1); }, c => { c.nodes.delete('reply'); },
  ]) await visible({}, alter);
});

test('follow-up appends a draft to the delivering session and stops after unmount', async () => {
  let count = 0;
  const ui = client({ draft(binding, options) {
    assert.equal(binding.id, 'session-1');
    assert.equal(options.prompt, '继续分析');
    assert.equal(options.whenDraftExists, 'append');
    count++;
    return 'applied';
  } });
  await ui.flush();
  const { host } = ui.mounts[0];
  assert.equal(await host.followUp('继续分析'), true);
  ui.dispose();
  assert.equal(await host.followUp('继续分析'), false);
  assert.equal(count, 1);
});

test('table preserves narrative, total count preview and original on ambiguous delivery', async () => {
  const original = '**表 1：Table**\n\n共 10046 条，展示 110 条\n\n| 告警 |\n| --- |\n| 测试 |';
  const json = JSON.stringify({ version: 1, deliveryId: 'run', table: { id: 'table_1', original } });
  const text = before + '\n\n' + original + '\n\n\n' + after;
  const ui = client({ text, json });
  await ui.flush();
  ui.status('ready');
  assert.deepEqual(ui.markdown, [before, original, after]);
  assert.equal(ui.originalLink, '查看原表');
  ui.dispose();
  const repeated = client({ text: text + '\n\n' + original, json });
  await repeated.flush();
  assert.equal(repeated.mounts.length, 0);
  repeated.dispose();
});

test('viewport table preserves narrative, total count preview and original on ambiguous delivery', async () => {
  const original = '**表 1：Table**\n\n共 10046 条，展示前 20 条\n\n| 告警 |\n| --- |\n| 测试 |';
  const json = JSON.stringify({ version: 1, deliveryId: 'run', table: { id: 'table_1', original } });
  const text = before + '\n\n' + original + '\n\n\n' + after;
  const ui = client({ text, json });
  await ui.flush();
  ui.status('ready');
  assert.deepEqual(ui.markdown, [before, original, after]);
  assert.equal(ui.originalLink, '查看原表');
  ui.dispose();
  const repeated = client({ text: text + '\n\n' + original, json });
  await repeated.flush();
  assert.equal(repeated.mounts.length, 0);
  repeated.dispose();
});

test('inline and file attachments still render without a renderer', async () => {
  const inline = client({ message: { kind: 'push-to-user', label: 'test' } });
  assert.equal(inline.requests.length, 0);
  assert.deepEqual(inline.markdown, ['inline']);
  const replay = client({ adapter: false, message: { ...source, href: 'file:///attachments/%E4%B8%AD%E6%96%87%20a%23%3F%25.md' } });
  await replay.flush();
  assert.equal(replay.requests.length, 1);
  const { url, credentials, mode } = replay.requests[0];
  assert.equal(url.pathname, '/api/file');
  assert.equal(url.searchParams.get('path'), '/attachments/中文 a#?%.md');
  assert.equal(credentials, 'same-origin');
  assert.equal(mode, 'same-origin');
  assert.deepEqual(replay.markdown, [answer]);
  replay.dispose();
  const windows = client({ adapter: false, message: { ...source, href: 'file:///D:/test%20folder/file.md' } });
  await windows.flush();
  assert.equal(windows.requests[0].url.searchParams.get('path'), 'D:/test folder/file.md');
  windows.dispose();
});

test('source kind, producer, delivery, version and same-origin attachments are checked before enhancement', async () => {
  const blocked = client({ message: { ...source, href: 'https://outside.test/a' } });
  await blocked.flush();
  assert.equal(blocked.requests.length, 0);
  assert.match(blocked.markdown[0], /同源/);
  for (const message of [
    { ...source, label: 'other' }, { ...source, interaction: undefined },
    ...[{ version: 2 }, { deliveryId: 'view-node' }, { href: source.href },
      { href: 'file://outside.test/data' }, { href: '//outside.test/data' }, { href: 'data:,1' }]
      .map(changes => ({ ...source, interaction: { ...interaction, ...changes } })),
  ]) {
    const ui = client({ message });
    await ui.flush();
    assert.equal(ui.requests.length, 1);
    assert.deepEqual(ui.markdown, [answer]);
    assert.equal(ui.mounts.length, 0);
    ui.dispose();
  }
});

test('ready replaces only the matching standalone figure, keeping the caption, original SVG and report', async () => {
  const ui = client({ text: answer.replaceAll('\n', '\r\n') });
  await ui.flush();
  assert.equal(ui.requests.length, 2);
  assert.equal(ui.requests[1].url.searchParams.get('path'), '/attachments/交互 a.json');
  assert.equal(ui.requests[1].credentials, 'same-origin');
  assert.equal(ui.requests[1].mode, 'same-origin');
  assert.equal(ui.mounts.length, 1);
  assert.equal(JSON.stringify(ui.mounts[0].data), JSON.stringify(payload));
  assert.equal(ui.target.ref.current, ui.mounts[0].element);
  assert.equal(ui.target.style.visibility, 'hidden');
  assert.equal(ui.target.style.width, '100%');
  assert.notEqual(ui.target.style.display, 'none');
  assert.equal(ui.originalLink, undefined);
  assert.deepEqual(ui.markdown, [answer.replaceAll('\n', '\r\n')]);
  ui.status('ready');
  ui.expire();
  assert.equal(ui.target['aria-hidden'], false);
  assert.deepEqual(ui.markdown, [before, original, after]);
  assert.equal(ui.originalLink, '查看原图');
  ui.dispose();
  assert.equal(ui.destroyed, 1);
});

test('only a duplicate caption moves into the original figure disclosure', async () => {
  const json = JSON.stringify({ ...payload, chart: { ...payload.chart, title: 'CPU' } });
  const figure = '![图 2：CPU](' + imageHref + ')';
  const generated = figure + '\n\n图 2：CPU';
  for (const [caption, result] of [
    ['图 2：CPU', [generated]],
    ['图 2：CPU\n\n仅统计有效样本', [generated, '仅统计有效样本']],
    ['图 2：CPU 仅统计有效样本', [figure, '图 2：CPU 仅统计有效样本']],
    ['另一段说明', [figure, '另一段说明']],
  ]) {
    const text = figure + '\n\n' + caption;
    const ui = client({ json, text });
    await ui.flush();
    assert.deepEqual(ui.markdown, [text]);
    ui.status('ready');
    assert.deepEqual(ui.markdown, result);
    assert.equal(ui.originalLink, '查看原图');
    ui.dispose();
  }
});

test('invalid metadata, ambiguous matches, code samples and inline images keep the original Markdown', async () => {
  for (const options of [
    { json: '{' }, { json: JSON.stringify({ ...payload, version: 2 }) },
    { json: JSON.stringify({ ...payload, deliveryId: 'other' }) },
    { json: JSON.stringify({ ...payload, chart: { ...payload.chart, id: 'table_2' } }) },
    { text: answer.replace(imageHref, '/other.svg') },
    { text: answer + '\n\n' + original }, { text: '说明 ' + original },
    { text: '~~~\n\n' + original + '\n\n~~~' },
  ]) {
    const ui = client(options);
    await ui.flush();
    assert.deepEqual(ui.markdown, [options.text ?? answer]);
    assert.equal(ui.mounts.length, 0);
    ui.dispose();
  }
});

test('mount exceptions and synchronous failures never hide the source', async () => {
  for (const [mount, destroyed] of [[() => { throw Error('renderer failed'); }, 0], [report => report('unsupported'), 1]]) {
    const ui = client({ mount });
    await ui.flush();
    assert.deepEqual(ui.markdown, [answer]);
    assert.equal(ui.mounts.length, 1);
    ui.dispose();
    assert.equal(ui.destroyed, destroyed);
  }
});

test('timeouts and late callbacks restore the complete answer and destroy the view once', async () => {
  for (const mode of ['timeout', 'error']) {
    const ui = client();
    await ui.flush();
    if (mode === 'timeout') ui.expire();
    else { ui.status('ready'); ui.status('error'); }
    ui.status('ready');
    assert.deepEqual(ui.markdown, [answer]);
    assert.equal(ui.destroyed, 1);
    ui.dispose();
    assert.equal(ui.destroyed, 1);
  }
});

test('timeouts and unmount abort pending reads, ignoring late responses', async () => {
  const slow = client({ text: new Promise(() => {}) });
  slow.expire();
  assert.equal(slow.requests[0].signal.aborted, true);
  assert.match(slow.markdown[0], /超时/);
  slow.dispose();
  for (const unmount of [false, true]) {
    const pending = Promise.withResolvers();
    const ui = client({ json: pending.promise });
    await ui.flush();
    if (unmount) ui.dispose();
    else ui.expire();
    assert.equal(ui.requests[1].signal.aborted, true);
    pending.resolve(JSON.stringify(payload));
    await tick();
    assert.equal(ui.mounts.length, 0);
    assert.deepEqual(ui.markdown, [answer]);
    if (!unmount) ui.dispose();
  }
});

function tableBlock(number, actionId) {
  return {
    id: 'table_' + number,
    original: '**表 ' + number + '：告警统计**\n\n共 1 条\n\n| 级别 |\n| --- |\n| 重要 |',
    page: 0, total: 1, headers: ['级别'], rows: [['重要']],
    ...(actionId ? { actionId } : { snapshot: true }),
  };
}

test('mixed cards preserve document order, paragraph boundaries and each original independently', async () => {
  const first = tableBlock(1), second = tableBlock(2, 'b');
  const text = [before, first.original, '其中', original, '明细如下', second.original, after].join('\n\n');
  const json = JSON.stringify({ ...payload, tables: [second, first] });
  const ui = client({ text: text.replaceAll('\n', '\r\n'), json });
  await ui.flush();
  assert.equal(ui.requests.length, 2);
  assert.deepEqual(ui.mounts.map(({ data }) => JSON.stringify(data)), [
    JSON.stringify({ version: 1, deliveryId: 'run', table: first }),
    JSON.stringify(payload),
    JSON.stringify({ version: 1, deliveryId: 'run', table: second }),
  ]);
  assert.equal(new Set(ui.mounts.map(m => m.element)).size, 3);
  ui.status('ready', 2);
  assert.deepEqual(ui.markdown, [text.split('\n\n' + second.original)[0], second.original, after]);
  ui.status('ready', 0);
  ui.status('ready', 1);
  assert.deepEqual(ui.markdown, [before, first.original, '其中', original, '明细如下', second.original, after]);
  assert.deepEqual(ui.originalLinks, ['查看原表', '查看原图', '查看原表']);
  ui.status('error', 0);
  assert.deepEqual(ui.markdown, [[before, first.original, '其中'].join('\n\n'), original, '明细如下', second.original, after]);
  assert.deepEqual(ui.originalLinks, ['查看原图', '查看原表']);
  ui.status('ready', 0);
  assert.equal(ui.destroyed, 1);
  ui.dispose();
  assert.equal(ui.destroyed, 3);
});

test('one failed and one timed-out table do not affect a third table', async () => {
  const tables = [tableBlock(1), tableBlock(2), tableBlock(3)];
  const text = tables.map(t => t.original).join('\n\n');
  const json = JSON.stringify({ version: 1, deliveryId: 'run', tables });
  const ui = client({ text, json, mount(status, { table }) {
    if (table.id === 'table_1') throw Error('bad card');
    if (table.id === 'table_3') status('ready');
  } });
  await ui.flush();
  ui.expire();
  ui.status('ready', 1);
  assert.deepEqual(ui.markdown, [tables[0].original + '\n\n' + tables[1].original, tables[2].original]);
  assert.deepEqual(ui.originalLinks, ['查看原表']);
  assert.equal(ui.destroyed, 1);
  ui.dispose();
  assert.equal(ui.destroyed, 2);
});

test('ambiguous, missing, fenced or misnumbered tables never obscure Markdown or other matches', async () => {
  const first = tableBlock(1), second = tableBlock(2);
  for (const [tables, prefix] of [
    [[first], first.original + '\n\n' + first.original],
    [[first], '~~~\n\n' + first.original + '\n\n~~~'],
    [[first], '~~~~\n~~~\n\n' + first.original + '\n\n~~~~'],
    [[first], '没有第一张表'],
    [[first], '说明 ' + first.original],
    [[first, first], first.original],
    [[{ ...first, id: 'table_3' }], first.original],
    [[{ ...first, original: first.original + '\n\n附加段落' }], first.original + '\n\n附加段落'],
    [[null, {}], first.original],
  ]) {
    const text = prefix + '\n\n' + second.original;
    const json = JSON.stringify({ version: 1, deliveryId: 'run', tables: [...tables, second] });
    const ui = client({ text, json });
    await ui.flush();
    assert.deepEqual(ui.mounts.map(m => m.data.table.id), ['table_2']);
    ui.status('ready');
    assert.deepEqual(ui.markdown, [prefix, second.original]);
    ui.dispose();
  }
  for (const count of [16, 17]) {
    const tables = Array.from({ length: count }, (_, i) => tableBlock(i + 1));
    const text = tables.map(t => t.original).join('\n\n');
    const ui = client({ text, json: JSON.stringify({ version: 1, deliveryId: 'run', tables }) });
    await ui.flush();
    assert.equal(ui.mounts.length, count === 16 ? 16 : 0);
    assert.deepEqual(ui.markdown, [text]);
    ui.dispose();
  }
});

test('each remote page action is bound to its session and table, snapshots have no remote actions', async () => {
  const tables = [tableBlock(1, 'a'), tableBlock(2, 'b'), tableBlock(3)];
  const text = [...tables.map(t => t.original), original].join('\n\n');
  const ui = client({ text, json: JSON.stringify({ ...payload, tables }) });
  await ui.flush();
  const [a, b, snapshot, chart] = ui.mounts;
  for (const card of [a, b, snapshot]) {
    assert.equal(card.host.followUp, undefined);
    assert.equal(card.drill, undefined);
  }
  assert.equal(snapshot.host.view, undefined);
  const { signal } = new AbortController();
  const page = { action: 'page', page: 1 };
  await assert.rejects(a.host.view('a', {
    ...page, chartId: 'table_2', sessionId: 'other', deliveryId: 'other', actionId: 'b',
  }, signal));
  await assert.rejects(a.host.view('b', page, signal));
  await assert.rejects(a.host.view('a', page, AbortSignal.abort()));
  await assert.rejects(a.host.view('a', { action: 'profile' }, signal));
  await assert.rejects(chart.host.view('a', page, signal));
  assert.equal(ui.requests.length, 2);
  await a.host.view('a', page, signal);
  await b.host.view('b', { action: 'page', page: 2 }, signal);
  await chart.drill(7, signal, 'chart-action');
  assert.deepEqual(ui.requests.slice(2).map(r => JSON.parse(r.body)), [
    { version: 1, sessionId: 'session-1', deliveryId: 'run', chartId: 'table_1', actionId: 'a', action: 'page', page: 1 },
    { version: 1, sessionId: 'session-1', deliveryId: 'run', chartId: 'table_2', actionId: 'b', action: 'page', page: 2 },
    { version: 1, sessionId: 'session-1', deliveryId: 'run', chartId: 'chart_2', actionId: 'chart-action', row: 7 },
  ]);
  ui.status('error', 0);
  assert.equal(ui.requests[2].signal.aborted, true);
  assert.equal(ui.requests[3].signal.aborted, false);
  ui.dispose();
  assert.equal(ui.requests[3].signal.aborted, true);
  await assert.rejects(b.host.view('b', page, signal));
  assert.equal(ui.requests.length, 5);
});

function chartBlock(number, extra = {}) {
  const chart = { ...payload.chart, id: 'chart_' + number, imageHref: '/figures/' + number + '.svg',
    title: '同名|图', ...extra };
  const caption = '图 ' + number + '：同名\\|图';
  return { chart, original: '![' + caption + '](' + chart.imageHref + ')\n\n' + caption };
}

test('multiple charts with identical titles and tables mount in document order and fall back independently', async () => {
  const a = chartBlock(1), b = chartBlock(2, { kind: 'figure', figure: { type: 'pie' } }), c = chartBlock(3);
  const t = tableBlock(1), u = tableBlock(2);
  const parts = ['正文', a.original, '第一段', t.original, b.original, '第二段', c.original, u.original, '结论'];
  const json = JSON.stringify({ version: 1, deliveryId: 'run', charts: [b.chart, c.chart, a.chart], tables: [u, t] });
  const ui = client({ text: parts.join('\r\n\r\n'), json });
  await ui.flush();
  assert.deepEqual(ui.mounts.map(m => m.data.chart?.id ?? m.data.table.id),
    ['chart_1', 'table_1', 'chart_2', 'chart_3', 'table_2']);
  assert.equal(new Set(ui.mounts.map(m => m.element)).size, 5);
  assert.equal(ui.mounts[2].data.chart.figure.type, 'pie');
  assert.equal(ui.mounts[2].host.view, undefined);
  assert.equal(ui.mounts[2].drill, undefined);
  for (const index of [3, 0, 4, 2, 1]) ui.status('ready', index);
  assert.deepEqual(ui.markdown, parts);
  assert.deepEqual(ui.originalLinks, ['查看原图', '查看原表', '查看原图', '查看原图', '查看原表']);
  ui.status('error', 2);
  ui.status('ready', 2);
  assert.deepEqual(ui.markdown, [...parts.slice(0, 4), b.original + '\n\n第二段', ...parts.slice(6)]);
  assert.deepEqual(ui.originalLinks, ['查看原图', '查看原表', '查看原图', '查看原表']);
  assert.equal(ui.destroyed, 1);
  ui.dispose();
  assert.equal(ui.destroyed, 5);
});

test('ambiguous chart metadata, wrong numbers, code blocks and collisions leave unrelated blocks usable', async () => {
  const a = chartBlock(1), b = chartBlock(2), t = tableBlock(1);
  for (const [prefix, charts] of [
    [a.original, [a.chart, a.chart]],
    [a.original, [a.chart, { ...a.chart, id: 'chart_3' }]],
    [a.original, [a.chart, { ...a.chart, imageHref: '/other.svg' }]],
    [a.original, [{ ...a.chart, id: 'chart_3' }]],
    [a.original, [null, {}, { ...a.chart, imageHref: null }]],
    [a.original + '\n\n' + a.original, [a.chart]],
    ['~~~\n\n' + a.original + '\n\n~~~', [a.chart]],
  ]) {
    const text = [prefix, b.original, t.original].join('\n\n');
    const json = JSON.stringify({ version: 1, deliveryId: 'run', charts: [...charts, b.chart], table: t });
    const ui = client({ text, json });
    await ui.flush();
    assert.deepEqual(ui.mounts.map(m => m.data.chart?.id ?? m.data.table.id), ['chart_2', 'table_1']);
    ui.status('ready', 1);
    ui.status('ready', 0);
    assert.deepEqual(ui.markdown, [prefix, b.original, t.original]);
    ui.dispose();
  }
});

test('chart and table limits and singular/plural conflicts are isolated by family', async () => {
  const graphs = Array.from({ length: 17 }, (_, i) => chartBlock(i + 1));
  const charts = graphs.map(g => g.chart);
  const tables = charts.slice(1).map((_, i) => tableBlock(i + 1));
  const text = [...graphs, ...tables].map(item => item.original).join('\n\n');
  for (const [extra, count] of [
    [{ charts: charts.slice(0, 16), tables }, 32],
    [{ charts, tables }, 16],
    [{ charts: charts.slice(0, 2), chart: charts[0], tables }, 16],
    [{ charts: charts.slice(0, 2), table: tables[0], tables }, 2],
  ]) {
    const ui = client({ text, json: JSON.stringify({ version: 1, deliveryId: 'run', ...extra }) });
    await ui.flush();
    assert.equal(ui.mounts.length, count);
    assert.deepEqual(ui.markdown, [text]);
    ui.dispose();
  }
});

test('chart drill and date refresh use their own chart identity and abort signals', async () => {
  const a = chartBlock(1, { drill: { actionId: 'd1' } }), b = chartBlock(2, { range: { actionId: 'v2' } });
  const ui = client({ text: [a.original, b.original].join('\n\n'),
    json: JSON.stringify({ version: 1, deliveryId: 'run', charts: [b.chart, a.chart] }) });
  await ui.flush();
  const [first, second] = ui.mounts;
  const { signal } = new AbortController();
  await first.drill(4, signal, 'd1');
  await second.host.view('v2', { action: 'view', chartId: 'chart_1', from: '2026-12-01', to: '2026-12-02' }, signal);
  assert.deepEqual(ui.requests.slice(2).map(r => JSON.parse(r.body)), [
    { version: 1, sessionId: 'session-1', deliveryId: 'run', chartId: 'chart_1', actionId: 'd1', row: 4 },
    { version: 1, sessionId: 'session-1', deliveryId: 'run', chartId: 'chart_2', actionId: 'v2',
      action: 'view', from: '2026-12-01', to: '2026-12-02' },
  ]);
  ui.status('error', 0);
  assert.equal(ui.requests[2].signal.aborted, true);
  assert.equal(ui.requests[3].signal.aborted, false);
  await assert.rejects(first.drill(4, signal, 'd1'));
  ui.dispose();
  assert.equal(ui.requests[3].signal.aborted, true);
});

function linkedAnswer() {
  const labels = ['提示', '重要'];
  const bar = chartBlock(1, { kind: 'figure', figure: { type: 'BarChart', option: {
    xAxis: { type: 'value' }, yAxis: [{ type: 'category', inverse: true, data: [...labels] }],
    series: [{ type: 'bar', data: [74, 56] }],
  } }, link: { labels: [...labels], targets: ['table_1', 'table_2'] } });
  const pie = chartBlock(2, { kind: 'figure', figure: { type: 'PieChart', option: {
    series: [{ type: 'pie', data: [{ name: '提示', value: 74 }, { name: '重要', value: 56 }] }],
  } }, link: { labels: [...labels], targets: ['table_1'] } });
  const a = { ...tableBlock(1, 'page-a'), links: [
    { chartId: 'chart_1', labels: [...labels] }, { chartId: 'chart_2', labels: [...labels] },
  ] };
  const b = { ...tableBlock(2, 'page-b'), links: [{ chartId: 'chart_1', labels: [...labels] }] };
  const extra = tableBlock(3, 'page-c');
  const text = [bar, a, pie, b, extra].map(x => x.original).join('\n\n');
  return { text, payload: { version: 1, deliveryId: 'run', charts: [bar.chart, pie.chart], tables: [a, b, extra] } };
}

test('selection is shared only in its own Answer, can be cleared from the linked table, and releases on unmount', async () => {
  const { text, payload } = linkedAnswer();
  const options = { text, json: JSON.stringify(payload) };
  const ui = client(options), duplicate = client(options);
  await Promise.all([ui.flush(), duplicate.flush()]);
  const [bar, a, pie, b, extra] = ui.mounts.map(m => m.host.link);
  assert.equal(extra, undefined);
  const statuses = [], other = [];
  const unsubscribe = a.subscribe(s => statuses.push(structuredClone(s)));
  duplicate.mounts[1].host.link.subscribe(s => other.push(s));
  assert.deepEqual(statuses, [null]);
  assert.equal(ui.mounts[0].host.view, undefined);
  for (const index of [-1, '0', 0.5, 2]) bar.select('chart_1', index);
  pie.select('chart_1', 1);
  a.select('chart_1', 1);
  assert.deepEqual(statuses, [null]);
  const scrolled = [];
  for (const i of [1, 3, 4]) Object.assign(ui.mounts[i].element, {
    isConnected: true, scrollIntoView: () => scrolled.push(i),
  });
  assert.equal(bar.reveal('table_1'), false);
  bar.select('chart_1', 0);
  assert.deepEqual(statuses.at(-1), { chartId: 'chart_1', index: 0, targets: ['table_1', 'table_2'], label: '提示' });
  assert.equal(bar.reveal('table_2'), true);
  assert.equal(bar.reveal('table_3'), false);
  assert.equal(pie.reveal('table_1'), false);
  assert.deepEqual(scrolled, [3]);
  const late = [];
  b.subscribe(s => late.push(structuredClone(s)));
  assert.deepEqual(late, [statuses.at(-1)]);
  bar.select('chart_1', 1);
  assert.equal(statuses.at(-1).label, '重要');
  bar.select('chart_1', 1);
  assert.equal(statuses.at(-1), null);
  bar.select('chart_1', 0);
  pie.select('chart_2', 0);
  b.clear();
  assert.deepEqual(statuses.at(-1), { chartId: 'chart_2', index: 0, targets: ['table_1'], label: '提示' });
  a.clear();
  assert.equal(statuses.at(-1), null);
  assert.deepEqual(other, [null]);
  const count = statuses.length;
  unsubscribe();
  bar.select('chart_1', 1);
  assert.equal(statuses.length, count);
  assert.equal(late.at(-1).index, 1);
  ui.status('error', 0);
  assert.equal(late.at(-1), null);
  ui.dispose();
  const calls = late.length;
  bar.select('chart_1', 0);
  pie.select('chart_2', 0);
  b.subscribe(s => late.push(s));
  assert.equal(late.length, calls);
  assert.equal(ui.requests.length, 2);
  duplicate.dispose();
});

test('matched table requests carry only the active category reference and cancel on change or clear', async () => {
  const { text, payload } = linkedAnswer();
  const ui = client({ text, json: JSON.stringify(payload) });
  await ui.flush();
  const [bar, a, pie, b, extra] = ui.mounts.map(m => m.host);
  const { signal } = new AbortController();
  const filter = { chartId: 'chart_1', index: 1 };
  const page = { action: 'page', page: 1, filter };
  await assert.rejects(a.view('page-a', page, signal));
  bar.link.select('chart_1', 1);
  for (const invalid of [null, { ...filter, index: 0 }, { ...filter, chartId: 'chart_2' }, { ...filter, label: '重要' }]) {
    await assert.rejects(a.view('page-a', { ...page, filter: invalid }, signal));
  }
  await assert.rejects(extra.view('page-c', page, signal));
  await a.view('page-a', page, signal);
  await b.view('page-b', page, signal);
  assert.deepEqual(ui.requests.slice(2).map(r => JSON.parse(r.body)), ['a', 'b'].map((name, i) => ({
    version: 1, sessionId: 'session-1', deliveryId: 'run', chartId: 'table_' + (i + 1),
    actionId: 'page-' + name, action: 'page', page: 1, filter: { chartId: 'chart_1', index: 1 },
  })));
  pie.link.select('chart_2', 1);
  assert.ok(ui.requests.slice(2).every(r => r.signal.aborted));
  await assert.rejects(a.view('page-a', page, signal));
  const next = { ...page, filter: { chartId: 'chart_2', index: 1 } };
  await assert.rejects(b.view('page-b', next, signal));
  await a.view('page-a', next, signal);
  a.link.clear();
  assert.ok(ui.requests.at(-1).signal.aborted);
  await a.view('page-a', { action: 'page', page: 2 }, signal);
  assert.equal(Object.hasOwn(JSON.parse(ui.requests.at(-1).body), 'filter'), false);
  ui.dispose();
});

test('only opted-in server pages can search, independently or within the selected chart category', async () => {
  const { text, payload } = linkedAnswer();
  payload.tables[0].search = true;
  payload.tables[1].search = 'true';
  const ui = client({ text, json: JSON.stringify(payload) });
  await ui.flush();
  const [bar, a, , b, c] = ui.mounts.map(m => m.host);
  const { signal } = new AbortController();
  const page = { action: 'page', page: 0, search: 'PON 网元_10%' };
  const filter = { chartId: 'chart_1', index: 0 };
  await assert.rejects(b.view('page-b', page, signal));
  await assert.rejects(c.view('page-c', page, signal));
  await assert.rejects(a.view('page-a', page, AbortSignal.abort()));
  await assert.rejects(a.view('page-a', { ...page, filter }, signal));
  for (const search of [null, undefined, true, 1, [], {}, '', '   ', ' 设备', '设备　', 'x\ty', 'x\ny',
    'x\0y', 'x\u007fy', 'x\u009fy', 'x\u2028y', 'x\u2029y', '机'.repeat(129)]) {
    await assert.rejects(a.view('page-a', { ...page, search }, signal));
  }
  for (const extra of [{ fields: ['private'] }, { source: 'other' }, { page: '1' }, { page: -1 }, { page: 0.5 }])
    await assert.rejects(a.view('page-a', { ...page, ...extra }, signal));
  assert.equal(ui.requests.length, 2);
  await a.view('page-a', page, signal);
  bar.link.select('chart_1', 0);
  await assert.rejects(a.view('page-a', { ...page, filter: { ...filter, index: 1 } }, signal));
  await assert.rejects(a.view('page-a', { ...page, filter, search: '' }, signal));
  const searched = { ...page, page: 1, filter, search: '机'.repeat(128) };
  const cleared = { action: 'page', page: 0, filter };
  await a.view('page-a', searched, signal);
  await a.view('page-a', cleared, signal);
  assert.deepEqual(ui.requests.slice(2).map(r => JSON.parse(r.body)), [page, searched, cleared].map(query => ({
    ...query, version: 1, sessionId: 'session-1', deliveryId: 'run', chartId: 'table_1', actionId: 'page-a',
  })));
  a.link.clear();
  assert.equal(ui.requests[3].signal.aborted, true);
  await assert.rejects(a.view('page-a', searched, signal));
  ui.dispose();
});

test('independent category selections intersect only on common targets and preserve a sibling request', async () => {
  const { text, payload } = linkedAnswer();
  for (const [i, chart] of payload.charts.entries()) {
    chart.link.dimension = 'dimension_' + (i + 1);
    for (const table of payload.tables) {
      const link = table.links?.find(rule => rule.chartId === chart.id);
      if (link) link.dimension = chart.link.dimension;
    }
  }
  const [first] = payload.tables;
  first.columns = [{type:'string'}];
  first.profileIds = ['profile-a'];
  first.alarmIds = ['alarm-a'];
  const ui = client({ text, json: JSON.stringify(payload) });
  await ui.flush();
  const [bar, a, pie, b] = ui.mounts.map(m => m.host);
  const { signal } = new AbortController();
  let selected;
  a.link.subscribe(v => { selected = structuredClone(v); });
  const filter = [{chartId:'chart_1',index:1},{chartId:'chart_2',index:0}];
  const page = {action:'page',page:0,filter};
  bar.link.select('chart_1',1);
  await b.view('page-b',{...page,filter:filter[0]},signal);
  const sibling = ui.requests.at(-1);
  pie.link.select('chart_2',0);
  assert.equal(sibling.signal.aborted,false);
  assert.equal(selected.length,2);
  await assert.rejects(a.view('page-a',{...page,filter:filter[0]},signal));
  const sort=[{field:'column_1',direction:'asc'}];
  await a.view('page-a',{...page,size:50,sort},signal);
  assert.deepEqual(JSON.parse(ui.requests.at(-1).body).sort,sort);
  a.link.clear('chart_2');
  assert.equal(selected.chartId,'chart_1');
  assert.ok(ui.requests.at(-1).signal.aborted);
  await a.view('profile-a',{action:'profile'},signal);
  await a.view('alarm-a',{action:'profile'},signal);
  await assert.rejects(b.view('alarm-a',{action:'profile'},signal));
  await assert.rejects(b.view('profile-a',{action:'profile'},signal));
  ui.dispose();
});

test('a local table can open only its delivered profiles, never fetch a page', async () => {
  const { text, payload } = linkedAnswer();
  const table = payload.tables[0];
  table.snapshot = true;
  delete table.actionId;
  delete table.links;
  table.alarmIds = Array(109).fill(null).concat('alarm-110');
  const ui = client({ text, json: JSON.stringify(payload) });
  await ui.flush();
  const { signal } = new AbortController();
  const a = ui.mounts.find(m => m.data.table?.id === table.id).host;
  await a.view('alarm-110',{action:'profile'},signal);
  await assert.rejects(a.view('forged',{action:'profile'},signal));
  await assert.rejects(a.view('alarm-110',{action:'page',page:0},signal));
  ui.dispose();
});

test('both endpoints and subsequent profile tickets stay scoped to their parent table', async () => {
  const { text, payload } = linkedAnswer();
  payload.tables[0].entities = ['left','right'].map((id,column) => ({
    column,type:'device',label:'查看设备档案',ids:[id]
  }));
  const reply = {title:'设备',fields:[],links:[{label:'网络端口',profileId:'ports'}]};
  const ui = client({text,json:JSON.stringify(payload),reply});
  await ui.flush();
  const [,a,,b] = ui.mounts.map(m => m.host);
  const { signal } = new AbortController();
  const open = (host,id) => host.view(id,{action:'profile'},signal);
  await assert.rejects(open(a,'ports'));
  await open(a,'left');
  await open(a,'right');
  await open(a,'ports');
  await assert.rejects(open(b,'ports'));
  await assert.rejects(open(b,'right'));
  await assert.rejects(a.view('ports',{action:'profile',id:'other'},signal));
  ui.dispose();
});

function reactiveAnswer() {
  const { text, payload } = linkedAnswer();
  const dimension = 'dimension_1';
  payload.reactive = { version: 1, bindings: [] };
  for (const chart of payload.charts) {
    chart.link.dimension = dimension;
    for (const target of chart.link.targets) {
      const table = payload.tables.find(t => t.id === target);
      table.links.find(link => link.chartId === chart.id).dimension = dimension;
      payload.reactive.bindings.push({ source: chart.id, target, dimension, origin: 'inferred' });
    }
  }
  return { text, payload };
}

test('new plans require a target choice, retain sibling requests and reject corrupt dependencies', async () => {
  const { text, payload } = reactiveAnswer();
  const ui = client({ text, json: JSON.stringify(payload) });
  await ui.flush();
  const [bar, a, pie, b] = ui.mounts.map(m => m.host);
  const updates = [];
  b.link.subscribe(item => updates.push(item?.label));
  bar.link.select('chart_1', 1);
  bar.link.select('chart_1', 1, 'table_3');
  assert.deepEqual(updates, [undefined]);
  bar.link.setTarget('table_2');
  bar.link.select('chart_1', 1);
  assert.deepEqual(updates, [undefined, '重要']);
  const page = { action: 'page', page: 0, filter: { chartId: 'chart_1', index: 1 } };
  const signal = new AbortController().signal;
  await b.view('page-b', page, signal);
  const first = ui.requests.at(-1);
  pie.link.select('chart_2', 0);
  assert.equal(first.signal.aborted, false);
  await assert.rejects(a.view('page-a', page, signal));
  bar.link.setTarget('table_1');
  assert.equal(first.signal.aborted, true);
  assert.deepEqual(updates, [undefined, '重要', undefined]);
  await a.view('page-a', page, signal);
  assert.deepEqual(JSON.parse(ui.requests.at(-1).body).revision, JSON.parse(first.body).revision);
  a.link.clear();
  assert.equal(bar.link.target(), 'table_1');
  ui.dispose();
  for (const change of [
    plan => { plan.version = 2; }, plan => { plan.bindings[0].dimension = 'dimension_2'; },
    plan => { plan.bindings[0].target = 'table_3'; }, plan => { plan.bindings.splice(1, 1); },
    plan => { plan.bindings.push(plan.bindings[0]); }, plan => { plan.bindings[1].origin = 'declared'; },
  ]) {
    const copy = structuredClone(payload);
    change(copy.reactive);
    const broken = client({ text, json: JSON.stringify(copy) });
    await broken.flush();
    assert.equal(broken.mounts[0].host.link, undefined);
    broken.dispose();
  }
});

test('a selection survives late table mounting and temporary remounts but not instance disposal or source failure', () => {
  const scope = new AbortController(), routes = new Map([['chart_1', {
    targets: ['table_1'], labels: ['提示', '重要'], dimension: 'dimension_1',
  }]]);
  const state = createInteractionRuntime(routes, scope.signal, true);
  const chartMount = new AbortController();
  const chart = state.connect('chart_1', {}, chartMount.signal);
  chart.select('chart_1', 1);
  const labels = [];
  const first = new AbortController();
  const table = state.connect('table_1', {}, first.signal);
  table.subscribe(value => labels.push(value?.label));
  chartMount.abort();
  chart.clear();
  assert.deepEqual(labels, ['重要']);
  const second = state.connect('table_1', {}, new AbortController().signal);
  second.subscribe(value => labels.push(value?.label));
  first.abort();
  table.clear();
  assert.deepEqual(labels, ['重要', '重要']);
  const source = state.connect('chart_1', {}, new AbortController().signal);
  source.select('chart_1', 0);
  assert.equal(labels.at(-1), '提示');
  state.fail('chart_1');
  assert.equal(labels.at(-1), undefined);
  scope.abort();
  source.select('chart_1', 1);
  assert.equal(labels.length, 4);
});

test('links require a uniquely matched source, actual categories and reciprocal server table declarations', async () => {
  for (const change of [
    c => { c.figure.type = 'GroupedBarChart'; },
    c => { c.figure.option.yAxis[0].data.reverse(); },
    c => { c.figure.option.series[0].data.pop(); },
    c => { c.link.targets = []; },
    c => { c.link.targets.push('table_1'); },
    c => { c.link.labels.reverse(); },
    (c, t) => { c.figure.option.yAxis[0].data = c.link.labels = t.links[0].labels = ['重要','重要']; },
    (_, t) => { t.links = []; },
    (_, t) => { t.links.push(t.links[0]); },
    (_, t) => { t.links[0].labels.reverse(); },
    (_, t) => { t.snapshot = true; },
    (_, t) => { delete t.actionId; },
  ]) {
    const { text, payload } = linkedAnswer();
    const [chart] = payload.charts, [table] = payload.tables;
    chart.link.targets = ['table_1'];
    payload.charts[1].link.targets = ['table_2'];
    payload.tables[1].links = [table.links.pop()];
    change(chart, table);
    const ui = client({ text, json: JSON.stringify(payload) });
    await ui.flush();
    assert.equal(ui.mounts[0].host.link, undefined);
    assert.ok(ui.mounts[2].host.link);
    ui.dispose();
  }
  const { text, payload } = linkedAnswer();
  payload.charts[1].figure.option.series[0].data.reverse();
  const ui = client({ text: text.replace('/figures/1.svg', '/missing.svg'), json: JSON.stringify(payload) });
  await ui.flush();
  assert.ok(ui.mounts.every(m => !m.host.link));
  ui.dispose();
});

test('paired trends commit together, ignore late replies, cancel and restore after a partial response', async () => {
  const make = (id, peer) => ({
    id, range: { actionId: 'range-' + id, from: '2026-12-08', to: '2026-12-14', zone: 'Asia/Shanghai', limit: 500 },
    trend: { version: 1, peer, actionId: 'query-' + id }, rows: [{ category: '2026-12-08', value: 42 }],
  });
  const a = make('chart_1', 'chart_2'), b = make('chart_2', 'chart_1');
  const scope = new AbortController(), lifetime = new AbortController();
  assert.equal(pairTrends(a, { ...b, trend: { ...b.trend, peer: 'chart_3' } }, scope.signal), undefined);
  const connect = pairTrends(a, b, scope.signal);
  const events = [];
  const read = (id, request, signal) => new Promise(resolve => {
    const updates = request.items.map(item => {
      const original = item.id === a.id ? a : b;
      const range = { ...original.range, from: request.from, to: request.to };
      return { chart: { ...original, range }, unit: item.mode === 'auto' ? 'day' : item.mode };
    });
    events.push({ id, request, signal, finish: (partial = false) =>
      resolve({ updates: partial ? updates.slice(0, 1) : updates, stats: { points: updates.length } }) });
  });
  const left = connect(a.id, read, lifetime.signal), right = connect(b.id, read, lifetime.signal);
  let first, second;
  left.subscribe(state => { first = state; });
  right.subscribe(state => { second = state; });
  left.setLinked(true);
  left.setRange('2026-12-10', a.range.to);
  right.setRange('2026-12-11', a.range.to);
  left.setRange('2026-12-10', a.range.to);
  assert.ok(events[0].signal.aborted && events[1].signal.aborted);
  assert.deepEqual(events.map(e => e.request.revision.sequence), [1, 2, 3]);
  const before = first.chart;
  events[2].finish(true);
  await tick();
  assert.ok(first.error && second.error);
  assert.equal(first.chart, before);
  assert.equal(second.chart, b);
  left.setRange('2026-12-12', a.range.to);
  events[3].finish();
  await tick();
  events[0].finish();
  events[1].finish();
  await tick();
  for (const state of [first, second]) assert.equal(state.chart.range.from, '2026-12-12');
  left.setMode('hour');
  assert.ok(first.busy && !second.busy);
  assert.equal(events[4].request.items.length, 1);
  left.cancel();
  assert.ok(events[4].signal.aborted);
  events[4].finish();
  await tick();
  assert.equal(first.mode, 'day');
  assert.equal(first.unit, 'day');
  left.setRange('2026-12-13', a.range.to);
  scope.abort();
  assert.ok(events[5].signal.aborted);
  events[5].finish();
  await tick();
  assert.equal(second.chart.range.from, '2026-12-12');
});

test('verified history only consumes matching frames, including replacements in the same turn', async () => {
  const chat = chatTurn('');
  const table = { ref: 'ref', shown: 1, total: 1, columns: ['id','n','d','u','m','r'],
    table: [[0,1,2,0,1,.5]], summaryRows: [0] };
  const verified = { version: 1, sessionId: 'session-1', deliveryId: 'run', frame: { kind: 'table', table, labels: {} } };
  const message = { kind: 'push-to-user', label: 'dari', verified };
  const update = (frame, overrides) => chat.nodes.set('reply', {
    data: { source: { verified: { ...verified, ...overrides, frame } } },
  });
  const final = { kind: 'final', ref: 'ref' };
  update(final, { sessionId: 'other' });
  const c = client({ message, chat });
  const status = () => c.root.children.find(n => n?.props?.role === 'status').children[0];
  assert.equal(status(), '本轮未完成核验');
  update(final, { deliveryId: 'other' });
  await c.flush();
  assert.equal(status(), '本轮未完成核验');
  update({ ...final, ref: 'other' });
  await c.flush();
  assert.equal(status(), '本轮未完成核验');
  update(final);
  await c.flush();
  assert.equal(status(), '核验完成');
  update({ kind: 'failed' });
  await c.flush();
  assert.equal(status(), '本轮未完成核验');
  assert.equal(c.requests.length, 0);
  c.dispose();
});
