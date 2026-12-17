import assert from 'node:assert/strict';
import {discoverMetrics,matchesMetrics,type MetricLanguage} from '../packages/dari-model/src/metric-discovery.ts';
const language:MetricLanguage={
  subject:['订单'],dimensions:{city:['城市']},groups:{geo:['city']},
  concepts:[{id:'paid',words:['支付数'],kind:'count'},{id:'fraction',words:['支付率'],kind:'share'}],
  units:{count:['数','几笔'],share:['率','比例']},connectors:['按','看','的','分','有','和','只','各'],
  order:{asc:['最低'],desc:['最高']},drill:['点开'],display:['列出']
};
const read=discoverMetrics(language);
for(const text of ['订单按城市看支付比例','各城市的订单支付率','支付率，分城市看订单']){
  const plan=read(text);
  assert(plan&&'visible' in plan);
  assert.deepEqual(plan.visible,['fraction']);
}
for(const text of ['订单按城市看上周支付比例','订单最高支付率按季度汇总','订单按城市看支付率并排除退款'])
  assert.equal(read(text),undefined);
for(const text of ['订单分城市看支付率前3名','订单按城市看支付率和支付率'])
  assert('question' in read(text)!);
const tied=discoverMetrics({...language,concepts:[...language.concepts,{id:'extra',words:['支付率'],kind:'share'}]});
assert('question' in tied('订单按城市看支付率')!);
const facts={scope:'scope',discovery:{request:'ref',catalog:''},ranking:{note:'',key:'city',by:'fraction',limit:3,
  direction:'asc' as const,columns:['city','paid'],drills:['paid'],selection:{group:'geo',grain:['city'],visible:['paid'],dependencies:['paid','fraction']}}};
const good={request:'ref',scope:'scope',group:'geo',metrics:['paid'],drill:true,order:{by:'fraction',direction:'asc',limit:3}};
assert(matchesMetrics(facts,good));
for(const swap of [{request:'old'},{scope:'else'},{drill:false},{metrics:['fraction']},{group:'other'},{source:'raw'},
  {order:{...good.order,limit:4}},{order:{...good.order,direction:'desc'}},{order:undefined}])
  assert(!matchesMetrics(facts,{...good,...swap}));
