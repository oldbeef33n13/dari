import {solveComposition,verifyComposition} from './composition-engine.ts';
import type {DatabaseSync} from 'node:sqlite';
export {lowerSemantics} from './semantic-plan.ts';

// Only the installed domain supplies SQL. @names denote ports, $names are bound
// scalar values. No model response is interpreted as SQL or as a column name.
export type Recipe={sql:string;requires?:string[];loses?:string[];cost?:number;output?:string;
  guards?:{sql:string;code:string}[];
  population?:{port:string;keys:string[];subject:string}};
type Definition={sources:string[];recipes:Record<string,Recipe>;permissions:string[];preserve:string[];
  lineage?:Record<string,unknown>};
type Bindings=Record<string,string|number>;
const ident=/^[a-z][a-z0-9_]*$/;
const ref=/@([a-z][a-z0-9_]*)/g;
export function relationalGraph(def:Definition,targets:string[]){
  const rules=Object.entries(def.recipes).map(([id,{sql,output=id,population,guards=[],...conditions}])=>{
    if(!ident.test(output)||!/^select\s/i.test(sql))throw Error('INVALID_RECIPE');
    const inputs=[...new Set([sql,...guards.map(g=>g.sql)].flatMap(s=>Array.from(s.matchAll(ref),m=>m[1])))];
    return {id,inputs,output,...conditions};
  });
  if(!def.sources.every(x=>ident.test(x)))throw Error('INVALID_SOURCE');
  return {sources:def.sources,rules,targets,permissions:def.permissions,preserve:def.preserve};
}
export function planRelations(def:Definition,targets:string[]){
  return solveComposition(relationalGraph(def,targets));
}

// Each port materializes once inside a private snapshot. Roll back on success
// as well as failure so no temporary table outlives the request.
export function executeRelations(db:DatabaseSync,def:Definition,targets:string[],proof:unknown,bindings:Bindings,checkOnly=false,
  read?:{ports:string[];where?:Record<string,unknown>;range?:[number,number];counts?:Record<string,number>}){
  const graph=relationalGraph(def,targets);
  verifyComposition(graph,proof);
  const selected=proof as Extract<ReturnType<typeof solveComposition>,{status:'Proven'}>;
  db.exec('SAVEPOINT composition');
  try {
    for(const step of selected.selected.steps){
      const {sql:template,population,guards=[]}=def.recipes[step.id];
      const paramsFor=(sql:string)=>Object.fromEntries(Array.from(sql.matchAll(/\$([a-zA-Z]\w*)/g),([key,name])=>{
        if(!Object.hasOwn(bindings,name))throw Error('MISSING_BINDING '+name);
        return [key,bindings[name]];
      }));
      for(const guard of guards){
        const statement=db.prepare(guard.sql.replace(ref,'"$1"'));
        const values=paramsFor(guard.sql);
        if(!checkOnly&&statement.get(values))throw Error(guard.code);
      }
      if(population&&!checkOnly){
        const {port,keys,subject}=population;
        if(db.prepare(`select 1 from ${port} group by ${keys.join(',')} having count(*)<>count(distinct ${subject})`).get())
          throw Error('FAN_OUT '+port);
      }
      const sql=template.replace(ref,'"$1"');
      const params=paramsFor(sql);
      db.prepare('CREATE TEMP TABLE "' + step.output + '" AS '+(checkOnly?'SELECT * FROM ('+sql+') LIMIT 0':sql)).run(params);
    }
    if(checkOnly)return {};
    if(read?.counts){
      for(const port of Object.keys(read.counts)){
        if(!ident.test(port)||!selected.selected.steps.some(step=>step.output===port))throw Error('INVALID_PORT');
        read.counts[port]=Number(db.prepare('SELECT count(*) AS n FROM "'+port+'"').get()?.n);
      }
    }
    return Object.fromEntries((read?.ports??targets).map(t=>{
      if(!targets.includes(t)||!ident.test(t))throw Error('INVALID_PORT');
      const terms:string[]=[],args:(string|number|null)[]=[];
      for(const [key,value] of Object.entries(read?.where??{})){
        if(!ident.test(key)||!(value===null||typeof value==='string'||typeof value==='number'))throw Error('INVALID_POINT');
        terms.push('"'+key+'" IS ?');
        args.push(value as string|number|null);
      }
      if(read?.range){terms.push('at_time between ? and ?');args.push(...read.range)}
      const sql='SELECT * FROM "'+t+'"'+(terms.length?' WHERE '+terms.join(' AND '):'');
      return [t,db.prepare(sql).all(...args).map(row=>({...row}))];
    }));
  } finally {
    db.exec('ROLLBACK TO composition; RELEASE composition');
  }
}

// Aggregate each subject exactly once. Missing witnesses stay in the base.
// Arguments below are trusted schema names, never user text.
export function populationShare(port:string,keys:string[],subject:string,flag:string){
  if(!keys.length||![port,...keys,subject,flag].every(x=>ident.test(x)))throw Error('INVALID_KEYS');
  const group=keys.join(',');
  return {sql:`select ${group}, count(*) as total, sum(${flag} is true) as hits,
    sum(${flag} is null) as unknown, 1.0*sum(${flag} is true)/count(*) as share
    from @${port} group by ${group}`,population:{port,keys,subject}};
}

export function asOf(samples:string,history:string,subject:string,field:string){
  if(![samples,history,subject,field].every(x=>ident.test(x)))throw Error('INVALID_KEYS');
  return {sql:`select r.*,h.${field} from @${samples} r join @${history} h using(${subject})
    where r.ts>=h.start and (h.stop is null or r.ts<h.stop)`,requires:['unique_interval']};
}

// The left population owns the denominator. Unknown secondary observations
// are reported separately, even for members below the primary threshold.
export function combineFlags(keys:string[],base:{port:string;flag:string},
  witness:{port:string;flag:string;fields:string[]}){
  const {fields}=witness;
  if(!keys.length||![...keys,base.port,base.flag,witness.port,witness.flag,...fields].every(x=>ident.test(x)))
    throw Error('INVALID_KEYS');
  const columns=[witness.flag,...fields].map(x=>'b.'+x).join(',');
  return {sql:`select a.*,${columns},case when b.${witness.flag} is not null
    then a.${base.flag} and b.${witness.flag} end hit
    from @${base.port} a left join @${witness.port} b using(${keys.join(',')})`};
}

export function ratioOfSums(n:string,d:string){
  if(![n,d].every(x=>ident.test(x)))throw Error('INVALID_MEASURE');
  return `1.0*sum(${n})/nullif(sum(${d}),0)`;
}

export function weightedMean(value:string,weight:string){
  if(![value,weight].every(x=>ident.test(x)))throw Error('INVALID_MEASURE');
  return `1.0*sum(${value}*${weight})/nullif(sum(case when ${value} is not null then ${weight} end),0)`;
}
