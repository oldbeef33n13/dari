import {provesGrain} from './grain-proof.ts';
import {policyCatalog,policyLabel,stateDescription,type Binding,type LeafBinding,type StatePolicy} from './business-policy.ts';
import {parseOnlinePolicy,describeOnline,legacyMatches,legacyEligible,type OnlinePolicy} from './online-policy.ts';
import {planScore,planRelated,discoverRelated,discoverInventory,type RelatedGoal} from './related-queries.ts';
import {isDeepStrictEqual} from 'node:util';
import {proveCapability,type MemberFacts} from './capability-model.ts';
import {searchMembers,memberSteps} from './composition-adapters.ts';
import { check, resolve } from '@local/dari-core';
import {verifyShare,verifyCounts,type Condition} from './metric-reduction.ts';
import {discoverObservations,planObservation,type ObservationGoal} from './observations.ts';
import type { createIntegration } from './dari-integration.ts';

type Backend = Awaited<ReturnType<typeof createIntegration>>;
type Goal = ObservationGoal & { also?:string; population?: string; online?: string; denominator?: string };
type Input = { dataset: string; kind: string; group: string; scope: string; field?: string; matches?: string[]; eligible?: string[]; proof?: string };
type Edge = { symbol: string; origin: string; target: string; absent: string[] };
type Plan = {
  dataset: string; row_type: string; identity: string[]; group: string; group_key: string;
  scope: string; scope_key: string; route: Edge[]; source_scope: Edge; group_scope: Edge;
  operations: string[]; matches: string[]; eligible: string[]; field: string;
};
type Solver = {request(method: 'solve', input: Input): {status:string; reason:string; plan:Plan; proof:string}; implementationId:string};
import {domains,goals,groupedOptions,defaults,alarmStates} from './adapters/ic/ledger.ts';
export {groupedOptions};
const blocked = (reason: string) => ({ report: { status: 'Blocked', reason } });
const pageSize = 110;

function ledgerBindings({ goal, population = defaults.population, online = defaults.online, denominator = defaults.denominator, tenant }: Goal, policy?:OnlinePolicy, rule?:StatePolicy) {
  if ((!rule&&!goals.has(goal)) || !domains.has(population)) return blocked('未知目标或主体范围');
  if (typeof tenant !== 'string' || !/^[\w.-]+$/.test(tenant)) return blocked('租户标识无效');
  const [dataset, label] = domains.get(population)!;
  const kind = rule?(rule.result==='share'?'share':'matching'):goals.get(goal)!;
  if (!groupedOptions.online.includes(online) || !groupedOptions.denominator.includes(denominator) ||
      (kind !== 'share' && denominator !== 'all'))
    return blocked('状态策略与目标不匹配');
  if(goal==='alarm_rate'&&(online!=='normal_alarm'||denominator!=='all'))return blocked('告警状态占比要求全部设备作分母');
  const matches = rule?rule.condition.in:kind === 'count' ? [] : goal==='alarm_rate'?[...alarmStates]:policy?.online??legacyMatches(online);
  const eligible = rule?rule.eligible:kind==='share'&&policy?policy.eligible:legacyEligible(denominator);
  return { label, input: { dataset, kind, group: 'site', scope: 'tenant',
    field: matches.length ? 'unified_status' : '', matches, eligible } };
}

