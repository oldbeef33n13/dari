import {provesGrain} from './grain-proof.ts';
import {type ScoreBinding,type LeafBinding,type BusinessPolicy,type ScorePolicy} from './business-policy.ts';
import {scoreTable} from './score-results.ts';
import {searchScore} from './composition-adapters.ts';
import {bindInventory,sampleKey,inventoryDirectory} from './inventory-graph.ts';
import {check,resolve} from '@local/dari-core';
import {planObservation,discoverObservations,type ObservationGoal} from './observations.ts';
import type {createIntegration} from './dari-integration.ts';
import {composeRelated,renderRelated,type Row} from './related-results.ts';

type Backend=Awaited<ReturnType<typeof createIntegration>>;
type Edge={from:string;to:string;id:string;symbol:string;toCardinality:string;fromCardinality:string;fromIdentityDeterminesJoin:boolean};
export type RelatedGoal=ObservationGoal&{related?:string;ownerId?:string;partId?:string;left?:string;right?:string};
export type ScorePlan={policy:ScorePolicy;nodes:(BusinessPolicy|ScorePolicy)[];inputs:{id:string;name:string}[];keys:Record<string,string[]>};
export type RelatedPlan={score?:ScorePlan;result:'score'|'count'|'share'|'compare'|'inventory';owner?:string;part?:string;units?:string[];zone?:string;days?:number;threshold?:number;
  runtimeIdentity?:Record<string,string[]>;
  operator?:'>'|'<';statistic?:'mean'|'max';title?:string;unit?:string;labels:string[];bindings:string[]};
const leaves={
  ports:`let p=from(ic::NetworkPort::SOURCE); let t=from(ic::Tenant::SOURCE); let d=from(ic::NetworkDevice::SOURCE); let u=from(ic::Tenant::SOURCE);
let scoped=p |> connect(deny_none(ic::NETWORK_PORT_BELONGS_TO_TENANT),p,t)
 |> connect(deny_none(ic::PORT_BELONGS_TO_NETWORK_DEVICE),p,d)
 |> connect(deny_none(ic::NETWORK_DEVICE_BELONGS_TO_TENANT),d,u)
 |> filter(t.tenant_id==ic::TenantById("@tenant") && u.tenant_id==ic::TenantById("@tenant"));
let g=scoped |> group_by({port:p.port_id,device:d.id,idx:p.port_index});
let out=g |> project({port:g.port,device:g.device,idx:g.idx,copies:count()});
out |> order_by(asc(out.port),asc(out.device),asc(out.idx)) |> truncate(110)`,
  devices:`let d=from(ic::NetworkDevice::SOURCE); let s=from(ic::Site::SOURCE); let t=from(ic::Tenant::SOURCE); let u=from(ic::Tenant::SOURCE);
let scoped=d |> connect(deny_none(ic::NETWORK_DEVICE_LOCATED_AT_SITE),d,s) |> connect(deny_none(ic::NETWORK_DEVICE_BELONGS_TO_TENANT),d,t)
 |> connect(deny_none(ic::SITE_BELONGS_TO_TENANT),s,u)
 |> filter(t.tenant_id==ic::TenantById("@tenant") && u.tenant_id==ic::TenantById("@tenant"));
let g=scoped |> group_by({site:s.site_id,device:d.id});
let out=g |> project({site:g.site,device:g.device,copies:count()});
out |> order_by(asc(out.site),asc(out.device)) |> truncate(110)`,
  alarms:`let a=from(ic::CurrentAlarm::SOURCE);let t=from(ic::Tenant::SOURCE);
let rows=a |> connect(deny_none(ic::ALARM_BELONGS_TO_TENANT),a,t)
 |> filter((t.tenant_id==ic::TenantById("@tenant") && a.alarm_cleared==ic::AlarmCleared::Uncleared && a.resource_kind==ic::ResourceKind::NetworkDevice) |> unwrap_or(False))
 |> project({csn:a.alarm_csn,device:a.main_device_id,moi:a.moi});
 rows |> order_by(asc(rows.csn)) |> truncate(110)`,
  sites:`let s=from(ic::Site::SOURCE);let t=from(ic::Tenant::SOURCE);
let scoped=s |> connect(deny_none(ic::SITE_BELONGS_TO_TENANT),s,t) |> filter(t.tenant_id==ic::TenantById("@tenant"));
let g=scoped |> group_by({site:s.site_id});
let rows=g |> project({site:g.site,copies:count()});
rows |> order_by(asc(rows.site)) |> truncate(110)`,
  inventory:`let d=from(ic::NetworkDevice::SOURCE);let t=from(ic::Tenant::SOURCE);
let scoped=d |> connect(deny_none(ic::NETWORK_DEVICE_BELONGS_TO_TENANT),d,t)
 |> filter(t.tenant_id==ic::TenantById("@tenant"));
let g=scoped |> group_by({device:d.id});
let out=g |> project({device:g.device,copies:count()});
out |> order_by(asc(out.device)) |> truncate(110)`,
};
function edge(b:Backend,from:string,to:string,id?:string){
  const result=b.observation('discover',{dataset:from,metric:'',recipe:'',weight:'',policy:'',steps:[],expected:[],trace:false});
  const options=(result.relations as Edge[]).filter(e=>e.from===from&&e.to===to&&(!id||e.id===id)&&
    e.fromIdentityDeterminesJoin&&['Optional','One'].includes(e.toCardinality));
  if(options.length!==1)throw Error('缺少唯一且不会展开主体的关系');
  return options[0];
}
function inventoryPath(b:Backend){
  const solve=(dataset:string)=>{
    const input={dataset,kind:'count',scope:'tenant',group:'site',field:'',matches:[],eligible:[],proof:''};
    const answer=b.solve(input);
    if(answer.status!=='Proven'||b.solve({...input,proof:answer.proof}).status!=='Proven')
      throw Error('无法重放台账关系');
    return answer.plan;
  };
  const ports=solve('port'),devices=solve('network_device');
  const owner=edge(b,'port','network_device');
  if(ports.route.length!==2||devices.route.length!==1||ports.route[0].symbol!==owner.symbol||
    ports.route[1].symbol!==devices.route[0].symbol||ports.identity.join()!=='port_id'||devices.identity.join()!=='id'||
    !leaves.ports.includes(owner.symbol)||!leaves.devices.includes(devices.route[0].symbol))throw Error('设备和端口身份无法对齐');
  return {route:ports.route,owner};
}

