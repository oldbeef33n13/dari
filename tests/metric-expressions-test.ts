import assert from 'node:assert/strict';
import {registerExpressions,checkExpressions} from '../packages/dari-model/src/metric-expressions.ts';
import {composeMetrics} from '../packages/dari-model/src/ranked-metrics.ts';

// A second vocabulary exercises the platform without any IC identities or states.
const domain=['Paid','Void','Pending',null];
const seeds={all:domain,cancelled:['Void']};
const x={version:1,aliases:[{id:'m_share',term:'结算占比'}],questions:[{term:'质量分',question:'请提供评分规则？'}]};
const make=(id:string,op:string,...args:string[])=>({id,label:id,op,args});
const n={version:1,metrics:[
  make('m_share','ratio','m_paid','m_valid'),
  make('m_paid','members','Paid'),
  make('m_valid','difference','all','cancelled'),
  make('m_joined','union','m_paid','cancelled'),
  make('m_overlap','intersection','m_valid','m_joined')
]};
const registry=registerExpressions(domain,seeds,n,x);
assert.deepEqual(registry.entries.get('m_valid')?.formula,{kind:'count',members:['Paid','Pending',null]});
assert.deepEqual(registry.entries.get('m_overlap')?.formula,{kind:'count',members:['Paid']});
assert.equal(registry.aliases.get('结算占比'),'m_share');
const verify=(row:Record<string,unknown>)=>checkExpressions(registry.entries,['m_share','m_paid','m_valid'],row);
verify({m_share:null,m_paid:0,m_valid:0});
verify({m_share:0.25,m_paid:1,m_valid:4});
for(const row of [{m_share:0,m_paid:0,m_valid:0},{m_share:1.2,m_paid:6,m_valid:5},
  {m_share:0.5,m_paid:1,m_valid:3},{m_share:null,m_paid:1,m_valid:0}])assert.throws(()=>verify(row));
for(const entry of [
  make('m_cycle','difference','all','m_cycle'),make('m_invalid','members','Mystery'),
  make('m_bad','ratio','all','m_paid'),make('m_bad','ratio','m_share','all'),
  make('m_undefined','union','all','missing'),make('m_script','eval','all','all'),
  make('m_paid','members','Void'),make('m_id()','members','Paid'),
  {...make('m_new','members','Paid'),code:'run()'},
])assert.throws(()=>registerExpressions(domain,seeds,{...n,metrics:[...n.metrics,entry]},x));
assert.throws(()=>registerExpressions(domain,seeds,n,x,['结算占比']));
assert.throws(()=>registerExpressions(domain,seeds,n,{...x,aliases:[{id:'unknown',term:'未知'}]}));
const plan=composeMetrics({groups:{region:{grain:['country'],prefix:['country']}},
  metrics:{all:{requires:[]},cancelled:{requires:[]},...Object.fromEntries(registry.entries)}},
  'region',['m_share']);
assert.deepEqual(plan.selection.dependencies,['m_paid','all','cancelled','m_valid','m_share']);
