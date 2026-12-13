import {parse,type Node} from '@local/dari-core';
import type {SessionLike} from './host.ts';

// A tool retry, a clarification, and the Answer injected by DARI are not
// new user requests. An actual follow-up, even with identical text, is.
function requestId(session:SessionLike){
 if(!session.eventAt||!Number.isSafeInteger(session.seq))return;
 for(let i=session.seq!-1;i>=0;i--){
  const event=session.eventAt(i);
  if(event?.type==='user/message'&&event.data?.source?.kind==='user')
   return event.data.source.rpcId??event.seq;
 }
}

// Explorations append new bindings and replace the Answer with the new
// step. A changed visualization/interaction on the same rows is a retry.
function increment(before:string,after:string){
 if(before===after)return false;
 const steps=(nodes:Node[])=>nodes.filter(n=>n.declarationKind==='data'||n.declarationKind==='report');
 const previous=steps(parse(before)),nodes=parse(after),next=steps(nodes);
 if(!previous.length||next.length<=previous.length)return false;
 const signature=(node:Node)=>JSON.stringify(node,(key,v)=>key==='at'||key==='end'?undefined:v);
 if(previous.some((n,i)=>signature(n)!==signature(next[i])))return false;
 const added=new Set(next.slice(previous.length).map(n=>n.name));
 let fresh=false,repeated=false;
 JSON.stringify(nodes.find(n=>n.declarationKind==='answer'),(_,v)=>{
  if(v?.k==='ref'&&v.path?.length){
   if(added.has(v.path[0]))fresh=true;
   else if(previous.some(n=>n.name===v.path[0]))repeated=true;
  }
  return v;
 });
 return fresh&&!repeated;
}

export function answerDelivery(){
 const requests=new WeakMap<SessionLike,{id:string|number;busy?:boolean;source?:string;messageId?:string}>();
 return function reserve(session:SessionLike,source:string){
  const id=requestId(session);
  if(id===undefined)return;
  let state=requests.get(session);
  if(!state||state.id!==id){state={id};requests.set(session,state);}
  if(state.busy)return {notice:'本轮正在正式交付，请等待原调用完成。没有重复执行。'};
  if(state.source&&!increment(state.source,source))return {
   notice:'本轮已交付 Answer '+state.messageId+'。未执行改稿，未重复投递。请依据原回执说明实际能力和限制，勿重试。'
  };
  state.busy=true;
  return {
   delivered(messageId:string){state.source=source;state.messageId=messageId;},
   release(){state.busy=false;}
  };
 };
}