// 只将已证明的成员与关系翻译成 DARI。参数中的业务词不能直接成为表达式。
function render(plan: Plan, label: string, tenant: string, intermediates: Plan[], companion?:Plan, policy?:OnlinePolicy, alarm=false,rule?:StatePolicy) {
  const { dataset, row_type, identity, group, group_key, scope, scope_key, route,
    source_scope, group_scope, operations, matches, eligible, field } = plan;
  const source = row_type ? `from_union!(${row_type},${dataset})` : `from(${dataset})`;
  const prefix: string[] = [], links: string[] = [], guards: string[] = [];
  const tenantId = `ic::TenantById("${tenant}")`;
  let prev = 'd';
  for (const [i, edge] of route.entries()) {
    const node = i === route.length - 1 ? 's' : 'peer' + i;
    links.push(`|> connect(deny_none(${edge.symbol}),${prev},${node})`);
    if (node !== 's') {
      const peer = intermediates[i];
      prefix.push(`let ${node}=from(${peer.dataset}); let guard${i}=from(${scope});`);
      links.push(`|> connect(deny_none(${peer.source_scope.symbol}),${node},guard${i})`);
      guards.push(`guard${i}.${scope_key} == ${tenantId}`);
    }
    prev = node;
  }
  const keys = identity.map((k, i) => `key${i}:d.${k}`);
  const ids = identity.map((_, i) => `key${i}:g.key${i}`);
  const flags: string[] = [], checks: string[] = [], counts: string[] = [], outputs: string[] = [], labels: [string,string][] = [];
  const predicate = (values: string[]) => values.map(v => `d.${field} == ic::DeviceStatus::${v}`).join(' || ');
  function count(name: string, title: string, values: string[]) {
    if (values.length) {
      flags.push(`${name}:count_if((${predicate(values)}) |> unwrap_or(False))`);
      checks.push(`(p.${name} > 0 && p.${name} < p.copies)`);
    }
    counts.push(`${name}:${values.length ? 'count_if(p.' + name + ' > 0)' : 'count()'}`);
    outputs.push(`${name}:paired.${name} |> unwrap_or(0)`);
    labels.push([name, title]);
  }
  const numerator=rule?'matched':alarm?'alarm':'online';
  for (const op of operations) {
    if (op === 'CountIf') count(numerator, rule?(rule.result==='count'?rule.title:'符合条件的设备数'):alarm?'告警设备数':'在线数', matches);
    if (op === 'Count' || op === 'CountEligible') count('total', eligible.length ? '有效设备数' : '总数', eligible);
    if (op === 'Ratio') {
      outputs.push('rate:ratio(paired.'+numerator+',paired.total)');
      labels.push(['rate', rule?rule.title:alarm?'告警率':'在线率']);
    }
  }
  if(companion){
    count('alarm','告警设备数',companion.matches);
    outputs.push('alarm_rate:ratio(paired.alarm,paired.total)');
    labels.push(['alarm_rate','告警率']);
  }
  if (checks.length) {
    counts.push(`conflicts:count_if(${checks.join(' || ')})`);
    outputs.push('conflicts:paired.conflicts |> unwrap_or(0)');
  }
  const status = alarm?'分子为当前状态为告警的设备数。':matches.length === 2 ? '正常和告警计为在线。' : matches.length ? '仅正常计为在线。' : '';
  const base = eligible.length ? '分母仅含正常、告警、离线。' : operations.includes('Ratio') ? '分母含全部已归属设备。' : '';
  const exclusion = route.some(edge => edge.absent.includes('collaboration_device'))
    ? '协作设备没有站点归属关系，不参与本站点统计。' : '';
  const note = `当前${label}，按站点和完整身份去重。${rule?stateDescription(rule):policy?describeOnline(policy,operations.includes('Ratio')):status+base}${companion?'告警率按当前告警状态计算。':''}无站点归属的记录不参与。每个匹配站点各计一次。${exclusion}`;
  const prefixQuery = `query_remote! {
    let d=${source};
    let s=from(${group});
    let t=from(${scope});
    let u=from(${scope});
    ${prefix.join('\n    ')}
    let scoped=d
        ${links.join('\n        ')}
        |> connect(deny_none(${source_scope.symbol}),d,t)
        |> connect(deny_none(${group_scope.symbol}),s,u)
        |> filter(t.${scope_key} == ${tenantId} && u.${scope_key} == ${tenantId}${guards.map(g => ' && ' + g).join('')}`;
  const identityQuery = `
    let g=scoped |> group_by({site:s.${group_key},${keys.join(',')}});
    let p=g |> project({${['site:g.site', ...ids, 'copies:count()', ...flags].join(',')}});`;
  const sourceText = `data rows=${prefixQuery});${identityQuery}
    let h=p |> group_by({site:p.site});
    let c=h |> project({site:h.site,${counts.join(',')}});
    let all=from(${group});
    let v=from(${scope});
    let sites=all |> filter(exists(${group_scope.symbol},all,v,v.${scope_key} == ${tenantId}))
        |> project({id:all.${group_key},name:all.site_name});
    let paired=sites |> connect(allow_none(c));
    let result=paired |> project({site:paired.id,name:paired.name,${outputs.join(',')}});
    result |> order_by(asc(result.site)) |> truncate(${pageSize})
};
answer tree! { Answer [
    p ["${note}"],
    Table(data=rows,spec={columns:[$.site,$.name,${labels.map(([k]) => '$.' + k).join(',')}],
        labels:{site:"站点 ID",name:"站点名称",${labels.map(([k, text]) => k + ':"' + text + '"').join(',')}}})
] };`;
  const columns = ['site','name',...labels.map(([key])=>key)];
  const detail = `data rows=${prefixQuery} && s.${group_key} == ic::SiteById("#site#"));${identityQuery}
    p |> order_by(asc(p.key${keys.length-1})) |> truncate(${pageSize})
};
answer tree! { Answer [Table(data=rows)] };`;
  const query=`${prefixQuery});${identityQuery}
    p |> order_by(asc(p.site),${keys.map((_,i)=>'asc(p.key'+i+')').join(',')}) |> truncate(${pageSize})
}`;
  return {source:sourceText,detail,columns,query};
}

