import assert from 'node:assert/strict';
import {check,resolve,type LineSource} from '../packages/dari-core/src/index.ts';
import {createFixtureModel} from '../packages/dari-core/src/testing/model.ts';
import {dariHost} from '../packages/dari-model/src/dari-host.ts';

// Two equal-shaped single-series lines may share a binding or be independent.
// The label isn't the source field, and matching labels never identify a query.
const times=['2026-12-05T16:00:00.000Z','2026-12-06T16:00:00.000Z'];
const {model}=createFixtureModel({query(sql){
 const cpu=sql.includes('"cpu_avg"'),memory=sql.includes('"mem_avg"');
 return times.map((time,i)=>({
  day:cpu?time:new Date(Date.parse(time)+4*86400000).toISOString(),
  ...(cpu&&{cpu_avg:i?null:40,cpu_n:i?0:1}),...(memory&&{mem_avg:65+i,mem_n:1})
 }));
}});
model.datasets['demo::DeviceKpi'].members.name.type={kind:'scalar',name:'DateTimeUtc'};
const cpu='cpu_avg:k.cpu_usage,cpu_n:k.cpu_usage';
const memory='mem_avg:k.cpu_usage,mem_n:k.cpu_usage';
const query=(name:string,fields:string)=>`data ${name}=query_remote! {
 from(demo::DeviceKpi).as!(k) |> project({day:k.name,${fields}})
 |> order_by(asc(k.name)) |> top(10)
};`;
const chart=(name:string,field:string,label:string)=>`LineChart(data=${name},view="${field}_view",spec={
 x:$.day,title:"${label} trend",series:[{value:$.${field},label:"${label}",unit:"%"}],
 formats:{day:{time_zone:TimeZone("Asia/Shanghai"),date_style:DateStyle::Date}}
})`;
for(const shared of [true,false]){
 const a=shared?'daily':'cpu_daily',b=shared?'daily':'mem_daily';
 const data=shared?query(a,cpu+','+memory):query(a,cpu)+query(b,memory);
 const source=data+`interaction! { on ${b}.mem_avg in mem_avg_view { drill_down(by: demo::DeviceKpi, mode: off); } }
 answer tree! {Answer [${chart(a,'cpu_avg','CPU')},${chart(b,'mem_avg','Memory')}]};`;
 const program=check(source,model,{host:dariHost});
 assert.deepEqual(program.warnings,[]);
 assert.deepEqual(program.answerFigures.map(f=>[f.source,f.spec.x,f.spec.value,f.spec.series]),[
  [a,'day','cpu_avg',undefined],[b,'day','mem_avg',undefined]
 ]);
 const lines:LineSource[]=[];
 const result=resolve(program,{},{model,onLineBlock:line=>lines.push(line)});
 assert.equal(result.queries,shared?1:2);
 assert.equal(result.interactionChart.id,'chart_2');
 assert.deepEqual(lines.map(l=>[l.name,l.spec.x,l.spec.value,l.spec.series,l.chart.unit]),[
  [a,'day','cpu_avg',undefined,'%'],[b,'day','mem_avg',undefined,'%']
 ]);
 assert.deepEqual(lines[0].chart.rows,[
  {category:'2026-12-06',series:'CPU',value:40},
  {category:'2026-12-07',series:'CPU',value:null}
 ]);
 assert.equal(lines[1].chart.rows[0].series,'Memory');
 assert.equal(lines[1].chart.rows[0].category,shared?'2026-12-06':'2026-12-10');
 assert.equal(lines[1].chart.title,'Memory trend');
 assert.equal(lines[1].interactions[0].mode,'off');
 assert.match(result.artifacts['chart_1.svg'],/2026-12-05T16:00:00.000Z/);
}

const fields={day:{kind:'scalar',name:'DateTimeUtc'},cpu:{kind:'scalar',name:'Float',presentation:{multiplier:100,suffix:'%'}}};
const metric={value:'cpu',label:'CPU',unit:'%'};
const spec={x:'day',series:[metric]};
const input=times.map(day=>({day,cpu:0.65}));
const chartData=dariHost.renderFigure('LineChart',spec,input,fields);
assert.equal(chartData.lineChart?.rows[0].value,65);
assert.match(chartData.content,/0\.65/);
const wide=dariHost.renderFigure('LineChart',{...spec,series:[metric,{...metric,label:'Memory',value:'memory'}]},
 input.map(r=>({...r,memory:0.25})),{...fields,memory:fields.cpu});
assert.equal(wide.lineChart,undefined);
assert.equal(wide.interactiveFigure?.option.series.length,2);
assert.throws(()=>dariHost.checkFigure('LineChart',{...spec,series:[{...metric,unit:'W'}]},fields),/unit/);
assert.throws(()=>dariHost.checkFigure('LineChart',{...spec,second:{value:'cpu'}},fields),/second/);
const uneven=[...input,{day:'2026-12-09T16:00:00.000Z',cpu:0.3}];
const fallback=dariHost.renderFigure('LineChart',spec,uneven,fields);
assert.equal(fallback.lineChart,undefined);
assert.equal(fallback.interactiveFigure?.type,'LineChart');
console.log('Single wide line preserved query scopes, declared actions, nominal units, local dates and fallback');
