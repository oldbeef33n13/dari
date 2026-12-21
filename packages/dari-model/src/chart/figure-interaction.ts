import type {FigureOutput} from '@local/dari-core';
import type {ChartSpec} from './spec.ts';
import type {TimeFormat} from '../time-display.ts';
import {valueAxisLabel,toLabel,type Row} from './shared.ts';

type Presentation={
 category?:ReadonlyMap<string,string>;
 series?:ReadonlyMap<string,string>;
 precision?:number;
 truncate?:boolean;
 xUnit?:string;
 showTime?:(value:unknown)=>string;
 time?:TimeFormat;
};
type Axis={type:'category'|'time'|'value';data?:string[];name?:string;min?:unknown;max?:unknown;scale?:boolean;inverse?:boolean};
type Point=number|null|(number|null)[];
type Painted={itemStyle?:{color?:string}};
type Item=Painted&{name?:string;value?:Point;symbolSize?:number;x?:number;y?:number;label?:{formatter?:unknown}};
type Series=Painted&{
 type:string;name?:string;data:(Item|Point)[];stack?:string;connectNulls?:boolean;areaStyle?:unknown;
 xAxisIndex?:number;yAxisIndex?:number;min?:number;max?:number;
 links?:{source:string;target:string;value?:number;label?:string;focused?:boolean}[];
 markLine?:{data:{xAxis?:string|number;yAxis?:string|number;label?:{formatter?:unknown}}[]};
};
type Rendered={
 xAxis?:Axis|Axis[];yAxis?:Axis|Axis[];series?:Series[];
 radar?:{indicator:{name:string;min?:number;max:number}[]};visualMap?:{min:number;max:number};
};

// Map the actual rendered order (including horizontal bars and style.sort) back
// to the grouping keys. Never reverse a translated caption to obtain a filter.
export function categoryRows(type:string,input:unknown,spec:ChartSpec,rows:Row[],labels?:ReadonlyMap<string,string>){
 if((type!=='BarChart'&&type!=='PieChart')||spec.second||spec.series!==null||!rows.length)return;
 const {series,xAxis,yAxis}=input as Rendered;
 if(series?.length!==1)return;
 const axis=spec.kind==='bar'?yAxis:xAxis;
 const names=type==='PieChart'?series[0].data.map(item=>(item as Item)?.name):
  axis&&!Array.isArray(axis)&&axis.type==='category'?axis.data:undefined;
 if(!names?.length||names.length!==series[0].data.length)return;
 const byName=new Map(rows.map((row,i)=>[toLabel(row[spec.x]),i]));
 if(byName.size!==rows.length)return;
 const result=names.map(name=>({index:byName.get(name!)??-1,label:labels?.get(name!)??name??''}));
 if(result.some(r=>r.index<0||!r.label.trim()||r.label.length>512)||
    new Set(result.map(r=>r.label)).size!==result.length)return;
 return result;
}

// A repeated display name must not merge two legend entries or two distinct graph vertices.
function uniqueNames(){
 const names=new Set<string>();
 return (text:string)=>{
  let name=text;
  for(let index=2;names.has(name);index++)name=text+' ('+index+')';
  names.add(name);
  return name;
 };
}

/** Project only coordinates, labels, bounds and declared colors from our renderer. Neither the
 * source dataset nor arbitrary option fields, callbacks, CSS or resources cross this boundary. */
