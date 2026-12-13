import assert from 'node:assert/strict';
import {analyze,check,DiagnosticFailure,renderDiagnostics,type HostPort} from '../packages/dari-core/src/index.ts';
import {createFixtureModel} from '../packages/dari-core/src/testing/model.ts';
import {LanguageServer} from '../packages/dari/src/lsp/server.ts';
import {positionAt} from '../packages/dari/src/lsp/protocol.ts';

const {model,stats}=createFixtureModel();
model.datasets['demo::Other']={kind:'dataset',id:'other',symbol:'demo::Other',members:{}};
const host:HostPort={
 contractId:'test',components:['TestChart'],functions:{},reportStyle:'',
 checkFigure(){},renderFigure(){throw Error('checking a declaration must not render the chart');}
};
const data=`# 中文😀
data daily=query_remote! {
 from(demo::DeviceKpi).as!(k)
 |> project({label:k.name,cpu:k.cpu_usage,hidden:k.cpu_usage})
 |> order_by(desc(k.cpu_usage)) |> top(2)
};`.replaceAll('\n','\r\n');
const answer='answer tree! {Answer [TestChart(data=daily,spec={value:$.cpu})]};';
const action='drill_down(by: demo::DeviceKpi);';
const declaration='interaction! { on daily.cpu { '+action+' } }';
const compile=(src:string)=>check(src,model,{host});
const ordinary=compile(data+answer);
assert.deepEqual(ordinary.interactions,[]);
for(const src of [data+declaration+answer,data+answer+declaration+';',declaration+data+answer]){
 const p=compile(src);
 assert.deepEqual(p.warnings,[]);
 assert.equal(p.interactions.length,1);
 const item=p.interactions[0];
 assert.equal(item.source,'daily');assert.equal(item.field,'cpu');
 assert.equal(item.target,'demo::DeviceKpi');assert(item.valid);
 assert.equal(item.at,src.indexOf('on daily'));
 assert.equal(item.targetAt,src.indexOf('demo::DeviceKpi',item.at));
 assert.deepEqual(p.bindings.get('daily')?.modelPlan,ordinary.bindings.get('daily')?.modelPlan);
 assert.deepEqual([...p.bindings.keys()],['daily','answer']);
}
const repeated=compile(data+answer+declaration+declaration);
assert.equal(repeated.interactions.length,1);assert(repeated.interactions[0].valid);
for(const [original,replacement,code,word] of [
 ['daily','missing','source','missing'],
 ['.cpu','.absent','field','absent'],
 ['.cpu','.label','field','label'],
 ['.cpu','.constructor','field','constructor'],
 ['.cpu','.hidden','display','hidden'],
 ['demo::DeviceKpi','demo::Missing','target','demo::Missing'],
 ['demo::DeviceKpi','demo::Other','path','demo::Other']
]){
 const src=data+answer+'\r\n'+declaration.replace(original,replacement);
 const p=compile(src);
 assert.equal(p.bindings.get('answer')?.type.kind,'answer');
 assert.equal(p.interactions.length,1);assert.equal(p.interactions[0].valid,false);
 assert.equal(p.warnings.length,1);const d=p.warnings[0];
 assert.equal(d.code,'interaction-'+code);assert.equal(d.severity,'warning');
 assert.equal(src.slice(d.at,d.end),word);
 assert.match(renderDiagnostics(src,p.warnings,'Warnings'),/L7:\d+/);
}
const other='drill_down(by: demo::Other);';
for(const conflict of [
 declaration.replace(action,action+other),
 declaration.replace(' } }',' } on daily.cpu { '+other+' } }'),
 declaration+declaration.replace(action,other)
]){
 const p=compile(data+answer+conflict);
 assert.equal(p.interactions.length,2);assert(p.interactions.every(x=>!x.valid));
 const d=p.warnings.find(d=>d.code==='interaction-conflict')!;
 assert.equal(d.at,p.interactions[1].targetAt);
}
for(const malformed of [
 'interaction! {}','interaction! { on daily.cpu {} }',
 declaration.replace('demo::DeviceKpi','"demo::DeviceKpi"'),
 declaration.replace('demo::DeviceKpi','demo::DeviceKpi, where: True'),
 declaration.replace('daily.cpu','daily.cpu.extra'),
 declaration.replace('drill_down','other_action')
]){
 assert.throws(()=>compile(data+malformed+answer),DiagnosticFailure);
 const result=analyze(data+malformed+'\n'+answer,model,{host});
 assert(result.diagnostics.some(d=>d.stage==='syntax'));
 assert.equal(result.program?.bindings.get('answer')?.type.kind,'answer');
}
const uri='file:///interaction.dari',notifications:any[]=[];
const server=new LanguageServer({checker:model,options:{host}},(_,payload)=>notifications.push(payload));
function request(text:string,method:string,offset:number):any{
 server.handle('textDocument/didOpen',{textDocument:{uri,text,version:1}});
 return server.handle('textDocument/'+method,{textDocument:{uri},position:positionAt(text,offset)});
}
const source=data+answer+'\r\n'+declaration,metricAt=source.lastIndexOf('.cpu')+1;
assert.match(request(source,'hover',metricAt).contents.value,/Float/);
assert(request(source.replace('daily.cpu','daily.'),'completion',metricAt).items.some((i:any)=>i.label==='cpu'));
assert(request(source,'completion',source.lastIndexOf('demo::')+6).items.some((i:any)=>i.label==='demo::DeviceKpi'));
const invalid=source.replace('by: demo::DeviceKpi','by: demo::Missing');
request(invalid,'hover',metricAt);
const warning=notifications.at(-1).diagnostics[0];
assert.equal(warning.code,'interaction-target');assert.equal(warning.severity,2);
assert.deepEqual(warning.range.start,positionAt(invalid,invalid.lastIndexOf('demo::Missing')));
assert.equal(stats.executions,0);
console.log('interaction! declarations, scoped preferences, nonfatal diagnostics, syntax recovery and LSP passed');
