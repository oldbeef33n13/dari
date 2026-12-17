import {proveQuery,type QueryContract} from './semantic-proof.ts';
import {matchesMetrics,metricSchema} from './metric-discovery.ts';
import {proposalSchema} from './assisted-count.ts';
import type {IntentProvider} from './intent-integrity.ts';
import {availableParallelism} from 'node:os';
import {randomUUID} from 'node:crypto';
import {bindCapability} from './capability-receipt.ts';
import {ExecutionPool} from './execution-pool.ts';
import {createObjectContext} from './object-context.ts';
import {answerDelivery} from './answer-delivery.ts';
import {PluginWorker} from './plugin-worker.ts';
import {readDariSource} from './source-file.ts';
import {spawn,type ChildProcessWithoutNullStreams} from 'node:child_process';
import {createInterface} from 'node:readline';
import {fileURLToPath,pathToFileURL} from 'node:url';
import type {PluginConfig} from './config.ts';
import type {Knowledge} from './knowledge.ts';
import type {AttachmentsService,ToolDefinition,ToolExec} from './host.ts';
import type {TimeContext} from './time-context.ts';
import {loadUqlExecutorFactory} from './uql-executor.ts';
import {resolveDialect} from './dialect.ts';
import {renderDiagnostics,type AnswerChart,type LineChartData,type CategoryFilter,type CheckedInteraction} from '@local/dari-core';
import {describeInteractions,columnPolicies} from './interaction-manifest.ts';
import {compileInteractions,pageInputs,type InteractionIR,type PageProof} from './interaction-ir.ts';
import type {TableOptions} from './table-page.ts';
import {guidance,type NativeRoute} from './native-route.ts';
import {deviceActions,snapshot,workspaceRevision} from './device-actions.ts';
import {validateRanking,type Ranking} from './ranked-metrics.ts';
import type {ContributorPlan,GroupRow} from './grouped.ts';
import {contributorActions} from './contributor-actions.ts';
import {relatedActions} from './related-results.ts';
import type {RelatedPlan} from './related-queries.ts';
import type {DevicePlan,DeviceSelection,DevicePage} from './device-query.ts';
import type {Address as ProfileSelection,NavDetail} from './navigation-types.ts';
import {profileTitle} from './entity-catalog.ts';
import type {TableProfiles} from './table-profiles.ts';
import type {SiteAlarmAddress} from './site-alarm-drill.ts';
import type {TablePlan,TablePage,TableBlock} from './table-page.ts';
import {bindRange,viewActions,type DateRange,type Rebind} from './view-actions.ts';

import type {TrendPlan,TrendSelection} from './trend-query.ts';
import {trendHandler} from './trend-views.ts';

type Plan=DevicePlan&{range?:DateRange;sourceAt?:number;trend?:TrendPlan};
type ChartBlock={chart:AnswerChart;plan?:Plan;breakdown?:{labels:string[];groups:SiteAlarmAddress[];declarationAt?:number}};
function chartsOf(result:{chartBlocks?:ChartBlock[];interactionChart?:AnswerChart;lineAction?:Plan}):ChartBlock[]{
 return result.chartBlocks??(result.interactionChart?[{chart:result.interactionChart,plan:result.lineAction}]:[]);
}


