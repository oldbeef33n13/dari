import type {LineChartData} from '@local/dari-core';
import {axisValue,type ChartSpec} from './spec.ts';
import {toLabel,type Row} from './shared.ts';

/** 与静态图共用已换算的值、分类和图例。仅在展示坐标能唯一指向原数据时开放点选。 */
export function projectLineChart(
 spec:ChartSpec,
 rendered:Row[],
 source:Row[],
 labels:{category?:ReadonlyMap<string,string>;series?:ReadonlyMap<string,string>},
 showTime?: (value:unknown)=>string
):LineChartData|undefined {
 if(spec.kind!=='line'||spec.stack||spec.second||spec.connectNulls||spec.marks.length||spec.valueMin!==undefined||
    (spec.style.sort&&spec.style.sort!=='none')||(!showTime&&spec.x_type!=='String'))return;
 const categories=new Map<string,unknown>(),seriesNames=new Map<string,unknown>(),points=new Set<string>();
 let previousTime:number|undefined,interval:number|undefined;
 const rows:LineChartData['rows']=[];
 const title=spec.title||spec.valueLabel||'折线图';
 for(const [index,row] of rendered.entries()){
  const rawX=source[index][spec.x],x=toLabel(row[spec.x]);
  const instant=showTime?axisValue(row[spec.x],spec.x_type!):undefined;
  const category=showTime?showTime(instant):labels.category?.get(x)??x;
  // UI 按分类等距绘制。连续时间轴间距不等或顺序改变时，保留原图的时间尺度。
  if(showTime&&!categories.has(category)){
   if(typeof instant!=='number'||!Number.isFinite(instant))return;
   if(previousTime!==undefined){
    const step=instant-previousTime;
    if(step<=0||(interval!==undefined&&step!==interval))return;
    interval=step;
   }
   previousTime=instant;
  }
  const rawSeries=spec.series===null?null:row[spec.series];
  const key=toLabel(rawSeries);
  const series=spec.series===null?spec.valueLabel||spec.title||'数值':labels.series?.get(key)??key;
  const rawValue=row[spec.value];
  if(!category.trim()||!series.trim())return;
  if(rawValue!==null&&!Number.isFinite(rawValue))return;
  const value=typeof rawValue==='number'?rawValue:null;
  if(categories.has(category)&&categories.get(category)!==rawX)return;
  if(seriesNames.has(series)&&seriesNames.get(series)!==rawSeries)return;
  categories.set(category,rawX);
  seriesNames.set(series,rawSeries);
  const point=JSON.stringify([category,series]);
  if(points.has(point))return;
  points.add(point);
  rows.push({category,series,value});
 }
 if(rows.some(row=>row.value!==null))return {title,unit:spec.unit??'',rows,...(spec.style.colors&&{colors:spec.style.colors})};
}
