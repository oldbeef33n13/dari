import {Fault,type Node} from './syntax.ts';
import type {AbstractDatasetUnion} from './model.ts';

type Member=NonNullable<AbstractDatasetUnion['members']>[number];

export function validateTraits(base:Node,scopes:AbstractDatasetUnion[]){
 const seen=new Set([base.path[0]]);
 for(const trait of base.traits??[]){
  const name=trait.path[0];
  if(seen.has(name))throw new Fault('Duplicate union constraint '+name,trait.at,{end:trait.end});
  seen.add(name);
  if(!scopes.some(scope=>scope.members?.some(member=>implementsTrait(member,trait))))
   throw new Fault(base.path[0]+' 未发布能力 '+name,trait.at,{code:'union-trait',end:trait.end});
 }
}

function implementsTrait(member:Member|undefined,trait:Node){
 return member?.traits?.some(([name])=>name===trait.path[0]);
}

export function selectMembers(members:Member[],traits:Node[],scope:Node){
 const required=traits.filter(term=>!term.optional);
 const matches=members.filter(member=>required.every(term=>implementsTrait(member,term)));
 if(!matches.length)throw new Fault((scope.k==='array'?'候选列表':scope.path[0])+' 中没有成员同时实现 '+required.map(t=>t.path[0]).join('、'),
  scope.at,{code:'union-trait',end:scope.end});
 return matches;
}

export function requireTraits(traits:Node[],member:Member|undefined,symbol:string,location:Node){
 const missing=traits.filter(term=>!term.optional&&!implementsTrait(member,term));
 if(missing.length)throw new Fault(symbol+' 未实现 '+missing.map(term=>term.path[0]).join('、'),location.at,
  {code:'union-trait',end:location.end});
}

export function collectionCount(value:Node,owner:string,traits:Node[],members:Member[]):Node|undefined {
 if(value.k!=='call'||value.name!=='count'||value.args.length!==1)return;
 const input=value.args[0];
 if(input.k!=='ref'||input.path.length!==2||input.path[0]!==owner)return;
 const member=input.path[1];
 const declaration=members.flatMap(m=>m.traits??[]).find(([,field])=>field===member);
 if(!declaration)return;
 if(!traits.some(term=>term.path[0]===declaration[0]))
  throw new Fault(member+' 需要显式声明 '+declaration[0],input.at,{end:input.end});
 return {k:'collection_count',member,at:value.at,end:value.end};
}
