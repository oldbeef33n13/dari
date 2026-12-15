import assert from 'node:assert/strict';
import {composeRelated,relatedActions} from '../packages/dari-model/src/related-results.ts';
import {portIndexFromMoi} from '../packages/dari-model/src/topology-context.ts';

assert.equal(portIndexFromMoi('Port ID=003'),'003');
assert.equal(portIndexFromMoi('Port ID=1, Port ID=2'),undefined);
const spec={result:'share' as const,labels:[],bindings:[]};
const ports=[{port:'a',device:'1',idx:'1'},{port:'b',device:'2',idx:'1'},{port:'c',device:'2',idx:'1'}];
const alarm={csn:100,device:'1',moi:'Port ID=1'};
const inputs={ports,sites:[{site:'s'},{site:'empty'}],devices:[{device:'1',site:'s'},{device:'1',site:'s'},{device:'2',site:'s'}],
  alarms:[alarm,alarm,{...alarm,csn:101,device:'2'},{...alarm,csn:102}]};
const result=composeRelated(spec,inputs);
assert.deepEqual(result.tableBlocks[0].preview.typedRows,[['s',1,2,50],['empty',0,0,null]]);
assert.equal(result.relatedMembers[0][1].fields[0].value,'1 · 告警端口 a');
assert.equal(result.relatedMembers[0][3].fields.length,2);
assert.throws(()=>composeRelated(spec,{...inputs,alarms:[alarm,{...alarm,device:'2'}]}),/告警身份冲突/);
assert.throws(()=>composeRelated(spec,{...inputs,ports:[...ports,{port:'a',device:'2',idx:'3'}]}),/部件归属/);
const day='2026-12-08T00:00:00Z';
const sample={day,subject:'1',site:'s',reading:90,valid:3};
const inventory=[{device:'1'},{device:'2'}];
const many=Array.from({length:28},(_,i)=>({port:'p'+i,device:'1',idx:String(i)}));
const counted=composeRelated({...spec,result:'count',statistic:'mean',operator:'>',threshold:80,title:'CPU',unit:'%',zone:'UTC',days:1},
 {inventory,ports:many,anchor:[sample,{...sample,subject:'2'},{...sample,subject:'missing'}]});
assert.deepEqual(counted.tableBlocks[0].preview.typedRows.map(row=>row[4]),[28,0,null]);
const actions=new Map<string,(signal:AbortSignal)=>Promise<unknown>>();
const [action]=relatedActions(counted.relatedMembers,[{column:4,label:'查看当前端口'}],fn=>{
  const id=String(actions.size);
  actions.set(id,fn);
  return id;
});
assert.deepEqual(action.ids,['0',null,null]);
const page=async(id:string)=>await actions.get(id)!(new AbortController().signal) as {fields:unknown[];links:{profileId:string}[]};
const first=await page('0');
assert.equal(first.fields.length,25);
assert.equal((await page(first.links[0].profileId)).fields.length,3);
console.log('Related subjects: unique scoped ports, CSN conflicts, unknown vs zero and paged details passed');
