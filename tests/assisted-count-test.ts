import assert from 'node:assert/strict';
import {inventory,type Vocabulary} from '@local/dari-model';
const language:Vocabulary={nouns:{book:{labels:['图书'],unit:'本'}},modifiers:['有'],operators:['总量'],
  quantifiers:['几'],manual:()=>undefined};
let authorized=0;
const read=inventory({book:{from:'from(lib::Book::SOURCE)',scopes:{branch:name=>({
  expression:'lib::Branch',predicate:'d.branch == '+JSON.stringify(name),
  authorize:async()=>{authorized++;throw Error('NOT_UNIQUE');}
})}}},language,{language,implicitScopes:['branch'],signals:['几']});
const result=read('东馆有几本图书');
assert.ok(result?.kind==='manual'&&result.proposal);
const proposed={subjects:['book'],scope:{kind:'branch',name:'东馆'}};
const accept=result.proposal.accept;
assert.ok(!result.proposal.catalog.includes('lib::'));
for(const candidate of [null,{}, {...proposed,source:'x'}, {...proposed,subjects:['fake']},
  {...proposed,scope:{kind:'branch',name:'西馆'}},{...proposed,scope:{kind:'other',name:'东馆'}},
  {...proposed,logic:'and'},{subjects:['book']}])assert.equal(accept(candidate),undefined);
const query=accept(proposed);
assert.ok(query?.kind==='query'&&query.authorize);
assert.equal(authorized,0);
await assert.rejects(query.authorize({}),/NOT_UNIQUE/);
assert.equal(authorized,1);
assert.equal(read('图书总量')?.kind,'query');
