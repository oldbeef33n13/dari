import assert from 'node:assert/strict';
import {dariHost} from '../packages/dari-model/src/dari-host.ts';
import type {FigureOutput} from '@local/dari-core';

const scalar=(name:string)=>({kind:'scalar',name});
const text=scalar('String'),number=scalar('Float');
const fields={category:text,series:text,value:number,other:number,size:number,time:scalar('EpochMillis'),secret:text};
const categories=['华东','华南','华北','华中'];
const rows=categories.map((category,i)=>({
 category,series:'A',value:[30,52,76,25][i],other:[90,21,55,34][i],size:5+i*3,
 time:Date.UTC(2026,11,10)+[0,1,4,9][i]*3600000,secret:'never-deliver',
}));
const grouped=[...rows,...rows.map(r=>({...r,series:'B',value:r.other}))];
const labels={series:{entries:[['A','服务器'],['B','网络设备']]}};
const measures=[{value:'value',label:'内存',unit:'%'},{value:'other',label:'CPU',unit:'%'}];
const variant=(name:string,value:string)=>({[Symbol.for('dari.enum')]:true,enum:name,variant:value});
type Rows=Record<string,unknown>[];
const examples:unknown[]=[];
function preview(type:string,title:string,spec:Record<string,unknown>,data:Rows=rows,nodes?:Rows){
 const rendered:FigureOutput=dariHost.renderFigure(type,{title,...spec},data,fields,nodes);
 assert.match(rendered.content,/<svg/);
 assert.equal(rendered.lineChart,undefined);
 const figure=rendered.interactiveFigure;
 assert.ok(figure,title);
 assert.equal(figure.type,type);
 const json=JSON.stringify(figure);
 assert.ok(!/never-deliver|tooltip|itemStyle|rawRows|__series|__value/.test(json));
 const copy=JSON.parse(json);
 assert.deepEqual(copy,figure);
 examples.push({id:'chart_'+(examples.length+1),title,kind:'figure',figure});
 return copy;
}
const bar={category:'category',value:'value'};
const long={...bar,series:'series',value_labels:labels};
const direct={x:'category',value:'value'};
const two={...direct,series:'series'};
const h=preview('BarChart','各区域设备量',{...bar,orientation:variant('Orientation','Horizontal'),style:{sort:'desc'},marks:[{value:100,label:'阈值'}]});
assert.deepEqual(h.option.yAxis.data,['华北','华南','华东','华中']);
assert.equal(h.option.yAxis.inverse,true);
assert.equal(h.option.series[0].markLine.data[0].xAxis,100);
assert.equal(h.option.xAxis.max,100);
assert.deepEqual(h.option.series[0].data,[76,52,30,25]);
const g=preview('GroupedBarChart','按区域和设备类型对比',long,grouped);
assert.deepEqual(g.option.series.map(s=>s.name),['服务器','网络设备']);
const st=preview('StackedBarChart','设备类型占比',{...long,mode:variant('StackMode','Percent')},grouped);
assert.equal(st.unit,'%');
assert.equal(st.option.series[0].data[0],25);
assert.equal(st.option.series[0].stack,'total');
const wideSpec={category:'category',metrics:measures,value_labels:{category:{entries:[['华南','南区']]}}};
dariHost.checkFigure('MultiBarChart',wideSpec,fields);
const multi=preview('MultiBarChart','各区域资源利用率',wideSpec);
assert.equal(multi.option.xAxis.data[1],'南区');
assert.equal(multi.unit,'%');
assert.deepEqual(multi.option.series.map(s=>s.name),['内存','CPU']);
const line=preview('LineChart','资源使用趋势',{x:'time',series:measures,formats:{time:{time_zone:'Asia/Shanghai',date_style:'Time'}}});
assert.equal(line.option.xAxis.type,'time');
assert.equal(line.timeLabels[0][1],'08:00:00');
assert.deepEqual(line.option.series[1].data[2],[rows[2].time,55]);
assert.equal(line.timeZone,'Asia/Shanghai');
const area=preview('AreaChart','区域分布',{...two,value_labels:labels},grouped);
assert.deepEqual(area.option.series[0].areaStyle,{});
const pie=preview('PieChart','各区域占比',{...direct,donut:true,value_labels:{category:{entries:[['华北','北区']]}}});
assert.equal(pie.option.series[0].data[2].name,'北区');
assert.equal(pie.donut,true);
const scatter=preview('ScatterChart','资源相关性',{x:'other',value:'value',size:'size',unit:'%'});
assert.deepEqual(scatter.option.series[0].data[0].value,[90,30]);
const hist=preview('Histogram','内存利用率分布',{value:'value',bins:4},grouped);
assert.equal(hist.option.series[0].data.reduce((a,b)=>a+b),grouped.length);
const box=preview('BoxPlot','内存利用率分位数',direct,grouped);
assert.equal(box.option.series[0].data[0].length,5);
const heat=preview('Heatmap','设备热力分布',{...two,value_labels:labels},grouped);
assert.deepEqual(heat.option.yAxis.data,['服务器','网络设备']);
assert.deepEqual(heat.option.series[0].data[0],[0,0,30]);
const radar=preview('RadarChart','区域对比',two,grouped);
assert.equal(radar.option.radar.indicator.length,4);
const flow=preview('Sankey','流量分配',two,grouped);
assert.equal(flow.option.series[0].links.length,8);
const nodes=[...categories.map(id=>({id,depth:0})),{id:'hidden-id',label:'网关',depth:1}];
const graph=preview('NetworkGraph','设备网络拓扑',{x:'category',series:'series'},rows.map(r=>({...r,series:'hidden-id',label:'连接'})),nodes);
assert.ok(!JSON.stringify(graph).includes('hidden-id'));
assert.equal(graph.option.series[0].links[0].target,'网关');
const gauge=preview('Gauge','各区域利用率',{...direct,unit:'%',marks:[{value:80}]});
assert.equal(gauge.option.series.length,4);
const combo=preview('BarChart','内存与吞吐量',{...bar,unit:'%',second:{value:'other',label:'吞吐量',unit:'Mbps'}});
assert.equal(combo.option.series[1].yAxisIndex,1);
assert.equal(combo.secondUnit,'Mbps');
// Preserve nonuniform time spacing when categorical line controls are not applicable.
const irregular=preview('LineChart','采样时刻',{x:'time',value:'value'});
assert.equal(irregular.timeLabels.length,4);
const repeated=rows.map(r=>({...r,category:'同名'}));
for (const [type,spec] of [['LineChart',direct],['BarChart',bar]] as const){
 const figure=preview(type,'同名设备',spec,repeated);
 assert.deepEqual(figure.option.xAxis.data,repeated.map(r=>r.category));
 assert.deepEqual(figure.option.series[0].data,repeated.map(r=>r.value));
}
const matrix=Array.from({length:110},(_,i)=>Array.from({length:12},(_,j)=>({
 category:String(i),series:'设备 '+j,value:(i+j)%11===0?null:i+j,
}))).flat();
const pivot=preview('LineChart','多设备采样',two,matrix);
assert.equal(pivot.option.series.length,12);
assert.equal(pivot.option.xAxis.data.length,110);
for(let j=0;j<12;j++)assert.deepEqual(pivot.option.series[j].data,matrix.filter(r=>r.series==='设备 '+j).map(r=>r.value));
const regular:FigureOutput=dariHost.renderFigure('LineChart',direct,rows,fields);
assert.ok(regular.lineChart);
const longRows=Array.from({length:500},(_,i)=>({category:String(i),value:i}));
const longLine=dariHost.renderFigure('LineChart',direct,longRows,fields);
assert.equal(longLine.lineChart?.rows.length,500);
assert.equal(longLine.lineChart?.rows[499].value,499);
assert.equal(regular.interactiveFigure,undefined);
const empty:FigureOutput=dariHost.renderFigure('BarChart',bar,[],fields);
assert.equal(empty.interactiveFigure,undefined);
console.log('Interactive figure previews passed:',examples.length);
