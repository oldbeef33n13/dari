import {randomUUID} from 'node:crypto';
import type {PluginContext,SessionLike,AgentLike} from '@local/dari-model';
import type {DeliveryFrame,LatestScope,DeliveryTiming} from './delivery.ts';
import type {installDomainTool} from './domain-tool.ts';

type Request={sessionId?:string;purpose?:string;provider:string;model:string;signal?:AbortSignal;reasoningEffort?:string};
type Block={type:string;text?:string;name?:string;arguments?:string;id?:string};
type Chunk={type:string;block?:Block;usage?:Record<string,number>;reason?:{kind:string}};
type Runtime={
  on(event:'llm/stream',cb:(request:Request,next:()=>AsyncIterable<Chunk>)=>AsyncIterable<object>,options:{prepend:boolean}):void;
  tools:{execute(options:object):Promise<{results:{result:{isError?:boolean;content:{text:string}[]}}[]}>};
  agents:{get(id:string):AgentLike|undefined};
  llm:{stream(options:object):AsyncIterable<Chunk>};
};
export type WebOptions={parallelApproval?:boolean;completion?:'verified'|'model';metrics?:boolean;scope?:LatestScope;labels?:Record<string,string>};
type Sample={outcome:'question'|'final'|'fallback'|'failed'|'aborted';elapsedMs:number;
  stages:Record<string,number>;calls:number;tokens:number};
function latest(session:SessionLike){
  const events=session.eventAt&&Number.isSafeInteger(session.seq)?undefined:session.snapshotEvents();
  for(let i=(events?.length??session.seq!)-1;i>=0;i--){
    const event=events?events[i]:session.eventAt!(i);
    if(!event)return;
    const {type,data}=event;
    if(type==='turn/start')break;
    if(type==='user/message'&&data?.source?.kind==='user'&&data.source.rpcId)
      return data.content?.filter(b=>b.type==='text').map(b=>b.text).join('').trim();
  }
}

