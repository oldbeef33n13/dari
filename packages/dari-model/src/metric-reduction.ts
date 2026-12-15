import {proven,reductionSteps,searchReduction} from './composition-adapters.ts';
// Platform rules operate on typed grouping steps, never on dataset names.
export type Weight='sample'|'subject';
export type MeanStep={op:string;field:string;keys:string[]};
export type Statistic='mean'|'max';
export type Comparison='>'|'<';
export type Condition={statistic:Statistic;operator:Comparison};
export type Reduction=Statistic|'count'|'share';
export type Conditional=Condition&{result:'count'|'share'};
export function* conditionalTargets(){
  for(const result of ['count','share'] as const)
    for(const statistic of ['mean','max'] as const)
      for(const operator of ['>','<'] as const){
        const condition={statistic,operator};
        if(searchReduction({value:result,...condition},{mean:true,maximum:true,repeatMean:true}).status==='Proven')
          yield {result,...condition};
      }
}

export function planReduction(result:Reduction,weight:Weight,permissions:{mean:boolean;maximum:boolean;repeatMean:boolean},
    keys:string[],subject:string,condition?:Condition){
  const conditional=result==='count'||result==='share';
  if(conditional!==!!condition||result!=='mean'&&weight!=='sample')throw Error('统计条件与目标不匹配');
  const search=proven(searchReduction(conditional?{value:result,...condition}:
    {value:'reading',statistic:result,...(result==='mean'&&{weight})},permissions));
  return {path:reductionSteps(search,keys,subject),search};
}

export function deriveReduction(result:Reduction,weight:Weight,maximum:boolean,keys:string[],subject:string,condition?:Condition):MeanStep[]{
  return planReduction(result,weight,{mean:true,maximum,repeatMean:true},keys,subject,condition).path;
}

export function markedBy(operator:Comparison,value:number,threshold:number){
  if(operator==='>')return value>threshold;
  if(operator==='<')return value<threshold;
  throw Error('不支持的比较');
}

export function meanStages(steps:MeanStep[],labels:Record<string,string>,columns:Record<string,string|undefined>,value:string){
  let input='scoped';
  const stages=steps.filter(step=>step.op==='Mean'||step.op==='Max').map(({keys,op},i)=>{
    const group='keys'+i, output='stage'+i;
    if(keys.some(k=>!Object.hasOwn(labels,k)||(!i&&!columns[k])))throw Error('Unbound mean key');
    const by=keys.map(k=>labels[k]+': '+(i?input+'.'+labels[k]:columns[k]));
    const fields=keys.map(k=>labels[k]+': '+group+'.'+labels[k]);
    const stage=`    let ${group} = ${input} |> group_by({${by.join(', ')}});
    let ${output} = ${group} |> project({${fields.join(', ')}, reading: ${op==='Max'?'max':'avg'}(${value}), valid: count(${value})});`;
    input=output;
    value=output+'.reading';
    return stage;
  });
  if(!stages.length)throw Error('Missing mean proof');
  return {input,stages};
}

// Only operators from the proved path can appear in source text.
export function appendConditionalStages(path:MeanStep[],input:string,stages:string[],nominal:string,threshold:number){
  for(const {op} of path){
    if(op==='GreaterThan'||op==='LessThan'){
      const comparison=op==='GreaterThan'?'>':'<';
      stages.push(`    let flags = ${input} |> project({day:${input}.day,site:${input}.site,subject:${input}.subject,
      reading:${input}.reading,hit:(${input}.reading ${comparison} ${nominal}(${threshold})) |> unwrap_or(False)});`);
      input='flags';
    }else if(op==='CountIfValid'){
      stages.push(`    let grouped = ${input} |> group_by({day:${input}.day,site:${input}.site});`,
        `    let counts = grouped |> project({day:grouped.day,site:grouped.site,hits:count_if(${input}.hit),valid:count(${input}.reading)});`);
      input='counts';
    }else if(op==='Ratio'){
      stages.push(`    let final = ${input} |> project({day:${input}.day,site:${input}.site,hits:${input}.hits,valid:${input}.valid,reading:ratio(${input}.hits,${input}.valid)});`);
      input='final';
    }
  }
  return input;
}

export function verifyCounts(n:unknown,d:unknown){
  if(typeof n!=='number'||typeof d!=='number'||!Number.isSafeInteger(n)||!Number.isSafeInteger(d)||n<0||n>d)
    throw Error('命中数与有效主体数不一致');
}

export function verifyShare(n:unknown,d:unknown,rate:unknown){
  if(typeof n!=='number'||typeof d!=='number'||!Number.isSafeInteger(n)||!Number.isSafeInteger(d)||n<0||n>d||
      (d===0?rate!==null:typeof rate!=='number'||!Number.isFinite(rate)||Math.abs(rate-n/d)>1e-10))
    throw Error('占比与计数不一致');
}

export function verifyMean(parts:{reading:number;samples:number}[],weight:Weight,reading:number,valid:number){
  if(!['subject','sample'].includes(weight)||!Number.isFinite(reading)||!Number.isSafeInteger(valid)||valid<=0)
    throw Error('缺少均值或权重证据');
  let count=0,sum=0;
  for(const part of parts){
    if(!Number.isSafeInteger(part.samples)||part.samples<1||!Number.isFinite(part.reading))throw Error('无效贡献值');
    const n=weight==='sample'?part.samples:1;
    count+=n;
    sum+=part.reading*n;
  }
  if(!Number.isFinite(sum)||count!==valid||Math.abs(sum/count-reading)>1e-9*Math.max(1,Math.abs(reading)))
    throw Error('贡献者复算与均值不一致');
}
