import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {check,analyze,show} from '../packages/dari-core/src/compiler.ts';
import {resolve} from '../packages/dari-core/src/runtime.ts';
import {sqlite} from '../packages/dari/src/adapters/sqlite.ts';
import {createFixtureModel} from '../packages/dari-core/src/testing/model.ts';
import {sharedTypes} from '../packages/dari-core/src/shared-types.ts';
const db=new DatabaseSync(':memory:');
const {model,stats}=createFixtureModel(sqlite(db));
const {execute,...checker}=model;
const executor={contractId:model.contractId,implementationId:model.implementationId,execute};
const source='data rows=query_remote! {let d=from(demo::DeviceKpi);let result=d |> project({name:d.name,cpu:d.cpu_usage});result |> order_by(desc(result.cpu)) |> top(2)};answer tree! {Answer [Table(data=rows)]};';
const p=check(source,checker);assert.equal(stats.checks,1);assert.equal(stats.executions,0);assert(!('execute'in checker));
try{
 db.exec("CREATE TABLE devices(id TEXT,name TEXT,cpu REAL,tenant TEXT);INSERT INTO devices VALUES('a','A',10,'x'),('b','B',50,'x')");
 const result=resolve(p,{},{model:executor});assert.equal(stats.checks,1);assert.equal(stats.executions,1);assert.match(result.answer,/B/);
 assert.throws(()=>resolve(p),/Model contract changed/);
 assert.throws(()=>resolve(p,{},{model:{...executor,implementationId:'changed'}}),/Model contract changed/);
 const local=check('data x=Ratio(0.12);answer tree! {Answer [UseValue(ref=x)]};');
 assert.equal(resolve(local).answer,'*12%*');assert.equal(show(local.bindings.get('x')!.type),'Ratio');assert(!sharedTypes.Ratio.codec!.operations!.includes('Sum'));
 const counted={...checker,check_type(...args:Parameters<typeof checker.check_type>){
  return {...checker.check_type(...args),hasTotal:true};
 }};
 const page=check(source.replace('top(2)','truncate(1)'),counted);
 const withTotal={...executor,execute(plan:unknown,parameters:unknown[],includeTotal?:boolean){
  assert.equal(includeTotal,true);
  return {...execute(plan,parameters),total:2};
 }};
 const delivered=resolve(page,{},{model:withTotal,tableStatistics:true});
 assert.match(delivered.answer,/共 2 条，展示 1 条/);
 assert.match(delivered.dataDocument,/共 2 条，展示 1 条/);
 assert.match(delivered.dataDocument,/仅统计已展示的 1 行/);
 assert.throws(()=>check(source.replace('top(2)','truncate(2)'),checker),/exact total/);

 const reportSource=source.split('answer tree!')[0].replace('top(2)','truncate(1)')+
  'report summary=tree! {Report(title="Summary") [Table(data=rows,spec={labels:{cpu:"CPU"}})]};answer tree! {Answer [UseReport(ref=summary)]};';
 const report=resolve(check(reportSource,counted),{},{model:withTotal});
 assert.match(report.artifacts['summary.html'],/<p>共 2 条，展示 1 条<\/p>/);
 assert.match(report.artifacts['summary.html'],/<th>CPU ↓<\/th>/);
 assert.match(report.dataDocument,/共 2 条，展示 1 条/);
}finally{db.close();}
