import assert from 'node:assert/strict';
import type {ModelShape} from '../packages/dari-core/src/index.ts';
import {provesGrain} from '../packages/dari-model/src/grain-proof.ts';

const columns=['day','site','subject'];
function query(keyColumns?:string[],projection=columns):ModelShape{
 return {container:'table',keyColumns,element:{kind:'schema',
  fields:Object.fromEntries(projection.map(name=>[name,{kind:'scalar',name:'String'}]))}};
}
const required=['day','subject'];
assert(provesGrain(query(columns),columns,required));
assert(provesGrain(query(['subject','day']),columns,required));
assert(!provesGrain(query(required),columns));
for(const key of [undefined,[],['day'],['day','site'],['day','subject','port'],['day','subject','subject']])
 assert(!provesGrain(query(key),columns,required));
assert(!provesGrain(query(required,required),columns,required));
assert(!provesGrain(query(['key1']),['site','key0','key1'],['key0','key1']));
console.log('Checked grain retains projected columns and required identities');
