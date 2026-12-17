import {isRecord} from './host.ts';
import type {UnionSet} from './knowledge-graph.ts';

export function readUnionSets(value:unknown,hasDataset:(id:string)=>boolean):Map<string,UnionSet>{
  if(!Array.isArray(value))throw Error('Invalid abstract dataset unions');
  const unions=new Map<string,UnionSet>();
  const collections=new Map<string,string>();
  const providers=new Map<string,string>();
  for(const declaration of value){
    if(!isRecord(declaration)||typeof declaration.id!=='string'||!declaration.id||unions.has(declaration.id)||
       (declaration.all!=null&&(typeof declaration.rowType!=='string'||declaration.all!==declaration.rowType+'::ALL'))||
       (declaration.rowType!==undefined&&(typeof declaration.rowType!=='string'||!declaration.rowType.trim()))||
       !Array.isArray(declaration.names)||!declaration.names.length||
       declaration.names.some(name=>typeof name!=='string'||!name.trim())||
       !Array.isArray(declaration.datasets)||!declaration.datasets.length||
       declaration.datasets.some(id=>typeof id!=='string'||!hasDataset(id)))throw Error('Invalid abstract dataset union declaration');
    const datasets=[...new Set<string>(declaration.datasets)];
    let members:UnionSet['members'];
    if(declaration.members!==undefined){
      if(!declaration.rowType||!Array.isArray(declaration.members)||declaration.members.length<datasets.length)
        throw Error('Invalid abstract dataset union members');
      const seen=new Set<string>();
      members=declaration.members.map(member=>{
        if(!isRecord(member)||typeof member.dataset!=='string'||!hasDataset(member.dataset)||seen.has(member.dataset)||
           !Array.isArray(member.fields)||member.fields.some(field=>!Array.isArray(field)||field.length!==2||
             typeof field[0]!=='string'||!field[0]||typeof field[1]!=='string')||
           new Set(member.fields.map(field=>field[0])).size!==member.fields.length)
          throw Error('Invalid abstract dataset union member mapping');
        seen.add(member.dataset);
        const fields=member.fields as [string,string][];
        const variants=member.variants??[];
        if(!Array.isArray(variants)||variants.some(entry=>!Array.isArray(entry)||entry.length!==2||
          !fields.some(([name])=>name===entry[0])||!Array.isArray(entry[1])||
          entry[1].some(pair=>!Array.isArray(pair)||pair.length!==2||pair.some(name=>typeof name!=='string'||!name))))
          throw Error('Invalid abstract dataset union variant mapping');
        const domains=member.domains??[];
        if(!Array.isArray(domains)||domains.some(entry=>!Array.isArray(entry)||entry.length!==2||
          !fields.some(([name])=>name===entry[0])||!Array.isArray(entry[1])||entry[1].some(value=>typeof value!=='string')))
          throw Error('Invalid union field domain');
        const constants=member.constants;
        if(constants!==undefined&&(!Array.isArray(constants)||
          constants.some(entry=>!Array.isArray(entry)||entry.length!==2||typeof entry[0]!=='string'||
            typeof entry[1]!=='string'||!entry[1].includes('::')||
            !fields.some(field=>field[0]===entry[0]&&field[1]===''))||
          new Set(constants.map(entry=>entry[0])).size!==constants.length))
          throw Error('Invalid abstract dataset union constants');
        const traits=member.traits??[];
        if(!Array.isArray(traits)||traits.some(pair=>!Array.isArray(pair)||pair.length!==2||
          pair.some(value=>typeof value!=='string'||!value.trim())||fields.some(([name])=>name===pair[1]))||
          new Set(traits.map(pair=>pair[0])).size!==traits.length||new Set(traits.map(pair=>pair[1])).size!==traits.length)
          throw Error('Invalid union trait declaration for '+member.dataset);
        for(const [symbol,field] of traits){
          const key=declaration.rowType+'::'+field;
          if((collections.has(symbol)&&collections.get(symbol)!==field)||(providers.has(key)&&providers.get(key)!==symbol))
            throw Error('Inconsistent union trait '+symbol+' for '+field);
          collections.set(symbol,field);
          providers.set(key,symbol);
        }
        return {
          dataset:member.dataset, fields,
          ...(domains.length ? {domains:domains as [string,string[]][]} : {}),
          ...(variants.length ? {variants:variants as [string,[string,string][]][]} : {}),
          ...(traits.length ? {traits:traits as [string,string][]} : {}),
          ...(constants !== undefined ? {constants:constants as [string,string][]} : {})
        };
      });
    }
    if(members&&datasets.some(id=>!members.some(member=>member.dataset===id)))
      throw Error('Missing implementation for a named union member');
    const identityKeys=declaration.identityKeys??[];
    const subjectKeys=declaration.subjectKeys??[];
    const subjectAttributes=declaration.subjectAttributes??[];
    const referenceKeys=declaration.referenceKeys??[];
    for(const [label,keys] of Object.entries({identity:identityKeys,subject:subjectKeys,subjectAttributes,reference:referenceKeys})){
      if(!Array.isArray(keys)||new Set(keys).size!==keys.length||
         keys.some(key=>typeof key!=='string'||!key||!members?.every(member=>member.fields.some(([field])=>field===key))))
        throw Error('Invalid abstract dataset '+label+' keys for '+declaration.id);
    }
    if(Array.isArray(subjectAttributes)&&subjectAttributes.length&&(!Array.isArray(subjectKeys)||!subjectKeys.length))
      throw Error('Subject attributes require subject keys for '+declaration.id);
    let relations:UnionSet['relations'];
    if(declaration.relations!==undefined){
      if(!members||!Array.isArray(declaration.relations))throw Error('Invalid abstract dataset union relations');
      const symbols=new Set<string>();
      relations=declaration.relations.map(relation=>{
        if(!isRecord(relation)||typeof relation.symbol!=='string'||!relation.symbol||symbols.has(relation.symbol)||
           typeof relation.peer!=='string'||!hasDataset(relation.peer)||!Array.isArray(relation.members))
          throw Error('Invalid abstract dataset union relation');
        symbols.add(relation.symbol);
        const seen=new Set<string>();
        const mappings=relation.members.map(mapping=>{
          if(!isRecord(mapping)||typeof mapping.dataset!=='string'||!members?.some(member=>member.dataset===mapping.dataset)||seen.has(mapping.dataset)||
             (mapping.absent===true?(mapping.relation!=null||(mapping.reversed!==undefined&&mapping.reversed!==false)):
               (mapping.absent!=null||typeof mapping.relation!=='string'||!mapping.relation||
                (mapping.reversed!==undefined&&typeof mapping.reversed!=='boolean'))))
            throw Error('Invalid abstract dataset union relation member');
          seen.add(mapping.dataset);
          if(mapping.absent===true)return {dataset:mapping.dataset,absent:true};
          return {dataset:mapping.dataset,relation:mapping.relation as string,reversed:mapping.reversed===true};
        });
        const {description,cardinality}=relation;
        if(description!=null&&typeof description!=='string')throw Error('Invalid abstract relation description');
        if(cardinality!=null&&(!isRecord(cardinality)||![cardinality.from,cardinality.to].every(c=>
          typeof c==='string'&&['One','Optional','Many0','Many1'].includes(c))))throw Error('Invalid abstract relation cardinality');
        return {symbol:relation.symbol,peer:relation.peer,members:mappings,
          ...(typeof description==='string'?{description}:{}),...(isRecord(cardinality)?{cardinality:{from:String(cardinality.from),to:String(cardinality.to)}}:{})};
      });
    }
    if(declaration.all&&[...unions.values()].some(union=>union.all===declaration.all))
      throw Error('Duplicate abstract dataset union member list '+declaration.all);
    unions.set(declaration.id,{
      id:declaration.id, names:declaration.names, datasets,
      ...(typeof declaration.description==='string'?{description:declaration.description}:{}),
      ...(typeof declaration.all==='string'?{all:declaration.all}:{}),
      ...(typeof declaration.rowType==='string'?{rowType:declaration.rowType}:{}),
      ...(members !== undefined ? {members} : {}),
      ...(relations !== undefined ? {relations} : {}),
      ...(Array.isArray(identityKeys)&&identityKeys.length?{identityKeys}:{}),
      ...(Array.isArray(referenceKeys)&&referenceKeys.length?{referenceKeys}:{}),
      ...(Array.isArray(subjectAttributes)&&subjectAttributes.length?{subjectAttributes}:{}),
      ...(Array.isArray(subjectKeys)&&subjectKeys.length?{subjectKeys}:{})});
  }
  return unions;
}

export function unionTraits(union:UnionSet){
  const entries=new Map<string,{symbol:string;member:string;datasets:string[]}>();
  for(const source of union.members??[]){
    for(const [symbol,member] of source.traits??[]){
      const trait=entries.get(symbol)??{symbol,member,datasets:[] as string[]};
      trait.datasets.push(source.dataset);
      entries.set(symbol,trait);
    }
  }
  return [...entries.values()];
}