export function compileGrouped(knowledge: Solver, backend: Backend, request: Goal, policy?:OnlinePolicy, rule?:StatePolicy) {
  if(request.also!==undefined&&(request.goal!=='online_rate'||request.also!=='alarm_rate'||
    (request.denominator??'all')!=='all'))return blocked('占比组合要求相同的全部设备分母');
  if(!rule&&!goals.has(request.goal)){
    if(request.population!==undefined||request.online!==undefined||request.denominator!==undefined)
      return blocked('观测均值不能使用台账口径');
    const report=planObservation(backend,request);
    if(!report.source)return {report};
    return {report,program:check(report.source,backend.checker,backend.options)};
  }
  if(request.operator!==undefined||request.statistic!==undefined||request.reduction!==undefined||request.threshold!==undefined||request.days!==undefined||request.zone!==undefined||request.weight!==undefined||
      (request.goal==='alarm_rate'&&request.online!==undefined))return blocked('台账目标与统计参数不匹配');
  const bound = ledgerBindings(request,policy,rule);
  if ('report' in bound) return bound;
  const solved = knowledge.request('solve', bound.input);
  if (solved.status !== 'Proven') return { report: solved };
  const { plan, proof } = solved;
  try {
    const intermediates = plan.route.slice(0, -1).map(edge => {
      const peer = knowledge.request('solve', { dataset: edge.target, scope: bound.input.scope,
        group: bound.input.group, kind: 'count' });
      if (peer.status !== 'Proven') throw Error('中间实体缺少可验证的作用域');
      return peer.plan;
    });
    let companion:Plan|undefined;
    if(request.also){
      const other=ledgerBindings({...request,goal:request.also,online:undefined});
      if('report' in other)return other;
      const peer=knowledge.request('solve',other.input);
      if(peer.status!=='Proven'||knowledge.request('solve',{...other.input,proof:peer.proof}).status!=='Proven'||
        !isDeepStrictEqual({...peer.plan,matches:plan.matches},plan))return blocked('占比口径或身份不一致');
      companion=peer.plan;
    }
    const {source,detail,columns,query} = render(plan, bound.label, request.tenant, intermediates,companion,policy,request.goal==='alarm_rate',rule);
    const program = check(source, backend.checker, backend.options);
    const result = program.bindings.get('rows')?.result;
    if (result?.keyColumns?.join(',') !== 'site' || result.maxRows !== pageSize)
      return blocked('编译器未证明站点粒度或分页上限');
    const verified = knowledge.request('solve', { ...bound.input, proof });
    if (verified.status !== 'Proven') return { report: verified };
    const contributors = proveContributors(backend,plan,detail,columns,bound.label,rule);
    const group=[plan.group_key];
    const start=plan.operations.indexOf('DistinctIdentity');
    if(start<0||plan.operations.at(-1)!=='IncludeEmptyGroups')throw Error('台账汇总证明不完整');
    const input:MemberFacts={kind:'members',dataset:plan.dataset,scope:plan.scope,group,identity:plan.identity,
      projection:['site'],matches:plan.matches,eligible:plan.eligible,traceable:!!contributors};
    const search=searchMembers(input,bound.input.kind,companion?.matches);
    const ops=memberSteps(search);
    const application=(op:string)=>({op,keys:op==='DistinctIdentity'?[...group,...plan.identity]:group});
    if(companion){
      // The denominator may be scheduled before the second numerator.
      const second=memberSteps(search,true);
      if(!isDeepStrictEqual([...second].sort(),companion.operations.slice(start,-1).sort())||
        proveCapability({...input,matches:companion.matches},second.map(application)).output.value!=='share')
        throw Error('第二个占比缺少计数依赖');
    }
    if(!isDeepStrictEqual(ops,plan.operations.slice(start,-1)))throw Error('台账依赖与本体不一致');
    const contract=proveCapability(input,ops.map(application));
    if(contract.output.value!==(bound.input.kind==='share'?'share':'count')||
      (bound.input.kind==='matching')!==(contract.steps.length===2&&contract.steps[1].op==='CountIf'))
      throw Error('台账能力与目标不一致');
    return { program, report: { status: 'Proven', source, ...(rule&&{leaf:{query,windowSource:'',keys:['site',...plan.identity.map((_,i)=>'key'+i)]}}), columns,plan:{...plan,search,...(companion&&{also:companion.matches}),...(policy&&{onlinePolicy:policy}),...(rule&&{businessPolicy:rule,population:request.population})}, proof,contributors,
      contract,evidence: [{ kind: 'Declared', domain: bound.label, identity: plan.identity },
        { kind: 'Derived', route: plan.route, operations: plan.operations,
          guards: [plan.source_scope, ...intermediates.map(p => p.source_scope), plan.group_scope] },
        { kind: 'Checked', keys: result.keyColumns, implementation: knowledge.implementationId }] } };
  } catch (error) { return blocked(error instanceof Error ? error.message : String(error)); }
}

