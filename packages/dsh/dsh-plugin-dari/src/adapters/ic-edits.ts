import {statusRegistry} from '@local/dari-model';
import {concepts} from './ic-discovery.ts';

// X supplies operation words, not example utterances. Metric aliases follow the published registry.
export const editLanguage={
  navigation:{undo:['撤销','撤回上一步','上一步'],redo:['重做','恢复上一步']},
  aliases:Object.fromEntries(concepts.map(c=>[c.id,c.words])),
  counts:concepts.filter(c=>c.kind==='count').map(c=>c.id),
  scope:/^([\p{Script=Han}A-Za-z0-9]{2,64}?有限公司)/u,
  questions:new Map(statusRegistry.questions),
  groupWords:{site:['站点'],siteVendor:['站点和厂商','站点和制造商']},
  markers:{
    reuse:['沿用','上表','上次','之前','刚才','还是','这些','指标','其他不变','其余不变','继续'],
    add:['加','增加','补充','追加','补上'],replace:['改看','改为','只看','只列'],
    regroup:['改按','换按'],switch:['换成','切换到','换到'],filter:['只保留','筛选','仅保留'],
    sort:['按','依据'],top:['前'],glue:['在','里','中','的','再','一列','列','把','和','与','及','取','名','个','组','请','给我','租户'],
  },
  directions:{asc:['升序','从低到高','从小到大'],desc:['降序','从高到低','从大到小']},
  comparison:{gt:['大于','超过','>'],ge:['不小于','至少','>='],lt:['小于','低于','<'],le:['不超过','至多','<='],eq:['等于','=']},
};
