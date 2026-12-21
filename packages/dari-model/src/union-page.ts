import {intentInputs,scanSource} from '@local/dari-core';
import {MAX_RESULT_ROWS,same,type Binding,type IntentType,type Type} from '@local/dari-core';

const identityFields=[
 {member:'device_id',hidden:'__dari_union_device_id',type:'ic::DeviceById'},
 {member:'resource_kind',hidden:'__dari_union_resource_kind',type:'ic::ResourceKind'}
] as const;
function nominal(t:Type|undefined,name:string){
 return t?.kind==='nominal'&&t.inner?.name==='String'&&(t.displayName??t.name)===name;
}

// AbstractDevice::ALL and ::MANAGED identify devices by resource_kind and device_id.
// Keep the caller's ordering as the primary sort. A shared IP, label or enum
// cannot identify a device. The added key must pass the model's normal checker.
export function unionPageIntent(binding:Binding,count:number,snapshot=false):IntentType|undefined{
 const q=binding?.intent,fields=binding?.result?.element.fields;
 if(!snapshot&&!binding?.includeTotal||binding.pivot||binding.result?.container!=='table'||!fields||
    !Number.isSafeInteger(count)||count<1||count>MAX_RESULT_ROWS||
    !q||(q.source.kind==='scan'?scanSource(q).pair:q.source.kind!=='union_all'&&q.source.kind!=='regroup')||q.steps.length<2)return;
 // v4 can keep a single surviving member in a regroup wrapper. Only
 // order_by + take may follow the direct cast and projection, so neither
 // aggregation nor an outer projection can change the member's identity.
 if(q.source.kind!=='scan'&&(!q.source.inputs.length||q.steps.length!==2))return;
 const sources=intentInputs(q)??[{...q,steps:q.steps.slice(0,-2)}];
 const [order,take]=q.steps.slice(-2);
 if(order.kind!=='order_by'||!order.terms.length||take.kind!=='take'||
    order.terms.some(t=>t.value.kind!=='output'||!Object.hasOwn(fields,t.value.name)))return;
 const names=Object.keys(fields);
 if(identityFields.some(({hidden})=>names.some(name=>name.toLowerCase()===hidden)))return;
 const keys=identityFields.map(({member,hidden,type})=>({member,key:names.find(name=>nominal(fields[name],type))??hidden}));
 const seen=new Set<string>(),branches:IntentType[]=[];
 const members=new Set(sources.map(b=>b.source.kind==='scan'?b.source.nodes[b.source.root]?.dataset.symbol:undefined));
 // PON role datasets are subsets of PON_DEVICE. A union of both scopes
 // could contain the same (resource_kind, device_id) twice.
 if(members.has('ic::PonDevice::SOURCE')&&(members.has('ic::PonDevice::ONU')||members.has('ic::PonDevice::OLT')))return;
 for(const branch of sources){
  if(branch.source.kind!=='scan'||scanSource(branch).nodes.length!==1||scanSource(branch).root!==0||scanSource(branch).pair)return;
  const data=scanSource(branch).nodes[0].dataset;
  if(seen.has(data.id)||data.identityKeys?.length!==1)return;
  seen.add(data.id);
  const identity=data.members[data.identityKeys[0]];
  if(!identity?.capabilities?.orderable||!identity.capabilities.projectable||identity.type.kind==='option')return;
  const cast=branch.steps.at(-2),project=branch.steps.at(-1);
  if(cast?.kind!=='cast_as'||cast.target!=='ic::AbstractDevice'||project?.kind!=='project'||
     project.value.kind!=='record'||branch.steps.slice(0,-2).some(step=>step.kind!=='filter'))return;
  const columns=project.value.fields;
  if(Object.keys(columns).length!==names.length||names.some(name=>columns[name]?.kind!=='output'))return;
  const projected={...columns};
  for(const {key,member} of keys){
   const column=columns[key];
   if(column&&(column.kind!=='output'||column.name!==member))return;
   if(!column)projected[key]={kind:'output',name:member};
  }
  branches.push({...branch,steps:[...branch.steps.slice(0,-1),{...project,value:{kind:'record',fields:projected}}]});
 }
 const terms=[...order.terms],key=keys[0].key;
 if(!terms.some(t=>t.value.kind==='output'&&t.value.name===key))terms.push({direction:'Asc',value:{kind:'output',name:key}});
 const tail:IntentType['steps']=snapshot?[order,take]:[{...order,terms},{...take,count}];
 if(q.source.kind==='regroup')return {...q,source:{kind:'regroup',inputs:[branches[0]]},steps:tail};
 return q.source.kind==='union_all'?{...q,source:{kind:'union_all',inputs:branches},steps:tail}:{...q,steps:[...branches[0].steps,...tail]};
}

// Permit exactly the authored schema plus the proven non-null sort keys.
// The caller decodes the checked result and projects it back to these fields.
export function unionResultFields(binding:Binding,shape:Type):Record<string,Type>|undefined{
 const original=binding.result?.element;
 if(!original?.fields||shape.kind!=='schema'||!shape.fields)return;
 const fields={...shape.fields};
 for(const {hidden,type} of identityFields){
  if(Object.hasOwn(original.fields,hidden))return;
  if(Object.hasOwn(fields,hidden)){
   if(!nominal(fields[hidden],type))return;
   delete fields[hidden];
  }else if(!Object.values(original.fields).some(t=>nominal(t,type)))return;
 }
 if(same(original,{...shape,fields}))return original.fields;
}

// A device ID can repeat across domains. ResourceKind has no business rank,
// so only the SQLite page reader uses its storage value to break exact ties.
export function unionKindIndex(shape:Type){
 const index=Object.values(shape.fields??{}).findIndex(t=>nominal(t,'ic::ResourceKind'));
 if(index<0)throw Error('Missing device domain');
 return index;
}

// Releases only a server-side handle for a directly projected device name.
// A label, IP or matching alias is never sufficient evidence of identity.
export function deviceProjection(intent:IntentType,keys:string[]){
 const branches=intentInputs(intent)??[intent];
 const project=branches[0]?.steps.find(s=>s.kind==='project');
 if(project?.value.kind!=='record')return;
 const columns=project.value.fields;
 const projects=(name:string,member:string)=>branches.every(branch=>{
  const projection=branch.steps.find(s=>s.kind==='project');
  if(projection?.value.kind!=='record')return false;
  const value=projection.value.fields[name];
  return value?.kind==='output'&&value.name===member;
 });
 const key=Object.keys(columns).find(name=>projects(name,'device_id'));
 const kindKey=Object.keys(columns).find(name=>projects(name,'resource_kind'));
 const index=keys.findIndex(name=>projects(name,'name'));
 if(key&&kindKey&&index>=0)return {index,key,kindKey};
}