// 只在模型 worker 内求解，执行 worker 仅接收原有 DARI 证明。
// Keep the workspace and the current proposal separate while validating a design.
const directories=new WeakMap<Backend,Map<string,ReturnType<typeof discoverGrouped>>>();
export function groupedCapability(backend: Backend, goal?: Goal & RelatedGoal & {policyId?:string;policyVersion?:number}, rawPolicy?:unknown, rawRules?:unknown, directoryScope?:"choices") {
  const solver: Solver = {
    implementationId: backend.checker.implementationId,
    request(_method, input) {
      return backend.solve({ field:'', matches:[], eligible:[], proof:'', ...input });
    },
  };
  if(goal?.related)return planRelated(backend,goal);
  const named=goal?.goal==='business_policy';
  if(goal&&!named&&goal.goal!=='online_rate'&&goal.goal!=='online_count')return compileGrouped(solver,backend,goal).report;
  let policy:OnlinePolicy|undefined;
  let policyError:string|undefined;
  try{policy=parseOnlinePolicy(rawPolicy);}
  catch(error){policyError=error instanceof Error?error.message:'在线策略无效';}
  if(goal&&!named){
    if(policyError)return {status:'Blocked',code:'INVALID_ONLINE_POLICY',reason:policyError};
    if(policy&&((goal.online!==undefined&&!isDeepStrictEqual(legacyMatches(goal.online),policy.online))||
       (goal.denominator!==undefined&&!isDeepStrictEqual(legacyEligible(goal.denominator),policy.eligible))||
       (goal.also!==undefined&&policy.denominator!=='all')))
      return {status:'Blocked',code:'INCOMPATIBLE_POLICY',reason:'请求与工作区在线策略冲突。请重新发现并确认口径，不能改用其他分母。'};
    return compileGrouped(solver,backend,goal,policy).report;
  }
  // A bound request may need just one directory. Explicit exploration and
  // configured policies still depend on the full publication.
  const limited=!goal&&rawRules===undefined&&directoryScope==='choices';
  const key=JSON.stringify([policy,policyError,rawRules,limited]);
  let cache=directories.get(backend);
  if(!cache)directories.set(backend,cache=new Map());
  const directory=cache.get(key)??discoverGrouped(backend,solver,policy,policyError,rawRules,limited);
  cache.delete(key);
  if(cache.size>=2)cache.delete(cache.keys().next().value!);
  cache.set(key,directory);
  const {bindings,...published}=directory;
  if(goal){
    const binding=bindings.find(b=>b.policy.id===goal.policyId&&b.policy.version===goal.policyVersion);
    if(!binding)return {status:'Blocked',code:'STALE_POLICY',reason:'策略未发布或版本已变化。'};
    return compilePolicy(backend,solver,binding,goal);
  }
  return structuredClone(published);
}

