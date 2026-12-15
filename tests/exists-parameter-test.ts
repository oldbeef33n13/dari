import assert from 'node:assert/strict';
import {encodeIntent,type IntentType,type RelationSymbol} from '../packages/dari-core/src/model.ts';

const relation:RelationSymbol={
    kind:'relation',id:'peer',symbol:'demo::peer',from:'a',to:'b',
    fromCardinality:'One',toCardinality:'Many0'
};
const intent:IntentType={
    source:{kind:'scan',root:0,nodes:['a','b'].map((id,index)=>({kind:'node',id,index,dataset:{kind:'dataset',id,symbol:'demo::'+id,members:{}}}))},
    steps:[
        {id:'filter',kind:'filter',predicate:{kind:'literal',value:'HQ',type:{kind:'scalar',name:'String'}}},
        {id:'exists',kind:'exists',relation,from:0,to:1,predicate:{
            kind:'call',name:'unwrap_or',args:[
                {kind:'parameter',index:0,type:{kind:'scalar',name:'Int'}},
                {kind:'literal',value:false,type:{kind:'scalar',name:'Bool'}}
            ]
        }}
    ]
};
const encoded=encodeIntent(intent);
assert.deepEqual([...encoded.constants],[[1,'HQ'],[2,false]]);
assert.equal(encoded.parameterTypes.get(0)?.name,'Int');
