import assert from 'node:assert/strict';
import type {IntentType, ModelCheckPort} from '../packages/dari-core/src/index.ts';
import {addresses, profileProjection} from '../packages/dari-model/src/table-profiles.ts';

// Model of an already projected port → physical link join followed by
// outer sorting and limiting, with no second project. The two port labels
// are identical. A device's name must not determine which end it belongs to.
function dataset(id:string,symbol:string,keys:string[],identity:string){
 const members=Object.fromEntries(keys.map(key=>[key,{symbol:key,owner:id,capabilities:{projectable:true}}]));
 return {id,symbol,members,identityKeys:[identity]};
}
const port=dataset('p','ic::NetworkPort::SOURCE',['port_id','ref_parent_ne'],'port_id');
const wire=dataset('l','ic::PhysicalLink::SOURCE',['physical_link_id','physical_link_name',
 'physical_link_a_ne_name','physical_link_z_ne_name','a_port_name','z_port_name',
 'a_ne_res_id','z_ne_res_id','a_port_dn','z_port_dn'],'physical_link_id');
const relation=(side:string)=>({symbol:'ic::NETWORK_PORT_AT_LINK_'+side+'_END',from:'p',to:'l',
 fromCardinality:'Optional',toIdentityDeterminesJoin:true});
const checker={datasets:{[port.symbol]:port},relations:Object.fromEntries(['A','Z'].map(s=>[relation(s).symbol,relation(s)]))} as unknown as ModelCheckPort;
const col=(key:string)=>({kind:'member',member:wire.members[key],node:1});
for(const local of ['A','Z']){
 const fields={device:col(local==='A'?'physical_link_z_ne_name':'physical_link_a_ne_name'),
  name:col('physical_link_name'),port:col(local==='A'?'z_port_name':'a_port_name')};
 const leaf={source:{kind:'scan',nodes:[{dataset:port},{dataset:wire}],root:0},steps:[
  {kind:'filter'},{kind:'connect',from:0,to:1,relation:relation(local)},
  {kind:'project',value:{kind:'record',fields}}]};
 const wrapper={source:{kind:'regroup',inputs:[leaf]},steps:[{kind:'order_by'},{kind:'take',count:10}]} as unknown as IntentType;
 const original=JSON.stringify(wrapper);
 const keys=['name','device','port'];
 const projected=profileProjection(wrapper,keys,false,checker);
 assert.deepEqual(projected.links.map(l=>[l.index,l.domain]),[[1,'device'],[0,'link'],[2,'port']]);
 assert.equal(projected.intent.steps,wrapper.steps);
 assert.equal(projected.intent.source.inputs[0].steps.length,4);
 assert.deepEqual(projected.hidden.length,5);
 assert.equal(JSON.stringify(wrapper),original);
 const row={name:'wire',device:'peer',port:'GE1',__dari_entity_0:'peer-id',__dari_entity_1:'link-id',
  __dari_entity_2:'peer-port',__dari_entity_2_owner:'peer-id',__dari_entity_2_device:'peer-id'};
 const actual=addresses(projected,[row,{...row,__dari_entity_2_owner:'other'}],keys);
 assert.deepEqual(actual.internalEntities!.map(l=>l.ids),[['peer-id','peer-id'],['link-id','link-id'],['peer-port',null]]);
 const grouped={...wrapper,steps:[{kind:'group_by'},...wrapper.steps]} as IntentType;
 assert.equal(profileProjection(grouped,keys,false,checker).links.length,0);
 assert.equal(profileProjection({...wrapper,source:{kind:'union_all',inputs:[leaf,leaf]} as IntentType['source']},keys,false,checker).links.length,0);
}
console.log('IC navigation: ordered port-to-link joins preserve endpoint identities');
