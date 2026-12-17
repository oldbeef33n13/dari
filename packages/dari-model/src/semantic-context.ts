import type {SessionLike} from './host.ts';
import type {Decision} from './native-route.ts';
import {requests} from './intent-integrity.ts';

export type Comparison='gt'|'ge'|'lt'|'le'|'eq';
export type Having={field:string;op:Comparison;value:number};
export type Frame={
  subject:string;scope:string;group:string;metrics:string[];drill:boolean;
  order?:{by:string;direction:'asc'|'desc';limit:number};
  having?:Having;
  levels?:string[];
  history?:{undo:Frame[];redo:Frame[]};
};
type Evidence={direct:boolean;receipts:string[];domain:string;stamp:string;rpc:string;delivery:string;expires:number;frame:Frame};

// Only direct, completed, delivered predecessors can supply omitted slots.
// Store no access ticket, query text, model messages, data or executable callback.
export class DeliveredPlans{
  private entries=new Map<string,Evidence[]>();
  has(id?:string){return !!id&&this.entries.has(id);}
  canFinish(session:SessionLike,delivery:string,stamp?:string){
    const item=session.id&&this.entries.get(session.id)?.[0];
    if(!item||!item.direct||item.delivery!==delivery||item.expires<=Date.now()||item.stamp!==stamp)return false;
    const current=requests(session,{textOnly:true}).next().value;
    if(!current||item.rpc!==current.id)return false;
    const events=session.eventAt&&session.seq!==undefined?undefined:session.snapshotEvents();
    let call='',result='';
    for(let i=parseInt(current.id)+1;i<(events?.length??session.seq!);i++){
      const event=events?events[i]:session.eventAt!(i);
      if(event?.type==='turn/end'||event?.type==='turn/start')return false;
      if(event?.type==='tool/call'){
        if(call)return false;
        call=(event.data as {callId:string}).callId;
      }
      if(event?.type==='tool/result'){
        const msg=event.data?.message as {toolCallId?:string;isError?:boolean};
        if(!call||result||msg?.isError!==false||msg.toolCallId!==call)return false;
        result=call;
      }
    }
    return !!result;
  }
  remember(session:SessionLike,domain:string,stamp:string,delivery:string,frame:Frame,direct=false){
    const user=requests(session,{textOnly:true}).next().value;
    if(!session.id||!user||!stamp||!delivery)return;
    const valid=this.active(session,domain,stamp);
    const receipts=valid?[...valid.receipts,valid.delivery].slice(-63):[];
    const older=this.entries.get(session.id)?.find(e=>e.rpc!==user.id);
    this.entries.delete(session.id);
    if(this.entries.size>=512)this.entries.delete(this.entries.keys().next().value!);
    this.entries.set(session.id,[{direct,receipts,domain,stamp,rpc:user.id,delivery,expires:Date.now()+900000,frame:structuredClone(frame)},...(older?[older]:[])]);
  }
  previous(session:SessionLike,domain:string,stamp?:string){
    const active=this.active(session,domain,stamp);
    return active&&structuredClone(active.frame);
  }
  active(session:SessionLike,domain:string,stamp?:string){
    const entries=session.id&&this.entries.get(session.id);
    if(!entries||!stamp)return;
    const users=requests(session,{textOnly:true});
    const current=users.next().value;
    if(!current)return;
    const prior=users.next().value;
    if(!prior)return;
    const e=entries.find(record=>record.rpc===prior.id);
    if(!e||e.domain!==domain||e.stamp!==stamp||e.expires<=Date.now())return;
    const events=session.eventAt?undefined:session.snapshotEvents();
    let seen=false,complete=false;
    for(let i=parseInt(current.id)-1;i>parseInt(e.rpc);i--){
      const event=events?events[i]:session.eventAt!(i);
      if(event?.type==='turn/end'){
        if(complete||seen||event.data?.reason?.kind!=='completed')return;
        complete=true;
      }
      if(event?.type==='user/message'&&event.data?.source?.kind==='push-to-user'){
        if(!complete||seen||event.data.id!==e.delivery)return;
        seen=true;
      }
    }
    return seen&&complete?e:undefined;
  }
}

