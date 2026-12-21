import {snapshot} from './device-actions.ts';
import type {SessionLike,ToolDefinition,ToolExec} from './host.ts';
import type {Knowledge,WorkspaceEntry} from './knowledge.ts';
import {isRecord} from './util.ts';
import type {Address} from './navigation-types.ts';
import type {TopologyTarget,TopologyContext} from './topology-context.ts';
import type {ExecutionPool} from './execution-pool.ts';

// A model-generated argument is not evidence of a user selection. Only
// the latest direct request can introduce a new numeric identifier. Prior
// verified objects are available through the separate empty-input path.
function requestContainsId(session:SessionLike,id:number){
  if(!Number.isSafeInteger(session.seq)||!session.eventAt)return false;
  for(let i=session.seq!-1;i>=0;i--){
    const event=session.eventAt(i);
    if(event?.type!=='user/message')continue;
    const data=event.data;
    if(data?.source?.kind!=='user'||!data.source.rpcId||data.source.senderSessionId)continue;
    return data.content?.some(block=>block.type==='text'&&typeof block.text==='string'&&
      block.text.normalize('NFKC').match(/[0-9]+(?:[.:/-][0-9]+)*/g)?.includes(String(id)))??false;
  }
  return false;
}

type Selection={
  target:TopologyTarget;
  origin:'profile'|'question';
  sourceAlarm?:TopologyTarget;
  stamp:string;
  expires:number;
};
type State={selection?:Selection};
type Input={alarm_csn?:number;clear?:boolean};
const lifetime=30*60*1000;

// The bounded lookup below is specific to the physical IC schema. Do not
// bypass a scoped model, or silently reinterpret a different field mapping.
// Both audited IC builds omit empty scope arrays.
async function published(knowledge:Knowledge,entry:WorkspaceEntry){
  const {datasets}=(await knowledge.ensureIndex(entry)).knowledge;
  const matches=(key:string,source:string,columns:Record<string,string>)=>{
    const d=datasets[key], fields=d?.fields;
    return d?.source===source&&((Array.isArray(d.scope)&&!d.scope.length)||(d.scope===undefined&&['95b532fc9088d69e95c8360a1398ddc5ad99fcd91140015072c1d4ee0d8f34d1','ff9b51a12ee2572aee4ef5f94fe588fa0775045e119d826d1b2e608e053805b0'].includes(entry.modelHash)))&&isRecord(fields)&&
      Object.entries(columns).every(([key,column])=>{
        const f=fields[key];
        return isRecord(f)&&f.column===column;
      });
  };
  const base={id:'id',name:'name',tenant_id:'tenantId'};
  return matches('current_alarm','T_CURRENT_ALARM',{csn:'CSN',alarm_name:'ALARMNAME',res_id:'MEDN',resource_kind:'MECATEGORY',tenant_id:'TENANTID',moi:'MOI'})&&
    matches('network_device','EntNetworkElementView',{...base,sn:'sn'})&&
    matches('port','EnterpriseNetworkLTP',{...base,ref_parent_ne:'refParentNE',port_index:'portIndex'})&&
    matches('physical_link','EnterprisePhysicalLink',{...base,link_status:'linkStatus',a_ne_res_id:'aNeResId',z_ne_res_id:'zNeResId',a_port_dn:'aPortDn',z_port_dn:'zPortDn'});
}

// A navigation ticket knows the real endpoint. The browser cannot pass an
// arbitrary database ID, tenant, relationship or query to the context tool.
function address(profile:Address):TopologyTarget|undefined {
  const {domain,id,tenant,kind}=profile;
  if(domain==='network')return {domain:'device',kind:'NetworkDevice',id,tenant};
  if(domain==='device'||domain==='alarm'||domain==='port'||domain==='link')
    return {domain,id,kind,tenant};
}