function compilePolicy(backend:Backend,solver:Solver,binding:Binding,request:Goal){
  if('nodes' in binding)return planScore(backend,request,binding,b=>{
    const r=compileLeaf(backend,solver,b,'population' in b?{goal:request.goal,tenant:request.tenant}:request);
    if(!('leaf' in r)||!r.leaf||r.status!=='Proven')throw Error('分项未通过模型验证');
    return {...r.leaf,keys:'keys' in r.leaf?r.leaf.keys:['day','site','subject']};
  });
  return compileLeaf(backend,solver,binding,request);
}

function compileLeaf(backend:Backend,solver:Solver,binding:LeafBinding,request:Goal){
  const {tenant,days,zone}=request;
  if('population' in binding){
    if(days!==undefined||zone!==undefined)return {status:'Blocked'};
    return compileGrouped(solver,backend,{goal:'business_policy',tenant,population:binding.population},undefined,binding.policy).report;
  }
  const {policy,observation}=binding;
  const report=planObservation(backend,{...observation,reduction:policy.result,tenant,days,zone},policyLabel(policy));
  if(!report.source)return report;
  return {...report,plan:{...report.plan,businessPolicy:policy}};
}

function discoverGrouped(backend:Backend,solver:Solver,policy?:OnlinePolicy,policyError?:string,rawRules?:unknown,limited=false){
  const choices = [];
  for (const [population, [, label]] of domains) {
    const targets = [];
    for (const name of goals.keys()) {
      const online=name==='online_rate'||name==='online_count';
      if(online&&policyError)continue;
      const bound=ledgerBindings({goal:name,population,tenant:'probe'},online?policy:undefined);
      if(!('report' in bound)&&solver.request('solve',bound.input).status==='Proven')targets.push(name);
    }
    if (targets.length) {
      const canPair=!policy?.eligible.length&&targets.includes('online_rate')&&targets.includes('alarm_rate')&&
        compileGrouped(solver,backend,{goal:'online_rate',also:'alarm_rate',population,tenant:'probe'},policy).report.status==='Proven';
      choices.push({ population,label,targets,...(canPair&&{pair:['online_rate','alarm_rate']}) });
    }
  }
  const observations=limited?[]:discoverObservations(backend).filter(o=>!goals.has(o.goal));
  const {bindings,diagnostics}=policyCatalog(rawRules,{choices,observations},b=>
    compilePolicy(backend,solver,b,{goal:'business_policy',tenant:'probe',...(b.policy.groupBy.includes('day')&&{days:1,zone:'UTC'})}).status==='Proven');
  return { bindings,businessPolicies:bindings.map(b=>b.policy),policyDiagnostics:diagnostics,status: choices.length||observations.length ? 'Proven' : 'Blocked', choices,observations,onlinePolicy:policy,policyError,...(limited?{directoryScope:"choices"}:{related:discoverRelated(backend),inventory:discoverInventory(backend)}) };
}

