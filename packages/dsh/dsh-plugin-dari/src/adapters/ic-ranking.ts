import {discoverStatus} from './ic-discovery.ts';
import {composeMetrics,statusMetrics,statusTerms,statusRegistry,definitionNotes,type Interpretation,type ToolExec,type Ranking,type Frame} from '@local/dari-model';


const tenant=/^[\p{Script=Han}A-Za-z0-9]+有限公司$/u;
const directions:Record<string,'asc'|'desc'>={升序:'asc',降序:'desc',从低到高:'asc',从高到低:'desc',从小到大:'asc',从大到小:'desc'};
const lexemes=Object.entries(statusTerms).flatMap(([key,words])=>words.map(word=>({key,word}))).concat([...statusRegistry.aliases].map(([word,key])=>({key,word}))).sort((a,b)=>b.word.length-a.word.length);

export function siteRanking(resolve:(name:string,exec:ToolExec)=>Promise<string>){
  function issue(scope:string,joint:boolean,projection:ReturnType<typeof composeMetrics>,limit:number,
    by?:{key:string;word:string},direction?:'asc'|'desc',catalog?:string):ReturnType<Interpretation>{
    const frame:Frame={scope,subject:'network',group:projection.selection.group,metrics:projection.selection.visible,
      drill:!!projection.drills.length,...(by&&direction?{order:{by:by.key,direction,limit}}:{})};
    return {kind:'plan',frame,...(catalog&&{discovery:{catalog}}),capability:'site_status_rank',scope,
      ranking:{...projection,revision:statusRegistry.revision,key:'site',by:by?.key??'site',unranked:!by,direction:direction??'asc',limit,
        note:scope+'，'+definitionNotes(projection.selection.dependencies)+(joint?'按站点和厂商分组，仅列已有组合。':'按站点分组。')+
          (by?'按'+by.word+(direction==='asc'?'升序':'降序')+'取前'+limit+'组，同值按分组键升序，缺少排名值的分组不参与。':'')},
      bind:async exec=>({goal:'online_rate',also:'alarm_rate',population:'network',online:'normal_alarm',denominator:'all',tenant:await resolve(scope,exec)})};
  }
  const direct:Interpretation=(text,choice)=>{

    let q=text.replace(/[\s，,、。？！?!：:]/gu,'').replace(/^(?:请)?(?:帮我|给我)?(?:查询|查看)?/,'');
    const name=q.match(/^(?:租户)?([\p{Script=Han}A-Za-z0-9]+?有限公司)/u);
    if(name)q=q.slice(name[0].length).replace(/^的/,'');
    const click=q.match(/^(.*?)(?:点击|点开|点)(?:各|每个)?(?:数量|数字|计数)(?:可以|能|可)?(?:查看|看到|看)(?:对应|相关)?(?:的)?(?:网络)?设备(?:列表|清单|明细)?$/);
    if(click)q=click[1];
    for(const [term,question] of statusRegistry.questions)
      if(q.includes(term))return {kind:'confirm',choices:[],question};
    const top=q.match(/(?:显示|展示|只取|取|列出)?前([1-9]\d{0,2}|[一二三四五六七八九十])(?:个站点|名|个|组)?$/);

    const limit=top?Number(top[1])||'零一二三四五六七八九十'.indexOf(top[1]):110;
    if(top)q=q.slice(0,top.index);
    const order=q.match(/(从低到高|从高到低|从小到大|从大到小|升序|降序)(?:排序|排列|排)?$/);
    q=order?q.slice(0,order.index):q.replace(/(?:排序|排列)$/,'');
    const by=lexemes.find(({word})=>q.endsWith(word)&&/(?:按|根据|依据)$/.test(q.slice(0,-word.length)));
    if(!by&&order)return;
    if(by)q=q.slice(0,-by.word.length).replace(/(?:按|根据|依据)$/,'');
    const group=q.match(/^(?:统计|列出|展示)?(?:按站点|各站点|每个站点)((?:及|和|与)?(?:厂商|制造商))?(?:分组)?(?:统计|展示|列出|的)?网络设备的?/);
    if(!group)return;
    q=q.slice(group[0].length);
    const requested=new Set<string>();
    while(q){
      const term=lexemes.find(t=>q.startsWith(t.word));
      if(!term||requested.has(term.key))return;
      requested.add(term.key);
      q=q.slice(term.word.length).replace(/^(?:以及|和|与|及)(?=.)/,'');
    }
    if(!requested.size||!top&&by)return;
    const joint=!!group[1];
    if(top&&!by)return {kind:'confirm',choices:[],question:'请说明按哪个指标排名，以及升序还是降序。'};
    if(joint&&top?.[0].endsWith('个站点'))return {kind:'confirm',choices:[],question:'请确认是取前几个站点，还是前几个站点和厂商组合？'};
    if(click&&![...requested].some(k=>statusMetrics.metrics[k].drill))
      return {kind:'confirm',choices:[],question:'请补充希望点击的数量指标，总数、在线数或告警数。'};
    const projection=composeMetrics(statusMetrics,joint?'siteVendor':'site',[...requested],by?.key,!!click);
    const scope=name?.[1]??choice;
    if(by&&!name&&!order)return {kind:'confirm',choices:[],question:'请在原问题中补充租户登记全名与升序或降序。'};
    if(!scope||!tenant.test(scope))return {kind:'confirm',choices:[],accepts:value=>tenant.test(value),question:'请提供要统计的租户登记全名。'};
    if(limit>110)return {kind:'confirm',choices:[],question:'当前单表最多支持 110 个分组，请重新指定范围和条数。'};
    const direction=directions[order?.[1]??choice??''];
    if(by&&!direction)return {kind:'confirm',choices:['升序','降序'],question:by.word+'应按什么方向排序？'};
    return issue(scope,joint,projection,limit,by,direction);
  };
  const read:Interpretation=(text,choice)=>{
    const fixed=direct(text,choice);
    if(fixed)return fixed;
    const match=text.match(/^(?:租户)?([\p{Script=Han}A-Za-z0-9]+?有限公司)/u);
    const reading=discoverStatus(match?text.slice(match[0].length):text);
    if(!reading)return;
    if('question' in reading)return {kind:'confirm',choices:[],question:reading.question};
    const scope=match?.[1]??choice;
    if(!scope||!tenant.test(scope))return {kind:'confirm',choices:[],accepts:value=>tenant.test(value),question:'请提供要统计的租户登记全名。'};
    const {group,visible,order,click,catalog}=reading;
    if(click&&!visible.some(k=>statusMetrics.metrics[k].drill))
      return {kind:'confirm',choices:[],question:'请确认要查看明细的数量指标。'};
    const projection=composeMetrics(statusMetrics,group,visible,order?.by,click);
    const by=order&&{key:order.by,word:statusRegistry.entries.get(order.by)?.label??statusTerms[order.by][0]};
    return issue(scope,group==='siteVendor',projection,order?.limit??110,by,order?.direction,catalog);

  };
  return Object.assign(read,{lower(frame:Frame){
    const {scope,subject,group,metrics,order,drill,having}=frame;
    if(subject!=='network'||!tenant.test(scope)||!Object.hasOwn(statusMetrics.groups,group))return;
    const label=(k:string)=>statusRegistry.entries.get(k)?.label??statusTerms[k]?.[0];
    if(metrics.some(k=>!label(k))||drill&&!metrics.some(k=>statusMetrics.metrics[k].drill))return;
    const projection=composeMetrics(statusMetrics,group,metrics,order?.by,drill);
    const result=issue(scope,group==='siteVendor',projection,order?.limit??110,
      order&&{key:order.by,word:label(order.by)},order?.direction);
    if(result?.kind!=='plan'||!result.ranking)return;
    if(having){
      result.ranking.having=having;
      result.ranking.note+=' 仅保留'+label(having.field)+({gt:'大于',ge:'不小于',lt:'小于',le:'不大于',eq:'等于'})[having.op]+having.value+'的分组。';
    }
    return result;
  }});
}

// Verify the producer independently of the lexical route and the table labels.
export function rankedStatusIntent(key:string,ranking:Ranking){
  return {key,verify(plan:Record<string,unknown>,grain:string[],actual:string[],actions:string[]){
    const {columns,drills,selection}=ranking;
    const expected=['ic::NetworkDevice::SOURCE','ic::Site::SOURCE',['Normal','Alarm'],['Alarm'],[],selection?.grain,columns,drills];
    const facts=[plan.dataset,plan.group,plan.matches,plan.also,plan.eligible,grain,actual,actions];
    return JSON.stringify(expected)===JSON.stringify(facts)?[]:[{field:'site_status_rank',missing:['proof'],unexpected:[]}];
  }};
}
