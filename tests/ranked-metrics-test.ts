import assert from 'node:assert/strict';
import {rankedRows,validateRanking,type Ranking} from '../packages/dari-model/src/ranked-metrics.ts';
import {validatedGroupExecutor} from '../packages/dari-model/src/grouped.ts';
const p:Ranking={note:'',key:'id',columns:['id','value'],by:'value',direction:'asc',limit:2,drills:[]};
validateRanking(p,['id'],p.columns);
for(const invalid of [{limit:0},{limit:111},{by:'id'},{by:'missing'},{drills:['extra']}]){
  assert.throws(()=>validateRanking({...p,...invalid},['id'],p.columns));
}
const data=[{id:'z',value:0.12341},{id:'a',value:0.12341},{id:'b',value:0.1234},{id:'c',value:null}];
assert.deepEqual(rankedRows(p,data).map(r=>r.id),['b','a']);
assert.deepEqual(rankedRows({...p,direction:'desc'},data).map(r=>r.id),['a','z']);
assert.throws(()=>rankedRows(p,[...data,data[0]]));
assert.throws(()=>rankedRows(p,[{id:'a',value:NaN}]));
const rows=Array.from({length:111},(_,i)=>({site:String(i),total:111-i,conflicts:0}));
function scan(){
  const backend={executor:{},scanOffsets(_plan:unknown,_params:unknown,run:Function){
    return run((offset:number)=>({rows:rows.slice(offset,offset+110),max_rows:110}));
  }};
  const x=validatedGroupExecutor(backend as unknown as Parameters<typeof validatedGroupExecutor>[0],
    {...p,key:'site',columns:['site','total'],by:'total'});
  const result=x.model.execute({},[]);
  assert.equal(x.pages,2);
  assert.equal(result.total,2);
  assert.deepEqual(x.preview.map(r=>r.site),['110','109']);
  assert.deepEqual(result.rows.map(r=>r.site),['110','109']);
}
scan();
rows[0].conflicts=1;
assert.throws(scan,/冲突/);

import {composeMetrics,type MetricCatalog} from '../packages/dari-model/src/ranked-metrics.ts';
const catalog:MetricCatalog={
  groups:{pair:{grain:['a','b'],prefix:['a','b']}},
  metrics:{n:{requires:[],drill:true},d:{requires:[]},ratio:{requires:['n','d']},loop:{requires:['loop']}},
};
const projection=composeMetrics(catalog,'pair',['n'],'ratio',true);
assert.deepEqual(projection.selection.dependencies,['n','d','ratio']);
assert.deepEqual(projection.columns,['a','b','n']);
assert.deepEqual(projection.drills,['n']);
for(const keys of [[],['n','n'],['loop'],['unknown']])assert.throws(()=>composeMetrics(catalog,'pair',keys));
assert.throws(()=>composeMetrics(catalog,'other',['n']));
assert.throws(()=>composeMetrics(catalog,'pair',['ratio'],undefined,true));
const two={...p,...projection,key:'a',by:'ratio'};
validateRanking(two,['a','b'],two.columns);
assert.throws(()=>validateRanking(two,['a'],two.columns));
const cell={a:'same',b:'x',n:1,d:2,ratio:0.5};
const rows2=[cell,{...cell,b:'y',n:0,d:0,ratio:null},{...cell,b:'a'}];
assert.deepEqual(rankedRows(two,rows2).map(r=>r.b),['a','x']);
assert.throws(()=>rankedRows({...two,unranked:true},rows2),/GROUP_LIMIT/);
assert.throws(()=>rankedRows(two,[cell,cell]),/INVALID_RANK_ROW/);
assert.throws(()=>rankedRows(two,[{a:'key',b:'name',n:1,ratio:1}]),/INVALID_RANK_ROW/);
