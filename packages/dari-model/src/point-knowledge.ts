import {unionTraits} from './abstract-dataset-unions.ts';
import {hasOwnedNodes} from './owned-knowledge.ts';
import { encodePart, graphRoots, refPath, type UnionSet, type SemanticGraph } from './knowledge-graph.ts';
import { knowledgeNode, semanticId } from './semantic-id.ts';

type Fact = Record<string, any>;
type Point = {id:string;kind:string;root:string;fact:Fact;names:string[];doc:string;words:string[]};
const kinds:Record<string,string> = {datasets:'Dataset',entities:'Entity',types:'Type',relations:'Relation',dimension_groups:'DimensionGroup',measure_groups:'MeasureGroup',fields:'Field',roles:'Role',dimensions:'Dimension',measures:'Measure',time_roles:'TimeRole',business_links:'BusinessLink',values:'Value'};
const children = ['fields','roles','dimensions','measures','time_roles','business_links','values','relations'];
const normalize = (value:string) => value.normalize('NFKC').toLowerCase().replace(/[\\,:;\s]+/g,' ').trim();
const record = (value:unknown):value is Fact => value !== null && typeof value === 'object' && !Array.isArray(value);
const unique = (values:string[]) => [...new Set(values)].sort();
const cached = new WeakMap<object,Map<string,Point>>();
export function knowledgePoints(graph:SemanticGraph):Map<string,Point> {
  let index=cached.get(graph);if(index)return index;
  index=new Map();
  const docs=new Map((graph.items??[]).map(item=>[item.key,item]));
  const add=(ref:string,fact:Fact)=>{
    const path=refPath(ref),item=docs.get(ref);
    const names=[...new Set([...(item?.names??[]),...(Array.isArray(fact.names)?fact.names:[])])]
      .filter((s):s is string=>typeof s==='string'&&!!s.trim());
    const doc=item?.doc?.trim()||[fact.description,fact.doc].find(s=>typeof s==='string'&&s.trim())||'';
    const canonical=(Array.isArray(fact.canonical_values)?fact.canonical_values:[]).flatMap((v:any)=>typeof v==='string'?[v]:[v.id,v.label].filter((s:any)=>typeof s==='string'));
    const id=semanticId(ref),root=id.split('/').slice(0,2).join('/');
    index!.set(id,{id,root,kind:kinds[path.at(-2)!],fact,names,doc,words:[path.at(-1)!,...names,doc,...canonical].map(normalize).filter(Boolean)});
  };
  for(const category of graphRoots){
    if(category==='tools')continue;
    for(const [name,fact] of Object.entries((graph as any)[category]??{})){
      if(!record(fact))continue;
      const root=category+'/'+encodePart(name);add(root,fact);
      for(const child of children)if(record(fact[child]))for(const [member,value] of Object.entries(fact[child]))if(record(value))add(root+'#'+child+'/'+encodePart(member),value);
    }
  }
  cached.set(graph,index);return index;
}
function getPoint(graph:SemanticGraph,id:string):Point {
  knowledgeNode(graph,id);
  const point=knowledgePoints(graph).get(id);
  if(!point)throw new Error('Not a public knowledge point: '+id);
  return point;
}
const navigation=new Set(['props','peers','reference_locations','referenced_by','related','traversable','bindings','binding','group','dimension_groups','measure_groups','types','datasets','entities','dimensions','measures','time_roles','business_links','relations','fields','roles']);
function publicRef(value:any):any {
  if(typeof value!=='string')return value;
  try{return semanticId(value);}catch{return value;}
}
function definition(point:Point):Fact {
  const out:Fact={};
  for(const [key,value] of Object.entries(point.fact)){
    if((navigation.has(key)&&!(point.kind==='Field'&&key==='roles'))||(point.kind==='Type'&&key==='values')||key==='local')continue;
    if((key==='doc'||key==='description')&&(value===null||value===''))continue;
    out[key]=value;
  }
  for(const key of ['field','anchor_field','row','entity','identity','type','from_dataset','to_dataset','from_role','to_role'])if(Object.hasOwn(out,key))out[key]=publicRef(out[key]);
  if(Array.isArray(out.subjects))out.subjects=out.subjects.map((subject:any)=>({...subject,entity:publicRef(subject.entity),field:publicRef(subject.field)}));
  if(Array.isArray(out.origin))out.origin=out.origin.map(publicRef);
  if(Array.isArray(out.requires))out.requires=out.requires.map(publicRef);
  if(point.kind==='Relation'&&record(out.key)){
    const keyRefs=(key:Fact):Fact=>Object.fromEntries(Object.entries(key).map(([k,v])=>[k,['from','to'].includes(k)?publicRef(v):Array.isArray(v)?v.map(x=>record(x)?keyRefs(x):x):v]));
    out.key=keyRefs(out.key);
  }
  return structuredClone(out);
}
function datasetRelationships(graph:SemanticGraph,dataset:string):Fact {
  const subsets=[...graph.virtualSubDatasets?.values()??[]];
  const subset=graph.virtualSubDatasets?.get(dataset);
  const children=subsets.filter(child=>child.parent===dataset);
  const scopes=[...graph.abstractDatasetUnions?.values()??[]];
  const unions=scopes.filter(union=>union.datasets.includes(dataset)).map(union=>union.id);
  const abstractDatasets=new Set<string>();
  const traits=new Set<string>();
  for(const scope of scopes){
    const member=scope.members?.find(item=>item.dataset===dataset);
    if(!member||!scope.rowType)continue;
    abstractDatasets.add(scope.rowType);
    for(const [symbol] of member.traits??[])traits.add(symbol);
  }
  const incoming=scopes.flatMap(scope=>(scope.relations??[])
    .filter(edge=>edge.peer===dataset && (scope.all || !scopes.some(other=>
      other.all && other.relations?.some(r=>r.symbol===edge.symbol && r.peer===dataset))))
    .map(edge=>({symbol:edge.symbol,source:scope.all??scope.id,description:edge.description??''})));
  const address=(id:string)=>'datasets/'+encodePart(id);
  const paths=graph.relationPaths?.filter(path=>path.from===dataset);
  return {
    ...(paths?.length?{relationPaths:paths}:{}),
    ...(incoming.length?{incomingUnionRelations:incoming}:{}),
    ...(abstractDatasets.size?{abstractDatasets:[...abstractDatasets]}:{}),
    ...(traits.size?{implements:[...traits]}:{}),
    ...(unions.length?{abstractDatasetUnions:unions}:{}),
    ...(subset?{virtualSubDataset:{parent:address(subset.parent),predicate:subset.predicate}}:{}),
    ...(children.length?{virtualSubDatasets:children.map(child=>({
      dataset:address(child.dataset),predicate:child.predicate
    }))}:{})
  };
}

