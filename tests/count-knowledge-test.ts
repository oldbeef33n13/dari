import assert from 'node:assert/strict';
import {inventory,type Population,type Vocabulary} from '@local/dari-model';
const v:Vocabulary={nouns:{book:{labels:['图书'],unit:'本'},other:{labels:['书'],unit:'本'}},
 operators:['数量'],modifiers:[],quantifiers:[],predicates:{status:['在架']},manual:()=>undefined};
const pop:Population={from:'from(lib::Book::SOURCE)',publicCount:{source:'lib::Book::SOURCE',fields:['author']},
  fields:{author:{column:'author_name',type:'text',allow:['eq']},hidden:{column:'secret',type:'integer',allow:['gt']}},
  conditions:{secret:'private_condition'}};
function lookup(overrides:Partial<Population>={},text='图书作者是机密人名的数量'){
  const read=inventory({book:{...pop,...overrides},other:{from:'private'}},v,{language:v,signals:['数量'],implicitScopes:[]});
  const choice=read(text);
  assert.ok(choice?.kind==='manual'&&choice.proposal);
  return choice.proposal.knowledge();
}
const digest=lookup();
assert.ok(digest&&digest.includes('lib::Book::SOURCE')&&digest.includes('author_name'));
assert.doesNotMatch(digest,/机密人名|secret|hidden|private/);
assert.match(digest,/dari_check.*dari_submit/);
assert.match(digest,/from\(lib::Book::SOURCE\)/);
assert.match(digest,/等值.*明确.*子串/);
for(const overrides of [{publicCount:undefined},{from:'different'},{identity:'compound'},
 {publicCount:{source:pop.publicCount!.source,fields:['missing']}},
 {publicCount:{source:pop.publicCount!.source,fields:Array(13).fill('author')}},
 {publicCount:{source:pop.publicCount!.source,fields:['author']},fields:{author:{...pop.fields!.author,column:'a'.repeat(650)}}}])
 assert.equal(lookup(overrides),undefined);
assert.equal(lookup({},'图书和书的数量'),undefined);
assert.equal(lookup({},'图书在架的数量'),undefined);
const conflict={...v,nouns:{...v.nouns,other:{labels:['book'],unit:'本'}}};
const ambiguous=inventory({book:pop,other:{from:'other'}},conflict,{
 language:{...conflict,operators:['数量','总数']},signals:['总数'],implicitScopes:[]
})('图书总数');
assert.ok(ambiguous?.kind==='manual'&&ambiguous.proposal);
assert.equal(ambiguous.proposal.accept({subjects:['book']}),undefined);
assert.equal(ambiguous.proposal.accept({subjects:['图书']})?.kind,'query');
