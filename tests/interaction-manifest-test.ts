import assert from 'node:assert/strict';
import type {CheckedInteraction} from '../packages/dari-core/src/index.ts';
import {devicePolicy,columnPolicies,describeInteractions} from '../packages/dari-model/src/interaction-manifest.ts';
import {compileInteractions,pageInputs} from '../packages/dari-model/src/interaction-ir.ts';
import {answerDelivery} from '../packages/dari-model/src/answer-delivery.ts';
import type {SessionLike} from '../packages/dari-model/src/host.ts';

const rule=(kind:CheckedInteraction['kind'],target='',extra:Partial<CheckedInteraction>={}):CheckedInteraction=>({
 kind,target,field:'name',source:'devices',at:1,end:2,targetAt:1,valid:true,...extra
});
const notices:string[]=[];
const base=rule('open_profile','',{mode:'off'});
const allow=rule('open_profile','',{view:'catalog'});
const alarms=rule('action','ic::current_alarms');
const site=rule('navigate','ic::Site::SOURCE',{via:'ic::DEVICE_BELONGS_TO_SITE'});
assert.deepEqual(devicePolicy([base,allow,site,alarms],'name',notices),
 {enabled:true,declared:true,site:true,alarms:true});
assert.deepEqual(devicePolicy([alarms,site,allow,base],'name',notices),
 {enabled:true,declared:true,site:true,alarms:true});
