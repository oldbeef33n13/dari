import {createHash} from 'node:crypto';
import {verifyShare} from './metric-reduction.ts';

// A finite, nullable classification of one identity at one grain.
// Null is a distinct category, including in differences and denominators.
export type Category=string|null;
export type Formula={kind:'count';members:Category[]}|{kind:'share';numerator:string;denominator:string};
export type Registered={id:`m_${string}`;label:string;requires:string[];formula:Formula};
function fail():never{throw Error('INVALID_METRIC_REGISTRY');}
function object(value:unknown,keys:string[]){
  if(!value||typeof value!=='object'||Array.isArray(value)||
    Object.keys(value).length!==keys.length||keys.some(k=>!Object.hasOwn(value,k)))fail();
  return value as Record<string,unknown>;
}
function word(x:unknown):string{
  if(typeof x!=='string'||!/^\p{L}[\p{L}\p{N}_]{0,39}$/u.test(x))fail();
  return x;
}
export function registerExpressions(domain:Category[],seeds:Record<string,Category[]>,n:unknown,x:unknown,
  reserved:string[]=[]){
  const definitions=object(n,['version','metrics']),terms=object(x,['version','aliases','questions']);
  if(definitions.version!==1||terms.version!==1||!Array.isArray(definitions.metrics)||definitions.metrics.length>64||
    !Array.isArray(terms.aliases)||!Array.isArray(terms.questions)||terms.aliases.length+terms.questions.length>256||
    !domain.length||new Set(domain).size!==domain.length)fail();
  const pending=new Map<string,{label:string;op:string;args:string[]}>();
  for(const entry of definitions.metrics){
    const {id,label,op,args}=object(entry,['id','label','op','args']);
    if(typeof id!=='string'||!/^m_[a-z][a-z0-9_]{0,30}$/.test(id)||Object.hasOwn(seeds,id)||pending.has(id)||
      !Array.isArray(args)||!args.length||args.length>32)fail();
    pending.set(id,{label:word(label),op:word(op),args:args.map(word)});
  }
  const visiting=new Set<string>(),compiled=new Map<string,Formula>(),entries=new Map<string,Registered>();
  for(const [key,members] of Object.entries(seeds)){
    if(members.some(v=>!domain.includes(v)))fail();
    compiled.set(key,{kind:'count',members});
  }
  function resolve(id:string):Formula{
    const cached=compiled.get(id);
    if(cached)return cached;
    const def=pending.get(id);
    if(!def||visiting.has(id))fail();
    visiting.add(id);
    const {op,args,label}=def;
    let formula:Formula;
    if(op==='members'){
      if(new Set(args).size!==args.length||args.some(a=>!domain.includes(a)))fail();
      formula={kind:'count',members:args};
    }else{
      if(args.length!==2)fail();
      const a=resolve(args[0]),b=resolve(args[1]);
      if(a.kind!=='count'||b.kind!=='count')fail();
      if(op==='ratio'){
        if(!b.members.length||a.members.some(v=>!b.members.includes(v)))fail();
        formula={kind:'share',numerator:args[0],denominator:args[1]};
      }else{
        if(!['difference','union','intersection'].includes(op))fail();
        const members=domain.filter(v=>{
          const left=a.members.includes(v),right=b.members.includes(v);
          return op==='difference'?left&&!right:op==='union'?left||right:left&&right;
        });
        formula={kind:'count',members};
      }
    }
    visiting.delete(id);
    compiled.set(id,formula);
    entries.set(id,{id:id as Registered['id'],label,formula,requires:op==='members'?[]:args});
    return formula;
  }
  for(const id of pending.keys())resolve(id);
  const used=new Set(reserved),aliases=new Map<string,string>(),questions=new Map<string,string>();
  function claim(label:string){if(used.has(label))fail();used.add(label);}
  for(const {id,label} of entries.values()){claim(label);aliases.set(label,id);}
  for(const alias of terms.aliases){
    const {term,id}=object(alias,['term','id']);
    const name=word(term);claim(name);
    if(typeof id!=='string'||!entries.has(id))fail();
    aliases.set(name,id);
  }
  for(const item of terms.questions){
    const {term,question}=object(item,['term','question']);
    const name=word(term);claim(name);
    if(typeof question!=='string'||!/^[-\p{L}\p{N}，、。？（） ]{2,160}$/u.test(question))fail();
    questions.set(name,question);
  }
  for(const term of aliases.keys())for(const open of questions.keys())
    if(term.includes(open))fail();
  const revision=createHash('sha256').update(JSON.stringify([domain,seeds,n,x])).digest('hex');
  return {entries,aliases,questions,revision};
}

export function checkExpressions(entries:Map<string,Registered>,keys:string[],row:Record<string,unknown>){
  for(const key of keys){
    const expr=entries.get(key)?.formula;
    if(!expr)continue;
    const value=row[key];
    if(expr.kind==='share')verifyShare(row[expr.numerator],row[expr.denominator],value);
    else if(typeof value!=='number'||!Number.isSafeInteger(value)||value<0)throw Error('INVALID_METRIC_COUNT');
  }
}
