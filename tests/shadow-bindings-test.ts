import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {check,show} from '../packages/dari-core/src/compiler.ts';
import {resolve} from './support.ts';
import {sqlite} from '../packages/dari/src/adapters/sqlite.ts';
import {createFixtureModel} from '../packages/dari-core/src/testing/model.ts';
const db=new DatabaseSync(':memory:');
try{
 const {model}=createFixtureModel(sqlite(db));
 db.exec("CREATE TABLE devices(id TEXT,name TEXT,tenant TEXT,cpu REAL);INSERT INTO devices VALUES('a','Alpha','t',10),('b','Beta','t',20)");
 const remote=(body:string)=>check(`data result=query_remote! {${body}};answer tree! {Answer [Table(data =result)]};`,model);
 assert.throws(()=>remote('let rows=from(demo::DeviceKpi).as!(a);let g=group_by(a);g'),/group_by requires a pipeline input/);
 const plain=remote(`let r=from(demo::DeviceKpi);let r=r |> filter(r.name!="Alpha");let r=r |> project({name:r.name,cpu:r.cpu_usage}).as!(out);r |> order_by(desc(r.cpu)) |> top(2)`);
 const sugar=remote(`from(demo::DeviceKpi).as!(r) |> filter(r.name!="Alpha").as!(r) |> project({name:r.name,cpu:r.cpu_usage}).as!(r) |> order_by(desc(r.cpu)) |> top(2)`);
 assert.equal(show(plain.bindings.get('result')!.type),show(sugar.bindings.get('result')!.type));
 assert.deepEqual(resolve(plain).values.result,resolve(sugar).values.result);
 assert.deepEqual(resolve(plain).values.result,[{name:'Beta',cpu:20}]);
 const sameNode=remote('let r=from(demo::DeviceKpi).as!(r);r |> project({name:r.name,cpu:r.cpu_usage}) |> order_by(desc(r.cpu_usage)) |> top(2)');
 assert(!sameNode.warnings.some(d=>d.code==='let-alias-shadow'));
 const remoteWarning=remote('let r=from(demo::DeviceKpi).as!(r) |> filter(r.cpu_usage>10.0);r |> project({name:r.name,cpu:r.cpu_usage}) |> order_by(desc(r.cpu_usage)) |> top(2)');
 assert.equal(remoteWarning.warnings.filter(d=>d.code==='let-alias-shadow').length,1);
 const remoteRecommended=remote('let rows=from(demo::DeviceKpi).as!(r) |> filter(r.cpu_usage>10.0);rows |> project({name:r.name,cpu:r.cpu_usage}) |> order_by(desc(r.cpu_usage)) |> top(2)');
 assert(!remoteRecommended.warnings.some(d=>d.code==='let-alias-shadow'));
 console.log('Lexical shadow: remote let, as! and equivalent plans passed');
}finally{db.close();}
