import type {SessionLike} from './host.ts';
import type {PopulationBinding} from './evidence-binding.ts';
import {facts,verifiedTable} from './result-facts.ts';
import {decisions,fingerprint,type Ratio,type Authority,type Definitions,type Decision} from './semantic-decision.ts';
import {randomUUID} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';

export type Rows=Record<string,unknown>[];
type Compiled={
  description?:unknown;
  evidence:unknown; steps:string[]; drillable:string[];operators?:unknown[];
  run():{coverage?:unknown;rows:Record<string,Rows>; drill(goal:string,row:Rows[number]):unknown};
};
export type DomainProvider={
  request?:PopulationBinding;
  catalog:Record<string,string>; backend:string;
  definitions?:Definitions;
  revision?:string;
  expressions?:unknown;
  temporal?:unknown;
  compile(goals:string[],expression?:unknown,temporal?:unknown):Compiled;
  close():void|Promise<void>;
};
export type Publication={id:string;version:string;open(tenant:string):DomainProvider|Promise<DomainProvider>};
const name=(v:unknown):v is string=>typeof v==='string'&&/^[a-z][a-z0-9_]{0,63}$/.test(v);
function requireThat(ok:unknown,code:string):asserts ok {if(!ok)throw Error(code)}

// Publication is a trusted host operation. No tool operation installs modules.
export function createDomainRegistry(){
  const entries=new Map<string,Publication>();
  function register(publication:Publication){
    const {id,version,open}=publication;
    requireThat(name(id)&&typeof version==='string'&&!!version.trim()&&typeof open==='function','INVALID_PUBLICATION');
    requireThat(!entries.has(id),'DOMAIN_EXISTS');
    const entry={id,version,open};
    entries.set(id,entry);
    return ()=>{if(entries.get(id)===entry)entries.delete(id)};
  }
  async function connect(tenant:string,allowed:string[],host:Authority={}){
    const resolver=decisions(host);
    const limit=host.preview??Number.MAX_SAFE_INTEGER;
    requireThat(Number.isSafeInteger(limit)&&limit>0,'INVALID_LIMIT');
    requireThat(typeof tenant==='string'&&tenant.trim()&&Array.isArray(allowed)&&allowed.length&&
      allowed.every(id=>entries.has(id))&&new Set(allowed).size===allowed.length,'INVALID_SCOPE');
    const selected=allowed.map(id=>entries.get(id)!);
    const active=new Map<string,{entry:Publication;provider:DomainProvider;snapshot:string}>();
    let closed=false;
    type Pending={requestKey?:string;decision?:Decision;ref:string;domain:string;goals:string[];proof:unknown;checked:boolean;expression?:unknown;temporal?:unknown};
    let pending:Pending|undefined;
    let result:{requestKey?:string;binding?:PopulationBinding;ratios?:Record<string,Ratio>;receipt:Record<string,unknown>;decision?:Decision;ref:string;domain:string;value:ReturnType<Compiled['run']>;drillable:string[]}|undefined;
    async function close(){
      if(closed)return;
      closed=true;
      resolver.clear();
      result=pending=undefined;
      const providers=[...active.values()];
      active.clear();
      await Promise.all(providers.map(async x=>x.provider.close()));
    }
    try{
      for(const entry of selected){
        const provider=await entry.open(tenant);
        active.set(entry.id,{entry,provider,snapshot:randomUUID()});
        requireThat(Object.keys(provider.catalog).length&&Object.entries(provider.catalog).every(([k,v])=>name(k)&&
          typeof v==='string'&&v.trim())&&provider.backend,'INVALID_CATALOG');
      }
    }catch(e){await close();throw e}
    function inspectRequest(session?:SessionLike){
      if(!session)return;
      let selected;
      for(const [domain,{provider,entry}] of active){
        if(!provider.request||entries.get(domain)!==entry)continue;
        const match=provider.request.match(session);
        if(!match)continue;
        if(selected)throw Error('AMBIGUOUS_DOMAIN');
        const {goal,receipt}=provider.request;
        selected={coverage:match.coverage,text:match.q,key:JSON.stringify([domain,receipt.digest,match.key]),question:match.question,
          expectedPlan:{action:"plan",domain,goals:[goal]},contract:receipt};
      }
      return selected;
    }
    function invoke(input:unknown,session?:SessionLike){return dispatch(input,undefined,session)}
    function confirm(...args:Parameters<typeof resolver.review>){
      requireThat(!closed,'SESSION_CLOSED');
      const {domain,decision,scope}=resolver.review(...args);
      const plan=dispatch({action:'plan',domain,intent:decision.intent},decision);
      if('status' in plan&&plan.status==='Planned'){
        try{resolver.remember(domain,decision,scope)}catch(e){pending=undefined;throw e}
      }
      return plan;
    }
    function dispatch(input:unknown,selection?:Decision,session?:SessionLike){
      requireThat(!closed,'SESSION_CLOSED');
      requireThat(input&&Object.getPrototypeOf(input)===Object.prototype,'INVALID_INPUT');
      const args=input as Record<string,unknown>;
      const {action,domain,ref,goal,row}=args;
      const goals=args.goals;
      const shape=(...keys:string[])=>requireThat(isDeepStrictEqual(Object.keys(args).sort(),['action',...keys].sort()),'INVALID_INPUT');
      const current=(id:unknown)=>{
        requireThat(name(id)&&active.has(id),'UNKNOWN_DOMAIN');
        const binding=active.get(id)!;
        requireThat(entries.get(id)===binding.entry,'DOMAIN_REVOKED');
        return binding.provider;
      };
      const request=inspectRequest(session);
      const requestKey=request?.key;
      if(request){
        const {expectedPlan,question,contract}=request;
        if(question)return {status:'NeedsDecision',code:'INTENT_DECISION',question,coverage:request.coverage};
        if(action==='discover'){
          shape();
          return structuredClone({expectedPlan,contract,coverage:request.coverage,label:current(expectedPlan.domain).catalog[expectedPlan.goals[0]]});
        }
        if(action==='plan'&&!isDeepStrictEqual(args,expectedPlan)){
          pending=undefined;
          return structuredClone({status:'Blocked',code:'INTENT_MISMATCH',repair:'下一次直接把 expectedPlan 原样作为工具参数。不要添加 intent、expression 或 temporal。',expectedPlan});
        }
        if(action==='drill'||action==='summarize')requireThat(requestKey===result?.requestKey,'STALE_INTENT');
      }
      if(action==='discover'){
        shape();
        return structuredClone({domains:selected.filter(e=>entries.get(e.id)===e).map(({id,version})=>{
          const {catalog,backend,expressions,temporal,definitions}=current(id);
          return {id,version,catalog,backend,definitions,...(expressions?{expressions}:{}),...(temporal?{temporal}:{})};
        })});
      }
      if(action==='summarize'){
        shape('ref','cells');
        requireThat(result&&ref===result.ref,'INVALID_RESULT');
        current(result.domain);
        const verified=facts(result.value.rows,args.cells,result.ratios);
        if(result.binding){
          for(const fact of verified){
            const {hits,total,unknown}=fact.point;
            if(fact.field==='share')fact.text+='。分母 '+total+' = 命中 '+hits+' + 明确未命中 '+
              (Number(total)-Number(hits)-Number(unknown))+' + 未知 '+unknown+'。未知计入分母，不计入分子';
          }
        }
        return {ref,receipt:structuredClone(result.receipt),facts:verified,
          summary:'仅列所选结果行，未合并不同分母。'+verified.map(x=>x.text).join('。')};
      }
      if(action==='drill'){
        shape('ref','goal','row');
        requireThat(result&&ref===result.ref,'INVALID_RESULT');
        current(result.domain);
        requireThat(name(goal)&&result.drillable.includes(goal)&&typeof row==='number'&&Number.isSafeInteger(row)&&row>=0&&
          row<result.value.rows[goal].length,'INVALID_POINT');
        const point=result.value.rows[goal][row];
        const members=result.value.drill(goal,point);
        result.binding?.verifyMembers(point,members);
        return {receipt:structuredClone(result.receipt),members:structuredClone(members)};
      }
      const planning=action==='plan';
      requireThat(planning||action==='check'||action==='submit','INVALID_ACTION');
      if(planning){
        pending=undefined;
        resolver.clear();
        const deciding=Object.hasOwn(args,'intent');
        const dynamic=Object.hasOwn(args,'expression');
        const timed=Object.hasOwn(args,'temporal');
        if(deciding){
          shape('domain','intent',...('followup' in args?['followup']:'reconsider' in args?['reconsider']:[]));
          requireThat(!('reconsider' in args)||args.reconsider===true,'INVALID_INPUT');
        }
        else shape('domain',dynamic?'expression':timed?'temporal':'goals');
        const provider=current(domain);
        const {catalog,expressions,temporal,definitions:defs}=provider;
        requireThat(name(domain),'UNKNOWN_DOMAIN');
        if(deciding){
          const intent=args.intent;
          requireThat(name(intent)&&defs?.intents&&Object.hasOwn(defs.intents,intent),'UNKNOWN_INTENT');
          if('followup' in args)requireThat(result&&result.domain===domain&&args.followup===result.ref&&
            result.decision?.intent===intent,'INVALID_RESULT');
          const spec=defs.intents[intent];
          requireThat(spec.options.every(o=>Object.hasOwn(catalog,o.goal)),'UNKNOWN_GOAL');
          for(const option of spec.options){
            try{provider.compile([option.goal])}
            catch(error){
              const code=error instanceof Error?error.message:'';
              return {status:code==='MISSING_DATA'?'Unavailable':'Blocked'};
            }
          }
          const resolution=resolver.resolve(domain,intent,fingerprint([active.get(domain)!.entry.version,defs]),
            spec,'followup' in args?result?.decision:undefined,selection,defs.defaults?.[intent],args.reconsider===true);
          if(!('decision' in resolution)||!resolution.decision)return resolution;
          const decision=resolution.decision;
          pending={domain,goals:decision.goals,decision,ref:randomUUID(),proof:null,checked:false};
        }else if(dynamic){
          requireThat(expressions,'EXPRESSIONS_UNAVAILABLE');
          requireThat(args.expression!==undefined,'INVALID_EXPRESSION');
          pending={domain,goals:['expression'],expression:args.expression,ref:randomUUID(),proof:null,checked:false};
        }else if(timed){
          requireThat(temporal,'TEMPORAL_UNAVAILABLE');
          requireThat(args.temporal!==undefined,'INVALID_TEMPORAL');
          pending={domain,goals:['temporal'],temporal:args.temporal,ref:randomUUID(),proof:null,checked:false};
        }else{
          requireThat(Array.isArray(goals)&&goals.length&&new Set(goals).size===goals.length&&
            goals.every(g=>name(g)&&Object.hasOwn(catalog,g)),'UNKNOWN_GOAL');
          requireThat(!Object.values(defs?.intents??{}).some(i=>i.options.some(o=>goals.includes(o.goal))),'INTENT_REQUIRED');
          pending={domain,goals:[...goals],ref:randomUUID(),proof:null,checked:false};
        }
      }else{
        shape('ref');
        requireThat(pending&&pending.ref===ref,'INVALID_PLAN');
        requireThat(pending.requestKey===requestKey,'STALE_INTENT');
      }
      const ticket=pending!;
      pending=undefined;
      requireThat(action!=='submit'||ticket.checked,'CHECK_REQUIRED');
      const provider=current(ticket.domain);
      const version=active.get(ticket.domain)!.entry.version;
      if(!planning&&ticket.decision){
        const d=ticket.decision;
        const spec=provider.definitions?.intents?.[d.intent];
        const fixed=d.source.startsWith('confirmed:')||d.source==='followup';
        const validation=spec&&resolver.resolve(ticket.domain,d.intent,fingerprint([version,provider.definitions]),spec,
          undefined,fixed?d:undefined,provider.definitions?.defaults?.[d.intent]);
        requireThat(validation&&'decision' in validation&&isDeepStrictEqual(validation.decision,d),'POLICY_CHANGED');
      }
      const compiled=provider.compile([...ticket.goals],ticket.expression,ticket.temporal);
      const binding=request?provider.request:undefined;
      binding?.verify(compiled,provider);
      const {steps,evidence,drillable,operators=[],description,run}=compiled;
      const receipt={domain:ticket.domain,version,...(binding&&{contract:binding.receipt,intentDigest:fingerprint([requestKey,request?.coverage])}),definition:provider.definitions?.version,rules:provider.definitions?.rules,
        snapshot:fingerprint(provider.revision??active.get(ticket.domain)!.snapshot),decision:ticket.decision,
        goals:ticket.goals,description,policy:fingerprint(provider.definitions??{}),plan:fingerprint(evidence)};
      const proof=structuredClone({receipt,steps,evidence,drillable,operators,description,backend:provider.backend});
      requireThat(drillable.every(g=>ticket.goals.includes(g)),'INVALID_DRILL');
      if(!planning)requireThat(isDeepStrictEqual(ticket.proof,proof),'STALE_PLAN');
      if(action!=='submit'){
        pending={...ticket,requestKey,expression:structuredClone(ticket.expression),temporal:structuredClone(ticket.temporal),proof,checked:!planning};
        return structuredClone({receipt,status:planning?'Planned':'Checked',ref:ticket.ref,domain:ticket.domain,
          goals:ticket.goals,backend:provider.backend,steps,drillable,operators,...(description?{description}:{})});
      }
      const value=run();
      requireThat(isDeepStrictEqual(Object.keys(value.rows).sort(),[...ticket.goals].sort())&&
        Object.values(value.rows).every(Array.isArray),'INVALID_RESULT');
      if(binding)binding.verifyRows(value.rows[binding.goal]);
      const counts=Object.fromEntries(Object.entries(value.rows).map(([g,rows])=>[g,{total:rows.length,shown:Math.min(limit,rows.length)}]));
      const preview=Object.fromEntries(Object.entries(value.rows).map(([g,rows])=>[g,rows.slice(0,limit)]));
      result={requestKey,binding,ratios:structuredClone(provider.definitions?.ratios),receipt:structuredClone({...receipt,counts,coverage:value.coverage}),decision:ticket.decision,ref:randomUUID(),domain:ticket.domain,value,drillable:[...drillable]};
      return {ref:result.ref,domain:ticket.domain,receipt:structuredClone(result.receipt),rows:structuredClone(preview)};
    }
    // A one-shot plan stays inside the host until approval. Neither its
    // reference nor an unchecked query is supplied by the caller.
    function prepareAnswer(session:SessionLike){
      requireThat(!closed,'SESSION_CLOSED');
      const request=inspectRequest(session);
      if(!request)return {status:'Unsupported' as const,instruction:'请先 discover 并使用分步流程。'};
      if(request.question)return {status:'NeedsDecision' as const,code:'INTENT_DECISION',question:request.question,instruction:'停止调用工具。直接向用户提出 question，等待下一条用户回复，禁止调用 decide。'};
      const plan=invoke(request.expectedPlan,session);
      requireThat('ref' in plan&&typeof plan.ref==='string'&&'status' in plan&&plan.status==='Planned','INVALID_PLAN');
      const ref=plan.ref;
      function discard(){if(pending?.ref===ref)pending=undefined}
      try{
        const checked=invoke({action:'check',ref},session);
        requireThat('status' in checked&&checked.status==='Checked','INVALID_PLAN');
      }catch(error){discard();throw error}
      return {status:'Ready' as const,discard,finish(){
        try{
          requireThat(inspectRequest(session)?.key===request.key,'STALE_INTENT');
          const output=invoke({action:'submit',ref},session);
          requireThat('rows' in output&&output.rows&&result&&result.ref===output.ref&&result.binding,'INVALID_RESULT');
          const {goal,receipt}=result.binding;
          const ratio=result.ratios?.[goal];
          requireThat(ratio,'INVALID_RESULT');
          const table=verifiedTable(output.rows[goal].slice(0,100),result.value.rows[goal].length,receipt.group,ratio);
          return {status:'Verified',domain:result.domain,goal,ref:result.ref,
            plan:result.receipt.plan,contract:receipt.digest,...table};
        }finally{discard()}
      }};
    }
    function checkDelivery(session:SessionLike,key:string,ref?:string){
      requireThat(!closed&&inspectRequest(session)?.key===key,'STALE_INTENT');
      if(ref!==undefined)requireThat(result?.ref===ref&&result.requestKey===key,'STALE_RESULT');
    }
    return {invoke,inspectRequest,prepareAnswer,checkDelivery,close,confirm,review:resolver.review};
  }
  return {register,connect};
}
export type DomainSession=Awaited<ReturnType<ReturnType<typeof createDomainRegistry>['connect']>>;