export function createDariTools(options:{nativeRoute?:NativeRoute;intentProvider?:IntentProvider;config:PluginConfig['dari'];knowledge:Knowledge;timeContext:TimeContext;attachments?:()=>AttachmentsService|undefined;drillEnabled?:(exec:ToolExec)=>boolean}){
 const actions=deviceActions(session=>options.knowledge.ensureWorkspace({agent:{session}}));
 const views=viewActions(session=>options.knowledge.ensureWorkspace({agent:{session}}));
 const workers=new Map<string,{child:ChildProcessWithoutNullStreams;request:(value:unknown)=>Promise<any>}>();
 const contexts=new Map<string,{now:string;epochMillis:number}>();
 const reserve=answerDelivery();
 const issuedCards=new WeakMap<object,string>();
 let closed=false;
 const c=options.config??{};
 const postgresEnv=c.postgresEnv;
 const dialect=resolveDialect({dialect:c.dialect,postgres:!!postgresEnv});
 const remote={postgresEnv,dialect,uqlExecutor:c.uqlExecutor};
 // UQL 与 PostgreSQL 远端不需要本地数据文件；SQLite 远端由 service 以 --database 打开。
 const needsDataFile=!postgresEnv&&dialect!=='Uql';
 function worker(database:string,model:string){
  const workerKey=JSON.stringify([database,model,options.config]);
  let w=workers.get(workerKey);if(w)return w;
  if(closed)throw Error('DARI tools disposed');
  // 默认把宿主插件自身作为 service 入口：同一个 bundle 用 DARI_SERVICE 区分角色。
  const self=fileURLToPath(new URL('./index.mjs',import.meta.url));
  const service=c.service??self;
  if(postgresEnv&&!process.env[postgresEnv])throw Error('Missing PostgreSQL connection environment variable '+postgresEnv);
  const argsDatabase=needsDataFile?['--database',database]:[];
  const settings=JSON.stringify({model,...remote});
  const args=c.service
   ?[service,'--integration',c.integration??self,'--options',settings,...argsDatabase]
   :[service,'--options',settings,...argsDatabase];
  const env=c.service?process.env:{...process.env,DARI_SERVICE:'1'};
  const child=spawn(process.execPath,args,{stdio:['pipe','pipe','pipe'],detached:true,env});
  let stderr='',sequence=0;const pending=new Map<number,{resolve:(v:any)=>void;reject:(e:Error)=>void;timer:ReturnType<typeof setTimeout>}>();
  const stop=()=>{if(child.pid)try{process.kill(-child.pid,'SIGTERM');}catch(e){if((e as NodeJS.ErrnoException).code!=='ESRCH')throw e;}};
  const fail=(error:Error)=>{for(const p of pending.values()){clearTimeout(p.timer);p.reject(error);}pending.clear();workers.delete(workerKey);};
  child.stderr.on('data',chunk=>{stderr=(stderr+chunk).slice(-6000);});
  child.stdin.on('error',fail);child.on('error',fail);child.on('exit',code=>fail(Error('DARI service exited '+code+': '+stderr)));
  createInterface({input:child.stdout}).on('line',line=>{try{const v=JSON.parse(line),p=pending.get(v.id);if(!p)return;pending.delete(v.id);clearTimeout(p.timer);if(v.error)p.reject(Error(v.error));else p.resolve(v.result);}catch(e){fail(e instanceof Error?e:Error(String(e)));stop();}});
  w={child,request:(value:any)=>new Promise((resolve,reject)=>{const id=++sequence;const timer=setTimeout(()=>{fail(Error('DARI request timed out'));stop();},65000);pending.set(id,{resolve,reject,timer});child.stdin.write(JSON.stringify({...value,id})+'\n');})};
  workers.set(workerKey,w);return w;
 }
 const models=new Map<string,PluginWorker>();
 async function modelRequest(entry:ReturnType<Knowledge['ensureWorkspace']>,request:unknown,signal?:AbortSignal){
  if(!entry.settings.model)throw Error('DARI requires a model');
  if(dialect==='Uql'){
   if(!c.uqlExecutor)throw Error('UQL dialect requires a UQL executor');
   await loadUqlExecutorFactory(c.uqlExecutor);
  }
  if(options.config?.service)return worker(entry.settings.dataFile??'',entry.settings.model).request(request);
  signal?.throwIfAborted();
  if(closed)throw Error('DARI tools disposed');
  const key=JSON.stringify([entry.modelHash,dialect]);
  let model=models.get(key);
  if(!model){
   if(models.size>=2){
    const idle=[...models.values()].find(candidate=>candidate.idle);
    if(!idle)throw Error('DARI model workers are busy');
    idle.close();
   }
   model=new PluginWorker(entry.settings.model,remote,()=>{
    if(models.get(key)===model)models.delete(key);
   });
  }
  models.delete(key);
  models.set(key,model);
  return model.request(request,signal);
 }
 const maxConcurrentExecutions=options.config?.maxConcurrentExecutions??
  (postgresEnv?8:Math.min(4,availableParallelism()));
 if(!Number.isSafeInteger(maxConcurrentExecutions)||maxConcurrentExecutions<1||maxConcurrentExecutions>100)
  throw Error('DARI maxConcurrentExecutions must be between 1 and 100');
 const execution=new ExecutionPool(maxConcurrentExecutions,
  onClose=>new PluginWorker('',remote,onClose,true));
 const objects=dialect==='Sqlite'&&!c.service&&!c.integration?createObjectContext(options.knowledge,execution):undefined;
 const submitQueues=new Map<string,Promise<unknown>>();
 let pendingSubmits=0;
 function submit(env:ReturnType<typeof environment>,request:{source:string;method:string;context:unknown;clientTimeZoneStatus:unknown;enableDrill?:boolean;selection?:DeviceSelection;profile?:ProfileSelection;table?:TablePlan;page?:number;rebind?:Rebind;trend?:TrendSelection},signal?:AbortSignal,beforeExecute?:()=>void){
  if(options.config?.service)return worker(env.entry.settings.dataFile??'',env.entry.settings.model).request(request);
  signal?.throwIfAborted();
  if(closed||pendingSubmits>=maxConcurrentExecutions+32)throw Error('DARI submit queue is unavailable');
  pendingSubmits++;
  const previous=submitQueues.get(env.key);
  const task=(previous?.catch(()=>{})??Promise.resolve()).then(async()=>{
   signal?.throwIfAborted();
   const proofs=await modelRequest(env.entry,{method:'prepare',meanDetail:request.method==='meanDetail',source:request.source,context:request.context,clientTimeZoneStatus:request.clientTimeZoneStatus,contextPhase:'submit',enableDrill:request.enableDrill,trend:request.trend,selection:request.selection,profile:request.profile,table:request.table,page:request.page},signal);
   signal?.throwIfAborted();
   if(closed)throw Error('DARI tools disposed');
   beforeExecute?.();
   return execution.request({...request,proofs,model:env.entry.settings.model,database:needsDataFile?env.entry.settings.dataFile:undefined},signal);
  }).finally(()=>{
   pendingSubmits--;
   if(submitQueues.get(env.key)===task)submitQueues.delete(env.key);
  });
  submitQueues.set(env.key,task);
  return task;
 }
 const output={schema:{type:'object',additionalProperties:true},render:(_args:unknown,value:any)=>[{type:'text',text:value.text}]};
 const source=(root:string,raw:unknown)=>readDariSource(root,raw,'DARI').text;
 function environment(exec:ToolExec, cacheSnapshot=true){
  exec.signal?.throwIfAborted();const entry=options.knowledge.ensureWorkspace(exec);
  const session=exec.agent?.session;if(!session?.id)throw Error('DARI requires a session');
  const key=JSON.stringify([entry.root,session.id]);
  let context=contexts.get(key);
  if(!context){const epochMillis=Date.now();context={epochMillis,now:new Date(epochMillis).toISOString()};if(cacheSnapshot){if(contexts.size>=128)contexts.delete(contexts.keys().next().value!);contexts.set(key,context);}}
  const zone=options.timeContext.zones.get(session);
  return {entry,key,context:{...context,timeZone:zone?.kind==='resolved'?zone.timeZone:null},clientTimeZoneStatus:zone?.kind??'missing'};
 }
 const drafts=new WeakMap<object,{ref:string;source:string;stamp:string;expires:number;checked:boolean;contributors?:ContributorPlan;required:string[];ranking?:Ranking;related?:RelatedPlan;replay:(exec:ToolExec)=>void}>();
 const canPlan=!!objects&&!c.uqlExecutor;
 const canDrill=(exec:ToolExec)=>!c.service&&dialect==='Sqlite'&&exec.agent&&
  'inject' in exec.agent&&typeof exec.agent.inject==='function'&&options.drillEnabled?.(exec);
 function route(exec:ToolExec,incoming?:import('./host.ts').EventData){
  const session=exec.agent?.session;
  if(!session||!canPlan||!options.nativeRoute||c.postgresEnv)return;
  const entry=options.knowledge.ensureWorkspace(exec);
  const {settings}=entry;
  if(settings.requireRunApproval)return;
  const stamp=options.nativeRoute.plans?.has(session.id)?workspaceRevision(entry):undefined;
  const resolveRoute=(current:typeof session)=>{
   const matched=options.nativeRoute!(current,settings.domain,stamp);
   // A continuation may belong to a verified contract without a native frame.
   if(matched?.kind==='confirm'&&matched.missingContext&&
      options.intentProvider?.(current,settings.domain,settings.requestContract,settings.intentRevision,stamp)?.verify)return;
   if(!incoming&&matched?.kind==='manual'&&requirement(exec))return;
   return matched;
  };
  if(!incoming)return resolveRoute(session);
  const seq=session.seq??session.snapshotEvents().length;
  const pending={seq,type:'user/message',data:incoming};
  return resolveRoute({...session,id:session.id,seq:seq+1,
    eventAt:i=>i===seq?pending:session.eventAt?.(i)??session.snapshotEvents()[i],
    snapshotEvents:()=>[...session.snapshotEvents(),pending],append:()=>{throw Error('READ_ONLY');}
  });
 }
 function requirement(exec:ToolExec){
  const session=exec.agent?.session;
  if(session&&canPlan){
   const entry=options.knowledge.ensureWorkspace(exec);
   const {domain,requestContract,intentRevision}=entry.settings;
   return options.intentProvider?.(session,domain,requestContract,intentRevision,options.nativeRoute?.plans?.has(session.id)?workspaceRevision(entry):undefined);
  }
 }
 const issued=Symbol('native');
 async function capability(exec:ToolExec,goal?:Record<string,string|number>,required:string[]=[],additions?:unknown[],directory?:"choices",issuer?:symbol){
  const {entry}=environment(exec,false);
  const session=exec.agent!.session!;
  const stamp=snapshot(entry);
  if(!canPlan||!stamp)throw Error('当前工作区不支持能力规划');
  const bound=route(exec);
  if(issuer!==issued&&bound&&(goal||bound.kind!=='manual'))return {status:'Blocked',code:'INTENT_ROUTE',instruction:guidance(bound)};
  const original=requirement(exec);
  const rules=entry.settings.businessPolicies;
  if(additions&&rules!==undefined&&!Array.isArray(rules))return {status:'Blocked',code:'INVALID_CATALOG'};
  const businessPolicies=additions?[...(Array.isArray(rules)?rules:[]),...additions]:rules;
  const ranking=issuer===issued&&bound?.kind==='plan'?bound.ranking:undefined;
  const result=await modelRequest(entry,{method:'capability',goal,ranking,...(directory&&!goal&&!businessPolicies&&{directory}),onlinePolicy:entry.settings.onlinePolicy,businessPolicies},exec.signal);
  exec.signal?.throwIfAborted();
  if(snapshot(options.knowledge.ensureWorkspace(exec))!==stamp)throw Error('工作区已变化，请重新发现');
  if(!goal||result.status!=='Proven')return result;
  const ref=randomUUID();
  const contributors:ContributorPlan|undefined=result.contributors;
  if(required.length&&(!canDrill(exec)||
     !required.every(metric=>contributors?.actions.some(a=>a.metric===metric))))
   return {status:'Blocked',code:'DRILL_UNAVAILABLE'};
  const checked=result.evidence.find((e:{kind:string})=>e.kind==='Checked')?.keys;
  if(original?.key!==requirement(exec)?.key)return {status:'Blocked',code:'STALE_INTENT'};
  const issues=original?.verify?.(result.plan,checked,result.columns,required);
  if(original?.question||issues?.length)return {status:'Blocked',code:'INTENT_MISMATCH',issues};
  if(ranking)validateRanking(ranking,checked,result.columns);
  const execution={source:result.source,contributors,required,related:result.related,...(ranking&&{ranking})};
  let binding:ReturnType<typeof bindCapability>;
  try{
   binding=bindCapability({plan:result.plan,contract:result.contract,related:result.related,checked,
     actions:contributors?.actions.map(a=>a.metric)??[]},execution);
  }catch{return {status:'Blocked',code:'CAPABILITY_MISMATCH'};}
  drafts.set(session,{ref,stamp,...execution,expires:Date.now()+10*60_000,checked:false,replay(current){
   if(original?.key!==requirement(current)?.key)throw Error('STALE_INTENT：用户需求已变化，请重新规划。');
   binding.replay();
  }});
  return {status:'Proven',plan_ref:ref,plan:result.plan,checked,
   capability:{...binding.receipt,sessionDrill:!!contributors?.actions.length&&!!canDrill(exec)},
   drillCandidates:contributors?.actions.map(({metric,set,label})=>({metric,set,label}))??[]};
 }
 function draft(exec:ToolExec,ref:string,submit:boolean){
  const session=exec.agent?.session;
  const item=session&&drafts.get(session);
  let current;
  try{current=snapshot(options.knowledge.ensureWorkspace(exec));}catch{current=undefined;}
  if(!item||ref!==item.ref||item.expires<=Date.now()||item.stamp!==current)
   throw Error('STALE_PLAN：请用 dari_capability 重新发现、规划并检查，保留原口径。');
  if(submit&&!item.checked)throw Error('CHECK_REQUIRED：先用同一 plan_ref 调用 dari_check。');
  item.replay(exec);
  return item;
 }
 const pathUsage='Pass the path of an existing .dari file inside the workspace in src_path. Relative and absolute paths are accepted. Example: { "src_path": "/path/of/source.dari" }.';
 const pathParameters={type:'object' as const,properties:{src_path:{type:'string' as const,description:pathUsage}},required:['src_path'],additionalProperties:false};
 const analysisParameters=canPlan?{type:'object',properties:{...pathParameters.properties,
  plan_ref:{type:'string',description:'Current session reference issued by dari_capability. Check before submit.'}},additionalProperties:false}:pathParameters;
 // Private argument identity cannot be minted by a JSON tool invocation.
 const corrected=new WeakMap<object,string>();
 const trusted=new WeakMap<object,{delivery?:string;direct?:boolean;source?:string;rollup?:import('./distribution.ts').Rollup;contract?:QueryContract;verify:()=>void}>();
 const tools:ToolDefinition[]=[...(['check','resolve'] as const).map(method=>({
  name:'dari_'+(method==='resolve'?'submit':method),description:pathUsage+(canPlan?' Or pass only plan_ref from dari_capability.':'')+' '+(method==='check'?'Check the complete .dari file without reading business rows. Uses external model type proof for query_remote! and internal proof for tree!. 限定结果行数用 order_by 后接 top(N)，交互表也只包含这 N 行。truncate(N) 仅限制文字预览，交互表仍允许浏览全量。':'Check and execute a .dari file, publish its artifacts and deliver the unique Answer as a visible conversation message. 成功即完成本次交付，空结果同样有效。Do not repeat the delivered Answer. The tool receipt includes displayed chart/table/value data for analysis. If delivery is unavailable, forward the returned Answer verbatim; add observations separately.'),
  parameters:analysisParameters,output,
  async execute(args:{src_path?:string;plan_ref?:string},exec:ToolExec){
   const internal=trusted.get(args);
   if(!internal&&(Object.keys(args).length!==1||!(typeof args.src_path==='string'||canPlan&&typeof args.plan_ref==='string')))
    throw Error(canPlan?'Only src_path or plan_ref is accepted. Pass exactly one.':'Only src_path is accepted.');
   exec.signal?.throwIfAborted();
   const item=args.plan_ref===undefined?undefined:draft(exec,args.plan_ref,method==='resolve');
   const first=internal?undefined:route(exec);
   const native=first?.kind==='manual'&&!first.nativeMiss&&(first.proposal||first.proofRequired)?first:undefined;
   const revision=()=>workspaceRevision(options.knowledge.ensureWorkspace(exec));
   const stampAtStart=native&&revision();
   const verifyRequest=()=>{
    if(internal){internal.verify();item?.replay(exec);return;}
    const bound=route(exec);
    if(bound&&(item||bound.kind!=='manual'))throw Error('INTENT_ROUTE '+
      (bound.kind==='confirm'?'AMBIGUOUS ':'')+guidance(bound));
    if(native&&(bound?.kind!=='manual'||native.key!==bound.key||native.request!==bound.request||
        native.proposal?.contract?.reference!==bound.proposal?.contract?.reference||stampAtStart!==revision()))
      throw Error('STALE_INTENT');
    if(item)item.replay(exec);
    else if(requirement(exec))throw Error('INTENT_REQUIRED：请使用符合当前要求的 plan_ref。');
   };
   verifyRequest();
   if(item?.required.length&&!canDrill(exec))
    throw Error('DRILL_UNAVAILABLE 当前会话不能提供所需下钻。');
   let evidence='';
   const checkedSource=(root:string)=>{
     const actual=internal?.source??item?.source??source(root,args.src_path!);
     if(native||internal?.source!==undefined){
       const contract=internal?.contract??native?.proposal?.contract;
       const proof=proveQuery(contract,actual);
       if(proof.status!=='PROVEN')throw Error('SEMANTIC_'+proof.status+' '+proof.reason+
         (proof.status==='MISMATCH'?'。请按原文修正，不得放宽过滤。':''));
       if(native&&!stampAtStart)throw Error('STALE_INTENT');
       evidence='\nSemantic PROVEN '+proof.fingerprint;
     }
     return actual;
   };
   if(method==='check'){
    const env=environment(exec,false);
    const result=await modelRequest(env.entry,{method,source:checkedSource(env.entry.root),context:env.context,clientTimeZoneStatus:env.clientTimeZoneStatus,
     preflight:!item&&!c.service&&dialect==='Sqlite'&&!!options.drillEnabled},exec.signal);
    exec.signal?.throwIfAborted();
    if(native||internal)verifyRequest();
    if(item){
     draft(exec,item.ref,false).checked=true;
     result.preflight='站点汇总在执行时逐页核验。表格最多预览 110 行，超出时另附全部站点 JSON。';
     if(item.contributors)result.preflight+=' 候选下钻（以交付回执为准）'+item.contributors.actions.map(a=>a.label).join('、');
    }
    return {text:'Succeed\n-------\n'+result.types.map((t:any)=>'- '+t.name+': '+t.type+(typeof t.maxRows==='number'?'（静态上界 '+t.maxRows+' 行）':'')).join('\n')+(result.warnings?'\n\n'+result.warnings:'')+(result.preflight?'\n\n'+result.preflight:'')+evidence};
   }
   const env=environment(exec);
   if(!env.entry.settings.dataFile&&needsDataFile)throw Error('DARI requires the workspace dataFile');
   if(env.entry.settings.requireRunApproval)throw Error('DARI execution is unavailable when requireRunApproval is enabled');
   const stamp=options.drillEnabled&&!c.service&&dialect==='Sqlite'?snapshot(env.entry):undefined;
   const request={method,...(item?{grouped:true,related:item.related,ranking:item.ranking}:{}),rollup:internal?.rollup,tableStatistics:true,source:checkedSource(env.entry.root),locale:c.locale,context:env.context,clientTimeZoneStatus:env.clientTimeZoneStatus,contextContractId:'dari-context/v2',enableDrill:!!stamp,enableTables:true};
   const ticket=reserve(exec.agent!.session,request.source);
   if(ticket?.notice)return {text:ticket.notice};
   try{
   if(item)drafts.delete(exec.agent!.session!);
   const result=await submit(env,request,exec.signal,native||internal?verifyRequest:undefined);
   exec.signal?.throwIfAborted();
   verifyRequest();
   if(item)requirement(exec)?.verifyRows?.(result.groupRows??result.groupPreview);
   if(item&&item.stamp!==snapshot(options.knowledge.ensureWorkspace(exec)))throw Error('STALE_PLAN：数据已变化，请重新规划。');
   if(typeof result.dataDocument!=='string'||typeof result.deliveryId!=='string')throw Error('DARI service must provide deliveryId and dataDocument');
   const links=new Map<string,string>(),fileUrls=new Map<string,string>(),artifacts=result.artifacts as Record<string,string>;
   const publish=async(name:string,content:string)=>{const attachments=options.attachments?.();if(!attachments)throw Error('Attachments service unavailable');const file=await attachments.saveFile({name,data:Buffer.from(content)});const path=attachments.fileHostPath(file);if(!path)throw Error('Attachment has no displayable path');fileUrls.set(name,pathToFileURL(path).href);links.set(name,encodeURI(path).replaceAll('(','%28').replaceAll(')','%29').replaceAll('#','%23').replaceAll('?','%3F'));};
   for(const [name,content]of Object.entries(artifacts))if(name.endsWith('.svg'))await publish(name,content);
   for(const [name,content]of Object.entries(artifacts))if(name.endsWith('.html')){let html=content;for(const [file,url]of links)html=html.replaceAll('src="'+file+'"','src="'+url.replaceAll('&','&amp;').replaceAll('"','&quot;')+'"');await publish(name,html);}
   let answer=result.answer as string;for(const [file,url]of links)answer=answer.replaceAll(']('+file+')',']('+url+')');
   const agent=exec.agent as {inject?:(message:unknown)=>void}|undefined;
   const notices:string[]=result.warnings?[result.warnings]:[];
   if(item?.ranking)answer=item.ranking.note+'\n\n'+answer;
   if(item&&result.groupRows){
    const name=result.deliveryId+'-sites.json';
    await publish(name,JSON.stringify(result.groupRows));
    const note='表格仅为预览，完整站点汇总共 '+result.groupRows.length+' 行，见 JSON 附件。';
    answer+='\n\n'+note+' [全部站点]('+links.get(name)+')';
    notices.push(note);
   }
   verifyRequest();
   if(typeof agent?.inject!=='function')return {text:[...notices,'Answer delivery unavailable; forward the following Markdown verbatim:',answer].join('\n\n')};
   const deliveryId=result.deliveryId;
   await publish(deliveryId+'-data.md',result.dataDocument);
   await publish(deliveryId+'-answer.md',answer);
   const sourceMessage={kind:'push-to-user',label:'dari',href:fileUrls.get(deliveryId+'-answer.md')!};
   const figures=chartsOf(result).slice(0,16);
   const declared=new Set<string>();
   const blocks:(TableBlock&{filters?:CategoryFilter[];entity?:CheckedInteraction[];keys?:string[]})[]=result.tableBlocks??(result.tableAction?[{
    ordinal:1,total:result.tableAction.total,original:result.tableAction.original,plan:result.tableAction
   }]:[]);
   const drills=new Map<string,ReturnType<typeof actions.register>>();
   let requiredVerified=!item?.required.length;
   if(figures.length||blocks.length){
    const extraActions:string[]=[];
    try{
     const name=deliveryId+'-interaction.json';
     const session=exec.agent!.session;
     const enabled=!!(stamp&&(item?.contributors||figures.some(block=>block.plan||block.breakdown)||blocks.some(block=>block.plan||block.profiles))&&options.drillEnabled?.(exec));
     if(item?.contributors&&!enabled)notices.push('当前会话无法打开贡献设备或端口，已保留站点汇总。');
     // Derive child tickets only on a successful read, scoped to the original
     // table or chart. The identity, kind and relation never cross the wire.
     let publishing=true;
     function registerProfile(chartId:string,profile:ProfileSelection,sourceAlarm?:ProfileSelection):string{
      if(!stamp||!enabled)throw Error('Profiles unavailable');
      const actionId=views.register({session,stamp,deliveryId,chartId},'profile',async(_,s)=>{
       const {title,fields,note,links=[]}:NavDetail=await submit(env,{...request,method:'profile',profile},s);
       s.throwIfAborted();
       if(links.length>128)throw Error('Too many related actions');
       return {title,fields:fields.map(({label,value})=>({label,value})),...(note&&{note}),
        ...(links.length&&{links:links.map(({label,group,target,fieldIndex})=>({
         label,...(group&&{group}),...(fieldIndex!==undefined&&{fieldIndex}),
         profileId:registerProfile(chartId,target,profile.domain==='alarm'&&target.domain==='device'?profile:undefined)
        }))})};
      },objects?()=>objects.opening(session,stamp,profile,sourceAlarm):undefined);
      if(publishing)extraActions.push(actionId);
      return actionId;
     }
     async function bindChart(data:LineChartData&{id:string},imageHref:string,input:Plan|undefined,signal?:AbortSignal,previous?:string):Promise<Record<string,unknown>>{
      const {id,title,unit}=data;
      const rows=data.rows.map(({category,series,value},i)=>({category,series,value,...input?.evidence?.[i]}));
      const base={id,imageHref,title,unit,rows,...(data.colors&&{colors:data.colors})};
      if(!enabled||!stamp||!input)return base;
      const identity={session,stamp,deliveryId,chartId:id};
      const {range,sourceAt,trend,...device}=input;
      const {targets,points,binding,axes,metric,parameters,domain}=device;
      const point=points.find(p=>p!==null);
      const approved:DevicePlan['targets']=[];
      if(point)for(const target of targets){
       const selection={binding,axes,metric,parameters,point,target,domain,view:device.view};
       try{
        if(await modelRequest(env.entry,{method:'checkDrill',source:request.source,selection},signal))approved.push(target);
       }catch{signal?.throwIfAborted();}
      }
      async function loadDetail(selection:DeviceSelection,signal:AbortSignal):Promise<DevicePage>{
        const page:DevicePage=await submit(env,{...request,method:'devices',selection},signal);
        // Pagination carries the original checked selection only on the host.
        // A client can redeem a cursor, never change the tenant or query offset.
        const cursor=(next:DeviceSelection)=>views.register(identity,'children',(_,s)=>loadDetail(next,s));
        const navigation={
         ...(page.page!==undefined&&{page:page.page}),
         ...(page.internalNext&&{nextId:cursor(page.internalNext)}),
         ...(page.internalPrevious&&{previousId:cursor(page.internalPrevious)})
        };
        if('sites' in page){
         const sites=page.sites.map((row,i)=>{
          const child=page.internalSelections?.[i];
          if(child)return {...row,childrenId:views.register(identity,'children',(_,s)=>loadDetail(child,s))};
          const tenant=page.internalTenants?.[i];
          return tenant?{...row,profileId:registerProfile(id,{domain:'site',tenant,id:row.id})}:row;
         });
         return {sites,truncated:page.truncated,...navigation};
        }
        const devices=page.devices.map((row,i)=>{
         const tenant=page.internalTenants?.[i];
         if(!tenant||!domain)return row;
         return {...row,profileId:registerProfile(id,{domain,tenant,id:row.id})};
        });
        return {devices,truncated:page.truncated,...navigation};
      }
      const registered=approved.length?actions.register({...identity,root:env.entry.root,plan:{...device,targets:approved},run:loadDetail}):[];
      if(registered.length&&device.declarationAt!==undefined)declared.add(id);
      if(!previous)drills.set(id,registered);
      const controls=registered.length>1?{drills:registered.map((item,i)=>
       i===0&&device.preferred?{...item,preferred:true}:item)}:registered.length?{drill:registered[0]}:{};
      const domainNames:Record<string,string>={storage:'存储设备',network:'网络设备',server:'服务器',pon:'PON 网元'};
      const metricLabel=(axes.series?'':domainNames[domain??'network']??'设备')+(metric==='cpu'?'CPU 使用率':'内存使用率');
      const info={...base,...controls,metricLabel,seriesLabel:input.seriesLabel,...(device.path&&registered.length?{path:true}:{})};
      if(!range)return info;
      const actionId=previous??views.register(identity,'view',async(req,signal)=>{
       if(req.action!=='view')throw Error('Invalid date action');
       const next=await submit(env,{...request,rebind:bindRange(range,req)},signal);
       // A sibling may use the same query with a different metric, title, or action.
       const block=chartsOf(next).find(item=>item.chart.id===id);
       const updated=block?.plan;
       const graph=block?.chart;
       if(!updated?.range||updated.sourceAt!==sourceAt||updated.binding!==binding||updated.metric!==metric||updated.domain!==domain||
          updated.range.from!==req.from||updated.range.to!==req.to||updated.range.zone!==range.zone||
          graph?.id!==id||graph.kind==='figure'||graph.unit!==unit||!graph.rows.length)throw Error('Incomplete date result');
       // A single line has at most one row per day. A grouped result that hit its
       // hard cap may be missing groups on its last day. Allow the original preview.
       if(axes.series&&graph.rows.length>=range.limit&&(req.from!==range.from||req.to!==range.to))
        throw Error('Date result may be truncated');
       return {chart:await bindChart(graph,imageHref,updated,signal,req.actionId)};
      });
      if(!previous)extraActions.push(actionId);
      return {...info,range:{actionId,from:range.from,to:range.to,zone:range.zone,limit:range.limit}};
     }
     const charts:Record<string,unknown>[]=[];
     for(const {chart,plan,breakdown} of figures){
      const {id,title}=chart;
      const imageHref=links.get(id+'.svg');
      if(!imageHref||!/^chart_[1-9]\d*$/.test(id)||figures.filter(block=>block.chart.id===id).length!==1)continue;
      if(chart.kind==='figure'){
       const history=enabled&&chart.figure.type==='BarChart'&&breakdown?.groups.length&&snapshot(env.entry)===stamp?{
        labels:breakdown.labels,counts:breakdown.groups.map(g=>g.count),
        ids:breakdown.groups.map(g=>registerProfile(id,g))
       }:undefined;
       if(history&&breakdown?.declarationAt!==undefined)declared.add(id);
       charts.push({id,title,imageHref,kind:'figure',figure:chart.figure,...(history&&{breakdown:history})});
       continue;
      }
      try{
       charts.push(await bindChart(chart,imageHref,plan,exec.signal));
      }catch{
       for(const drill of drills.get(id)??[])actions.forget(drill.actionId);
       drills.delete(id);
       exec.signal?.throwIfAborted();
       // Keep this line usable even if its optional remote action could not be prepared.
       charts.push(await bindChart(chart,imageHref,undefined,exec.signal));
      }
     }
     // Group only two complementary, individually verified day views. Keep
     // the old range tickets intact for clients without the trend runtime.
     if(enabled&&stamp){
      const grouped=new Map<string,Parameters<typeof trendHandler>[0]>();
      for(const {chart:data,plan} of figures){
       if(data.kind==='figure'||!plan?.trend||!plan.range)continue;
       const entry=charts.find(c=>c.id===data.id);
       const dateAction=(entry?.range as {actionId?:string})?.actionId;
       if(!dateAction||typeof entry?.imageHref!=='string'||(!entry.drill&&!entry.drills))continue;
       const group=grouped.get(plan.binding)??[];
       const {trend,range,sourceAt,...device}=plan;
       group.push({data,imageHref:entry.imageHref,trend,plan:device,dateAction});
       grouped.set(plan.binding,group);
      }
      for(const pair of grouped.values()){
       const run=trendHandler(pair,(trend,signal)=>submit(env,{...request,method:'trend',trend},signal),bindChart);
       if(!run)continue;
       for(const [i,{data:{id}}] of pair.entries()){
        const entry=charts.find(c=>c.id===id)!;
        const actionId=views.register({session,stamp,deliveryId,chartId:id},'trend',run);
        extraActions.push(actionId);
        entry.trend={version:1,peer:pair[1-i].data.id,actionId};
       }
      }
     }
     const tables:Record<string,unknown>[]=[];
     const used=new Set<number>();
     const pages=new Map<string,PageProof>();
     let ir:InteractionIR;
     for(const {ordinal,original,total,preview,plan:table,profiles,filters=[],entity=[],keys=[]} of blocks.slice(0,16)){
      if(!ordinal||!Number.isSafeInteger(ordinal)||ordinal<1||ordinal>16||used.has(ordinal)||!original)continue;
      used.add(ordinal);
      const id='table_'+ordinal;
      let policies:ReturnType<typeof columnPolicies>|undefined;
      function bindProfiles({internalEntities:columns=[],internalBreakdown}:TableProfiles,exportOnly=false){
       if(!enabled||!stamp)return {};
       policies??=columnPolicies(entity,columns,keys,notices);
       const result:Record<string,unknown>={};
       const entries=columns.flatMap(({domain,index,ids,kind,kinds})=>{
        const policy=policies!.get(index);
        if(!policy?.enabled)return [];
        if(policy.declared)declared.add(id+'.'+index);
        const {site,tenantInfo,alarms}=policy;
        const flags=domain==='device'?{site,tenantInfo,alarms}:{};
        if(site)result.site=true;
        if(tenantInfo)result.tenantInfo=true;
        if(alarms)result.alarms=true;
        const tickets=new Map<string,string>();
        return [{column:index,type:domain,label:'查看'+profileTitle(domain),ids:ids.map((key,row)=>{
         if(!key||exportOnly)return null;
         const scope=kinds?kinds[row]:kind;
         if(kinds&&!scope)return null;
         const address=JSON.stringify([scope,key]);
         if(!tickets.has(address))tickets.set(address,registerProfile(id,{domain,id:key,...flags,...(scope&&{kind:scope})}));
         return tickets.get(address)!;
        })}];
       });
       if(internalBreakdown&&!exportOnly){
        const {column,groups}=internalBreakdown;
        if(!entries.some(entry=>entry.column===column)){
         if(internalBreakdown.declarationAt!==undefined)declared.add(id+'.'+column);
         entries.push({column,type:'site-alarm-drill',label:c.locale==='en-US'?'View count details':'查看统计明细',
          ids:groups.map(g=>registerProfile(id,g))});
        }
       }
       if(entries.length)result.entities=entries;
       return result;
      }
      // Keep independently authorized detail queries. A failed page lookup must
      // never suppress other tables or widen a grouped or explicitly limited query.
      if(enabled&&stamp&&table){
       try{
        const identity={session,stamp,deliveryId,chartId:id};
        const readPage=async(page:number,signal?:AbortSignal,filter?:TablePlan['filter'],search?:string,options:TableOptions={})=>{
         const {exportOnly,...query}=options;
         const data:TablePage=await submit(env,{...request,method:'page',table:{...table,...query,filter,search,internalProfiles:true},page},signal);
         const {internalEntities,internalDevices,internalProfileColumn,internalAlarms,internalAlarmColumn,internalBreakdown,...visible}=data;
         return data.facet?visible:{...visible,...bindProfiles(data,exportOnly)};
        };
        const first=await readPage(0,exec.signal);
        if(first?.total!==total||snapshot(env.entry)!==stamp)throw Error('Stale table');
        const actionId=views.register(identity,'page',(req,signal)=>{
         if(req.action!=='page')throw Error('Invalid page');
         const {page,search,options,filter}=pageInputs(ir,req);
         return readPage(page,signal,filter,search,options);
        });
        extraActions.push(actionId);
        pages.set(id,{query:table.name,filters});
        tables.push({id,actionId,original,...first,search:true});
        continue;
       }catch{exec.signal?.throwIfAborted();}
      }
      // Snapshot rows are the formatted, visible cells from this exact Answer.
      // They have no action ID, cannot fetch more rows and remain usable on replay.
      if(preview&&preview.rows.length<=total){
       const {headers,rows,locale,localized}=preview;
       const proof=item?.contributors;
       const registerMember=(run:(s:AbortSignal)=>Promise<unknown>)=>{
         const ticket=views.register({session,stamp:stamp!,deliveryId,chartId:id},'profile',(_,s)=>run(s));
         if(publishing)extraActions.push(ticket);
         return ticket;
       };
       const drill=proof&&enabled&&stamp&&ordinal===1&&snapshot(env.entry)===stamp ?
        item?.related?relatedActions(result.relatedMembers,proof.actions,registerMember):
        contributorActions(proof,result.groupPreview,rows,registerMember,(row:GroupRow,set,signal,metric)=>{
         const detail={...request,method:proof.weight?'meanDetail':'contributors',source:proof.detail,enableDrill:false,
          contributors:{row,set,metric,dimension:proof.dimension,domain:proof.domain,union:proof.union,weight:proof.weight,zone:proof.zone,
            reduction:proof.reduction,threshold:proof.threshold,condition:proof.condition}};
         return submit(env,detail,signal);
        }):undefined;
       if(ordinal===1&&item?.required.length){
        if(!enabled||!proof||!stamp||snapshot(env.entry)!==stamp||(item.related?result.relatedMembers:result.groupPreview)?.length!==rows.length)
         throw Error('DRILL_UNAVAILABLE');
        for(const action of proof.actions){
         if(!item.required.includes(action.metric))continue;
         const expected=item.related?result.relatedMembers.filter((row:Record<number,{fields:unknown[]}>)=>row[action.column].fields.length).length:
          result.groupPreview.filter((row:GroupRow)=>row[action.metric]!=null&&
          Number(proof.weight&&action.set!=='hits'?row.valid:row[action.set])>0).length;
         const actual=drill?.find(d=>d.column===action.column)?.ids.filter(Boolean).length??0;
         if(actual!==expected)throw Error('DRILL_UNAVAILABLE');
        }
        requiredVerified=true;
       }
       tables.push({id,original,snapshot:true,page:0,total:rows.length,headers,rows,
        ...(profiles&&stamp&&snapshot(env.entry)===stamp?bindProfiles(profiles):{}),
        ...(drill?.length&&{entities:drill}),
        ...(preview.columns?{columns:preview.columns,typedRows:preview.typedRows}:{}),
        ...(total>rows.length?{matchedTotal:total}:{}),...(locale&&localized?{locale,localized}:{})});
      }
     }
     publishing=false;
     if(!requiredVerified)throw Error('DRILL_UNAVAILABLE');
     if(charts.length||tables.length){
      ir=compileInteractions(charts,tables,declared,pages);
      const {manifest,receipt,reactive,chartLinks,tableLinks}=describeInteractions(ir);
      for(const chart of charts)chart.link=chartLinks.get(String(chart.id));
      for(const table of tables)table.links=tableLinks.get(String(table.id));
      const payload={version:1,deliveryId,manifest,...(reactive.bindings.length?{reactive}:{}),
       ...(charts.length===1?{chart:charts[0]}:charts.length?{charts}:{}),
       ...(!charts.length&&tables.length===1?{table:tables[0]}:tables.length?{tables}:{})};
      await publish(name,JSON.stringify(payload));
      Object.assign(sourceMessage,{interaction:{version:1,deliveryId,href:fileUrls.get(name)!}});
      notices.push(receipt);
     }
    }catch{
     for(const list of drills.values())for(const drill of list)actions.forget(drill.actionId);
     for(const id of extraActions)views.forget(id);
     drills.clear();
     exec.signal?.throwIfAborted();
     // 只有未明确要求下钻的请求可以退回静态交付。
    }
   }
   if(item?.required.length&&!('interaction' in sourceMessage))throw Error('DRILL_UNAVAILABLE 未能生成交互附件。');
   const missing=new Map<number,string>();
   for(const {chart,plan} of figures){
    if(plan?.declarationAt!==undefined&&!drills.get(chart.id)?.length)
     missing.set(plan.declarationAt,plan.binding+'.'+plan.axes.value+' 的下钻未通过模型检查或当前会话无法提供交互，已保留主图');
   }
   for(const [at,message] of missing)
    notices.push(renderDiagnostics(request.source,[{at,stage:'runtime',severity:'warning',message}],'Warnings'));
   verifyRequest();
   const messageId=deliveryId;agent.inject({id:messageId,role:'user',source:sourceMessage,content:[{type:'text',text:'Answer delivered: '+deliveryId}]});
   ticket?.delivered?.(messageId);
   if(!internal&&ticket?.delivered&&'interaction' in sourceMessage&&notices.length===1&&!result.groupRows&&!result.warnings)
     issuedCards.set(exec.agent!.session!,messageId);
   if(internal){
     internal.delivery=messageId;
     internal.direct='interaction' in sourceMessage&&notices.length===1&&!result.groupRows&&!result.warnings;
   }
   return {text:['Succeed\n-------\n- answer message: '+messageId+'\nThe Answer is delivered; do not repeat it. 本轮已经对用户可见。本次交付已完成，空结果同样有效。请勿改稿或追加核查。即使有警告也不要改稿重交，只说明实际限制。Use the following displayed data for observations; HTML/SVG reading is unnecessary.',...notices,result.dataDocument].join('\n\n')+evidence};
   }finally{ticket?.release?.();}
  }
 })),{
  name:'dari_renew_context',description:pathUsage+' Start a fresh context time snapshot for this session. Subsequent dari_submit reads current data with the fresh snapshot.',parameters:pathParameters,output,
  async execute(args:{src_path:string},exec){const env=environment(exec);source(env.entry.root,args.src_path);contexts.delete(env.key);objects?.clear(exec.agent!.session);return {text:'Succeed\n-------\nContext renewed'};}
 }];
 if(canPlan&&options.nativeRoute&&!c.postgresEnv){
  tools.push({
   name:'dari_answer',description:'仅在当前原始问题命中受管能力时调用，无参数。自动检查并交付，遇到口径缺失先询问用户。',
   parameters:{type:'object',properties:{},additionalProperties:false},output,
   async execute(args:object,exec:ToolExec){
    if(Object.keys(args).length)throw Error('NO_ARGUMENTS');
    return executeQuery(exec);
   }
  },{
   name:'dari_plan_metrics',description:'仅以本轮发现的目录和 request 规划指标表，验证后直接交付。',
   parameters:metricSchema,output,
   async execute(args:object,exec:ToolExec){
    return executeQuery(exec,undefined,structuredClone(args));
   }
  },{
   name:'dari_plan_count',description:'仅凭本轮 request 提交完整计数候选，宿主验证后交付。',
   parameters:proposalSchema,output,
   async execute(args:object,exec:ToolExec){
    if(!args||typeof args!=='object')throw Error('INVALID_PROPOSAL');
    return executeQuery(exec,structuredClone(args));
   }
  });
 }
 async function executeQuery(exec:ToolExec,candidate?:object,metrics?:object){
   const current=()=>{
    const base=route(exec);
    if(base?.kind==='plan'&&base.discovery)return matchesMetrics(base,metrics)?base:undefined;
    if(metrics!==undefined)return;
    if(!candidate)return base;
    if(base?.kind!=='manual'||!base.proposal||!base.request||
       (candidate as {request?:unknown}).request!==base.request)return;
    const verified=base.proposal.accept(candidate);
    if(verified?.kind!=='query')return;
    return {...verified,key:JSON.stringify([base.key,verified.capability,verified.source])};
   };
   const plan=current();
   if(!plan||plan.kind==='manual'||plan.kind==='confirm'){
    const discovered=route(exec);
    if(discovered?.kind==='plan'&&discovered.discovery){
      const session=exec.agent!.session!;
      const id=discovered.discovery.request!;
      if(metrics&&corrected.get(session)===id)return {text:'UNPROVEN_INTENT 未执行。停止重试，向用户确认不明确的要求。'};
      if(metrics)corrected.set(session,id);
      return {text:'UNPROVEN_INTENT 未执行。核对原文中的展示列、排序、范围和点击要求。'+guidance(discovered)};
    }
    if(metrics!==undefined)return {text:'STALE_INTENT 未执行，缺少当前有效请求。'};
    if(candidate){
      const active=route(exec);
      if(active?.kind==='manual'&&active.proposal&&active.request&&
          (candidate as {request?:unknown}).request===active.request){
        if(active.proposal.shape){
          const session=exec.agent!.session!;
          if(corrected.get(session)===active.request)
            return {text:'UNPROVEN_INTENT 仍不一致，停止重试。保留条件，向用户确认无法判定的口径。'};
          corrected.set(session,active.request);
          return {text:'UNPROVEN_INTENT 未执行。请按本轮结构核对一次，补全原文值和范围，不得改写比较方式。无法确认先询问用户。'+guidance(active)};
        }
        if(active.nativeMiss)
          return {text:'UNPROVEN_INTENT 本轮无完整受管契约。不要重试相同候选。口径不清先向用户确认，否则加载 dari-work 按完整原文及确认继续原生查询，保留范围、条件和交付要求，执行检查后提交。'};
        if(!active.proposal.contract)
          return {text:'UNPROVEN_INTENT 未执行。无法证明全部要求，不能改用原生稿绕过。请核对候选与原文，口径不清先询问。'};
        const help=active.proposal.knowledge();
        if(help)return {text:'UNPROVEN_INTENT 未执行。\n'+help};
      }
    }
    return {text:candidate?'UNPROVEN_INTENT 候选未覆盖原文，未执行。不得简化范围，加载原生技能或询问用户。':plan?guidance(plan):'NO_MATCH 使用原生技能保留全部要求。'};
   }
   const revision=()=>workspaceRevision(options.knowledge.ensureWorkspace(exec));
   const stamp=revision();
   const verify=()=>{
    exec.signal?.throwIfAborted();
    const intent=requirement(exec);
    if(!stamp||stamp!==revision()||current()?.key!==plan.key||
      (plan.kind==='plan'&&plan.ranking?intent?.key!==plan.key:!!intent))throw Error('STALE_INTENT');
   };
   verify();
   const token:{plan_ref?:string}={};
   if(plan.kind==='plan'){
    const goal=await plan.bind(exec);
    verify();
    const receipt=await capability(exec,goal,plan.ranking?.drills??[],undefined,undefined,issued);
    verify();
    if(receipt.status!=='Proven'||!receipt.plan_ref)throw Error('UNPROVEN_PLAN');
    token.plan_ref=receipt.plan_ref;
   }else{
    await plan.authorize?.(exec);
    verify();
   }
   trusted.set(token,{rollup:plan.kind==='query'?plan.rollup:undefined,source:plan.kind==='query'?plan.source:undefined,contract:plan.kind==='query'?plan.contract:undefined,verify});
   try{
    await tools.find(t=>t.name==='dari_check')!.execute(token as never,exec);
    verify();
    const result=await tools.find(t=>t.name==='dari_submit')!.execute(token as never,exec) as {text:string};
    const delivery=trusted.get(token)?.delivery;
    if(delivery&&plan.frame)options.nativeRoute?.plans?.remember(exec.agent!.session!,
      options.knowledge.ensureWorkspace(exec).settings.domain,stamp!,delivery,plan.frame,trusted.get(token)?.direct===true);
    return {text:result.text+(plan.kind==='query'&&plan.semantic?
      '\nGenerated '+plan.semantic.operation+' '+plan.semantic.layout+' '+plan.semantic.subjects.length:'')+
      '\nCapability '+plan.capability};
   }finally{trusted.delete(token);}
  }
 return {route,tools,objects,capability,
 takeNativeCard(exec:ToolExec,id:string){
   const session=exec.agent?.session;
   if(!session||issuedCards.get(session)!==id)return false;
   issuedCards.delete(session);
   return true;
 },
 canFinish(exec:ToolExec,id:string){
   const session=exec.agent?.session;
   return session&&options.nativeRoute?.plans?.canFinish(session,id,workspaceRevision(options.knowledge.ensureWorkspace(exec)));
 },drill:actions.drill,view:views.run,async infoContracts(points:any[],exec:ToolExec){
  exec.signal?.throwIfAborted();const entry=options.knowledge.ensureWorkspace(exec);
  const result=await modelRequest(entry,{method:'inspect',input:points},exec.signal);exec.signal?.throwIfAborted();return result;
 },dispose(){closed=true;actions.clear();views.clear();for(const model of models.values())model.close();execution.close();for(const {child}of workers.values()){child.stdin.end();const timer=setTimeout(()=>{if(child.pid)try{process.kill(-child.pid,'SIGTERM');}catch{}},2000);timer.unref();child.once('exit',()=>clearTimeout(timer));}workers.clear();contexts.clear();}};
}
