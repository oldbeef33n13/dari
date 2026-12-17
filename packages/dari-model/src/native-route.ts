import {createHash} from 'node:crypto';
import type {Proposal} from './assisted-count.ts';
import type {SessionLike,ToolExec} from './host.ts';
import {DeliveredPlans,type Frame} from './semantic-context.ts';
import {requests} from './intent-integrity.ts';

export type Decision =
  | {kind:'confirm'; missingContext?:boolean; question:string; choices:string[]; accepts?:(value:string)=>boolean}
  | {kind:'query'; frame?:Frame; rollup?:import('./distribution.ts').Rollup; semantic?:import('./query-plan.ts').SemanticQueryPlan; contract?:import('./semantic-proof.ts').QueryContract; capability:string; source:string; authorize?:(exec:ToolExec)=>Promise<void>}
  | {kind:'plan'; frame?:Frame; discovery?:import('./metric-discovery.ts').Discovery; ranking?:import('./ranked-metrics.ts').Ranking; capability:string; scope:string; bind:(exec:ToolExec)=>Promise<Record<string,string|number>>}
  | {kind:'manual'; reason:string;proofRequired?:boolean;nativeMiss?:boolean; proposal?:Proposal; request?:string};
export type NativeRoute = ((session:SessionLike, domain:string,stamp?:string)=> (Decision & {key:string;receipts?:string[]})|undefined)&{plans?:DeliveredPlans};
export type Interpretation = (text:string, choice?:string,previous?:Frame)=>Decision|undefined;

// Only a paired, successful host question can resolve a choice within this turn.
// An assistant message, a delivery card or a model-supplied argument cannot.
function selection(session:SessionLike, choices:string[],accepts?:(value:string)=>boolean){
  const events=session.eventAt&&Number.isSafeInteger(session.seq)?undefined:session.snapshotEvents();
  let answer:{id:string;question:string;value:string}|undefined;
  for(let i=(events?.length??session.seq!)-1;i>=0;i--){
    const e=events?events[i]:session.eventAt!(i);
    if(e?.type==='user/message'&&e.data?.source?.kind==='user')break;
    if(e?.type==='tool/result'){
      const msg=e.data?.message as {toolCallId?:string;isError?:boolean;content?:{text?:string}[]};
      if(!msg?.toolCallId||msg.isError)continue;
      try{
        const values=JSON.parse(msg.content?.[0]?.text??'').answers;
        if(!Array.isArray(values)||values.length!==1)continue;
        const {selected,custom}=values[0];
        const value=selected?.length===1&&!custom?selected[0]:!selected?.length?custom:undefined;
        if(typeof value==='string'&&(choices.includes(value)||accepts?.(value))&&values[0].id)answer={id:msg.toolCallId,question:values[0].id,value};
        else return;
      }catch{continue;}
    }
    if(e?.type==='tool/call'&&answer){
      const call=e.data as {callId?:string;name?:string;arguments?:string};
      if(call?.callId!==answer.id)continue;
      if(call.name!=='ask_user_question')return;
      try{
        const questions=JSON.parse(call.arguments??'').questions;
        if(questions?.length!==1||questions[0].id!==answer.question)return;
        const labels=(questions[0].options??[]).map((o:{label:string})=>o.label);
        if(labels.length===choices.length&&choices.every(c=>labels.includes(c)))return answer.value;
      }catch{return;}
      return;
    }
  }
}

