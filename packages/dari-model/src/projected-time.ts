import type {QueryExprType as Expr} from '@local/dari-core';

// Resolve only direct references to checked timestamp columns. A transformed
// value cannot prove the original timestamp for range editing or drill-down.
export function projectedTime(e:Expr,fields:Record<string,Expr>):Extract<Expr,{kind:'calendar_bucket'|'utc_bucket'}>|undefined{
 if(e.kind!=='projected_bucket'||e.value.kind!=='output')return;
 const raw=fields[e.value.name];
 if(raw?.kind!=='member')return;
 const base={node:raw.node,member:raw.member,unit:e.unit};
 return e.timeZone?{...base,kind:'calendar_bucket' as const,timeZone:e.timeZone}:
   {...base,kind:'utc_bucket' as const};
}