export function planRelated(b:Backend,q:RelatedGoal){
  try{
    if(typeof q.tenant!=='string'||!/^[-\w.]+$/.test(q.tenant))throw Error('租户无效');
    const result=q.related;
    if(result!=='count'&&result!=='compare'&&result!=='share'&&result!=='inventory')throw Error('关联结果不受支持');
    const bound=q.ownerId&&q.partId?bindInventory(b,q.ownerId,q.partId,q.tenant):undefined;
    if(result==='inventory'&&!bound||result==='share'&&bound)throw Error('关系声明不匹配');
    const legacy=bound?undefined:inventoryPath(b);
    const path=bound?[...bound.path,...(result==='inventory'?[bound.site]:[])]:[];
    const route=bound?path.map(s=>({symbol:s.edge.symbol,origin:s.origin,target:s.target,reverse:s.reverse,absent:[]})):
      result==='share'?legacy!.route:legacy!.route.slice(0,1);
    const relations=new Map<string,Edge>();
    for(const s of path)relations.set(s.edge.symbol,s.edge);
    if(legacy)relations.set(legacy.owner.symbol,legacy.owner);
    const queries=new Map<string,string>();
    const add=(key:keyof typeof leaves)=>queries.set(key,'query_remote! { '+leaves[key].replaceAll('@tenant',q.tenant)+' }');
    if(bound)queries.set('parts',bound.children());else add('ports');
    let windowSource='';
    let alternateKey:string|undefined;
    const spec:RelatedPlan={result,labels:[],bindings:[],units:[],owner:bound?.owner.label,part:bound?.part.label};
    const actions:{metric:string;label:string;column:number}[]=[];
    const operations:string[]=[];
    if(result==='inventory'&&bound){
      if(q.days!==undefined||q.zone!==undefined||q.threshold!==undefined)throw Error('当前台账不接受历史条件');
      queries.set('devices',bound.devices);
      operations.push('ScopeEachNode','DistinctIdentity','ResolveOwner','Count','IncludeEmptyOwners');
      actions.push({metric:'parts',label:'查看当前'+bound.part.label,column:2});
    }else if(result==='share'){
      if(q.days!==undefined||q.zone!==undefined)throw Error('当前告警不能用于历史统计');
      const alarm=edge(b,'current_alarm','network_device','alarm_main_network_device');
      relations.set(alarm.symbol,alarm);
      add('sites');add('devices');add('alarms');
      // checkRelated proves the field exists. composeRelated checks every
      // event ID and rejects conflicting signatures across pages.
      spec.runtimeIdentity={alarms:['csn']};
      operations.push('ResolveMainDevice','UniquePortIndex','Exists','DistinctIdentity','Ratio');
      actions.push({metric:'hits',label:'查看有告警端口的设备',column:1},{metric:'total',label:'查看全部网络设备',column:3});
    }else{
      if(bound)queries.set('inventory',bound.inventory);else add('inventory');

      const observation=(goal:string,name:string,target:'port'|'network_device')=>{
        const observation=planObservation(b,{tenant:q.tenant,goal,days:q.days,zone:q.zone,
          ...(result==='compare'?{weight:target==='port'?'subject':'sample'}:{reduction:'count',statistic:q.statistic,operator:q.operator,threshold:q.threshold})});
        if(!observation.leaf||!observation.plan)throw Error('观测无法验证');
        const node=target==='port'?bound?.part:bound?.owner;
        const binding=node?sampleKey(b,observation.plan.dataset,node):undefined;
        if(binding&&target==='port'&&alternateKey&&alternateKey!==binding.key)throw Error('部件指标引用身份不一致');
        if(binding&&target==='port')alternateKey=binding.key;
        if(binding&&bound&&node&&binding.key!==node.key){
          if(target!=='port')throw Error('采样主体身份不一致');
          queries.set('parts',bound.children(binding.key));
        }
        const relation=binding?.step.edge??edge(b,observation.plan.dataset,target);
        relations.set(relation.symbol,relation);
        if(windowSource&&windowSource!==observation.leaf.windowSource)throw Error('时间窗口不同');
        windowSource=observation.leaf.windowSource;
        queries.set(name,observation.leaf.query);
        const m=discoverObservations(b).find(m=>m.goal===goal);
        if(!m||m.subject!==(node?.label??(target==='port'?'网络端口':'网络设备')))throw Error('未发布的指标或主体不一致');
        return m;
      };
      const primary=observation(q.goal,'anchor','network_device');
      Object.assign(spec,{zone:q.zone,days:q.days,title:primary.title,unit:primary.unit});
      if(result==='count'){
        Object.assign(spec,{operator:q.operator,statistic:q.statistic,threshold:q.threshold});
        operations.push(q.statistic==='max'?'Max':'Mean',q.operator==='>'?'GreaterThan':'LessThan','DistinctIdentity','Count');
        actions.push({metric:bound?'parts':'ports',label:'查看当前'+(spec.part??'端口'),column:4});
      }else{
        if(!q.left||!q.right||q.left===q.right)throw Error('需指定两个不同的端口指标');
        for(const [i,goal] of [q.left,q.right].entries()){
          const metric=observation(goal,'measure'+i,'port');
          if(!bound&&metric.unit!=='%')throw Error('仅支持百分数指标');
          spec.labels.push(metric.title);
          spec.units!.push(metric.unit);
          actions.push({metric:'measure'+i,label:'查看'+metric.title+'贡献'+(spec.part??'端口'),column:4+i});
        }
        operations.push('MeanBySubject','ResolveOwner','EqualSubjectMean','AlignSiteDayDevice');
      }
    }
    spec.bindings=[...queries.keys()];
    const source=windowSource+'\n'+[...queries].map(([k,v])=>'data '+k+' = '+v+';').join('\n')+
      '\nanswer tree! { Answer ['+spec.bindings.map(k=>'Table(data='+k+')').join(',')+'] };';
    const program=checkRelated(b,source,spec);
    const inputKeys=Object.fromEntries(spec.bindings.map(k=>[k,program.bindings.get(k)?.result?.keyColumns??[]]));
    const keys=result==='share'?['site']:result==='inventory'?['site','device']:['site','day','device'];
    return {status:'Proven',source,related:spec,contributors:{actions:actions.map(a=>({...a,set:a.metric}))},
      plan:{...(bound&&{partIdentity:bound.part.key,partSampleIdentity:alternateKey,partDataset:bound.part.dataset}),dataset:bound?.owner.dataset??'network_device',identity:[bound?.owner.key??'id'],route,group_key:keys,operations,relations:[...relations.keys()],inputKeys,cardinality:[...relations.values()].map(e=>({from:e.from,to:e.to,forward:e.toCardinality,reverse:e.fromCardinality})),eligible:[],matches:[]},
      evidence:[{kind:'Checked',keys}]};
  }catch(e){return {status:'Blocked',reason:e instanceof Error?e.message:String(e)};}
}

