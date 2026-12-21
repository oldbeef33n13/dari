import {pivotSql} from './sqlite-pivot.ts';
import {DatabaseSync} from 'node:sqlite';
import {registerCalendarFunctions,registerSqliteRegexp} from '@local/dari-core';
import type {ModelCheckPort,ModelExecutionPort,RemoteResult,Type,BoundaryTieResult,SqlRow} from '@local/dari-core';
import {openPostgres} from './postgres-executor.ts';
import {openModel,replayModel,type ModelProofs} from './telora-model.ts';
import {resolveDialect,type ModelDialect} from './dialect.ts';
import type {UqlExecutor} from './uql-executor.ts';
import {dariHost} from './dari-host.ts';
import {infoContracts} from './dari-info-contract.ts';
// Only supplementary IC SQLite profile reads need this restriction. The
// native ontology allows multiple collaboration devices for one serial.
// Preserve the alarm but omit its device address when the match is ambiguous.
function profileSql(sql:string){
 return sql.replace(/LEFT JOIN EntCollaborationElement AS (resolved_identity(?:_\d+)?) ON /g,
  'LEFT JOIN (SELECT tenantId,sn,min(id) AS id FROM EntCollaborationElement GROUP BY tenantId,sn HAVING count(DISTINCT id)=1) AS $1 ON ');
}
/** Trusted integration loaded by the independent DARI service/LSP, never by draft source. */
export async function createIntegration(options:{model?:string;database?:string;postgres?:string;postgresEnv?:string;checkOnly?:boolean;pinSnapshot?:boolean;proofs?:ModelProofs;dialect?:ModelDialect;uql?:UqlExecutor}){
 if(!options.model&&!options.proofs)throw Error('DARI ontology integration requires model');
 const connectionString=options.postgres??(options.postgresEnv?process.env[options.postgresEnv]:undefined);
 if(options.postgresEnv&&!connectionString)throw Error('Missing PostgreSQL connection environment variable '+options.postgresEnv);
 if(options.database && connectionString)throw Error('Configure one remote database');
 const dialect=resolveDialect({dialect:options.dialect,postgres:!!connectionString || (!!options.checkOnly && options.dialect==='Postgres')});
 if(dialect==='Uql'&&!options.uql&&!options.checkOnly)throw Error('UQL dialect requires a UQL executor');
 if(options.proofs&&options.proofs.dialect!==dialect)throw Error('Execution dialect differs from checked model');
 const uql=dialect==='Uql'?options.uql:undefined;
 const bridge=await (options.proofs?replayModel(options.proofs):openModel(options.model!,dialect));
 const postgres=connectionString&&!options.checkOnly?openPostgres(connectionString):undefined;
 const checker:ModelCheckPort=bridge.model;
 let db:DatabaseSync|undefined;
 function sqlite(){
  if(!options.database||postgres||uql||options.checkOnly)throw Error('Remote IC execution requires a database path');
  if(!db){
   const connection=new DatabaseSync(options.database,{readOnly:true});
   const functions={registerFunction:connection.function.bind(connection)};
   registerCalendarFunctions(functions);
   registerSqliteRegexp(functions);
   db=connection;
   if(options.pinSnapshot)connection.exec('BEGIN; SELECT count(*) FROM sqlite_schema');
  }
  return db;
 }
 function snapshot<T>(read:()=>T){
  const connection=sqlite();
  connection.exec('SAVEPOINT dari_total_rows');
  try{return read();}
  finally{connection.exec('RELEASE dari_total_rows');}
 }
 // Offset reads that add a facet must count the same checked query, in the
 // same snapshot as the rows. Ordinary pagination still needs one read only.
 function sqlitePage(plan:unknown,parameters:unknown[],includeTotal:boolean,readPage:()=>RemoteResult,profile=false){
  if(!includeTotal)return readPage();
  const count=bridge.bind(plan,parameters,true);
  return snapshot(()=>{
   const page=readPage();
   const total=sqlite().prepare(profile?profileSql(count.sql):count.sql).get(...count.bindings)?.total;
   return {...page,total:typeof total==='number'?total:undefined};
  });
 }
 // A single AbstractDevice member has two projection wrappers outside the
 // ordered LIMIT. Bind OFFSET beside that limit, never outside a projection
 // or in an arbitrary nested query. Neither wrapper adds any parameters.
 function offsetReader(plan:unknown,parameters:unknown[],deviceKindIndex?:number){
  const query=bridge.bind(plan,parameters);
  const terminal=/\sLIMIT (\d+)(\) AS __(?:device|union)_cast\) AS __cast_projection)?$/;
  const limit=terminal.exec(query.sql);
  // Native top(N) may read one extra row to detect a tie. Keep that probe
  // in the SQL, but never expose it as a row on this or the next page.
  const probe=query.boundary_tie;
  if(dialect!=='Sqlite'||query.pivot||!limit||query.max_rows===undefined||
     (probe&&probe.limit!==query.max_rows)||Number(limit[1])!==query.max_rows+(probe?1:0))
   throw Error('Unsupported page query');
  // A AbstractDevice page can tie on the device ID across domains. The trusted
  // caller supplies the checked ResourceKind ordinal, never a SQL identifier.
  // This is a final SQLite tie-break only. Authored enum order remains invalid.
  let tie='';
  if(deviceKindIndex!==undefined){
   const kind=query.columns[deviceKindIndex];
   if(!Number.isSafeInteger(deviceKindIndex)||deviceKindIndex<0||kind?.type!=='String'||kind.nullable||
      limit[2]||!query.sql.includes(' UNION ALL ')||!/AS __dari_(?:limited|tail) ORDER BY /.test(query.sql)||
      !/ (ASC|DESC)$/.test(query.sql.slice(0,limit.index)))throw Error('Unsupported device page ordering');
   tie=', '+(deviceKindIndex+1)+' ASC';
  }
  const statement=sqlite().prepare(profileSql(query.sql).replace(terminal,tie+' LIMIT $1 OFFSET ?$2'));
  return (offset:number,includeTotal=false)=>{
   if(!Number.isSafeInteger(offset)||offset<0)throw Error('Unsupported page query');
   return sqlitePage(plan,parameters,includeTotal,()=>{
    const {rows,boundaryTie}=finalizeBoundaryTie(statement.all(...query.bindings,offset),query.columns,probe);
    return {rows,columns:query.columns,max_rows:query.max_rows,...(boundaryTie?{boundaryTie}:{})};
   },true);
  };
 }
 function readOffset(plan:unknown,parameters:unknown[],offset:number,includeTotal=false,deviceKindIndex?:number){
  return offsetReader(plan,parameters,deviceKindIndex)(offset,includeTotal);
 }
 // Reuse the bound statement only inside this read snapshot. The checked
 // LIMIT is unchanged for every batch; an error also releases the snapshot.
 function scanOffsets<T>(plan:unknown,parameters:unknown[],consume:(read:ReturnType<typeof offsetReader>)=>T,deviceKindIndex?:number){
  return snapshot(()=>consume(offsetReader(plan,parameters,deviceKindIndex)));
 }
 function prepare(plan:unknown,parameters:unknown[],total=false,bindingTypes?:string[],viewport?:import('@local/dari-core').ViewportSlice){
  const query=bridge.bind(plan,parameters,total,bindingTypes,viewport);
  if(total||!query.pivot)return query;
  const {index,columns,values,max_rows,max_columns}=query.pivot;
  const sql=pivotSql(query.sql,{index,columns,values,maxRows:max_rows,maxColumns:max_columns,rankColumns:query.pivot.rank_columns,rankSql:query.rankSql},
    dialect==='Postgres'?'postgres':dialect==='Uql'?'uql':'sqlite',query.columns.find(column=>column.name===columns)?.type==='String');
  return {...query,sql};
 }
 function finalizeBoundaryTie(rawRows:SqlRow[],columns:{name:string}[],spec?:{limit:number;keys:string[];display_keys:string[]}):{rows:SqlRow[];boundaryTie?:BoundaryTieResult}{
  if(!spec)return {rows:rawRows,boundaryTie:undefined};
  const hasExtra=rawRows.length>spec.limit;
  const tied=hasExtra&&spec.keys.every(key=>{
   const a=rawRows[spec.limit-1][key],b=rawRows[spec.limit][key];
   return (a==null&&b==null)||a===b;
  });
  const allowed=new Set(columns.map(c=>c.name));
  const rows=rawRows.slice(0,spec.limit).map(row=>{
   const keys=Object.keys(row);
   if(keys.every(k=>allowed.has(k)))return row;
   const cleaned:SqlRow={};
   for(const k of keys)if(allowed.has(k))cleaned[k]=row[k];
   return cleaned;
  });
  return {rows,boundaryTie:{tied,rank:spec.limit,keys:spec.display_keys}};
 }
 const makeExecutor=(profile:boolean):ModelExecutionPort=>({contractId:checker.contractId,implementationId:checker.implementationId,execute(plan,parameters,includeTotal,viewport){
  const query=prepare(plan,parameters,false,undefined,viewport);
  if(uql&&!query.pivot){
   const page=uql.read(query,includeTotal?prepare(plan,parameters,true):undefined);
   const {rows,boundaryTie}=finalizeBoundaryTie(page.rows,query.columns,query.boundary_tie);
   return {rows,columns:query.columns,max_rows:query.max_rows,total:page.total,...(boundaryTie?{boundaryTie}:{})};
  }
  if(!postgres)sqlite();
  if(query.pivot){
   const {max_rows,max_columns}=query.pivot;
   const packed=uql?uql.read(query).rows:postgres?postgres.read(query).rows:db!.prepare(query.sql).all(...query.bindings);
   const axes=packed[0];
   if(Number(axes.row_count)>max_rows)throw Error('Pivot index exceeds max_rows ('+max_rows+')');
   if(Number(axes.column_count)>max_columns)throw Error('Pivot columns exceed max_columns ('+max_columns+')');
   if(Number(axes.null_axes)||Number(axes.duplicate_coordinates))throw Error('Pivot requires unique coordinates with nonnullable axes');
   const pivot=packed.filter(row=>row.pivot_index!=null).map(row=>{
    if(!uql)return {index:row.pivot_index,cells:JSON.parse(String(row.cells))};
    const cells=[];
    for(let i=0;i<Number(axes.column_count);i++){
     const key=row['k'+i];
     if(key!=null)cells.push([key,row['v'+i]]);
    }
    return {index:row.pivot_index,cells};
   });
   return {rows:[],columns:query.columns,max_rows,pivot};
  }
  if(postgres){
   const result=postgres.read(query,includeTotal?prepare(plan,parameters,true):undefined);
   const {rows,boundaryTie}=finalizeBoundaryTie(result.rows,query.columns,query.boundary_tie);
   return {...result,rows,columns:query.columns,max_rows:query.max_rows,...(boundaryTie?{boundaryTie}:{})};
  }
  const supplemental=profile;
  const readPage=()=>{
   const raw=db!.prepare(supplemental?profileSql(query.sql):query.sql).all(...query.bindings);
   const {rows,boundaryTie}=finalizeBoundaryTie(raw,query.columns,query.boundary_tie);
   return {rows,columns:query.columns,max_rows:query.max_rows,...(boundaryTie?{boundaryTie}:{})};
  };
  return sqlitePage(plan,parameters,!!includeTotal,readPage,supplemental);
 }});
 const profileExecutor=makeExecutor(true);
 const executor=Object.assign(makeExecutor(false),{profileExecutor});
 const scalar=(name:string):Type=>({kind:'scalar',name});
 const proofCapture: {startProofs():void; resetProofs():void; proofs():ModelProofs}=bridge;
 if(options.pinSnapshot){
  try{sqlite()}catch(error){db?.close();await bridge.close();throw error}
 }
 return {checker,executor,profileExecutor,readOffset,scanOffsets,snapshot,modelAbiTimeout:()=>bridge.stats.timeout?.modelAbiOperation,prepare(plan:unknown,parameters:unknown[],total=false):{sql:string;bindings:unknown[];bindingTypes:string[]}{
  const bindingTypes:string[]=[];
  const {sql,bindings}=prepare(plan,parameters,total,bindingTypes);
  return {sql,bindings,bindingTypes};
 },bridge:proofCapture,options:{host:dariHost,contextContractId:'dari-context/v2',contextType:{kind:'schema',fields:{now:scalar('Instant'),epochMillis:scalar('Instant'),timeZone:{kind:'option',inner:scalar('String')}}}},inspect:(points:unknown)=>{
  if(!Array.isArray(points))throw Error('inspect expects a list of knowledge points');return infoContracts(bridge.model,points);
 },close:async()=>{db?.close();await Promise.all([postgres?.close(),uql?.close(),bridge.close()]);}};
}
