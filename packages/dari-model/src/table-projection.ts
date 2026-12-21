import {displayFormat,numericFormat} from './field-format.ts';
import {temporal,type TimeFormat} from './time-display.ts';
import type {Type} from './display-values.ts';
import type {Column,TableCell} from './table-options.ts';

// Shared by local previews and full-result page queries. Never infer type
// from the first row (which can be NULL) or from a localized column header.
export function typedProjection(spec:Record<string,unknown>,fields:Record<string,Type>,keys:string[]){
 const meta=keys.map(key=>{
  const type=fields[key],rule=displayFormat(spec,key);
  const format=(spec.formats as Record<string,TimeFormat>|undefined)?.[key];
  const mapped=!!spec.value_labels&&Object.hasOwn(spec.value_labels as object,key);
  let base=type,policy=type.presentation,discrete=mapped;
  while(base.inner){
   if((base as {codec?:{variants?:unknown[]}}).codec?.variants)discrete=true;
   base=base.inner;
   policy??=base.presentation;
  }
  let column:Column;
  if(discrete)column={type:'string',enum:true};
  else if(temporal(type)||rule?.timeEncoding)column={type:format?.date_style==='Time'?'string':'date'};
  else if(base.name==='Bool')column={type:'boolean'};
  else if(base.name==='Float'||base.name==='Int')column={type:'number'};
  else column={type:'string'};
  const multiplier=numericFormat(rule)?rule.multiplier??1:policy?.multiplier??1;
  return {key,column,multiplier,zeroIsNull:rule?.zeroIsNull};
 });
 const columns=meta.map(m=>m.column);
 function cells(raw:Record<string,unknown>,shown:string[]):TableCell[]{
  return meta.map(({key,column,multiplier,zeroIsNull},i)=>{
   const value=raw[key];
   if(value==null||zeroIsNull&&(value===0||value==='0'))return null;
   if(column.type==='number'&&typeof value==='number'){
    const scaled=multiplier===1?value:Number((value*multiplier).toPrecision(15));
    return Number.isFinite(scaled)?scaled:null;
   }
   if(column.type==='boolean'&&typeof value==='boolean')return value;
   // Keep the business day displayed in the configured zone. Never
   // reparse it in the browser's local zone or convert midnight to UTC.
   if(column.type==='date')return shown[i].slice(0,19);
   return shown[i];
  });
 }
 return {columns,cells};
}
