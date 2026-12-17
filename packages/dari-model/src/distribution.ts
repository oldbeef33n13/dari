import type {Decision} from './native-route.ts';
import type {ToolExec} from './host.ts';
import type {createIntegration} from './dari-integration.ts';

type Dimension={column:string;optional:boolean;label:string;words:string[];total:string};
export type Distribution={
  subject:string[];scope:RegExp;scopeQuestion:string;op:string[];glue:string[];
  source:string;identity:string;dimensions:Record<string,Dimension>;root:string;
  scopeRows:(scope:string)=>string;authorize:(name:string,exec:ToolExec)=>Promise<unknown>;
  note:string;missing:string;
};
export type Rollup={depth:number;label?:string;missing:string};
const valid=/^[a-z][a-z0-9_]*$/;
export function distributionReader(n:Distribution){
  if(n.scope.global||n.scope.sticky||!n.scope.source.startsWith('^')||!n.missing||!valid.test(n.identity)||!Object.hasOwn(n.dimensions,n.root)||!/^\w+(::\w+)+$/.test(n.source))
    throw Error('INVALID_POPULATION');
  const index=new Map<string,string>();
  function add(words:string[],role:string){
    for(const word of words){
      if(!word.trim()||index.has(word)&&index.get(word)!==role)throw Error('AMBIGUOUS_TERM');
      index.set(word,role);
    }
  }
  add(n.subject,'@subject');add(n.op,'@op');add(n.glue,'@glue');
  for(const [key,d] of Object.entries(n.dimensions)){
    if(!valid.test(key)||!/^(d|s)\.[a-z][a-z0-9_]*$/.test(d.column)||!d.label||!d.total)throw Error('INVALID_DIMENSION');
    add(d.words,key);
  }
  const words=[...index.keys()].sort((a,b)=>b.length-a.length);
  const read=(text:string,choice?:string):Decision|undefined=>{
    if(text.length>512||!n.op.some(w=>text.includes(w))||!n.subject.some(w=>text.includes(w)))return;
    const match=text.match(n.scope);
    const scope=match?.[1]??choice;
    const dims:string[]=[],levels:number[]=[],unknown:string[]=[];
    let subjects=0,last='',nested=false,trailing=false;
    let q=text.slice(match?.[0].length??0);
    while(q){
      if(/^[\s，,、。？！?!：:]/u.test(q)){q=q.slice(1);continue;}
      const word=words.find(w=>q.startsWith(w));
      if(!word){unknown.push(q[0]);q=q.slice(1);continue;}
      q=q.slice(word.length);
      const role=index.get(word)!;
      trailing=role==='@glue';
      if(trailing)continue;
      if(role==='@subject')subjects++;
      else if(role==='@op')levels.push(dims.length);
      else if(!dims.includes(role))dims.push(role);
      else if(last!=='@op'||role!==dims.at(-1)||nested)unknown.push(word);
      else nested=true;
      last=role;
    }
    if(!levels.length||subjects!==1)return;
    if(trailing||unknown.length||dims[0]!==n.root||dims.length<2||dims.length>3||last!=='@op'||
       !(levels.length===1||levels.length===2&&levels[0]===2&&levels[1]===3)){
      const terms=dims.slice(0,6).map(k=>n.dimensions[k].label);
      return {kind:'manual',reason:'仅定位到以下维度，尚未证明完整要求。'+JSON.stringify(terms)+
        '。保留全部条件，仅按需发现缺少的概念，再读取对应知识点。口径不明确先询问，不交付部分答案。'};
    }
    if(levels.length===2&&!nested){
      const [a,b]=dims.slice(1).map(k=>n.dimensions[k].label);
      return {kind:'confirm',choices:[],question:'请确认是分别按'+a+'和'+b+'独立统计，还是在每个'+a+'下统计'+b+'？'};
    }
    const accepts=(s:string)=>s.match(n.scope)?.[1]===s;
    if(!scope||!accepts(scope))return {kind:'confirm',question:n.scopeQuestion,choices:[],accepts};
    return lower(scope,dims,levels.length===2);
  };
  function lower(scope:string,dims:string[],nested:boolean):Extract<Decision,{kind:'query'}>|undefined{
    if(scope.match(n.scope)?.[1]!==scope||dims[0]!==n.root||dims.length<2||dims.length>3||
      nested&&dims.length!==3||dims.some(k=>!Object.hasOwn(n.dimensions,k)))return;
    const fields=dims.map(k=>n.dimensions[k]);
    if(new Set(fields.map(d=>d.column)).size!==fields.length)throw Error('DUPLICATE_DIMENSION');
    const keys=fields.map((_,i)=>'k'+i);
    const project=(alias:string)=>keys.map(k=>k+':'+alias+'.'+k).join(',');
    const bind=fields.map((d,i)=>keys[i]+':'+(d.optional?'allow_none('+d.column+')':d.column));
    const label=nested?fields.at(-2)!.total:undefined;
    const labels=fields.map((d,i)=>keys[i]+':'+JSON.stringify(d.label));
    const source=`data result=query_remote! {
let d=from(${n.source});
${n.scopeRows(scope)}
let g=scoped |> group_by({${bind.join(',')},identity:d.${n.identity}});
let p=g |> project({${project('g')},identity:g.identity});
let h=p |> group_by({${project('p')}});
let c=h |> project({${project('h')},n:count()});
c |> order_by(${keys.map(k=>'asc(c.'+k+')').join(',')}) |> truncate(110)
};
answer tree! { Answer [p [${JSON.stringify(n.note)}],Table(data=result,spec={columns:[${keys.map(k=>'$.'+k).join(',')},$.n],labels:{${labels.join(',')},n:${JSON.stringify(fields.at(-1)!.total)}}})] };`;
    return {kind:'query',frame:{scope,subject:n.source,group:dims.join('/'),levels:dims,metrics:nested?['subtotal','count']:['count'],drill:false},capability:'distribution/'+dims.join('/'),source,
      authorize:async exec=>{await n.authorize(scope,exec);},
      contract:{reference:source,branches:[{source:n.source,filters:1,distinct:true,
        hierarchy:{columns:fields.map(d=>d.column),optional:fields.map(d=>d.optional),identity:n.identity}}]},
      rollup:{depth:keys.length,label,missing:n.missing}};
  }
  return Object.assign(read,{lower});
}

