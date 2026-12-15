import type {Recipe} from './relational-composition.ts';

type Unit='percent'|'count'|'text'|`unit:${string}`;
type Metric={port:string;unit:Exclude<Unit,'text'>;factor?:number;label:string};
type Attribute={values?:string[];table:string;column:string;label:string};
export type ExpressionFields={metrics:Record<string,Metric>;attributes?:Record<string,Attribute>};
type Field={values?:string[];port:string;column:string;label:string;unit:Unit;factor:number;keys:string[]};
export type ExpressionScope={current?:{table:string;population:string};group:string[];subject:string;fields:Record<string,Field>};
type Comparison='gt'|'gte'|'lt'|'lte'|'eq'|'ne';
export type Condition={all:Condition[]}|{any:Condition[]}|{not:Condition}|{known:string}|
  {field:string;op:Comparison;value:number|string;unit:Unit}|{field:string;op:Comparison;other:string};
export type Expression={population:string[];where?:Condition;match:Condition};

const ops={gt:'>',gte:'>=',lt:'<',lte:'<=',eq:'=',ne:'<>'};
function assert(ok:unknown,code:string):asserts ok {if(!ok)throw Error(code)}
function record(value:unknown):asserts value is Record<string,unknown>{
  assert(value&&typeof value==='object'&&Object.getPrototypeOf(value)===Object.prototype,'INVALID_EXPRESSION');
}
function exact(obj:object,...fields:string[]){
  assert(Object.keys(obj).length===fields.length&&fields.every(f=>Object.hasOwn(obj,f)),'INVALID_EXPRESSION');
}
export function describeExpressions(scope:ExpressionScope){
  return {...(scope.current&&{currentPopulation:scope.current.population}),group:scope.group,subject:scope.subject,fields:Object.fromEntries(
    Object.entries(scope.fields).map(([name,{label,unit,values}])=>[name,{label,unit,...(values&&{values}),population:unit!=='text'}])),
    comparison:Object.keys(ops),logic:['all','any','not','known'],unknown:'three-valued'};
}

