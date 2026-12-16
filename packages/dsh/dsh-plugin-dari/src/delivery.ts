import type {DomainSession} from '@local/dari-model';

type Session=Parameters<DomainSession['prepareAnswer']>[0];
type Ready=Extract<ReturnType<DomainSession['prepareAnswer']>,{status:'Ready'}>;
type Answer=ReturnType<Ready['finish']>;
export type DeliveryTiming={
  stages:Record<string,number>;
  confirm?:(signal:AbortSignal)=>Promise<void>;
  modelStart?:number;
  dispatchStart?:number;
};
export type LatestScope={field:string;prefix:string;suffix:string};
type Detail={row:number;members:unknown};
export type DeliveryFrame=
  |{kind:'table';answer:Answer}
  |{kind:'detail';ref:string;detail:Detail}
  |{kind:'question';question:string}
  |{kind:'final';answer:Answer;details:Detail[];fallback:boolean;detailStatus:string};

// Restrict the model-facing schema for this turn only. Native DSH still
// validates and executes calls through the registered domain tool.
const system='首先调用 dari_domain，参数只有 {"action":"answer"}。宿主负责展示表格、核验摘要和明细。收到 next 时原样作为工具参数调用一次。收到 final 时只输出 final 内的 JSON 对象。收到 NeedsDecision 时只输出 {"ask":true}。';
function schema(action:'answer'|'drill'){
  const extra=action==='answer'?{}:{ref:{type:'string'},goal:{type:'string'},row:{type:'integer',minimum:0}};
  const properties={action:{type:'string',enum:[action]},...extra};
  return {name:'dari_domain',description:action==='answer'?'查询已匹配的用户问题。':'按 next 下钻指定行。',
    parameters:{type:'object',additionalProperties:false,required:Object.keys(properties),properties}};
}

// The host owns this channel. Neither a tool argument nor a model message
// can create a subscription or publish evidence.
export function deliveries(lookup:(s:object)=>DomainSession|undefined,refresh?:(s:object)=>Promise<void>){
  const turns=new WeakMap<object,ReturnType<typeof create>>();
  function create(session:Session,connection:DomainSession,key:string,text:string,scope:LatestScope|undefined,emit:(frame:DeliveryFrame)=>void,signal?:AbortSignal){
    let answer:Answer|undefined,question:string|undefined,finishing=false;
    let target:number|undefined;
    const requested=scope&&text.includes(scope.prefix);
    const details=new Map<number,Detail>();
    function cancel(){if(turns.get(session)===turn)turns.delete(session)}
    function check(){
      signal?.throwIfAborted();
      if(turns.get(session)!==turn||lookup(session)!==connection)throw Error('STALE_DELIVERY');
      connection.checkDelivery(session,key,answer?.ref);
    }
    function publish(frame:DeliveryFrame){
      try{check();emit(structuredClone(frame))}
      catch(e){cancel();throw e}
    }
    const turn={
      timing:undefined as DeliveryTiming|undefined,
      pendingDetail(){
        check();
        if(!finishing&&!question&&answer&&target!==undefined&&!details.size)
          return {action:'drill',ref:answer.ref,goal:answer.goal,row:target};
      },
      tools(){
        check();
        if(finishing||question)return [];
        if(!answer)return [schema('answer')];
        return target!==undefined&&!details.size?[schema('drill')]:[];
      },
      allow(args:{action?:string;ref?:string;goal?:string;row?:number}){
        check();
        if(finishing||question)return false;
        if(!answer)return args.action==='answer';
        return args.action==='drill'&&args.ref===answer.ref&&args.goal===answer.goal&&
          typeof args.row==='number'&&Number.isSafeInteger(args.row)&&args.row>=0&&args.row<answer.shown&&args.row===target&&
          !details.has(args.row)&&Object.keys(args).length===4;
      },
      clarify(value:string){
        question=value;
        publish({kind:'question',question});
        return {code:'INTENT_DECISION',status:'NeedsDecision',instruction:'已向用户提问，停止调用，返回 {"ask":true}'};
      },
      show(value:Answer){
        answer=value;
        publish({kind:'table',answer});
        const {ref,goal,columns,table,summaryRows,truncated}=answer;
        // A trusted extension identifies a single literal value in the
        // original question. Ambiguity or a partial preview grants no drill.
        if(requested&&scope&&!truncated&&columns.slice(1,-5).includes('day')){
          const parts=text.split(scope.prefix);
          const end=parts[1]?.indexOf(scope.suffix)??-1;
          const index=columns.slice(1,-5).indexOf(scope.field)+1;
          if(parts.length===2&&end>0&&index>0){
            const value=parts[1].slice(0,end);
            const day=columns.indexOf('day');
            const latest=table[summaryRows[0]]?.[day];
            const matches=table.filter(r=>r[day]===latest&&String(r[index])===value);
            if(matches.length===1)target=Number(matches[0][0]);
          }
        }
        if(target!==undefined)return {status:'Displayed',next:{action:'drill',ref,goal,row:target}};
        return {status:'Displayed',final:{ref,rows:summaryRows}};
      },
      label(row:number){
        return '读取选中行的参与成员 '+JSON.stringify(answer!.table[row].slice(1,-5));
      },
      detail(row:number,members:unknown){
        const detail={row,members:structuredClone(members)};
        publish({kind:'detail',ref:answer!.ref,detail});
        details.set(row,detail);
        return {status:'DisplayedDetail',row,final:{ref:answer!.ref,rows:answer!.summaryRows}};
      },
      cancel,
      async finish(raw:string){
        if(finishing)throw Error('STALE_DELIVERY');
        finishing=true;
        try{
          check();
          if(refresh)await refresh(session);
          check();
          if(question)return {kind:'question' as const,question};
          if(!answer)throw Error('NO_VERIFIED_ANSWER');
          let valid=false;
          try{
            const pick=JSON.parse(raw);
            valid=Object.keys(pick).length===2&&pick.ref===answer.ref&&
              JSON.stringify(pick.rows)===JSON.stringify(answer.summaryRows);
          }catch{}
          const final={kind:'final' as const,answer,details:[...details.values()],fallback:!valid,
            detailStatus:details.size?'verified':requested?'unavailable':'none'};
          publish(final);
          return final;
        }finally{cancel()}
      }
    };
    return turn;
  }
  async function begin(session:Session,emit:(f:DeliveryFrame)=>void,signal?:AbortSignal,scope?:LatestScope,timing?:DeliveryTiming){
    if(refresh)await refresh(session);
    signal?.throwIfAborted();
    const c=lookup(session),request=c?.inspectRequest(session);
    if(!c||!request)throw Error('NO_CONTRACT');
    if(scope&&![scope.field,scope.prefix,scope.suffix].every(v=>typeof v==='string'&&v.trim()))throw Error('INVALID_SCOPE');
    const turn=create(session,c,request.key,request.text??'',structuredClone(scope),emit,signal);
    turn.timing=timing;
    turns.set(session,turn);
    return {needsDecision:!!request.question,pendingDetail:turn.pendingDetail,finish:turn.finish,cancel:turn.cancel,tools:turn.tools,system};
  }
  return {begin,get:(session:Session)=>turns.get(session)};
}
