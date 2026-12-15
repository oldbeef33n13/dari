import {compileExpression,type Expression} from './semantic-expression.ts';
import {DatabaseSync} from 'node:sqlite';
import {createHash} from 'node:crypto';
import {relationProvider} from './relation-provider.ts';
import type {Publication} from './domain-runtime.ts';
import {lowerSemantics,type SemanticModel} from './semantic-plan.ts';

type Manifest=Omit<Parameters<typeof relationProvider>[0],'db'|'revision'|'prove'> & {
  id:string;version:string;
  tables:Record<string,{columns:Record<string,'text'|'integer'|'real'>;identity:string[];optional?:string[]}>;
};
type Snapshot=Record<string,Record<string,string|number|null>[]>;
const symbol=/^[a-z][a-z0-9_]*$/;

// For trusted installed manifests only. Every table is scoped before recipes
// run. SQL cannot be installed by a discovery or execution request.
export function snapshotPublication(manifest:Manifest,data:Snapshot):Publication{
  return publish(manifest,data,false);
}
export type SemanticManifest=Pick<Manifest,'id'|'version'|'tables'|'catalog'|'bindings'|'temporal'|'definitions'> & {
  indicators?:Record<string,Expression>;
  semantics:Omit<SemanticModel,'datasets'>;permissions:string[];
};
export function semanticPublication(manifest:SemanticManifest,data:Snapshot):Publication{
  const {tables,semantics,permissions,catalog,id,version}=manifest;
  const bindings={...manifest.bindings};
  const {since,until}=bindings;
  if(semantics.current){
    if(manifest.temporal||since!==undefined||until!==undefined)throw Error('INVALID_CURRENT');
  }else if(typeof since!=='number'||typeof until!=='number'||!Number.isSafeInteger(since)||
    !Number.isSafeInteger(until)||since>=until)throw Error('INVALID_WINDOW');
  const datasets=Object.fromEntries(Object.entries(tables).map(([k,t])=>
    [k,{identity:t.identity,fields:Object.keys(t.columns).filter(n=>n!=='tenant_id')}]));
  const {recipes,details,lineage,scope}=lowerSemantics({...semantics,datasets});
  for(const field of Object.values(semantics.expressions?.attributes??{})){
    if(tables[field.table].columns[field.column]!=='text')throw Error('INVALID_ATTRIBUTE');
  }
  for(const stream of Object.values(semantics.streams)){
    if(tables[stream.source].columns[stream.clock]!=='integer')throw Error('INVALID_CLOCK');
  }
  for(const m of Object.values(semantics.measures)){
    const columns=tables[semantics.streams[m.stream].source].columns;
    const numeric=(key:string)=>['real','integer'].includes(columns[key]);
    if(!numeric(m.value)||m.divisor&&!numeric(m.divisor))throw Error('INVALID_MEASURE_TYPE');
    if(typeof m.above==='string'&&!Number.isFinite(bindings[m.above]))throw Error('INVALID_THRESHOLD');
  }
  const populations:Record<string,[string,string]>={};
  for(const [target,expression] of Object.entries(manifest.indicators??{})){
    if(!scope||!Object.hasOwn(catalog,target)||['expression','temporal'].includes(target))throw Error('INVALID_INDICATOR');
    const compiled=compileExpression(scope,expression,target);
    if(Object.keys(compiled.recipes).some(k=>Object.hasOwn(recipes,k)||Object.hasOwn(tables,k))||
       Object.keys(compiled.bindings).some(k=>Object.hasOwn(bindings,k)))throw Error('EXPRESSION_COLLISION');
    Object.assign(recipes,compiled.recipes);
    Object.assign(lineage,compiled.lineage);
    Object.assign(bindings,compiled.bindings);
    details[target]=[compiled.membersPort];
    populations[target]=[compiled.basePort,compiled.membersPort];
  }
  if(Object.keys(catalog).some(k=>!Object.hasOwn(recipes,k)))throw Error('UNKNOWN_GOAL');
  return publish({populations,definitions:manifest.definitions,id,version,tables,catalog,bindings,details,keys:semantics.group,scope,temporal:manifest.temporal,
    definition:{sources:Object.keys(tables),recipes,lineage,permissions,preserve:[]}},data,true);
}
function publish(manifest:Manifest,data:Snapshot,deduplicate:boolean):Publication{
  const m=structuredClone(manifest);
  const sources=Object.keys(m.tables);
  if(sources.length!==m.definition.sources.length||sources.some(k=>!m.definition.sources.includes(k)))
    throw Error('INVALID_SOURCES');
  return {id:m.id,version:m.version,open(tenant){
    const db=new DatabaseSync(':memory:');
    try{
      const hash=createHash('sha256').update(JSON.stringify([m,tenant]));
      for(const [name,{columns,identity,optional=[]}] of Object.entries(m.tables)){
        const keys=Object.keys(columns);
        if(!symbol.test(name)||!keys.every(k=>symbol.test(k)&&['text','integer','real'].includes(columns[k]))||
          columns.tenant_id!=='text'||!identity.length||!identity.every(k=>keys.includes(k)&&k!=='tenant_id'))
          throw Error('INVALID_TABLE');
        const fields=keys.map(k=>'"'+k+'" '+columns[k]);
        db.exec('create table "'+name+'" ('+fields.join(',')+',primary key(tenant_id,'+identity.join(',')+')) strict');
        const insert=db.prepare('insert into "'+name+'" values ('+keys.map(()=>'?').join(',')+')');
        const enums=Object.values(m.scope?.fields??{}).filter(f=>f.port===name&&f.values);
        const seen=new Set<string>();
        for(const row of data[name]){
          if(row.tenant_id!==tenant)continue;
          for(const f of enums){
            if(f.values&&row[f.column]!=null&&!f.values.includes(String(row[f.column])))throw Error('UNKNOWN_ENUM');
          }
          const values=keys.map(k=>optional.includes(k)&&!Object.hasOwn(row,k)?null:row[k]);
          if(values.some(x=>x!==null&&typeof x!=='string'&&!Number.isFinite(x)))throw Error('INVALID_VALUE');
          const fact=JSON.stringify(values);
          if(deduplicate){
            if(seen.has(fact))continue;
            seen.add(fact);
          }
          insert.run(...values);
          hash.update(fact);
        }
      }
      return relationProvider({...structuredClone(m),db,revision:hash.digest('hex')});
    }catch(e){db.close();throw e}
  }};
}
