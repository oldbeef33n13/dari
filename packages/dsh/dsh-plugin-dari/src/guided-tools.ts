import {encodePart,semanticId} from '@local/dari-model';
import {ENABLE_KNOWLEDGE_SEARCH} from '@local/dari-model';
import {discoverConcepts,renderConcepts} from '@local/dari-model';
import {renderInfo} from '@local/dari-model';
import {renderSearch,renderRoutes} from '@local/dari-model';
import {searchPoints,routesByDatasetSymbol,isRouteInputError} from '@local/dari-model';
import { readPoints } from '@local/dari-model';
import { isRecord, type ToolDefinition, type ToolExec } from '@local/dari-model';
import type { Knowledge } from '@local/dari-model';
import {canonicalManualId, isManualId, type Manual} from './help-files.ts';
import { OBJECT_OUTPUT } from '@local/dari-model';

/** Agent surface: fixed knowledge queries and built-in technical manuals. */
export function guidedTools(definitions: ToolDefinition[], knowledge: Knowledge, manuals: ReadonlyMap<string, Manual>, infoContracts?: (points:any[],exec:ToolExec)=>Promise<Record<string,unknown>>): ToolDefinition[] {
  const check = (args: unknown, allowed: string[]): Record<string, unknown> => {
    if (!isRecord(args) || Object.keys(args).some(k => !allowed.includes(k))) throw new Error('Use only the declared tool parameters: ' + allowed.join(', '));
    return args;
  };
  const modelInfo = async (ids:string[],exec:ToolExec) => {
    const entry=knowledge.ensureWorkspace(exec);
    const index=await knowledge.ensureIndex(entry);
    exec.signal?.throwIfAborted();
    let data=readPoints(index.knowledge,{ids});
    const requests=new Map<string,string>();
    const publishedTypes=new Map<string,{kind?:string;label?:string}>();
    if(infoContracts){
      const symbols=data.errors?.filter(error=>error.id.includes('::')&&!error.id.includes('/')&&error.id.split('.').length<=2&&!error.id.endsWith('.'))??[];
      if(symbols.length){
        const publicTypes=new Map(Array.from(index.canonicalTypeIds??[],([id,canonical])=>['types/'+encodePart(canonical),id]));
        const publicId=(id:string)=>{
          const [root,type,...path]=id.split('/');
          if(root!=='types')return id;
          return [publicTypes.get(root+'/'+type)??root+'/'+type,...path].join('/');
        };
        const locations=await infoContracts(symbols.map(({id})=>{
          const [symbol,member]=id.split('.');
          return {id,kind:'Symbol',symbol,member};
        }),exec) as Record<string,{knowledgeId?:string;typeContract?:{kind?:string;label?:string}}>;
        for(const id of ids){
          const location=locations[id]?.knowledgeId;
          if(location)requests.set(id,publicId(location));
          const contract=locations[id]?.typeContract;
          if(contract)publishedTypes.set(id,contract);
        }
        data=readPoints(index.knowledge,{ids:ids.map(id=>requests.get(id)??id)});
      }
    }
    if(infoContracts&&data.items.length){
      const points=data.items.map(item=>{
        const point:any={id:item.id,kind:item.kind};
        for(const key of ['dataset','dimension','measure','relation'])if(item[key]!==undefined)point[key]=item[key];
        if(item.kind==='Entity')point.datasets=Object.entries(index.knowledge.datasets).filter(([,d])=>Array.isArray(d.subjects)&&d.subjects.some((s:any)=>semanticId(s.entity)===item.id)).map(([id])=>id);
        if(item.kind==='Type')point.type=item.id;
        if(item.kind==='Value'&&item.id.startsWith('types/')){const parts=item.id.split('/');point.type=parts.slice(0,2).join('/');point.variant=decodeURIComponent(parts[3]);}
        const canonical=point.type&&index.canonicalTypeIds?.get(point.type);
        if(canonical)point.type='types/'+encodePart(canonical);
        if(item.kind==='Field'&&item.dataset){
          const d=index.knowledge.datasets[item.dataset];point.members=[];
          for(const [section,kind] of [['dimensions','dimension'],['measures','measure']])for(const [id,m] of Object.entries((d?.[section]??{}) as Record<string,any>))if(typeof m.field==='string'&&semanticId(m.field)===item.id)point.members.push({id,kind});
        }
        return point;
      });
      const relatedDatasets=new Set<string>();
      for(const item of data.items){
        if(item.kind==='UnionSet'||item.kind==='UnionTrait'){
          for(const id of item.facts.datasets)relatedDatasets.add(id);
        }
        if(item.kind==='UnionSet'||item.kind==='UnionSetRelation'){
          for(const relation of item.facts.relations??[]){
            relatedDatasets.add(relation.peer);
            for(const entry of relation.coverage)relatedDatasets.add(entry.dataset);
          }
        }
        if(item.facts.virtualSubDataset)relatedDatasets.add(item.facts.virtualSubDataset.parent);
        for(const child of item.facts.virtualSubDatasets??[])relatedDatasets.add(child.dataset);
      }
      const relatedPoints=[...relatedDatasets].map(id=>({
        id,kind:'Dataset',dataset:decodeURIComponent(id.slice('datasets/'.length))
      }));
      const origins = [...new Set<string>(data.items.flatMap(item => item.facts.origin ?? []))];
      const originPoints = origins.flatMap(id => {
        const [root, dataset, kind, member] = id.split('/').map(decodeURIComponent);
        if (root !== 'datasets' || !member || !['dimensions','measures'].includes(kind)) return [];
        return [{id,dataset,kind:kind==='dimensions'?'Dimension':'Measure',[kind.slice(0,-1)]:member}];
      });
      const contracts=await infoContracts([...new Map([...relatedPoints,...originPoints,...points].map(point=>[point.id,point])).values()],exec);
      for(const item of data.items){
        if(Object.hasOwn(contracts,item.id))item.dari=contracts[item.id];
        const datasetSymbol=(id:string)=>(contracts[id] as {dataset?:string}|undefined)?.dataset??id;
        if(item.kind==='UnionSet'||item.kind==='UnionTrait'){
          item.facts.datasetSymbols=item.facts.datasets.map(datasetSymbol);
          if(item.facts.attributes)item.facts.attributeSymbols=Object.fromEntries(
            Object.entries(item.facts.attributes).map(([name,ids])=>[name,(ids as string[]).map(datasetSymbol)]));
        }
        if(item.kind==='UnionSet'||item.kind==='UnionSetRelation'){
          for(const relation of item.facts.relations??[]){
            relation.peerSymbol=datasetSymbol(relation.peer);
            for(const coverage of relation.coverage)coverage.symbol=datasetSymbol(coverage.dataset);
          }
        }
        if(item.facts.virtualSubDataset){
          const parent=item.facts.virtualSubDataset.parent;
          item.facts.virtualSubDataset.parentSymbol=datasetSymbol(parent);
          const rowType=(contracts[parent] as {rowType?:string}|undefined)?.rowType;
          if(rowType!==undefined)item.facts.virtualSubDataset.rowType=rowType;
        }
        for(const child of item.facts.virtualSubDatasets??[])child.datasetSymbol=datasetSymbol(child.dataset);

        item.origin = (item.facts.origin ?? []).flatMap((id:string) => {
          const source = contracts[id] as {dataset?:string;rowType?:string;symbol?:string;kind?:string}|undefined;
          return source?.dataset && source.symbol ? [{symbol:(source.rowType??source.dataset)+'::'+source.symbol,...(source.kind?{kind:source.kind}:{})}] : [];
        });
        const field=item.facts.predicate?.field;
        if(item.kind!=='Measure'||typeof field!=='string')continue;
        const dataset=index.knowledge.datasets[item.dataset];
        if(!dataset)continue;
        const anchor='datasets/'+encodePart(item.dataset)+'/fields/'+encodePart(field);
        const dimensions=Object.entries((dataset.dimensions??{}) as Record<string,{field?:string}>)
          .filter(([,dimension])=>dimension.field&&semanticId(dimension.field)===anchor);
        if(dimensions.length===1)item.predicateMember=dimensions[0][0];
      }
    }
    const items=new Map(data.items.map(item=>[item.id,item]));
    const errors=new Map((data.errors??[]).map(error=>[error.id,error]));
    const returned=new Set<string>();
    data.items=ids.flatMap(id=>{
      const item=items.get(requests.get(id)??id);
      if(item){
        if(returned.has(item.id))return [];
        returned.add(item.id);
        return [{...item,...(requests.has(id)?{requestedSymbol:id}:{})}];
      }
      const contract=publishedTypes.get(id);
      return contract?[{id,kind:contract.kind??'Type',requestedSymbol:id,facts:{},...(contract.label?{doc:contract.label}:{}),dari:contract}]:[];
    });
    data.errors=ids.flatMap(id=>{
      const error=errors.get(requests.get(id)??id);
      if(!error||publishedTypes.has(id))return [];
      return id.includes('::')?[{id,error:'未找到公开符号 '+id+'，请从 discover 或 info 复制完整符号。'}]:[{...error,id}];
    });
    if(!data.errors.length)delete data.errors;
    return {model:entry.modelHash,data};
  };
  const method = async (name:string,args:Record<string,unknown>,exec:ToolExec) => {
    exec.signal?.throwIfAborted();
    if(name==='info'){
      if(!Array.isArray(args.ids)||args.ids.length<1||args.ids.length>64||args.ids.some(id=>typeof id!=='string'))
        throw new Error('info accepts ids: 1..64 exact knowledge or manual IDs');
      const ids=[...new Set<string>(args.ids)];
      const modelIds=ids.filter(id=>!isManualId(id));
      const manualIds=ids.filter(isManualId);
      const help=manualIds.flatMap(id=>{
        const manual=manuals.get(canonicalManualId(id));
        return manual?[{...manual,id}]:[];
      });
      const helpErrors=manualIds.filter(id=>!manuals.has(canonicalManualId(id))).map(id=>({id,error:'请按 dari-work 目录选择完整的参考或 FAQ 条目 ID。'}));
      if(!modelIds.length)return {ok:true,data:{items:[],manuals:help,errors:helpErrors}};
      const {model,data}=await modelInfo(modelIds,exec);
      return {ok:true,model,data:{...data,manuals:help,errors:[...(data.errors??[]),...helpErrors]}};
    }
    const entry=knowledge.ensureWorkspace(exec);
    const index=await knowledge.ensureIndex(entry);
    exec.signal?.throwIfAborted();
    if(name==='discover'){
      const data=discoverConcepts(index.knowledge,args);
      const points=new Map<string,{id:string;kind:string;dataset:string;dimension?:string;measure?:string}>();
      const clocks:Record<string,string>=Object.create(null);
      for(const query of data.queries)for(const result of query.results){
        const dataset=decodeURIComponent(result.dataset.slice('datasets/'.length));
        const fact=index.knowledge.datasets[dataset];
        if(typeof fact?.clock==='string'){
          const clock=result.dataset+'/fields/'+encodePart(fact.clock);
          const dimensions=Object.entries((fact.dimensions??{}) as Record<string,{
            field?:string;filterable?:boolean;ops?:string[];input?:{op?:string};
          }>).filter(([,dimension])=>dimension.field&&semanticId(dimension.field)===clock
            &&dimension.input?.op==='column'&&dimension.filterable
            &&dimension.ops?.includes('Ge')&&dimension.ops.includes('Lt'));
          if(dimensions.length===1){
            const [dimension]=dimensions[0];
            const id=result.dataset+'/dimensions/'+encodePart(dimension);
            clocks[result.dataset]=id;
            points.set(id,{id,kind:'Dimension',dataset,dimension});
          }
        }
        for(const entry of result.entries){
          const [, ,section,id]=entry.id.split('/').map(decodeURIComponent);
          points.set(entry.id,{id:entry.id,kind:section==='dimensions'?'Dimension':'Measure',dataset,
            ...(section==='dimensions'?{dimension:id}:{measure:id})});
        }
      }
      for(const query of data.queries){
        const datasets=[...query.datasets,...query.abstractDatasetUnions.flatMap(union=>union.datasets)];
        for(const id of datasets){
          points.set(id,{id,kind:'Dataset',dataset:decodeURIComponent(id.slice('datasets/'.length))});
        }
      }
      const contracts=infoContracts&&points.size?await infoContracts([...points.values()],exec):{};
      return {ok:true,model:entry.modelHash,data,contracts,clocks};
    }
    return {ok:true,model:entry.modelHash,data:searchPoints(index.knowledge,args)};
  };
  const fixed: ToolDefinition[] = [
    {
      name: 'dari_kg_discover',
      description: 'Find Dataset, Dimension, Measure and Value Type using fuzzy entity, member and named value terms. Use only verbatim ASCII English vocabulary returned by dari_vocab. An entity term alone returns a summary. Add member or value terms to find properties. A matching UnionSet lists its members. Dataset results can show row types and virtual subsets. Copy IDs from the results verbatim into dari_kg_info.',
      parameters:{type:'object',properties:{queries:{type:'array',minItems:1,maxItems:12,items:{type:'object',properties:{entity:{type:'string',minLength:1,maxLength:200},member:{type:'array',maxItems:12,items:{type:'string',minLength:1,maxLength:200}},value:{type:'array',maxItems:12,items:{type:'string',minLength:1,maxLength:200}}},required:['entity'],additionalProperties:false}}},required:['queries'],additionalProperties:false},
      output:{schema:OBJECT_OUTPUT,render:renderConcepts},
      async execute(raw,exec){return method('discover',check(raw,['queries']),exec);},
    },
    {
      name:'dari_kg_search',
      description:'Lexical knowledge search: {q:[...],scope:[...]}. Prerequisite: call dari_vocab. Every q item must be a verbatim ASCII English vocabulary entry returned by dari_vocab, preserving spelling and case; never use Chinese, raw user wording, translations, rewrites, abbreviations or concatenated terms. Ask dari_vocab again if needed. scope uses actual knowledge IDs or declared categories, not vocabulary terms. Both arrays are required and nonempty; all q terms share the same scope. Category scopes datasets/entities/types find roots; exact root IDs search their members. Content directories restrict search to a section; types/ID/references searches enabled direct reference sites. Multiple scopes form a union. Valid empty scopes return no matches; unknown scopes are errors. Partial words and small English typos are supported. Returns at most 10 matches per term, grouped by parent ID; append the displayed relative name to that exact parent to obtain an dari_kg_info ID. Use dari_vocab for unfamiliar vocabulary, then search its terms to discover actual IDs. Use dari_kg_routes for relationships. No business data reads.',
      parameters:{type:'object',properties:{q:{type:'array',minItems:1,maxItems:12,items:{type:'string',minLength:1,maxLength:200}},scope:{type:'array',minItems:1,maxItems:12,items:{type:'string'}}},required:['q','scope'],additionalProperties:false},
      output:{schema:OBJECT_OUTPUT,render:renderSearch},
      async execute(raw,exec){return method('search',check(raw,['q','scope']),exec);},
    },
    {
      name:'dari_kg_routes',
      description:'Find shortest relationship paths between Datasets or published abstract unions (Type::ALL). Equal endpoints request a nonempty path back to the same type. Copy the exact public Dataset symbols shown by dari_kg_discover or dari_kg_info, for example {from:"demo::Event::SOURCE",to:"demo::Asset::SOURCE"}. Optional via is an ordered array of public Dataset symbols. Results show the relation symbols, declared direction, cardinality and model guards. Read relevant measure constraints with dari_kg_info and validate the query with dari_check.',
      parameters:{type:'object',properties:{from:{type:'string',description:'Public source Dataset or union symbol, e.g. demo::Event::SOURCE'},to:{type:'string',description:'Public target Dataset or union symbol, e.g. demo::Asset::SOURCE'},via:{type:'array',items:{type:'string',description:'Public Dataset symbol'}}},required:['from','to'],additionalProperties:false},
      output:{schema:OBJECT_OUTPUT,render:renderRoutes},
      async execute(raw,exec){
        exec.signal?.throwIfAborted();
        const entry = knowledge.ensureWorkspace(exec);
        const index = await knowledge.ensureIndex(entry);
        exec.signal?.throwIfAborted();
        try {
          const result = await routesByDatasetSymbol(index.knowledge, raw,
            infoContracts ? points => infoContracts(points, exec) : undefined);
          return {ok:true, model:entry.modelHash, ...result};
        } catch (error) {
          if (!isRouteInputError(error)) throw error;
          const {code, parameter, message} = error;
          return {ok:false, error:{code, parameter, message}};
        }
      },
    },
    {
      name: 'dari_kg_info', description: 'Read 1..64 exact model IDs from knowledge tools and syntax::, ops::, figures:: or faq:: IDs listed in the dari-work skill. Both kinds can be read in one call.',
      parameters:{type:'object',properties:{ids:{type:'array',minItems:1,maxItems:64,items:{type:'string'}}},required:['ids'],additionalProperties:false},
      output: {schema:OBJECT_OUTPUT,render:renderInfo},
      async execute(raw,exec){return method('info',check(raw,['ids']),exec);},
    },

  ];
  return [...definitions, ...fixed.filter(tool=>ENABLE_KNOWLEDGE_SEARCH||tool.name!=='dari_kg_search')];
}
