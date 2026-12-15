import type {Recipe} from './relational-composition.ts';

type Unit='percent'|'points'|'count'|'ratio'|'boolean';
type Metric={kind:'mean'|'sum'|'ratio'|'ratioOfSums';value:string;unit:Unit;divisor?:string;min?:number;max?:number;
  better?:'increase'|'decrease';bounded?:boolean;permit?:string};
type Series={keys:string[];port:string;step:number;clock:string;aligned?:boolean;metrics:Record<string,Metric>};
type Event={keys:string[];port:string;clock:string;start:string;stop:string;context:string[];
  metrics:Record<string,Metric&{source:string;clock:string}>};
export type TimeScope={series:Record<string,Series>;events?:Record<string,Event>;maxPoints?:number};
export type Formula=string|{op:'lag'|'sum'|'mean';arg:Formula;n:number}|
  {op:'add'|'sub'|'divide'|'change'|'and'|'or';left:Formula;right:Formula}|
  {op:'gt'|'gte'|'lt'|'lte'|'eq';arg:Formula;value:number;unit:Unit};
export type TimeRequest={series:string;formula:Formula;periods:number;mode:'all'|'latest'|'matches'|'subjects';offset?:number;consecutive?:number}|
  {event:string;metrics:string[];seconds:number};
type Node={field:string;unit:Unit;lookback:number};
const compare={gt:'>',gte:'>=',lt:'<',lte:'<=',eq:'='};
const binary=['add','sub','divide','change','and','or'];
const frames=['mean','sum','lag'];
function ok(condition:unknown,message:string):asserts condition {if(!condition)throw Error(message)}
function obj(x:unknown):asserts x is Record<string,unknown>{
  ok(x&&Object.getPrototypeOf(x)===Object.prototype,'INVALID_TEMPORAL');
}
function exact(x:object,...fields:string[]){
  ok(Object.keys(x).length===fields.length&&fields.every(k=>Object.hasOwn(x,k)),'INVALID_TEMPORAL');
}
function integer(value:unknown,min:number,max:number):number{
  ok(typeof value==='number'&&Number.isSafeInteger(value)&&value>=min&&value<=max,'INVALID_WINDOW');
  return value;
}
function id(s:string){
  ok(typeof s==='string'&&/^[a-z][a-z0-9_]*$/.test(s)&&!Object.hasOwn(Object.prototype,s),'INVALID_IDENTIFIER');
  return s;
}
function known<T>(dict:Record<string,T>,name:unknown):T{
  ok(typeof name==='string'&&Object.hasOwn(dict,name),'UNKNOWN_TIME_FIELD');
  return dict[id(name)];
}
function inspect(metrics:Record<string,Metric>){
  return Object.fromEntries(Object.entries(metrics).map(([field,m])=>[field,{unit:m.unit,aggregate:m.kind,
    ...(m.min!==undefined&&{min:m.min}),...(m.max!==undefined&&{max:m.max}),...(m.better&&{better:m.better})}]));
}
export function timeCatalog(scope:TimeScope){
  return {operators:[...binary,...frames,...Object.keys(compare)],series:Object.fromEntries(Object.entries(scope.series)
    .map(([k,s])=>[k,{keys:s.keys,step:s.step,metrics:inspect(s.metrics)}])),
    events:Object.fromEntries(Object.entries(scope.events??{}).map(([k,s])=>[k,{keys:s.keys,metrics:inspect(s.metrics)}]))};
}

// Aggregate each input independently. Numerators and denominators use the
// same validity mask. Missing observations are never changed into zeroes.
function aggregate(m:Metric){
  const v='s.'+id(m.value);
  let valid=v+' is not null';
  if(m.min!==undefined){ok(Number.isFinite(m.min),'INVALID_LIMIT');valid+=' and '+v+'>='+m.min}
  ok(m.min===undefined||m.max===undefined||m.min<=m.max,'INVALID_LIMIT');
  if(m.max!==undefined){ok(Number.isFinite(m.max),'INVALID_LIMIT');valid+=' and '+v+'<='+m.max}
  let value:string;
  const mask=(x:string)=>'case when '+valid+' then '+x+' end';
  if(m.kind==='ratio'||m.kind==='ratioOfSums'){
    const d='s.'+id(m.divisor!);
    valid+=' and '+d+'>0'+(m.bounded?' and '+v+'<='+d:'');
    ok(m.unit==='percent'||m.unit==='ratio','UNIT_MISMATCH');
    const scale=m.unit==='percent'?'100.0':'1.0';
    value=m.kind==='ratio'?'avg('+mask(scale+'*'+v+'/'+d)+')':
      scale+'*sum('+mask(v)+')/nullif(sum('+mask(d)+'),0)';
  }else{
    ok(m.kind==='mean'||m.kind==='sum','INVALID_METRIC');
    value=(m.kind==='mean'?'avg':'sum')+'('+mask(v)+')';
  }
  return {value:m.unit==='percent'?'round('+value+',12)':value,count:'count('+mask(v)+')'};
}