export function validatedGroupExecutor(backend: Backend) {
  const rows: Record<string,unknown>[] = [], seen = new Set<string>();
  let pages = 0;
  // 只读取 DARI 已编译的查询。图表预览与完整返回共用同一只读事务。
  const model: Backend["executor"] = { ...backend.executor, execute(plan, parameters) {
    return backend.scanOffsets(plan, parameters, read => {
      let first;
      for (;;) {
        if (++pages > 100) throw Error('站点数量超过读取预算');
        const page = read(rows.length);
        if (page.max_rows !== pageSize || page.rows.length > pageSize) throw Error('分页契约不匹配');
        first ??= page;
        for (const { conflicts, ...row } of page.rows) {
          const key=JSON.stringify([row.site,row.day]);
          if (typeof row.site !== "string" || !row.site || seen.has(key)) throw Error('站点分组键缺失或重复');
          seen.add(key);
          if('reading' in row&&(typeof row.day!=='string'||typeof row.valid!=='number'||!Number.isSafeInteger(row.valid)||
            row.valid<0||(row.valid===0?row.reading!==null:!Number.isFinite(row.reading))))throw Error('均值证据不一致');
          if (conflicts) throw Error('同一设备在同一站点存在冲突状态');
          if ('rate' in row) verifyShare(row.matched??row.online??row.alarm,row.total,row.rate);
          if ('alarm_rate' in row) verifyShare(row.alarm,row.total,row.alarm_rate);
          if ('hits' in row){
            if(typeof row.day!=='string')throw Error('缺少日期');
            verifyCounts(row.hits,row.valid);
            if('reading' in row)verifyShare(row.hits,row.valid,row.reading);
          }
          rows.push(row);
        }
        if (page.rows.length < pageSize) return { ...first, total: rows.length };
      }
    });
  } };
  return {model, rows, get pages(){return pages;}, get preview(){return rows.slice(0,pageSize);},
    get truncated(){return rows.length > pageSize;}};
}

type Metric = 'matched'|'online'|'alarm'|'total'|'rate'|'alarm_rate'|'reading'|'hits';
type Action = {column:number; metric:Metric; set:Exclude<Metric,'rate'|'alarm_rate'>; label:string};
export type ContributorPlan = {policyLabel?:string;detail:string; domain:string; union:boolean; actions:Action[];weight?:'sample'|'subject';zone?:string;unit?:string;classifier?:string;condition?:Condition;reduction?:string;threshold?:number};
export type GroupRow = {site:string;matched?:number; online?:number; alarm?:number; total?:number; rate?:number|null; day?:string;valid?:number;hits?:number;alarm_rate?:number|null;reading?:number|null};
export type Member = {kind:string; id:string; matched?:boolean;reading?:number;samples?:number};

