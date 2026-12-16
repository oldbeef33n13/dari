import {cover,vocabulary,type CoverageRules} from './request-coverage.ts';
import {fingerprint} from './semantic-decision.ts';
import {requests} from './intent-integrity.ts';
import type {SessionLike} from './host.ts';

type Terms=Record<string,string[]>;
type Slot={choices:string[];question:string;required:boolean};
export type RequestContract={
  id:string;version:string;terms:Terms;allOf:string[];slots:Record<string,Slot>;
  skip:string[];block:string[];conflict:string;retry:string[];prefixes:string[];
  actions:string[];roles:string[];requiredRoles?:string[];
  coverage:CoverageRules;
  output?:Record<string,string|string[]>;
};
export type RequestExtension={
  aliases?:Terms;require?:string[];requiredRoles?:string[];questions?:Record<string,string>;
};
function check(value:unknown):asserts value{
  if(!value)throw Error('INVALID_REQUEST_CONTRACT');
}
function record(value:unknown,allowed?:string[]){
  check(value&&Object.getPrototypeOf(value)===Object.prototype);
  const keys=Object.keys(value);
  check(keys.length<=64&&keys.every(k=>/^[a-z][a-zA-Z0-9_]{0,47}$/.test(k)&&
    !Object.hasOwn(Object.prototype,k)&&(!allowed||allowed.includes(k))));
}
function text(value:string){
  check(typeof value==='string'&&value.trim()===value&&value.length>0&&value.length<=160&&!/[\p{Cc}\p{Cf}]/u.test(value));
}
function list(values:string[],allowed?:string[]){
  check(Array.isArray(values)&&values.length>0&&values.length<=64&&new Set(values).size===values.length);
  for(const value of values){
    text(value);
    check(!/\s/u.test(value)&&(!allowed||allowed.includes(value)));
  }
}

// A release can add vocabulary and require an existing choice. It cannot
// replace the base trigger, remove a decision or supply executable patterns.
export function compileRequest(base:RequestContract,x?:RequestExtension){
  record(base,['id','version','terms','allOf','slots','skip','block','conflict','retry','prefixes','actions','roles','requiredRoles','output','coverage']);
  const n=structuredClone(base);
  text(n.id);text(n.version);text(n.conflict);
  record(n.terms);record(n.slots);
  for(const values of [n.skip,n.block,n.retry,n.prefixes,n.actions])list(values);
  const ids=Object.keys(n.terms);
  list(n.allOf,ids);list(n.roles,ids);
  if(n.output!==undefined){
    record(n.output);
    for(const value of Object.values(n.output))Array.isArray(value)?list(value):text(value);
  }
  if(n.requiredRoles!==undefined)list(n.requiredRoles,n.roles);
  const used=[...n.allOf,...n.roles];
  for(const slot of Object.values(n.slots)){
    record(slot,['choices','question','required']);
    list(slot.choices,ids);text(slot.question);check(typeof slot.required==='boolean');
    used.push(...slot.choices);
  }
  check(new Set(used).size===ids.length&&used.length===ids.length);
  for(const terms of Object.values(n.terms))list(terms);
  if(x!==undefined){
    record(x,['aliases','require','questions','requiredRoles']);
    if(x.requiredRoles!==undefined){
      list(x.requiredRoles,n.roles);
      n.requiredRoles=[...new Set([...(n.requiredRoles??[]),...x.requiredRoles])];
    }
    if(x.aliases!==undefined){
      record(x.aliases,ids);
      for(const [id,values] of Object.entries(x.aliases)){
        list(values);n.terms[id].push(...values);list(n.terms[id]);
      }
    }
    if(x.require!==undefined){
      list(x.require,Object.keys(n.slots));
      for(const key of x.require)n.slots[key].required=true;
    }
    if(x.questions!==undefined){
      record(x.questions,Object.keys(n.slots));
      for(const [key,q] of Object.entries(x.questions)){text(q);n.slots[key].question=q;}
    }
  }
  const c=n.coverage;
  record(c,['syntax','follow','links','phrases','targets','replace','after']);
  list(c.syntax);list(c.follow);record(c.links,ids);
  for(const id of ids)text(c.links[id]);
  for(const words of [c.phrases,c.targets,c.replace,c.after]){
    if(words===undefined)continue;
    record(words,words===c.replace?Object.keys(n.slots):ids);
    for(const values of Object.values(words))list(values);
  }
  const seen=new Set([...c.syntax,...Object.values(c.phrases??{}).flat(),...n.skip,...n.block,...n.retry,...n.actions,...n.prefixes]);
  for(const terms of Object.values(n.terms))for(const word of terms){
    check(!seen.has(word));seen.add(word);
  }
  // An answer must select one option. Reject aliases that also match a
  // different choice, including by substring in the same decision.
  for(const slot of Object.values(n.slots)){
    for(const id of slot.choices){
      const other=slot.choices.filter(c=>c!==id).flatMap(c=>n.terms[c]);
      for(const term of n.terms[id])check(!other.some(t=>term.includes(t)));
    }
  }
  vocabulary(n);
  return n;
}

