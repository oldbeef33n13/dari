import assert from 'node:assert/strict';
import {distributionReader,subtotal,withRollup,type Distribution} from '../packages/dari-model/src/distribution.ts';
import {proveQuery} from '../packages/dari-model/src/semantic-proof.ts';

const n:Distribution={
  subject:['包裹'],op:['件数','分布'],scope:/^(仓库[A-Z])/,scopeQuestion:'哪个仓库？',
  source:'demo::Parcel::SOURCE',identity:'uid',root:'region',glue:['按','的','及','每种'],
  dimensions:{
    region:{column:'d.region',optional:false,label:'片区',total:'片区件数',words:['片区']},
    color:{column:'d.color',optional:true,label:'颜色',total:'颜色件数',words:['颜色']},
    size:{column:'d.size',optional:true,label:'尺寸',total:'尺寸件数',words:['尺寸']},
  },
  scopeRows:scope=>'let scoped=d |> filter(d.depot=='+JSON.stringify(scope)+');',
  authorize:async()=>{throw Error('DENIED');},note:'包裹登记',missing:'未填',
};
const read=distributionReader(n);
const q='按片区的包裹颜色分布及每种颜色的尺寸件数';
assert.equal(read(q)?.kind,'confirm');
assert.equal(read(q,'仓库A或B')?.kind,'confirm');
const plan=read(q,'仓库A');
assert(plan?.kind==='query');
await assert.rejects(plan.authorize!({}),/DENIED/);
assert.equal(proveQuery(plan.contract,plan.source).status,'PROVEN');
for(const [x,y] of [['d.color','d.size'],['d.uid','d.other'],['仓库A','仓库B'],['count()','sum(p.n)'],['allow_none','deny_none']]){
  assert.equal(proveQuery(plan.contract,plan.source.replace(x,y)).status,'MISMATCH');
}
for(const bad of ['昨日','排除退件','点击看明细','前3','占比','或者尺寸'])assert.equal(read('仓库A'+q+bad)?.kind,'manual');
assert.throws(()=>distributionReader({...n,glue:['尺寸']}),/AMBIGUOUS_TERM/);
const r=plan.rollup!;
const rows=[{k0:'a',k1:null,k2:'1',n:4},{k0:'a',k1:null,k2:null,n:3},{k0:'b',k1:null,k2:null,n:2}];
const shown=subtotal(rows,r);
assert.deepEqual(shown.map(x=>x.subtotal),[7,7,2]);
assert.equal(shown[1].k2,'未填');
assert.equal(rows[1].k2,null);
assert.throws(()=>subtotal([...rows,rows[0]],r),/INVALID_GROUP/);
assert.throws(()=>subtotal([{...rows[0],k2:'未填'}],r),/AMBIGUOUS/);
assert.throws(()=>subtotal([{...rows[0],n:Number.MAX_SAFE_INTEGER},rows[1]],r),/INVALID_TOTAL/);
const backend=withRollup({options:{host:{}},executor:{execute:()=>({rows,total:4})}} as never,r);
assert.throws(()=>backend.executor.execute({},[]),/INCOMPLETE_GROUPS/);
