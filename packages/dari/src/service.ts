import {createInterface} from 'node:readline';
import {createHash} from 'node:crypto';
import {check,show,categoryFilters,type Program,type CategoryFilter,type CategorySource,type TableSource,type ModelExecutionPort} from '@local/dari-core';
import {resolve,validateClientTimeZone} from '@local/dari-core';
import {renderDiagnostics} from '@local/dari-core';
import {loadIntegration,argumentsOf} from './load-integration.ts';
export async function runService(argv:string[]=process.argv.slice(2),makeIntegration?:(flags:Record<string,string>)=>Promise<import('./integration.ts').Integration>):Promise<void>{
 const lines=createInterface({input:process.stdin,crlfDelay:Infinity});
 const requests=lines[Symbol.asyncIterator]();
 const {flags}=argumentsOf(argv);
 for(const flag of Object.keys(flags))if(!['integration','options','database'].includes(flag))throw Error('Unknown option --'+flag);
 let integration: import('./integration.ts').Integration | undefined;
 let handle: ReturnType<typeof createServiceHandler> | undefined;
 try{
  for await(const line of requests){
   let id:unknown;
   try{
    if(Buffer.byteLength(line)>2*1024*1024)throw Error('Request exceeds 2 MiB');
    const request=JSON.parse(line);id=request.id;
    integration??=makeIntegration?await makeIntegration(flags):await loadIntegration(flags.integration,{...(flags.options?JSON.parse(flags.options):{}),...(flags.database?{database:flags.database}:{})});
    handle??=createServiceHandler(integration);
    process.stdout.write(JSON.stringify({id,result:await handle(request)})+'\n');
   }catch(error){
    const abiTimeout=integration?.modelAbiTimeout?.() ?? (error instanceof Error && 'modelAbiOperation' in error && typeof error.modelAbiOperation==='string' ? error.modelAbiOperation : undefined);
    process.stdout.write(JSON.stringify({id,error:abiTimeout?'Model ABI request timed out':error instanceof Error?error.message:String(error),abiTimeout})+'\n');
    if(abiTimeout)break;
   }
  }
 }finally{await integration?.close?.();}
}

