import {discoverMetrics,statusRegistry,statusTerms,statusMetrics} from '@local/dari-model';

// N supplies the typed measures. X provides vocabulary, never whole prompts.
export const concepts=Object.entries(statusTerms).map(([id,words])=>({
  id,words,kind:statusMetrics.metrics[id].drill?'count' as const:'share' as const,
}));
for(const {id,formula} of statusRegistry.entries.values()){
  concepts.push({id,kind:formula.kind,words:[...statusRegistry.aliases].filter(([,key])=>key===id).map(([word])=>word)});
}
export const discoverStatus=discoverMetrics({
  subject:['网络设备'],dimensions:{site:['站点'],vendor:['厂商','制造商']},
  groups:Object.fromEntries(Object.entries(statusMetrics.groups).map(([key,g])=>[key,g.grain])),
  concepts,units:{count:['数','台数','几台','多少台','设备数'],share:['率','比例','占比','百分比']},
  drill:['点开','点击','下钻'],drillNouns:['数量','明细','清单','列表'],display:['列出','只列','显示','展示'],
  order:{asc:['升序','最低','从低到高','从低往高','从小到大'],desc:['降序','最高','从高到低','从高往低','从大到小']},
  connectors:['能不能','同一张','放在','一起','请','帮','我','想','给','一张','表','各','每个','每','哪些','分别','一行','分','按','和','以及','与','及',
    '统计','汇总','拆开','分组','关心','看看','看','的','有','是','多少','里','中','把','处于','状态','现在','当前',
    '吗','呢','能','可以','取','排列','排序','排','对应','查看'],
});
