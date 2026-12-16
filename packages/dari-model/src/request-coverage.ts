import type {RequestContract} from './request-contract.ts';

type Words=Record<string,string[]>;
export type CoverageRules={
  syntax:string[];follow:string[];links:Record<string,string>;
  after?:Words;phrases?:Words;replace?:Words;targets?:Words;
};
type Span={start:number;end:number;item:string;proof?:string};
type Token={word:string;item:string;proof?:string;pattern?:RegExp;slot?:string;term?:boolean};
const cache=new WeakMap<RequestContract,Token[]>();
export function vocabulary(spec:RequestContract){
  const c=spec.coverage;
  const tokens:Token[]=[];
  function add(item:string,words:string[],proof?:string,slot?:string,marker?:string){
    for(const word of words){
      const token:Token={word,item,proof,slot,term:words===spec.terms[item]};
      if(marker&&word.includes(marker)){
        const pieces=word.split(marker).map(s=>s.replace(/[.*+?^${}()|[\]\\]/g,'\\$&'));
        if(!pieces[0]||pieces.length>3||pieces.slice(1,-1).includes(''))throw Error('INVALID_REQUEST_CONTRACT');
        token.pattern=new RegExp('^'+pieces.join(marker==='{n}'?'[0-9]{1,8}(?:[.][0-9]{1,6})?':'[a-zA-Z0-9_:-]{1,64}'));
      }
      tokens.push(token);
    }
  }
  for(const [id,words] of Object.entries(spec.terms))add(id,words,c.links[id]);
  for(const [id,words] of Object.entries(c.phrases??{}))add(id,words,c.links[id]);
  for(const [id,words] of Object.entries(c.targets??{}))add(id,words,c.links[id],undefined,'{id}');
  for(const [slot,words] of Object.entries(c.replace??{}))add('$replaced',words,undefined,slot,'{n}');
  add('$action',spec.actions);
  add('$syntax',c.syntax);
  cache.set(spec,tokens);
  return tokens;
}

// Positions refer to the original trimmed user message, in UTF-16 units.
// Never strip operators, unknown punctuation or unrecognized numbers.
export function cover(spec:RequestContract,source:string,answers:Map<string,string>,scope?:string){
  const offsets:number[]=[];
  const q=source.replace(/\s/g,'');
  for(let i=0;i<source.length;i++)if(!/\s/.test(source[i]))offsets.push(i);
  const spans:Span[]=[],gaps:{start:number;end:number}[]=[];
  const tokens=cache.get(spec)??vocabulary(spec);
  const replaced=new Set<string>();
  let last=-1;
  for(let i=0;i<q.length;){
    if(/[，,。？、?！!；;]/.test(q[i])){i++;continue}
    let best:Token|undefined,size=0;
    if(i===0&&scope&&q.startsWith(scope)){
      best={item:'$scope',word:scope,proof:'scope'};size=scope.length;
    }
    for(const t of tokens){
      if(t.slot&&(!answers.has(t.slot)||replaced.has(t.slot)))continue;
      const len=t.pattern?t.pattern.exec(q.slice(i))?.[0].length??0:q.startsWith(t.word,i)?t.word.length:0;
      if(len>size){best=t;size=len}
    }
    const start=offsets[i];
    if(!best){
      if(last===i)gaps.at(-1)!.end=start+1;
      else gaps.push({start,end:start+1});
      last=++i;continue;
    }
    if(best.slot)replaced.add(best.slot);
    // Some values are meaningful only next to the measure they constrain.
    const predecessors=best.term||best.slot?spec.coverage.after?.[best.slot??best.item]:undefined;
    if(predecessors&&!predecessors.some(w=>q.endsWith(w,i))){
      gaps.push({start,end:offsets[i+size-1]+1});
    }
    i+=size;
    spans.push({start,end:offsets[i-1]+1,item:best.item,proof:best.slot?spec.coverage.links[answers.get(best.slot)!]:best.proof});
  }
  return {spans,gaps,replies:[...answers].map(([slot,item])=>({slot,item,proof:spec.coverage.links[item]}))};
}
