import {DatabaseSync} from 'node:sqlite';
import {createHash} from 'node:crypto';
import {definitionPublication,type DomainDefinition,type Extension} from './definition-package.ts';

export type Bundle={domain:DomainDefinition;extension?:Extension};
export type Grant=Omit<Parameters<typeof definitionPublication>[0],'domain'|'extension'> & {tenant:string};
export type Release={domain:string;generation:number;digest:string|null;action:string;created:string};
const hash=(body:string)=>createHash('sha256').update(body).digest('hex');
function check(value:unknown,message:string):asserts value{if(!value)throw Error(message)}
function encode(bundle:Bundle){
  check(bundle&&Object.keys(bundle).every(k=>k==='domain'||k==='extension'),'INVALID_BUNDLE');
  return JSON.stringify(bundle);
}
export async function validateBundle(bundle:Bundle,grant:Grant){
  const body=encode(bundle);
  const {tenant,data,bindings,permissions}=grant;
  check(typeof tenant==='string'&&tenant.trim(),'INVALID_TENANT');
  const provider=await definitionPublication({...JSON.parse(body),data,bindings,permissions}).open(tenant);
  try{
    const goals=Object.keys(provider.catalog);
    for(const goal of goals)provider.compile([goal]).run();
    return {domain:bundle.domain.id,version:bundle.domain.version,extension:bundle.extension?.version,
      digest:hash(body),goals};
  }finally{await provider.close()}
}
const schema=`
CREATE TABLE IF NOT EXISTS artifacts(digest TEXT PRIMARY KEY, body TEXT NOT NULL) STRICT;
CREATE TABLE IF NOT EXISTS releases(domain TEXT NOT NULL,generation INTEGER NOT NULL,digest TEXT REFERENCES artifacts,
 action TEXT NOT NULL,created TEXT NOT NULL, PRIMARY KEY(domain,generation)) STRICT;`;
function open(file:string,readOnly:boolean){
  const db=new DatabaseSync(file,{readOnly});
  db.exec('PRAGMA busy_timeout=3000');
  return db;
}
function head(db:DatabaseSync,id:string){
  return db.prepare('SELECT * FROM releases WHERE domain=? ORDER BY generation DESC LIMIT 1').get(id) as Release|undefined;
}
function artifact(db:DatabaseSync,release:Release):Bundle{
  check(release.digest,'DOMAIN_DISABLED');
  const body=db.prepare('SELECT body FROM artifacts WHERE digest=?').get(release.digest)?.body;
  check(typeof body==='string'&&hash(body)===release.digest,'CORRUPT_RELEASE');
  const bundle=JSON.parse(body);
  check(bundle.domain.id===release.domain,'CORRUPT_RELEASE');
  return bundle;
}
export function releases(file:string,id:string){
  const db=open(file,true);
  try{return db.prepare('SELECT * FROM releases WHERE domain=? ORDER BY generation DESC').all(id) as Release[]}
  finally{db.close()}
}
export function readRelease(file:string,id:string,generation?:number){
  const db=open(file,true);
  try{
    const row=generation===undefined?head(db,id):
      db.prepare('SELECT * FROM releases WHERE domain=? AND generation=?').get(id,generation) as Release|undefined;
    check(row,'UNKNOWN_RELEASE');
    return {release:row,bundle:artifact(db,row)};
  }finally{db.close()}
}
export function releaseHead(file:string,id:string){
  const db=open(file,true);
  try{
    const row=head(db,id);
    check(row?.digest,'DOMAIN_DISABLED');
    return row;
  }finally{db.close()}
}

type Change={action:'publish';bundle:Bundle;digest:string;grant:Grant}|
  {action:'activate'|'rollback';generation:number;grant:Grant}|{action:'disable'};
// Administrative API only. Revalidate the immutable payload outside the write
// transaction, then serialize writers and compare against the reviewed head.
export async function changeRelease(file:string,id:string,expected:number,change:Change){
  check(Number.isSafeInteger(expected)&&expected>=0,'INVALID_GENERATION');
  const action=change.action;
  let body:string|undefined,digest:string|null=null;
  if(action!=='disable'){
    check(action==='publish'||action==='activate'||action==='rollback','INVALID_ACTION');
    const bundle=action==='publish'?change.bundle:readRelease(file,id,change.generation).bundle;
    if(action==='rollback')check(change.generation<expected,'INVALID_ROLLBACK');
    body=encode(bundle);
    const validation=await validateBundle(JSON.parse(body),change.grant);
    check(validation.domain===id,'DOMAIN_MISMATCH');
    digest=validation.digest;
    if(action==='publish')check(change.digest===digest,'UNREVIEWED_CONTENT');
  }
  const db=open(file,false);
  try{
    db.exec('BEGIN IMMEDIATE');
    db.exec(schema);
    const previous=head(db,id);
    check((previous?.generation??0)===expected,'RELEASE_CONFLICT');
    check((previous?.digest??null)!==digest,'UNCHANGED_RELEASE');
    if(body)db.prepare('INSERT OR IGNORE INTO artifacts VALUES (?,?)').run(digest,body);
    db.prepare('INSERT INTO releases VALUES (?,?,?,?,?)').run(id,expected+1,digest,action,new Date().toISOString());
    const row=head(db,id)!;
    if(digest)artifact(db,row);
    db.exec('COMMIT');
    return row;
  }finally{db.close()}
}
