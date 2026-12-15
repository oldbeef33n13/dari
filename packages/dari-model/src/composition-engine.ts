import {isDeepStrictEqual} from 'node:util';
import {createHash} from 'node:crypto';

// Ports denote bound semantic facts, not column names. Input order denotes roles.
export type CompositionRule={
  id:string; inputs:readonly string[]; output:string;
  requires?:readonly string[]; loses?:readonly string[]; cost?:number;
  decisions?:Readonly<Record<string,string>>;
};
export type CompositionRequest={
  sources:readonly string[]; targets:readonly string[]; rules:readonly CompositionRule[];
  permissions?:readonly string[]; preserve?:readonly string[];
  decisions?:Readonly<Record<string,string>>; budget?:number;
};
type Step={id:string;inputs:string[];output:string;cost:number;requires:string[];loses:string[];decisions:Record<string,string>};
type Candidate={steps:Step[];cost:number;decisions:Record<string,string>;reused:string[]};
type Reason='missing'|'permission'|'loss'|'conflict'|'cycle';
type Diagnostic={reason:Reason;port:string;rule?:string;condition?:string};
type Trace={version:1;visited:number;candidates:number;pruned:Diagnostic[];targets:string[];fingerprint:string};
export type CompositionResult=Trace & (
  {status:'Blocked';code:'INVALID_GRAPH'|'NO_PATH'|'SEARCH_LIMIT'}|
  {status:'Ambiguous';code:'DECISIONS_REQUIRED';options:Record<string,string>[]}|
  {status:'Proven';selected:Candidate;reason:'only'|'cost'|'steps'|'stable-id';runnerUp?:{cost:number;steps:number}}
);
const cmp=(a:string,b:string)=>a<b?-1:a>b?1:0;
const valid=(s:unknown):s is string=>typeof s==='string'&&!!s.trim()&&s.length<=512;
const fields=(obj:object,allowed:string[])=>Object.getPrototypeOf(obj)===Object.prototype&&
  Object.entries(obj).every(([key,value])=>allowed.includes(key)&&value!==null);
const list=(a:readonly string[])=>Array.isArray(a)&&a.length<=512&&a.every(valid)&&new Set(a).size===a.length;
const choices=(d:Record<string,string>)=>Object.fromEntries(Object.entries(d).sort(([a],[b])=>cmp(a,b)));
function validChoices(d:Record<string,string>){
  return !!d&&Object.getPrototypeOf(d)===Object.prototype&&Object.entries(d).every(([k,v])=>valid(k)&&valid(v));
}
const signature=(c:Candidate)=>JSON.stringify(c.steps.map(s=>s.id));
const rank=(a:Candidate,b:Candidate)=>a.cost-b.cost||a.steps.length-b.steps.length||cmp(signature(a),signature(b));