export function planScore(b:Backend,q:ObservationGoal,binding:ScoreBinding,
    project:(leaf:LeafBinding)=>{windowSource:string;query:string;keys:string[]}){
  try{
    const {policy}=binding,daily=policy.groupBy.includes('day');
    const {ordered:nodes,result:search}=searchScore(policy,binding.nodes);
    if(!/^[-\w.]+$/.test(q.tenant)||!daily&&(q.zone!==undefined||q.days!==undefined))throw Error('组合范围无效');
    const queries=new Map<string,string>();
    const keys:Record<string,string[]>={sites:['site']};
    queries.set('sites','query_remote! { '+leaves.sites.replaceAll('@tenant',q.tenant)+' }');
    let windowSource='';
    const inputs=nodes.filter(n=>n.result!=='score').map(n=>{
      const leaf=binding.leaves.find(b=>b.policy.id===n.id&&b.policy.version===n.version);
      if(!leaf)throw Error('评分输入缺失');
      const input=project(leaf);
      if(input.windowSource){
        if(windowSource&&windowSource!==input.windowSource)throw Error('窗口不唯一');
        windowSource=input.windowSource;
      }
      let name=[...queries].find(([,v])=>v===input.query)?.[0];
      if(!name){
        name='part'+queries.size;
        queries.set(name,input.query);
        keys[name]=input.keys;
      }
      return {id:leaf.policy.id,name};
    });
    if(daily!==!!windowSource)throw Error('时间粒度不一致');
    const bindings=[...queries.keys()];
    const spec:RelatedPlan={score:{policy,nodes,inputs,keys},result:'score',labels:[],bindings,days:q.days,zone:q.zone};
    const source=windowSource+'\n'+[...queries].map(([k,v])=>'data '+k+' = '+v+';').join('\n')+
      '\nanswer tree! { Answer ['+bindings.map(k=>'Table(data='+k+')').join(',')+'] };';
    checkRelated(b,source,spec);
    const actions=[{column:policy.groupBy.length,metric:'score',set:'score',label:'查看分数构成'},
      ...policy.terms.map((t,i)=>({column:policy.groupBy.length+1+i,metric:'component'+i,set:'component'+i,
        label:'查看'+(t.complement?'补集明细':'分项明细')+' · '+nodes.find(n=>n.id===t.id)!.title}))];
    return {status:'Proven',source,related:spec,contributors:{actions},
      plan:{population:policy.subject,identity:policy.groupBy,route:[],group_key:policy.groupBy,matches:[],eligible:[],
        businessPolicy:policy,score:nodes,search,inputKeys:keys,days:q.days,zone:q.zone,
        operations:['DistinctIdentity','VerifyMembership','AlignSite'+(daily?'Day':''),'WeightedScore']},
      evidence:[{kind:'Checked',keys:policy.groupBy}]};
  }catch(error){return {status:'Blocked',reason:error instanceof Error?error.message:'组合未证明'};}
}