export type EditLexicon={
  aliases:Record<string,string[]>;counts:string[];groupWords:Record<string,string[]>;
  navigation?:{undo:string[];redo:string[]};
  scope:RegExp;questions?:Map<string,string>;markers:Record<'reuse'|'add'|'replace'|'switch'|'regroup'|'filter'|'sort'|'top'|'glue',string[]>;
  directions:Record<'asc'|'desc',string[]>;comparison:Record<Comparison,string[]>;
};
type Bound=Extract<Decision,{kind:'query'|'plan'}>;
type Binding={read:(text:string,choice?:string)=>Decision|undefined;lower:(frame:Frame)=>Bound|undefined};
const clarify=(question='请确认要沿用的范围、分组、指标和变更条件。'):Decision=>({kind:'confirm',question,choices:[]});
export function semanticPlanner(x:EditLexicon,binding:Binding){
  const terms=new Map<string,{type:string;key:string}>();
  function add(type:string,key:string,words:string[]){
    for(const word of words){
      const old=terms.get(word);
      if(!word.trim()||old&&(old.key!==key||old.type!==type))throw Error('AMBIGUOUS_EDIT_TERM');
      terms.set(word,{type,key});
    }
  }
  for(const [role,words] of Object.entries(x.navigation??{}))add(role,role,words);
  for(const [role,words] of Object.entries(x.markers))add(role,role,words);
  for(const [type,dict] of Object.entries({metric:x.aliases,group:x.groupWords,direction:x.directions,comparison:x.comparison}))
    for(const [key,words] of Object.entries(dict))add(type,key,words);
  const sorted=[...terms.keys()].sort((a,b)=>b.length-a.length);
  const compact=(s:string)=>s.replace(/[\s，,。？！?!、：:；;]/gu,'');
  function parse(text:string){
    let rest=text;
    const tokens:{type:string;key:string}[]=[];
    while(rest){
      if(tokens.at(-1)?.type==='switch'){
        const scope=rest.match(x.scope);
        if(scope?.index!==0||!scope[1]||scope[0]!==scope[1])return;
        tokens.push({type:'scope',key:scope[1]});rest=rest.slice(scope[0].length);continue;
      }
      const word=sorted.find(w=>rest.startsWith(w));
      if(word){
        const token=terms.get(word)!;
        if(token.type!=='glue')tokens.push(token);
        rest=rest.slice(word.length);
        continue;
      }
      const number=rest.match(/^(?:0|[1-9]\d*)/);
      if(number){
        tokens.push({type:'number',key:number[0]});rest=rest.slice(number[0].length);
      }else return;
    }
    return tokens;
  }
  return (text:string,choice?:string,previous?:Frame):Decision|undefined=>{
    const q=compact(text);
    const action=terms.get(q)?.type;
    if(action==='undo'||action==='redo'){
      const other=action==='undo'?'redo':'undo';
      const next=previous?.history?.[action].at(-1);
      if(!previous||!next||next.scope!==previous.scope||next.subject!==previous.subject)
        return clarify('当前没有可安全恢复的同范围查询，请说明要查询的范围和条件。');
      const frame=structuredClone(next);
      const {history,...present}=previous;
      const stacks=structuredClone(history!);
      stacks[action].pop();
      stacks[other].push(present);
      frame.history=stacks;
      const bound=binding.lower(frame);
      return bound?{...bound,frame}:clarify();
    }
    if(x.navigation&&Object.values(x.navigation).flat().some(word=>q.startsWith(word)))return clarify();

    // A complete new request never borrows a previous scope.
    const cut=Math.min(...x.markers.filter.map(w=>q.indexOf(w)).filter(i=>i>=0));
    const prefix=Number.isFinite(cut)&&cut>0?binding.read(q.slice(0,cut),choice):undefined;
    const base=prefix?.kind==='plan'&&prefix.frame?prefix.frame:undefined;
    const edit=base?q.slice(cut):q;
    const marked=['reuse','add','replace','switch','regroup','filter'].some(k=>x.markers[k as keyof EditLexicon['markers']].some(w=>edit.startsWith(w)));
    if(!marked&&!parse(edit)?.some(t=>t.type==='reuse'))return binding.read(text,choice);
    for(const [word,question] of x.questions??[])if(q.includes(word))return clarify(question);
    if(/\d[\s，,、]+\d/.test(text))return clarify();
    const prior=base??previous;
    const tokens=parse(edit);
    if(!prior)return {kind:'confirm',missingContext:true,question:'请确认要沿用的范围、分组、指标和变更条件。',choices:[]};
    if(!tokens)return clarify();
    const ops=tokens.filter(t=>t.type!=='reuse');
    const types=ops.map(t=>t.type).join(' ');
    const {history,...present}=prior;
    const plan:Frame=structuredClone(present);
    if(types==='switch scope'){
      plan.scope=ops[1].key;
    }else if(plan.levels)return clarify();
    else if(types==='regroup group'){
      if(plan.order||plan.having||plan.drill)return clarify();
      plan.group=ops[1].key;
    }else if(/^(add|replace)( metric)+$/.test(types)){
      const keys=ops.slice(1).map(o=>o.key);
      plan.metrics=ops[0].type==='add'?[...plan.metrics,...keys]:keys;
      if(plan.order&&!plan.metrics.includes(plan.order.by)||new Set(plan.metrics).size!==plan.metrics.length||plan.having&&!plan.metrics.includes(plan.having.field))return clarify();
    }else if(types==='sort metric direction top number'){
      const limit=Number(ops[4].key);
      if(limit<1||limit>110||!plan.metrics.includes(ops[1].key))return clarify();
      plan.order={by:ops[1].key,direction:ops[2].key as 'asc'|'desc',limit};
    }else if(/^filter metric comparison number( group)?$/.test(types)){
      const field=ops[1].key,value=Number(ops[3].key);
      if(plan.having||plan.order||!Number.isSafeInteger(value)||!plan.metrics.includes(field)||
        !x.counts.includes(field)||ops[4]&&ops[4].key!==plan.group)return clarify('请确认筛选的分组、指标、单位和筛选与排名的先后顺序。');
      plan.having={field,op:ops[2].key as Comparison,value};
    }else return clarify();
    if(!base&&plan.scope===prior.scope&&plan.subject===prior.subject){
      plan.history={undo:[...(history?.undo??[]),present].slice(-12),redo:[]};
    }
    const bound=binding.lower(plan);
    return bound?{...bound,frame:plan}:clarify();
  };
}
