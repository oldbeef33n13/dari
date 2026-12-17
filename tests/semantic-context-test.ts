import assert from 'node:assert/strict';
import {DeliveredPlans,semanticPlanner,type Frame,type EditLexicon} from '../packages/dari-model/src/semantic-context.ts';
import {rankedRows,type Ranking} from '../packages/dari-model/src/ranked-metrics.ts';
const plan:Frame={subject:'parcel',scope:'A',metrics:['count'],group:'depot',drill:false};
const evidence=new DeliveredPlans();
const user=(rpcId:string)=>({type:'user/message',data:{source:{kind:'user',rpcId},content:[{type:'text',text:'x'}]}});
const delivered={type:'user/message',data:{source:{kind:'push-to-user'},id:'card'}};
const complete={type:'turn/end',data:{reason:{kind:'completed'}}};
const session=(...events:unknown[])=>({id:'s',snapshotEvents:()=>events,append(){throw Error();}} as never);
const read=(...events:unknown[])=>evidence.previous(session(user('a'),...events,user('b')),'demo','rev');
evidence.remember(session(user('a')),'demo','rev','card',plan);
assert.deepEqual(read(delivered,complete),plan);
read(delivered,complete)!.metrics.push('bad');
assert.deepEqual(read(delivered,complete),plan);
for(const invalid of [[complete],[delivered],[delivered,complete,user('c')],[delivered,delivered,complete],
  [{...delivered,data:{...delivered.data,id:'forged'}},complete],[complete,delivered],
  [delivered,{type:'turn/end',data:{reason:{kind:'error'}}}]])assert.equal(read(...invalid),undefined);
const current=session(user('a'),delivered,complete,user('b'));
assert.equal(evidence.previous(current,'demo','changed'),undefined);
assert.equal(evidence.previous(current,'elsewhere','rev'),undefined);
assert.equal(evidence.previous(Object.assign({},current,{id:'other'}),'demo','rev'),undefined);
evidence.remember(current,'demo','rev','second',{...plan,scope:'B'});
assert.deepEqual(read(delivered,complete),plan);
const language:EditLexicon={aliases:{count:['items'],lost:['lost']},counts:['count'],scope:/^([A-Z])/,
 groupWords:{depot:['warehouse'],area:['area']},markers:{reuse:['same'],add:['add'],replace:['show'],filter:['only'],
 sort:['by'],top:['top'],glue:['and'],switch:['switch'],regroup:['group']},
 directions:{asc:['asc'],desc:['desc']},comparison:{gt:['>'],ge:['>='],eq:['='],lt:['<'],le:['<=']}};
const edit=semanticPlanner(language,{read:()=>undefined,lower:frame=>({kind:'query',capability:frame.subject,source:'test'})});
const apply=(q:string,f=plan)=>{
 const r=edit(q,undefined,f);assert(r?.kind==='query');return r.frame!;
};
assert.deepEqual(apply('add lost').metrics,['count','lost']);
assert.equal(apply('group area').group,'area');
assert.equal(apply('switch B').scope,'B');
assert.deepEqual(apply('show lost').metrics,['lost']);
assert.equal(edit('add lost')?.kind,'confirm');
assert.equal(edit('unrelated',undefined,plan),undefined);
for(const q of ['only items > 1.2','only items > 1、2','add items','same by items desc top 111','same by items top 2',
 'only items > 1 area','only items>4 and lost>0','switch B unknown','add lost yesterday'])assert.equal(edit(q,undefined,plan)?.kind,'confirm',q);
const filtered=apply('only items >= 3 warehouse');
const ordered=apply('same by items desc top 2',filtered);
assert.equal(edit('only items > 0',undefined,ordered)?.kind,'confirm');
const ranking:Ranking={...ordered.order!,having:ordered.having,key:'depot',note:'',drills:[],columns:['depot','count'],
 selection:{group:'depot',grain:['depot'],visible:['count'],dependencies:['count']}};
const rows=[1,3,5,4,null].map((count,i)=>({depot:String(i),count}));
assert.deepEqual(rankedRows(ranking,rows).map(r=>r.count),[5,4]);
assert.throws(()=>rankedRows(ranking,[...rows,rows[0]]),/INVALID_RANK_ROW/);
assert.throws(()=>rankedRows(ranking,[{depot:'x',count:-1}]),/INVALID_COUNT/);
assert.throws(()=>semanticPlanner({...language,counts:[],aliases:{other:['desc']}},{read:()=>undefined,lower:()=>undefined}),/AMBIGUOUS/);

// State changes stay in the host. Undo, redo and a new branch all lower fresh plans.
const navigate=semanticPlanner({...language,navigation:{undo:['undo'],redo:['redo']}},{
  read:()=>undefined,lower:frame=>({kind:'query',capability:frame.subject,source:'checked'})});
const move=(q:string,prior:Frame)=>{
 const r=navigate(q,undefined,prior);assert(r?.kind==='query'&&r.frame);return r.frame;
};
const plus=move('add lost',plan),limited=move('only items > 1',plus);
const one=move('undo',limited),two=move('undo',one);
assert.equal(one.having,undefined);
assert.deepEqual(two.metrics,['count']);
assert.deepEqual(move('redo',move('redo',two)).having,limited.having);
assert.equal(navigate('redo',undefined,move('show lost',one))?.kind,'confirm');
assert.equal(navigate('undo',undefined,move('switch B',plus))?.kind,'confirm');
assert.equal(navigate('undo',undefined,plan)?.kind,'confirm');
assert.equal(navigate('undo 3',undefined,limited)?.kind,'confirm');
let long=plan;
for(let i=0;i<40;i++)long=move(i%2?'show items':'show lost',long);
assert.equal(long.history?.undo.length,12);
assert(long.history?.undo.every(f=>!f.history));

const calls=[{type:'tool/call',data:{callId:'call'}},
 {type:'tool/result',data:{message:{toolCallId:'call',isError:false}}}];
const records=new DeliveredPlans();
records.remember(session(user('x')),'demo','rev','ok',plan,true);
assert(records.canFinish(session(user('x'),...calls),'ok','rev'));
for(const bad of [[],[calls[0]],[calls[1]],[...calls,...calls],[...calls,complete],
 [calls[0],{type:'tool/result',data:{message:{toolCallId:'call',isError:true}}}]]){
 assert(!records.canFinish(session(user('x'),...bad),'ok','rev'));
}
assert(!records.canFinish(session(user('x'),...calls),'other','rev'));
assert(!records.canFinish(session(user('x'),...calls),'ok','new'));
records.remember(session(user('x')),'demo','rev','ok',plan);
assert(!records.canFinish(session(user('x'),...calls),'ok','rev'));
