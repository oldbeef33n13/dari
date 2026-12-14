import {unionTraits} from './abstract-dataset-unions.ts';
import {semanticId} from './semantic-id.ts';
import {sharedTypes,show,type Type} from '@local/dari-core';
import type {MemberSymbol,ModelCheckPort} from '@local/dari-core';

export type InfoPoint={id:string;kind:string;symbol?:string;member?:string;dataset?:string;dimension?:string;measure?:string;relation?:string;type?:string;variant?:string;datasets?:string[];members?:{id:string;kind:string}[]};
/** Resolve exact knowledge identities against published contracts, never derive symbols from IDs. */
export function infoContracts(model:ModelCheckPort,points:InfoPoint[]){
 const typeId=(name:string|undefined)=>name?.startsWith('types/')?semanticId(name):undefined;
 const datasets=Object.values(model.datasets),relations=Object.values(model.relations??{});
 const typeContract=(type:Type,includeLabels=false):any=>{
  const nullable=type.kind==='option',base=nullable?type.inner!:type;
  if(base.displayName?.startsWith('Reference('))return {type:show(type)};
  const builtin=base.name!==undefined&&Object.hasOwn(sharedTypes,base.name);
  const names=Object.entries(builtin?{}:model.types??{}).filter(([,t])=>t===base).map(([name])=>name).sort((a,b)=>a.length-b.length||a.localeCompare(b));
  const symbol=base.displayName && names.includes(base.displayName)?base.displayName:names[0];
  return {type:nullable?'Option('+(symbol??show(base))+')':symbol??show(base),...(symbol?{typeSymbol:symbol}:{}),...(base.semantic?{semantic:base.semantic}:{}),...(base.presentation?{presentation:base.presentation}:{}),...(base.codec?.operations?{calculations:base.codec.operations}:{}),...(symbol&&base.codec?.variants?{variants:base.codec.variants.map(name=>symbol+'::'+name)}:{}),
   ...(includeLabels&&symbol&&base.kind==="nominal"&&!base.codec?.variants&&base.inner?.kind==="scalar"?{representation:show(base.inner)}:{}),
   ...(includeLabels&&base.codec?.variantLabels?{variantLabels:base.codec.variantLabels}:{})};
 };
 const memberContract=(m:MemberSymbol)=>({symbol:m.symbol,kind:m.kind,...(m.observation?{observation:true}:{}),
  ...(m.capabilities?{capabilities:m.capabilities}:{}),...typeContract(m.type)});
 return Object.fromEntries(points.map(point=>{
  if(point.kind==='DatasetSymbol'&&point.symbol){
   const dataset=datasets.find(item=>item.symbol===point.symbol);
   return [point.id,dataset?{knowledgeId:semanticId('datasets/'+encodeURIComponent(dataset.id))}:{available:false}];
  }
  if(point.kind==='Symbol'&&point.symbol){
   const encode=(name:string)=>encodeURIComponent(name).replace(/[!'()*]/g,char=>'%'+char.charCodeAt(0).toString(16).toUpperCase());
   const dataset=model.datasets[point.symbol]??datasets.find(d=>d.rowType===point.symbol);
   const relation=model.relations?.[point.symbol];
   const type=model.types?.[point.symbol];
   const cast=model.castTargets?.get(point.symbol);
   const scopes=[...model.abstractDatasetUnions?.values()??[]].filter(item=>item.rowType===point.symbol);
   const union=scopes.find(item=>item.all);
   const member=dataset&&point.member?dataset.members[point.member]:undefined;
   const owner=dataset?'datasets/'+encode(dataset.id):undefined;
   const variantAt=point.symbol.lastIndexOf('::');
   const parent=variantAt<0?undefined:point.symbol.slice(0,variantAt);
   const enumType=parent?model.types?.[parent]:undefined;
   const enumId=typeId(enumType?.name);
   const variant=point.symbol.slice(variantAt+2);
   const memberOwner=parent?datasets.find(d=>d.rowType===parent)??model.datasets[parent]:undefined;
   const qualifiedMember=memberOwner?.members[variant];
   const knowledgeId=point.member
    ?member&&owner+'/'+(member.kind==='measure'?'measures':'dimensions')+'/'+encode(member.id)
    :owner??(relation?'relations/'+encode(relation.id):type?typeId(type.name):
      enumId&&enumType?.codec?.variants?.includes(variant)?enumId+'/values/'+encode(variant):
      memberOwner&&qualifiedMember?'datasets/'+encode(memberOwner.id)+'/'+(qualifiedMember.kind==='measure'?'measures':'dimensions')+'/'+encode(qualifiedMember.id):undefined);
   const memberList=union?{symbol:union.all,source:union.id,traits:unionTraits(union).map(t=>t.symbol),scopes:scopes.filter(item=>!item.all).map(item=>item.id),members:union.datasets.map(id=>datasets.find(d=>d.id===id)?.symbol??id)}:undefined;
   return [point.id,{...(knowledgeId?{knowledgeId}:{}),...(!point.member&&cast?{typeContract:{type:point.symbol,cast,...(memberList?{memberList}:{})}}:!point.member&&type?{typeContract:typeContract(type,true)}:{})}];
  }
  const dataset=datasets.find(d=>d.id===point.dataset);
  let value:unknown;
  if(point.relation){
   const relation=relations.find(r=>r.id===point.relation);
   if(relation)value={...relation,
    from:datasets.find(d=>d.id===relation.from)?.symbol??relation.from,
    to:datasets.find(d=>d.id===relation.to)?.symbol??relation.to};
  }
  else if(dataset){
   const id=point.dimension??point.measure;
   const source={dataset:dataset.symbol,...(dataset.rowType?{rowType:dataset.rowType}:{})};
   const castTargets=[...model.castTargets??[]].filter(([,cast])=>cast.sources.includes(dataset.symbol)).map(([target])=>target);
   if(id!==undefined){const member=Object.values(dataset.members).find(m=>m.id===id&&m.kind===(point.dimension?'dimension':'measure'));if(member)value={...source,...memberContract(member),castTargets};}
   else if(point.kind==='Field'&&point.members)value={...source,members:Object.values(dataset.members).filter(m=>point.members!.some(p=>p.kind===m.kind&&p.id===m.id)).map(memberContract)};
   else if(point.kind==='Dataset'){
    const datasetSymbol=(id:string)=>datasets.find(d=>d.id===id)?.symbol??id;
    const directRelations=model.virtualSubDatasets?.has(dataset.id)
     ?relations.filter(r=>!r.inherited_from&&(r.from===dataset.id||r.to===dataset.id))
        .map(r=>({symbol:r.symbol,from:datasetSymbol(r.from),to:datasetSymbol(r.to),fromCardinality:r.fromCardinality,toCardinality:r.toCardinality})):undefined;
    const inheritedRelations=model.virtualSubDatasets?.has(dataset.id)
     ?model.inheritedRelations?.flatMap(r=>r.inherited_from&&(r.from===dataset.id||r.to===dataset.id)
       ?[{symbol:r.inherited_from,from:datasetSymbol(r.from),to:datasetSymbol(r.to)}]:[]) : undefined;
    value={...source,
     ...(dataset.grainKeys?{grainKeys:dataset.grainKeys}:{}),
     ...(dataset.identityKeys?{identityKeys:dataset.identityKeys}:{}),
     ...(dataset.dimensions?{dimensions:dataset.dimensions}:{}),
     castTargets,members:Object.values(dataset.members).map(memberContract),
     relations:relations.filter(r=>r.from===dataset.id||r.to===dataset.id),
     ...(directRelations?.length?{directRelations}:{}),
     ...(inheritedRelations?.length?{inheritedRelations}:{})};
   }
  }else if(point.datasets)value={datasets:point.datasets.flatMap(id=>datasets.filter(d=>d.id===id).map(d=>({id:d.id,symbol:d.symbol})))};
  else if(point.type){const type=Object.values(model.types??{}).find(t=>typeId(t.name)===point.type);if(type){const c=typeContract(type,true);if(point.variant){if(type.codec?.variants?.includes(point.variant)&&c.typeSymbol)value={symbol:c.typeSymbol+'::'+point.variant,type:c.type};}else value=c;}}
  return [point.id,value??{available:false}];
 }));
}