export function createServiceHandler(integration:import('./integration.ts').Integration,
 projectLine?:(source:import('@local/dari-core').LineSource)=>unknown,
 projectTable?:(source:TableSource,allowSmall?:boolean)=>unknown,
 bindParameters?:(name:string,values:unknown[])=>unknown[],
 checkInteractions?:(program:Program)=>string,
 snapshotActions?:(program:Program,executor?:ModelExecutionPort)=>{
  model?:ModelExecutionPort;collect:(source:TableSource,values:unknown)=>unknown;
  collectCategory?:(source:CategorySource)=>unknown;
  fulfilledDrills?:ReadonlySet<number>;
 }){
 const programs=new Map<string,Program>();
 return async (request:any)=>{
   let result:unknown;
   if(request.method==='inspect'){
    if(!integration.inspect)throw Error('Integration does not provide inspect');result=await integration.inspect(request.input);
   }else if(['check','resolve'].includes(request.method)){
    if(typeof request.source!=='string'||Buffer.byteLength(request.source)>262144)throw Error('Expected source up to 256 KiB');
    const key=createHash('sha256').update(JSON.stringify([request.source,integration.checker?.contractId,integration.checker?.implementationId,integration.options?.host?.contractId,integration.options?.contextContractId])).digest('hex');
    let p=programs.get(key);
    if(!p){p=check(request.source,integration.checker,integration.options);if(programs.size>=8)programs.delete(programs.keys().next().value!);programs.set(key,p);}
    if(request.method==='check' && Object.hasOwn(request,'context'))validateClientTimeZone(p,request.context,request.clientTimeZoneStatus,request.contextPhase==='submit'?'submit':'check');
    const snapshots=snapshotActions?.(p,integration.executor);
    let preflight:string|undefined;
    if(request.method==='check'&&request.preflight&&checkInteractions){
     try{preflight=checkInteractions(p);}catch{preflight='交互预检不可用。类型检查已完成，交互以交付回执为准。';}
    }
    if(request.method==='check')result={types:[...p.bindings].filter(([,b])=>!b.internal).map(([name,b])=>({name,type:show(b.type),...(b.kind==='model'?{maxRows:b.result?.maxRows,keyColumns:b.result?.keyColumns}: {})})),
     warnings:p.warnings.length?renderDiagnostics(p.source,p.warnings,'Warnings'):undefined,
     ...(preflight?{preflight}:{})};
    else{
     const projections=new Map<string,{name:string;view?:string;field:unknown;plan?:unknown}>();
     const tableSources:TableSource[]=[],categories:CategorySource[]=[];
     const tableBlocks:{ordinal:number;original:string;total:number;preview?:TableSource['preview'];plan?:unknown;profiles?:unknown;filters?:CategoryFilter[];entity?:Program['interactions'];keys?:string[]}[]=[];
     const run=resolve(p,request.inputs??{},{tableStatistics:request.tableStatistics===true,model:snapshots?.model??integration.executor,locale:request.locale,context:request.context,clientTimeZoneStatus:request.clientTimeZoneStatus,contextContractId:request.contextContractId,
      bindParameters,
      onCategory:projectTable?source=>categories.push(source):undefined,
      onTable:projectTable||request.enableTables===true?source=>tableSources.push(source):undefined,
      onLineBlock:projectLine?(source,id)=>{
       const item={name:source.name,view:source.view,field:source.spec.value};
       projections.set(id,item);
       projections.set(id,{...item,plan:projectLine(source)});
      }:undefined});
     // Resolve links after rendering: the detail table can precede the chart.
     for(const source of tableSources){
      const {ordinal,original,total,preview}=source;
      if(!ordinal||ordinal>16||!original)continue;
      const filters=categoryFilters(categories,source);
      const entity=p.interactions.filter(i=>i.valid&&i.source===source.name&&(!i.view||i.view===source.view)&&
       (i.kind==='open_profile'||i.kind==='navigate'||i.kind==='action'));
      let plan:unknown;
      if(source.serverPage!==false){
       try{plan=projectTable?.(source,filters.length>0||entity.length>0||(!!source.binding.intent&&source.binding.intent.source.kind!=='scan')||!!source.binding.intent?.steps.some(s=>s.kind==='cast_as'));}catch{/* Keep the visible preview. */}
      }
      const profiles=!plan&&preview?snapshots?.collect(source,run.values[source.name]):undefined;
      if(plan||preview)tableBlocks.push({ordinal,original,total,...(preview&&{preview}),...(plan?{plan}:{}),...(profiles?{profiles}:{}),
       ...(plan&&filters.length?{filters}:{}),...((plan||profiles)&&entity.length?{entity,
        keys:Array.isArray(source.spec.columns)?source.spec.columns:Object.keys(source.binding.result?.element.fields??{})}:{})});
     }
     const lineAction=run.interactionChart&&projections.get(run.interactionChart.id)?.plan;
     // The singular result remains compatible with older hosts. Plans stay inside the service boundary.
     const chartBlocks=run.interactionCharts.map(chart=>{
      const plan=projections.get(chart.id)?.plan;
      const source=categories.find(c=>c.chartId===chart.id);
      let breakdown:unknown;
      if(source&&snapshots?.collectCategory&&!tableBlocks.some(t=>t.filters?.some(f=>f.chartId===chart.id))){
       try{breakdown=snapshots.collectCategory(source);}catch{/* Keep the chart if the optional proof is unavailable. */}
      }
      return {chart,...(plan?{plan}:{}),...(breakdown?{breakdown}:{})};
     });
     const notices=p.warnings.filter(w=>w.code?.startsWith('interaction-'));
     for(const i of p.interactions){
      if(!i.valid||i.mode==='off')continue;
      if(i.kind==='filter'){
       if(!tableBlocks.some(b=>b.filters?.some(f=>f.declarationAt===i.targetAt)))
        notices.push({at:i.targetAt,stage:'runtime',severity:'warning',code:'interaction-unavailable',
         message:'未建立分类联动。请核对目标表、维度来源、查询范围和稳定排序。'});
       continue;
      }
      if(i.kind==='open_profile'||i.kind==='navigate'||i.kind==='action'){
       if(!tableBlocks.some(b=>b.entity?.includes(i)))notices.push({at:i.at,stage:'runtime',severity:'warning',
        code:'interaction-unavailable',message:'此结果未提供可回查的实体明细。'});
       continue;
      }
      const matches=[...projections.values()].filter(p=>i.source===p.name&&i.field===p.field&&(!i.view||p.view===i.view));
      if(snapshots?.fulfilledDrills?.has(i.targetAt)||matches.some(p=>p.plan))continue;
      const reason=!projectLine&&!snapshots?'当前执行环境未启用下钻':!matches.length?'未命中本次可下钻的图表数值或明细目标':'当前分组、指标或有效数据行无法按此目标细分';
      notices.push({at:i.targetAt,stage:'runtime',severity:'warning',code:'interaction-unavailable',
       message:i.source+'.'+i.field+' → '+i.target+' 已停用。'+reason});
     }
     result={answer:run.answer,artifacts:run.artifacts,queries:run.queries,dataDocument:run.dataDocument,deliveryId:run.deliveryId,
      ...(notices.length?{warnings:renderDiagnostics(p.source,notices,'Warnings')}:{}),
      ...(lineAction?{lineAction}:{}),
      ...(chartBlocks.length&&(!run.interactionChart||chartBlocks.length>1)?{chartBlocks}:{}),
      ...(tableBlocks.length?{tableBlocks}:{}),
      // A single-table caller can keep using the original server page contract.
      ...(tableBlocks.length===1&&tableBlocks[0].ordinal===1&&tableBlocks[0].plan&&!run.interactionChart?
       {tableAction:tableBlocks[0].plan}:{}),
      ...(run.interactionChart?{interactionChart:run.interactionChart}:{})};
    }
   }else throw Error('Unknown DARI service method');
   return result;
 };
}
