import assert from 'node:assert/strict';
import {dariHost} from '../packages/dari-model/src/dari-host.ts';
import {DiagnosticFailure} from '../packages/dari-core/src/diagnostics.ts';
import {check,type Type} from '../packages/dari-core/src/compiler.ts';
import {resolve} from '../packages/dari-core/src/runtime.ts';
import {proofTarget,storage,type ModelPort,type DatasetSymbol,type ResultColumn} from '../packages/dari-core/src/model.ts';
import type {SqlRow} from '../packages/dari-core/src/database.ts';
import {sharedTypes} from '../packages/dari-core/src/shared-types.ts';
const scalar=(name:string):Type=>({kind:'scalar',name});
const phase:Type={kind:'nominal',name:'demo::Phase',inner:scalar('Int'),codec:{variants:['Up','Down'],parse(v){if(v!=='Up'&&v!=='Down')throw Error('Invalid Phase');return v;},encode(v){return v==='Up'?10:v==='Down'?20:assert.fail('Invalid Phase');},decode(v){return v===10?'Up':v===20?'Down':assert.fail('Invalid phase wire');}}};
const fields={id:scalar('String'),rate:sharedTypes.Ratio,phase,active:scalar('Bool'),clock:sharedTypes.DateTimeUtc,epoch:sharedTypes.EpochMillis,n:{kind:'option',inner:scalar('Int')} as Type};
const dataset:DatasetSymbol={kind:'dataset',id:'device',symbol:'demo::Device',members:Object.fromEntries(Object.entries(fields).map(([name,type])=>[name,{kind:'dimension',id:name,symbol:name,owner:'device',type}]))};
const sample=(id:string,n:number|null=1):SqlRow=>({id,rate:0.12,phase:10,active:1,clock:'2026-11-16T00:00:00.000Z',epoch:1794787200000,n});
function fixture(rows:SqlRow[]){
 const trace={calls:0};
 const model:ModelPort={contractId:'remote-boundary/v1',implementationId:'remote-boundary/impl1',datasets:{'demo::Device':dataset},types:{'demo::Phase':phase},
  check_type(intent,encoded){const step=intent.steps.find(s=>s.kind==='project');assert(step?.kind==='project'&&step.value.kind==='record');const output=Object.fromEntries(Object.entries(step.value.fields).map(([name,value])=>{assert(value.kind==='member');return [name,value.member.type];}));const count=intent.steps.find(s=>s.kind==='take');const maxRows=count?.count;const columns=Object.entries(output).map(([name,t])=>({name,...storage(t)}));return {element:{kind:'schema',fields:output},maxRows,container:'table',receipt:proofTarget(intent,model.contractId,encoded),plan:{request:'REMOTE_ONLY',columns,max_rows:maxRows}};},
  execute(plan){trace.calls++;const p=plan as {request:string;columns:ResultColumn[];max_rows:number};assert.equal(p.request,'REMOTE_ONLY');return {rows:rows.map(row=>Object.fromEntries(p.columns.map(c=>[c.name,row[c.name]]))),columns:p.columns,max_rows:p.max_rows};}
 };
 const run=(source:string)=>resolve(check(source,model),{},{model});

 return {model,trace,run};
}
const remote=(n:number,columns='id:a.id,rate:a.rate,phase:a.phase,active:a.active,clock:a.clock,epoch:a.epoch,n:a.n')=>`data raw=query_remote! {from(demo::Device).as!(a) |> project({${columns}}).as!(r) |> order_by(asc(r.id)) |> top(${n})};`;
const answer=(body:string)=>'answer tree! {Answer ['+body+']};';
{
 const choose=answer('if let Some(row)=raw [UseValue(ref=row.id)] else ["empty"]');
 const ranked=remote(1,'id:a.id').replace('top(1)','top(1) |> into_opt()');
 for(const [population,expected] of [[[],{tag:'None'}],[[sample('A')],{tag:'Some',value:{id:'A'}}]] as const){
  const f=fixture([...population]);

   const checked=check(ranked+choose,f.model);
   assert.deepEqual(resolve(checked,{},{model:f.model}).values.raw,expected);
   assert.equal(f.trace.calls,1);
   for(const conversion of ['src |> into_opt()', 'into_opt(src)']){
    const table=(count:number)=>remote(count,'id:a.id').replace('data raw','data src')+'data raw='+conversion+';'+choose;
    assert.deepEqual(f.run(table(1)).values.raw,expected);
    assert.throws(()=>check(table(2),f.model),/proven result bound/);
   }


   for(const invalid of [ranked.replace('top(1)','top(2)'),ranked.replace('top(1) |> ','')]){
    assert.throws(()=>check(invalid+choose,f.model),/into_opt requires a proven result bound <= 1/);
   }
 }
 const f=fixture([sample('A'),sample('B')]);

  assert.throws(()=>f.run(ranked+choose),/exceeds published row bound/);
}
{
 const f=fixture([{...sample('A'),vendor:'A'},{...sample('B'),vendor:null}]);

  assert.throws(()=>f.run(remote(2,'vendor:a.id')+answer('Table(data=raw)')),
   /L1:.*\[raw\].*预期数据类型失配.*第 2 行，列 "vendor"[\s\S]*模型预期 String，远端返回 NULL/);
}
{
 const f=fixture([sample('Z',null),sample('A'),sample('M')]);

  const direct=f.run(remote(3)+answer('Table(data=raw)'));assert.equal(f.trace.calls,1);assert.deepEqual(direct.values.raw[0],{id:'Z',rate:0.12,phase:'Up',active:true,clock:'2026-11-16T00:00:00.000Z',epoch:1794787200000,n:null});
  const before=f.trace.calls;f.run(remote(500)+answer('"unused"'));assert.equal(f.trace.calls,before);
}
{
 const f=fixture(Array.from({length:500},(_,i)=>sample(String(i))));
  assert.throws(()=>check(remote(501)+answer('"unused"'),f.model),/500|bound/);
  const full=check(remote(500,'id:a.id')+answer('Table(data=raw)'),f.model,{host:dariHost});
  assert.equal(resolve(full,{},{model:f.model}).values.raw.length,500);
  assert.equal(check(remote(50)+answer('Table(data=raw)'),f.model).bindings.get('raw')?.result?.maxRows,50);
}
{
 const f=fixture([sample('a')]);
  const source=remote(1)+answer('Table(data=raw)');
  const invalid={...f.model,execute(...args:Parameters<typeof f.model.execute>){
   const result=f.model.execute(...args);result.rows[0].epoch='wrong';return result;
  }};
  assert.throws(()=>resolve(check(source,invalid),{},{model:invalid}),/EpochMillis/);
  const single=remote(1,'id:a.id').replace('top(1)','top(1) |> into_opt()')+answer('if let Some(row)=raw [UseValue(ref=row.id)] else ["empty"]');assert.match(f.run(single).answer,/a/);
}
{
 const f=fixture([sample('a')]);
  const unsupported=remote(3,'id:a.id').replace('top(3)','top(3) |> unavailable(r.id != "x")')+answer('Table(data=raw)');
  assert.throws(()=>check(unsupported,f.model),(error:Error)=>{
   assert.match(error.message,/Unsupported model query operation unavailable/);
   assert.match(error.message,new RegExp('L1:'+ (unsupported.indexOf('unavailable(')+1) + ' '));
   assert.doesNotMatch(error.message,/bound|@block\//);
   return true;
  });
}
console.log('Remote boundary: opaque non-SQL execution, lazy acquisition, ordering, codecs, empty results and independent 500/110 bounds passed');

{
 const f=fixture([sample('A'),sample('B')]);

  const target='demo::DeviceBase';
  const all=target+'::ALL';
  const peer={...dataset,id:'second',symbol:'demo::Second',members:{n:{...dataset.members.n,owner:'second'}}};
  f.model.datasets={...f.model.datasets,[peer.symbol]:peer};
  f.model.castTargets=new Map([[target,{sources:[dataset.symbol,peer.symbol],
   dimensions:[{name:'id',type_name:'String'},{name:'kind',type_name:'demo::Phase'}],measures:[]}]]);
  f.model.abstractDatasetUnions=new Map([['demo::ALL',{id:'demo::ALL',all,rowType:target,names:[],
   datasets:[dataset.id,peer.id],members:[dataset,peer].map((node,i)=>({dataset:node.id,fields:[['id','id'],['kind','']],constants:[['kind',i?'demo::Phase::Down':'demo::Phase::Up']]}))}]]);
  const element:Type={kind:'schema',fields:{id:scalar('String')}};
  f.model.check_type=(intent,encoded)=>{
   assert.equal(intent.source.kind,'union_all');
   assert.equal(intent.source.inputs.length,2);
   for(const branch of intent.source.inputs){
    assert.deepEqual(branch.steps.map(s=>s.kind),['cast_as','project']);
    const cast=branch.steps[0];
    assert(cast.kind==='cast_as'&&cast.target===target);
   }
   assert.equal(intent.steps.at(-1)?.kind,'take');
   return {element,container:'table',maxRows:2,receipt:proofTarget(intent,f.model.contractId,encoded),
    plan:{request:'REMOTE_ONLY',columns:[{name:'id',...storage(element.fields!.id)}],max_rows:2}};
  };
  const source=(members:string,type=target)=>`data rows=query_remote! {
   let a=from_union!(${type}, ${members});
   let projected=a |> project({id:a.id});
   projected |> order_by(asc(projected.id)) |> top(2)
  };`+answer('Table(data=rows)');
  assert.deepEqual(f.run(source(all)).values.rows,[{id:'A'},{id:'B'}]);
  assert.deepEqual(f.run(source('[demo::Device,demo::Second]')).values.rows,[{id:'A'},{id:'B'}]);
  assert.equal(f.trace.calls,2);

  assert.throws(()=>check(source(all,'demo::Missing'),f.model),/No Dataset member contract/);
  assert.throws(()=>check(source('[]'),f.model),/nonempty static Dataset list/);
  assert.throws(()=>check(source('[demo::Device,demo::Device]'),f.model),/at most once/);
  const members=f.model.abstractDatasetUnions.get('demo::ALL')!.members!;
  members[0].traits=[['demo::WithParts','parts']];
  members[1].traits=[['demo::WithSensors','sensors']];
  assert.throws(()=>check(source(all,target+' + demo::WithParts + demo::WithSensors'),f.model),
   /没有成员同时实现 demo::WithParts、demo::WithSensors/);
  assert.throws(()=>check(source(all,target+' + ?demo::Typo'),f.model),/未发布能力 demo::Typo/);
  assert.throws(()=>check(source(all,target+' + demo::WithParts + ?demo::WithParts'),f.model),/Duplicate union constraint/);
  const checkUnion=f.model.check_type;
  f.model.check_type=(intent,encoded)=>{
   assert.equal(intent.steps[0].kind,'filter');
   const output=intent.steps[1];
   assert(output.kind==='project'&&output.value.kind==='record');
   assert.deepEqual(Object.keys(output.value.fields),['id']);
   return checkUnion(intent,encoded);
  };
  const dynamic='data excluded=demo::Phase::Up;'+source(all).replace('a |> project','a |> filter(a.kind != excluded) |> project');
  assert.deepEqual(f.run(dynamic).values.rows,[{id:'A'},{id:'B'}]);
  f.model.check_type=checkUnion;
  f.model.check_type=(intent,encoded)=>{
   assert.equal(intent.source.kind,'union_all');
   assert.equal(intent.source.inputs.length,2);
   for(const [index,branch] of intent.source.inputs.entries()){
    assert.deepEqual(branch.steps.map(step=>step.kind),['filter','cast_as','project']);
    const filter=branch.steps[0];
    assert(filter.kind==='filter'&&filter.predicate.kind==='binary'&&filter.predicate.left.kind==='member');
    assert.equal(filter.predicate.left.member.id,index===0?'id':'n');
   }
   return {element,container:'table',maxRows:2,receipt:proofTarget(intent,f.model.contractId,encoded),
    plan:{request:'REMOTE_ONLY',columns:[{name:'id',...storage(element.fields!.id)}],max_rows:2}};
  };
  const filtered=`data rows=query_remote! {
   let a=from(demo::Device);
   let b=from(demo::Second);
   let first=a |> filter(a.id == "A");
   let second=b |> filter(b.n == 1);
   let merged=union_all!(demo::DeviceBase,[first,second]);
   let result=merged |> project({id:merged.id});
   result |> order_by(asc(result.id)) |> top(2)
  };`+answer('Table(data=rows)');
  assert.deepEqual(f.run(filtered).values.rows,[{id:'A'},{id:'B'}]);
  assert.throws(()=>check(filtered.replace('union_all!(demo::DeviceBase,[first,second])','first |> union_all(second)'),f.model),/Remote union_all requires an explicit row type/);
  assert.throws(()=>check(filtered.replace('union_all!(demo::DeviceBase,[first,second])','first |> cast_as!(demo::DeviceBase)'),f.model),/Unknown macro cast_as/);
  f.model.castTargets.get(target)!.sources=[dataset.symbol];
  assert.throws(()=>check(filtered,f.model),/Dataset demo::Second cannot align to demo::DeviceBase/);
  f.model.check_type=checkUnion;
}

{
 const {model}=fixture([]);
 function locations(body:string,expressions:string[]){
  const source=`data raw=query_remote! {${body}};`+answer('Table(data=raw)');
  assert.throws(()=>check(source,model),(error:unknown)=>{
   assert(error instanceof DiagnosticFailure);
   assert.deepEqual(error.diagnostics.map(item=>item.at),expressions.map(expr=>source.indexOf(expr)));
   return true;
  });
 }
 locations(`let a=from(demo::Device);
  a |> filter(a.bad_filter == 1) |> project({id:a.bad_field})`,['a.bad_filter','a.bad_field']);
 locations(`let invalid=from(demo::Invalid).as!(i);
  from(demo::Unknown).as!(u) |> project({id:u.id})`,['from(demo::Invalid)','from(demo::Unknown)']);
 locations(`let missing=from(demo::Missing).as!(m);
  let dependent=missing |> connect(demo::Ignored).as!(child);
  let other=from(demo::Other).as!(o);
  other |> project({id:o.id})`,['from(demo::Missing)','from(demo::Other)']);
 locations(`let a=from(demo::Device); let b=from(demo::Device);
  let l=a |> project({id:a.bad_left}); let r=b |> project({id:b.bad_right});
  l |> connect(deny_none(r))`,['a.bad_left','b.bad_right']);
 locations(`let a=from(demo::Device); let rows=a |> project({id:a.id});
  rows |> order_by(asc(rows.id)) |> truncate(3) |> project({x:count(),y:avg(rows.id)})`,['count()','avg(rows.id)']);
}

{
 const f=fixture([]);
 const element:Type={kind:'schema',fields:{score:scalar('Int')}};
 f.model.check_type=(intent,encoded)=>{
  assert.equal(intent.source.kind,'regroup');
  if(intent.source.kind!=='regroup')assert.fail('Expected a selected input relation');
  assert.deepEqual(intent.source.inputs[0].steps.map(step=>step.kind),['project','order_by','take']);
  assert.deepEqual(intent.steps.map(step=>step.kind),['project','project']);
  const projection=intent.steps[0];
  assert(projection.kind==='project'&&projection.value.kind==='record');
  assert.equal(projection.value.fields.incremented.kind,'binary');
  return {element,maxRows:2,container:'table',receipt:proofTarget(intent,f.model.contractId,encoded),plan:{}};
 };
 const source=`data result=query_remote! {
  let a=from(demo::Device);
  let rows=a |> project({id:a.id,n:a.n});
  let selected=rows |> order_by(asc(rows.id)) |> top(2);
  let computed=selected |> project({incremented:selected.n+1});
  computed |> project({score:computed.incremented})
 };`+answer('Table(data=result)');
 assert.equal(check(source,f.model).bindings.get('result')?.result?.maxRows,2);
}
