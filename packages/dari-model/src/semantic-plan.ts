import type {Recipe} from './relational-composition.ts';
import type {ExpressionFields,ExpressionScope} from './semantic-expression.ts';

type Dataset={identity:string[];fields:string[];source?:string};
type Relation={from:string;to:string;on:Record<string,string>;kind:'one'|'many'|'interval';
  start?:string;stop?:string;permit?:string};
type Stream={source:string;clock:string;dimensions?:string[]};
type Measure={stream:string;value:string;aggregate:'mean'|'meanRatio'|'ratioOfSums'|'max'|'sum';
  divisor?:string;range?:[number,number];bounded?:boolean;as:string;flag?:string;above?:string|number;
  child?:string;count?:string;totals?:boolean;permit?:string};
type Share={missing?:'separate'|'logical';base:string;witness?:string;members?:string};
type Rollup={base:string;weight:string;as:string};
export type SemanticModel={
  current?:{table:string;population:string};
  expressions?:ExpressionFields;
  datasets:Record<string,Dataset>;relations:Relation[];streams:Record<string,Stream>;
  group:string[];subject:string;subjectKey:string[];measures:Record<string,Measure>;
  exists:Record<string,{base:string;peak:string;count:string}>;
  shares:Record<string,Share>;rollups:Record<string,Rollup>;
};
type Shape={keys:string[];flag:string;value:string;child?:string;fields:string[]};
type Explanation={reading?:string;fields?:string[];above?:string|number;operator:string;keys:string[];inputs:string[];missing?:string;retained?:string;joins?:string[]};

function ensure(ok:unknown,code:string):asserts ok {if(!ok)throw Error(code)}
function id(s:string){
  ensure(typeof s==='string'&&/^[a-z][a-z0-9_]*$/.test(s)&&!Object.hasOwn(Object.prototype,s),'INVALID_IDENTIFIER');
  return s;
}
function names(xs:string[]){
  ensure(Array.isArray(xs)&&xs.length&&new Set(xs).size===xs.length,'INVALID_GRAIN');
  return xs.map(id);
}
function literal(n:number){ensure(Number.isFinite(n),'INVALID_NUMBER');return String(n)}
const same=(a:string[],b:string[])=>a.length===b.length&&a.every(x=>b.includes(x));