export function nativeRouter(bindings:ReadonlyMap<string,Interpretation>,policy:{nativeOnMiss?:boolean}={}):NativeRoute{
  const plans=new DeliveredPlans();
  const route:NativeRoute=(session,domain,stamp)=>{
    const interpret=bindings.get(domain);
    if(!interpret)return;
    const stream=requests(session,{textOnly:true});
    const last=stream.next().value;
    if(!last||last.text.length>512)return;
    const active=plans.active(session,domain,stamp);
    const prior=active&&structuredClone(active.frame);
    let decision=interpret(last.text,undefined,prior);
    let choice:string|undefined;
    let key=last.id;
    if(decision?.kind==='confirm'){
      choice=selection(session,decision.choices,decision.accepts);
      if(choice)decision=interpret(last.text,choice,prior)??decision;
    }else if(!decision){
      const previous=stream.next().value;
      if(!previous||previous.text.length>512)return;
      const pending=interpret(previous.text);
      if(pending?.kind!=='confirm'||(!pending.choices.includes(last.text)&&!pending.accepts?.(last.text)))return;
      decision=interpret(previous.text,last.text)??pending;
      key=previous.id+'/'+last.id;
    }
    if(decision.kind==='plan'&&decision.discovery){
      const request=createHash('sha256').update(JSON.stringify([session.id,domain,last.id.slice(last.id.indexOf('/')+1),
        last.text,decision.scope,decision.ranking,decision.discovery.catalog])).digest('hex').slice(0,16);
      decision={...decision,discovery:{...decision.discovery,request}};
    }
    if(decision.kind==='manual'&&decision.proposal){
      const request=createHash('sha256').update(JSON.stringify([session.id,domain,last.id.slice(last.id.indexOf('/')+1),last.text])).digest('hex').slice(0,16);
      // A lexical hit alone is not a contract. Only the host can opt in.
      const nativeMiss=policy.nativeOnMiss===true&&decision.proposal.unmatched===true&&
        !decision.proofRequired&&!decision.proposal.contract&&!decision.proposal.shape;
      decision={...decision,request,nativeMiss};
    }
    const receipts=active&&(decision.kind==='plan'||decision.kind==='query')&&decision.frame
      ?[...active.receipts,active.delivery]:undefined;
    return {...decision,...(receipts&&{receipts}),key:JSON.stringify([domain,key,choice,decision.kind,decision.kind==='query'?[decision.source,decision.rollup]:decision.kind==='plan'?[decision.capability,decision.scope,decision.ranking]:null])};
  };
  route.plans=plans;
  return route;
}

export function guidance(route:Decision){
  if(route.kind==='plan'&&route.discovery)return '使用 dari_plan_metrics 一次提交本轮语义计划，无需加载技能。request='+route.discovery.request+
    '。scope 逐字复制租户全名，group 用完整分组键名，metrics 按用户展示顺序填写指标英文 ID，纯排序字段不加入。drill 仅要求点击时为 true。'+
    '排名才传 order，by 用指标 ID，direction 用 asc 或 desc，limit 用整数。口径不明确时向用户确认。成功交付后停止。候选目录 '+route.discovery.catalog;
  if(route.kind==='manual'&&route.nativeMiss&&!route.proposal?.scopePossible)
    return '当前请求超出已发布计划的覆盖范围。直接使用 dari-work 原生工具处理完整请求，保留范围、排序、筛选和交互。口径有歧义先询问。按需读取知识，合并独立检索，检查并提交，提交成功后仅补充用户要求的说明。';
  if(route.kind==='manual'&&route.proposal?.shape&&route.request)
    return '本轮已从原文提取计数结构。核对一致后只调用 dari_plan_count，request='+route.request+
      '，使用结构 '+route.proposal.shape+
      '。逐条件补入 value，逐字复制原文值并去掉引号，数字比较用整数。若有 scope 补入完整 name。保留比较符、顺序与否定。口径有歧义先询问。无需加载技能或写文件。';
  if(route.kind==='manual'&&route.proposal&&route.request)
    return '本轮优先使用 dari_plan_count 规划计数，直接提交一次完整语义候选，无需先加载技能。request='+route.request+
      '。复制 request，仅传目录英文键。subjects 按原文顺序给出1至6个主体。具名归属用 scope 完整原名，属性限制用 filters 最多8项，值逐字复制但去掉引号。无条件时省略 filters，单条件省略 logic。不推测业务口径，不支持或验证失败时保留要求用原生技能。目录 '+route.proposal.catalog;
  if(route.kind==='manual')return route.reason+' 先核对缺口，已有证据不重复加载。只检索缺少的概念，再按精确 ID 取必要契约。不要猜测口径。';
  if(route.kind==='confirm'&&!route.choices.length)return '停止查数，只逐字提出以下开放问题并等待用户回答。未提供可选项，禁止自行添加选项、推荐、默认值或业务定义。'+route.question;
  if(route.kind==='confirm')return '停止查数。用 ask_user_question 向用户确认，选项标签逐字照抄。'+route.question+
    JSON.stringify(route.choices)+'。用户明确选择后调用 dari_answer({}) 复核。';
  return '本轮已匹配受管能力。优先直接调用 dari_answer({})，内部完成检查、执行与交付。无需加载技能、查目录或读写文件。交付成功后停止，不重复答案。';
}
