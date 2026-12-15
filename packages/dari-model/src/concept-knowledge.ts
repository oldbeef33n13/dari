import type {MemberCapabilities} from '../../dari-core/src/model.ts';
import {memberDirectory,type DirectoryMember} from './member-directory.ts';
import {encodePart,type SemanticGraph} from './knowledge-graph.ts';
import {knowledgePoints} from './point-knowledge.ts';
import {semanticId} from './semantic-id.ts';
import {lexicalQuery,matchLexical,normalizeLexical} from './knowledge-match.ts';

const record=(v:unknown):v is Record<string,any>=>v!==null&&typeof v==='object'&&!Array.isArray(v);
const compare=(a:string,b:string)=>a<b?-1:a>b?1:0;
const fields=(texts:string[])=>texts.map(text=>({field:'name',text,weight:1}));
const unique=(texts:string[])=>[...new Set(texts)];
type Points=ReturnType<typeof knowledgePoints>;
type Point=Points extends Map<string,infer P>?P:never;
type Property={name:string;field:string;dimensions:string[];measures:string[];counters:string[];types:string[]};
type Candidate={entity:string;dataset:string;subject:string;property:Property;words:string[]};
type DiscoveryIndex={points:Points;entities:Map<string,string[]>;datasets:Map<string,string[]>;datasetsByEntity:Map<string,Set<string>>;properties:Candidate[];values:Point[]};
const cache=new WeakMap<SemanticGraph,DiscoveryIndex>();
function discoveryIndex(graph:SemanticGraph):DiscoveryIndex {
  const cached=cache.get(graph);if(cached)return cached;
  const points=knowledgePoints(graph),entities=new Map<string,string[]>(),properties:Candidate[]=[];
  const datasets=new Map<string,string[]>();
  const datasetsByEntity=new Map<string,Set<string>>();
  for(const p of points.values())if(p.kind==='Entity')entities.set(p.id,p.words);
  for(const [name,dataset] of Object.entries(graph.datasets)){
    if(!Array.isArray(dataset.subjects))continue;
    const datasetId=semanticId('datasets/'+encodePart(name));
    const point=points.get(datasetId);
    datasets.set(datasetId,unique([...(point?.words??[]),...(typeof dataset.source==='string'?[dataset.source]:[])]));
    for(const subject of dataset.subjects){
      if(!record(subject)||typeof subject.entity!=='string'||typeof subject.field!=='string')throw new Error('Invalid conceptual subject in '+datasetId);
      const entity=semanticId(subject.entity),subjectField=semanticId(subject.field);
      if(!entities.has(entity)||!points.has(subjectField))throw new Error('Unresolved conceptual subject in '+datasetId);
      let datasets=datasetsByEntity.get(entity);
      if(!datasets)datasetsByEntity.set(entity,datasets=new Set());
      datasets.add(datasetId);
      for(const raw of Array.isArray(dataset.props)?dataset.props:[]){
        if(!record(raw)||typeof raw.name!=='string'||typeof raw.field!=='string'||['dimensions','measures','counters','types'].some(k=>!Array.isArray(raw[k])||raw[k].some((s:unknown)=>typeof s!=='string')))throw new Error('Invalid conceptual property in '+datasetId);
        const property:Property={name:raw.name,field:semanticId(raw.field),dimensions:raw.dimensions.map(semanticId),measures:raw.measures.map(semanticId),counters:raw.counters.map(semanticId),types:raw.types};
        const refs=[property.field,...property.dimensions,...property.measures,...property.counters];
        if(refs.some(ref=>!points.has(ref)))throw new Error('Unresolved conceptual property in '+datasetId);
        properties.push({entity,dataset:datasetId,subject:subjectField,property,words:unique([property.name,...refs.flatMap(ref=>points.get(ref)?.words??[])])});
      }
    }
  }
  const result={points,entities,datasets,datasetsByEntity,properties,values:[...points.values()].filter(p=>p.kind==='Value')};cache.set(graph,result);return result;
}
function terms(raw:unknown,key:string,optional=false):string[]{
  if(raw===undefined&&optional)return [];
  if(!Array.isArray(raw)||raw.length>12||raw.some(s=>typeof s!=='string'||!s.trim()||s.length>200))throw new Error(key+' requires an array of at most 12 nonempty terms (200 characters each)');
  return unique(raw.map(s=>s.trim()));
}
/** Conceptual discovery returns existing query addresses; it never invents joins or grants operations. */
function discoverQuery(graph:SemanticGraph,args:Record<string,unknown>){
  if(!record(args)||Object.keys(args).some(k=>!['entity','member','value'].includes(k)))throw new Error('each query accepts {entity:string,member?:[...],value?:[...]}');
  if(typeof args.entity!=='string'||!args.entity.trim()||args.entity.length>200)throw new Error('query entity requires one nonempty term (at most 200 characters)');
  const entity=[args.entity],props=terms(args.member,'member',true),values=terms(args.value,'value',true);
  const phrase=normalizeLexical(args.entity.trim());
  const exactUnion=(union:{id:string;all?:string;rowType?:string})=>
    [union.id,union.all,union.rowType].some(name=>name&&normalizeLexical(name)===phrase);
  const unions=[...graph.abstractDatasetUnions?.values()??[]];
  const exact=unions.filter(exactUnion);
  const abstractDatasetUnions=(exact.length?exact:unions.filter(union=>
    union.names.some(name=>normalizeLexical(name)===phrase)
  )).map(union=>({...union,datasets:union.datasets.map(id=>'datasets/'+encodePart(id))}));
  const summaryOnly=!props.length&&!values.length;
  const index=discoveryIndex(graph),matchedEntities=new Map<string,{q:string;score:number}[]>();
  const unmatched:{entity:string[];member:string[];value:string[]}={entity:[],member:[],value:[]};
  let classificationMatches: {candidate:Candidate; dimension:string; value:Point}[]=[];
  // A union alias can coincide with a subject name. Only an exact union
  // address constrains the query to its published member list.
  const scores=new Map<string,number>();
  const scopes=new Set<string>();
  const scopeKey=(entity:string,dataset:string)=>entity+'\n'+dataset;
  for(const q of exact.length?[]:entity){
    if(!/[\p{L}\p{N}]/u.test(q)){unmatched.entity.push(q);continue;}
    const query=lexicalQuery(q);
    const datasetScore=new Map([...index.datasets].map(([id,words])=>[id,matchLexical(query,fields(words)).score]));
    for(const [id,words] of index.entities){
      const entityScore=matchLexical(query,fields(words)).score;
      let score=entityScore;
      for(const dataset of index.datasetsByEntity.get(id)??[]){
        const hit=Math.max(entityScore,datasetScore.get(dataset)??0);
        if(hit){
          scores.set(dataset,Math.max(hit,scores.get(dataset)??0));
          scopes.add(scopeKey(id,dataset));
        }
        score=Math.max(hit,score);
      }
      if(score)matchedEntities.set(id,[{q,score}]);
    }
    if(!matchedEntities.size){
      const exactValues=index.values.filter(value=>
        [decodeURIComponent(value.id.split('/').at(-1)!),...value.names]
          .some(name=>normalizeLexical(name.trim())===query.phrase));
      classificationMatches=index.properties.flatMap(candidate=>exactValues
        .filter(value=>candidate.property.types.includes(value.root))
        .flatMap(value=>candidate.property.dimensions
          .filter(id=>{
            const fact=index.points.get(id)!.fact;
            return fact.filterable===true&&fact.type===value.root&&fact.ops?.includes('Eq');
          })
          .map(dimension=>({candidate,dimension,value}))));
      for(const {candidate} of classificationMatches){
        scores.set(candidate.dataset,1);
        scopes.add(scopeKey(candidate.entity,candidate.dataset));
        matchedEntities.set(candidate.entity,[{q,score:1}]);
      }
      if(!classificationMatches.length&&!abstractDatasetUnions.length)unmatched.entity.push(q);
    }
  }
  const unionDatasets=new Set(abstractDatasetUnions.flatMap(union=>union.datasets));
  const candidates=index.properties.filter(p=>unionDatasets.has(p.dataset)||
    scopes.has(scopeKey(p.entity,p.dataset)));
  const selected=new Map<Candidate,{props:string[];values:{q:string;id:string;type:string;facts:Record<string,any>}[]}>();
  const select=(p:Candidate)=>{let match=selected.get(p);if(!match)selected.set(p,match={props:[],values:[]});return match;};
  if(!summaryOnly)for(const {candidate} of classificationMatches)select(candidate);
  for(const q of props){
    if(!/[\p{L}\p{N}]/u.test(q)){unmatched.member.push(q);continue;}
    const query=lexicalQuery(q);
    const hits=candidates.map(p=>({p,matched:matchLexical(query,fields(p.words)).hits.length})).filter(hit=>hit.matched);
    if(!hits.length)unmatched.member.push(q);
    // Preserve fuzzy hits when a compound term has no complete match.
    const complete=hits.some(hit=>hit.matched===query.terms.length);
    for(const hit of hits)if(!complete||hit.matched===query.terms.length)select(hit.p).props.push(q);
  }
  for(const q of values){
    if(!/[\p{L}\p{N}]/u.test(q)){unmatched.value.push(q);continue;}
    const query=lexicalQuery(q),hits=index.values.map(p=>({p,score:matchLexical(query,fields(p.words)).score})).filter(h=>h.score>0&&candidates.some(c=>c.property.types.includes(h.p.root))).sort((a,b)=>b.score-a.score||compare(a.p.id,b.p.id));
    if(!hits.length)unmatched.value.push(q);
    for(const hit of hits)for(const p of candidates)if(p.property.types.includes(hit.p.root))select(p).values.push({q,id:hit.p.id,type:hit.p.root,facts:hit.p.fact});
  }
  const results=[...selected].map(([p,matched])=>({
    ...p.property,entity:p.entity,dataset:p.dataset,subject:p.subject,matched,
    classifications:classificationMatches.filter(match=>match.candidate===p).map(({dimension,value})=>({dimension,variant:decodeURIComponent(value.id.split('/').at(-1)!)})),
    entries:unique([...p.property.dimensions,...p.property.measures,...p.property.counters]).map(id=>{
      const fact=index.points.get(id)!.fact;
      const type=typeof fact.type==='string'?fact.type
        :['Count','CountDistinct'].includes(fact.aggregate)?'Int'
        :typeof fact.output_type==='string'?({Integer:'Int',Number:'Float',Text:'String',Boolean:'Bool'} as Record<string,string>)[fact.output_type]??fact.output_type
        :p.property.types.length===1?p.property.types[0]:'未声明类型';
      const label=index.points.get(id)!.names.find(name=>name!==p.property.name);
      return {id,type,...(label?{label}:{}),kind:id.includes('/dimensions/')?'dimension':'measure'};
    })
  })).sort((a,b)=>(scores.get(b.dataset)??0)-(scores.get(a.dataset)??0)||compare(a.entity+'/'+a.dataset+'/'+a.name,b.entity+'/'+b.dataset+'/'+b.name));
  const datasets=summaryOnly
    ? [...scores.keys()].filter(id=>!unionDatasets.has(id)).sort((a,b)=>scores.get(b)!-scores.get(a)!||compare(a,b))
    : [];
  return {abstractDatasetUnions,entities:[...matchedEntities].map(([id,matched])=>({id,matched})),datasets,results,unmatched};
}

