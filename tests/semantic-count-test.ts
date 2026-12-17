import assert from 'node:assert/strict';
import {countReader,type Vocabulary} from '../packages/dari-model/src/semantic-count.ts';
import {inventory} from '@local/dari-model';

const words:Vocabulary={
  nouns:{volume:{labels:['图书','书籍'],unit:'本'},reader:{labels:['读者'],unit:'位'}},
  operators:['数量','总数'],questions:['多少'],verbs:['数数'],quantifiers:['几'],
  modifiers:['请','目前','共','有','在册','的','呀'],
  manual:()=>undefined
};
const read=countReader(words);
const interpret=inventory({volume:{from:'from(lib::Book::SOURCE)'},reader:{from:'from(lib::Reader::SOURCE)'}},words);
let variants=0;
for(const [id,noun] of Object.entries(words.nouns))for(const name of noun.labels){
  for(const prefix of ['','请','目前','请数数'])for(const ask of ['有几','共有多少'])for(const end of ['','呀？']){
    for(const q of [prefix+name+ask+noun.unit+end,prefix+ask+noun.unit+name+end]){
      const frame=read(q);
      assert.equal(frame?.subject,id,q);
      assert.equal(interpret(q)?.kind,'query',q);
      assert.equal(frame?.spans.map(s=>q.slice(s.from,s.to)).join(''),q.replace('？',''));
      variants++;
    }
  }
}
for(const q of ['图书有几位','几图书本','图书几','图书总数和读者总数','非在册图书数量','图书总数，列出书名',
  '图书总数，最近三天','图书总数，前五名','图书总数\u200b','图书读者数量','图书总数，总数','图书有多少本？另算借阅量']){
  assert.equal(read(q),undefined,q);
}
assert.throws(()=>countReader({...words,operators:['图书']}),/AMBIGUOUS_VOCABULARY/);
assert.throws(()=>countReader({...words,references:{s:[/(.+)/]}}),/INVALID_REFERENCE/);
assert.throws(()=>inventory({volume:{from:'x'},reader:{from:'y'}},{...words,decisions:{
  volume:{question:'种类？',options:{a:{population:'unknown'},b:null}}
}}),/INVALID_DECISION/);
console.log(variants,'composed requests passed');
const flexible=countReader({...words,classifiers:{位:['个'],本:['册']}});
assert.equal(flexible('有几个读者')?.subject,'reader');
assert.equal(flexible('图书有多少册')?.subject,'volume');
for(const q of ['图书有几个','读者有几册','今年有几个读者','读者有几个，列出姓名'])assert.equal(flexible(q),undefined);
assert.throws(()=>countReader({...words,classifiers:{位:['图书']}}),/AMBIGUOUS/);
assert.throws(()=>countReader({...words,classifiers:{missing:['个']}}),/UNKNOWN_DISPLAY_UNIT/);
