import {compileConstraint,type Expression} from './count-constraints.ts';
import type {Population,Vocabulary} from './inventory.ts';
import type {Decision} from './native-route.ts';
import type {ToolExec} from './host.ts';

// Internal IR after semantic validation and user choices. No source fragments,
// capability handles or model-supplied functions cross this boundary.
export interface CountPlan {
  operation:'count';
  subjects:string[];
  layout:'single'|'separate';
  scope?:{kind:string;name:string};
  condition?:string;
  where?:Expression;
  precedence?:'and'|'or';
}

// Only disclose the schema of the current plan. Literal values and scope
// names have to be independently copied from the user's original message.
export function describeCount(plan:CountPlan){
  return JSON.stringify({
    subjects:plan.subjects,
    scope:plan.scope&&{kind:plan.scope.kind},
    filters:plan.where?.terms.map(({field,op})=>({field,op})),
    logic:plan.where?.joins[0]
  });
}

// Lower each branch against its own trusted N binding. Nothing can execute
// until every branch, identity and required authorization has been bound.
export function generateCount(plan:CountPlan,populations:Record<string,Population>,v:Vocabulary):
    Extract<Decision,{kind:'query'}>|undefined{
  const {subjects:ids,scope:ref,where:expr,condition,precedence}=plan;
  const multi=ids.length>1,id=ids[0];
  if(ref&&(!ref.kind||!ref.name)||expr&&(
    expr.joins.some(op=>op!=='and'&&op!=='or')||
    expr.ambiguous!==(new Set(expr.joins).size>1)||
    expr.terms.some(t=>typeof t.value==='number'&&!Number.isSafeInteger(t.value))))return;
  if(plan.operation!=='count'||!id||ids.length>6||new Set(ids).size!==ids.length||
     plan.layout!==(multi?'separate':'single')||multi&&condition||
     expr&&(expr.terms.length>8||expr.ambiguous&&!precedence))return;
  const branches:import('./semantic-proof.ts').BranchIntent[]=[];
  const blocks:string[]=[],answers:string[]=[];
  const checks:((exec:ToolExec)=>Promise<void>)[]=[];
  for(const [index,key] of ids.entries()){
    if(!Object.hasOwn(populations,key)||!Object.hasOwn(v.nouns,key))return;
    const branch=populations[key];
    if(ref&&!Object.hasOwn(branch.scopes??{},ref.kind))return;
    const scope=ref?branch.scopes![ref.kind](ref.name):undefined;
    if(ref&&!scope)return;
    if(scope)checks.push(scope.authorize);
    if(condition&&!Object.hasOwn(branch.conditions??{},condition))return;
    const filter=condition?branch.conditions![condition]:undefined;
    if(condition&&!filter)throw Error('UNSUPPORTED_CONDITION');
    const constraint=expr&&compileConstraint(expr,branch.fields,precedence);
    if(expr&&!constraint)return;
    const filters=[filter,constraint,scope?.predicate].filter(Boolean).map(f=>' |> filter('+f+')').join('');
    branches.push({source:branch.publicCount?.source,distinct:!!branch.identity,
      filters:Number(!!filter)+Number(!!expr)+Number(!!scope),
      comparison:expr?{expression:expr,index:filter?1:0,columns:expr.terms.map(t=>branch.fields![t.field].column)}:undefined});
    const unit=JSON.stringify(' '+v.nouns[key].unit);
    const label=multi?JSON.stringify(v.nouns[key].labels[0]+' ')+', ':'';
    blocks.push(`data aggregate${index} = query_remote! {
  let d = ${branch.from};
  ${scope?.expression??''}
  let rows = d${filters};
  ${branch.identity?'let g = rows |> group_by(d); let members = g |> project('+branch.identity+');':'let members = rows;'}
  let grouped = members |> group_by({});
  grouped |> project({n: count()}) |> into_opt()
};
data total${index} = map_opt(aggregate${index}, $.n);`);
    answers.push(`if is_some(total${index}) [p [${label}UseValue(ref = total${index}), ${unit}]] else [p [${label}"0", ${unit}]]`);
  }
  const source=blocks.join('\n')+'\nanswer tree! { Answer ['+answers.join(',\n')+'] };';
  const capability=[...ids,'count',condition,ref?.kind,expr&&'filtered'].filter(Boolean).join('/');
  return {kind:'query',semantic:plan,contract:{reference:source,branches,unit:multi?undefined:v.nouns[id].unit,label:multi?undefined:v.nouns[id].labels[0]},capability,source,authorize:checks.length?async exec=>{
    for(const check of checks)await check(exec);
  }:undefined};
}