type Interpretation={key:string;coverage:ReturnType<typeof cover>}&(
  |{question:string;q?:never;choices?:never;roles?:never}
  |{q:string;choices:Record<string,string>;roles:string[];question?:never}
);
export function interpretRequest(session:SessionLike,spec:RequestContract,scope?:(q:string)=>string|undefined):Interpretation|undefined{
  return interpretTurns(requests(session),spec,scope);
}

// One entry per session and private publication. Re-read trusted events even
// on a hit. Multi-turn decisions depend on earlier messages and bypass reuse.
export function requestMatcher(spec:RequestContract){
  const last=new WeakMap<SessionLike,{id:string;text:string;value:Interpretation}>();
  return (session:SessionLike)=>{
    const source=requests(session);
    const first=source.next();
    if(first.done===true)return;
    const {id,text}=first.value;
    const hit=last.get(session);
    if(hit&&hit.id===id&&hit.text===text)return hit.value;
    last.delete(session);
    let single=true;
    function* messages(){
      yield {id,text};
      single=false;
      yield* source;
    }
    const value=interpretTurns(messages(),spec);
    if(value&&single){
      // No mutable path into the next verification through inspection output.
      for(const list of Object.values(value.coverage)){
        for(const item of list)Object.freeze(item);
        Object.freeze(list);
      }
      Object.freeze(value.coverage);
      if(value.choices){Object.freeze(value.choices);Object.freeze(value.roles)}
      last.set(session,{id,text,value:Object.freeze(value)});
    }
    return value;
  };
}

function interpretTurns(messages:Iterable<{id:string;text:string}>,spec:RequestContract,scope?:(q:string)=>string|undefined):Interpretation|undefined{
  let addition:string|undefined;
  const turns:string[]=[],answers=new Map<string,string>();
  const slots=Object.entries(spec.slots);
  const contains=(q:string,words:string[])=>words.some(w=>q.includes(w));
  for(const {id,text} of messages){
    turns.push(id+fingerprint(text));
    const q=text.replace(/\s/g,'').replace(/[。！!]+$/,'');
    if(spec.retry.includes(q))continue;
    const hits=(key:string)=>contains(q,spec.terms[key]);
    if(!spec.allOf.every(hits)){
      const reply=slots.flatMap(([name,slot])=>slot.choices.filter(c=>spec.terms[c].some(w=>
        q===w||spec.prefixes.some(p=>q===p+w))).map(c=>({name,c})));
      if(reply.length!==1){
        if(spec.coverage.follow.some(w=>q.startsWith(w))&&spec.allOf.filter(hits).length<2){
          addition??=q;continue;
        }
        return;
      }
      const {name,c}=reply[0];
      if(!answers.has(name))answers.set(name,c);
      continue;
    }
    const key=fingerprint(turns);
    const coverage=cover(spec,text,answers,scope?.(q));
    const ask=(part:string)=>({key,coverage,question:'无法确认“'+part.slice(0,36)+'”的含义或支持范围。请重新完整说明要保留的条件。'});
    if(addition)return ask(addition);
    for(const word of spec.skip){
      const at=q.indexOf(word);
      if(at>=0){
        if(spec.allOf.every(id=>spec.terms[id].some(t=>q.slice(0,at).includes(t)))&&slots.every(([,s])=>!s.required||s.choices.some(hits)))return ask(word);
        return;
      }
    }
    if(contains(q,spec.block))return {key,coverage,question:spec.conflict};
    const choices:Record<string,string>={};
    for(const [name,slot] of slots){
      const reply=answers.get(name);
      const found=reply?[reply]:slot.choices.filter(hits);
      if(found.length>1||(!found.length&&slot.required))return {key,coverage,question:slot.question};
      if(found.length)choices[name]=found[0];
    }
    if(coverage.gaps.length){
      const {start,end}=coverage.gaps[0];
      const boundary=/[，,。？、?！!；;]/;
      const before=text.slice(0,start).split(boundary).at(-1)!.slice(-10);
      const after=text.slice(end).split(boundary)[0].slice(0,14);
      return ask(before+text.slice(start,end)+after);
    }
    // Compound terms may imply other terms only along the same proof.
    // A word nested in a different measure cannot assert another output.
    for(const item of [...spec.allOf,...Object.values(choices)]){
      if(coverage.replies.some(r=>r.item===item))continue;
      const seen=coverage.spans.some(s=>s.item===item||
        (s.proof===spec.coverage.links[item]&&contains(text.slice(s.start,s.end).replace(/\s/g,''),spec.terms[item])));
      if(!seen)return ask(spec.terms[item][0]);
    }
    const offsets=spec.actions.map(a=>q.indexOf(a)).filter(i=>i>=0);
    const target=q.slice(Math.min(...offsets));
    const roles=spec.roles.filter(r=>contains(target,spec.terms[r]));
    const explicit=!offsets.length?[]:roles.length?roles:spec.roles;
    return {key,coverage,q,choices,roles:spec.roles.filter(r=>explicit.includes(r)||spec.requiredRoles?.includes(r))};
  }
}
