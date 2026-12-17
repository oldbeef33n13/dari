import assert from 'node:assert/strict';
import {analyze,check} from '../packages/dari-core/src/compiler.ts';
import {ModelCheckFailure,proofTarget} from '../packages/dari-core/src/model.ts';
import {SourceOffsets} from '../packages/dari-core/src/source.ts';
import {createFixtureModel} from '../packages/dari-core/src/testing/model.ts';
const {model}=createFixtureModel();
const fixedText='answer tree! {Answer [h1 ["最近 7 天"],p ["超过 80%"]]};';
assert.deepEqual(check(fixedText,model).warnings,[]);
assert.throws(()=>check('answer tree! {Answer [p [Lit(value="7")]]};',model), /Unknown component Lit/);
const refusal='dimension is not authorized for grouping';
function rejected(source:string,message:string,expression?:string){
 const span=expression?new SourceOffsets(source).toBytes(source.indexOf(expression),source.indexOf(expression)+expression.length):undefined;
 const checker={...model,relations:{...model.relations,'demo::Peer':{
  kind:'relation' as const,id:'peer',symbol:'demo::Peer',from:'demo::DeviceKpi',to:'demo::DeviceKpi',
  fromCardinality:'One' as const,toCardinality:'Many0' as const
 }},check_type(){throw new ModelCheckFailure([{message,locs:span?[{source:'<input>',start:{offset:span.start},end:{offset:span.end}}]:[]}]);}};
 const result=analyze(source,checker);
 assert.equal(result.diagnostics.length,1);
 return result.diagnostics[0];
}
const ungrouped='data result=query_remote! {let a=from(demo::DeviceKpi);let output=a |> project({name:a.name,owner:a.tenant_id,cpu:a.cpu_usage});output |> order_by(desc(output.cpu)) |> top(5)};answer tree! {Answer []};';
const missing=rejected(ungrouped,refusal,'a.tenant_id');
assert.equal(missing.code,'model-grouping');assert.equal(missing.expression,'a.tenant_id');
assert.match(missing.suggestion!,/group_by\(a\)/);
assert.match(missing.suggestion!,/源节点的引用字段不自动成为目标身份/);
assert.equal(missing.at,ungrouped.indexOf('a.tenant_id'));
const grouped=ungrouped.replace('let output=a |>','let grouped=a |> group_by(a);let output=grouped |>');
const invalid=rejected(grouped,refusal,'a.name');
assert.equal(invalid.code,'model-grouping');assert.match(invalid.reason!,/已经按身份分组/);
assert.match(invalid.suggestion!,/保留记录粒度/);
assert(!invalid.suggestion!.includes('group_by(a)'),'Do not advise repeating an existing grouping');

const dataset=model.datasets['demo::DeviceKpi'];
const identityAggregate='data result=query_remote! {let a=from(demo::DeviceKpi);let g=a |> group_by(a);let rows=g |> project({n:count(),peak:max(a.device_id)});rows |> order_by(desc(rows.n)) |> top(5)};answer tree! {Answer []};';
assert.equal(analyze(identityAggregate,model).diagnostics[0].code,'identity-aggregate-key');
let checkedIdentity=false;
const identityModel={...model,datasets:{...model.datasets,[dataset.symbol]:{
 ...dataset,identityKeys:['tenant_id','device_id'],
}},check_type(intent){
 assert.equal(intent.source.kind,'regroup');
 const [source]=intent.source.inputs;
 assert(source);
 assert.deepEqual(intent.steps.map(step=>step.kind),['group_by','project','order_by','take']);
 const keys=intent.steps[0];
 const input=source.steps[0];
 assert(keys.kind==='group_by'&&keys.value.kind==='record');
 assert.equal(Object.keys(keys.value.fields).length,2);
 assert(input.kind==='project'&&input.value.kind==='record');
 assert.deepEqual(Object.values(input.value.fields).slice(0,2).map(value=>
  value.kind==='member'?value.member.symbol:undefined),['tenant_id','device_id']);
 checkedIdentity=true;
 throw new Error('test stops after checking the translated plan');
}};
analyze(identityAggregate,identityModel);
assert(checkedIdentity);
const relatedProjection=`data result=query_remote! {
 let np=from(demo::DeviceKpi);
 let linked=np |> connect(demo::Peer).as!(nd);
 let g=linked |> group_by(np);
 g |> project({name:g.nd.name,n:count()})
};answer tree! {Answer []};`;
const peerId='device-peer';
const peerDataset={...dataset,id:peerId,symbol:'demo::DevicePeer',identityKeys:['device_id'],identityAttributes:['name'],
 members:Object.fromEntries(Object.entries(dataset.members).map(([key,member])=>[key,{...member,owner:peerId}]))};
