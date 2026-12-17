import {constraintReader,type Constraints,type Expression} from './count-constraints.ts';
// Closed vocabulary, open composition. Spans are offsets in the original RPC.
// All text has to be accounted for; there is no similarity threshold or default entity.
type Words=Record<string,string[]>;
export type Selection={population:string;condition?:string};
type Question={question:string;options:Record<string,Selection|null>};
export interface Vocabulary {
  nouns:Record<string,{labels:string[];unit:string}>;
  operators:string[];
  quantifiers:string[];
  verbs?:string[];
  restrictions?:string[];
  questions?:string[];
  modifiers:string[];
  attribution?:string[];
  units?:Words;
  // Input-only classifiers by display unit. Never use a classifier to infer
  // the entity, change the output unit or override a field constraint.
  classifiers?:Words;
  groups?:Words;
  predicates?:Words;
  requiresScope?:Words;
  requiresGroup?:Words;
  qualifiers?:Words;
  references?:Record<string,RegExp[]>;
  constraints?:Constraints;
  clarification?:{
    mode:{question:string;separate:string;combined:string};
    precedence:{question:string;and:string;or:string};
  };
  connector?:string[];
  separate?:string[];
  combined?:string[];
  alternative?:string[];
  framing?:RegExp;
  decisions?:Record<string,Question>;
  manual:(text:string)=>string|undefined;
}
type Role='attributeOwner'|'condition'|'connector'|'separate'|'combined'|'alternative'|'verb'|'restriction'|'question'|'subject'|'operator'|'quantifier'|'modifier'|'unit'|'group'|'predicate'|'scope'|'requiresScope'|'requiresGroup'|'qualifier';
type Part={role:Role;value:string};
type Span=Part&{from:number;to:number;name?:string};
export type Reading={subject:string;subjects:string[];expr?:Expression;mode?:'combined'|'separate'|'ask';predicate?:string;scope?:Span;group?:string;spans:Span[]};
export function countReader(v:Vocabulary){
  const lexicon=new Map<string,Part>();
  function add(role:Role,value:string,words:string[]){
    for(const word of words){
      const existing=lexicon.get(word);
      if(!word.trim()||existing&&(existing.role!==role||existing.value!==value))throw Error('AMBIGUOUS_VOCABULARY');
      lexicon.set(word,{role,value});
    }
  }
  for(const [id,n] of Object.entries(v.nouns)){
    add('subject',id,n.labels);
    add('unit',n.unit,[n.unit]);
  }
  const classifiers=new Map<string,Set<string>>();
  for(const [unit,words] of Object.entries(v.classifiers??{})){
    if(!Object.values(v.nouns).some(n=>n.unit===unit))throw Error('UNKNOWN_DISPLAY_UNIT');
    for(const word of words)add('unit',word,[word]);
    classifiers.set(unit,new Set(words));
  }
  add('operator','count',v.operators);
  add('quantifier','count',v.quantifiers);
  add('verb','count',v.verbs??[]);
  add('restriction','',v.restrictions??[]);
  add('question','count',v.questions??[]);
  add('modifier','',v.modifiers);
  for(const role of ['connector','separate','combined','alternative'] as const)add(role,'',v[role]??[]);
  const constraints=v.constraints&&constraintReader(v.constraints);
  for(const [role,group] of Object.entries({unit:v.units,group:v.groups,predicate:v.predicates,
    requiresScope:v.requiresScope,requiresGroup:v.requiresGroup,qualifier:v.qualifiers}) as [Role,Words|undefined][]){
    for(const [id,words] of Object.entries(group??{}))add(role,id,words);
  }
  const names=Object.entries(v.references??{}).flatMap(([id,patterns])=>patterns.map(pattern=>{
    if(!pattern.source.startsWith('^')||pattern.global||pattern.sticky)throw Error('INVALID_REFERENCE');
    return {id,pattern};
  }));
  const max=Math.max(0,...Array.from(lexicon.keys(),w=>w.length));
  return (text:string,reference?:{kind:string;name:string},onGap?:(offset:number)=>void):Reading|undefined=>{
    if(!text||text.length>512||/[\p{Cc}\p{Cf}]/u.test(text))return;
    const spans:Span[]=[];
    let expr:Expression|undefined;
    const header=v.framing?.exec(text);
    let i=header?.index===0?header[0].length:0;
    while(i<text.length){
      if(/[\s,，。?!？！]/u.test(text[i])){i++;continue;}
      const rest=text.slice(i);
      const clause=constraints?.(rest);
      if(clause){
        if(expr)return;
        expr=clause.expr;
        spans.push({role:'condition',value:'',from:i,to:i+clause.size});
        i+=clause.size;
        continue;
      }
      let token:Span|undefined;
      for(let n=Math.min(max,rest.length);n>0;n--){
        const part=lexicon.get(rest.slice(0,n));
        if(part){token={...part,from:i,to:i+n};break;}
      }
      // Reference spans must be complete lexical names. Never turn an unknown
      // substring into a filter or discard it to make the rest match.
      if(!token){
        for(const {id,pattern} of names){
          const match=pattern.exec(rest);
          if(!match?.[1])continue;
          if(token)return;
          token={role:'scope',value:id,from:i,to:i+match[0].length,name:match[1]};
        }
      }
      if(!token&&reference&&rest.startsWith(reference.name))
        token={role:'scope',value:reference.kind,name:reference.name,from:i,to:i+reference.name.length};
      if(!token){onGap?.(i);return;}
      if(token.to<=i)return;
      spans.push(token);
      i=token.to;
    }
    const role=(r:Role)=>spans.filter(t=>t.role===r);
    // Attribute owner and head may name the same subject. Preserve the
    // evidence span and require an explicit attributive link before the head.
    const owners=role('subject');
    if(v.attribution&&owners.length===2&&owners[0].value===owners[1].value){
      const middle=spans.slice(spans.indexOf(owners[0])+1,spans.indexOf(owners[1]));
      if(middle[0]?.role==='condition'&&middle.slice(1).every(t=>t.role==='modifier')&&
         v.attribution.includes(text.slice(middle.at(-1)!.from,middle.at(-1)!.to)))owners[0].role='attributeOwner';
    }
    const [noun]=role('subject'),[scope]=role('scope'),[group]=role('group'),[predicate]=role('predicate');
    const [unit]=role('unit');
    const subjects=role('subject').map(s=>s.value);
    if(!noun||subjects.length>6||new Set(subjects).size!==subjects.length||role('scope').length>1||role('group').length>1||
       role('predicate').length>1||role('unit').length>1||role('qualifier').length>1)return;
    let mode:Reading['mode'];
    if(subjects.length>1){
      // Require a contiguous coordinated noun phrase. Never distribute
      // a local condition across branches separated by their own modifiers.
      const start=spans.indexOf(noun);
      if(role('connector').length!==subjects.length-1)return;
      for(let n=1;n<subjects.length;n++)
        if(spans[start+2*n-1]?.role!=='connector'||spans[start+2*n]?.role!=='subject')return;
      if(scope&&scope.from>noun.from||role('qualifier').length||predicate||group)return;
      const split=role('separate').length>0,total=role('combined').length>0;
      mode=split===total||role('alternative').length?'ask':split?'separate':'combined';
    }else if(role('connector').length||role('alternative').length||role('separate').length)return;
    const measures=role('operator'),asks=[...role('question'),...role('quantifier')],verbs=role('verb');
    if(!measures.length&&!asks.length&&!verbs.length&&mode!=='ask')return;
    if(measures.length>1||asks.length>1||verbs.length>1)return;
    for(const restrict of role('restriction')){
      const next=spans[spans.indexOf(restrict)+1];
      if(!next||!['scope','requiresScope','condition'].includes(next.role))return;
    }
    if(unit&&subjects.some(id=>{
      const output=v.nouns[id].unit;
      return unit.value!==output&&!classifiers.get(output)?.has(text.slice(unit.from,unit.to));
    }))return;
    if(role('quantifier').length&&(!unit||spans[spans.indexOf(unit)-1]?.role!=='quantifier'))return;
    if(role('requiresScope').some(t=>t.value!==scope?.value)||
       role('requiresGroup').some(t=>t.value!==group?.value)||
       role('qualifier').some(t=>t.value!==noun.value))return;
    return {subject:noun.value,subjects,mode,expr,scope,group:group?.value,predicate:predicate?.value,spans};
  };
}
