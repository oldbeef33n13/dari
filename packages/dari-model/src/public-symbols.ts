import type {ModelCheckPort,Type} from '@local/dari-core';
import {encodePart} from './knowledge-graph.ts';

type Source = {dataset:string; member?:string; constant?:string; absent?:boolean};
type SymbolFacts = {
  knowledgeId?:string;
  kind?:'Value'|'Dimension'|'Measure';
  type?:string;
  label?:string;
  sources?:Source[];
  mappings?:{member:string;value:string}[];
  normalization?:{member:string;count:number}[];
};
const indexes=new WeakMap<ModelCheckPort,Map<string,SymbolFacts>>();

/** Index public declarations even when the knowledge graph has no physical node. */
export function publicSymbols(model:ModelCheckPort){
  const cached=indexes.get(model);
  if(cached)return cached;
  const index=new Map<string,SymbolFacts>();
  const datasets=new Map(Object.values(model.datasets).map(d=>[d.id,d]));
  const typeName=(type:Type)=>{
    const base=type.kind==='option'?type.inner!:type;
    return base.displayName??Object.keys(model.types??{}).find(name=>model.types![name]===base);
  };
  for(const [name,type] of Object.entries(model.types??{})){
    for(const variant of type.codec?.variants??[]){
      const label=type.codec?.variantLabels?.[variant];
      index.set(name+'::'+variant,{kind:'Value',type:name,...(label?{label}:{})});
    }
  }
  for(const dataset of datasets.values()){
    const root='datasets/'+encodePart(dataset.id);
    index.set(dataset.symbol,{knowledgeId:root});
    if(dataset.rowType&&(!index.has(dataset.rowType)||dataset.symbol===dataset.rowType+'::SOURCE')){
      index.set(dataset.rowType,{knowledgeId:root});
    }
    for(const member of Object.values(dataset.members)){
      const section=member.kind==='measure'?'measures':'dimensions';
      const knowledgeId=root+'/'+section+'/'+encodePart(member.id);
      const name=(dataset.rowType??dataset.symbol)+'::'+member.symbol;
      index.set(dataset.symbol+'::'+member.symbol,{knowledgeId});
      if(index.get(dataset.rowType??dataset.symbol)?.knowledgeId===root)index.set(name,{knowledgeId});
      if(!member.variantSourceCounts)continue;
      const owner=typeName(member.type);
      for(const [variant,count] of Object.entries(member.variantSourceCounts)){
        const facts=index.get(owner+'::'+variant);
        if(facts&&count>1)(facts.normalization??=[]).push({member:name,count});
      }
    }
  }
  for(const relation of Object.values(model.relations??{})){
    index.set(relation.symbol,{knowledgeId:'relations/'+encodePart(relation.id)});
  }
  for(const [target,cast] of model.castTargets??[]){
    const scope=[...model.abstractDatasetUnions?.values()??[]].find(u=>u.rowType===target&&u.all);
    for(const field of [...cast.dimensions,...cast.measures]){
      const sources:Source[]=[];
      index.set(target+'::'+field.name,{kind:cast.dimensions.includes(field)?'Dimension':'Measure',type:field.type_name,sources});
      for(const branch of scope?.members??[]){
        const dataset=datasets.get(branch.dataset);
        if(!dataset)continue;
        const entry=branch.fields.find(([key])=>key===field.name);
        const constant=branch.constants?.find(([key])=>key===field.name)?.[1];
        const source=entry?.[1]&&dataset.members[entry[1]];
        const member=source?(dataset.rowType??dataset.symbol)+'::'+source.symbol:undefined;
        const variants=branch.variants?.find(([key])=>key===field.name)?.[1]??[];
        const absent=!entry||(!source&&!constant&&branch.domains?.some(([key,values])=>key===field.name&&!values.length));
        sources.push({dataset:dataset.symbol,...(member?{member}:{}),...(constant?{constant}:{}),...(absent?{absent:true}:{})});
        if(!source||!member||!variants.length)continue;
        const origin=typeName(source.type);
        const destination=field.type_name.replace(/^Option\((.*)\)$/,'$1');
        for(const [from,to] of variants){
          const left=origin+'::'+from,right=destination+'::'+to;
          const input=index.get(left),output=index.get(right);
          if(!input||!output)continue;
          (input.mappings??=[]).push({member:target+'::'+field.name,value:right});
          (output.mappings??=[]).push({member,value:left});
        }
      }
    }
  }
  indexes.set(model,index);
  return index;
}
