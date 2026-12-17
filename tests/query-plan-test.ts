import assert from 'node:assert/strict';
import {inventory,proveQuery,type AggregateLanguage,type Population,type Vocabulary} from '@local/dari-model';
const books:Population={from:'from(lib::Book::SOURCE)',publicCount:{source:'lib::Book::SOURCE',fields:['pages','author']},
 fields:{pages:{type:'integer',column:'page_count',allow:['gt']},author:{type:'text',column:'writer',allow:['eq']}},
 aggregate:{grain:'one-per-subject',dimensions:{author:{label:'作者',missing:'exclude'}},
  measures:{pages:{allow:['avg','max'],label:'页数',unit:'页'},author:{allow:['count_distinct'],label:'作者',unit:'位'}}}};
const words:Vocabulary={nouns:{book:{labels:['图书'],unit:'本'}},operators:['数量'],modifiers:['的'],quantifiers:[],
 constraints:{fields:{pages:['页数'],author:['作者']},comparisons:{eq:['为'],gt:['超过']},joins:{and:['且']}},
 manual:()=>undefined};
const language:AggregateLanguage={fields:words.constraints!.fields,group:['按'],direction:{asc:['升序'],desc:['降序']},
 operations:{avg:['平均'],max:['最大'],min:['最小'],sum:['合计'],count_distinct:['不同值数'],group_count:['数量']},
 rank:/^前(\d+)/,modifiers:[],choose:'统计方式？',unsupported:'无法证明',empty:'无数据',
 order:{asc:'最小优先',desc:'最大优先',question:'排名方向？',defaultDisplay:'asc'},
 labels:{avg:'均值',max:'最大值',min:'最小值',sum:'总和',count_distinct:'去重数',group_count:'数量'}};
const read=inventory({book:books},words,undefined,language);
const q=read('页数超过10的图书按作者平均页数降序前5');
assert.ok(q?.kind==='query'&&q.contract);
assert.equal(proveQuery(q.contract,q.source).status,'PROVEN');
for(const [a,b] of [['avg(','max('],['avg(d.page_count)','avg(d.writer)'],['desc(','asc('],
 ['top(5)','top(4)'],['deny_none(d.writer)','allow_none(d.writer)'],['> 10','>= 10']]){
 assert.ok(q.source.includes(a),a);
 const bad=q.source.replace(a,b);
 assert.equal(proveQuery({...q.contract,reference:bad},bad).status,'MISMATCH',a);
}
assert.equal(read('图书页数')?.kind,'confirm');
assert.equal(read('图书页数','均值')?.kind,'query');
assert.equal(read('按作者图书数量前2')?.kind,'confirm');
assert.equal(read('按作者图书数量前2','最大优先')?.kind,'query');
for(const question of ['图书平均页数前2','图书页数合计','图书最大作者','图书页数最小','图书按作者数量升序前0',
 '按作者图书数量降序前101','昨天图书平均页数','图书平均页数列出明细','图书平均页数最大页数'])
 assert.notEqual(read(question)?.kind,'query',question);
const hidden=inventory({book:{...books,publicCount:{source:'lib::Book::SOURCE',fields:['author']}}},words,undefined,language);
assert.notEqual(hidden('图书平均页数')?.kind,'query');