const peer={kind:'relation' as const,id:'peer',symbol:'demo::Peer',from:dataset.id,to:peerDataset.id,
 fromCardinality:'One' as const,toCardinality:'One' as const,fromIdentityDeterminesJoin:true};
let checkedRelatedProjection=false;
const relatedModel={...model,datasets:{...model.datasets,[dataset.symbol]:{
 ...dataset,identityKeys:['device_id'],identityAttributes:['name']
},[peerDataset.symbol]:peerDataset},relations:{...model.relations,[peer.symbol]:peer},check_type(){
 checkedRelatedProjection=true;
 throw new Error('test stops after checking the translated plan');
}};
const [relatedDiagnostic]=analyze(relatedProjection,relatedModel).diagnostics;
assert.equal(relatedDiagnostic.code,'identity-projection');
assert.equal(relatedDiagnostic.expression,'g.nd.name');
assert.equal(relatedDiagnostic.at,relatedProjection.indexOf('g.nd.name'));
assert.equal(relatedDiagnostic.end,relatedDiagnostic.at+'g.nd.name'.length);
assert.match(relatedDiagnostic.suggestion!,/\bnd\.name\b/);
const unprovenProjection=relatedProjection.replace('g.nd.name','g.nd.tenant_id');
assert.equal(analyze(unprovenProjection,relatedModel).diagnostics[0].suggestion,undefined);
const manyPeers={...relatedModel,relations:{...relatedModel.relations,[peer.symbol]:{...peer,toCardinality:'Many0' as const}}};
assert.equal(analyze(relatedProjection,manyPeers).diagnostics[0].suggestion,undefined);
assert.equal(checkedRelatedProjection,false);
analyze(relatedProjection.replace('g.nd.name','nd.name'),relatedModel);
assert(checkedRelatedProjection);

const tenant=dataset.members.tenant_id;
const partitionModel={...model,check_type(intent,encoded){
 const join=intent.steps[0];
 const limit=intent.steps.at(-1);
 assert(join.kind==='identity_join'&&limit?.kind==='take');
 const key=dataset.members.device_id.type;
 const integer={kind:'scalar',name:'Int'} as const;
 const fields={
  device:key,
  ...(join.mode==='left_join'?{ranked_device:{kind:'option' as const,inner:key}}:{}),
  partition_total_count:integer,
  partition_fetched_count:integer
 };
 return {element:{kind:'schema' as const,fields},container:'table' as const,maxRows:limit.count,
  receipt:proofTarget(intent,model.contractId,encoded),plan:{}};
}};
const joinedPartition=`data rows=query_remote! {
 let a=from(demo::DeviceKpi);
 let b=from(demo::DeviceKpi);
 let details=a |> project({device:a.device_id});
 let scores=b |> project({ranked_device:b.device_id});
 let ranked=scores |> order_by(asc(scores.ranked_device)) |> top(5);
 let joined=details |> connect(allow_none(ranked));
 let matched=joined |> filter(is_some(joined.ranked_device));
 matched |> truncate_per({device:matched.device},asc(matched.device),4)
   |> order_by(asc(matched.device)) |> top(20)
};answer tree! {Answer []};`;
check(joinedPartition,partitionModel);
check(joinedPartition.replace('connect(allow_none(ranked))','filter(exists(ranked))').replace('joined |> filter(is_some(joined.ranked_device))','joined'),partitionModel);
// The model owns the proof. Check that the host preserves the model's
// decision and points failures at the operation even across joined branches.
const partitionMessage='truncate_per requires a proven partition count bound';
const deniedPartition=rejected(joinedPartition,partitionMessage,'truncate_per');
assert.equal(deniedPartition.message,partitionMessage);
assert.equal(deniedPartition.at,joinedPartition.indexOf('truncate_per'));
const nullableKeyModel={...model,datasets:{...model.datasets,[dataset.symbol]:{
 ...dataset,members:{...dataset.members,tenant_id:{
  ...tenant,type:{kind:'option' as const,inner:tenant.type},
  capabilities:{projectable:false,groupable:true,filters:[],orderable:true}
 }}
}}};
const nullableGroup='data result=query_remote! {let a=from(demo::DeviceKpi);let g=a |> filter(is_some(a.tenant_id)) |> group_by({owner:a.tenant_id});g |> project({owner:g.owner,n:count()})};answer tree! {Answer []};';
const [nullableFinding]=analyze(nullableGroup,nullableKeyModel).diagnostics;
assert.equal(nullableFinding.code,'model-filter-operation');
assert.equal(nullableGroup.slice(nullableFinding.at,nullableFinding.end),'is_some(a.tenant_id)');
assert.equal(nullableFinding.suggestion,undefined);
for(const unrelated of [
 nullableGroup.replace('is_some','is_none'),
 nullableGroup.replace('owner:a.tenant_id','owner:a.device_id'),
 nullableGroup.replace('is_some(a.tenant_id)','is_some(a.tenant_id) || a.name == "A"'),
]){
 const [finding]=analyze(unrelated,nullableKeyModel).diagnostics;
 assert.equal(finding.code,'model-filter-operation');
 assert.equal(finding.suggestion,undefined);
}