export function createObjectContext(knowledge:Knowledge,pool:Pick<ExecutionPool,'request'>){
  const state=new WeakMap<SessionLike,State>();
  function current(session:SessionLike){
    const item=state.get(session)?.selection;
    if(!item)return;
    if(item.expires>Date.now()&&snapshot(knowledge.ensureWorkspace({agent:{session}}))===item.stamp)return item;
    state.delete(session);
  }

  // Starting another click supersedes a slow read. A failed click does not
  // select the requested object. The last confirmed profile remains usable.
  function opening(session:SessionLike,stamp:string,profile:Address,sourceAlarm?:Address){
    const pending={selection:state.get(session)?.selection};
    state.set(session,pending);
    return ()=>{
      if(state.get(session)!==pending)return;
      const target=address(profile);
      if(!target){state.delete(session);return;}
      // A device reached from an alarm can still answer "which port?".
      const source=target.domain==='device'&&sourceAlarm?.domain==='alarm'?address(sourceAlarm):undefined;
      state.set(session,{selection:{target,sourceAlarm:source,stamp,expires:Date.now()+lifetime,origin:'profile'}});
    };
  }
  const unavailable={status:'unavailable',note:'当前工作区无法核实对象。请核对数据源和授权，不要推测端口或对端。'};
  const tool:ToolDefinition={
    name:'dari_object_context',
    description:'IC 只读身份核对。仅当用户本轮明确提供告警流水号才传 alarm_csn，禁止猜测编号或填入示例值。追问“它”“这个端口”“对端”时先用空对象 {} 读取本会话最近点击或核实的对象。返回受范围限制的身份、方向和可检查的 Dari 绑定。按问题选取绑定，用 dari_check 和 dari_submit 交付，不能照抄结果或猜测唯一对端。clear=true 忘记当前对象。',
    parameters:{type:'object',properties:{alarm_csn:{type:'integer',minimum:1,description:'用户明确提供的告警流水号'},clear:{type:'boolean'}},additionalProperties:false},
    output:{schema:{type:'object',additionalProperties:true},render:(_args:unknown,value:unknown)=>[{type:'text',text:JSON.stringify(value)}]},
    async execute(args:Input,exec:ToolExec){
      exec.signal?.throwIfAborted();
      const session=exec.agent?.session;
      if(!session?.id||session.id.startsWith('session-va-'))return unavailable;
      if(!args||typeof args!=='object'||Array.isArray(args)||Object.keys(args).some(k=>!['alarm_csn','clear'].includes(k))||
        (args.clear!==undefined&&typeof args.clear!=='boolean')||
        (args.alarm_csn!==undefined&&(args.clear||!Number.isSafeInteger(args.alarm_csn)||args.alarm_csn<1)))
        throw Error('只接受用户提供的正整数告警流水号，或空对象，或 clear=true');
      if(args.clear){state.delete(session);return {status:'cleared'};}
      const explicit=args.alarm_csn!==undefined;
      if(args.alarm_csn!==undefined&&!requestContainsId(session,args.alarm_csn))
        return {status:'no_context',note:'本轮用户未提供这个编号。请用空参数核对已有选择，若没有则先澄清对象。'};
      if(explicit)state.delete(session);
      const entry=knowledge.ensureWorkspace(exec);
      const stamp=snapshot(entry);
      const {dataFile,queryTimeoutMs,queryMaxRows}=entry.settings;
      if(!stamp||!dataFile||!Number.isSafeInteger(queryTimeoutMs)||queryTimeoutMs<1||
         !Number.isSafeInteger(queryMaxRows)||queryMaxRows<1){state.delete(session);return unavailable;}
      const selected=explicit?undefined:current(session);
      const target:TopologyTarget|undefined=explicit?{domain:'alarm',id:String(args.alarm_csn)}:selected?.target;
      if(!target)return {status:'no_context',note:'没有有效的已选对象。可用用户本轮明确给出的告警流水号再查，否则请澄清对象。'};
      const cursor=state.get(session)??{};
      state.set(session,cursor);
      const timeout=AbortSignal.timeout(Math.min(queryTimeoutMs,60000));
      const signal=exec.signal?AbortSignal.any([timeout,exec.signal]):timeout;
      let result:TopologyContext;
      try{
        if(!await published(knowledge,entry)||state.get(session)!==cursor||snapshot(entry)!==stamp)return unavailable;
        result=await pool.request({method:'topologyContext',database:dataFile,target:selected?.sourceAlarm??target,maxRows:Math.min(20,queryMaxRows)},signal);
        if(selected?.sourceAlarm&&result.device?.id!==target.id)return unavailable;
      }catch{
        exec.signal?.throwIfAborted();
        return unavailable;
      }
      signal.throwIfAborted();
      if(state.get(session)!==cursor||cursor.selection!==selected||selected&&selected.expires<=Date.now()||
        snapshot(knowledge.ensureWorkspace(exec))!==stamp)return {status:'stale',note:'对象选择或数据版本已变化，请重新核对。'};
      if(explicit&&result.status==='resolved'){
        state.set(session,{selection:{target,stamp,expires:Date.now()+lifetime,origin:'question'}});
      }
      return {...result,origin:explicit?'question':selected?.origin,selected:target.domain};
    }
  };
  return {opening,tool,clear:(session:SessionLike)=>state.delete(session),
    hasClick(session:SessionLike){
      try{return current(session)?.origin==='profile';}
      catch{state.delete(session);return false;}
    }};
}
