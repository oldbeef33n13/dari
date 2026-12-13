import type {TablePreview} from '@local/dari-core';

// A column key is an ordinal in the renderer's *visible projection*. Never
// accept model symbols, SQL expressions or arbitrary paths from a browser.
export type TableCell=string|number|boolean|null;
export type Column=NonNullable<TablePreview['columns']>[number];
type Filter={field:string}&(
 |{op:'isNull'}
 |{op:'eq';value:TableCell}
 |{op:'gte'|'lte';value:number}
 |{op:'contains';value:string}
 |{op:'in';value:TableCell[]}
 |{op:'dateRange';value:{from?:string;to?:string}}
);
export type TableOptions={
 size?:number;
 sort?:{field:string;direction:'asc'|'desc'}[];
 columnFilters?:Filter[];
 facet?:{field:string;search?:string};
 language?:'zh-CN'|'en-US';
 exportOnly?:true;
};

function record(value:unknown,keys:string[]):value is Record<string,unknown>{
 return !!value&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).every(key=>keys.includes(key));
}
const ordinal=(key:unknown)=>typeof key==='string'&&/^column_(?:[1-9]|1[0-3])$/.test(key);
const text=(value:unknown)=>typeof value==='string'&&value.length<=256;
const cell=(value:unknown)=>value===null||typeof value==='boolean'||Number.isFinite(value)||text(value);
function day(value:unknown):value is string{
 if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(value))return false;
 const ms=Date.parse(value);
 return Number.isFinite(ms)&&new Date(ms).toISOString().slice(0,10)===value;
}
function validFilter(item:unknown){
 if(!record(item,['field','op','value'])||!ordinal(item.field))return false;
 const {op,value}=item;
 switch(op){
  case 'isNull': return !Object.hasOwn(item,'value');
  case 'eq': return cell(value);
  case 'contains': return text(value);
  case 'gte': case 'lte': return Number.isFinite(value);
  case 'in': return Array.isArray(value)&&value.length>0&&value.length<=32&&
    value.every(cell)&&new Set(value).size===value.length;
  case 'dateRange': {
   if(!record(value,['from','to']))return false;
   const {from,to}=value;
   return (from!==undefined||to!==undefined)&&(from===undefined||day(from))&&
     (to===undefined||day(to))&&(!from||!to||from<=to);
  }
  default:return false;
 }
}
export function validTableOptions(input:unknown):input is TableOptions{
 if(!record(input,['size','sort','columnFilters','facet','language','exportOnly']))return false;
 if(Object.hasOwn(input,'exportOnly')&&(input.exportOnly!==true||input.facet!==undefined))return false;
 const {size,sort,columnFilters,facet,language}=input;
 if(size!==undefined&&size!==10&&size!==25&&size!==50&&size!==100)return false;
 if(language!==undefined&&language!=='zh-CN'&&language!=='en-US')return false;
 if(sort!==undefined&&(!Array.isArray(sort)||sort.length>13||
    !sort.every(item=>record(item,['field','direction'])&&ordinal(item.field)&&
      (item.direction==='asc'||item.direction==='desc'))||
    new Set(sort.map(item=>item.field)).size!==sort.length))return false;
 if(columnFilters!==undefined&&(!Array.isArray(columnFilters)||columnFilters.length>52||
    !columnFilters.every(validFilter)))return false;
 return facet===undefined||record(facet,['field','search'])&&ordinal(facet.field)&&
  (facet.search===undefined||text(facet.search));
}

const norm=(value:string)=>value.normalize('NFKC').toLowerCase();

function match(term:Filter,value:TableCell):boolean{
 switch(term.op){
  case 'contains':return typeof value==='string'&&norm(value).includes(norm(term.value));
  case 'eq':return term.value===value;
  case 'in':return term.value.includes(value);
  case 'isNull':return value===null;
  case 'gte':return typeof value==='number'&&value>=term.value;
  case 'lte':return typeof value==='number'&&value<=term.value;
  case 'dateRange':{
   if(typeof value!=='string')return false;
   const date=value.slice(0,10),{from,to}=term.value;
   return day(date)&&(!from||date>=from)&&(!to||date<=to);
  }
 }
}

// Nulls remain last in both directions, as in the SDK. Preserve the original
// stable identity order whenever all user-selected sort keys tie.
function compare(a:TableCell,b:TableCell,desc:boolean){
 if(a===b)return 0;
 if(a===null)return 1;
 if(b===null)return -1;
 const less=typeof a==='number'&&typeof b==='number'?a<b:String(a)<String(b);
 return less!==desc?-1:1;
}

export function tableOperations(plan:TableOptions&{search?:string},columns:Column[]){
 function index(field:string){
  const i=Number(field.slice(7))-1;
  if(!columns[i])throw Error('Unknown visible table column');
  return i;
 }
 const terms=(plan.columnFilters??[]).map(term=>{
  const i=index(term.field),{type}=columns[i];
  const accepts=(value:TableCell)=>value===null||typeof value===(type==='date'?'string':type);
  if((term.op==='gte'||term.op==='lte')&&type!=='number'||term.op==='dateRange'&&type!=='date'||
     term.op==='contains'&&type!=='string'&&type!=='date'||term.op==='eq'&&!accepts(term.value)||
     term.op==='in'&&!term.value.every(accepts))throw Error('Invalid table filter type');
  return {term,i};
 }).filter(({term})=>term.field!==plan.facet?.field);
 const order=(plan.sort??[]).map(key=>({i:index(key.field),desc:key.direction==='desc'}));
 const facet=plan.facet,facetIndex=facet?index(facet.field):-1,options=new Set<TableCell>();
 const search=norm(plan.search??''),needle=norm(facet?.search??'');
 let limited=false;
 function include(typed:TableCell[],shown:string[],translated?:string[]){
  if(search&&!shown.some(v=>norm(v).includes(search))&&!translated?.some(v=>norm(v).includes(search)))return false;
  for(const {term,i} of terms){
   if(!match(term,typed[i])&&!(translated&&typed[i]!==null&&columns[i].type==='string'&&
      match(term,translated[i])))return false;
  }
  if(facet){
   const value=typed[facetIndex];
   if((!needle||value!==null&&norm(String(value)).includes(needle))&&!options.has(value)){
    if(options.size>=40||!cell(value))limited=true;
    else options.add(value);
   }
  }
  return true;
 }
 function rank(a:TableCell[],b:TableCell[]){
  for(const {i,desc} of order){
   const delta=compare(a[i],b[i],desc);
   if(delta)return delta;
  }
  return 0;
 }
 function candidates(){
  return facet?{field:facet.field,values:[...options].sort((a,b)=>compare(a,b,false)),limited}:undefined;
 }
 const used=new Set([...terms.map(t=>t.i),...order.map(t=>t.i),facetIndex]);
 return {include,rank,candidates,used};
}
