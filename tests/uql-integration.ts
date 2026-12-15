import assert from 'node:assert/strict';
import {readdirSync, readFileSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createIntegration} from '../packages/dari-model/src/dari-integration.ts';
import {createServiceHandler} from '../packages/dari/src/service.ts';
import {openUqlReferenceExecutor} from './uql-reference-executor.ts';

// 用法：node tests/uql-integration.ts /path/to/ic.wasm /path/to/ic.sqlite [含 .dari 的目录]
// 同一模型分别以 SQLite 与 UQL 方言打开，UQL 结果由测试内的 SQLite 参考执行器产出。
// 不给目录时对 tests/fixtures/uql 断言：d*.dari 两种方言的 dataDocument 一致，r*.dari 按下表拒绝；
// 给目录时只统计并报告，不匹配的篇目让进程以非零退出。
const [model, database, customDirectory] = process.argv.slice(2);
if (!model || !database) throw Error('Pass the IC model path and an IC SQLite database; optionally a directory of .dari files');
const directory = customDirectory ?? fileURLToPath(new URL('./fixtures/uql/', import.meta.url));
const asserting = customDirectory === undefined;
const expectedRejections: Record<string, RegExp> = {
  'r10-zoned-bucket.dari': /UQL does not define region timezone buckets/,
  'r11-in-subnet.dari': /UQL spec does not define binary text collation/,
  'r12-bucket-week.dari': /UQL buckets support hour, day and month units only/,
  'r14-bucket-quarter.dari': /UQL buckets support hour, day and month units only/,
};
const anchor = '2026-11-25T02:44:00.000Z';
const context = {now: anchor, epochMillis: Date.parse(anchor), timeZone: null};
const request = (source: string) => ({method: 'resolve', source, context, contextContractId: 'dari-context/v2'});
const message = (error: unknown) => (error instanceof Error ? error.message : String(error)).split('\n')[0].slice(0, 160);

const sqlite = await createIntegration({model, database, dialect: 'Sqlite'});
const reference = openUqlReferenceExecutor(database);
const uql = await createIntegration({model, dialect: 'Uql', uql: reference});
try {
  await assert.rejects(() => createIntegration({model, dialect: 'Uql'}), /requires a UQL executor/);
  await assert.rejects(() => createIntegration({model, database, dialect: 'mysql' as never, uql: reference}), /must be one of/);
  console.log('UQL 方言缺少执行器或拼写非法时在打开模型前拒绝');

  const runSqlite = createServiceHandler(sqlite), runUql = createServiceHandler(uql);
  const files = readdirSync(directory).filter(name => name.endsWith('.dari')).sort();
  if (!files.length) throw Error('No .dari files found in ' + directory);
  const agreed: string[] = [], rejected: [string, string][] = [], mismatched: [string, string][] = [], skipped: [string, string][] = [];
  for (const file of files) {
    const source = readFileSync(join(directory, file), 'utf8');
    let expected: {dataDocument?: string};
    try { expected = await runSqlite(request(source)); }
    catch (error) { skipped.push([file, message(error)]); continue; }
    try {
      const actual = await runUql(request(source));
      if (actual.dataDocument !== expected.dataDocument) mismatched.push([file, 'dataDocument differs']);
      else agreed.push(file);
    } catch (error) {
      const why = error instanceof Error ? error.message : String(error);
      const expectedRejection = expectedRejections[file];
      if (asserting && (!expectedRejection || !expectedRejection.test(why))) mismatched.push([file, 'unexpected rejection: ' + why]);
      else rejected.push([file, message(error)]);
    }
  }
  if (asserting) {
    for (const file of Object.keys(expectedRejections)) if (!rejected.some(([name]) => name === file)) mismatched.push([file, 'expected a UQL rejection but it did not happen']);
    for (const [file, why] of skipped) mismatched.push([file, 'SQLite dialect failed: ' + why]);
  }
  console.log(`UQL 与 SQLite 一致 ${agreed.length}，UQL 检查期拒绝 ${rejected.length}，结果不一致 ${mismatched.length}，SQLite 自身失败 ${skipped.length}，共 ${files.length} 篇`);
  for (const [file, why] of rejected) console.log(`  拒绝 ${file}: ${why}`);
  for (const [file, why] of mismatched) console.log(`  不一致 ${file}: ${why}`);
  for (const [file, why] of skipped) console.log(`  跳过 ${file}: ${why}`);
  console.log(`参考执行器执行了 ${reference.statements.length} 条 UQL`);
  if (mismatched.length) process.exitCode = 1;
} finally {
  await Promise.all([sqlite.close(), uql.close()]);
}