function proveContributors(backend:Backend, plan:Plan, detail:string, columns:string[],domain:string,rule?:StatePolicy):ContributorPlan|undefined {
  const union = plan.identity.join(',')==='resource_kind,device_id';
  if (plan.route.length!==1 || plan.route[0].target!=='site' || (!union && plan.identity.join(',')!=='id') ||
      !plan.operations.includes('DistinctIdentity') || plan.group_key!=='site_id') return;
  try {
    const result = check(detail,backend.checker,backend.options).bindings.get('rows')?.result;
    const keys = ['site',...plan.identity.map((_,i)=>'key'+i)];
    if (result?.maxRows!==pageSize || !provesGrain(result,keys,keys.slice(1))) {
      return;
    }
    const actions:Action[]=[];
    for(const metric of ['matched','online','alarm','total','rate','alarm_rate'] as const){
      const column=columns.indexOf(metric);
      if(column<0)continue;
      actions.push({column,metric,set:metric==='rate'||metric==='alarm_rate'?'total':metric,
        label:rule?(metric==='matched'?'查看符合条件的设备':'查看分母设备'):metric==='online'?'查看在线设备':metric==='alarm'?'查看告警设备':metric==='rate'||metric==='alarm_rate'?
          (metric==='alarm_rate'||!columns.includes('online')?'查看告警率分母设备':'查看在线率分母设备'):'查看计入总数的设备'});
    }
    return {domain,union,detail,actions,...(rule&&{policyLabel:policyLabel(rule)})};
  } catch {return;}
}

// Only an internal action supplies the original counts. No member is returned
// before all pages, both counts and all identity keys have been reconciled.
export function readContributors(backend:Backend,source:string,
    selection:{row:GroupRow; union:boolean; domain:string; metric?:Metric; set:Action['set']}){
  const {row,union,domain,set}=selection;
  const members:Member[]=[], seen=new Set<string>();
  const numerator=row.matched!==undefined?'matched':row.online===undefined||selection.metric==='alarm_rate'||set==='alarm'?'alarm':'online';
  let total=0, matched=0, alarms=0, online=0;
  const program=check(source,backend.checker,backend.options);
  const model:Backend['executor']={...backend.executor,execute(plan,parameters){
    // A union repeats the typed site parameter once per arm. Tenant IDs
    // cannot contain '#', and status literals are tagged variants.
    if(!parameters.includes('#site#'))throw Error('Missing site parameter');
    const bound=parameters.map(value=>value==='#site#'?row.site:value);
    return backend.scanOffsets(plan,bound,read=>{
      let first;
      for(let page=0;page<100;page++){
        const batch=read(seen.size);
        if(batch.max_rows!==pageSize||batch.rows.length>pageSize)throw Error('Invalid detail page');
        first??=batch;
        for(const record of batch.rows){
          const {site,key0,key1,copies}=record;
          const kind=union?key0:domain,id=union?key1:key0;
          const key=JSON.stringify([kind,id]);
          if(site!==row.site||typeof kind!=='string'||!kind||typeof id!=='string'||!id||
             typeof copies!=='number'||copies<1||seen.has(key))throw Error('Invalid contributor identity');
          seen.add(key);
          const flag=(n:unknown)=>{
            if(n!==0&&n!==copies)throw Error('Conflicting membership');
            return n===copies;
          };
          const active=row[numerator]===undefined?undefined:flag(record[numerator]);
          const eligible=!('total' in record)||flag(record.total);
          if(active&&!eligible)throw Error('Invalid numerator');
          if(row.alarm!==undefined&&flag(record.alarm))alarms++;
          if(row.online!==undefined&&flag(record.online))online++;
          if(active)matched++;
          if(eligible)total++;
          if(set==='total'?eligible:active)members.push({kind,id,matched:active});
        }
        if(batch.rows.length<pageSize)return {...first,total:seen.size};
      }
      throw Error('Contributor read budget exceeded');
    },union?1:undefined);
  }};
  resolve(program,{}, {model,contextContractId:backend.options.contextContractId});
  if((row.alarm!==undefined&&alarms!==row.alarm)||(row.online!==undefined&&online!==row.online)||
     (row.total!==undefined&&total!==row.total)||(row[numerator]!==undefined&&matched!==row[numerator])||
     members.length!==row[set])throw Error('Contributor counts mismatch');
  return members;
}
