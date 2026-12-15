import assert from 'node:assert/strict';
import {resolveIntent} from '../packages/dari-model/src/capability-intent.ts';

const metric={subject:'设备',title:'功率',unit:'W',weights:['sample'],reductions:['mean','above_mean_share'],goal:'meter',conditions:[{statistic:'mean',operator:'>',result:'share'}]};
const ledger={label:'资产',population:'all',targets:['online_rate','alarm_rate','online_count','count']};
const directory={observations:[metric],choices:[ledger]};
const base={subject:metric.subject,metric:metric.title,groupBy:['day','site']};
const condition={statistic:'mean',operator:'>',value:0,unit:'W'};
const share={...base,result:'share',condition,denominator:'valid_subjects',drill:['denominator','numerator']};
const bind=(input:unknown)=>resolveIntent(input,directory);
const expect=(input:unknown,code:string)=>{
  const output=bind(input);
  assert.notEqual(output.status,'Matched');
  if(output.status!=='Matched')assert.equal(output.code,code);
};
const unweighted=bind({...share,weight:'subject'});
assert.equal(unweighted.status,'Blocked');
if(unweighted.status==='Blocked'){
  assert.equal(unweighted.field,'intent.weight');
  assert.match(unweighted.instruction,/保留 intent.condition/);
}
const ok=bind(share);
assert.equal(ok.status,'Matched');
if(ok.status==='Matched'){
  assert.deepEqual(ok.params,{goal:'meter',reduction:'share',statistic:'mean',operator:'>',threshold:0});
  assert.deepEqual(ok.required,['reading','hits']);
}
assert.equal(resolveIntent(share,{...directory,observations:[metric,{...metric,goal:'duplicate'}]}).status,'Ambiguous');
assert.equal(bind({...base,result:'mean'}).status,'Ambiguous');
expect({...base,result:'mean',weight:'subject'},'UNSUPPORTED_WEIGHT');
expect({...base,result:'max'},'UNSUPPORTED_REDUCTION');
expect({...share,condition:{...condition,value:Infinity}},'INVALID_THRESHOLD');
expect({...share,drill:['contributors']},'UNSUPPORTED_DRILL');
expect({...share,drill:['numerator','numerator']},'INVALID_DRILL');
expect({...share,condition:{...condition,unit:'kW'}},'UNIT_MISMATCH');
expect({...share,groupBy:['day']},'INVALID_GRAIN');
expect({...share,groupBy:['site','day','port']},'INVALID_GRAIN');
expect({...share,metric:'meter'},'UNKNOWN_METRIC');
expect({...share,tenant_id:'T1'},'INVALID_INTENT');
expect({...share,condition:{...condition,field:'k.watts'}},'UNSUPPORTED_CONDITION');
const status={subject:ledger.label,groupBy:['site'],result:'share'};
expect({...status,statuses:['alarm','online']},'UNSUPPORTED_RESULT');
expect({...status,statuses:['alarm'],online:'normal'},'INCOMPATIBLE_POLICY');
expect({...status,statuses:['online'],condition},'INCOMPATIBLE_GRAIN');
const online=bind({...status,statuses:['online'],online:'normal',denominator:'registered'});
assert.equal(online.status,'Matched');
if(online.status==='Matched')assert.deepEqual(online.params,{goal:'online_rate',population:'all',online:'normal',denominator:'registered'});
console.log('Capability intent: business names, ambiguity, units, grain, required actions and policy checks passed');
