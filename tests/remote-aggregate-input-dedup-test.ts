import assert from 'node:assert/strict';
import {analyze} from '../packages/dari-core/src/compiler.ts';
import {createFixtureModel} from '../packages/dari-core/src/testing/model.ts';
const {model}=createFixtureModel();
const dataset=model.datasets['demo::DeviceKpi'];
const tenant=dataset.members.tenant_id;
let checked=false;
const groupedModel={...model,datasets:{...model.datasets,[dataset.symbol]:{
    ...dataset,members:{...dataset.members,tenant_id:{
        ...tenant,type:tenant.type,
        capabilities:{projectable:true,groupable:true,filters:[],orderable:true}
    }}
}},check_type(intent){
    assert.equal(intent.source.kind,'regroup');
    const [source]=intent.source.inputs;
    assert(source);
    assert.deepEqual(intent.steps.map(step=>step.kind),['group_by','project','order_by','take']);
    const input=source.steps[0];
    assert(input.kind==='project'&&input.value.kind==='record');
    const fields=Object.values(input.value.fields);
    // Aggregates over the same member share one materialized input column.
    const cpu=fields.filter(value=>value.kind==='member'&&value.member.symbol==='cpu_usage');
    assert.equal(cpu.length,1,'same-member aggregate inputs materialize one column');
    assert(fields.some(value=>value.kind==='member'&&value.member.symbol==='tenant_id'));
    const names=Object.keys(input.value.fields);
    assert.deepEqual(new Set(names).size,names.length,'input field names stay unique');
    // Top-level aggregates reference the shared input column.
    const projection=intent.steps[1];
    assert(projection.kind==='project'&&projection.value.kind==='record');
    const refs=Object.values(projection.value.fields).filter(value=>value.kind==='call'&&['avg','max'].includes(value.name))
        .map(value=>value.args[0]);
    assert.equal(refs.length,2);
    assert.deepEqual(refs[0],refs[1],'avg and max reference the same input field');
    checked=true;
    throw new Error('test stops after checking the translated plan');
}};
const source='data result=query_remote! {let a=from(demo::DeviceKpi);let g=a |> group_by({owner:a.tenant_id});let rows=g |> project({rate_avg:avg(a.cpu_usage),rate_peak:max(a.cpu_usage),samples:count()});rows |> order_by(desc(rows.rate_peak)) |> top(20)};answer tree! {Answer []};';
const result=analyze(source,groupedModel);
assert(checked,`check_type was not reached; diagnostics: ${JSON.stringify(result.diagnostics)}`);
const cpuReferences=result.program?.references.filter(ref=>ref.symbol===dataset.symbol+'.cpu_usage');
assert.deepEqual(cpuReferences?.map(ref=>ref.at).sort((a,b)=>a-b),[
    source.indexOf('a.cpu_usage'),
    source.lastIndexOf('a.cpu_usage'),
],'each aggregate argument retains its source reference');
