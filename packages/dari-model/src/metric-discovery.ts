import {isDeepStrictEqual} from 'node:util';
import type {Ranking} from './ranked-metrics.ts';

export type MetricLanguage={
  subject:string[]; dimensions:Record<string,string[]>; groups:Record<string,string[]>;
  concepts:{id:string;words:string[];kind:'count'|'share'}[];
  units:Record<'count'|'share',string[]>; connectors:string[]; drill:string[]; drillNouns?:string[];
  order:Record<'asc'|'desc',string[]>; display:string[];
};
type Slot={type:'metric'|'dimension'|'subject'|'drill'|'drillNoun'|'order'|'display'|'unit';key:string;word:string};
export type Discovery={catalog:string;request?:string};
type Reading={group:string;visible:string[];click:boolean;order?:{by:string;direction:'asc'|'desc';limit:number};catalog:string};
export function discoverMetrics(language:MetricLanguage){
  const lexicon=new Map<string,Slot[]>();
  function add(type:Slot['type'],key:string,words:string[]){
    for(const word of words){
      if(!word)throw Error('EMPTY_TERM');
      const group=lexicon.get(word)??[];
      if(!group.some(g=>g.key===key&&g.type===type))group.push({type,key,word});
      lexicon.set(word,group);
    }
  }
  add('subject','',language.subject);
  add('display','',language.display);
  add('drill','',language.drill);
  add('drillNoun','',language.drillNouns??[]);
  for(const [key,words] of Object.entries(language.dimensions))add('dimension',key,words);
  for(const [key,words] of Object.entries(language.order))add('order',key,words);
  for(const [key,words] of Object.entries(language.units))add('unit',key,words);
  const stems=new Map<string,Map<string,Set<string>>>();
  for(const {id,words,kind} of language.concepts){
    add('metric',id,words);
    for(const word of words)for(const unit of language.units[kind]){
      if(!word.endsWith(unit)||word===unit)continue;
      const stem=word.slice(0,-unit.length);
      const kinds=stems.get(stem)??new Map<string,Set<string>>();
      const ids=kinds.get(kind)??new Set<string>();
      ids.add(id);kinds.set(kind,ids);stems.set(stem,kinds);
    }
  }
  const longest=(a:string,b:string)=>b.length-a.length;
  const terms=[...new Set([...lexicon.keys(),...stems.keys(),...language.connectors])].sort(longest);
  const ambiguity={question:'请确认指标、分组和筛选条件，当前无法完整验证这些要求。'};
  return (text:string):Reading|{question:string}|undefined=>{
    if(!language.subject.some(s=>text.includes(s)))return;
    const dims=new Set<string>(),mentions:string[]=[],evidence=new Set<string>();
    let subject=false,click=false,pendingDrill=false,by='',limit=0,direction:'asc'|'desc'|undefined;
    let stem='',prior='',display=-1,orderIndex=-1,unknown=false;
    let rest=text.replace(/[\s，,。？！?!、：:；;“”「」]/gu,'');
    // Lexical coverage precedes disambiguation. An unknown clause may
    // describe a different capability, even after a known metric or order.
    const rank=/^前([1-9]\d{0,2}|[一二三四五六七八九十])(?:名|组|个)?/;
    for(let tail=rest;tail;){
      const token=tail.match(rank)?.[0]??terms.find(w=>tail.startsWith(w));
      if(!token)return;
      tail=tail.slice(token.length);
    }
    while(rest){
      const top=rest.match(rank);
      if(top){
        if(limit)unknown=true;
        limit=Number(top[1])||'零一二三四五六七八九十'.indexOf(top[1]);
        rest=rest.slice(top[0].length);continue;
      }
      const word=terms.find(w=>rest.startsWith(w));
      if(!word){unknown=true;rest=rest.slice(1);continue;}
      rest=rest.slice(word.length);
      const entries=lexicon.get(word);
      if(!entries){
        if(stems.has(word)){
          if(stem)unknown=true;
          stem=word;
        }
        continue;
      }
      if(entries.length!==1)return ambiguity;
      const {type,key}=entries[0];
      if(type==='subject')subject=true;
      if(type==='dimension')dims.add(key);
      if(type==='display')display=mentions.length;
      if(type==='drill'){click=true;pendingDrill=false;}
      if(type==='drillNoun'&&!click)pendingDrill=true;
      if(pendingDrill&&type!=='drillNoun')unknown=true;
      if(type==='order'){
        if(direction||!mentions.length)return ambiguity;
        direction=key as 'asc'|'desc';orderIndex=mentions.length-1;by=mentions[orderIndex];
      }
      if(type==='metric'||type==='unit'){
        let id=key;
        if(type==='unit'){
          if(!stem&&!prior){unknown=true;continue;}
          const ids=stems.get(stem||prior)?.get(key);
          if(ids?.size!==1)return ambiguity;
          id=[...ids][0];prior=stem||prior;stem='';
        }else{
          if(stem)return ambiguity;
          prior='';
        }
        evidence.add(id);mentions.push(id);
      }
    }
    if(!subject||!mentions.length||!dims.size)return;
    if(unknown||stem||pendingDrill)return ambiguity;
    const groups=Object.entries(language.groups).filter(([,keys])=>keys.length===dims.size&&keys.every(k=>dims.has(k)));
    if(groups.length!==1)return ambiguity;
    if(!!limit!==!!direction||limit>110)return {question:'请确认排名依据、方向和前几名，最多支持 110 组。'};
    // An explicit display list after the ranking or an earlier occurrence
    // identifies a sort-only mention. Never infer a missing measure.
    const visible=mentions.filter((id,i)=>i!==orderIndex||!(display>i||mentions.indexOf(id)!==i));
    if(!visible.length||new Set(visible).size!==visible.length)return ambiguity;
    const catalog=JSON.stringify({groups:language.groups,metrics:language.concepts.filter(c=>evidence.has(c.id))
      .map(c=>[c.id,c.words[0],c.kind])});
    return {group:groups[0][0],visible,click,catalog,...(direction&&{order:{by,direction,limit}})};
  };
}

const string={type:'string'};
export const metricSchema={type:'object',additionalProperties:false,required:['request','scope','group','metrics','drill'],
  properties:{request:string,scope:string,group:string,metrics:{type:'array',items:string,minItems:1,maxItems:64},
    drill:{type:'boolean'},order:{type:'object',additionalProperties:false,required:['by','direction','limit'],
      properties:{by:string,direction:{type:'string',enum:['asc','desc']},limit:{type:'integer',minimum:1,maximum:110}}}}};
export function matchesMetrics(plan:{scope:string;ranking?:Ranking;discovery?:Discovery},candidate:unknown){
  const r=plan.ranking,s=r?.selection,request=plan.discovery?.request;
  return !!(r&&s&&request&&isDeepStrictEqual(candidate,{request,scope:plan.scope,group:s.group,metrics:s.visible,
    drill:r.drills.length>0,...(!r.unranked&&{order:{by:r.by,direction:r.direction,limit:r.limit}})}));
}