export function projectFigure(type:string,input:unknown,spec:ChartSpec,format:Presentation):FigureOutput['interactiveFigure'] {
 const rendered=input as Rendered;
 if(!rendered.series?.length)return;
 // Only carry an explicitly declared palette. A renderer default would override
 // the host theme. Sorted bars already have their source category's color, so
 // project those slots in plotted order instead of recoloring by display index.
 const colors=spec.style.colors;
 const slot=(painted:Painted)=>{
  const color=painted.itemStyle?.color;
  const index=colors&&color?colors.indexOf(color):-1;
  return index<0?null:index;
 };
 const category=(name:string)=>format.category?.get(name)??name;
 const seriesName=(name:string)=>format.series?.get(name)??name;
 const percent=spec.stack==='percent';
 const horizontal=spec.kind==='bar'||spec.kind==='grouped_bar';
 const axis=(source:Axis|Axis[],isY:boolean)=>{
  const project=(a:Axis,index:number)=>{
   const display=isY&&spec.kind==='heatmap'?seriesName:category;
   const measure=index===0&&isY!==horizontal&&a.type==='value';
   const name=measure&&percent?valueAxisLabel(spec.valueLabel,'%'):a.name;
   // Only pin an extent if a reference line lies beyond the plotted values.
   // Forwarding a callback (or clamping a stack at one segment) would be wrong.
   let {min,max}=a;
   if(measure&&!percent&&spec.marks.length){
    const lower:number[]=[],upper:number[]=[];
    for(const s of rendered.series!)if(!s.xAxisIndex&&!s.yAxisIndex)s.data.forEach((item,i)=>{
     const value=item&&typeof item==='object'&&!Array.isArray(item)?item.value:item;
     const n=Array.isArray(value)?value[1]:value;
     if(typeof n!=='number')return;
     upper[i]=s.stack?(upper[i]??0)+Math.max(0,n):Math.max(upper[i]??-Infinity,n);
     lower[i]=s.stack?(lower[i]??0)+Math.min(0,n):Math.min(lower[i]??Infinity,n);
    });
    const marks=spec.marks.flatMap(m=>m.axis!=='x'&&typeof m.value==='number'?[m.value]:[]);
    if(typeof min==='function'&&Math.min(...marks)<Math.min(...lower.filter(Number.isFinite)))min=Math.min(...marks);
    if(typeof max==='function'&&Math.max(...marks)>Math.max(...upper.filter(Number.isFinite)))max=Math.max(...marks);
   }
   return {
    type:a.type,...(name&&{name}),...(a.data&&{data:a.data.map(display)}),
    ...(Number.isFinite(min)&&{min}),...(Number.isFinite(max)&&{max}),
    ...(a.inverse&&{inverse:true}),...(a.scale&&{scale:true}),
   };
  };
  return Array.isArray(source)?source.map(project):project(source,0);
 };
 const legend=uniqueNames();
 const times=new Map<number,string>();
 const series=rendered.series.map(s=>{
  const nodes=new Map<string,string>(),unique=uniqueNames();
  const colorIndex=slot(s);
  const pointColors=colors&&s.data.map(d=>d&&typeof d==='object'&&!Array.isArray(d)?slot(d):null);
  const data=s.data.map(item=>{
   if(item==null||typeof item==='number')return item;
   if(Array.isArray(item)){
    const instant=item[0];
    if(format.showTime&&typeof instant==='number'&&!times.has(instant))times.set(instant,format.showTime(instant));
    return item;
   }
   if(s.type==='graph'||s.type==='sankey'){
    const name=unique(typeof item.label?.formatter==='string'?item.label.formatter:item.name!);
    nodes.set(item.name!,name);
    return {name,...(s.type==='graph'&&{x:item.x,y:item.y,symbolSize:item.symbolSize})};
   }
   if(s.type==='pie'||s.type==='gauge')return {name:unique(category(item.name!)),value:item.value};
   if(s.type==='radar')return {name:unique(seriesName(item.name!)),value:item.value};
   if(s.type==='scatter')return {value:item.value,symbolSize:item.symbolSize,...(item.name&&{name:item.name})};
   return item.value;
  });
  const second=s.yAxisIndex===1||s.xAxisIndex===1;
  const name=second?s.name:s.name&&seriesName(s.name);
  const links=s.links?.map(link=>({
   source:nodes.get(link.source)!,target:nodes.get(link.target)!,
   ...(link.value!==undefined&&{value:link.value}),...(link.label&&{label:link.label}),...(link.focused&&{focused:true}),
  }));
  const marks=s.markLine?.data.map(m=>{
   const target=m.xAxis!==undefined?'xAxis':'yAxis';
   const value=m[target]!;
   const shown=typeof value==='string'?category(value):value;
   const label=m.label?.formatter;
   return {[target]:shown,label:{formatter:typeof label==='string'&&label!==String(value)?label:String(shown)}};
  });
  return {
   type:s.type,data,...(name&&{name:legend(name)}),...(links&&{links}),
   ...(colorIndex!==null&&{colorIndex}),...(pointColors?.some(i=>i!==null)&&{pointColors}),
   ...(s.stack&&{stack:'total'}),...(s.areaStyle?{areaStyle:{}}:{}),...(s.connectNulls&&{connectNulls:true}),
   ...(s.xAxisIndex===1&&{xAxisIndex:1}),...(s.yAxisIndex===1&&{yAxisIndex:1}),
   ...(s.type==='gauge'&&{min:0,max:100}),...(marks&&{markLine:{data:marks}}),
  };
 });
 const option={
  series,
  ...(rendered.xAxis&&{xAxis:axis(rendered.xAxis,false)}),
  ...(rendered.yAxis&&{yAxis:axis(rendered.yAxis,true)}),
  ...(rendered.radar&&{radar:{indicator:rendered.radar.indicator.map(i=>({
   name:category(i.name),max:i.max,...(i.min!==undefined&&{min:i.min}),
  }))}}),
  ...(rendered.visualMap&&{visualMap:{min:rendered.visualMap.min,max:rendered.visualMap.max}}),
 };
 const thresholds=spec.kind==='gauge'?spec.marks.map(mark=>mark.value).filter(v=>typeof v==='number'&&v>0&&v<100):[];
 return {
  type,option,unit:percent?'%':spec.kind==='histogram'?'':spec.unit??'',
  ...(colors&&{colors}),
  precision:spec.kind==='histogram'?0:format.precision??2,
  ...(format.truncate&&{truncate:true}),...(spec.donut&&{donut:true}),...(percent&&{percent:true}),
  ...(spec.second&&{secondUnit:spec.second.unit??''}),...(format.xUnit&&{xUnit:format.xUnit}),
  ...(spec.style.labels!==undefined&&{labels:spec.style.labels}),...(thresholds.length&&{thresholds}),
  ...(times.size&&{timeLabels:[...times],timeZone:format.time?.time_zone??'UTC',timeStyle:format.time?.date_style??'DateTime'}),
 };
}
