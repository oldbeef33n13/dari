// This projection is private to one model request. The frozen session stays replayable.
export type WindowGrant={rpc:string;hint:string;receipts:Set<string>};
type Message={
  role:string;id?:string;source?:{kind:string;rpcId?:string;callId?:string};
  content:{type:string;id?:string;name?:string}[];toolCallId?:string;isError?:boolean;
};
const user=(m:Message,kind:string)=>m.role==='user'&&m.source?.kind===kind;
const textOnly=(m:Message)=>m.content.every(b=>b.type==='text');
const managed=new Set(['dari_answer','dari_plan_metrics']);

export function projectHistory(input:unknown[],grant:WindowGrant){
  const messages=input as Message[];
  const current=messages.findLastIndex(m=>user(m,'user'));
  if(current<1||messages[current].source?.rpcId!==grant.rpc||!textOnly(messages[current]))return;
  const hint=messages.findLastIndex(m=>user(m,'dari-route')&&m.id===grant.hint);
  if(hint<=current)return;
  // A subsequent tool error, manual lookup or clarification may require full context.
  for(const m of messages.slice(current)){
    if(m.role==='tool'&&m.isError||m.content.some(b=>b.type==='tool-call'&&!managed.has(b.name??'')))return;
  }
  const omit=new Set<number>(),used=new Set<string>();
  let bytes=0;
  for(let i=3;i<current;i++){
    const card=messages[i];
    if(!user(card,'push-to-user')||!card.id||!grant.receipts.has(card.id))continue;
    if(used.has(card.id))return;
    used.add(card.id);
    const [route,assistant,tool]=messages.slice(i-3,i);
    const calls=assistant.content.filter(b=>b.type==='tool-call');
    if(!user(route,'dari-route')||!textOnly(route)||assistant.role!=='assistant'||
       calls.length!==1||!calls[0].id||!managed.has(calls[0].name??'')||
       assistant.content.some(b=>!['reasoning','tool-call'].includes(b.type))||
       tool.role!=='tool'||tool.isError!==false||tool.toolCallId!==calls[0].id||
       tool.source?.callId!==calls[0].id||!textOnly(tool)||!textOnly(card))continue;
    const final=messages[i+1];
    const direct=user(final,'user');
    if(!direct&&(final.role!=='assistant'||!final.content.some(b=>b.type==='text')||
       final.content.some(b=>!['reasoning','text'].includes(b.type))))continue;
    // Direct answers keep the delivery marker in lieu of an assistant postscript.
    for(let j=i-3;j<=(direct?i-1:i);j++){
      omit.add(j);
      bytes+=Buffer.byteLength(JSON.stringify(messages[j]));
    }
  }
  if(!omit.size)return;
  return {messages:messages.filter((_,i)=>!omit.has(i)),removed:omit.size,bytes};
}

// Only a matched native receipt can start a post-delivery request. Keep the
// original prompt, decisions, user replies, draft, diagnostics and final data.
export function afterDelivery(input:unknown[],delivery:string){
  const messages=input as Message[];
  const card=messages.at(-1);
  if(!card||!user(card,'push-to-user')||card.id!==delivery||!textOnly(card))return;
  const current=messages.findLastIndex(m=>user(m,'user'));
  if(current<0||!textOnly(messages[current]))return;
  const tail=messages.slice(current+1,-1);
  if(tail.some(m=>user(m,'push-to-user')))return;
  const last=tail.at(-1),submit=tail.at(-2);
  if(!last||!submit||last.role!=='tool'||last.isError!==false||!textOnly(last)||
    !last.toolCallId||last.toolCallId!==last.source?.callId||submit.role!=='assistant')return;
  const calls=submit.content.filter(b=>b.type==='tool-call');
  if(calls.length!==1||calls[0].id!==last.toolCallId||calls[0].name!=='dari_submit')return;
  const receipt=(last.content[0] as {text?:string})?.text;
  if(!receipt?.startsWith('Succeed\n-------\n- answer message: '+delivery+'\n'))return;
  return omitLookups(messages,current,messages.length-3);
}

// A successful check makes earlier read-only discovery redundant for the
// next submission step. Keep the source, hints and diagnostics. Re-check on
// submission still runs independently against the current workspace.
export function afterCheck(input:unknown[]){
  const messages=input as Message[];
  const current=messages.findLastIndex(m=>user(m,'user'));
  const t=messages.at(-1),a=messages.at(-2);
  if(current<0||!textOnly(messages[current])||!t||!a||a.role!=='assistant'||
    t.role!=='tool'||t.isError!==false||!t.toolCallId||t.toolCallId!==t.source?.callId||
    !textOnly(t)||!(t.content[0] as {text?:string})?.text?.startsWith('Succeed\n-------\n'))return;
  const calls=a.content.filter(b=>b.type==='tool-call');
  if(calls.length!==1||calls[0].id!==t.toolCallId||calls[0].name!=='dari_check')return;
  const turn=messages.slice(current+1,-2);
  if(turn.some(m=>user(m,'push-to-user'))||!turn.some(m=>m.role==='assistant'&&
    m.content.some(b=>b.type==='tool-call'&&(b.name==='write'||b.name==='edit'))))return;
  const result=omitLookups(messages,current,messages.length-2);
  return result.removed?result:undefined;
}

function omitLookups(messages:Message[],current:number,end:number){
  const omit=new Set<number>();
  for(let i=current+1;i<end-1;i++){
    const a=messages[i],t=messages[i+1];
    if(a.role!=='assistant'||a.content.some(b=>b.type!=='reasoning'&&b.type!=='tool-call')||
      t.role!=='tool'||t.isError!==false||!textOnly(t))continue;
    const reads=a.content.filter(b=>b.type==='tool-call');
    if(reads.length!==1||!reads[0].id||reads[0].id!==t.toolCallId||t.toolCallId!==t.source?.callId||
      !['dari_kg_discover','dari_kg_info'].includes(reads[0].name??''))continue;
    omit.add(i);omit.add(i+1);
  }
  const bytes=[...omit].reduce((s,i)=>s+Buffer.byteLength(JSON.stringify(messages[i])),0);
  return {messages:messages.filter((_,i)=>!omit.has(i)),removed:omit.size,bytes};
}