// The only physical language emitted here is a closed set of SQLite expressions.
// No SQL expression, predicate or identifier fragment is copied from an intent.
export function lowerSemantics(input:SemanticModel){
  const {datasets,relations,group,subject}=input;
  const grain=names([...names(group),id(subject)]);
  const current=input.current;
  if(current){
    ensure(!group.includes('day')&&!!input.expressions&&
      [input.streams,input.measures,input.exists,input.shares,input.rollups,input.expressions.metrics,input.relations]
        .every(x=>Object.keys(x).length===0),'INVALID_CURRENT');
    id(current.population);
    const source=datasets[id(current.table)];
    ensure(source&&same(source.identity,input.subjectKey)&&grain.every(k=>source.fields.includes(k)),'INCOMPLETE_IDENTITY');
  }else ensure(group.includes('day'),'DAY_REQUIRED');
  ensure(names(input.subjectKey).includes(subject)&&input.subjectKey.every(k=>grain.includes(k)),'INCOMPLETE_IDENTITY');
  const recipes:Record<string,Recipe>={};
  const lineage:Record<string,Explanation>={};
  const details:Record<string,string[]>={};
  const shapes=new Map<string,Shape>();
  const fields=new Map<string,string[]>();
  for(const [name,d] of Object.entries(datasets)){
    fields.set(id(name),names(d.fields));
    ensure(names(d.identity).every(k=>d.fields.includes(k)),'MISSING_IDENTITY');
    if(d.source){
      ensure(!Object.hasOwn(datasets,id(d.source)),'DUPLICATE_PORT');
      recipes[name]={sql:'select '+d.fields.join(',')+' from @'+d.source};
      lineage[name]={operator:'Project',keys:d.identity,inputs:[d.source]};
    }
  }
  function requireField(port:string,column:string){
    ensure(fields.get(id(port))?.includes(id(column)),'UNKNOWN_FIELD');
  }
  function emit(name:string,recipe:Recipe,info:Explanation,columns:string[]){
    ensure(!fields.has(id(name)),'DUPLICATE_PORT');
    fields.set(name,names(columns));
    recipes[name]=recipe;
    lineage[name]=info;
  }
  function validateEdge(e:Relation){
    const keys=names(Object.keys(e.on)),target=names(Object.values(e.on));
    for(const k of keys)requireField(e.from,k);
    for(const k of target)requireField(e.to,k);
    ensure(['one','many','interval'].includes(e.kind)&&Object.hasOwn(datasets,e.to),'INVALID_RELATION');
    if(e.kind==='interval'){
      requireField(e.to,e.start!);requireField(e.to,e.stop!);
      ensure(e.start!==e.stop,'INVALID_INTERVAL');
      target.push(e.start!);
    }
    if(e.kind!=='many')ensure(same(names(target),datasets[e.to].identity),'UNPROVEN_CARDINALITY');
  }
  // Enumerate simple paths to the requested attribute, never choose by
  // declaration order. A many edge cannot preserve the input sample grain.
  function route(source:string,field:string){
    const paths:Relation[][]=[];
    let budget=512;
    function search(at:string,seen:string[],path:Relation[]){
      ensure(--budget>=0,'PATH_LIMIT');
      if(fields.get(at)?.includes(field)){paths.push(path);return}
      for(const edge of relations.filter(e=>e.from===at&&e.kind!=='many'&&!seen.includes(e.to))){
        validateEdge(edge);
        search(edge.to,[...seen,edge.to],[...path,edge]);
      }
    }
    search(source,[source],[]);
    ensure(paths.length===1,paths.length?'AMBIGUOUS_PATH':'NO_SAFE_PATH');
    return paths[0];
  }

  // Shared prefixes use one join. A left join plus a cardinality assertion
  // detects a missing lookup as well as overlapping temporal assignments.
  function expand(source:string,dimensions:string[],keys:string[],clock?:string){
    const select=['t0.*'],extra:string[]=[],joins:string[]=[],permits=new Set<string>();
    const guards:NonNullable<Recipe['guards']>=[];
    const aliases=new Map<string,string>();
    const window=clock?' where t0.'+clock+'>=$since and t0.'+clock+'<$until':'';
    let from=' from @'+source+' t0';
    for(const column of dimensions){
      const path=route(source,id(column));
      if(!path.length)continue;
      let alias='t0',prefix='';
      for(const edge of path){
        prefix+='/'+relations.indexOf(edge);
        if(aliases.has(prefix)){alias=aliases.get(prefix)!;continue}
        const next='t'+(aliases.size+1);
        aliases.set(prefix,next);
        const terms=Object.entries(edge.on).map(([k,v])=>alias+'.'+k+'='+next+'.'+v);
        if(edge.kind==='interval'){
          ensure(clock,'MISSING_CLOCK');
          terms.push('t0.'+clock+'>='+next+'.'+edge.start,
            '('+next+'.'+edge.stop+' is null or t0.'+clock+'<'+next+'.'+edge.stop+')');
        }
        if(edge.permit)permits.add(id(edge.permit));
        from+=' left join @'+edge.to+' '+next+' on '+terms.join(' and ');
        alias=next;
        joins.push(edge.kind+' '+edge.from+' → '+edge.to);
        guards.push({sql:'select 1'+from+window+' group by '+keys.map(k=>'t0.'+k).join(',')+
          ' having count(*)<>1 or count('+alias+'.'+datasets[edge.to].identity[0]+')<>1 limit 1',
          code:edge.kind==='interval'?'INVALID_RESIDENCE':'INVALID_LOOKUP'});
      }
      select.push(alias+'.'+column+' as '+column);
      extra.push(column);
    }
    if(clock){
      select.push("date(t0."+clock+",'unixepoch') day");extra.push('day');
      const keysPresent=grain.map(k=>'p.'+k+' is null').join(' or ');
      guards.push({sql:'select 1 from (select '+select.join(',')+from+window+') p where '+keysPresent+' limit 1',
        code:'MISSING_GRAIN'});
    }
    return {select,from:from+window,extra,joins,guards,requires:[...permits]};
  }

  for(const [name,s] of Object.entries(input.streams)){
    requireField(s.source,s.clock);
    const keys=datasets[s.source]?.identity;
    ensure(keys?.includes(s.clock),'UNPROVEN_SAMPLE_KEY');
    const requested=new Set([...grain,...(s.dimensions??[])]);
    requested.delete('day');
    const x=expand(s.source,[...requested],keys,s.clock);
    emit(name,{sql:'select '+x.select.join(',')+x.from,guards:x.guards,requires:x.requires},
      {operator:'Window',keys,inputs:[s.source],joins:x.joins},[...fields.get(s.source)!,...x.extra]);
  }

  for(const [name,m] of Object.entries(input.measures)){
    ensure(Object.hasOwn(input.streams,m.stream),'UNKNOWN_STREAM');
    const keys=names(m.child?[...grain,m.child]:grain);
    for(const k of [...keys,m.value])requireField(m.stream,k);
    const v=m.value;
    const predicates=[v+' is not null'];
    if(m.range){
      const [lo,hi]=m.range;
      ensure(lo<=hi,'INVALID_RANGE');
      predicates.push(v+' between '+literal(lo)+' and '+literal(hi));
    }
    let expression:string;
    const extras:Record<string,string>={};
    if(m.aggregate==='mean'||m.aggregate==='max'||m.aggregate==='sum'){
      ensure(!m.divisor&&!m.totals&&!m.bounded,'INVALID_MEASURE');
      expression=(m.aggregate==='mean'?'avg':m.aggregate)+'('+v+')';
    }else{
      ensure(m.aggregate==='meanRatio'||m.aggregate==='ratioOfSums','INVALID_MEASURE');
      const d=m.divisor!;
      requireField(m.stream,d);
      ensure(v!==d,'INVALID_MEASURE');
      predicates.push(d+'>0',v+'>=0');
      if(m.bounded)predicates.push(v+'<='+d);
      expression=m.aggregate==='meanRatio'?'avg(1.0*'+v+'/'+d+')':'1.0*sum('+v+')/nullif(sum('+d+'),0)';
      if(m.totals){extras[v]='sum('+v+')';extras[d]='sum('+d+')'}
    }
    if(m.count){
      ensure(!Object.hasOwn(extras,id(m.count)),'DUPLICATE_COLUMN');
      extras[m.count]='count(*)';
    }
    ensure((m.above===undefined)===(m.flag===undefined),'INVALID_THRESHOLD');
    const threshold=m.above===undefined?null:typeof m.above==='string'?'$'+id(m.above):literal(m.above);
    const columns=[...keys,expression+' as '+id(m.as),...(threshold?[expression+'>'+threshold+' as '+id(m.flag!)]:[]),
      ...Object.entries(extras).map(([k,v])=>v+' as '+k)];
    const cols=[...keys,m.as,...(m.flag?[m.flag]:[]),...Object.keys(extras)];
    emit(name,{sql:'select '+columns.join(',')+' from @'+m.stream+' where '+predicates.join(' and ')+' group by '+keys.join(','),
      requires:m.permit?[id(m.permit)]:[]},{operator:m.aggregate,keys,inputs:[m.stream],...(m.above!==undefined&&{above:m.above,reading:m.as,fields:[m.value,...(m.divisor?[m.divisor]:[])]})},cols);
    shapes.set(name,{keys,value:m.as,flag:m.flag??'',fields:cols,child:m.child});
  }

  for(const [name,e] of Object.entries(input.exists)){
    const base=shapes.get(e.base);
    ensure(base?.child&&same(base.keys,[...grain,base.child]),'CHILD_GRAIN_REQUIRED');
    ensure(base.flag,'MISSING_FLAG');
    const columns=[...grain,id(e.peak),base.flag,id(e.count)];
    emit(name,{sql:'select '+grain.join(',')+',max('+base.value+') as '+e.peak+',max('+base.flag+') as '+base.flag+
      ',count(*) as '+e.count+' from @'+e.base+' group by '+grain.join(',')},
      {operator:'Exists',keys:grain,inputs:[e.base],reading:e.peak},columns);
    shapes.set(name,{keys:grain,value:e.peak,flag:base.flag,fields:columns});
  }
  function population(port:string){
    const m=shapes.get(port);
    ensure(m&&same(m.keys,grain),'SUBJECT_GRAIN_REQUIRED');
    return m;
  }
  for(const [name,r] of Object.entries(input.rollups)){
    const m=population(r.base);
    const x=expand(r.base,[id(r.weight)],grain);
    const v=m.value,w=r.weight;
    const source=' from (select '+x.select.join(',')+x.from+')';
    const sum='sum('+w+')';
    emit(name,{sql:'select '+group.join(',')+',avg('+v+') as '+v+',1.0*sum('+v+'*'+w+')/nullif('+sum+',0) as '+
      id(r.as)+source+' group by '+group.join(','),requires:x.requires,
      guards:[...x.guards,{sql:'select 1'+source+' where '+w+' is null or '+w+'<=0 limit 1',code:'INVALID_WEIGHT'}]},
      {operator:'SubjectAndWeightedMean',keys:group,inputs:[r.base],joins:x.joins,retained:r.base},[...group,v,r.as]);
    details[name]=[r.base];
  }
  for(const [name,s] of Object.entries(input.shares)){
    const left=population(s.base);
    ensure(left.flag,'MISSING_FLAG');
    let port=s.base,flag=left.flag;
    if(s.witness){
      const right=population(s.witness);
      ensure(right.flag,'MISSING_FLAG');
      const additions=right.fields.filter(k=>!grain.includes(k));
      port=id(s.members??name+'_members');
      flag='hit';
      const missing=s.missing??'separate';
      ensure(['logical','separate'].includes(missing),'INVALID_MISSING');
      const test='a.'+left.flag+' and b.'+right.flag;
      const predicate=missing==='logical'?test:'case when b.'+right.flag+' is not null then '+test+' end';
      emit(port,{sql:'select a.*,'+additions.map(k=>'b.'+k).join(',')+','+predicate+' hit from @'+s.base+
        ' a left join @'+s.witness+' b using('+grain.join(',')+')'},
        {operator:'LeftWitness',missing,keys:grain,inputs:[s.base,s.witness],retained:s.base},[...left.fields,...additions,flag]);
    }
    const hits='sum('+flag+' is true)';
    emit(name,{sql:'select '+group.join(',')+',count(*) total,'+hits+' hits,sum('+flag+' is null) unknown,1.0*'+hits+
      '/count(*) share from @'+port+' group by '+group.join(','),population:{port,subject,keys:group}},
      {operator:'PopulationShare',keys:group,inputs:[port],retained:port},[...group,'total','hits','unknown','share']);
    details[name]=[port];
  }
  for(const edge of relations)validateEdge(edge);
  let scope:ExpressionScope|undefined;
  if(input.expressions){
    const exposed:ExpressionScope['fields']={};
    function checkName(name:string){
      ensure(!grain.includes(id(name))&&!Object.hasOwn(exposed,name)&&!name.startsWith('test_')&&name!=='hit','INVALID_FIELD');
    }
    for(const [name,f] of Object.entries(input.expressions.metrics)){
      checkName(name);
      const {value}=population(f.port);
      const factor=f.factor??1;
      ensure((['count','percent'].includes(f.unit)||/^unit:[a-zA-Z][a-zA-Z0-9_]{0,30}$/.test(f.unit))&&Number.isFinite(factor)&&factor>0,'INVALID_UNIT');
      exposed[name]={...f,column:value,factor,keys:grain};
    }
    for(const [name,f] of Object.entries(input.expressions.attributes??{})){
      checkName(name);
      requireField(f.table,f.column);
      const keys=datasets[f.table]?.identity;
      ensure(keys&&same(keys,input.subjectKey),'INCOMPLETE_IDENTITY');
      if(current)ensure(f.table===current.table&&name!==current.population,'INVALID_CURRENT');
      if(f.values!==undefined)ensure(Array.isArray(f.values)&&f.values.length>0&&f.values.every(v=>typeof v==='string'&&v.length>0)&&
        new Set(f.values).size===f.values.length,'INVALID_ENUM');
      exposed[name]={values:f.values,port:f.table,column:f.column,unit:'text',label:f.label,factor:1,keys};
    }
    scope={group,subject,fields:exposed,current};
  }
  return {recipes,details,lineage,scope};
}
