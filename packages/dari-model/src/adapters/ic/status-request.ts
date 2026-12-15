import {domains,legacyMatches,alarmStates} from './ledger.ts';
import {differences,requests,type Facts} from '../../intent-integrity.ts';
import type {SessionLike} from '../../host.ts';

const scopes=[...domains].filter(([key])=>key!=='port');
function population(text:string){
  const hits=scopes.filter(([key,[,label]])=>text.includes(label)||
    key==='all'&&/(全部|所有|全量|全域)设备/.test(text));
  return hits.length>1?'conflict':hits[0]?.[0];
}

export function statusRequest(session:SessionLike,domain:string){
  if(domain!=='ic')return;
  let answer:string|undefined;
  const turns:string[]=[];
  for(const {id,text} of requests(session)){
    turns.push(id);
    const q=text.replace(/\s/g,'');
    if(/^(继续|重试|再试一次|确认|是的|好的?|可以)[。！!]*$/.test(q))continue;
    if(/^(?:只看|改为|改成|按|选|范围是|就用)?(?:全部设备|所有设备|六域设备|网络设备|受管设备|服务器|存储设备)[。！!]*$/.test(q)){
      answer??=population(q);
      continue;
    }
    if(!q.includes('站点')||!q.includes('在线率')||!q.includes('告警率')||
      /无告警率|评分|健康度|不要(?:在线率|告警率)|只(?:要|看)(?:在线率|告警率)|历史|逐日|每天|最近/.test(q))return;
    const key=turns.join(',');
    const scope=answer??population(q);
    if(!scope||scope==='conflict')return {key,question:'请确认两项指标的设备范围，例如全部设备或网络设备。'};
    if(/仅注册|已注册设备|排除|剔除|告警记录|未清除|分开两张|不算在线/.test(q))
      return {key,question:'当前同表支持全部归属设备作分母，按当前状态计算告警。请重述所需的范围、分母和状态口径。'};
    const [dataset,subject]=domains.get(scope)!;
    const online=/(?:只|仅)(?:有)?正常(?:状态)?(?:算|为|计入)在线/.test(q)?'normal':
      /正常(?:和|与|、|及)告警(?:都)?(?:算|为|计入)在线/.test(q)?'normal_alarm':undefined;
    const drill:string[]=[];
    if(/点击|点开|下钻|点进|明细/.test(q)){
      const target=q.match(/(?:点击|点开|下钻|点进)(.*)/)?.[1]||q;
      if(!target.includes('分母')||target.includes('分子'))drill.push('numerator');
      if(!target.includes('分子')||target.includes('分母'))drill.push('denominator');
    }
    const expectedIntent={subject,groupBy:['site'],result:'share',statuses:['online','alarm'],denominator:'all',
      ...(online&&{online}),...(drill.length&&{drill})};
    const expected:Facts={dataset:[dataset],grain:['site'],columns:['site','name','online','total','rate','alarm','alarm_rate'],
      eligible:[],alarm:alarmStates,...(online&&{online:legacyMatches(online)}),
      actions:drill.flatMap(d=>d==='numerator'?['online','alarm']:['rate','alarm_rate'])};
    const tenant=q.match(/^(?:请|麻烦)?(?:帮我|帮忙)?(?:查询|查一下|查|统计|看一下|看看|给我|给|帮)?([\p{Script=Han}A-Za-z0-9]+?有限公司)/u)?.[1];
    function verify(plan:{dataset?:string;matches?:string[];also?:string[];eligible?:string[]},grain:string[],columns:string[],actions:string[]){
      const issues=differences(expected,{dataset:plan.dataset?[plan.dataset]:[],grain,columns,eligible:plan.eligible!,
        alarm:plan.also??[],online:plan.matches??[],actions:actions.filter(a=>expected.actions.includes(a))});
      return issues.map(issue=>issue.field==='dataset'
        ?{field:issue.field,missing:[subject],unexpected:[]}:issue);
    }
    function verifyRows(rows:unknown){
      if(!Array.isArray(rows)||rows.some(row=>!row||expected.columns.some(c=>!Object.hasOwn(row,c))))
        throw Error('INTENT_MISMATCH：交付数据缺少要求的列。');
    }
    return {key,expectedIntent,verify,tenant,verifyRows};
  }
}
