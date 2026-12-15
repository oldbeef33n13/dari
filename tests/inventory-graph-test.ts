import assert from 'node:assert/strict';
import {ownershipPath,type Relation} from '../packages/dari-model/src/inventory-graph.ts';
import {resolveIntent} from '../packages/dari-model/src/capability-intent.ts';

const edge=(from:string,to:string):Relation=>({id:from+to,symbol:'test::'+from+to,from,to,
  fromCardinality:'Many0',toCardinality:'Optional',fromIdentityDeterminesJoin:true,toIdentityDeterminesJoin:true});
const parts=new Set(['sensor','module','rack']);
const find=(edges:Relation[])=>ownershipPath(edges,'sensor','machine',parts);
const forward=edge('sensor','module');
const reverse={...edge('machine','module'),fromCardinality:'One',toCardinality:'Many0'};
assert.deepEqual(find([forward,reverse]).map(s=>s.reverse),[false,true]);
assert.equal(find([forward,reverse,edge('sensor','machine')]).length,1);
assert.throws(()=>find([forward,reverse,edge('sensor','rack'),edge('rack','machine')]),/不唯一/);
assert.throws(()=>find([forward,edge('module','sensor')]),/单值/);
assert.throws(()=>find([forward,{...reverse,toIdentityDeterminesJoin:false}]),/单值/);
assert.throws(()=>find([{...forward,fromIdentityDeterminesJoin:false},reverse]),/单值/);
assert.throws(()=>find([forward,{...reverse,fromCardinality:'Many0'}]),/单值/);
assert.throws(()=>find([edge('sensor','tenant'),edge('tenant','machine')]),/单值/);

const path={subject:'机器',part:'传感器',ownerId:'machine',partId:'sensor',daily:[],metrics:[]};
const dir={observations:[],choices:[],inventory:[path]};
const intent={subject:'机器',groupBy:['site','device'],result:'count',related:{subject:'传感器',attribution:'current'}};
const answer=resolveIntent(intent,dir);
assert.equal(answer.status,'Matched');
if(answer.status==='Matched')assert.deepEqual(answer.params,{goal:'count',related:'inventory',ownerId:'machine',partId:'sensor'});
assert.equal(resolveIntent(intent,{...dir,inventory:[path,path]}).status,'Ambiguous');
assert.equal(resolveIntent({...intent,condition:{}},dir).status,'Blocked');
assert.equal(resolveIntent({...intent,related:{...intent.related,attribution:'historical'}},dir).status,'Blocked');
console.log('Inventory graph: reverse, multi-hop, unique shortest path, domain independence and scope separation passed');
