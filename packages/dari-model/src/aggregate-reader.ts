import type {Vocabulary,Population} from './inventory.ts';
import {constraintReader,type Expression} from './count-constraints.ts';
import {generateQuery,type AggregateLanguage,type AggregateOp,type SemanticQueryPlan} from './query-plan.ts';
import type {Decision} from './native-route.ts';

type Token={role:'subject'|'op'|'field'|'group'|'split'|'modifier'|'direction';value:string};
export function aggregateReader(populations:Record<string,Population>,v:Vocabulary,x:AggregateLanguage){
  if(!x.order.asc||!x.order.desc||x.order.asc===x.order.desc||
    new Set(Object.values(x.labels)).size!==Object.keys(x.labels).length)throw Error('INVALID_AGGREGATE_OPTIONS');
  const tokens=new Map<string,Token>();
  function add(role:Token['role'],value:string,words:string[]){
    for(const word of words){
      const other=tokens.get(word);
      if(!word.trim()||other&&(other.role!==role||other.value!==value))throw Error('AMBIGUOUS_QUERY_WORD');
      tokens.set(word,{role,value});
    }
  }
  for(const [id,n] of Object.entries(v.nouns))add('subject',id,n.labels);
  for(const [key,words] of Object.entries(x.fields))add('field',key,words);
  for(const [key,words] of Object.entries(x.operations))add('op',key,words);
  for(const [key,words] of Object.entries(x.direction))add('direction',key,words);
  add('group','',x.group);
  add('split','',x.split?.words??[]);
  add('modifier','',[...v.modifiers,...x.modifiers,...v.questions??[]]);
  if(!x.rank.source.startsWith('^')||x.rank.global||x.rank.sticky)throw Error('INVALID_RANK');
  const words=[...tokens.keys()].sort((a,b)=>b.length-a.length);
  const constraints=v.constraints&&constraintReader(v.constraints);
  const unsupported:Decision={kind:'manual',proofRequired:true,reason:x.unsupported};
  return (text:string,choice?:string):Decision|undefined=>{
    if(!text||text.length>512||/[\p{Cc}\p{Cf}]/u.test(text))return;
    let subject:string|undefined,field:string|undefined,axis:string|undefined;
    let operation:AggregateOp|undefined,direction:'asc'|'desc'|undefined,limit:number|undefined;
    let where:Expression|undefined,pending=false,invalid=false,split=false;
    for(let i=0;i<text.length;){
      if(/[\s,，。?!？！]/u.test(text[i])){i++;continue;}
      const rest=text.slice(i);
      const rank=x.rank.exec(rest);
      if(rank?.[0]){
        if(limit!==undefined||pending)invalid=true;
        limit=Number(rank[1]);
        i+=rank[0].length;continue;
      }
      const clause=constraints?.(rest);
      if(clause){
        if(where||pending)invalid=true;
        where=clause.expr;i+=clause.size;continue;
      }
      const word=words.find(w=>rest.startsWith(w));
      if(!word)return; // The grammar does not own a partially covered expression.
      const {role,value}=tokens.get(word)!;
      i+=word.length;
      if(pending&&role!=='field')invalid=true;
      switch(role){
        case 'group': if(axis||pending)invalid=true;pending=true;break;
        case 'split': split=true;break;
        case 'subject': if(subject)invalid=true;subject=value;break;
        case 'field': if(pending){axis=value;pending=false;}else{if(field)invalid=true;field=value;}break;
        case 'op': if(operation)invalid=true;operation=value as AggregateOp;break;
        case 'direction': if(direction)invalid=true;direction=value as 'asc'|'desc';break;
      }
    }
    if(!subject||!Object.hasOwn(populations,subject)||!populations[subject].aggregate)return;
    // Leave ordinary inventory counts, existing grouped routes and unrelated
    // questions untouched. A condition's field is never a requested measure.
    if(!axis&&!field)return;
    if(invalid&&!axis&&!operation)return;
    if(invalid||pending||(!axis&&(direction||limit!==undefined)))return unsupported;
    if(split&&!axis&&x.split){
      if(!operation||where?.ambiguous)return unsupported;
      const dimensions=Object.entries(populations[subject].aggregate!.dimensions);
      const options=[...dimensions.map(([,d])=>d.label),x.split.overall];
      if(options.length<2||new Set(options).size!==options.length)return unsupported;
      if(!choice||!options.includes(choice))return {kind:'confirm',question:x.split.question,choices:options};
      axis=dimensions.find(([,d])=>d.label===choice)?.[0];
    }
    const askOrder=!!axis&&limit!==undefined&&!direction;
    if(Number(askOrder)+Number(!operation&&!!field)+Number(!!where?.ambiguous)>1)return unsupported;
    if(!operation&&field){
      const measures=populations[subject].aggregate!.measures;
      const allowed=Object.hasOwn(measures,field)?measures[field].allow:[];
      const selected=allowed.find(op=>x.labels[op]===choice);
      if(!selected)return allowed.length>1?{kind:'confirm',question:x.choose,choices:allowed.map(op=>x.labels[op])}:unsupported;
      operation=selected;
    }
    if(!operation||operation==='group_count'&&(!axis||field)||operation!=='group_count'&&!field)return unsupported;
    if(askOrder){
      const {question,asc,desc}=x.order;
      if(choice!==asc&&choice!==desc)return {kind:'confirm',question,choices:[desc,asc]};
      direction=choice===asc?'asc':'desc';
    }
    let precedence:'and'|'or'|undefined;
    if(where?.ambiguous){
      const q=v.clarification?.precedence;
      if(!q)return unsupported;
      if(choice!==q.and&&choice!==q.or)return {kind:'confirm',question:q.question,choices:[q.and,q.or]};
      precedence=choice===q.and?'and':'or';
    }
    const plan:SemanticQueryPlan={
      subjects:[subject],where,precedence,
      ...(operation==='group_count'?{operation}:{operation,field:field!}),
      ...(axis?{layout:'table',group:{field:axis,direction:direction??x.order.defaultDisplay,limit}}:{layout:'scalar'})
    };
    return generateQuery(plan,populations,v,x)??unsupported;
  };
}
