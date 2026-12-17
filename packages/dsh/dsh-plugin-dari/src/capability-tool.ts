import {randomUUID} from 'node:crypto';
import {statusRequest,focusedCapabilities,focusSchema,derivePolicy,designSchema,type ApprovalService,type AttachmentsService} from '@local/dari-model';
import {intentSchema,resolveIntent,groupedOptions, isRecord, OBJECT_OUTPUT, workspaceSnapshot, type Knowledge, type PluginConfig, type ToolDefinition,
  type ToolExec} from '@local/dari-model';
import {resolveTenant} from './tenant-resolution.ts';

type Invoke = (exec: ToolExec, goal?: Record<string,string|number>,required?:string[],additions?:unknown[],directory?:"choices") => Promise<any>;
const choices = {
  action: ['discover', 'derive', 'plan'],
  ...groupedOptions,
  time: ['current', 'historical'],
  weight: ['sample','subject'],
  reduction:['mean','max','above_mean_share'],
  also:['alarm_rate'],
};
const repair = (code:string, instruction:string, field?:string) =>
  ({status:'Blocked', code, field, instruction});
const stale = () => repair('STALE_WORKSPACE','工作区已变动，请重新发现并规划，保留用户指定的口径。');

// 工具只接受业务选项。身份解析、模型取证和稿件保管都留在宿主。
function definedFields(value:unknown):unknown{
  if(Array.isArray(value))return value.map(definedFields);
  if(value&&typeof value==='object'&&Object.getPrototypeOf(value)===Object.prototype)
    return Object.fromEntries(Object.entries(value).filter(([,v])=>v!==undefined).map(([k,v])=>[k,definedFields(v)]));
  return value;
}

export function createCapabilityTool(...args:Parameters<typeof capabilityDefinition>):ToolDefinition{
  const tool=capabilityDefinition(...args);
  return {...tool,async execute(input,exec){return definedFields(await tool.execute(input,exec));}};
}