const missingGroup='data result=query_remote! {let a=from(demo::DeviceKpi);a |> project({n:count()})};answer tree! {Answer []};';
const [aggregateFinding]=analyze(missingGroup,model).diagnostics;
assert.equal(aggregateFinding.code,'remote-aggregate-group-by');
assert.equal(missingGroup.slice(aggregateFinding.at,aggregateFinding.end),'count()');
assert.match(aggregateFinding.suggestion!,/group_by\(\{\}\)/);
const optional='data picked:Option(demo::TenantId)=None;data result=query_remote! {let a=from(demo::DeviceKpi);let filtered=a |> filter(a.name == "A") |> filter(a.tenant_id == picked);let output=filtered |> project({name:a.name});output |> order_by(asc(output.name)) |> top(5)};answer tree! {Answer []};';
const parameter=rejected(optional,'Nullable filter parameter requires explicit (comparison) |> unwrap_or(False) or True','a.tenant_id == picked');
assert.equal(parameter.code,'model-optional-predicate');
assert.match(parameter.suggestion!,/deny_none\(a.tenant_id == picked\)/);
assert.match(parameter.suggestion!,/allow_none\(a.tenant_id == picked\)/);
assert(!parameter.suggestion!.includes('a.name'));
assert.equal(parameter.at,optional.indexOf('a.tenant_id'));
const bool=rejected(optional,'Predicate requires Bool; got Option(Bool)','a.tenant_id == picked');
assert.equal(bool.code,'model-optional-predicate');assert.match(bool.reason!,/可空参数/);
const peerPredicate='b.tenant_id == request.picked';
const exists=optional.replace('data picked:Option(demo::TenantId)=None;', 'data request:Schema({picked:Option(demo::TenantId)})=input();').replace(
 'let filtered=a |> filter(a.name == "A") |> filter(a.tenant_id == picked)',
 'let b=from(demo::DeviceKpi);let filtered=a |> filter(exists(demo::Peer, a, b, b.tenant_id == request.picked)) |> filter((a.tenant_id == request.picked) |> unwrap_or(False))'
);
for(const location of [peerPredicate,undefined]){
 const diagnostic=rejected(exists,'Predicate requires Bool; got Option(Bool)',location);
 assert.equal(diagnostic.expression,peerPredicate,JSON.stringify(diagnostic));
 assert.equal(diagnostic.at,exists.indexOf(peerPredicate));
 assert.match(diagnostic.suggestion!,/\(b.tenant_id == request\.picked\) \|> unwrap_or\(False\)/);
 assert(!diagnostic.suggestion!.includes('a.tenant_id'));
}
const compound=optional.replace('data picked:Option(demo::TenantId)=None;', 'data request:Schema({picked:Option(demo::TenantId)})=input();').replace('filter(a.name == "A") |> ', '').replace('filter(a.tenant_id == picked)', 'filter(a.tenant_id == request.picked || a.tenant_id != request.picked)');
const compoundDiagnostic=rejected(compound,'Predicate requires Bool; got Option(Bool)','a.tenant_id == request.picked');
assert.equal(compoundDiagnostic.expression,'a.tenant_id == request.picked || a.tenant_id != request.picked');
assert.equal(compoundDiagnostic.reason!.match(/是可空参数/g)?.length,2);
for(const policy of ['allow_none','deny_none'])
 assert.ok(compoundDiagnostic.suggestion!.includes(policy+'('+compoundDiagnostic.expression+')'));
