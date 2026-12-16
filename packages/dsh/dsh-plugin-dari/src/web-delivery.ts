import {randomUUID} from 'node:crypto';
import type {PluginContext,SessionLike,AgentLike} from '@local/dari-model';
import type {DeliveryFrame,LatestScope} from './delivery.ts';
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
export type WebOptions={scope?:LatestScope;labels?:Record<string,string>};
function latest(session:SessionLike){
  const events=session.snapshotEvents();
  for(let i=events.length-1;i>=0;i--){
    const {type,data}=events[i];
    if(type==='turn/start')break;
    if(type==='user/message'&&data?.source?.kind==='user'&&data.source.rpcId)
      return data.content?.filter(b=>b.type==='text').map(b=>b.text).join('').trim();
  }
}

// Only a deployment-granted session may handle a conversation
// request. Auxiliary model calls and unmatched questions retain their pipeline.
export function installWebDelivery(ctx:PluginContext,host:ReturnType<typeof installDomainTool>,
  access:(id:string)=>WebOptions|undefined){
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
        send({kind:'table',table,prompt,labels:config.labels??{},scope:config.scope??null});
        started=true;
      }else if(f.kind==='final'){
        send({kind:'final',ref:f.answer.ref,summary:f.answer.summary,fallback:f.fallback,detailStatus:f.detailStatus});
        completed=true;
      }else{
        send(f);
        if(f.kind==='question')completed=true;
      }
    };
    let turn;
    try{turn=await host.begin(session,publish,signal,config.scope)}
    catch(e){if(e instanceof Error&&e.message==='NO_CONTRACT'){yield* next();return}throw e}
    const usage:Record<string,number>={};
    let text='已完成核验。';
    try{
      const messages:object[]=[{role:'user',content:[{type:'text',text:prompt}]}];
      for(let step=0;step<3;step++){
        const blocks:Block[]=[];
        const tools=turn.tools();
        let failed=false;
        for await(const chunk of runtime.llm.stream({provider,model,reasoningEffort,signal,
          purpose:'dari-delivery',sessionId:id,system:turn.system,messages,tools})){
          if(chunk.type==='block-end'&&chunk.block)blocks.push(chunk.block);
          if(chunk.type==='usage')for(const [k,n] of Object.entries(chunk.usage??{}))
            if(Number.isFinite(n))usage[k]=(usage[k]??0)+n;
          if(chunk.type==='finish'&&['error','aborted'].includes(chunk.reason?.kind??''))failed=true;
        }
        if(failed)throw Error('MODEL_UNAVAILABLE');
        const calls=blocks.filter(b=>b.type==='tool-call');
        if(!calls.length||!tools.length){
          await turn.finish(blocks.filter(b=>b.type==='text').map(b=>b.text).join(''));
          break;
        }
        if(calls.length!==1||calls[0].name!=='dari_domain'||!calls[0].id)throw Error('INVALID_CALL');
        const call=calls[0];
        const args=JSON.parse(call.arguments??'');
        if(args.action!==tools[0].parameters.properties.action.enum[0])throw Error('WRONG_STAGE');
        const batch=await runtime.tools.execute({agent,signal,calls});
        const response=batch.results[0]?.result;
        if(!response||response.isError)throw Error('TOOL_FAILED');
        const wire=JSON.parse(response.content[0].text);
        if(!['Displayed','DisplayedDetail','NeedsDecision'].includes(wire.status))throw Error('UNVERIFIED');
        if(wire.status==='NeedsDecision'){text='请先确认统计口径。';break}
        messages.push({role:'assistant',source:{kind:'model',provider,model},content:blocks},
          {role:'tool',toolCallId:call.id,content:response.content});
      }
      if(!completed)throw Error('INCOMPLETE');
    }catch{
      signal?.throwIfAborted();
      text='未完成核验，请检查授权或重新提问。';
      if(started&&!completed)send({kind:'failed'});
    }finally{turn.cancel()}
    yield {type:'block-start',index:0,blockType:'text'};
    yield {type:'text-delta',index:0,text};
    yield {type:'block-end',index:0,block:{type:'text',text}};
    if(usage.totalTokens)yield {type:'usage',usage};
    yield {type:'finish',reason:{kind:'stop'}};
  },{prepend:true});
}
