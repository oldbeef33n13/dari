import {existsSync,readFileSync} from 'node:fs';
import {join} from 'node:path';
import {registerExpressions} from '../../metric-expressions.ts';
import {labels,legacyMatches,alarmStates} from './ledger.ts';
import defaultsN from './metrics.n.json' with {type:'json'};
import defaultsX from './metrics.x.json' with {type:'json'};

import type {MetricCatalog} from '../../ranked-metrics.ts';

export const statusMetrics:MetricCatalog={
  groups:{
    site:{grain:['site'],prefix:['site','name']},
    siteVendor:{grain:['site','vendor'],prefix:['site','vendor']},
  },
  metrics:{
    total:{requires:[],drill:true},online:{requires:[],drill:true},alarm:{requires:[],drill:true},
    rate:{requires:['online','total']},alarm_rate:{requires:['alarm','total']},
  },
};
export const vendorDimension={key:'vendor',field:'manufacturer',label:'厂商'};

export function statusDimension(group?:string){
  return group==='siteVendor'?vendorDimension:undefined;
}

// The producer is a verified pair of ledger shares with a common population.
export function supportsStatusSet(goal:{population?:string;also?:string}){
  return goal.population==='network'&&goal.also==='alarm_rate';
}

export const statusTerms:Record<string,string[]>={
  total:['总数','总量','总台数'],online:['在线数','在线设备数','在线数量'],
  alarm:['告警数','告警设备数','告警数量'],rate:['在线率'],alarm_rate:['告警率'],
};
// Only an operator-controlled deployment directory can replace the pair.
// Take a process snapshot. A changed worker snapshot must not execute an old plan.
const folder=process.env.DSH_HOME&&join(process.env.DSH_HOME,'current','ic-metrics');
function load(){
  if(!folder||!existsSync(folder))return [defaultsN,defaultsX];
  return ['metrics.n.json','metrics.x.json'].map(name=>{
    const bytes=readFileSync(join(folder,name));
    if(bytes.length>65536)throw Error('METRIC_PACKAGE_LIMIT');
    return JSON.parse(bytes.toString('utf8'));
  });
}
const [n,x]=load();
const universe=[...Object.keys(labels),null];
export const registry=registerExpressions(universe,{total:universe,alarm:alarmStates,online:legacyMatches()},
  n,x,Object.values(statusTerms).flat());
for(const {id,requires,formula} of registry.entries.values())
  statusMetrics.metrics[id]={requires,drill:formula.kind==='count'};

export function stateFilter(members:(string|null)[],field:string){
  const negate=members.includes(null);
  const states=Object.keys(labels).filter(k=>members.includes(k)!==negate);
  if(!states.length)return negate?'True':'False';
  const tests=states.map(k=>'d.'+field+(negate?' != ':' == ')+'ic::DeviceStatus::'+k);
  return '('+tests.join(negate?' && ':' || ')+') |> unwrap_or('+(negate?'True':'False')+')';
}
export function definitionNotes(keys:string[]){
  return keys.flatMap(k=>{
    const entry=registry.entries.get(k);
    if(!entry)return [];
    const name=(id:string)=>registry.entries.get(id)?.label??statusTerms[id][0];
    const f=entry.formula;
    const body=f.kind==='share'?name(f.numerator)+' ÷ '+name(f.denominator):
      f.members.map(v=>v===null?'空状态':labels[v as keyof typeof labels]).join('、')||'空集';
    return [entry.label+'（'+body+'）。'];
  }).join('');
}
