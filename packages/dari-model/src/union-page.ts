import {MAX_RESULT_ROWS,same,type Binding,type IntentType,type Type} from '@local/dari-core';

const hidden='__dari_union_device_id';
function deviceId(t:Type|undefined){
 return t?.kind==='nominal'&&t.inner?.name==='String'&&(t.displayName??t.name)==='ic::DeviceById';
}

// RFC 0001 guarantees DeviceBase.device_id is global across the member datasets.
// Keep the caller's ordering as the primary sort. A shared IP, label or enum
// cannot identify a device. The added key must pass the model's normal checker.
export function unionPageIntent(binding:Binding,count:number):IntentType|undefined{
 const q=binding?.intent,fields=binding?.result?.element.fields;
 if(!binding?.includeTotal||binding.pivot||binding.result?.container!=='table'||!fields||
    !Number.isSafeInteger(count)||count<1||count>MAX_RESULT_ROWS||
    !q||q.pair||q.steps.length<2)return;
 // v4 can keep a single surviving member in a regroup wrapper. Only
 // order_by + take may follow the direct cast and projection, so neither
 // aggregation nor an outer projection can change the member's identity.
 if(q.regroup&&q.branches?.length!==1)return;
 if(q.branches&&(!q.branches.length||q.nodes.length||q.steps.length!==2))return;
 const sources=q.branches??[{...q,steps:q.steps.slice(0,-2)}];
 const [order,take]=q.steps.slice(-2);
 if(order.kind!=='order_by'||!order.terms.length||take.kind!=='take'||
    order.terms.some(t=>t.value.kind!=='output'||!Object.hasOwn(fields,t.value.name)))return;
 const names=Object.keys(fields);
 if(names.some(name=>name.toLowerCase()===hidden))return;
 const existing=names.find(name=>deviceId(fields[name]));
 const key=existing??hidden;
 const seen=new Set<string>(),branches:IntentType[]=[];
 for(const branch of sources){
  if(branch.nodes.length!==1||branch.root!==0||branch.regroup||branch.pair||branch.branches)return;
  const data=branch.nodes[0].dataset;
  if(seen.has(data.id)||data.identityKeys?.length!==1)return;
  seen.add(data.id);
  const identity=data.members[data.identityKeys[0]];
  if(!identity?.capabilities?.orderable||!identity.capabilities.projectable||identity.type.kind==='option')return;
  const cast=branch.steps.at(-2),project=branch.steps.at(-1);
  if(cast?.kind!=='cast_as'||cast.target!=='ic::DeviceBase'||project?.kind!=='project'||
     project.value.kind!=='record'||branch.steps.slice(0,-2).some(step=>step.kind!=='filter'))return;
  const columns=project.value.fields;
  if(Object.keys(columns).length!==names.length||names.some(name=>columns[name]?.kind!=='output'))return;
  if(existing){
   const column=columns[existing];
   if(column.kind!=='output'||column.name!=='device_id')return;
   branches.push(branch);
  }else{
   branches.push({...branch,steps:[...branch.steps.slice(0,-1),{...project,value:{
    kind:'record',fields:{...columns,[hidden]:{kind:'output',name:'device_id'}},
   }}]});
  }
 }
 const terms=[...order.terms];
 if(!terms.some(t=>t.value.kind==='output'&&t.value.name===key))terms.push({direction:'Asc',value:{kind:'output',name:key}});
 const tail:IntentType['steps']=[{...order,terms},{...take,count}];
 return q.branches?{...q,branches,steps:tail}:{...q,steps:[...branches[0].steps,...tail]};
}

// Permit exactly the authored schema plus the proven non-null sort key.
// The caller decodes the checked result and projects it back to these fields.
export function unionResultFields(binding:Binding,shape:Type):Record<string,Type>|undefined{
 const original=binding.result?.element;
 if(!original?.fields||shape.kind!=='schema'||!shape.fields)return;
 if(same(original,shape))return Object.values(original.fields).some(deviceId)?original.fields:undefined;
 const {[hidden]:id,...fields}=shape.fields;
 if(!deviceId(id)||Object.hasOwn(original.fields,hidden)||!same(original,{...shape,fields}))return;
 return original.fields;
}

// Releases only a server-side handle for a directly projected device name.
// A label, IP or matching alias is never sufficient evidence of identity.
export function deviceProjection(intent:IntentType,deviceBase:boolean,keys:string[]){
 // Optional projection wrappers may rename, replace or merge leaf fields.
 // Never use an inner alias as the visible identity of an outer result.
 if(intent.regroup&&!deviceBase)return;
 const branch=intent.branches?.[0]??intent;
 const project=branch.steps.find(s=>s.kind==='project');
 if(!project||project.value.kind!=='record')return;
 const columns=project.value.fields;
 if(deviceBase){
  const key=Object.keys(columns).find(name=>{
   const field=columns[name];
   return field.kind==='output'&&field.name==='device_id';
  });
  const index=keys.findIndex(name=>{
   const field=columns[name];
   return field.kind==='output'&&field.name==='name';
  });
  if(key&&index>=0)return {index,key};
  return;
 }
 const data=branch.nodes[branch.root]?.dataset;
 if(!data||data.identityKeys?.length!==1)return;
 const names=new Map([
  ['ic::NETWORK_DEVICE','device_name'],['ic::STORAGE_DEVICE','name'],['ic::SERVER_DEVICE','name'],
  ['ic::FC_SWITCH','name'],['ic::PON_OLT','pon_olt_name'],['ic::PON_ONU','pon_onu_name'],
  ['ic::COLLABORATION_DEVICE','name']
 ]);
 const memberName=names.get(data.symbol);
 if(!memberName)return;
 const direct=(name:string,symbol:string)=>{
  const field=columns[name];
  return field.kind==='member'&&field.node===branch.root&&field.member.symbol===symbol;
 };
 const key=Object.keys(columns).find(name=>direct(name,data.members[data.identityKeys![0]].symbol));
 const index=keys.findIndex(name=>direct(name,memberName));
 if(key&&index>=0)return {index,key};
}
