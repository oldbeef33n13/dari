import {isDeepStrictEqual} from 'node:util';
import {domains,legacyMatches,alarmStates} from './ledger.ts';
import {differences,type Facts} from '../../intent-integrity.ts';
import type {SessionLike} from '../../host.ts';

import {compileRequest,interpretRequest,type RequestContract,type RequestExtension} from '../../request-contract.ts';
import defaults from './status.json' with {type:'json'};

// Keep the existing vocabulary and binding when a release adds terms.
export function compileStatus(n:RequestContract,x?:RequestExtension){
  const contract=compileRequest(n,x);
  const same=isDeepStrictEqual;
  if(n.id!==defaults.id||!same(n.output,defaults.output)||!same(n.allOf,defaults.allOf)||!same(n.roles,defaults.roles)||
    !same(n.coverage,defaults.coverage)||!same(n.skip,defaults.skip)||!n.slots.scope?.required||
    Object.keys(n.slots).length!==2||!same(n.slots.scope.choices,defaults.slots.scope.choices)||
    !same(n.slots.policy?.choices,defaults.slots.policy.choices)||
    Object.entries(defaults.terms).some(([k,terms])=>terms.some(t=>!n.terms[k]?.includes(t)))||
    (['block','retry','prefixes','actions'] as const).some(k=>defaults[k].some(t=>!n[k].includes(t))))
    throw Error('INCOMPATIBLE_REQUEST_CONTRACT');
  return contract;
}
const tenantPrefix=/^(?:请|麻烦)?(?:帮我|帮忙)?(?:查询|查一下|查|统计|看一下|看看|给我|给|帮)?([\p{Script=Han}A-Za-z0-9]+?有限公司)/u;
const builtin=compileStatus(defaults);
export function statusRequest(session:SessionLike,domain:string,spec=builtin,revision?:string){
    if(domain!=='ic')return;
    const match=interpretRequest(session,spec,q=>q.match(tenantPrefix)?.[0]);
    if(!match)return;
    const {question,coverage}=match;
    const key=JSON.stringify([match.key,revision]);
    const contract={id:spec.id,version:spec.version,release:revision?.split('/')[0]??'builtin'};
    if(question||!match.choices)return {key,coverage,contract,question};
    const {q,roles:drill,choices:{scope,policy:online}}=match;
    const [dataset,subject]=domains.get(scope)!;
    const expectedIntent={subject,...structuredClone(spec.output),
      ...(online&&{online}),...(drill.length&&{drill})};
    const expected:Facts={dataset:[dataset],grain:spec.output!.groupBy as string[],columns:['site','name','online','total','rate','alarm','alarm_rate'],
      eligible:[],alarm:alarmStates,...(online&&{online:legacyMatches(online)}),
      actions:drill.flatMap(d=>d==='numerator'?['online','alarm']:['rate','alarm_rate'])};
    const tenant=q.match(tenantPrefix)?.[1];
    function verify(plan:{dataset?:string;matches?:string[];also?:string[];eligible?:string[]},grain:string[],columns:string[],actions:string[]){
      const issues=differences(expected,{dataset:plan.dataset?[plan.dataset]:[],grain,columns,eligible:plan.eligible!,
        alarm:plan.also??[],online:plan.matches??[],actions:actions.filter(a=>expected.actions.includes(a))});
      return issues.map(issue=>issue.field==='dataset'
        ?{field:issue.field,missing:[subject],unexpected:[]}:issue);
    }
    function verifyRows(rows:unknown){
      if(!Array.isArray(rows)||rows.some(row=>!row||expected.columns.some(c=>!Object.hasOwn(row,c))))
        throw Error('INTENT_MISMATCH：交付数据缺少要求的列。');
    }
    return {key,coverage,contract,directory:"choices" as const,expectedIntent,verify,tenant,verifyRows};
}
