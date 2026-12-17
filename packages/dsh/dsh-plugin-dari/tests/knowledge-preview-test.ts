import assert from 'node:assert/strict';
import type {ToolDefinition,ToolExec} from '@local/dari-model';
import {knowledgePreviewEnabled,withPreview} from '../src/knowledge-preview.ts';
import {progressive} from '../src/context-page.ts';

const calls:string[]=[];
let answer='## Catalog\n- book\n- book_title\n- ops::bad\n- ../secret';
let text='contract',model='A',deny=false,union=false;
const ctx:ToolExec={};
const vocab:ToolDefinition={name:'dari_vocab',description:'',parameters:{},
  async execute(){return {answer};},output:{schema:{},render:()=>[{type:'text',text:answer}]}};
const discover:ToolDefinition={...vocab,name:'dari_kg_discover',async execute(args,exec){
  assert.equal(exec,ctx);calls.push(JSON.stringify(args));
  if(deny)throw Error('denied');
  return {model:'A',data:{queries:[{datasets:['datasets/Books'],abstractDatasetUnions:union?[{}]:[]}]},
    contracts:{'datasets/Books':{dataset:'library::Book::SOURCE'}}};
}};
const info:ToolDefinition={...vocab,name:'dari_kg_info',async execute(args,exec){
  assert.equal(exec,ctx);calls.push(JSON.stringify(args));return {model,data:{}};
},output:{schema:{},render:()=>[{type:'text',text}]}};
const [tool]=withPreview([vocab,discover,info]);
const run=async()=>tool.output.render({} as never,await tool.execute({} as never,ctx) as never);
assert.equal((await run()).length,2);
assert.deepEqual(calls,['{"queries":[{"entity":"book"},{"entity":"book_title"}]}','{"ids":["library::Book::SOURCE"]}']);
deny=true;assert.equal((await run()).length,1);
deny=false;union=true;assert.equal((await run()).length,1);
union=false;model='B';assert.equal((await run()).length,1);
model='A';text='界'.repeat(3000);assert.equal((await run()).length,1);
const large=await progressive(info,true).execute({ids:['a','b','c','d','e']} as never,ctx) as any;
assert.equal(large.contextPage.end,4);
answer='- ../secret';calls.length=0;assert.equal((await run()).length,1);assert.equal(calls.length,0);
await assert.rejects(tool.execute({} as never,{signal:AbortSignal.abort()}),/abort/i);
const limited:ToolDefinition={...info,async execute(args){
  const ids=(args as {ids:string[]}).ids;
  if(ids.length>4)throw Error('inaccessible');
  return {ids};
}};
const fallback=await progressive(limited,true).execute({ids:['a','b','c','d','e']} as never,ctx) as any;
assert.deepEqual(fallback.ids,['a','b','c','d']);
assert.equal(fallback.contextPage.total,2);

assert.equal(knowledgePreviewEnabled(undefined),true);
assert.equal(knowledgePreviewEnabled('1'),true);
assert.equal(knowledgePreviewEnabled('0'),false);
assert.equal(knowledgePreviewEnabled('invalid'),false);