function checkRelated(b:Backend,source:string,spec:RelatedPlan){
  const program=check(source,b.checker,b.options);
  const keys:Record<string,string>={devices:'site,device',sites:'site',ports:'port,device',parts:'part,device',inventory:'device'};
  for(const name of spec.bindings){
    const r=program.bindings.get(name)?.result;
    const expected=spec.score?.keys[name]??(keys[name]??'day,site,subject').split(',');
    const identity:Record<string,string>={devices:'device',ports:'port',parts:'part'};
    // Site can be determined by the full subject identity, including all union keys.
    const required=Object.hasOwn(identity,name)?[identity[name]]:
      expected[0]==='site'&&expected[1]==='key0'?expected.slice(1):expected;
    if(r?.maxRows!==110||(name==='alarms'?!r.element.fields?.csn:!provesGrain(r,expected,required)))
      throw Error('关联输入粒度未证明 '+name);
  }
  return program;
}

export function runRelated(b:Backend,source:string,context:unknown,spec:RelatedPlan){
  const program=checkRelated(b,source,spec);
  const inputs:Record<string,Row[]>={};
  const plans=new Map(spec.bindings.map(name=>[program.bindings.get(name)!.modelPlan,name]));
  if(plans.size!==spec.bindings.length||plans.has(undefined))throw Error('关联查询标识冲突');
  const model:Backend['executor']={...b.executor,execute(plan,parameters){
    const name=plans.get(plan);
    if(!name||inputs[name])throw Error('关联查询身份不匹配');
    const rows:Row[]=inputs[name]=[];
    return b.scanOffsets(plan,parameters,read=>{
      let first;
      for(let page=0;page<100;page++){
        const batch=read(rows.length);
        if(batch.max_rows!==110||batch.rows.length>110)throw Error('关联分页契约无效');
        first??=batch;
        rows.push(...batch.rows);
        if(batch.rows.length<110)return {...first,total:rows.length};
      }
      throw Error('关联输入超出读取上限，不能以部分数据计算');
    });
  }};
  b.snapshot(()=>resolve(program,{},{model,context,contextContractId:b.options.contextContractId}));
  if(spec.bindings.some(k=>!inputs[k]))throw Error('关联输入不完整');
  if(spec.score)return renderRelated(scoreTable(spec.score,inputs,context,spec.days,spec.zone),spec.score.policy.groupBy.length);
  return composeRelated(spec,inputs);
}

