import {labels} from './adapters/ic/ledger.ts';
const known=Object.keys(labels);
export const stateNames=(values:string[])=>values.map(v=>labels[v as keyof typeof labels]).join('、');

export function stateSets(matches:unknown,denominator:unknown,excluded:unknown){
  if(denominator!=='known'&&denominator!=='all')throw Error('请指定 all 或 known 分母。');
  function states(value:unknown){
    if(!Array.isArray(value)||new Set(value).size!==value.length||value.some(v=>!known.includes(v)))
      throw Error('状态必须为无重复的 IC 枚举集合。');
    return known.filter(s=>value.includes(s));
  }
  const included=states(matches);
  const exclude=states(excluded===undefined?[]:excluded);
  if(denominator==='all'&&exclude.length)throw Error('全量分母不能排除状态，请显式选用 known。');
  const eligible=denominator==='all'?[]:known.filter(s=>!exclude.includes(s));
  if(!included.length||included.some(s=>exclude.includes(s)))throw Error('匹配集合必须非空且包含在分母中。');
  return {matches:included,exclude,eligible};
}