// Context diagnoses discriminate Table from an already optional row.
const table=analyze('data rows=table([{n:1},{n:2}]);data picked=into_opt(rows);answer tree! {Answer []};').diagnostics[0];
assert.equal(table.code,'optional-row-bound');assert.match(table.suggestion!,/top\(1\)/);
const repeated=analyze('data rows=table([{n:1}]);data picked=into_opt(rows);data again=into_opt(picked);answer tree! {Answer []};').diagnostics[0];
assert.equal(repeated.code,'plan-operator-context');assert.match(repeated.suggestion!,/map_opt\(picked,/);
console.log('Model repairs: located grouping guidance, stable identity versus reference, explicit nullable comparison and plan-context suggestions passed');

const detail=rejected(ungrouped,'graph raw projection crosses a multiplying relation; declare row_grain association for explicit relationship rows, or use correlated EXISTS to retain root row grain');
assert.equal(detail.code,'relation-detail-grain');
assert.match(detail.suggestion!,/两侧身份/);
const aggregate=rejected(ungrouped,'graph measure source may be multiplied by a joined relation: peer','a.cpu_usage');
assert.equal(aggregate.code,'relation-grain');
assert.equal(aggregate.expression,'a.cpu_usage');
assert.match(aggregate.message,/demo::Peer/);
assert.match(aggregate.suggestion!,/group_by.*count_distinct.*exists/);

const scopeQuery=(steps:string)=>`data result=query_remote! {
 let a=from(demo::DeviceKpi);
 let b=from(demo::DeviceKpi).as!(peer);
 let c=from(demo::DeviceKpi);
 ${steps}
};answer tree! {Answer []};`;
const probe='a |> filter(exists(demo::Peer, a, b, b.name == "B"))';
function scopeFinding(steps:string,code:string,target:string){
 const source=scopeQuery(steps);
 const finding=rejected(source,'unexpected model call');
 assert.equal(finding.code,code,JSON.stringify(finding));
 assert.equal(source.slice(finding.at,finding.end),target);
 return finding;
}
const expired=scopeFinding(
 `let filtered=${probe} |> filter(a.name == "A"); filtered |> project({name:b.name})`,
 'exists-peer-scope','b.name');
assert.match(expired.suggestion!,/connect/);
const aliasQuery=scopeQuery('a |> filter(exists(demo::Peer, a, b, peer.name == "B")) |> project({name:a.name})');
assert.equal(rejected(aliasQuery,refusal).code,'model-grouping');
scopeFinding(`let filtered=${probe} |> filter(a.name == "A"); filtered |> project({name:peer.name})`,
 'exists-peer-scope','peer.name');
const unrelated=scopeFinding(
 'a |> filter(exists(demo::Peer, a, b, c.name == "B")) |> project({name:a.name})',
 'relation-scope','c.name');
assert.equal(unrelated.suggestion,undefined);
const nested='exists(demo::Peer, a, c, c.name == "C")';
scopeFinding(
 `a |> filter(exists(demo::Peer, a, b, b.name == "B" && ${nested})) |> project({name:a.name})`,
 'nested-exists',nested);
const projectedScope=scopeFinding(
 'let output=a |> project({name:a.name}); output |> filter(a.name == "A")',
 'relation-scope','a.name');
assert.match(projectedScope.suggestion!,/绑定 project 的结果/);
const sequential=rejected(scopeQuery(
 `${probe} |> filter(exists(demo::Peer, a, c, c.name == "C")) |> project({name:a.name})`
),'passed binding checks');
assert.match(sequential.message,/passed binding checks/);

function capturePeerPlan(source:string){
 let plan:unknown;
 const checker={...model,datasets:{...model.datasets,[dataset.symbol]:{...dataset,identityKeys:['device_id']}},
 relations:{...model.relations,'demo::Peer':{
  kind:'relation' as const,id:'peer',symbol:'demo::Peer',from:dataset.id,to:dataset.id,
  fromCardinality:'One' as const,toCardinality:'Many0' as const
 }},check_type(intent:unknown){plan=intent;throw new ModelCheckFailure([{message:'captured peer plan'}]);}};
 assert.match(analyze(source,checker).diagnostics[0].message,/captured peer plan/);
 assert.ok(plan);
 return plan;
}
for(const predicate of ['exists(selected)', 'exists(selected) && True', '!exists(selected)', 'exists(selected) || b.name == "B"']){
 const projectedPeer=scopeQuery(
  `let selected=c |> project({id:c.device_id}); a |> filter(exists(demo::Peer, a, b, ${predicate})) |> project({name:a.name})`);
 const explicitProjectedPeer=scopeQuery(
  `let selected=c |> project({id:c.device_id}); let admitted=b |> filter(${predicate}); a |> filter(exists(demo::Peer, a, admitted, True)) |> project({name:a.name})`);
 assert.deepEqual(capturePeerPlan(projectedPeer),capturePeerPlan(explicitProjectedPeer));
}
