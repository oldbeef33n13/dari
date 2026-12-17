import assert from 'node:assert/strict';
import {inventory,proveCount,type Vocabulary} from '@local/dari-model';
const v:Vocabulary={nouns:{book:{labels:['图书'],unit:'本'}},operators:['总量'],quantifiers:[],modifiers:['的'],manual:()=>undefined,
 constraints:{fields:{author:['作者']},comparisons:{eq:['为'],contains:['含有']},joins:{and:['且'],or:['或']}}};
const match=inventory({book:{from:'from(lib::Book::SOURCE)',publicCount:{source:'lib::Book::SOURCE',fields:['author']},
 fields:{author:{column:'author',type:'text',allow:['eq','contains']}}}},v);
const q=match('作者为“甲”的图书总量');
assert.ok(q?.kind==='query'&&q.contract);
const c=q.contract;
const verify=(s:string)=>proveCount(c,s).status;
const good=q.source;
assert.equal(verify(good),'PROVEN');
assert.equal(verify('# contains(d.author, "假")\n'+good.replaceAll('aggregate0','found').replaceAll('total0','sum')),'PROVEN');
assert.equal(verify(good.replace('deny_none(d.author == "甲")','(d.author == "甲") |> unwrap_or(False)')),'PROVEN');
assert.equal(verify('not a program'),'UNPROVEN');
const diagnostic=proveCount(c,'data\n// bad comment\n'+good);
assert.ok(diagnostic.status==='UNPROVEN'&&/L2:.*#/.test(diagnostic.reason));
assert.equal(proveCount(undefined,good).status,'UNPROVEN');
assert.equal(proveCount(c,good,'按哪个口径？').status,'AMBIGUOUS');
for(const [a,b] of [['==','!='],['甲','甲乙'],['author','title'],['lib::Book','lib::Other'],['deny_none','allow_none'],
  ['group_by({})','group_by(d)'],['count()','count_if(True)'],['UseValue(ref = total0)','"123"'],[' 本',' 台'],
  ['filter((deny_none(d.author == "甲")))','filter(True)'],['is_some','is_none'],['$.n','$.other']]){
  assert.ok(good.includes(a),a);
  assert.notEqual(verify(good.replace(a,b)),'PROVEN',b);
}
const wrong=good.replace('d.author == "甲"','contains(d.author, "甲")');
assert.equal(verify('# d.author == "甲"\n'+wrong),'MISMATCH');
// Even a defective compiler emitting the same error in both programs must
// not override the independent typed comparison in the intent.
assert.equal(proveCount({...c,reference:wrong},wrong).status,'MISMATCH');
const conjunction=match('作者为“甲”且作者含有“乙”的图书总量');
assert.ok(conjunction?.kind==='query');
assert.equal(proveCount(conjunction.contract,conjunction.source.replace('&&','||')).status,'MISMATCH');
