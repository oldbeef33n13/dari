import type {ToolDefinition, ToolExec} from '@local/dari-model';

type Discovery = {
  model:string;
  data:{queries:{datasets:string[];abstractDatasetUnions:unknown[]}[]};
  contracts:Record<string,{dataset?:string;rowType?:string}>;
};
const key=(s:string)=>s.replace(/_/g,'').toLowerCase();

// Never use generated text as an info address. Only the published discovery
// contracts from this execution may supply addresses.
async function preview(answer:string,discover:ToolDefinition,info:ToolDefinition,exec:ToolExec){
  if(!answer||answer.length>8192)return;
  const words=[...new Set([...answer.matchAll(/^[ \t]*[-*][ \t]+([A-Za-z][A-Za-z0-9_]{1,79})[ \t]*\r?$/gm)].map(m=>m[1]))].slice(0,12);
  if(!words.length)return;
  const args={queries:words.map(entity=>({entity}))};
  exec.signal?.throwIfAborted();
  const d=await discover.execute(args as never,exec) as Discovery;
  if(!d.model)return;
  const ids=new Set<string>();
  for(const [i,q] of d.data.queries.entries()){
    if(q.abstractDatasetUnions.length)continue;
    for(const id of q.datasets){
      const c=d.contracts[id];
      if(!c?.dataset)continue;
      const labels=[c.rowType?.split('::').at(-1),...c.dataset.split('::').slice(1,-1),decodeURIComponent(id.slice('datasets/'.length))];
      if(labels.some(s=>s&&key(s)===key(words[i])))ids.add(c.dataset);
    }
  }
  if(!ids.size||ids.size>2)return;
  exec.signal?.throwIfAborted();
  const request={ids:[...ids]};
  const result=await info.execute(request as never,exec) as {model:string;data:{errors?:unknown[]}};
  if(result.model!==d.model||result.data.errors?.length)return;
  const blocks=info.output.render(request as never,result as never);
  if(blocks.some(b=>b.type!=='text'))return;
  const text=blocks.map(b=>b.text).join('\n');
  if(!text.trim()||Buffer.byteLength(text)>5500)return;
  return text;
}

export function withPreview(tools:ToolDefinition[]):ToolDefinition[]{
  const discover=tools.find(t=>t.name==='dari_kg_discover');
  const info=tools.find(t=>t.name==='dari_kg_info');
  if(!discover||!info)return tools;
  return tools.map(tool=>tool.name!=='dari_vocab'?tool:{
    ...tool,
    description:tool.description.replace('without knowledge addresses or query plans.',
      'optionally followed by live discover + info results. Reuse those contracts directly. Batch missing fields and manuals in one dari_kg_info call.'),
    async execute(args,exec){
      const value=await tool.execute(args,exec) as {answer:string};
      try{
        const evidence=await preview(value.answer,discover,info,exec);
        exec.signal?.throwIfAborted();
        return evidence?{...value,evidence}:value;
      }catch{
        exec.signal?.throwIfAborted();
        return value;
      }
    },
    output:{...tool.output,render(args,value){
      const blocks=tool.output.render(args,value);
      const text=(value as {evidence?:string})?.evidence;
      if(text)blocks.push({type:'text',text:'已联查 discover + info 的部分候选，非完整范围。复用下列契约，仅补查缺项。不要据候选猜口径。\n'+text});
      return blocks;
    }},
  });
}

export function knowledgePreviewEnabled(value:string|undefined):boolean{
  return value===undefined||value==='1';
}
