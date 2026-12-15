import assert from 'node:assert/strict';
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {DEFAULTS, type Knowledge, type ToolExec, type WorkspaceEntry} from '@local/dari-model';
import {createTenantTool, resolveTenant} from '../src/tenant-resolution.ts';

const root = mkdtempSync(join(tmpdir(), 'tenant-resolution-'));
try {
  const model = join(root,'model.wasm');
  writeFileSync(model,'snapshot');
  const directory = {
    source:'V_TENANT', scope:[] as string[],
    fields:{id:{column:'REL_TENANT_ID'},name:{column:'TENANT_NAME'}},
  };
  function fixture(name: string, tenants: string[][]) {
    const dataFile = join(root,name + '.db');
    const db = new DatabaseSync(dataFile);
    try {
      db.exec('CREATE TABLE V_TENANT (REL_TENANT_ID TEXT, TENANT_NAME TEXT)');
      const insert = db.prepare('INSERT INTO V_TENANT VALUES (?,?)');
      for (const row of tenants) insert.run(...row);
    } finally { db.close(); }
    return {root, from:'test', settings:{...DEFAULTS, workspaceRoot:root, workspaceFile:join(root,'dari.json'),
      domain:'ic', model, dataFile}, runner:null, index:null, modelHash:'v1'} satisfies WorkspaceEntry;
  }
  const a = '东江市远峰科技有限公司', b = '西河晨光集团';
  const primary = fixture('primary',[['A',a],['B',b],['C','东江市实验学校']]);
  const other = fixture('other',[['Z','北湖远峰工程有限公司']]);
  const conflict = fixture('conflict',[['X',a],['Y',a]]);
  const invalid = fixture('invalid',[['X',a],['X',b]]);
  const exec = {} as ToolExec;
  function access(entry: WorkspaceEntry): Knowledge {
    return {
      ensureWorkspace(probe) { assert.equal(probe, exec); return entry; },
      async ensureIndex() {
        return {knowledge:{datasets:{tenant:directory}}} as unknown as Awaited<ReturnType<Knowledge['ensureIndex']>>;
      },
      executorFor() { throw Error('Unexpected cached executor'); },
      dispose() {},
    };
  }
  const kg = access(primary);
  const config = {tenantAliases:{[a]:['峰云','旧称'],[b]:['旧称']}};
  const find = (name:string) => resolveTenant(kg,config,exec,name);
  const exact = await find(a);
  assert.equal(exact.status,'unique');
  assert.deepEqual(exact.candidates,[{id:'A',name:a,match:'exact'}]);
  const short = await find(' 远 峰公司 ');
  assert.equal(short.status,'unique');
  assert.deepEqual(short.candidates,[{id:'A',name:a,match:'short'}]);
  assert.deepEqual((await find('峰云')).candidates,[{id:'A',name:a,match:'alias'}]);
  assert.equal((await find('旧称')).status,'ambiguous');
  assert.equal((await find('东江市')).status,'ambiguous');
  assert.equal((await find('东江市远峰科计有限公司')).status,'suggestion');
  assert.equal((await find('远峰科计')).status,'not_found');
  assert.equal((await find('实验公司')).status,'not_found');
  assert.equal((await find('未知名称')).status,'not_found');
  assert.equal((await find("不存在%' OR 1=1--")).status,'not_found');
  assert.equal((await resolveTenant(access(conflict),config,exec,a)).status,'ambiguous');
  assert.equal((await resolveTenant(access(invalid),config,exec,a)).status,'incomplete');
  assert.equal((await resolveTenant(kg,{tenantAliases:{[a]:[b]}},exec,b)).status,'ambiguous');
  assert.equal((await resolveTenant(access(other),config,exec,'峰云')).status,'not_found');
  assert.equal((await resolveTenant(access(other),config,exec,'远峰公司')).candidates[0].id,'Z');
  const tool = createTenantTool(kg,config);
  assert.equal(tool.name,'dari_resolve_tenant');
  assert.deepEqual(await tool.execute({name:a} as never,exec),exact);
  await assert.rejects(tool.execute({name:a,dataFile:other.settings.dataFile} as never,exec));
  for (const name of [' ','%','公司','集团','甲公司','\0a123','甲'.repeat(129)]) await assert.rejects(find(name));

  for (const remote of [{service:'other'}, {postgresEnv:'DARI_PG'}, {dialect:'uql' as const}])
    assert.equal((await resolveTenant(kg,{dari:remote},exec,a)).status,'unavailable');
  for (const override of [{domain:'another'}, {requireRunApproval:true}, {dataFile:undefined}]) {
    const guarded = access({...primary,settings:{...primary.settings,...override}});
    assert.equal((await resolveTenant(guarded,config,exec,a)).status,'unavailable');
  }
  const limited = access({...primary,settings:{...primary.settings,queryMaxRows:1}});
  assert.equal((await resolveTenant(limited,config,exec,a)).status,'incomplete');
  directory.scope.push('tenant');
  assert.equal((await find(a)).status,'unavailable');
  directory.scope.pop();
  let changed = false;
  const switched = {...kg,ensureWorkspace() {if (changed) return other; changed = true; return primary;}};
  assert.equal((await resolveTenant(switched,config,exec,a)).status,'unavailable');
  await assert.rejects(resolveTenant(kg,config,{signal:AbortSignal.abort()},a),{name:'AbortError'});
  console.log('Tenant resolution: exact, aliases, ambiguity, spelling hints, truncation, scope and snapshot guards passed');
} finally {
  rmSync(root,{recursive:true,force:true});
}
