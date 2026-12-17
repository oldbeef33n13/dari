import assert from 'node:assert/strict';
import {inventory,proveCount,type Population,type Vocabulary} from '@local/dari-model';
import {generateCount,describeCount,type CountPlan} from '../packages/dari-model/src/count-plan.ts';
const language:Vocabulary={nouns:{book:{labels:['图书'],unit:'本'},journal:{labels:['期刊'],unit:'本'}},
  connector:['和'],separate:['分别'],operators:['总量'],modifiers:['的'],quantifiers:[],manual:()=>undefined,
  constraints:{fields:{title:['标题']},comparisons:{contains:['包含']},joins:{or:['或'],and:['且']}}};
const populations:Record<string,Population>={};
for(const [name,column] of [['book','title'],['journal','caption']]){
  populations[name]={from:'from(lib::'+name+'::SOURCE)',fields:{title:{column,type:'text',allow:['contains']}}};
}
const read=inventory(populations,language,{language,proofLanguage:{...language,
  constraints:{...language.constraints!,comparisons:{contains:['能找到']}}},implicitScopes:[],signals:['总量']});
const intent=read('标题能找到“山”的图书和期刊分别总量');
assert.ok(intent?.kind==='manual'&&intent.proposal?.shape);
const shape=JSON.parse(intent.proposal.shape);
assert.deepEqual(shape,{subjects:['book','journal'],filters:[{field:'title',op:'contains'}]});
const args={...shape,filters:[{...shape.filters[0],value:'山'}]};
const query=intent.proposal.accept(args);
assert.ok(query?.kind==='query'&&query.semantic);
assert.equal(query.semantic.layout,'separate');
assert.match(query.source,/d.title/);
assert.match(query.source,/d.caption/);
assert.equal(proveCount(intent.proposal.contract,query.source).status,'PROVEN');
const plan=query.semantic;
assert.equal(describeCount(plan),intent.proposal.shape);
assert.equal(generateCount(JSON.parse(JSON.stringify(plan)),populations,language)?.source,query.source);
for(const change of [{subjects:['journal']},{logic:'and'},{source:'untrusted'},{filters:[]},
  {filters:[{field:'title',op:'eq',value:'山'}]}])assert.equal(intent.proposal.accept({...args,...change}),undefined);
for(const change of [{subjects:['book','book']},{subjects:['book','other']},{layout:'single'},
  {scope:{kind:'branch',name:'A'}},{condition:'fake'},{where:{terms:[],joins:[],ambiguous:false}}]){
  assert.equal(generateCount({...plan,...change} as CountPlan,populations,language),undefined);
}
assert.equal(generateCount(plan,{...populations,journal:{from:'empty'}},language),undefined);
