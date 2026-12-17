import assert from 'node:assert/strict';
import {inventory,nativeRouter,type SessionLike,type Vocabulary} from '@local/dari-model';

const vocabulary:Vocabulary={
  nouns:{book:{labels:['书','图书'],unit:'本'}},
  operators:['总数','数量'],quantifiers:['几'],modifiers:['有','目前','请','统计','的'],
  predicates:{shelf:['在架']},
  decisions:{'book/shelf':{question:'含预留吗？',options:{
    '含预留':{population:'book'},'不含预留':{population:'book',condition:'free'}
  }}},
  manual:q=>q.includes('上周')?'需要时间范围':undefined
};
const populations={book:{from:'from(lib::Book::SOURCE)',conditions:{free:'d.free'}}};
const route=nativeRouter(new Map([['library',inventory(populations,vocabulary)]]));
const events: any[]=[];
const session={snapshotEvents:()=>events} as SessionLike;
const ask=(text:string,kind='user')=>events.push({type:'user/message',data:{
  content:[{type:'text',text}],source:{kind,rpcId:String(events.length)}
}});
const current=()=>route(session,'library');
assert.throws(()=>inventory({...populations,other:populations.book},{...vocabulary,
  nouns:{...vocabulary.nouns,other:vocabulary.nouns.book}}),/AMBIGUOUS_VOCABULARY/);
ask('图书总数');
assert.equal(route(session,'elsewhere'),undefined);
const first=current();
assert.ok(first?.kind==='query'&&first.source.includes('lib::Book')&&first.source.includes('本'));
ask('图书总数');
assert.notEqual(current()?.key,first.key);
ask('上周图书总数');
assert.equal(current()?.kind,'manual');
ask('图书总数，附作者');
assert.equal(current(),undefined);
ask('在架图书数量');
ask('含预留','push-to-user');
assert.equal(current()?.kind,'confirm');
function answer(name:string,value:string,isError=false){
  const callId='c'+events.length;
  events.push({type:'tool/call',data:{name,callId,arguments:JSON.stringify({questions:[
    {id:'q',question:'含预留吗？',options:[{label:'含预留'},{label:'不含预留'}]}]})}},
    {type:'tool/result',data:{message:{isError,toolCallId:callId,content:[{text:JSON.stringify({
      answers:[{id:'q',selected:[value]}]})}]}}});
}
answer('other','含预留');
assert.equal(current()?.kind,'confirm');
answer('ask_user_question','未知');
assert.equal(current()?.kind,'confirm');
answer('ask_user_question','含预留',true);
assert.equal(current()?.kind,'confirm');
answer('ask_user_question','不含预留');
const chosen=current();
assert.ok(chosen?.kind==='query'&&chosen.source.includes('filter(d.free)'));
ask('另一件事');
ask('含预留');
assert.equal(current(),undefined);
ask('在架图书数量');
ask('含预留');
assert.equal(current()?.kind,'query');
