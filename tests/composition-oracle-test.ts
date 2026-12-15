// Independent oracle: select one producer for each of five ports, then walk only
// the reachable subgraph. Exhaust all 32 assignments, including cyclic ones.
import {solveComposition} from '../packages/dari-model/src/composition-engine.ts';
import assert from 'node:assert/strict';
let seed=20261215,random=(n:number)=>(seed=Math.imul(seed,1664525)+1013904223>>>0)%n;
const resources=['a','b','c','d','e','raw'];
let blocked=0,checked=0;
for(let trial=0;trial<500;trial++){
  const rules:{id:string;inputs:string[];output:string;cost:number}[]=[];
  for(let i=0;i<5;i++)for(let k=0;k<2;k++)
    rules.push({id:resources[i]+k,inputs:[...new Set(Array.from({length:random(3)},()=>resources[random(6)]))],output:resources[i],cost:random(10)});
  const choices=new Map();
  for(let mask=0;mask<32;mask++){
    const used=new Set(),visiting=new Set();
    function visit(key:string):boolean{
      if(key==='raw'||used.has(key))return true;
      if(visiting.has(key))return false;
      visiting.add(key);
      const i=resources.indexOf(key);
      if(!rules[2*i+((mask>>i)&1)].inputs.every(visit))return false;
      visiting.delete(key);used.add(key);return true;
    }
    if(visit('d')&&visit('e')){
      const subset=rules.filter((r,i)=>used.has(r.output)&&((mask>>(i>>1))&1)===(i&1));
      choices.set(subset.map(r=>r.id).join(),subset.reduce((cost,r)=>cost+r.cost,0));
    }
  }
  const answer=solveComposition({rules,sources:['raw'],targets:['e','d']});
  assert.equal(answer.candidates,choices.size);
  if(choices.size){
    assert.equal(answer.status,'Proven');assert.equal(answer.selected.cost,Math.min(...choices.values()));checked++;
  }else{
    assert.equal(answer.code,'NO_PATH');blocked++;
  }
}
assert.deepEqual({checked,blocked},{checked:444,blocked:56});
console.log('P20 independent enumeration: all 500 graphs matched, 444 feasible and 56 infeasible');