// Only the installed scope maps public names to columns. The input can never
// select a table, inject an identifier, or override a host binding.
export function compileExpression(scope:ExpressionScope,input:unknown,target='expression'){
  assert(/^[a-z][a-z0-9_]{0,63}$/.test(target),'INVALID_IDENTIFIER');
  const prefix=target==='expression'?'expr':'named_'+target+'_expr';
  const basePort=prefix+'_base',valuesPort=prefix+'_values',testsPort=prefix+'_tests',membersPort=prefix+'_members';
  record(input);
  const filtered=Object.hasOwn(input,'where');
  exact(input,'population','match',...(filtered?['where']:[]));
  const {fields,subject,group}=scope;
  const keys=[...group,subject],grain=keys.join(',');
  const names=new Set<string>();
  function lookup(name:unknown):Field{
    assert(typeof name==='string'&&Object.hasOwn(fields,name),'UNKNOWN_FIELD');
    names.add(name);
    return fields[name];
  }
  const base=input.population;
  assert(Array.isArray(base)&&base.length>0&&base.length<=16&&new Set(base).size===base.length,'INVALID_POPULATION');
  const current=scope.current;
  if(current)assert(base.length===1&&base[0]===current.population,'INVALID_POPULATION');
  const ports=new Set(current?[current.table]:base.map(name=>{
    const f=lookup(name);
    assert(f.unit!=='text','INVALID_POPULATION');
    return f.port;
  }));
  const bindings:Record<string,string|number>={};
  const leaves=new Map<string,{condition:object;sql:string;alias:string}>();
  let budget=96;
  function predicate(value:unknown,depth=0):string{
    assert(--budget>=0&&depth<=12,'EXPRESSION_LIMIT');
    record(value);
    for(const key of ['all','any'] as const)if(Object.hasOwn(value,key)){
      exact(value,key);
      const list=value[key];
      assert(Array.isArray(list)&&list.length>=2&&list.length<=32,'INVALID_LOGIC');
      return '('+Array.from(list,v=>predicate(v,depth+1)).join(key==='all'?' and ':' or ')+')';
    }
    if(Object.hasOwn(value,'not')){
      exact(value,'not');
      return '(not '+predicate(value.not,depth+1)+')';
    }
    let sql:string;
    if(Object.hasOwn(value,'known')){
      exact(value,'known');
      lookup(value.known);
      sql='('+value.known+' is not null)';
    }else{
      const other=Object.hasOwn(value,'other');
      exact(value,'field','op',...(other?['other']:['value','unit']));
      const f=lookup(value.field);
      assert(typeof value.op==='string'&&Object.hasOwn(ops,value.op),'INVALID_OPERATOR');
      if(f.unit==='text')assert(value.op==='eq'||value.op==='ne','INVALID_OPERATOR');
      const op=ops[value.op as Comparison];
      if(other){
        assert(lookup(value.other).unit===f.unit,'UNIT_MISMATCH');
        sql='('+value.field+op+value.other+')';
      }else{
        assert(value.unit===f.unit,'UNIT_MISMATCH');
        const literal=value.value;
        if(f.unit==='text')assert(typeof literal==='string'&&literal.length<=128&&!literal.includes('\0')&&(!f.values||f.values.includes(literal)),'INVALID_LITERAL');
        else assert(typeof literal==='number'&&Number.isFinite(literal)&&
          (f.unit!=='count'||Number.isSafeInteger(literal)),'INVALID_LITERAL');
        const parameter=prefix+leaves.size;
        sql='('+value.field+op+'$'+parameter+')';
        const key=JSON.stringify([value.field,value.op,literal]);
        const prior=leaves.get(key);
        if(prior)return prior.alias;
        bindings[parameter]=literal as string|number;
        const alias='test_'+leaves.size;
        leaves.set(key,{alias,sql,condition:value});
        return alias;
      }
    }
    const prior=leaves.get(sql);
    if(prior)return prior.alias;
    const alias='test_'+leaves.size;
    leaves.set(sql,{alias,sql,condition:value});
    return alias;
  }
  const where=filtered?predicate(input.where):'1';
  const match=predicate(input.match);
  const recipes:Record<string,Recipe>={};
  const lineage:Record<string,unknown>={};
  function add(name:string,operator:string,sql:string,inputs:string[],output=keys){
    recipes[name]={sql};
    lineage[name]={operator,inputs,keys:output};
  }
  const assigned=current?' where '+keys.map(k=>k+' is not null').join(' and '):'';
  add(basePort,current?'AssignedPopulation':'UnionPopulation',[...ports].map(p=>'select '+grain+' from @'+p+assigned).join(' union '),[...ports]);
  const joins=new Map<string,string>(),values:string[]=[];
  for(const name of names){
    const f=fields[name];
    if(!joins.has(f.port))joins.set(f.port,'v'+joins.size);
    const col=joins.get(f.port)+'.'+f.column;
    const scaled=f.factor===1?col:'('+col+'*'+f.factor+')';
    // Avoid classifying 1.1 × 100 as strictly above 110%.
    values.push((f.unit==='percent'?'round('+scaled+',12)':scaled)+' as '+name);
  }
  const links=[...joins].map(([port,alias])=>{
    const f=Object.values(fields).find(x=>x.port===port)!;
    return ' left join @'+port+' '+alias+' on '+f.keys.map(k=>'b.'+k+'='+alias+'.'+k).join(' and ');
  });
  add(valuesPort,'AlignEvidence','select b.*,'+values.join(',')+' from @'+basePort+' b'+links.join(''),[basePort,...joins.keys()]);
  add(testsPort,'Compare','select *,'+[...leaves.values()].map(l=>l.sql+' as '+l.alias).join(',')+
    ' from @'+valuesPort,[valuesPort]);
  add(membersPort,'ThreeValuedFilter','select *,'+match+' as hit from @'+testsPort+' where '+where,[testsPort]);
  const hits='sum(hit is true)';
  add(target,'PopulationShare','select '+group.join(',')+',count(*) total,'+hits+' hits,sum(hit is null) unknown,1.0*'+hits+
    '/count(*) share from @'+membersPort+' group by '+group.join(','),[membersPort],group);
  recipes[target].population={port:membersPort,keys:group,subject};
  const tests=Object.fromEntries([...leaves.values()].map(x=>[x.alias,x.condition]));
  return {recipes,lineage,bindings,membersPort,basePort,description:{expression:structuredClone(input),tests,units:Object.fromEntries(
    [...names].map(n=>[n,fields[n].unit]))}};
}
