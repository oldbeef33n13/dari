// Lexical declarations and physical fields meet only through stable semantic keys.
type Comparison='eq'|'ne'|'contains'|'excludes'|'gt'|'ge'|'lt'|'le';
type Connective='and'|'or';
export type Fields=Record<string,{column:string;type:'text'|'integer';allow:Comparison[]}>;
export type Constraints={
  inheritField?:boolean;
  attributeValues?:{pattern:RegExp;field:string;op:Comparison}[];
  literalLengths?:Record<string,number>;
  fields:Record<string,string[]>;
  comparisons:Partial<Record<Comparison,string[]>>;
  joins:Partial<Record<Connective,string[]>>;
};
type Test={field:string;op:Comparison;value:string|number};
export type Expression={terms:Test[];joins:Connective[];ambiguous:boolean};

function dictionary<T extends string>(entries:Partial<Record<T,string[]>>){
  const table=new Map<string,T>();
  for(const key of Object.keys(entries) as T[])for(const word of entries[key]??[]){
    if(!word.trim()||table.has(word))throw Error('AMBIGUOUS_CONSTRAINT');
    table.set(word,key);
  }
  const words=[...table.keys()].sort((a,b)=>b.length-a.length);
  return (input:string)=>{
    const word=words.find(w=>input.startsWith(w));
    if(word)return {id:table.get(word)!,size:word.length};
  };
}

export function constraintReader(v:Constraints){
  const field=dictionary(v.fields),compare=dictionary<Comparison>(v.comparisons),join=dictionary<Connective>(v.joins);
  return (text:string)=>{
    const matches=[];
    for(const rule of v.attributeValues??[]){
      if(rule.pattern.global||rule.pattern.sticky||!rule.pattern.source.startsWith('^')||
        !Object.hasOwn(v.fields,rule.field))throw Error('INVALID_ATTRIBUTE_RULE');
      const match=rule.pattern.exec(text);
      if(match?.[1]&&/^[\p{L}\p{N}_-]{1,64}$/u.test(match[1])&&match[0].includes(match[1]))
        matches.push({size:match[0].length,expr:{terms:[{field:rule.field,op:rule.op,value:match[1]}],
          joins:[] as Connective[],ambiguous:false}});
    }
    if(matches.length)return matches.length===1?matches[0]:undefined;
    const expr:Expression={terms:[],joins:[],ambiguous:false};
    let size=0;
    function advance(n:number){
      size+=n;
      size+=text.slice(size).match(/^\s*/u)![0].length;
    }
    while(expr.terms.length<8){
      const key=field(text.slice(size));
      const fieldId:string|undefined=key?.id??(v.inheritField?expr.terms.at(-1)?.field:undefined);
      if(!fieldId)return;
      if(key)advance(key.size);
      const op=compare(text.slice(size));
      if(!op)return;
      advance(op.size);
      // Quotes are part of the grammar. No unbounded free text, identifiers,
      // escape sequences or operators can be spliced into generated programs.
      const rest=text.slice(size);
      const quoted=/^(?:“([^”]+)”|「([^」]+)」|"([^"]+)")/u.exec(rest);
      const numeric=/^-?(?:0|[1-9]\d*)(?![\d.])/u.exec(rest);
      let value:string|number;
      if(quoted){
        value=quoted[1]??quoted[2]??quoted[3];
        if(!/^[\p{L}\p{N} _-]{1,96}$/u.test(value)||!value.trim())return;
        advance(quoted[0].length);
        const suffix=Object.keys(v.literalLengths??{}).find(s=>text.startsWith(s,size));
        if(suffix){
          if(Array.from(value).length!==v.literalLengths![suffix])return;
          advance(suffix.length);
        }
      }else if(numeric){
        value=Number(numeric[0]);
        if(!Number.isSafeInteger(value))return;
        advance(numeric[0].length);
      }else return;
      expr.terms.push({field:fieldId,op:op.id,value});
      const next=join(text.slice(size));
      if(!next)return {expr,size};
      if(expr.joins.length&&expr.joins[0]!==next.id)expr.ambiguous=true;
      expr.joins.push(next.id);
      advance(next.size);
    }
  };
}

// Exclude missing values on both positive and negative comparisons.
export function compileConstraint(expr:Expression,fields:Fields|undefined,precedence?:Connective){
  if(!fields||(expr.ambiguous&&!precedence)||!expr.terms.length||expr.terms.length!==expr.joins.length+1)return;
  const tests:string[]=[];
  for(const {field,op,value} of expr.terms){
    const spec=Object.hasOwn(fields,field)?fields[field]:undefined;
    if(!spec||!spec.allow.includes(op)||!/^[a-z][a-z0-9_]*$/.test(spec.column))return;
    if(spec.type==='integer'?typeof value!=='number':typeof value!=='string')return;
    const column='d.'+spec.column,literal=JSON.stringify(value);
    const tokens={eq:'==',ne:'!=',gt:'>',ge:'>=',lt:'<',le:'<='};
    let test:string;
    if(op==='contains'||op==='excludes'){
      if(spec.type!=='text')return;
      test=(op==='contains'?'contains':'not_contains')+'('+column+', '+literal+')';
    }else{
      if(spec.type==='text'&&op!=='eq'&&op!=='ne')return;
      test=column+' '+tokens[op]+' '+literal;
    }
    tests.push('deny_none('+test+')');
  }
  const priority=precedence??expr.joins[0];
  const groups=[tests[0]];
  for(const [i,op] of expr.joins.entries()){
    if(op===priority)groups[groups.length-1]+=(op==='and'?' && ':' || ')+tests[i+1];
    else groups.push(tests[i+1]);
  }
  return groups.map(g=>'('+g+')').join(priority==='and'?' || ':' && ');
}