export function compileTime(scope:TimeScope,request:unknown,clock:{since:number;until:number}){
  obj(request);
  const recipes:Record<string,Recipe>={},lineage:Record<string,unknown>={};
  const bindings:Record<string,number>={};
  const steps:Record<string,unknown>={};
  const add=(name:string,op:string,sql:string,keys:string[],requires:string[]=[])=>{
    recipes[name]={sql,requires:[...new Set(requires)]};
    lineage[name]={operator:op,keys,inputs:[...new Set(Array.from(sql.matchAll(/@([a-z0-9_]+)/g),m=>m[1]))]};
  };
  if(Object.hasOwn(request,'event')){
    exact(request,'event','seconds','metrics');
    const event=known(scope.events??{},request.event);
    const width=integer(request.seconds,1,86400);
    const list=request.metrics;
    ok(Array.isArray(list)&&list.length>0&&list.length<=8&&new Set(list).size===list.length,'INVALID_METRICS');
    const keys=event.keys.map(id);
    const grain=[...keys,'at_time'];
    bindings.span=width;
    const fields=[...keys,...event.context.map(id)];
    const at=id(event.clock);
    add('time_events','ClipAdjacentIntervals','select '+fields.join(',')+','+at+' at_time,max($since,'+
      id(event.start)+','+at+'-$span) window_start,min($until,coalesce('+id(event.stop)+',$until),'+at+
      '+$span) window_end from @'+id(event.port)+' where '+at+'>=$since and '+at+'<$until',grain);
    recipes.time_events.guards=[{sql:'select 1 from @'+id(event.port)+' group by '+[...keys,at].join(',')+
      ' having count(*)>1 limit 1',code:'AMBIGUOUS_EVENT'}];
    const branches:string[]=[],cols=['e.*'],joins:string[]=[];
    for(const name of list){
      const metric=known(event.metrics,name);
      ok(metric.unit!=='boolean','UNIT_MISMATCH');
      ok(metric.better===undefined||metric.better==='increase'||metric.better==='decrease','INVALID_DIRECTION');
      const {value,count}=aggregate(metric);
      const port=id(metric.source),time='s.'+id(metric.clock);
      const on=keys.map(k=>'s.'+k+'=e.'+k).join(' and ');
      const points=grain.map(k=>'e.'+k).join(',');
      const alias='part'+branches.length;
      const branch=(side:string,condition:string)=>'select '+points+",'"+side+"' side,'"+name+"' metric,"+value+
        ' value,'+count+' samples from @time_events e left join @'+port+' s on '+on+' and '+condition+' group by '+points;
      const output='time_'+alias;
      add(output,'EventAggregate',branch('before',time+'>=e.window_start and '+time+'<e.at_time')+
        ' union all '+branch('after',time+'>=e.at_time and '+time+'<e.window_end'),[...grain,'side'],metric.permit?[id(metric.permit)]:[]);
      branches.push(output);
      for(const side of ['before','after']){
        const a=alias+side;
        joins.push(' join @'+output+' '+a+" using("+grain.join(',')+")");
        cols.push(a+'.value '+name+'_'+side);
      }
      const down=metric.better==='decrease';
      const difference=down?alias+'before.value-'+alias+'after.value':alias+'after.value-'+alias+'before.value';
      cols.push('round('+difference+',12) '+name+(metric.better?'_improvement':'_delta'));
      steps[name]={unit:metric.unit==='percent'?'points':metric.unit,op:down?'beforeMinusAfter':'afterMinusBefore',
        direction:metric.better??'unspecified'};
    }
    add('time_support','EventEvidence',branches.map(p=>'select * from @'+p).join(' union all '),grain);
    const sides=branches.flatMap((_,i)=>['before','after'].map(s=>'part'+i+s+".side='"+s+"'"));
    add('temporal','EventDifference','select '+cols.join(',')+' from @time_events e'+joins.join('')+' where '+sides.join(' and ')+
      ' order by '+grain.map(k=>'e.'+k).join(','),grain);
    return {recipes,lineage,bindings,keys:grain,description:{request,steps,...clock},support:'time_support'};
  }
  exact(request,'series','periods','mode','formula',...['offset','consecutive'].filter(k=>Object.hasOwn(request,k)));
  const s=known(scope.series,request.series);
  const step=integer(s.step,1,86400),periods=integer(request.periods,1,4096);
  const shift=integer(Object.hasOwn(request,'offset')?request.offset:0,0,4096);
  const consecutive=integer(Object.hasOwn(request,'consecutive')?request.consecutive:1,1,periods);
  const mode=request.mode;
  ok(mode==='all'||mode==='latest'||mode==='matches'||mode==='subjects','INVALID_MODE');
  const until=clock.until-shift*step,since=until-periods*step;
  ok(until%step===0&&clock.until-since<=62*86400,'INVALID_WINDOW');
  const keys=s.keys.map(id),grain=[...keys,'at_time'],by=keys.join(',');
  const sources=new Set<string>(),cache=new Map<string,Node>(),zeroChecks=new Set<string>();
  const window='partition by '+by+' order by at_time ';
  let last='time_grid',budget=48;
  function compile(x:unknown,depth=0):Node{
    ok(--budget>=0&&depth<=10,'FORMULA_LIMIT');
    if(typeof x==='string'){
      const m=known(s.metrics,x);
      sources.add(x);
      return {field:x,unit:m.unit,lookback:0};
    }
    obj(x);
    const op=x.op;
    ok(typeof op==='string','INVALID_OPERATOR');
    let unit:Unit,lookback:number,sql:string;
    const next=(v:unknown)=>compile(v,depth+1);
    if(frames.includes(op)){
      exact(x,'op','arg','n');
      const arg=next(x.arg),n=integer(x.n,1,periods);
      ok(arg.unit!=='boolean'||op==='lag','UNIT_MISMATCH');
      const distance=(op==='lag'?n:n-1);
      lookback=arg.lookback+distance;
      unit=arg.unit;
      const range=' over ('+window+'rows between '+distance+' preceding and current row)';
      sql=op==='lag'?'lag('+arg.field+','+n+') over ('+window+')':
        'case when count('+arg.field+')'+range+'='+n+' then '+(op==='mean'?'avg':'sum')+'('+arg.field+')'+range+' end';
    }else if(Object.hasOwn(compare,op)){
      exact(x,'op','arg','value','unit');
      const arg=next(x.arg);
      ok(x.unit===arg.unit&&arg.unit!=='boolean','UNIT_MISMATCH');
      ok(typeof x.value==='number'&&Number.isFinite(x.value),'INVALID_LITERAL');
      const param='threshold'+budget;
      bindings[param]=x.value;
      sql=arg.field+compare[op as keyof typeof compare]+'$'+param;
      lookback=arg.lookback;
      unit='boolean';
    }else{
      ok(binary.includes(op),'INVALID_OPERATOR');
      exact(x,'op','left','right');
      const a=next(x.left),b=next(x.right);
      lookback=Math.max(a.lookback,b.lookback);
      const logic=op==='or'||op==='and';
      ok(a.unit===b.unit&&(logic===(a.unit==='boolean')),'UNIT_MISMATCH');
      unit=a.unit;
      if(logic)sql=a.field+' '+op+' '+b.field;
      else if(op==='divide'||op==='change'){
        zeroChecks.add(b.field);
        unit=op==='divide'?'ratio':'percent';
        sql=(op==='divide'?'1.0*'+a.field:'100.0*('+a.field+'-'+b.field+')')+'/nullif('+b.field+',0)';
      }else{
        if(op==='sub'&&a.unit==='percent')unit='points';
        sql=a.field+(op==='add'?'+':'-')+b.field;
      }
    }
    const key=JSON.stringify(x);
    if(cache.has(key))return cache.get(key)!;
    const field='calc_'+cache.size,port='time_'+field;
    if(unit!=='boolean')sql='round('+sql+',12)';
    add(port,op,'select *,'+sql+' as '+field+' from @'+last,grain);
    last=port;
    const node={field,unit,lookback};
    cache.set(key,node);
    steps[field]={op,unit,formula:x};
    return node;
  }
  const root=compile(request.formula);
  const span=root.lookback+consecutive;
  ok(span<=periods,'INSUFFICIENT_WINDOW');
  ok(root.unit==='boolean'||(mode!=='matches'&&mode!=='subjects'&&consecutive===1),'BOOLEAN_REQUIRED');
  const cols:string[]=[],requires:string[]=[];
  for(const name of sources){
    const m=s.metrics[name],{value,count}=aggregate(m);
    cols.push(value+' as '+name,count+' as '+name+'_samples');
    if(m.permit)requires.push(id(m.permit));
  }
  const ts='s.'+id(s.clock);
  const bounds=ts+'>=$since and '+ts+'<$until';
  add('time_points','TimeBucket','select '+by+','+ts+'-('+ts+'%'+step+') at_time,'+cols.join(',')+
    ' from @'+id(s.port)+' s where '+bounds+' group by '+grain.join(','),grain,requires);
  if(s.aligned)recipes.time_points.guards=[{sql:'select 1 from @'+s.port+' s where '+bounds+' and '+ts+'%'+step+'<>0 limit 1',code:'MISALIGNED_TIME'}];
  const projected=[...sources].flatMap(field=>['p.'+field,'p.'+field+'_samples']);
  const maxPoints=integer(scope.maxPoints??100000,1,10000000);
  // For pointwise predicates, a gap cannot contribute a true observation.
  // Check elapsed time on the candidate run instead of filling the whole grid.
  const sparse=root.lookback===0&&(mode==='matches'||mode==='subjects');
  if(sparse){
    add('time_grid','ObservedClock','select * from @time_points',grain);
    recipes.time_grid.guards=[{sql:'select 1 from @time_points limit 1 offset '+maxPoints,code:'TIME_GRID_LIMIT'}];
  }else{
    add('time_grid','CompleteClock','select k.*,t.at_time,'+projected.join(',')+' from (select distinct '+by+' from @time_points) k cross join '+
    '(with recursive ticks(at_time) as (select $since union all select at_time+'+step+' from ticks where at_time+'+step+
    '<$until) select * from ticks) t left join @time_points p using('+grain.join(',')+')',grain);
    recipes.time_grid.guards=[{sql:'select 1 from (select distinct '+by+' from @time_points) limit 1 offset '+Math.floor(maxPoints/periods),code:'TIME_GRID_LIMIT'}];
  }
  const range=' over ('+window+'rows between '+(consecutive-1)+' preceding and current row)';
  const value=consecutive===1?root.field:'case when min('+root.field+')'+range+'=0 then 0 when count('+
    root.field+')'+range+'='+consecutive+(sparse?' and at_time-min(at_time)'+range+'='+(consecutive-1)*step:'')+' then 1 end';
  const start='at_time-'+(span-1)*step;
  add('time_results','CompleteWindow','select *,'+start+' window_start,'+value+' result from @'+last,grain);
  const where=['window_start>=$since'];
  if(mode==='latest')where.push('at_time=$until-'+step);
  if(mode==='matches'||mode==='subjects')where.push('result=1');
  const reason="case when result is not null then null "+
    (zeroChecks.size?"when "+[...zeroChecks].map(field=>field+'=0').join(' or ')+" then 'ZERO_BASE' ":'')+
    "else 'MISSING_EVIDENCE' end reason";
  const selection=grain.join(',')+',window_start,result,'+reason;
  if(mode==='subjects'){
    add('time_hits','RankMatches','select *,count(*) over (partition by '+by+') windows,'+
      'row_number() over (partition by '+by+' order by at_time desc) position from @time_results where '+
      where.join(' and '),grain);
    add('temporal','LatestMatchPerSubject','select '+selection+',windows from @time_hits where position=1 order by '+by,keys);
  }else add('temporal','SelectTime','select '+selection+' from @time_results where '+
    where.join(' and ')+' order by '+grain.join(','),grain);
  return {recipes,lineage,bindings,keys,description:{request,steps,unit:root.unit,since,until,step},support:last};
}