/** A batch transports independent exact reads; definitions never recursively expand neighbors. */
function unionRelationFacts(union:UnionSet){
  return (union.relations??[]).map(relation=>({
    symbol:relation.symbol,
    ...(relation.description?{description:relation.description}:{}),
    ...(relation.cardinality?{cardinality:relation.cardinality}:{}),
    peer:'datasets/'+encodePart(relation.peer),
    coverage:union.datasets.map(dataset=>{
      const mapping=relation.members.find(member=>member.dataset===dataset);
      return {dataset:'datasets/'+encodePart(dataset),
        status:mapping?.absent?'absent':mapping?.relation?'mapped':'unmodeled'};
    })
  }));
}
export function readPoints(graph:SemanticGraph,args:Record<string,any>) {
  if(Object.keys(args).some(k=>k!=='ids')||!Array.isArray(args.ids)||!args.ids.length||args.ids.length>64||args.ids.some((id:any)=>typeof id!=='string'))throw new Error('info accepts ids: 1..64 exact knowledge point IDs');
  const items:any[]=[],errors:any[]=[];
  for(const id of [...new Set<string>(args.ids)]){
    const union=graph.abstractDatasetUnions?.get(id)??[...graph.abstractDatasetUnions?.values()??[]].find(item=>item.all===id);
    if(union){
      const members=union.members?.filter(member=>union.datasets.includes(member.dataset));
      const otherScopes=[...graph.abstractDatasetUnions?.values()??[]]
        .filter(scope=>scope.rowType&&scope.rowType===union.rowType&&scope.id!==union.id)
        .map(scope=>({id:scope.all??scope.id,description:scope.description??scope.names.join('、')}));
      items.push({id,kind:'UnionSet',names:union.names,facts:{
        ...(otherScopes.length?{otherScopes}:{}),
        ...(union.description?{description:union.description}:{}),
        ...(union.rowType?{rowType:union.rowType}:{}),
        ...(union.all?{all:union.all}:{}),
        ...(union.referenceKeys?.length?{referenceKeys:union.referenceKeys}:{}),
        ...(union.subjectAttributes?.length?{subjectAttributes:union.subjectAttributes}:{}),
        ...(union.subjectKeys?.length?{subjectKeys:union.subjectKeys}:{}),
        ...(union.identityKeys?.length?{identityKeys:union.identityKeys}:{}),
        traits:unionTraits({...union,members}).map(t=>({...t,datasets:t.datasets.map(dataset=>'datasets/'+encodePart(dataset))})),
        datasets:union.datasets.map(dataset=>'datasets/'+encodePart(dataset)),
        ...(union.relations?.length?{relations:unionRelationFacts(union)}:{}),
        ...(members?.some(member=>member.constants?.length)?{
          constants:Object.fromEntries(members.filter(member=>member.constants?.length)
            .map(member=>['datasets/'+encodePart(member.dataset),member.constants]))
        }:{}),
        ...(members?{attributes:Object.fromEntries(
          [...new Set(members.flatMap(member=>member.fields.map(([name])=>name)))].map(name=>[
            name,members!.filter(member=>member.fields.some(([field])=>field===name))
              .map(member=>'datasets/'+encodePart(member.dataset))
          ])
        )}:{})
      }});
      continue;
    }
    const implementations=[...graph.abstractDatasetUnions?.values()??[]].flatMap(scope=>
      unionTraits(scope).filter(t=>t.symbol===id||t.symbol+'::'+t.member===id||scope.rowType+'::'+t.member===id).map(t=>({...t,rowType:scope.rowType})));
    if(implementations.length){
      const datasets=[...new Set(implementations.flatMap(t=>t.datasets))].map(dataset=>'datasets/'+encodePart(dataset));
      items.push({id,kind:'UnionTrait',facts:{member:implementations[0].member,datasets,
        rowTypes:[...new Set(implementations.map(t=>t.rowType).filter(Boolean))]}});
      continue;
    }
    const composed=graph.relationPaths?.find(p=>p.symbol===id);
    if(composed){
      items.push({id,kind:'Relation',relation:id,doc:composed.description,facts:{paths:composed.paths}});
      continue;
    }
    const relationOwner=[...graph.abstractDatasetUnions?.values()??[]]
      .find(union=>union.relations?.some(relation=>relation.symbol===id));
    if(relationOwner){
      items.push({id,kind:'UnionSetRelation',facts:{
        ...(relationOwner.all?{defaultScope:relationOwner.all}:{}),
        source:relationOwner.all??relationOwner.id,relations:unionRelationFacts(relationOwner).filter(relation=>relation.symbol===id)
      }});
      continue;
    }
    try{
      const parts=id.split('/');
      const subset=parts[0]==='datasets'&&parts.length===4&&['dimensions','measures'].includes(parts[2])
        ?graph.virtualSubDatasets?.get(decodeURIComponent(parts[1])):undefined;
      const inherited=subset&&!knowledgePoints(graph).has(id)
        ?'datasets/'+encodePart(subset.parent)+'/'+parts.slice(2).join('/'):undefined;
      const p=getPoint(graph,inherited??id);
      const path=knowledgeNode(graph,inherited??id).path;
      if(inherited)path[1]=subset!.dataset;
      const query:Fact={};
      if(path[0]==='datasets'){query.dataset=path[1];if(path.length===4){const member:Record<string,string>={fields:'field',dimensions:'dimension',measures:'measure',roles:'role'};if(member[path[2]])query[member[path[2]]]=path[3];if(path[2]==='relations')query.relation=p.fact.relation??path[3];}}
      else if(path[0]==='entities')query.entity=path[1];else if(path[0]==='relations')query.relation=path[1];
      const references=graph.polymorphicReferences?.filter(ref=>ref.datasetId===query.dataset);
      items.push({id,kind:p.kind,...(references?.length?{references}:{}),...(hasOwnedNodes(graph)?{node:inherited?parts.slice(0,2).join('/'):p.root,path:path.slice(2)}:{}),...query,...(p.names.length?{names:p.names}:{}),...(p.doc.trim()?{doc:p.doc}:{}),facts:{...definition(p),...(inherited?{inheritedFrom:inherited}:{}),...(p.kind==='Dataset'?datasetRelationships(graph,path[1]):{})}});
    }catch(error){errors.push({id,error:(error as Error).message});}
  }
  return {items,...(errors.length?{errors}:{})};
}
