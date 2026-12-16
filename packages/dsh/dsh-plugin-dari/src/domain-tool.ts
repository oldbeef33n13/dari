import {deliveries} from './delivery.ts';
import type {DomainSession,PluginContext,ToolDefinition,ToolExec} from '@local/dari-model';

// The embedding host supplies a session it already authorized. This hook is
// never enabled by a workspace file or a model-provided module path.
export function installDomainTool(ctx:PluginContext,lookup:(session:object)=>DomainSession|undefined,refresh?:(session:object)=>Promise<void>){
  const delivery=deliveries(lookup,refresh);
  const tool:ToolDefinition={
    name:'dari_domain',
    description:'查占比优先直接调用 {"action":"answer"}，不传任何其他参数。Verified 包含已查证表格和摘要，不再重复调用 summarize。下钻用返回的 ref、goal、row。NeedsDecision 只向用户提问。Unsupported 再 discover。返回 expectedPlan 时，直接把该对象原样作为下一次工具调用参数，只含 action、domain、goals，不能改用 intent 或表达式。INTENT_DECISION 只向用户提问，模型不能代答。没有 expectedPlan 且有对应 intent 用 plan 传 domain、intent，可传同口径上次结果 followup。用户要改默认口径时改传 reconsider=true，禁止擅自换口径。未决先展示问题与选项，用户明确选择后才调用 decide 传 ref、goal，* 表示允许的并列比较。summarize 传结果 ref 和 cells 数组，每项仅 goal、row、field，引用返回事实和范围。unknownInDenominator=true 时必须说明未知计入分母，不计入分子。plan 传 domain 和 goals、expression、temporal 三者之一。时间序列传 temporal={series,periods,formula,mode,consecutive?}，mode 为 all、latest、matches 或 subjects（每主体最近一次命中）。formula 为指标名或 {op,arg,n}、{op,left,right}、{op,arg,value,unit}。事件传 temporal={event,metrics,seconds}。expression 的 population 为有效指标并集，where 过滤分母，match 判定命中。条件用 {all:[条件,条件]}、{any:[条件,条件]}、{not:条件}、{known:字段}、{field,op,value,unit} 或 {field,op,other}。percent 的 80% 输入 80。check 和 submit 依次使用计划 ref。drill 使用结果 ref、goal（临时目标为 expression 或 temporal）、从 0 开始的行号 row。',
    parameters:{type:'object',additionalProperties:false,required:['action'],properties:{
      action:{enum:['answer','discover','plan','check','submit','drill','decide','summarize'],type:'string'},domain:{type:'string'},
      reconsider:{type:'boolean'},intent:{type:'string'},followup:{type:'string'},scope:{type:'string',enum:['once','session','personal','project','organization']},
      cells:{type:'array',items:{type:'object'}},
      temporal:{type:'object'},
      expression:{type:'object',additionalProperties:false,required:['population','match'],properties:{
        population:{type:'array',items:{type:'string'},minItems:1,maxItems:16},where:{type:'object'},match:{type:'object'}}},
      goals:{type:'array',items:{type:'string'}},ref:{type:'string'},goal:{type:'string'},row:{type:'integer',minimum:0}}},
    output:{schema:{type:'object'},render:(_args:never,value:unknown)=>[{type:'text',text:JSON.stringify(value)}]},
    async execute(args:unknown,exec:ToolExec){
      exec.signal?.throwIfAborted();
      const session=exec.agent?.session;
      const active=session&&delivery.get(session);
      if(session&&refresh)await refresh(session);
      exec.signal?.throwIfAborted();
      const connection=session&&lookup(session);
      if(!connection||!session||!exec.agent||session!==exec.agent.session)throw Error('DOMAIN_UNAUTHORIZED');
      args=structuredClone(args);
      const action=(args as {action?:string})?.action;
      const turn=delivery.get(session);
      if(active!==turn)throw Error('STALE_DELIVERY');
      const stages=turn?.timing?.stages;
      const record=(key:string,start:number)=>{
        if(stages)stages[key]=Math.round((performance.now()-start)*100)/100;
      };
      if(turn&&!turn.allow((args??{}) as object))return {status:'Blocked',code:'DELIVERY_SCOPE'};
      async function approve(reason:string){
        const authorize=async(signal?:AbortSignal)=>{
          const start=performance.now();
          try{
            const permission=await ctx.get('approval')?.request({agent:exec.agent!,toolName:'dari_domain',
              callId:exec.callId,reason,signal});
            if(permission!=='allowed-once')throw Error('APPROVAL_REQUIRED');
          }finally{record(action==='drill'?'detailApproval':'tableApproval',start)}
        };
        const confirm=action==='answer'&&turn?.timing?.confirm;
        if(confirm){
          // Both gates belong to this checked plan. Cancel the sibling on
          // failure and recheck release and session only after both pass.
          const stop=new AbortController();
          const signal=exec.signal?AbortSignal.any([stop.signal,exec.signal]):stop.signal;
          const start=performance.now();
          try{
            signal.throwIfAborted();
            const aborted=new Promise<never>((_,reject)=>{
              signal.addEventListener('abort',()=>reject(signal.reason),{once:true});
            });
            await Promise.race([Promise.all([confirm(signal),authorize(signal)]),aborted]);
            signal.throwIfAborted();
          }finally{stop.abort();record('gates',turn?.timing?.modelStart??start)}
        }else await authorize(exec.signal);
        exec.signal?.throwIfAborted();
        if(refresh)await refresh(session!);
        exec.signal?.throwIfAborted();
        if(session!==exec.agent?.session||connection!==lookup(session!))throw Error('DOMAIN_UNAUTHORIZED');
      }
      if(action==='answer'){
        if(Object.keys(args as object).length!==1)return {status:'Blocked',code:'INVALID_INPUT'};
        if(turn?.timing?.dispatchStart!==undefined)record('dispatch',turn.timing.dispatchStart);
        let prepared;
        const start=performance.now();
        try{prepared=connection.prepareAnswer(session)}
        catch(error){return failure(error)}
        finally{record('prepare',start)}
        if(turn&&prepared.status==='NeedsDecision')return turn.clarify(prepared.question);
        if(prepared.status!=='Ready')return prepared;
        try{
          await approve('读取已检查的域统计结果并核验可见行摘要，不读取成员明细');
          try{
            if(turn!==delivery.get(session)||turn&&!turn.allow(args as object))throw Error('STALE_DELIVERY');
            const read=performance.now();
            const answer=prepared.finish();
            record('read',read);
            if(turn)return turn.show(answer);
            const {summaryRows,...legacy}=answer;
            return legacy;
          }catch(error){return failure(error)}
        }finally{prepared.discard()}
      }
      const choice=action==='decide'?structuredClone(args) as {ref:string;goal:string;scope?:Parameters<DomainSession['review']>[2]}:undefined;
      if(choice&&Object.keys(choice).some(k=>!['action','ref','goal','scope'].includes(k)))throw Error('INVALID_DECISION');
      if(choice&&connection.inspectRequest(session))return {status:'Blocked',code:'INTENT_REQUIRED'};
      const review=choice&&connection.review(choice.ref,choice.goal,choice.scope);
      const scopes={once:'仅本次',session:'当前会话',personal:'保存为个人偏好',project:'保存为项目策略',organization:'保存为组织策略'};
      const prompt=review&&[review.question,...review.decision.options.map(o=>o.label+' · '+o.effect),
        '生效范围为'+scopes[review.scope]+' ('+review.scope+')','本次确认只选择口径，读取数据将单独申请。'].join('\n');
      if(choice||action==='submit'||action==='drill'||action==='summarize'){
        await approve((turn&&action==='drill'?turn.label((args as {row:number}).row):prompt)??(action==='summarize'?'核对结果原始行':action==='submit'?'读取已检查的域统计结果':'读取选中行的参与成员'));
      }
      try{
        if(choice&&connection.inspectRequest(session))throw Error('STALE_INTENT');
        if(turn!==delivery.get(session)||turn&&!turn.allow(args as object))throw Error('STALE_DELIVERY');
        const read=performance.now();
        const result=choice?connection.confirm(choice.ref,choice.goal,choice.scope):connection.invoke(args,session);
        if(turn&&action==='drill')record('detailRead',read);
        if(turn&&action==='drill'&&'members' in result)return turn.detail((args as {row:number}).row,result.members);
        // Keep the full proof in the session. Send the checked binding once,
        // then identify the same proof on subsequent tool calls.
        let wire:unknown=result;
        if('receipt' in result&&result.receipt&&'contract' in result.receipt&&result.receipt.contract){
          const {receipt,...rest}=result;
          const {contract,plan,counts}=receipt as Record<string,unknown>;
          const {operators,...visible}=rest as Record<string,unknown>;
          wire={...visible,receipt:{plan,...(action==='plan'&&{contract}),...(action==='submit'&&{counts})}};
        }
        // DSH only accepts lossless JSON. Omit absent optional properties,
        // never silently turn invalid numeric evidence or array slots into null.
        return JSON.parse(JSON.stringify(wire,function(_key,value){
          if(typeof value==='number'&&!Number.isFinite(value)||value===undefined&&Array.isArray(this))
            throw Error('INVALID_RESULT');
          return value;
        }));
      }
      catch(error){return failure(error)}
      function failure(error:unknown){
        const code=error instanceof Error&&/^[A-Z_]+$/.test(error.message)?error.message:'DOMAIN_FAILED';
        return {error:code,repair:'重新 discover，核对授权域、目标和计划引用。'};
      }
    }
  };
  const dispose=ctx.tools.register(tool);
  if(typeof dispose==='function')ctx.effect(()=>dispose);
  return {begin:delivery.begin};
}
