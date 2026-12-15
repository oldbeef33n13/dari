import {isDeepStrictEqual} from 'node:util';
import type {DomainProvider,Rows} from './domain-runtime.ts';
import {compileExpression,describeExpressions,type ExpressionScope} from './semantic-expression.ts';
import {verifyComposition} from './composition-engine.ts';
import {planRelations,executeRelations,relationalGraph} from './relational-composition.ts';
import {compileTime,timeCatalog,type TimeScope} from './temporal-plan.ts';

type Source={
  observe?:(event:'plan'|'reuse'|'detail',rows?:number)=>void;
  populations?:Record<string,[string,string]>;
  definitions?:DomainProvider['definitions'];
  temporal?:TimeScope;
  scope?:ExpressionScope;
  db:Parameters<typeof executeRelations>[0];definition:Parameters<typeof planRelations>[0];
  bindings:Parameters<typeof executeRelations>[4];catalog:Record<string,string>;
  details:Record<string,string[]>;keys:string[];portKeys?:Record<string,string[]>;revision:string;
  prove?:(steps:string[])=>unknown;
};

// The caller owns publication and tenant isolation. The provider owns this
// private connection and binds drill keys to the actual returned row.
export function relationProvider(source:Source):DomainProvider {
  const {db,catalog,keys,revision,prove,scope}=source;
  // The connection and its single cached preflight belong to this snapshot.
  // Recheck composition on every use. Never cache rows, guards or permissions.
  const schema=()=>[db.prepare('PRAGMA main.schema_version').get()?.schema_version,
    db.prepare('PRAGMA temp.schema_version').get()?.schema_version];
  let cache:{key:unknown;schema:unknown;graph:ReturnType<typeof planRelations>}|undefined;
  return {definitions:source.definitions,revision,backend:'relational-sqlite',catalog,close:()=>db.close(),
    temporal:source.temporal&&timeCatalog(source.temporal),
    expressions:scope&&describeExpressions(scope),compile(goals,expression,temporal){
    let {definition,bindings,details}=source;
    const timed=source.temporal&&temporal!==undefined?compileTime(source.temporal,temporal,
      {since:Number(bindings.since),until:Number(bindings.until)}):undefined;
    const temporary=timed??(scope&&expression!==undefined?compileExpression(scope,expression):undefined);
    if(temporary){
      if(Object.keys(temporary.recipes).some(p=>Object.hasOwn(definition.recipes,p)||definition.sources.includes(p))||
        Object.keys(temporary.bindings).some(k=>Object.hasOwn(bindings,k)))throw Error('EXPRESSION_COLLISION');
      definition={...definition,recipes:{...definition.recipes,...temporary.recipes},
        lineage:{...definition.lineage,...temporary.lineage}};
      bindings={...bindings,...temporary.bindings};
      if(timed){
        bindings={...bindings,since:timed.description.since,until:timed.description.until};
        details={...details,temporal:[timed.support]};
      }else details={...details,expression:['expr_members']};
    }
    const targets=[...new Set([...goals,...goals.flatMap(g=>details[g]??[])])];
    const key={definition,targets,bindings};
    const reused=cache&&isDeepStrictEqual(cache.key,key);
    const graph=reused?cache!.graph:planRelations(definition,targets);
    source.observe?.(reused?'reuse':'plan');

    if(graph.status!=='Proven')throw Error(graph.code);
    const steps=graph.selected.steps.map(s=>s.id);
    const evidence={revision,bindings,definition,graph,keys,portKeys:source.portKeys,details,proof:prove?.(steps),expression,temporal};
    const version=schema();
    if(reused&&isDeepStrictEqual(cache!.schema,version)){
      verifyComposition(relationalGraph(definition,targets),graph);
    }else{
      executeRelations(db,definition,targets,graph,bindings,true);
      cache={key:structuredClone(key),schema:version,graph};
    }
    const drillable=goals.filter(g=>details[g]?.length);
    const operators=steps.filter(id=>definition.lineage?.[id]).map(id=>({id,derivation:definition.lineage![id]}));
    return {evidence,steps,drillable,operators,description:temporary?.description,run(){
      const pairs=goals.flatMap(g=>source.populations?.[g]?[{goal:g,ports:source.populations[g]}]:[]);
      const counts:Record<string,number>=expression!==undefined?{expr_base:0,expr_members:0}:
        Object.fromEntries(pairs.flatMap(({ports})=>ports.map(p=>[p,0])));
      const result=executeRelations(db,definition,targets,graph,bindings,false,{ports:goals,counts}) as Record<string,Rows>;
      const rows=Object.fromEntries(goals.map(g=>[g,result[g]]));
      const tally=([base,members]:string[])=>({eligible:counts[base],included:counts[members],filtered:counts[base]-counts[members]});
      const coverage=expression!==undefined?tally(['expr_base','expr_members']):
        pairs.length?Object.fromEntries(pairs.map(({goal,ports})=>[goal,tally(ports)])):undefined;
      return {rows,coverage,drill(goal,point){
        const ports=details[goal];
        const select=(port:string)=>{
          const dimensions=timed?.keys??source.portKeys?.[port]??keys;
          if(!dimensions.length||dimensions.some(k=>!Object.hasOwn(point,k)))throw Error('INVALID_POINT');
          const range:[number,number]|undefined=timed&&!dimensions.includes('at_time')?
            [Number(point.window_start),Number(point.at_time)]:undefined;
          const where=Object.fromEntries(dimensions.map(k=>[k,point[k]]));
          const selected=executeRelations(db,definition,targets,graph,bindings,false,{ports:[port],where,range})[port];
          source.observe?.('detail',selected.length);
          return range?selected.sort((a,b)=>Number(a.at_time)-Number(b.at_time)):selected;
        };
        return ports.length===1?select(ports[0]):Object.fromEntries(ports.map(p=>[p,select(p)]));
      }};
    }};
  }};
}
