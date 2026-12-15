import assert from 'node:assert/strict';
import {focusedCapabilities} from '../packages/dari-model/src/focused-capabilities.ts';
import {derivePolicy} from '../packages/dari-model/src/derive-policy.ts';
import {parseOnlinePolicy} from '../packages/dari-model/src/online-policy.ts';
import {resolveIntent} from '../packages/dari-model/src/capability-intent.ts';

const subject='网络设备';
const source={subject,unit:'%',weights:['sample'],reductions:['mean'],
  conditions:[{statistic:'mean',operator:'>',result:'share'}]};
const d={choices:[{population:'network',label:subject,targets:['online_rate','alarm_rate']}],businessPolicies:[],
  observations:[{...source,title:'CPU',goal:'cpu'},{...source,title:'单板 CPU',goal:'board'},
    {...source,title:'整机 CPU',goal:'device'},{...source,title:'整机 CPU',goal:'server',subject:'服务器'}]};
const original=structuredClone(d);
const explore=(focus:unknown)=>focusedCapabilities(focus,d);
assert.equal(explore({purpose:'observation',terms:['整机 CPU']}).status,'Ambiguous');
assert.equal(explore({purpose:'observation',terms:['整机 CPU'],subject}).status,'Proven');
const exact=explore({purpose:'score',terms:['cpu','告警'],subject});
assert.ok('factors' in exact);
assert.deepEqual(exact.factors.map(f=>f.target),['metric/cpu','alarm_rate']);
assert.match(exact.factors[0].basis,/日均/);
assert.doesNotMatch(exact.factors[0].basis,/尖峰/);
const partial=explore({purpose:'score',terms:['cpu','温度'],subject});
assert.ok('missing' in partial);
assert.deepEqual(partial.missing,['温度']);
assert.equal(explore({purpose:'score',terms:['温度'],subject}).status,'Blocked');
assert.equal(explore({purpose:'score',subject:'未知'}).status,'Blocked');
for(const extra of [{sql:'x'},{terms:['CPU','cpu']},{terms:['']},{terms:['x',3]},{terms:[]},{purpose:'unknown'}])
  assert.equal(explore({purpose:'score',subject,...extra}).status,'Blocked');
assert.deepEqual(d,original);
const base={title:'运行评分',subject,factors:[{target:'online_rate',weight:61,complement:false},{target:'alarm_rate',complement:true}]};
const inferred=derivePolicy(base,d);
assert.equal(inferred.status,'Candidate');
if(inferred.status!=='Candidate')throw Error('Missing proof');
assert.equal(inferred.root.terms[1].weight,39);
assert.equal(inferred.root.denominator,'same');
const strict={...d,onlinePolicy:parseOnlinePolicy({id:'x',version:1,online:['Normal'],denominator:'known',exclude:['Alarm']})};
const different=derivePolicy(base,strict);
assert.equal(different.status,'Ambiguous');
if(different.status==='Ambiguous')assert.deepEqual(different.questions.map(q=>q.field),['denominator']);
assert.equal(derivePolicy({...base,factors:base.factors.map(({target})=>({target}))},d).status,'Ambiguous');
const published={...d,businessPolicies:[{id:'p',version:2,subject,result:'score',groupBy:['site','day']}]};
const policy={id:'p',version:2};
const matched=resolveIntent({policy,drill:['contributors']},published);
assert.equal(matched.status,'Matched');
if(matched.status==='Matched')assert.equal(matched.params.reduction,'score');
for(const wrong of [{subject:'服务器'},{groupBy:['site']},{result:'share'},{policy:{...policy,version:1}},{condition:{}}])
  assert.equal(resolveIntent({policy,...wrong},published).status,'Blocked');
console.log('Focus: exact names, alternatives, partial misses, reference and cohort checks passed');
