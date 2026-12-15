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