assert.equal(devicePolicy([base],'name',notices).enabled,false);
assert.equal(devicePolicy([site],'name',notices).declared,false);
assert.equal(notices.length,0);
assert.equal(devicePolicy([alarms,{...alarms,mode:'off'}],'name',notices).alarms,false);
assert.equal(devicePolicy([rule('action','ic::unknown')],'name',notices).alarms,undefined);
assert.equal(devicePolicy([{...site,via:'ic::OTHER'}],'name',notices).site,undefined);
assert.equal(devicePolicy([alarms],'class',notices).alarms,undefined);
assert.equal(notices.length,4);
const columns=['device','alarm','link','device'].map((domain,index)=>({domain,index}));
const disabled=columnPolicies([{...base,field:'event'},{...base,field:'wire'},base,allow],columns,['name','event','wire','peer'],notices);
assert.deepEqual([...disabled.values()].map(v=>v.enabled),[true,false,false,true]);
assert.equal(notices.length,4);
const level={chartId:'chart_1',member:'secret_severity',labels:['重要','缺失'],values:['secret_major',null]};
const sameDimension={...level,chartId:'chart_3',declarationAt:0};
const resource={chartId:'chart_4',member:'secret_resource',labels:['网元'],values:[7]};
const charts=[
 {id:'chart_1',kind:'figure',figure:{type:'PieChart'}},
 {id:'chart_2',drills:[{target:'site',preferred:true},{target:'device'}],range:{actionId:'secret'},path:true},
 {id:'chart_3',kind:'figure',figure:{type:'BarChart'}},
 {id:'chart_4',kind:'figure',figure:{type:'BarChart'}}
];
const tables=[
 {id:'table_1',actionId:'secret',columns:[{type:'string'}],total:1049,entities:[
  {column:0,label:'查看告警详情',ids:['secret']},{column:1,label:'查看设备档案',ids:['secret']},
  {column:2,label:'查看设备档案',ids:['secret']}],site:true,alarms:true},
 {id:'table_2',snapshot:true,matchedTotal:150,total:110,columns:[]},
 {id:'table_3',snapshot:true,total:10},
 {id:'table_4',actionId:'secret',total:1049,columns:[]}
];
const query='secret_shared_query';
const ir=compileInteractions(charts,tables,new Set(['chart_2']),new Map([
 ['table_1',{query,filters:[level,sameDimension,resource,{...level,chartId:'chart_5'}]}],
 ['table_2',{query,filters:[level]}],
 ['table_4',{query,filters:[{...level,declarationAt:1}]}]
]));
const {manifest,receipt,reactive,chartLinks,tableLinks}=describeInteractions(ir);
const [full,preview,legacy,,pie,line]=manifest.blocks;
assert.equal(full.coverage,'full');
assert.deepEqual(full.actions.filter(a=>a.kind==='open_profile').map(a=>a.label),['查看告警详情','查看设备档案']);
assert.equal(full.actions.find(a=>a.kind==='open_profile')?.origin,'inferred');
assert.equal(full.actions.find(a=>a.kind==='action')?.origin,'declared');
assert.equal(preview.coverage,'preview');
assert.ok(preview.unavailable.length);
assert.ok(!legacy.actions.some(a=>a.kind==='sort'));
assert.deepEqual(pie.actions.filter(a=>a.kind==='filter').map(a=>a.origin),['inferred','declared']);
assert.deepEqual(line.actions.filter(a=>a.kind==='drill_down').map(a=>a.origin),['declared','inferred']);
assert.ok(line.actions.some(a=>a.kind==='drill_path'));
assert.doesNotMatch(JSON.stringify({manifest,reactive})+receipt,/secret|缺失|重要|网元|actionId|query|member/);
assert.equal(manifest.version,1);
assert.equal(ir.irVersion,1);
assert.deepEqual(reactive,{version:1,bindings:[
 {source:'chart_1',target:'table_1',dimension:'dimension_1',origin:'inferred'},
 {source:'chart_1',target:'table_4',dimension:'dimension_1',origin:'declared'},
 {source:'chart_3',target:'table_1',dimension:'dimension_1',origin:'declared'},
 {source:'chart_4',target:'table_1',dimension:'dimension_2',origin:'inferred'}
]});
assert.deepEqual(chartLinks.get('chart_1'),{targets:['table_1','table_4'],labels:level.labels,dimension:'dimension_1',explicit:['table_4']});
assert.deepEqual(tableLinks.get('table_4'),[{chartId:'chart_1',labels:level.labels,dimension:'dimension_1'}]);
assert.equal(tableLinks.has('table_2'),false);
const [one,other,alias,independent]=ir.bindings;
assert.equal(one.transition.set,alias.transition.set);
assert.notEqual(one.transition.set,other.transition.set);
assert.notEqual(one.transition.set,independent.transition.set);
assert.equal(one.transition.set.initial,null);
assert.equal(one.transition.resetOffset,ir.tables[0].reads.window);
assert.notEqual(one.transition.resetOffset,other.transition.resetOffset);
assert.deepEqual(other.transition.resetOffset.initial,{offset:0,size:25});
const request={action:'page',version:1,chartId:'table_1',deliveryId:'d',actionId:'a',sessionId:'s',page:0} as const;
const a={chartId:'chart_1',index:0},b={chartId:'chart_4',index:0};
assert.equal(pageInputs(ir,request).filter,undefined);
assert.deepEqual(pageInputs(ir,{...request,filter:[a,b]}).filter,[
 {member:level.member,value:'secret_major'},{member:resource.member,value:7}
]);
assert.deepEqual(pageInputs(ir,{...request,filter:{...a,index:1}}).filter,{member:level.member,value:null});
assert.deepEqual(pageInputs(ir,{...request,chartId:'table_4',page:41,filter:a}).filter,{member:level.member,value:'secret_major'});
for(const filter of [[],[a,a],[a,{...a,chartId:'chart_3'}],{...a,index:-1},{...a,index:2},{...a,index:0.5},
 {...a,member:level.member},{...a,chartId:'chart_5'}]){
 assert.throws(()=>pageInputs(ir,{...request,filter}),/Invalid chart selection/);
}
assert.throws(()=>pageInputs(ir,{...request,chartId:'table_4',filter:b}),/Invalid chart selection/);
assert.throws(()=>pageInputs(ir,{...request,chartId:'table_2',filter:a}),/Invalid table page/);
assert.throws(()=>pageInputs(ir,{...request,page:42}),/Invalid table page/);
assert.throws(()=>pageInputs(ir,{...request,facet:{field:'column_2'}}),/Unknown visible table column/);
const ambiguous=compileInteractions(charts,tables,new Set(),new Map([['table_1',{query,filters:[level,level]}]]));
assert.equal(ambiguous.bindings.length,0);
assert.throws(()=>pageInputs(ambiguous,{...request,filter:a}),/Invalid chart selection/);
const preferred=compileInteractions(charts,tables,new Set(),new Map([
 ['table_1',{query,filters:[level]}],
 ['table_4',{query,filters:[{...level,preferred:true,declarationAt:1}]}]
]));
assert.deepEqual(describeInteractions(preferred).chartLinks.get('chart_1')?.targets,['table_4','table_1']);
const reserve=answerDelivery();
const events=['user'];
const session={get seq(){return events.length;},eventAt:(seq:number)=>({
 seq,type:'user/message',data:{source:{kind:events[seq],rpcId:'request-'+seq}}
})} as SessionLike;
const single='data x=1; answer tree! { Answer [UseValue(ref=x)] };';
const pending=reserve(session,single)!;
assert.match(reserve(session,single)!.notice!,/等待/);
pending.release!(); // failure before injection permits correction
const sent=reserve(session,single)!;
sent.delivered!('first');sent.release!();
events.push('push-to-user');
assert.match(reserve(session,single)!.notice!,/已交付/);
assert.match(reserve(session,single.replace('1','2'))!.notice!,/已交付/);
const added=single.replace('answer','data y=2; answer');
assert.match(reserve(session,added)!.notice!,/已交付/);
const follow=reserve(session,added.replace('ref=x','ref=y'))!;
assert.equal(follow.notice,undefined);
follow.delivered!('second');follow.release!();
events.push('user');
assert.equal(reserve(session,single)?.notice,undefined);
assert.equal(reserve({} as SessionLike,single),undefined);
console.log('Interaction manifest, scoped device policies and provenance passed');
