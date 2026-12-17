import {afterCheck,afterDelivery,projectHistory,type WindowGrant} from './history-projection.ts';
import {DatabaseSync} from 'node:sqlite';
import {randomUUID,createHash} from 'node:crypto';
import {existsSync,readFileSync} from 'node:fs';
import {join} from 'node:path';
import type {PluginContext,SessionLike} from '@local/dari-model';

const defaults={turn:100000,session:500000,batch:300000,requests:8,output:8192,
  timeoutMs:45000,turnMs:120000,repeats:3,failures:3};
type OptionalLimit='requests'|'session'|'batch';
type Policy=Omit<typeof defaults,OptionalLimit>&Record<OptionalLimit,number|null>&{batchId:string};
type Scope={card?:string;afterCard?:boolean;grant?:WindowGrant;root:string;turn:number;deadline:number;blocked?:string};
const hash=(v:unknown)=>createHash('sha256').update(JSON.stringify(v)).digest('hex');

export function policy(input:unknown):Policy{
  if(!input||typeof input!=='object'||Array.isArray(input))throw Error('INVALID_BUDGET');
  const p={...defaults,...input} as Policy;
  if(typeof p.batchId!=='string'||!/^[-\w.]{1,80}$/.test(p.batchId)||
    Object.keys(p).some(k=>k!=='batchId'&&!Object.hasOwn(defaults,k))||
    (Object.keys(defaults) as (keyof typeof defaults)[]).some(k=>{
      const value=p[k];
      if(value===null)return !['requests','session','batch'].includes(k);
      return !Number.isSafeInteger(value)||value<1||value>2_000_000_000;
    }))
    throw Error('INVALID_BUDGET');
  return p;
}

// Compare paired call/result evidence only within this turn. Tool bodies are never persisted.
export function stalled(events:readonly {type:string;data?:any}[],p:Policy){
  const calls=new Map<string,{name:string;args:unknown}>(),seen=new Map<string,number>(),failed=new Map<string,number>();
  let stop:string|undefined;
  for(const {type,data} of events){
    if(type==='turn/start'||(type==='user/message'&&data?.source?.kind==='user')){
      calls.clear();seen.clear();failed.clear();stop=undefined;
    }
    if(type==='tool/call')calls.set(data.callId,{name:data.name,args:data.arguments});
    if(type!=='tool/result')continue;
    const m=data?.message,call=calls.get(m?.toolCallId);
    if(!call)continue;
    const {name,args}=call;
    calls.delete(m.toolCallId);
    const text=m.content?.[0]?.text??'';
    let error=!!m.isError;
    if(typeof text==='string'&&text.startsWith('{'))try{
      const r=JSON.parse(text);
      error ||= r?.status==='Blocked';
    }catch{}
    const key=hash([name,args,error,m.content??null]);
    const n=(seen.get(key)??0)+1;
    seen.set(key,n);
    const failures=error?(failed.get(name)??0)+1:0;
    failed.set(name,failures);
    if(failures>=p.failures)stop='TOOL_FAILURES';
    else if(n>=p.repeats)stop='REPEATED_RESULT';
  }
  return stop;
}

