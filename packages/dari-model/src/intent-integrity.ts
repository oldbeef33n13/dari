import type {SessionLike} from './host.ts';

export type Facts = Record<string, readonly string[]>;
export function differences(expected:Facts,actual:Facts) {
  return Object.entries(expected).flatMap(([field,values])=>{
    const got=actual[field];
    if(!got)return [{field,missing:[...values],unexpected:[]}];
    const missing=values.filter(v=>!got.includes(v));
    const unexpected=got.filter(v=>!values.includes(v));
    return missing.length||unexpected.length?[{field,missing,unexpected}]:[];
  });
}

// Only RPC messages are user decisions. Tool results and injected deliveries also
// appear in the log, sometimes with role=user. Stop at the first independent turn.
export function* requests(session:SessionLike,options?:{textOnly:boolean}) {
  const events=session.eventAt&&Number.isSafeInteger(session.seq)?undefined:(session.snapshotEvents?.()??[]);
  for(let i=(events?.length??session.seq!)-1;i>=0;i--){
    const event=events?events[i]:session.eventAt!(i);
    const data=event?.data;
    if(event?.type!=='user/message'||data?.source?.kind!=='user'||!data.source.rpcId)continue;
    if(options?.textOnly&&data.content?.some(b=>b.type!=='text'))return;
    const text=data.content?.filter(b=>b.type==='text').map(b=>b.text).join('').trim();
    if(!text)return;
    yield {id:i+'/'+data.source.rpcId,text};
  }
}

export type IntentContract={
  key:string;
  question?:string;
  verify?:(plan:Record<string,unknown>,grain:string[],columns:string[],actions:string[])=>ReturnType<typeof differences>;
  verifyRows?:(rows:unknown)=>void;
};
export type IntentProvider=(session:SessionLike,domain:string,spec?:import('./request-contract.ts').RequestContract,revision?:string,stamp?:string)=>IntentContract|undefined;