// Expand only wanted outputs. A pending step closes after its inputs. Each
// alternative owns its substitutions; shared dependencies are charged once.
export function solveComposition(request:CompositionRequest):CompositionResult {
  const trace:Trace={version:1,visited:0,candidates:0,pruned:[],targets:[],fingerprint:''};
  const invalid=():CompositionResult=>({...trace,status:'Blocked',code:'INVALID_GRAPH'});
  if(!request||!fields(request,['sources','targets','rules','permissions','preserve','decisions','budget']))return invalid();
  const {sources,targets,rules,permissions=[],preserve=[],decisions={},budget=4096}=request;
  if(!list(sources)||!list(targets)||!targets.length||!list(permissions)||!list(preserve)||
    !validChoices(decisions)||!Array.isArray(rules)||rules.length>512||
    !Number.isSafeInteger(budget)||budget<1||budget>50000)return invalid();
  const ids=new Set<string>(),normalized:Step[]=[];
  for(const r of rules){
    if(!r||!fields(r,['id','inputs','output','requires','loses','cost','decisions'])||
      !valid(r.id)||ids.has(r.id)||!valid(r.output)||sources.includes(r.output)||
      !list(r.inputs)||!list(r.requires??[])||!list(r.loses??[])||!validChoices(r.decisions??{})||
      !Number.isSafeInteger(r.cost??1)||(r.cost??1)<0||(r.cost??1)>1e9)return invalid();
    ids.add(r.id);
    normalized.push({id:r.id,output:r.output,inputs:[...r.inputs],cost:r.cost??1,
      requires:[...(r.requires??[])].sort(),loses:[...(r.loses??[])].sort(),decisions:choices(r.decisions??{})});
  }
  trace.targets=[...targets].sort();
  normalized.sort((a,b)=>cmp(a.id,b.id));
  trace.fingerprint=createHash('sha256').update(JSON.stringify([trace.targets,[...sources].sort(),
    normalized,[...permissions].sort(),[...preserve].sort(),choices(decisions),budget])).digest('hex');
  const byOutput=new Map<string,Step[]>();
  for(const r of normalized){
    if(!byOutput.has(r.output))byOutput.set(r.output,[]);
    byOutput.get(r.output)!.push(r);
  }
  const reject=(d:Diagnostic)=>{
    if(trace.pruned.length<32&&!trace.pruned.some(p=>isDeepStrictEqual(p,d)))trace.pruned.push(d);
  };
  type Branch={pending:(string|Step)[];open:Set<string>;known:Map<string,Set<string>>;plan:Candidate;offset?:number};
  const stack:Branch[]=[{pending:[...trace.targets].reverse(),open:new Set(),known:new Map(sources.map(p=>[p,new Set<string>()])),
    plan:{steps:[],cost:0,decisions:choices(decisions),reused:[]}}];
  const meanings=new Map<string,Record<string,string>>();
  let best:Candidate|undefined,second:Candidate|undefined;
  const limit=():CompositionResult=>({...trace,status:'Blocked',code:'SEARCH_LIMIT'});
  while(stack.length){
    const {pending,open,known,plan,offset=0}=stack.pop()!;
    const task=pending.pop();
    if(task===undefined){
      trace.candidates++;
      meanings.set(JSON.stringify(plan.decisions),plan.decisions);
      if(!best||rank(plan,best)<0){second=best;best=plan;}
      else if(!second||rank(plan,second)<0)second=plan;
      continue;
    }
    if(!offset&&++trace.visited>budget)return limit();
    if(typeof task!=='string'){
      // Loss is local to the dependency lineage. A sibling reading the
      // original source still has its original capabilities.
      const losses=new Set(task.inputs.flatMap(p=>[...known.get(p)!]));
      const condition=task.requires.find(x=>losses.has(x));
      if(condition){reject({reason:'loss',port:task.output,rule:task.id,condition});continue;}
      for(const loss of task.loses)losses.add(loss);
      known.set(task.output,losses);open.delete(task.output);
      plan.steps.push(task);plan.cost+=task.cost;
      stack.push({pending,open,known,plan});
      continue;
    }
    const port=task;
    if(known.has(port)){
      if(!sources.includes(port)&&!plan.reused.includes(port))plan.reused.push(port);
      stack.push({pending,open,known,plan});
      continue;
    }
    if(open.has(port)){reject({reason:'cycle',port});continue;}
    const options=byOutput.get(port);
    if(!options){reject({reason:'missing',port});continue;}
    for(let i=offset;i<options.length;i++){
      if(++trace.visited>budget)return limit();
      const r=options[i],rule=r.id;
      const permission=r.requires.find(x=>!permissions.includes(x));
      if(permission){reject({port,rule,reason:'permission',condition:permission});continue;}
      const loss=r.loses.find(x=>preserve.includes(x));
      if(loss){reject({port,rule,reason:'loss',condition:loss});continue;}
      const conflict=Object.keys(r.decisions).find(k=>Object.hasOwn(plan.decisions,k)&&plan.decisions[k]!==r.decisions[k]);
      if(conflict){reject({port,rule,reason:'conflict',condition:conflict});continue;}
      // Keep one continuation rather than allocating every alternative up front.
      if(i+1<options.length)stack.push({pending:[...pending,port],open,known,plan,offset:i+1});
      stack.push({pending:[...pending,r,...[...r.inputs].reverse()],open:new Set(open).add(port),known:new Map(known),
        plan:{cost:plan.cost,steps:[...plan.steps],reused:[...plan.reused],decisions:choices({...plan.decisions,...r.decisions})}});
      break;
    }
  }
  if(!best)return {...trace,status:'Blocked',code:'NO_PATH'};
  if(meanings.size>1)return {...trace,status:'Ambiguous',code:'DECISIONS_REQUIRED',options:[...meanings.values()]};
  const reason=!second?'only':best.cost!==second.cost?'cost':best.steps.length!==second.steps.length?'steps':'stable-id';
  return {...trace,status:'Proven',selected:best,reason,...(second&&{runnerUp:{cost:second.cost,steps:second.steps.length}})};
}

export function verifyComposition(request:CompositionRequest,result:unknown) {
  const replay=solveComposition(request);
  if(replay.status!=='Proven'||!isDeepStrictEqual(replay,result))throw Error('COMPOSITION_MISMATCH');
}

export function selection(result:CompositionResult){
  if(result.status!=='Proven')throw Error(result.code);
  const {targets,reason,candidates,selected,pruned}=result;
  return {targets,reason,candidates,cost:selected.cost,steps:selected.steps.length,
    reused:selected.reused,pruned:[...new Set(pruned.map(d=>d.reason))]};
}
