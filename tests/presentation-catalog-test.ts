import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readDisplayLabels, readPresentationCatalog } from '../packages/dari-model/src/display-labels.ts';
import { openModel } from '../packages/dari-model/src/telora-model.ts';
import { createFixtureModel } from '../packages/dari-core/src/testing/model.ts';

const { datasets } = createFixtureModel().model;
const dataset = 'demo::DeviceKpi';
const field = { dataset, member: 'name', en: 'Name', zh: '名称' };
const format = { multiplier: 100, decimals: 2, truncate: true, suffix: '%' };
const usage = { dataset, member: 'cpu_usage', zh: 'CPU 使用率', en: 'CPU usage', format };
const catalog = [field, usage];
const dir = mkdtempSync(join(tmpdir(), 'dari-catalog-'));
try {
  const file = join(dir, 'example.v1.wasm');
  const path = join(dir, 'example.v1.presentation.json');
  const bytes = Buffer.from([0, 97, 115, 109, 1, 0, 0, 0]);
  writeFileSync(file, bytes);
  const modelSha256 = createHash('sha256').update(bytes).digest('hex');
  const payload = { schemaVersion: 1, modelSha256, labels: catalog };
  const load = () => readPresentationCatalog(file, modelSha256);
  assert.equal(load(), undefined);
  writeFileSync(path, JSON.stringify(payload));
  assert.deepEqual(load(), catalog);
  writeFileSync(path, JSON.stringify({ ...payload, schemaVersion: 2 }));
  assert.throws(load, /schema/);
  writeFileSync(path, '{');
  assert.throws(load, /JSON/);
  writeFileSync(path, JSON.stringify({ ...payload, modelSha256: '0'.repeat(64) }));
  await assert.rejects(openModel(file), /SHA-256 mismatch/);
} finally {
  rmSync(dir, { recursive: true, force: true });
}

const original = { ...usage, format: undefined, en: 'Utilization', zh: '利用率' };
const merged = await readDisplayLabels({ declarations: [original], knowledge: undefined, catalog }, datasets);
assert.deepEqual(merged, [{ ...original, format }, field]);
assert.deepEqual(await readDisplayLabels({ labels: structuredClone(merged) }, datasets), merged);
const timestamp = { timeEncoding: 'EpochMillis', zeroIsNull: true, timeZone: 'Asia/Shanghai' };
const check = (format: unknown) => readDisplayLabels({ labels: [{ ...field, format }] }, datasets);
assert.deepEqual((await check(timestamp))[0].format, timestamp);
for (const invalid of [
  null, {}, { suffix: '\n' }, { truncate: 1 }, { decimals: -1 }, { decimals: 13 }, { decimals: 0.5 },
  { multiplier: Infinity }, { multiplier: 0 }, { timeEncoding: 'Seconds' }, { timeZone: 'Not/AZone' },
  { zeroIsNull: 'true' }, { ...timestamp, ...format }, { ...format, html: '<script>' },
]) await assert.rejects(check(invalid), /display format/);
await assert.rejects(readDisplayLabels({ labels: [field, field] }, datasets), /duplicate display label member/);
await assert.rejects(readDisplayLabels({ labels: [{ ...field, values: [{ value: 'x', zh: '甲', en: 'A' }] }] }, datasets),
  /display label values/);

const status = { dataset, member: 'status', zh: '状态', en: 'Status' };
const inherited = { value: 'Up', zh: '在线', en: 'Online' };
const extra = { value: 'Down', zh: '离线', en: 'Offline' };
const modelLogical = 'types/Status';
datasets[dataset].members.status = {
  ...datasets[dataset].members.name, id: 'status', symbol: 'status',
  type: { kind: 'nominal', name: 'Status', modelLogical, inner: { kind: 'scalar', name: 'String' },
    codec: { variants: ['Up', 'Down'], parse: String, encode: String, decode: String } },
};
const knowledge = {
  knowledge_contract: 'ontology-knowledge-javascript-v1',
  program: 'return { graph: { facts: data.facts }, vocabulary: [] }',
  data: { facts: [{ key: modelLogical, value: { variants: [
    { name: 'Up', names: ['Online', '在线'] }, { name: 'Down', names: [] },
  ] } }] },
};
const withEnum = await readDisplayLabels({ declarations: [status], knowledge,
  catalog: [{ ...status, values: [{ ...inherited, zh: '覆盖', en: 'Override' }, extra] }],
}, datasets);
assert.deepEqual(withEnum, [{ ...status, values: [inherited, extra] }]);
console.log('Presentation catalog passed: sibling file, hash binding, model precedence, proof replay and format validation');