// Only a deployment-granted session may handle a conversation
// request. Auxiliary model calls and unmatched questions retain their pipeline.
export function installWebDelivery(ctx:PluginContext,host:ReturnType<typeof installDomainTool>,
  access:(id:string)=>WebOptions|undefined,observe?:(sample:Sample)=>void){
  const runtime=ctx as unknown as Runtime;
  runtime.on('llm/stream',async function*(request,next){
    const id=request.sessionId;
    const config=id&&!request.purpose&&access(id);
    if(!id||!config){yield* next();return}
    const agent=runtime.agents.get(id);
    const session=agent?.session;
    const prompt=session&&latest(session);
    if(!agent||session?.id!==id||!prompt){yield* next();return}
    const {signal,provider,model,reasoningEffort}=request;
    const start=performance.now();
    const stages:Record<string,number>={};
    let outcome:Sample['outcome']='failed',callCount=0;
    const elapsed=(from:number)=>Math.round((performance.now()-from)*100)/100;
    const deliveryId=randomUUID();
    let completed=false,started=false;
    const send=(frame:object)=>{
      signal?.throwIfAborted();
      if(runtime.agents.get(id)!==agent)throw Error('STALE_AGENT');
      session.append('user/message',{id:randomUUID(),role:'user',
        source:{kind:'push-to-user',label:'dari',verified:{version:1,deliveryId,sessionId:id,frame}},
        content:[{type:'text',text:'已更新查询结果'}]},{surfaceOp:'append'});
    };
    const publish=(f:DeliveryFrame)=>{
      if(f.kind==='table'){
        const {summary,...table}=f.answer;
        const publishStart=performance.now();
        send({kind:'table',table,prompt,labels:config.labels??{},scope:config.scope??null});
        stages.publish=elapsed(publishStart);
        stages.tableAt=elapsed(start);
        started=true;
      }else if(f.kind==='final'){
        send({kind:'final',ref:f.answer.ref,summary:f.answer.summary,fallback:f.fallback,detailStatus:f.detailStatus});
        outcome=f.fallback?'fallback':'final';
        completed=true;
      }else{
        send(f);
        if(f.kind==='question'){completed=true;outcome='question'}
      }
    };
    const timing:DeliveryTiming={stages};
    const stop=new AbortController();
    let turn;
    try{turn=await host.begin(session,publish,signal,config.scope,timing)}
    catch(e){if(e instanceof Error&&e.message==='NO_CONTRACT'){yield* next();return}throw e}
    stages.begin=elapsed(start);
    const usage:Record<string,number>={};
    let text='已完成核验。';
    try{
      const messages:object[]=[{role:'user',content:[{type:'text',text:prompt}]}];
      for(let step=0;step<3;step++){
        const blocks:Block[]=[];
        const tools=turn.tools();
        const stage=tools.length?(step===0?'answer':'drill'):'final';
        const detail=config.completion==='verified'?turn.pendingDetail():undefined;
        const collect=async(signal?:AbortSignal)=>{
          const result:Block[]=[];
          const modelStart=performance.now();
          try{
            callCount++;
            let failed=false;
            for await(const chunk of runtime.llm.stream({provider,model,reasoningEffort,signal,
              purpose:'dari-delivery',sessionId:id,system:config.completion==='verified'
                ?'调用 dari_domain，参数只有 {"action":"answer"}。宿主负责核验、展示、追问和已指定的明细审批。'
                :turn.system,messages,tools})){
              if(chunk.type==='block-end'&&chunk.block)result.push(chunk.block);
              if(chunk.type==='usage')for(const [k,n] of Object.entries(chunk.usage??{}))
                if(Number.isFinite(n))usage[k]=(usage[k]??0)+n;
              if(chunk.type==='finish'&&['error','aborted'].includes(chunk.reason?.kind??''))failed=true;
            }
            if(failed)throw Error('MODEL_UNAVAILABLE');
            return result;
          }finally{stages[stage+'Model']=elapsed(modelStart)}
        };
        if(step===0&&config.parallelApproval===true&&config.completion==='verified'&&!turn.needsDecision){
          // Only the host's closed answer schema is eligible. The model
          // cannot change the action, arguments, or select a different tool.
          // Start as soon as the authorized contract is known. Dispatch and
          // checking can progress while the provider is resolving the call.
          timing.modelStart=performance.now();
          const pending=collect(signal?AbortSignal.any([signal,stop.signal]):stop.signal)
            .then(blocks=>({blocks}),()=>({blocks:undefined}));
          let used=false;
          timing.confirm=async gateSignal=>{
            if(used)throw Error('DUPLICATE_CONFIRMATION');
            used=true;
            const {blocks:response}=await pending;
            gateSignal.throwIfAborted();
            if(!response)throw Error('MODEL_UNAVAILABLE');
            const calls=response.filter(b=>b.type==='tool-call');
            const call=calls[0];
            if(calls.length!==1||call.name!=='dari_domain'||!call.id)throw Error('INVALID_CALL');
            const args=JSON.parse(call.arguments??'');
            if(args?.action!=='answer'||Object.keys(args).length!==1)throw Error('WRONG_STAGE');
            gateSignal.throwIfAborted();
            if(runtime.agents.get(id)!==agent)throw Error('STALE_AGENT');
          };
          blocks.push({type:'tool-call',name:'dari_domain',id:randomUUID(),arguments:'{"action":"answer"}'});
        }else if(detail){
          // Use the one authorized target selected from the user's request.
          // No model or wire field can supply a reference or a row here.
          blocks.push({type:'tool-call',name:'dari_domain',id:randomUUID(),arguments:JSON.stringify(detail)});
        }else blocks.push(...await collect(signal));
        const calls=blocks.filter(b=>b.type==='tool-call');
        if(!calls.length||!tools.length){
          await turn.finish(blocks.filter(b=>b.type==='text').map(b=>b.text).join(''));
          break;
        }
        if(calls.length!==1||calls[0].name!=='dari_domain'||!calls[0].id)throw Error('INVALID_CALL');
        const call=calls[0];
        const args=JSON.parse(call.arguments??'');
        if(args.action!==tools[0].parameters.properties.action.enum[0])throw Error('WRONG_STAGE');
        const toolStart=performance.now();
        if(stage==='answer')timing.dispatchStart=toolStart;
        const batch=await runtime.tools.execute({agent,signal,calls});
        stages[stage+'Tool']=elapsed(toolStart);
        const response=batch.results[0]?.result;
        if(!response||response.isError)throw Error('TOOL_FAILED');
        const wire=JSON.parse(response.content[0].text);
        if(!['Displayed','DisplayedDetail','NeedsDecision'].includes(wire.status))throw Error('UNVERIFIED');
        if(wire.status==='NeedsDecision'){text='请先确认统计口径。';break}
        // Only a completed tool sequence can close locally. finish still
        // refreshes grants and verifies the receipt against the private answer.
        if(config.completion==='verified'){
          if(turn.pendingDetail()){
            if(step!==0||wire.status!=='Displayed')throw Error('INVALID_CONTINUATION');
            continue;
          }
          if(turn.tools().length)throw Error('INCOMPLETE');
          const finishStart=performance.now();
          await turn.finish(JSON.stringify(wire.final??null));
          stages.verify=elapsed(finishStart);
          break;
        }
        messages.push({role:'assistant',source:{kind:'model',provider,model},content:blocks},
          {role:'tool',toolCallId:call.id,content:response.content});
      }
      if(!completed)throw Error('INCOMPLETE');
    }catch{
      signal?.throwIfAborted();
      text='未完成核验，请检查授权或重新提问。';
      if(started&&!completed)send({kind:'failed'});
    }finally{
      stop.abort();
      turn.cancel();
      if(config.metrics||observe){
        const sample:Sample={outcome:signal?.aborted?'aborted':outcome,elapsedMs:elapsed(start),
          stages:{...stages},calls:callCount,tokens:usage.totalTokens??0};
        try{
          if(config.metrics)ctx.logger?.info?.('[dari] delivery '+JSON.stringify(sample));
          if(observe)void Promise.resolve(observe(sample)).catch(()=>{});
        }catch{/* Telemetry is independent of delivery. */}
      }
    }
    yield {type:'block-start',index:0,blockType:'text'};
    yield {type:'text-delta',index:0,text};
    yield {type:'block-end',index:0,block:{type:'text',text}};
    if(usage.totalTokens)yield {type:'usage',usage};
    yield {type:'finish',reason:{kind:'stop'}};
  },{prepend:true});
}