export function discoverConcepts(graph:SemanticGraph,args:Record<string,unknown>){
  if(!record(args)||Object.keys(args).some(k=>k!=='queries')||!Array.isArray(args.queries)||!args.queries.length||args.queries.length>12)throw new Error('discover accepts {queries:[{entity:string,member?:[...],value?:[...]}]} with 1..12 queries');
  return {queries:args.queries.map(query=>{
    if(!record(query))throw new Error('each discovery query must be an object');
    return {query,...discoverQuery(graph,query)};
  })};
}

export function renderConcepts(_args:unknown,value:{data:ReturnType<typeof discoverConcepts>;contracts?:Record<string,{dataset?:string;parentType?:string;rowType?:string;symbol?:string;type?:string;variants?:string[];castTargets?:string[];observation?:boolean;capabilities?:MemberCapabilities}>;clocks?:Record<string,string>}){
  const classificationLines=new Map<string,Set<string>>();
  const publicMembers=new Map<string,Map<string,DirectoryMember>>();
  const rowTypes=new Map<string,string>();
  const typeLabels=new Map<string,string>();
  for(const contract of Object.values(value.contracts??{})){
    if(contract.dataset&&contract.rowType)typeLabels.set(contract.dataset,contract.parentType?`Subset(${contract.parentType})`:`Dataset(${contract.rowType})`);
  }
  const casts=new Map<string,Set<string>>();
  const clockLines=new Map<string,string>();
  const groups=new Map<string,Map<string,Map<string,string>>>();
  for(const query of value.data.queries)for(const item of query.results){
    let datasets=groups.get(item.entity);
    if(!datasets)groups.set(item.entity,datasets=new Map());
    const dataset=item.entries.map(entry=>value.contracts?.[entry.id]?.dataset).find(Boolean)??item.dataset;
    let entries=datasets.get(dataset);
    if(!entries)datasets.set(dataset,entries=new Map());
    for(const {dimension,variant} of item.classifications){
      const contract=value.contracts?.[dimension];
      const symbol=contract?.variants?.find(name=>name.endsWith('::'+variant));
      if(!contract?.symbol||!symbol)continue;
      let conditions=classificationLines.get(dataset);
      if(!conditions)classificationLines.set(dataset,conditions=new Set());
      conditions.add('- 分类条件：`'+contract.symbol+' == '+symbol+'`');
    }
    const clockId=value.clocks?.[item.dataset];
    const clock=clockId?value.contracts?.[clockId]:undefined;
    if(clock?.symbol&&clock.type)clockLines.set(dataset,`- 主时间维度：\`${clock.symbol}: ${clock.type}\`，支持窗口筛选`);
    for(const entry of item.entries){
      if(entry.id===clockId&&clock?.symbol&&clock.type)continue;
      const contract=value.contracts?.[entry.id];
      if(contract?.rowType)rowTypes.set(dataset,contract.rowType);
      if(contract?.castTargets?.length){
        const targets=casts.get(dataset)??new Set<string>();
        for(const target of contract.castTargets)targets.add(target);
        casts.set(dataset,targets);
      }
      const name=contract?.dataset&&contract?.symbol ? contract.symbol : entry.id;
      if(contract?.dataset&&contract.symbol&&contract.type){
        let members=publicMembers.get(contract.dataset);
        if(!members)publicMembers.set(contract.dataset,members=new Map());
        const capabilities=contract.capabilities;
        const badges=capabilities?[
          ...(capabilities.filters.length?['可筛选']:[]),
          ...(capabilities.groupable?['可分组']:[]),
          ...(capabilities.orderable?['可排序']:[]),
        ]:undefined;
        members.set(name,{label:entry.label,...(contract.observation?{observation:true}:{}),kind:entry.kind as DirectoryMember['kind'],symbol:name,type:contract.type,badges});
      }else entries.set(entry.kind+' '+name,contract?.type??entry.type);
    }
  }
  const lines:string[]=[];
  const unions=new Map(value.data.queries.flatMap(query=>query.abstractDatasetUnions.map(union=>[union.id,union] as const)));
  for(const union of unions.values()){
    lines.push('## '+(union.all??union.id)+' · UnionSet'+(union.rowType?'('+union.rowType+')':''),'',
      ...(union.description?[union.description]:[]),
      ...(union.relations?.length?['关联筛选 '+union.relations.map(relation=>'`'+relation.symbol+'`').join('、')+'，可用 info 查覆盖范围。']:[]),
      ...union.datasets.map(id=>'- `'+(value.contracts?.[id]?.dataset??id)+'`'),'');
  }
  const detailedDatasets=new Set(value.data.queries.flatMap(query=>query.results.map(result=>result.dataset)));
  const summaryDatasets=unique(value.data.queries.flatMap(query=>query.datasets))
    .filter(id=>!detailedDatasets.has(id));
  if(summaryDatasets.length){
    lines.push('## 匹配的数据集','');
    for(const id of summaryDatasets){
      const contract=value.contracts?.[id];
      const name=contract?.dataset??id;
      lines.push('- `'+name+'`'+(typeLabels.has(name)?' · '+typeLabels.get(name):''));
    }
    lines.push('');
  }
  const summaryEntities=unique(value.data.queries
    .filter(query=>!query.datasets.length&&!query.results.length&&!query.abstractDatasetUnions.length)
    .flatMap(query=>query.entities.map(entity=>entity.id))).filter(id=>!groups.has(id));
  if(summaryEntities.length)lines.push('## 匹配的实体','',...summaryEntities.map(id=>'- `'+id+'`'),'');
  for(const [entity,datasets] of groups){
    lines.push('# '+entity,'');
    for(const [dataset,entries] of datasets){
      const members=publicMembers.get(dataset);
      const clockLine=clockLines.get(dataset);
      const notes=[...(clockLine?[clockLine]:[]),...(classificationLines.get(dataset)??[]),
        ...[...casts.get(dataset)??[]].map(target=>'- 公共行类型 `'+target+'`，使用 `from_union!` 查询')];
      if(members?.size){
        const rowType=rowTypes.get(dataset);
        if(rowType)lines.push('## `'+dataset+': '+typeLabels.get(dataset)+'`','');
        lines.push(...memberDirectory(rowType??dataset,[...members.values()],rowType?3:2,true,notes),'');
      }
      else lines.push('## '+dataset,'',...notes);
      for(const [name,type] of [...entries].sort(([a],[b])=>compare(a,b)))lines.push('- '+name+': '+type);
      lines.push('');
    }
  }
  if(!groups.size&&!unions.size&&!summaryDatasets.length&&!summaryEntities.length)lines.push('未找到匹配项。');
  return [{type:'text' as const,text:lines.join('\n').trim()}];
}
