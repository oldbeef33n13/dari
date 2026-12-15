import {randomUUID,createHash} from 'node:crypto';
export type Option={goal:string;label:string;effect:string};
export type Intent={question:string;options:Option[];kind?:'NeedsDecision'|'NeedsInput'|'Ambiguous';preferred?:string;compare?:boolean};
export type Ratio={value:string;numerator:string;denominator:string;unknown?:string};
export type Definitions={defaults?:Record<string,string>;ratios?:Record<string,Ratio>;version:string;rules:Record<string,unknown>;intents?:Record<string,Intent>};
type Scope='once'|'session'|'personal'|'project'|'organization';
type Rule={domain:string;intent:string;version:string;goal:string;scope:Scope;locked?:boolean};
export type Authority={
  // Host supplies only authenticated explicit choices and scoped, authorized rules.
  read?:(domain:string,intent:string,version:string)=>Rule[];
  save?:(rule:Rule)=>boolean;
  preview?:number;
};
export const fingerprint=(x:unknown)=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
export type Decision={intent:string;version:string;goals:string[];source:string;options:Option[]};
type Ask={domain:string;intent:string;version:string;options:Option[];question:string;compare:boolean;ref:string};
const scopes=['once','session','personal','project','organization'];
function requireValid(ok:unknown):asserts ok{if(!ok)throw Error('INVALID_DECISION')}
export function decisions(host:Authority){
  const memory=new Map<string,Rule>();
  let ask:Ask|undefined;
  function rules(domain:string,intent:string,version:string){
    const rows=[...host.read?.(domain,intent,version)??[]];
    const saved=memory.get(JSON.stringify([domain,intent,version]));
    if(saved)rows.push(saved);
    for(const r of rows)requireValid(r.domain===domain&&r.intent===intent&&scopes.includes(r.scope));
    return rows.filter(r=>r.version===version).sort((a,b)=>scopes.indexOf(a.scope)-scopes.indexOf(b.scope));
  }
  function resolve(domain:string,intent:string,version:string,spec:Intent,prior?:Decision,selection?:Decision,extension?:string,reconsider=false){
    const {options,question,compare=false}=spec;
    const valid=(goal:string)=>options.some(o=>o.goal===goal);
    requireValid(question&&options.every(o=>o.label&&o.effect)&&new Set(options.map(o=>o.goal)).size===options.length);
    if(!options.length)return {status:'Unavailable'};
    const list=rules(domain,intent,version);
    const mandatory=list.filter(r=>r.locked);
    const preferred=list[0];
    const askAgain=reconsider&&!mandatory.length&&options.length>1;
    const chosen=selection??(preferred?.scope!=='once'?prior:undefined);
    const goals=askAgain?[]:chosen?.goals??(preferred?[preferred.goal]:extension?[extension]:spec.preferred?[spec.preferred]:options.length===1?[options[0].goal]:[]);
    if(chosen&&(chosen.intent!==intent||chosen.version!==version))throw Error('STALE_DECISION');
    if(goals.some(g=>!valid(g))||mandatory.some(r=>goals.some(g=>g!==r.goal))||
        (!askAgain&&!chosen&&list.some(r=>r.scope===preferred.scope&&r.goal!==preferred.goal)))return {status:'Conflict',question};
    if(goals.length){
      const source=selection?.source??(chosen?'followup':preferred?.scope??(extension?'extension':spec.preferred?'ontology':'unique'));
      return {status:'Proven',decision:{intent,version,goals,source,options:options.filter(o=>goals.includes(o.goal))}};
    }
    ask={domain,intent,version,options,question,compare,ref:randomUUID()};
    return structuredClone({status:spec.kind??'NeedsDecision',...ask});
  }
  function review(ref:string,goal:string,scope:Scope='once'){
    requireValid(ask&&ask.ref===ref&&scopes.includes(scope));
    const selected=ask.options.filter(o=>o.goal===goal);
    const both=goal==='*'&&ask.compare&&scope==='once';
    requireValid(both||selected.length===1);
    const options=both?ask.options:selected;
    const {domain,intent,version,question}=ask;
    return structuredClone({domain,question,scope,decision:{intent,version,goals:options.map(o=>o.goal),options,source:'confirmed:'+scope}});
  }
  function remember(domain:string,d:Decision,scope:Scope){
    if(scope==='once')return;
    const {intent,version,goals:[goal]}=d;
    const rule={domain,intent,version,goal,scope};
    if(scope==='session')memory.set(JSON.stringify([domain,intent,version]),rule);
    else if(host.save?.(rule)!==true)throw Error('PERSISTENCE_DENIED');
  }
  return {resolve,review,remember,clear(){ask=undefined}};
}