export class InferenceBudget{
  db:DatabaseSync;
  limits:Policy;
  scopes=new Map<string,Scope>();
  active=new Map<Scope,Set<AbortController>>();
  constructor(path:string,limits:unknown){
    this.limits=policy(limits);
    this.db=new DatabaseSync(path);
    this.db.exec(`PRAGMA busy_timeout=3000;
      CREATE TABLE IF NOT EXISTS charges(id TEXT PRIMARY KEY,batch TEXT,root TEXT,turn INTEGER,
        session TEXT,started INTEGER,reserved INTEGER,used INTEGER,status TEXT);
      CREATE INDEX IF NOT EXISTS by_root ON charges(root,turn);
      CREATE INDEX IF NOT EXISTS by_batch ON charges(batch);
      CREATE TABLE IF NOT EXISTS projections(batch TEXT,root TEXT,turn INTEGER,at INTEGER,removed INTEGER,bytes INTEGER);
      CREATE TABLE IF NOT EXISTS stops(batch TEXT,root TEXT,turn INTEGER,at INTEGER,reason TEXT);
      CREATE INDEX IF NOT EXISTS stopped_turn ON stops(root,turn);`);
  }
  bind(id:string,turn:number,parent?:string,reason?:string){
    if(!id||!Number.isSafeInteger(turn)||turn<1)throw Error('MISSING_TURN');
    let scope=parent?this.scopes.get(parent):this.scopes.get(id);
    if(parent&&!scope)throw Error('UNBOUND_PARENT');
    if(!parent&&(!scope||scope.turn!==turn)){
      const first=this.db.prepare('SELECT min(started) t FROM charges WHERE root=? AND turn=?').get(id,turn)?.t;
      scope={root:id,turn,deadline:Number(first??Date.now())+this.limits.turnMs};
    }
    if(!scope)throw Error('UNBOUND_REQUEST');
    if(parent&&this.scopes.has(id)&&this.scopes.get(id)!==scope)throw Error('STALE_CHILD');
    this.scopes.set(id,scope);
    if(reason&&!scope.blocked)this.stop(scope,reason);
    return scope;
  }
  focus(id:string,rpc:string,hint:string,receipts:string[]){
    const scope=this.scopes.get(id);
    if(scope&&scope.root===id&&rpc&&hint)scope.grant={rpc,hint,receipts:new Set(receipts)};
  }
  noteCard(id:string,card:string){
    const scope=this.scopes.get(id);
    if(scope&&scope.root===id&&!scope.blocked)scope.card=card;
  }
  delivered(id:string){
    const scope=this.scopes.get(id);
    return scope?.root===id&&scope?.afterCard===true;
  }
  project(id:string,messages:unknown[],purpose?:string){
    const scope=this.scopes.get(id);
    if(!scope||scope.root!==id||purpose==='session-title')return messages;
    const delivered=scope.card?afterDelivery(messages,scope.card):undefined;
    scope.afterCard=!!delivered;
    if(scope.blocked)return messages;
    const compact=delivered??afterCheck(messages)??(scope.grant&&projectHistory(messages,scope.grant));
    if(!compact)return messages;
    this.db.prepare('INSERT INTO projections VALUES(?,?,?,?,?,?)')
      .run(this.limits.batchId,id,scope.turn,Date.now(),compact.removed,compact.bytes);
    return compact.messages;
  }
  stop(scope:Scope,reason:string){
    if(scope.blocked)return;
    scope.blocked=reason;
    for(const controller of this.active.get(scope)??[])controller.abort(Error(reason));
    this.db.prepare('INSERT INTO stops VALUES(?,?,?,?,?)').run(this.limits.batchId,scope.root,scope.turn,Date.now(),reason);
  }
  reserve(session:string,bytes:number,output:number,purpose='agent'){
    const scope=this.scopes.get(session);
    if(!scope||scope!==this.scopes.get(scope.root))throw Error('UNBOUND_REQUEST');
    if(scope.blocked)throw Error(scope.blocked);
    const {root,turn}=scope,p=this.limits;
    // Auxiliary labels must never displace or cancel the foreground answer.
    if(purpose==='session-title')throw Error('AUXILIARY_DISABLED');
    if(!Number.isSafeInteger(bytes)||bytes<1||!Number.isSafeInteger(output)||output<1||output>p.output)
      throw Error('INVALID_RESERVATION');
    // Text-only JSON byte estimate, envelope slack and a provider-side output ceiling.
    const reserved=bytes+2048+output,id=randomUUID();
    let reason='';
    this.db.exec('BEGIN IMMEDIATE');
    try{
      const usage=(where:string,...args:(string|number)[])=>this.db.prepare(
        'SELECT count(*) n,coalesce(sum(coalesce(used,reserved)),0) tokens FROM charges WHERE '+where).get(...args)!;
      const q=usage('root=? AND turn=?',root,turn);
      const previous=this.db.prepare('SELECT reason FROM stops WHERE root=? AND turn=? LIMIT 1').get(root,turn);
      if(previous)reason=String(previous.reason);
      else if(Date.now()>=scope.deadline)reason='TURN_TIMEOUT';
      else if(p.requests!==null&&Number(q.n)>=p.requests)reason='REQUEST_LIMIT';
      else if(Number(q.tokens)+reserved>p.turn)reason='TURN_LIMIT';
      else if(p.session!==null&&Number(usage('root=?',root).tokens)+reserved>p.session)reason='SESSION_LIMIT';
      else if(p.batch!==null&&Number(usage('batch=?',p.batchId).tokens)+reserved>p.batch)reason='BATCH_LIMIT';
      if(!reason)this.db.prepare("INSERT INTO charges VALUES(?,?,?,?,?,?,?,NULL,'pending')")
        .run(id,p.batchId,root,turn,session,Date.now(),reserved);
      this.db.exec('COMMIT');
    }catch(e){this.db.exec('ROLLBACK');throw e;}
    if(reason){this.stop(scope,reason);throw Error(reason);}
    const controller=new AbortController(),active=this.active.get(scope)??new Set<AbortController>();
    this.active.set(scope,active);active.add(controller);
    const timer=setTimeout(()=>this.stop(scope,'IN_FLIGHT_TIMEOUT'),Math.min(p.timeoutMs,scope.deadline-Date.now()));
    timer.unref();
    let done=false,observed=0;
    const settle=(used:number|null)=>{
      if(done)return;
      done=true;clearTimeout(timer);active.delete(controller);
      if(!active.size)this.active.delete(scope);
      this.db.prepare('UPDATE charges SET used=?,status=? WHERE id=?').run(used,
        used===null?'unconfirmed':'settled',id);
    };
    return {signal:controller.signal,
      observe:(n:number)=>{
        if(!Number.isSafeInteger(n)||n<0){this.stop(scope,'INVALID_USAGE');throw Error('INVALID_USAGE');}
        observed=Math.max(observed,n);
        if(n>reserved){this.stop(scope,'RESERVATION_EXCEEDED');throw Error('RESERVATION_EXCEEDED');}
      },
      finish:(n?:number)=>{
        if(done)return;
        if(n===undefined||!Number.isSafeInteger(n)||n<1||n<observed){
          this.stop(scope,'UNCONFIRMED_USAGE');settle(observed>reserved?observed:null);return;
        }
        settle(n);
        if(n>reserved)this.stop(scope,'RESERVATION_EXCEEDED');
      }};
  }
}

