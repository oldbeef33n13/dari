import type {Ratio} from './semantic-decision.ts';
import type {Rows} from './domain-runtime.ts';

export function verifyRatio(point:Rows[number],ratio:Ratio){
  const value=point[ratio.value];
  const n=point[ratio.numerator],d=point[ratio.denominator],u=ratio.unknown?point[ratio.unknown]:0;
  if(typeof n!=='number'||typeof d!=='number'||typeof u!=='number'||![n,d,u].every(Number.isSafeInteger)||
     n<0||u<0||n+u>d||(d===0?value!==null:value!==n/d))throw Error('UNVERIFIED_RATIO');
  return {n,d,u};
}

// Only reference cells. Neither prose nor values are supplied by the caller.
export function facts(rows:Record<string,Rows>,cells:unknown,ratios:Record<string,Ratio>={}){
  if(!Array.isArray(cells)||!cells.length||cells.length>50)throw Error('INVALID_CLAIM');
  return cells.map(cell=>{
    if(!cell||Object.keys(cell).sort().join()!=='field,goal,row')throw Error('INVALID_CLAIM');
    const {goal,row,field}=cell;
    if(typeof goal!=='string'||!Object.hasOwn(rows,goal)||!Number.isSafeInteger(row)||row<0||
      row>=rows[goal].length||typeof field!=='string')throw Error('INVALID_CLAIM');
    const point=rows[goal][row];
    const value=point[field];
    if(!Object.hasOwn(point,field)||!(value===null||Number.isFinite(value)))throw Error('INVALID_CLAIM');
    const ratio=ratios[goal];
    let detail=String(value??'未知');
    if(ratio&&field===ratio.value){
      const {n,d,u}=verifyRatio(point,ratio);
      detail=(d===0?'分母为零，比例未知':n+' / '+d+' = '+Number((100*n/d).toFixed(4))+'%')+
        (ratio.unknown?'，未知 '+u:'');
    }
    return {goal,row,field,value,point:structuredClone(point),text:goal+'['+row+'].'+field+' 为 '+detail};
  });
}

// The tool never accepts a number or a narrative as input. Every displayed
// value, including the denominator split, belongs to one original row.
export function verifiedTable(rows:Rows,total:number,group:string[],ratio:Ratio){
  if(!Number.isSafeInteger(total)||total<rows.length||!ratio.unknown)throw Error('INVALID_RESULT');
  const truncated=total>rows.length;
  const table=rows.map((point,row)=>{
    const {n,d,u}=verifyRatio(point,ratio);
    const values=group.map(k=>point[k]);
    if(!values.every(x=>typeof x==='string'||Number.isSafeInteger(x)))throw Error('INVALID_IDENTITY');
    return [row,...values,n,d,u,d-n-u,point[ratio.value]];
  });
  const day=group.indexOf('day');
  const latest=day<0||truncated?undefined:table.reduce<string|undefined>((max,row)=>{
    const value=row[1+day];
    if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(value))throw Error('INVALID_DAY');
    return !max||value>max?value:max;
  },undefined);
  const selected=table.filter(r=>!latest||r[day+1]===latest);
  const lines=selected.slice(0,10).map(r=>{
    const [n,d,u,miss,value]=r.slice(-5);
    const share=d===0?'分母为零，占比未知':String(n)+'/'+d+' = '+Number((100*Number(value)).toFixed(4))+'%';
    return '[row '+r[0]+'] '+JSON.stringify(r.slice(1,1+group.length))+' '+share+
      '，分母 '+d+' = 命中 '+n+' + 明确未命中 '+miss+' + 未知 '+u;
  });
  const scope=truncated?'只展示前 '+rows.length+' 行，不能判断全局末日。':latest?'最后有记录的日期 '+latest+'。':'';
  return {summaryRows:selected.slice(0,10).map(r=>Number(r[0])),total,shown:table.length,truncated,columns:['row',...group,ratio.numerator,ratio.denominator,ratio.unknown,'misses',ratio.value],
    table,summary:total===0?'没有符合条件的分组。':scope+'未知计入分母，不计入分子。各行独立计算。'+
      (selected.length>10?'只摘录其中前 10 行。':'')+lines.join('。')};
}
