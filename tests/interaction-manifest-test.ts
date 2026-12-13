import assert from 'node:assert/strict';
import type {CheckedInteraction} from '../packages/dari-core/src/index.ts';
import {devicePolicy,columnPolicies,describeInteractions} from '../packages/dari-model/src/interaction-manifest.ts';
import {answerDelivery} from '../packages/dari-model/src/answer-delivery.ts';
import type {SessionLike} from '../packages/dari-model/src/host.ts';

const rule=(kind:CheckedInteraction['kind'],target='',extra:Partial<CheckedInteraction>={}):CheckedInteraction=>({
 kind,target,field:'name',source:'devices',at:1,end:2,targetAt:1,valid:true,...extra
});
const notices:string[]=[];
const base=rule('open_profile','',{mode:'off'});
const allow=rule('open_profile','',{view:'catalog'});
const alarms=rule('action','ic::current_alarms');
const site=rule('navigate','ic::SITE',{via:'ic::DEVICE_BELONGS_TO_SITE'});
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
const {manifest,receipt}=describeInteractions([
 {id:'chart_1',kind:'figure',link:{targets:['table_1','table_2'],explicit:['table_2']}},
 {id:'chart_2',drills:[{target:'site',preferred:true},{target:'device'}],range:{actionId:'secret'},path:true}
],[
 {id:'table_1',columns:[],total:1049,entities:[
  {column:0,label:'查看告警详情',ids:['secret']},{column:1,label:'查看设备档案',ids:['secret']},
  {column:2,label:'查看设备档案',ids:['secret']}],site:true,alarms:true},
 {id:'table_2',snapshot:true,matchedTotal:150,total:110,columns:[]},
 {id:'table_3',snapshot:true,total:10}
],new Set(['chart_2']));
const [full,preview,legacy,pie,line]=manifest.blocks;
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
assert.doesNotMatch(JSON.stringify(manifest)+receipt,/secret/);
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
