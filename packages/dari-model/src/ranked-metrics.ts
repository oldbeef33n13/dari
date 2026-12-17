// A trusted producer declares its usable dimensions, measures and dependencies.
// Selection order belongs to the user. Dependencies need not be visible.
export type MetricCatalog={
  groups:Record<string,{grain:string[];prefix:string[]}>;
  metrics:Record<string,{requires:string[];drill?:boolean}>;
};
export type MetricSet={group:string; grain:string[]; visible:string[]; dependencies:string[]};
export type Ranking={
  note:string; key:string; columns:string[]; by:string; direction:'asc'|'desc'; limit:number; drills:string[];
  having?:import('./semantic-context.ts').Having; revision?:string; selection?:MetricSet; unranked?:boolean;
};

export function composeMetrics(c:MetricCatalog,group:string,visible:string[],sort?:string,click=false){
  if(!Object.hasOwn(c.groups,group)||!visible.length||new Set(visible).size!==visible.length)
    throw Error('INVALID_METRIC_SET');
  const {grain,prefix}=c.groups[group];
  const columns=[...prefix,...visible];
  if(!grain.length||grain.some((key,i)=>prefix[i]!==key)||new Set(columns).size!==columns.length)
    throw Error('INVALID_DIMENSIONS');
  const seen=new Set<string>(),active=new Set<string>();
  function visit(key:string){
    if(seen.has(key))return;
    if(!Object.hasOwn(c.metrics,key)||active.has(key))throw Error('UNPROVEN_METRIC');
    active.add(key);
    c.metrics[key].requires.forEach(visit);
    active.delete(key);
    seen.add(key);
  }
  visible.forEach(visit);
  if(sort!==undefined)visit(sort);
  const drills=click?visible.filter(k=>c.metrics[k].drill):[];
  if(click&&!drills.length)throw Error('NO_DRILL_TARGET');
  return {columns,drills,selection:{group,grain:[...grain],visible:[...visible],dependencies:[...seen]}};
}

export function validateRanking(p:Ranking,grain:string[],columns:string[]){
  if(JSON.stringify(grain)!==JSON.stringify(p.selection?.grain??[p.key])||grain[0]!==p.key||
    !grain.every(k=>p.columns.includes(k))||(!p.unranked&&(!(p.selection?.dependencies??p.columns).includes(p.by)||grain.includes(p.by)))||
    new Set(p.columns).size!==p.columns.length||JSON.stringify(columns)!==JSON.stringify(p.columns)||
    !p.drills.every(k=>columns.includes(k))||!['asc','desc'].includes(p.direction)||
    !Number.isSafeInteger(p.limit)||p.limit<1||p.limit>110)throw Error('INVALID_RANKING');
}
export function rankedRows<T extends Record<string,unknown>>(p:Ranking,rows:T[]){
  const keys=new Set<string>(),grain=p.selection?.grain??[p.key];
  const eligible=rows.filter(row=>{
    const key=JSON.stringify(grain.map(k=>row[k])),value=row[p.by];
    if(typeof row[p.key]!=='string'||!row[p.key]||keys.has(key)||p.columns.some(k=>!Object.hasOwn(row,k))||
      p.selection?.dependencies.some(k=>!Object.hasOwn(row,k))||
      (!p.unranked&&value!==null&&!Number.isFinite(value)))throw Error('INVALID_RANK_ROW');
    keys.add(key);
    if(p.having){
      const {field,op,value:threshold}=p.having,v=row[field];
      if(!p.selection?.visible.includes(field)||!Number.isSafeInteger(threshold)||threshold<0||
         !['gt','ge','lt','le','eq'].includes(op))throw Error('INVALID_HAVING');
      if(v===null)return false;
      if(typeof v!=='number'||!Number.isSafeInteger(v)||v<0)throw Error('INVALID_COUNT');
      if(!({gt:v>threshold,ge:v>=threshold,lt:v<threshold,le:v<=threshold,eq:v===threshold})[op])return false;
    }
    return p.unranked||value!==null;
  });
  if(p.unranked){
    if(eligible.length>p.limit)throw Error('GROUP_LIMIT 请缩小范围或指定排名');
    return eligible;
  }
  return eligible.sort((a,b)=>{
    const delta=(Number(a[p.by])-Number(b[p.by]))*(p.direction==='asc'?1:-1);
    if(delta)return delta;
    for(const k of grain)if(a[k]!==b[k])return a[k]===null?-1:b[k]===null?1:String(a[k])<String(b[k])?-1:1;
    return 0;
  }).slice(0,p.limit);
}
