import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {resolveTopologyContext,type TopologyTarget} from '../packages/dari-model/src/topology-context.ts';

// Names and indices are intentionally reused across devices. The link IDs
// have no relationship to port or device IDs; both local orientations occur.
const db=new DatabaseSync(':memory:');
try{
 db.exec(`
  CREATE TABLE T_CURRENT_ALARM(CSN INTEGER,ALARMNAME TEXT,MEDN TEXT,MECATEGORY TEXT,TENANTID TEXT,MOI TEXT);
  CREATE TABLE EntNetworkElementView(id TEXT,name TEXT,tenantId TEXT,sn TEXT);
  CREATE TABLE EnterpriseNetworkLTP(id TEXT,name TEXT,tenantId TEXT,refParentNE TEXT,portIndex TEXT);
  CREATE TABLE EnterprisePhysicalLink(id TEXT,name TEXT,tenantId TEXT,linkStatus INTEGER,
    aNeResId TEXT,zNeResId TEXT,aPortDn TEXT,zPortDn TEXT);
  INSERT INTO EntNetworkElementView VALUES
   ('d','access','t','serial'),('r','core','t','d'),('s','switch','t','serial2'),
   ('x','foreign','other','serial'),('r2','router','t','dup'),('s2','switch2','t','dup');
  INSERT INTO EnterpriseNetworkLTP VALUES
   ('local','Ethernet7','t','d','7'),('far','Ethernet7','t','r','7'),('second','Ethernet7','t','s','7'),
   ('third','Ethernet7','t','r2','7'),('fourth','Ethernet7','t','s2','7'),
   ('alt1','alt','t','d','3'),('alt2','alt','t','d','3'),('remote','foreign port','other','x','7'),
   ('wrong','foreign port','other','d','7');
  INSERT INTO EnterprisePhysicalLink VALUES
   ('l1','link-1','t',2,'d','r','local','far'),('l2','link-2','t',0,'s','d','second','local'),
   ('l3','link-3','t',0,'d','r2','local','third'),('l4','link-4','t',0,'s2','d','fourth','local'),
   ('l5','foreign link','other',2,'d','x','local','remote'),
   ('l6','foreign endpoint','t',2,'d','x','local','remote'),
   ('l7','wrong parent','t',2,'d','s','local','far'),
   ('l8','self','t',0,'d','d','local','local'),
   ('l9','missing','t',0,'d','s','local',NULL);
  INSERT INTO T_CURRENT_ALARM VALUES
   (99,'alarm','d','NetworkElement','t','Port ID=7'),
   (98,'alarm','serial','NetworkElement','t',' Port ID = 7 '),
   (97,'alarm','dup','NetworkElement','t','Port ID=7'),
   (96,'alarm','d','NetworkElement','t','Port ID=3'),
   (95,'alarm','d','NetworkElement','t','Port ID=7; Port ID=3'),
   (94,'alarm','d','PhysicalServer','t','Port ID=7'),
   (93,'alarm','x','NetworkElement','t','Port ID=7'),
   (92,'alarm','d','NetworkElement',NULL,'Port ID=7'),
   (91,'alarm','d','NetworkElement','t','Port ID=7'),
   (91,'other','x','NetworkElement','other','Port ID=7'),
   (90,'alarm','d','NetworkElement','t','Port ID=15');
 `);
 const target:TopologyTarget={domain:'alarm',id:'99'};
 const alarm=(id:string)=>resolveTopologyContext(db,{...target,id});
 const local=alarm('99');
 assert.equal(local.status,'resolved');
 assert.equal(local.tenant,'t');
 assert.equal(local.device?.id,'d'); // preferred over serial 'd'
 assert.equal(local.port?.id,'local');
 assert.equal(local.multiplePeers,true);
 assert.deepEqual(local.links?.map(l=>[l.id,l.localSide,l.peer.id,l.peerPort.id]),[
  ['l1','A','r','far'],['l2','Z','s','second'],['l3','A','r2','third'],['l4','Z','s2','fourth']
 ]);
 assert.match(local.note,/不能推断唯一对端/);
 assert.doesNotMatch(JSON.stringify(local),/foreign|l5|l6|l7|l8|l9|wrong/);
 assert.match(local.dari.port!,/ic::PortById\("local"\)/);
 assert.match(local.dari.links!,/peer_device:case_when\(l.physical_link_id in \[ic::PhysicalLinkById\("l1"\),ic::PhysicalLinkById\("l3"\)\]/);
 assert.deepEqual(alarm('98').links,local.links); // serial fallback within tenant
 const many=alarm('96');
 assert.equal(many.status,'ambiguous');
 assert.deepEqual(many.ports?.map(p=>p.id),['alt1','alt2']);
 assert.equal(many.dari.port,undefined);
 assert.equal(many.links,undefined);
 assert.equal(alarm('95').port,undefined);
 assert.equal(alarm('90').port,undefined);
 assert.equal(alarm('94').status,'unsupported');
 for(const id of ['97','93','92','91','0','099','99 OR 1=1','-2','1e2','9007199254740993']){
  assert.equal(alarm(id).status,'not_found');
 }
 for(const [domain,id] of [['alarm','99'],['device','d'],['port','local'],['link','l2']] as const){
  assert.equal(resolveTopologyContext(db,{domain,id,tenant:'other'}).status,'not_found');
 }
 assert.equal(resolveTopologyContext(db,{domain:'device',kind:'Server',id:'d'}).status,'unsupported');
 const device=resolveTopologyContext(db,{domain:'device',id:'d',tenant:'t',kind:'NetworkDevice'});
 assert.deepEqual(device.ports?.map(p=>p.id),['alt1','alt2','local']);
 assert.equal(device.links,undefined);
 const port=resolveTopologyContext(db,{domain:'port',id:'far'});
 assert.equal(port.links?.[0].peer.id,'d');
 assert.equal(port.links?.[0].peerPort.id,'local');
 assert.equal(port.multiplePeers,false);
 assert.match(port.dari.links!,/peer_device:l.physical_link_a_ne_name/);
 const link=resolveTopologyContext(db,{domain:'link',id:'l2'});
 assert.equal(link.endpoints?.A.device.id,'s');
 assert.equal(link.endpoints?.Z.port.id,'local');
 assert.match(link.dari.links!,/a_device:l.physical_link_a_ne_name/);
 assert.equal(link.links,undefined);
 for(const id of ['l6','l7','l8','l9']){
  assert.equal(resolveTopologyContext(db,{domain:'link',id}).status,'not_found');
 }
 const clipped=resolveTopologyContext(db,target,1);
 assert.equal(clipped.truncated,true);
 assert.equal(clipped.links?.length,1);
 assert.match(clipped.dari.links!,/top\(1\)/);
 assert.doesNotMatch(clipped.dari.links!,/l2/);
 assert.throws(()=>resolveTopologyContext(db,target,0),/limit/);
 db.exec("INSERT INTO EnterpriseNetworkLTP VALUES ('local','counterfeit','other','x','1')");
 assert.equal(alarm('99').port,undefined);
 assert.equal(resolveTopologyContext(db,{domain:'port',id:'local',tenant:'t'}).status,'not_found');
}finally{db.close();}
console.log('IC topology context: tenant-scoped identity, port index, endpoint direction and ambiguity passed');
