import assert from 'node:assert/strict';
import {inventory,type Vocabulary,type Population} from '@local/dari-model';

const v:Vocabulary={
  nouns:{book:{labels:['书'],unit:'本'},journal:{labels:['期刊'],unit:'册'},reader:{labels:['读者'],unit:'人'}},
  operators:['数量'],questions:['多少'],quantifiers:['几'],modifiers:['的','有','请','统计'],
  connector:['与','和'],separate:['分别','各'],combined:['合并'],
  constraints:{fields:{title:['题名'],year:['年份']},comparisons:{contains:['包含'],excludes:['不含'],gt:['大于'],lt:['低于'],eq:['为']},joins:{and:['且'],or:['或']}},
  clarification:{mode:{question:'怎么统计？',separate:'分列',combined:'汇总'},precedence:{question:'分组？',and:'且优先',or:'或优先'}},
  manual:()=>undefined
};
const catalog:Record<string,Population>={reader:{from:'from(lib::Reader::SOURCE)'}};
for(const [id,column] of [['book','name'],['journal','caption']]){
  catalog[id]={from:'from(lib::'+id+'::SOURCE)',fields:{
    title:{column,type:'text',allow:['contains','excludes','eq']},year:{column:'year',type:'integer',allow:['gt','lt','eq']}}};
}
const read=inventory(catalog,v);
function source(text:string,choice?:string){
  const decision=read(text,choice);
  assert.ok(decision?.kind==='query',text);
  return decision.source;
}
for(const order of ['书与期刊','期刊和书'])for(const op of ['包含','不含']){
  const q=source('题名'+op+'“文集”的'+order+'分别有多少');
  assert.equal(q.split('query_remote!').length,3);
  assert.match(q,/d\.name,/);
  assert.match(q,/d\.caption,/);
  assert.equal(q.match(/"文集"/g)?.length,2);
  assert.equal(q.indexOf('"书 "')<q.indexOf('"期刊 "'),order.startsWith('书'));
  assert.ok(q.includes('" 本"')&&q.includes('" 册"'));
}
const mixed='年份大于2000或年份低于1980且题名包含“诗”的书有多少本';
assert.equal(read(mixed)?.kind,'confirm');
assert.equal(read(mixed,'随便')?.kind,'confirm');
assert.match(source(mixed,'且优先'),/\) \|\| \(deny_none/);
assert.match(source(mixed,'或优先'),/\) && \(deny_none/);
assert.equal(read('书和期刊有多少')?.kind,'confirm');
assert.ok(source('书和期刊有多少','分列').includes('total1'));
for(const q of ['题名为“诗”的书和读者分别有多少','书与期刊分别有多少本','书和书分别有多少','合并书与期刊的数量',
  '年份大于3.5的书有多少','年份大于9007199254740992的书有多少','年份为“2019”的书有多少',
  '年份包含“1”的书有多少','题名大于9的书有多少','年份大于1或书有多少','书与题名包含“报”的期刊分别有多少',
  '题名包含“x"); data a = 0;”的书有多少','题名不含“甲”但不含“乙”的书有多少','题名为“诗”的书有多少，按年展示']){
  assert.notEqual(read(q)?.kind,'query',q);
}
assert.throws(()=>inventory(catalog,{...v,constraints:{...v.constraints!,comparisons:{gt:['x'],eq:['x']}}}),/AMBIGUOUS_CONSTRAINT/);