export function subtotal(rows:Record<string,unknown>[],r:Rollup){
  const keys=Array.from({length:r.depth},(_,i)=>'k'+i);
  const sums=new Map<string,number>(),seen=new Set<string>();
  const groups=rows.map(row=>{
    const values=keys.map(k=>row[k]);
    const id=JSON.stringify(values),group=JSON.stringify(values.slice(0,-1));
    if(values[0]==null||values.some(x=>x===undefined)||seen.has(id)||typeof row.n!=='number'||
       !Number.isSafeInteger(row.n)||row.n<1)throw Error('INVALID_GROUP');
    seen.add(id);
    const sum=(sums.get(group)??0)+row.n;
    if(!Number.isSafeInteger(sum))throw Error('INVALID_TOTAL');
    sums.set(group,sum);
    return group;
  });
  return rows.map((row,i)=>{
    const out={...row};
    for(const k of keys){
      if(row[k]===r.missing)throw Error('AMBIGUOUS_MISSING_LABEL');
      if(row[k]===null)out[k]=r.missing;
    }
    if(r.label)out.subtotal=sums.get(groups[i]);
    return out;
  });
}

// A presentation subtotal is never a measure to be summed again.
export function withRollup(backend:Awaited<ReturnType<typeof createIntegration>>,r:Rollup){
  const host=backend.options.host;
  const executor:typeof backend.executor={...backend.executor,execute(plan,params){
    const page=backend.executor.execute(plan,params,true);
    if(page.total!==page.rows.length)throw Error('INCOMPLETE_GROUPS 请缩小范围后再查询');
    return page;
  }};
  const renderFigure:typeof host.renderFigure=(name,spec,rows,fields,nodes,preview)=>{
    if(name!=='Table')throw Error('INVALID_PRESENTATION');
    const shown=subtotal(rows,r);
    const extend=(s:Record<string,unknown>)=>{
      if(!r.label)return s;
      const columns=[...(s.columns as string[])];
      columns.splice(r.depth-1,0,'subtotal');
      return {...s,columns,labels:{...(s.labels as object),subtotal:r.label}};
    };
    return host.renderFigure(name,extend(spec),shown,r.label?{...fields,subtotal:fields.n}:fields,nodes,
      preview?.alternateSpec?{...preview,alternateSpec:extend(preview.alternateSpec)}:preview);
  };
  return {...backend,executor,options:{...backend.options,host:{...host,renderFigure}}};
}