// Probe each relation independently. The actual metrics are checked again at plan time.
export function discoverRelated(b:Backend){
  const observations=discoverObservations(b);
  const device=observations.find(o=>o.subject==='网络设备'&&o.conditions.some(c=>c.result==='count'&&c.statistic==='mean'&&c.operator==='>'));
  const ports=observations.filter(o=>o.subject==='网络端口'&&o.unit==='%'&&o.weights.includes('subject'));
  const results:string[]=[];
  const base={tenant:'probe',days:1,zone:'UTC',goal:device?.goal??''};
  if(device&&planRelated(b,{...base,related:'count',statistic:'mean',operator:'>',threshold:0}).status==='Proven')results.push('count');
  if(device&&ports.length>=2&&planRelated(b,{...base,related:'compare',left:ports[0].goal,right:ports[1].goal}).status==='Proven')results.push('compare');
  if(planRelated(b,{tenant:'probe',goal:'count',related:'share'}).status==='Proven')results.push('share');
  return {subject:'网络端口',attribution:'current',results,metrics:ports.map(p=>p.title)};
}

export function discoverInventory(b:Backend){
  const observations=discoverObservations(b);
  return inventoryDirectory(b).map(path=>{
    const primary=observations.filter(m=>m.subject===path.subject&&m.weights.includes('sample'));
    const parts=observations.filter(m=>m.subject===path.part&&m.weights.includes('subject'));
    const probe={tenant:'probe',zone:'UTC',days:1,ownerId:path.ownerId,partId:path.partId};
    const daily=primary.filter(m=>planRelated(b,{...probe,goal:m.goal,related:'count',
      statistic:'mean',operator:'>',threshold:0}).status==='Proven').map(m=>m.title);
    const metrics=new Set<string>();
    // Probe each measure with one verified partner. Recheck the exact requested pair at plan time.
    if(daily.length)for(const [i,left] of parts.entries())for(const right of parts.slice(i+1)){
      if(metrics.has(left.title)&&metrics.has(right.title))continue;
      if(planRelated(b,{...probe,goal:primary.find(m=>m.title===daily[0])!.goal,related:'compare',left:left.goal,right:right.goal}).status==='Proven'){
        metrics.add(left.title);metrics.add(right.title);
      }
    }
    return {...path,daily,metrics:[...metrics]};
  });
}
