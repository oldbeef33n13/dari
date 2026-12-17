import type {ToolDefinition} from '@local/dari-model';

// Only split independent lookups. Never split filters, routes, or a returned contract.
// Reissue the original arguments, so every page rechecks workspace access.
export function progressive(tool:ToolDefinition,compact=false):ToolDefinition{
  const spec=tool.name==='dari_kg_info'?{key:'ids',limit:4,max:64}:
    tool.name==='dari_kg_discover'?{key:'queries',limit:3,max:12}:undefined;
  if(!spec)return tool;
  const {key,limit,max}=spec;
  const params=tool.parameters;
  return {...tool,description:tool.description+(compact&&key==='ids'?' Omit page to batch up to 8 short contracts. Larger responses are paged.':''),
    parameters:{...params,properties:{...(params.properties as object),
    page:{type:'integer',minimum:1,maximum:Math.ceil(max/limit),description:'每页最多 '+limit+' 项，默认第 1 页。按需保留原参数翻页。'}}},
    async execute(raw:unknown,exec){
      if(!raw||typeof raw!=='object'||Array.isArray(raw))throw Error('INVALID_CONTEXT_REQUEST');
      const {page=1,...args}=raw as Record<string,unknown>;
      const items=args[key];
      if(!Array.isArray(items)||!items.length||items.length>max||typeof page!=='number'||
         !Number.isSafeInteger(page)||page<1||(page-1)*limit>=items.length)throw Error('INVALID_CONTEXT_PAGE');
      // Explicit page numbers retain the original stable pagination.
      if(compact&&tool.name==='dari_kg_info'&&!Object.hasOwn(raw,'page')&&items.length>limit&&items.length<=8){
        try{
          const full=await tool.execute(args as never,exec);
          const blocks=tool.output.render(args as never,full as never);
          if(blocks.every(b=>b.type==='text')&&Buffer.byteLength(JSON.stringify(blocks))<=6500)return full;
        }catch{
          // A later item must not prevent an independently permitted first page.
          exec.signal?.throwIfAborted();
        }
      }
      const start=(page-1)*limit;
      const result=await tool.execute({...args,[key]:items.slice(start,start+limit)} as never,exec);
      if(items.length<=limit)return result;
      return {...result as object,contextPage:{page,total:Math.ceil(items.length/limit),start:start+1,end:Math.min(start+limit,items.length)}};
    },
    output:{...tool.output,render(args,value){
      const blocks=tool.output.render(args,value);
      const p=(value as {contextPage?:{page:number;total:number;start:number;end:number}}).contextPage;
      if(!p)return blocks;
      return [{type:'text',text:'仅含请求项 '+p.start+'–'+p.end+'，第 '+p.page+'/'+p.total+
        ' 页。未读取项不能视为不存在。核验全部所需证据后才能作答。'+
        (p.page<p.total?'如需继续，保持原参数并传 page='+(p.page+1):'')},...blocks];
    }}};
}