const key=Symbol.for('dataseer.inference.v1');
const registry=process as unknown as Record<symbol,InferenceBudget|undefined>;
export function installBudget(ctx:PluginContext){
  const home=process.env.DSH_HOME;
  if(!home)return;
  const file=join(home,'inference-budget.json');
  if(!existsSync(file))return;
  const budget=registry[key]??=new InferenceBudget(join(home,'inference-budget.sqlite'),JSON.parse(readFileSync(file,'utf8')));
  const owned=new Map<string,Scope>();
  ctx.on('agent/pre-step',async(payload,next)=>{
    const session=payload.agent?.session as (SessionLike&{header?:{parentSession?:string}})|undefined;
    if(!session?.id)throw Error('UNBOUND_REQUEST');
    const events=[];
    const snapshot=session.eventAt&&session.seq!==undefined?undefined:session.snapshotEvents();
    for(let i=(snapshot?.length??session.seq!)-1;i>=0;i--){
      const event=snapshot?snapshot[i]:session.eventAt!(i);
      if(!event||event.type==='turn/start')break;
      if(event.type==='tool/call'||event.type==='tool/result'||event.type==='user/message')events.push(event);
    }
    const turn=(payload as {turn:number}).turn;
    const parent=session.header?.parentSession??(session.meta as {parentSession?:string})?.parentSession;
    owned.set(session.id,budget.bind(session.id,turn,parent,stalled(events.reverse(),budget.limits)));
    return next();
  });
  ctx.effect(()=>()=>{
    for(const [id,scope] of owned)if(budget.scopes.get(id)===scope)budget.scopes.delete(id);
    owned.clear();
  });
  return budget;
}
