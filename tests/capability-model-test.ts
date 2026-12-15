import assert from 'node:assert/strict';
import {proveCapability,verifyCapability,capabilityRules,memberRules,type SampleFacts,type MemberFacts} from '../packages/dari-model/src/capability-model.ts';
import {bindCapability,capabilityReceipt} from '../packages/dari-model/src/capability-receipt.ts';
import {searchMembers} from '../packages/dari-model/src/composition-adapters.ts';
import {deriveReduction} from '../packages/dari-model/src/metric-reduction.ts';

// No site, IC equipment status or day is needed to prove either example.
const group=['workshop','shift'],identity=['machine'];
const source:SampleFacts={kind:'samples',scope:'factory',dataset:'pressure',field:'load',clock:'at',
  group,projection:['area','period'],identity,rowKeys:['machine','sampleNo'],traceable:true,
  unit:{symbol:'kPa',quantity:'pressure',scale:1000},mean:true,maximum:false,repeatMean:true,multiplicity:'preserved'};
const sample=deriveReduction('mean','sample',false,group,'machine');
const equal=deriveReduction('mean','subject',false,group,'machine');
const one=proveCapability(source,sample),two=proveCapability(source,equal);
assert.equal(one.output.weight,'sample');
assert.equal(two.output.weight,'subject');
assert.deepEqual(two.steps.map(s=>s.lost),[['sampleNo'],['machine']]);
assert.deepEqual(two.steps[1].preserved,group);
assert.deepEqual(two.output.unit,source.unit);
assert.deepEqual(two.steps.map(s=>s.inputs),[[0],[1]]);
assert.throws(()=>proveCapability({...source,repeatMean:false},equal),/REAGGREGATION/);
assert.throws(()=>proveCapability({...source,mean:false},sample),/UNPROVEN/);
assert.throws(()=>proveCapability({...source,multiplicity:'expanded'},sample),/FAN_OUT/);
assert.throws(()=>proveCapability(source,deriveReduction('max','sample',true,group,'machine')),/UNPROVEN/);
assert.throws(()=>proveCapability({...source,unit:{...source.unit,scale:0}},sample),/INVALID_MEASURE/);
assert.throws(()=>proveCapability({...source,identity:[]},sample),/INVALID_KEYS/);
assert.throws(()=>proveCapability({...source,projection:['area']},sample),/INVALID_PROJECTION/);
assert.throws(()=>proveCapability({...source,scope:''},sample),/INVALID_SCOPE/);
const path=deriveReduction('share','sample',false,group,'machine',{statistic:'mean',operator:'>'});
const threshold={...source,threshold:17};
const ratio=proveCapability(threshold,path);
assert.equal(ratio.output.unit,'ratio');
assert.equal(ratio.output.denominator,'valid_subjects');
assert.throws(()=>proveCapability(source,path),/MISSING_THRESHOLD/);
assert.throws(()=>proveCapability(threshold,[...sample,...path.slice(1)]),/UNPROVEN/);
assert.throws(()=>proveCapability(threshold,[path[0],path[3]]),/UNPROVEN/);
assert.throws(()=>proveCapability(threshold,[...path,{op:'Ratio',keys:group}]),/UNPROVEN/);
verifyCapability(threshold,path,JSON.parse(JSON.stringify(ratio)));
assert.throws(()=>verifyCapability({...threshold,threshold:18},path,ratio),/MISMATCH/);
assert.throws(()=>verifyCapability(threshold,path.slice(0,3),ratio),/MISMATCH/);
for(const mutate of [
  (p:typeof ratio)=>p.steps[0].lost.push('workshop'),
  (p:typeof ratio)=>p.steps[1].inputs.splice(0,1,0),
  (p:typeof ratio)=>p.input.unit.scale=1,
  (p:typeof ratio)=>p.output.unit='count',
]){
  const altered=structuredClone(ratio);
  mutate(altered);
  assert.throws(()=>verifyCapability(threshold,path,altered),/MISMATCH/);
}

const catalog:MemberFacts={kind:'members',scope:'factory',dataset:'orders',matches:['complete'],eligible:['complete','open'],
  identity:['line','order'],group:['workshop'],projection:['area'],traceable:false};
const route=(...ops:string[])=>ops.map(op=>({op,keys:op==='DistinctIdentity'?['workshop','line','order']:['workshop']}));
const ledger=route('DistinctIdentity','CountIf','CountEligible','Ratio');
const result=proveCapability(catalog,ledger);
assert.equal(result.output.denominator,'eligible');
assert.deepEqual(result.steps.map(s=>s.inputs),[[0],[1],[1],[2,3]]);
assert.deepEqual(proveCapability(catalog,route('DistinctIdentity','CountEligible','CountIf','Ratio')).steps[3].inputs,[3,2]);
assert.throws(()=>proveCapability(catalog,ledger.slice(1)),/MISSING_INPUT/);
assert.throws(()=>proveCapability(catalog,route('DistinctIdentity','CountIf','Ratio')),/MISSING_INPUT/);
assert.throws(()=>proveCapability(catalog,route('DistinctIdentity','Count')),/INVALID_POPULATION/);
assert.throws(()=>proveCapability({...catalog,matches:['cancelled']},ledger),/OUTSIDE_POPULATION/);
const evidence={plan:{search:searchMembers(catalog,'share'),dataset:catalog.dataset,scope:catalog.scope,group_key:'workshop',matches:catalog.matches,
  eligible:catalog.eligible,identity:catalog.identity,operations:[...ledger.map(s=>s.op),'IncludeEmptyGroups']},
  contract:result,checked:['area'],actions:[]};
assert.equal(capabilityReceipt(evidence).drill,'unavailable');
assert.throws(()=>capabilityReceipt({...evidence,actions:['details']}),/DRILL_UNPROVEN/);
assert.throws(()=>capabilityReceipt({...evidence,checked:['unrelated']}),/MISMATCH/);
const execution={source:'compiled',required:[]};
const binding=bindCapability(evidence,execution);
binding.replay();
execution.source='replaced';
assert.throws(()=>binding.replay(),/MISMATCH/);
assert.ok(Object.isFrozen(capabilityRules[0])&&Object.isFrozen(memberRules[0].inputs));
console.log('Capability v1: independent factory measures, count branches, replay, projection and interaction guards passed');
