import assert from 'node:assert/strict';
import {parseOnlinePolicy,describeOnline} from '../packages/dari-model/src/online-policy.ts';

const base={id:'customer_v2',version:2,online:['Normal'],denominator:'known'};
assert.equal(parseOnlinePolicy(undefined),undefined);
for(const input of [null,[],false,{},...[
  {id:'a"]'}, {version:0}, {version:1.1}, {version:'1'}, {online:[]},
  {online:['Normal','Normal']}, {online:['Unknown']}, {online:[null]}, {exclude:null},
  {exclude:['Normal']}, {exclude:['Alarm','Alarm']}, {exclude:['__proto__']},
  {exclude:['Offline'],denominator:'all'}, {denominator:'invalid'}, {field:'status'},
].map(overrides=>({...base,...overrides}))])assert.throws(()=>parseOnlinePolicy(input));
const restricted=parseOnlinePolicy({...base,exclude:['Unregistered','Alarm']})!;
assert.deepEqual(restricted.eligible,['Normal','Offline']);
assert.match(describeOnline(restricted,true),/仅含正常、离线，不含空状态/);
assert.doesNotMatch(describeOnline(restricted,false),/分母/);
assert.deepEqual(parseOnlinePolicy(base)?.eligible,['Normal','Alarm','Offline','Unregistered']);
const all=parseOnlinePolicy({...base,denominator:'all',online:['Alarm','Normal']})!;
assert.deepEqual(all.online,['Normal','Alarm']);
assert.deepEqual(all.eligible,[]);
assert.match(describeOnline(all,true),/含空状态/);
console.log('Online policy validation, canonical states and explanations passed');