function capabilityDefinition(knowledge:Knowledge, config:PluginConfig, invoke:Invoke,
    approval?:()=>ApprovalService|undefined,attachments?:()=>AttachmentsService|undefined): ToolDefinition {
  type Candidate=Extract<ReturnType<typeof derivePolicy>,{status:'Candidate'}>;
  type Proposal={ref:string;expires:number;stamp:string;candidate:Candidate};
  const proposals=new WeakMap<object,Proposal>();
  return {
    name:'dari_capability',
    description:'IC 可用 derive 从业务维度推导新评分，经用户确认后规划。工作区具名策略、各站点设备状态、当前部件数、未清除告警端口设备占比、设备和端口指标对照、计数和本体发布的日均值、日最大值、主体条件计数和占比及贡献者。优先只传 action=discover 和 focus。subject 填统计对象类型，不能填公司名称。新评分一次找齐分项，不并行查询观测。省略 focus 才返回完整目录。再用 plan 的 intent 表达主体、粒度、指标、条件、结果和下钻。传用户提供的租户名称。仅在 Proven 时用同一 plan_ref 先 dari_check 再 dari_submit。',
    parameters:{type:'object',properties:{
      ...Object.fromEntries(Object.entries(choices).map(([name,values])=>[name,{type:'string',enum:values}])),
      action:{type:'string',enum:choices.action,description:'discover 只另传 focus 筛选目标，勿传租户、时间、状态等外层参数。derive 只另传 design。plan 需要 tenant_name。'},
      intent:intentSchema,
      focus:focusSchema,
      design:designSchema,
      proposal_ref:{type:'string',description:'仅在 plan 中引用 derive 返回的待确认方案。'},
      export_policy:{type:'boolean',description:'用户需要保存时，在提案规划阶段申请导出策略增量附件。'},
      goal:{type:'string',pattern:'^[A-Za-z0-9_]{1,160}$',description:'复制当前 discover 的 choices.targets 或 observations.goal，不要拼接字段名。'},
      tenant_name:{type:'string',minLength:2,maxLength:128,description:'仅 action=plan 时传用户提供的原始租户称呼，不得用于 discover 或 derive。不能传 ID 或自行猜测。'},
      threshold:{type:'number',description:'严格大于，使用指标原单位，80% 输入 80。'},
      days:{type:'integer',minimum:1,maximum:31,description:'最近多少个已结束的完整自然日'},
      zone:{type:'string',description:'用于划分自然日的 IANA 时区'},
    },required:['action'],additionalProperties:false},
    output:{schema:OBJECT_OUTPUT,render:(_args:never,value:unknown)=>[{type:'text',text:JSON.stringify(value)}]},
    async execute(args:unknown,exec:ToolExec) {
      const session=exec.agent?.session;
      const current=()=>{
        if(!session)return;
        const {domain,requestContract,intentRevision}=knowledge.ensureWorkspace(exec).settings;
        return statusRequest(session,domain,requestContract,intentRevision);
      };
      let request:ReturnType<typeof statusRequest>;
      try {request=current();}catch{return repair('UNAVAILABLE','请检查工作区和模型。');}
      if(request?.question)return {status:'Ambiguous',code:'INTENT_DECISION',contract:request.contract,instruction:request.question};
      const result=await run(args,exec,request,current);
      if(!request)return result;
      try {if(request.key!==current()?.key)return repair('STALE_INTENT','用户要求已变更，请重新规划。');}
      catch{return stale();}
      return {...result,contract:request.contract,expectedIntent:request.expectedIntent};
    },
  };

  async function run(args:unknown,exec:ToolExec,request:ReturnType<typeof statusRequest>,current:()=>ReturnType<typeof statusRequest>){
      exec.signal?.throwIfAborted();
      if(!isRecord(args)||!Object.hasOwn(args,'action')||Object.keys(args).some(k=>!['focus','design','proposal_ref','export_policy','intent','tenant_name','days','zone','threshold'].includes(k)&&!Object.hasOwn(choices,k)))
        return repair('INVALID_INPUT','只传声明的业务参数。用 discover 核对目标和可选值，不能提供 SQL、计划、租户 ID 或步骤。');
      if(args.action!=='discover'&&Object.hasOwn(args,'focus'))return repair('INVALID_INPUT','仅 discover 支持 focus。');
      let raw=args;
      for(const [key,values] of Object.entries(choices)){
        if(key==='goal')continue;
        if(Object.hasOwn(raw,key)&&(typeof raw[key]!=='string'||!values.includes(raw[key] as string)))
          return repair('INVALID_OPTION',key+' 可选 '+values.join('、')+'。仅在用户意图明确时改正参数。',key);
      }
      const session=exec.agent?.session;
      if(!session?.id||config.requireRunApproval)return repair('UNAVAILABLE','需要可用的本地 IC 工作区和会话。');
      const snapshot=()=>{
        try {return workspaceSnapshot(knowledge.ensureWorkspace(exec));}
        catch {return undefined;}
      };
      const stamp=snapshot();
      if(!stamp)return repair('UNAVAILABLE','当前工作区不能规划，使用标准知识查询流程。');
      try {
        let proposal:Proposal|undefined;
        const save=raw.export_policy===true;
        if(raw.action==='derive'){
          if(Object.keys(raw).some(k=>!['action','design'].includes(k)))return repair('INVALID_DESIGN','推导仅传 design，不要提供租户、策略或查询。');
          proposals.delete(session);
          const base=await invoke(exec);
          if(stamp!==snapshot())return stale();
          if(base.status!=='Proven')return repair('NO_TARGET','未发现可用于推导的能力。');
          const candidate=derivePolicy(raw.design,base);
          if(candidate.status!=='Candidate')return candidate;
          const verified=await invoke(exec,undefined,[],candidate.additions);
          if(stamp!==snapshot())return stale();
          const binding=verified.status==='Proven'&&resolveIntent(candidate.intent,verified);
          if(!binding||binding.status!=='Matched'||candidate.additions.some(a=>
            !verified.businessPolicies.some((p:{id:string})=>p.id===a.id)))
            return {...repair('UNPROVEN_DESIGN','模型无法证明此组合，请核对依赖、分母及名称冲突。'),diagnostics:verified.policyDiagnostics};
          const ref=randomUUID();
          proposals.set(session,{ref,expires:Date.now()+600000,stamp,candidate:structuredClone(candidate)});
          return {status:'Proposed',proposal_ref:ref,policy:candidate.root,additions:candidate.additions,reused:candidate.reused,
            explanations:candidate.explanations,inferred:candidate.inferred,intent:candidate.intent,
            instruction:'已验证。explanations 是用户口径，additions 是等价的底层表达。<= 和 >= 已自动用相反严格条件的补集实现，勿改为严格比较。已明确要求执行的用户无需再回答一次确认问题，直接用 plan 传 proposal_ref、租户及必要时间窗，由宿主确认，勿再次 derive。需要增量 JSON 时传 export_policy=true。'};
        }
        if(raw.action==='plan'&&Object.hasOwn(raw,'proposal_ref')){
          if(Object.keys(raw).some(k=>!['action','proposal_ref','tenant_name','days','zone','export_policy'].includes(k))||
             raw.export_policy!==undefined&&typeof raw.export_policy!=='boolean')
            return repair('PROPOSAL_OVERRIDE','不能改写待确认提案。需要变更时重新 derive。');
          proposal=proposals.get(session);
          if(!proposal||proposal.ref!==raw.proposal_ref||proposal.stamp!==stamp||proposal.expires<=Date.now())
            return repair('STALE_PROPOSAL','提案已过期、被替换或不属于当前会话。请重新推导。');
          raw={action:'plan',intent:proposal.candidate.intent,tenant_name:raw.tenant_name,
            ...(raw.days!==undefined&&{days:raw.days}),...(raw.zone!==undefined&&{zone:raw.zone})};
        }else if(['design','proposal_ref','export_policy'].some(k=>Object.hasOwn(raw,k)))
          return repair('INVALID_INPUT','只有 derive 使用 design，只有提案规划可选择导出。');
        if(raw.action==='discover'){
          if(Object.keys(raw).some(k=>k!=='action'&&k!=='focus'))return repair('INVALID_INPUT','发现只传 action 和可选 focus，不传租户。');
          const result=await invoke(exec,undefined,[],undefined,raw.focus===undefined?request?.directory:undefined);
          if(result.status!=='Proven')return repair('NO_TARGET','没有可用的站点汇总目标，请查知识图谱。');
          if(stamp!==snapshot())return stale();
          if(raw.focus!==undefined)return focusedCapabilities(raw.focus,result);
          return {status:'Proven',directoryScope:result.directoryScope,choices:result.choices,observations:result.observations,related:result.related,inventory:result.inventory,businessPolicies:result.businessPolicies,policyDiagnostics:result.policyDiagnostics,
            derivation:'新评分先 derive，design 只给 subject 和 title 可获取候选。按 choices.target 补 factors、权重、方向、时间及分母。台账和具名项按目标原比例传 complement=false，按 1 减该比例传 complement=true，label 不改变计算方向。观测按原意传 operator，支持 <= 和 >=。禁止猜用户决策。',
            policyUsage:'具名策略按 businessPolicies 复制 subject、groupBy、result 和 policy={id,version}，只另传 drill 和必要的外层 days、zone。不可改写条件。score 用 contributors 查看构成。current_by_day 表示当前台账快照在各天复用，只有观测按对应日期统计。严禁说成历史台账。',...(result.onlinePolicy||result.policyError?{
              defaults:{population:'all'},onlinePolicy:result.onlinePolicy,policyError:result.policyError,
              meaning:result.policyError?'工作区在线策略无效，禁止回退，联系管理员。':'在线数及在线率遵循 onlinePolicy。all 含空状态，known 仅含 eligible 所列状态。省略 online 和 denominator。仅 choices.pair 可组合告警率。'
            }:{defaults:{population:'all',online:'normal_alarm',denominator:'all'},
            meaning:'online_rate=当前在线数/全部归属设备数，online_count=在线数，count=总数。默认正常和告警在线。按站点身份、设备域和设备 ID 去重。空分母显示空值。',
            policies:{online:{normal_alarm:'正常和告警',normal:'仅正常'},denominator:{all:'全部，含未上线和空状态',registered:'仅正常、告警、离线'}},
            }),
            relatedUsage:'inventory 发布可用的设备和部件组合。按当前台账分组 [site,device] 用 count。按日时用 daily 的主指标、metrics 中的部件指标。intent.related 按当前归属，设备日计数或对照增加 device 分组。站点告警端口设备占比用 uncleared_alarm 和全部网络设备分母。',
            alarm_rate:'当前状态为告警的设备数 / 本站点全部归属设备数。不能用于统计告警事件。',
            reductions:'mean 需要 weight，max 取样本峰值，above_mean_share 需要 threshold，分母为当日有有效采样的主体。后两者不传 weight。仅发布 pair 时支持 online_rate 附带 also=alarm_rate。',
            mean:'按采样记录的站点分组，需 days、zone 和 weight。按 title、subject 和 unit 选目标。sample 为有效采样等权，subject 为有有效采样的主体等权。只选该目标的 weights。',
            interaction:'在线数和告警设备数查分子，设备占比和总数查分母，均值查主体和有效采样数。核对 plan 返回的 drillCandidates，实际能力以交付回执为准。',
            intent:'按日用 observations.subject、title 和 unit，groupBy=[site,day]。按当前台账用 choices.label，groupBy=[site]。result 为 mean、max、count 或 share。组合策略用 score。条件计数和占比按 observations.conditions 选择 statistic、operator 和 result。result 写在 intent 中，condition 只传 statistic、operator、value 和 unit。条件计数下钻用 contributors。仅占比传 denominator=valid_subjects。状态占比用 statuses。drill 指定必需的下钻。',
            instruction:'用 plan 提供 intent 和 tenant_name。旧版 goal 不能与 intent 同传。已提供租户称呼、时间范围和时区时直接规划，系统会核实租户，只有缺少或歧义时才追问。未支持的历史指标、额外过滤或展示需求用标准 DARI 流程，不可丢弃条件。'};
        }
        let related:Record<string,string|number>|undefined;
        let required:string[]=[];
        let intent:Record<string,unknown>|undefined;
        let directory;
        if(Object.hasOwn(raw,'intent')){
          if(Object.keys(raw).some(k=>!['action','intent','tenant_name','days','zone'].includes(k)))
            return repair('MIXED_INTENT','intent 不与旧式目标或策略混用，请把业务条件写入 intent。');
          directory=await invoke(exec,undefined,[],proposal?.candidate.additions,proposal?undefined:request?.directory);
          if(stamp!==snapshot())return stale();
          if(directory.status!=='Proven')return repair('NO_TARGET','当前工作区没有可用能力。');
          const binding=resolveIntent(raw.intent,directory);
          if(binding.status!=='Matched')return binding;
          ({required,intent}=binding);
          if(binding.params.related)related=binding.params;
          raw={...raw,...binding.params};
        }
        if(typeof raw.goal!=='string')return repair('MISSING_GOAL','先 discover，再按原问题提供 intent 或旧版 goal。','goal');
        const named=raw.goal==='business_policy'&&intent!==undefined;
        const mean=named?raw.reduction!==undefined:!groupedOptions.goal.includes(raw.goal);
        const reduction=raw.reduction??'mean';
        if(raw.also!==undefined&&(raw.goal!=='online_rate'||(raw.denominator??'all')!=='all'))
          return repair('INCOMPATIBLE_POLICY','仅在线率可同时查询告警率，分母必须为全部设备。');
        if(!mean&&(raw.reduction!==undefined||raw.threshold!==undefined))return repair('INCOMPATIBLE_POLICY','台账不使用采样参数。');
        if(mean&&!intent){
          if(!/^\w{1,160}$/.test(raw.goal))return repair('INVALID_OPTION','请复制当前工作区发现的目标 ID。','goal');
          const found=directory??await invoke(exec);
          const metric=found.observations?.find((o:{goal:string})=>o.goal===raw.goal);
          if(!metric)return repair('UNKNOWN_GOAL','本体未发布该目标。重新 discover，不要替换成其他指标。','goal');
          if(!metric.reductions.includes(reduction))return repair('UNSUPPORTED_REDUCTION','请核对 discover 的 reductions。');
          if(reduction!=='mean'&&raw.weight!==undefined||reduction!=='above_mean_share'&&raw.threshold!==undefined)
            return repair('INCOMPATIBLE_POLICY','只有均值接受权重，只有超阈值占比接受 threshold。');
          if(reduction==='above_mean_share'&&(typeof raw.threshold!=='number'||!Number.isFinite(raw.threshold)||
             metric.unit==='%'&&(raw.threshold<0||raw.threshold>100)))
            return repair('THRESHOLD_REQUIRED','确认严格大于的数值，按指标原单位提供。','threshold');
          if(raw.weight&&!metric.weights.includes(raw.weight))return repair('UNSUPPORTED_WEIGHT','请核对该指标发布的权重，不能更改用户口径。','weight');
        }
        if(!mean&&(raw.time==='historical'||raw.days!==undefined||raw.zone!==undefined))
          return repair('HISTORICAL','历史时段请转 dari_kg_discover，禁止用当前台账代替。','time');
        if(mean){
          if(raw.time==='current'||['population','online','denominator'].some(k=>Object.hasOwn(raw,k)))
            return repair('INCOMPATIBLE_POLICY','日均指标由观测本身指定主体，不能使用当前台账或设备状态策略。');
          if(reduction==='mean'&&!raw.weight)return {status:'Ambiguous',code:'WEIGHT_REQUIRED',instruction:'确认有效采样等权 sample 或主体等权 subject。'};
          if(typeof raw.days!=='number'||!Number.isInteger(raw.days)||raw.days<1||raw.days>31||typeof raw.zone!=='string'||!raw.zone)
            return repair('WINDOW_REQUIRED','请确认最近 1 至 31 个完整自然日和 IANA 时区。');
          try{new Intl.DateTimeFormat('zh',{timeZone:raw.zone});}catch{return repair('INVALID_ZONE','请核对时区。','zone');}
        }else if(raw.weight!==undefined||raw.goal==='alarm_rate'&&(raw.online!==undefined||raw.denominator!==undefined&&raw.denominator!=='all'))
          return repair('INCOMPATIBLE_POLICY','台账不使用均值权重，告警率分母固定为全部归属设备。');
        const population=String(raw.population??'all');
        if(population==='port'&&raw.goal!=='count')
          return repair('INVALID_POPULATION','端口只支持 count。设备在线率需确认设备范围，不可把端口数用作分母。','population');
        if((!['online_rate','alarm_rate'].includes(raw.goal)&&raw.denominator!==undefined)||(raw.goal==='count'&&raw.online!==undefined))
          return repair('INCOMPATIBLE_POLICY','只有设备占比接受 denominator，普通计数不接受 online。请移除无关参数。');
        const name=raw.tenant_name;
        if(typeof name!=='string'||name.trim().length<2||name.length>128||/[\p{Cc}\p{Cf}]/u.test(name))
          return {status:'Ambiguous',code:'TENANT_REQUIRED',instruction:'请用户提供租户名称或确认可区分的全名，不能自行选租户。'};
        const match=await resolveTenant(knowledge,config,exec,name).catch(()=>undefined);
        exec.signal?.throwIfAborted();
        if(stamp!==snapshot())return stale();
        if(!match)return repair('INVALID_TENANT','需要至少两个有效字符，请核对租户名称。','tenant_name');
        if(match.status!=='unique')return {status:match.status==='unavailable'?'Blocked':'Ambiguous',
          code:'TENANT_'+match.status.toUpperCase(), candidates:match.candidates.map(c=>c.name),more:match.more,instruction:match.instruction};
        const tenant=match.candidates[0];
        if(request?.tenant&&request.tenant!==tenant.name)
          return repair('INTENT_TENANT','租户与用户指定的公司不符，请核对。');
        if(request?.key!==current()?.key)return repair('STALE_INTENT','请按最新用户要求规划。');
        if(proposal){
          const service=approval?.();
          if(!service||!exec.agent)return repair('CONFIRMATION_UNAVAILABLE','缺少宿主确认服务，提案未执行。');
          if(save&&!attachments?.())return repair('EXPORT_UNAVAILABLE','无法保存策略附件。');
          if(proposals.get(session)!==proposal||proposal.expires<=Date.now())return repair('STALE_PROPOSAL','提案已变更。');
          proposals.delete(session);
          const {root,explanations}=proposal.candidate;
          const lines=root.terms.map((t,i)=>t.weight+'% '+(t.label?t.label+' = ':'')+explanations[i]);
          const reason=['确认临时评分 '+root.title+' · '+root.subject+' · '+tenant.name,
            mean?'最近 '+raw.days+' 个完整自然日 '+raw.zone:'当前台账',
            proposal.candidate.mixed?'当前台账在各日复用，混合时间口径。':'同粒度。',
            root.denominator==='same'?'核对相同主体集合。':'各项使用自身分母。','缺项时总分留空。',...lines,
            ...proposal.candidate.inferred.filter(x=>x.field.endsWith('.weight')).map(x=>x.reason),
            save?'同时导出策略增量 JSON 附件，不修改工作区。':'仅本次规划，不发布。'].join('\n');
          const decision=await service.request({agent:exec.agent,toolName:'dari_capability',callId:exec.callId,signal:exec.signal,reason});
          exec.signal?.throwIfAborted();
          if(decision!=='allowed-once')return {...repair('PROPOSAL_DECLINED','未获确认，未签发计划或保存附件。此提案引用已失效，不可复用。明确告知用户后停止，不要重试。'),proposalValid:false};
          if(stamp!==snapshot()||proposal.expires<=Date.now()||proposals.has(session))return repair('STALE_PROPOSAL','确认期间工作区或提案已变化。');
        }
        const result=await invoke(exec,named?{goal:raw.goal,policyId:String(raw.policyId),policyVersion:Number(raw.policyVersion),tenant:tenant.id,
          ...(mean&&{days:Number(raw.days),zone:String(raw.zone)})}:related?{...related,...(mean&&{days:Number(raw.days),zone:String(raw.zone)}),tenant:tenant.id}:mean?{goal:raw.goal,days:Number(raw.days),zone:String(raw.zone),reduction:String(reduction),
          ...(typeof raw.statistic==='string'&&typeof raw.operator==='string'&&{statistic:raw.statistic,operator:raw.operator}),
          ...(typeof raw.weight==='string'&&{weight:String(raw.weight)}),...(typeof raw.threshold==='number'&&{threshold:raw.threshold}),tenant:tenant.id}:
          {goal:raw.goal,population,...(typeof raw.also==='string'&&{also:String(raw.also)}),...(raw.online!==undefined&&{online:String(raw.online)}),
          ...(raw.denominator!==undefined&&{denominator:String(raw.denominator)}),tenant:tenant.id},required,proposal?.candidate.additions);
        if(stamp!==snapshot())return stale();
        if(result.code==='INTENT_MISMATCH')return {...repair(result.code,'计划遗漏或改变用户要求。请一次传入完整 expectedIntent 作为 intent，保留租户。'),issues:result.issues};
        if(result.code==='STALE_POLICY')return repair(result.code,result.reason,'intent.policy');
        if(result.code==='INVALID_ONLINE_POLICY'||result.code==='INCOMPATIBLE_POLICY')return repair(result.code,result.reason,'onlinePolicy');
        if(result.code==='DRILL_UNAVAILABLE')return repair(result.code,'无法证明所需下钻或当前会话不支持交互，不能省略此要求。','intent.drill');
        if(result.code==='CAPABILITY_MISMATCH')return repair(result.code,'计划与能力证据不一致，重新发现并核对目标、分组和统计口径。');
        if(result.status!=='Proven')return repair('PLAN_REJECTED','模型未通过求解或编译。核对能力和口径，不可换总体绕过。');
        const p=result.plan;
        const exported=proposal&&save?await attachments?.()?.saveFile({
          name:p.businessPolicy.id+'-policies.json',data:Buffer.from(JSON.stringify({businessPolicies:proposal.candidate.additions},null,2))
        }):undefined;
        if(stamp!==snapshot())return stale();
        return {status:'Proven',...(exported&&{exported}),plan_ref:result.plan_ref,tenant:tenant.name,goal:raw.goal,population:p.population??related?.ownerId??(mean?p.dataset:population),
          evidence:{...(intent&&{intent,requiredActions:required}),identity:p.identity,group:p.group_key,route:p.route.map((r:{symbol:string})=>r.symbol),
            absent:p.route.flatMap((r:{absent:string[]})=>r.absent),
            ...(related&&{relations:p.relations,partIdentity:p.partIdentity,partSampleIdentity:p.partSampleIdentity,cardinality:p.cardinality,inputKeys:p.inputKeys,attribution:'current',...(mean?{days:raw.days,zone:raw.zone}:related.related==='share'?{denominator:'all'}:{})}),
            ...(mean&&!related&&!p.score&&{metric:p.metric,unit:p.unit,reduction:p.reduction,threshold:p.threshold,...(p.condition&&{statistic:p.condition.statistic,comparison:p.condition.operator,
              ...(p.reduction==='count'?{resultUnit:'count'}:{denominator:'valid_subjects',resultUnit:'ratio'})}),weight:p.weight,days:p.days,zone:p.zone,clock:p.clock}),
            ...(p.score&&{dependencies:p.score,inputKeys:p.inputKeys,resultUnit:'points',days:p.days,zone:p.zone}),
            ...(p.businessPolicy&&{businessPolicy:p.businessPolicy,...(!mean&&!p.score&&{matches:p.matches,resultUnit:p.businessPolicy.result==='share'?'ratio':'count',
              ...(p.businessPolicy.result==='share'&&{denominator:p.eligible.length?p.eligible:'all'})})}),
            ...(p.onlinePolicy&&{onlinePolicy:p.onlinePolicy}),
            ...(p.also&&{alarm:p.also}),
            ...(!named&&(raw.goal==='alarm_rate'?{alarm:p.matches,denominator:'all'}:p.matches.length&&{online:p.matches})),
            ...(raw.goal==='online_rate'&&{denominator:p.eligible.length?p.eligible:'all'}),
            capability:result.capability,operations:p.operations,checked:result.checked,drillCandidates:result.drillCandidates},
          instruction:'核对租户、范围、时间及统计口径，依次调用 dari_check 和 dari_submit，均只传 plan_ref。十分钟内有效，重新规划会替换此引用。成功交付后停止。'};
      } catch {
        exec.signal?.throwIfAborted();
        if(stamp!==snapshot())return stale();
        return repair('UNAVAILABLE','当前能力服务不可用。用 dari_kg_discover 和标准 DARI 文件流程，保留原口径。');
      }
  }
}
