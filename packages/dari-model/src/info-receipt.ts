import {matchCount,referenceLines} from './reference-contracts.ts';
import type {GroupingDimension} from "../../dari-core/src/model.ts";
import {memberDirectory,memberRole,type DirectoryMember} from './member-directory.ts';
import {isDeepStrictEqual} from 'node:util';
import type {RenderBlock} from './host.ts';
import type {readPoints} from './point-knowledge.ts';

function dimensionLabel(dimension: GroupingDimension) {
  return (dimension.temporal?'time_dimension ':'dimension ')+dimension.name+' ['+dimension.keys.join(', ')+']';
}

function publicDeclaration(item:ReturnType<typeof readPoints>['items'][number], heading:string):string[]|undefined {
  const c=item.dari;
  if(!c || c.available===false)return;
  const facts=item.facts;
  const name=heading.split('::').at(-1)!;
  const singleLine=(value:string)=>value.replace(/[\r\n`]/g,' ').trim();
  const lines:string[]=[];
  if(item.kind==='Dataset')return lines;
  if(item.kind==='Dimension'||item.kind==='Measure'){
    const role=memberRole({kind:item.kind==='Measure'?'measure':'dimension',observation:c.observation});
    lines.push('# '+role+' '+name+': '+c.type);
    for(const dimension of c.dimensions??[])lines.push('# '+dimensionLabel(dimension));
    if(!c.dimensions?.length && (c.capabilities?.groupable??facts.groupable))lines.push('# dimension '+name+' ['+name+']');
    if(item.kind==='Dimension'){
      const capabilities=c.capabilities;
      for(const key of ['projectable','filterable']){
        if((capabilities?(key==='filterable'?capabilities.filters.length>0:capabilities[key]):facts[key])===true)lines.push('# @'+key);
      }
      const ops=capabilities?.filters??facts.ops??facts.filters;
      if(Array.isArray(ops)&&ops.length)lines.push('# filters = '+ops.map(String).map(singleLine).join(', '));
    }
    if(item.origin?.length)lines.push('# @origin('+item.origin.map((source:{symbol:string})=>singleLine(source.symbol)).join(', ')+')');
    if(c.capabilities?.orderable)lines.push('# @orderable');
    if(item.kind==='Measure'&&facts.computed){
      const {op,left,right}=facts.computed;
      const operator=op==='Add'?'+':op==='Sub'?'-':undefined;
      if(operator&&typeof left==='string'&&typeof right==='string')
        lines.push('# 计算口径 '+singleLine(left)+' '+operator+' '+singleLine(right));
      return lines;
    }
    for(const key of ['aggregate','statistic']){
      if(typeof facts[key]==='string')lines.push('# '+key+' = '+singleLine(facts[key]));
    }
  }else if(item.kind==='Type'&&c.cast){
    for(const dimension of c.cast.dimensions)lines.push('attribute '+dimension.name+': '+dimension.type_name);
    for(const measure of c.cast.measures)lines.push('measure '+measure.name+': '+measure.type_name);
    if(c.memberList){
      lines.push('AbstractDataset `'+c.type+'`');
      if(c.memberList.identityKeys?.length)lines.push('完整身份 `'+c.memberList.identityKeys.join(' + ')+'`，每个身份一行。');
      lines.push('全量成员清单 `'+c.memberList.symbol+'`');
      lines.push('全量查询 `from_union!('+c.type+', '+c.memberList.symbol+')`');
      lines.push('成员 '+c.memberList.members.map((member:string)=>'`'+member+'`').join('、'));
      const extra=c.cast.sources.filter((symbol:string)=>!c.memberList.members.includes(symbol));
      if(extra.length)lines.push('另可显式选择的实现 '+extra.map((id:string)=>'`'+id+'`').join('、'));
      for(const scope of c.memberList.scopes??[])lines.push('指定范围 `from_union!('+c.type+', '+scope+')`');
      if(c.memberList.traits?.length)lines.push('可组合的能力 '+c.memberList.traits.map((name:string)=>'`'+name+'`').join('、'));
      lines.push('公共关系覆盖见 `'+c.memberList.symbol+'`');
    }
  }else if(item.kind==='Type'&&c.variants?.length){
    const labels=new Map<string,string>();
    if(Array.isArray(facts.variants))for(const variant of facts.variants){
      const label=variant.names?.find((value:unknown)=>typeof value==='string'&&value!==variant.name);
      if(typeof variant.name==='string'&&label)labels.set(variant.name,singleLine(label));
    }
    for(const [variant,label] of Object.entries(c.variantLabels??{})){
      if(typeof label==='string'&&label)labels.set(variant,singleLine(label));
    }
    if(Object.keys(c.variantLabels??{}).length)lines.push('# 枚举注释为默认展示名');
    lines.push('type '+name+' = enum {');
    for(const symbol of c.variants){
      const variant=symbol.split('::').at(-1)!;
      lines.push('    '+variant+','+(labels.get(variant)?' # '+labels.get(variant):''));
    }
    lines.push('};');
  }else if(item.kind==='Type'){
    const representation=c.representation??(typeof facts.representation==='string'?facts.representation.replace(/^types\//,'').replace(/^Newtype\(([^()]+)\)$/,'$1'):undefined);
    if(representation&&/^[A-Za-z_][A-Za-z0-9_]*$/.test(representation)){
      lines.push('type '+name+' = struct('+representation+');');
    }else lines.push('# Value type '+name);
    const unit=(typeof facts.unit==='string'?facts.unit:facts.unit?.symbol)??c.presentation?.suffix;
    if(typeof unit==='string'&&unit)lines.push('# unit = '+singleLine(unit));
  }else if(item.kind==='Value'){
    lines.push('# '+name+': '+c.type);
  }else return;
  if(c.calculations?.length)lines.push('# 类型计算能力 '+c.calculations.map(singleLine).join(', '));
  if(item.kind==='Dimension'&&Array.isArray(facts.canonical_order)&&facts.canonical_order.length){
    lines.push('# 支持按模型定义的顺序排序');
  }
  return lines;
}

/** Preserve exact definitions, presenting only nonredundant public metadata. */
export function renderInfo(_args:unknown,value:{data:ReturnType<typeof readPoints> & {manuals?: {id:string; title:string; body:string}[]}}):RenderBlock[]{
  const sections:string[]=[];
  const datasets = new Map(value.data.items
    .filter(item => item.kind === 'Dataset' && item.dari?.dataset && item.dari.available !== false)
    .map(item => [item.id, item]));
  const addManual = (manual: {id:string; title:string; body:string}) =>
    sections.push(`## ${manual.title}

\`${manual.id}\`

${manual.body}`);
  const literal=(v:unknown)=>JSON.stringify(v);
  for(const item of value.data.items){
    const c=item.dari;
    const heading=(item.kind==='Dataset'?c?.dataset:undefined)??item.requestedSymbol??(c?.dataset&&c?.symbol?(c.rowType??c.dataset)+'::'+c.symbol:c?.symbol??c?.typeSymbol??c?.dataset??item.id);
    if(item.kind==='UnionTrait'){
      sections.push([`## ${heading} · Trait`,
        '类型约束 '+item.facts.rowTypes.map((type:string)=>'`'+type+' + '+heading+'`').join('、'),
        '实现成员 '+(item.facts.datasetSymbols??item.facts.datasets).map((id:string)=>'`'+id+'`').join('、'),
        '逐行投影 `count(d.'+item.facts.member+')`，无关联项时返回 0。',
        '`+ '+heading+'` 在 `from_union!` 中筛选实现成员，在 `union_all!` 中逐分支检查。`+ ?'+heading+'` 保留缺少能力的成员，其计数为空。'].join('\n'));
      continue;
    }
    if(item.kind==='UnionSet'||item.kind==='UnionSetRelation'){
      const relations=(item.facts.relations??[]).flatMap((relation:{
        symbol:string;peer:string;peerSymbol?:string;description?:string;coverage:{dataset:string;symbol?:string;status:string}[]
      })=>{
        const labels:Record<string,string>={mapped:'已建模',absent:'明确无此关系',unmodeled:'尚未建模'};
        return ['- `'+relation.symbol+'` → `'+(relation.peerSymbol??relation.peer)+'`'+(relation.description?' '+relation.description:''),
          ...Object.entries(labels).flatMap(([status,label])=>{
            const members=relation.coverage.filter(member=>member.status===status);
            return members.length?['  - '+label+' '+members.map(member=>'`'+(member.symbol??member.dataset)+'`').join('、')]:[];
          })];
      });
      if(item.kind==='UnionSetRelation'){
        const relation=item.facts.relations[0];
        const endpoint=relation.peerSymbol??relation.peer;
        sections.push([`## ${heading}`,'',
          '`'+item.facts.source+'` → `'+endpoint+'`。从集合执行 `connect(deny_none('+heading+')).as!(target)` 时，`target` 是 `'+endpoint+'`。',
          '从 `'+item.facts.source+'` 使用 `filter(exists('+heading+', 集合节点, 对端节点, 对端谓词))` 筛选。',
          ...(item.facts.relations[0]?.cardinality?.to?.startsWith('Many')?['每行可匹配多个对端。用存在性筛选保留当前粒度。']:['对端至多匹配一行时，可用 `connect(allow_none('+heading+')).as!(peer)` 保留集合行，并投影对端字段。']),
          item.facts.defaultScope
            ?'从 `'+endpoint+'` 反向用 `connect(deny_none('+heading+')).as!(peer)` 展开 `'+item.facts.defaultScope+'`，每个匹配产生一行。'
            :'从对端展开匹配的集合行用 `connect(deny_none('+heading+'), 集合节点, 对端节点)`，每个匹配产生一行。',
          ...relations].join('\n'));
        continue;
      }
      const constantsByMember:[string,string][][]=item.facts.datasets.map((id:string)=>item.facts.constants?.[id]??[]);
      const coverage=['成员数据集 '+constantsByMember.length+' 个'];
      for(const [name] of constantsByMember[0]??[]){
        const values=constantsByMember.map(fields=>fields.find(([field])=>field===name)?.[1]);
        if(values.every(value=>value!==undefined))coverage.push('`'+name+'` 有 '+new Set(values).size+' 个不同的成员常量值');
      }
      sections.push([`## ${heading} · UnionSet`,'',
        ...(item.facts.rowType?['`'+heading+' : UnionSet('+item.facts.rowType+')`','']:[]),
        item.facts.all
          ?'全量查询使用 `from_union!('+item.facts.rowType+', '+item.facts.all+')`。选成员时，第二个参数使用静态列表，例如 `['+(item.facts.datasetSymbols??item.facts.datasets).slice(0,2).join(', ')+']`。'
          :item.facts.attributes?`使用 \`from_union!(${item.facts.rowType}, ${heading})\` 查询成员。`:'使用成员数据集构造查询。',
        ...(item.facts.description?[item.facts.description]:[]),
        ...(item.facts.otherScopes??[]).map((scope:{id:string;description:string})=>'同类型其他范围 `'+scope.id+'` '+scope.description),
        ...(item.facts.referenceKeys?.length?['所属对象引用 `'+item.facts.referenceKeys.join(' + ')+'`，同一对象可对应多行。']:[]),
        ...(item.facts.subjectAttributes?.length?['`group_by(node)` 按主体分组后可直接投影 `'+item.facts.subjectAttributes.join('`、`')+'`。']:[]),
        ...(item.facts.subjectKeys?.length?['`top_per(node, …)` 按采样主体 `'+item.facts.subjectKeys.join(' + ')+'` 分区。']:[]),
        ...(item.facts.identityKeys?.length?['`group_by(node)` 按完整身份 `'+item.facts.identityKeys.join(' + ')+'` 归并。']:[]),
        ...(item.facts.traits??[]).map((t:{symbol:string;member:string;datasets:string[]})=>
          '`+ '+t.symbol+'` 支持 `count(d.'+t.member+')`，实现成员 '+t.datasets.map(id=>
            '`'+(item.facts.datasetSymbols?.[item.facts.datasets.indexOf(id)]??id)+'`').join('、')),
        coverage.join('，'),
        ...item.facts.datasets.map((id:string,index:number)=>{
          const symbol=item.facts.datasetSymbols?.[index]??id;
          const constants=(item.facts.constants?.[id]??[]) as [string,string][];
          return '- `'+symbol+'`'+(constants.length?' · '+constants.map(([name,value])=>'`'+name+' = '+value+'`').join('、'):'');
        }),
        ...Object.entries(item.facts.attributeSymbols??item.facts.attributes??{}).map(([name,members])=>
          '- `'+name+'` · '+((members as string[]).length===item.facts.datasets.length?'全部成员':(members as string[]).map(id=>'`'+id+'`').join('、'))),
        ...(relations.length?['','### 关系',...relations]:[])].join('\n'));
      continue;
    }
    if(item.kind==='Relation'&&c?.symbol&&c.from&&c.to){
      const paths: [string,string][]=item.facts.paths??[];
      sections.push([`## ${c.symbol}`,'',...(item.doc?.trim()?[item.doc.trim(),'']:[]),
        `- \`${c.from}\` → \`${c.to}\`，每条来源记录可匹配${matchCount(c.toCardinality)}目标记录`,
        `- 反向遍历时，每条目标记录可匹配${matchCount(c.fromCardinality)}来源记录`,
        ...(paths.length?['从来源节点使用 `connect(deny_none('+c.symbol+'), source, target)`，按目标分组后对来源完整单列键使用 `count_distinct`。',
          ...paths.map(([a,b])=>'- `'+a+'` → `'+b+'`')]:[])].join("\n"));
      continue;
    }
    const declaration=publicDeclaration(item,heading);
    if(declaration){
      const facts=item.facts;
      const description=item.doc?.trim()||facts.description||facts.doc;
      const label=description||item.names?.[0]||(item.kind==='Dataset'?'可查询数据集。':undefined);
      const details:string[]=[];
      for(const source of c.sources??[]){
        const value=source.absent?'None':source.constant??source.member??'模型派生';
        details.push('- `'+source.dataset+'` → `'+value+'`');
      }
      for(const entry of c.normalization??[]){
        details.push('- `'+entry.member+'` 已归一化 '+entry.count+' 个来源值，枚举比较覆盖全部已声明别名。');
      }
      for(const mapping of c.mappings??[]){
        details.push('- 对应 `'+mapping.member+'` 的 `'+mapping.value+'`');
      }
      let directory:string[]=[];
      for(const ref of item.references??[]){
        if(item.kind==='Dataset'||[ref.member,ref.discriminator,ref.resolved].includes(c.symbol))
          details.push(...referenceLines(ref));
      }
      if(facts.inheritedFrom)details.push('继承自 `'+facts.inheritedFrom+'`。');
      if(item.kind==='Dataset'){
        const parent=facts.virtualSubDataset;
        const datasetType=parent?.rowType?'Subset('+parent.rowType+')':c.rowType?'Dataset('+c.rowType+')':undefined;
        if(datasetType)details.push('`'+c.dataset+' : '+datasetType+'`');
        const predicateText=({member,equals}:{member:string;equals:string})=>'`'+member+' == '+equals+'`';
        if(parent)details.push('- Subset 的父数据集为 `'+(parent.parentSymbol??parent.parent)+'`，筛选条件为 '+predicateText(parent.predicate));
        const children: {dataset:string;datasetSymbol?:string;predicate:{member:string;equals:string}}[]=facts.virtualSubDatasets??[];
        if(children.length>1){
          const disjoint=children.every(child=>child.predicate.member===children[0].predicate.member)&&
            new Set(children.map(child=>child.predicate.equals)).size===children.length;
          details.push('- 子集覆盖关系'+(disjoint?'为互斥，':'未证明互斥，')+'未证明穷尽父集。完整范围用 `'+c.dataset+'`。');
        }
        for(const child of children){
          const subset=datasets.get(child.dataset)?.facts.virtualSubDataset;
          const predicateShown=subset?.parent===item.id && isDeepStrictEqual(subset.predicate,child.predicate);
          details.push('- Subset 子集 `'+(child.datasetSymbol??child.dataset)+'`'+
            (predicateShown?'':'，筛选条件为 '+predicateText(child.predicate)));
        }
        if(facts.abstractDatasets?.length)details.push('- 所属抽象类型 '+facts.abstractDatasets.map((id:string)=>'`'+id+'`').join('、'));
        if(facts.implements?.length)details.push('- 实现 Trait '+facts.implements.map((id:string)=>'`'+id+'`').join('、'));
        if(facts.extension)details.push('- Extension 按完整身份一对一补充 '+facts.extension.fields.map((name:string)=>'`'+name+'`').join('、'));
        if(facts.abstractDatasetUnions?.length)
          details.push('- 所属 UnionSet '+facts.abstractDatasetUnions.map((id:string)=>'`'+id+'`').join('、'));
        for(const edge of facts.incomingUnionRelations??[]){
          details.push('- `'+edge.source+'` → `'+edge.symbol+'` → 当前数据集。'+edge.description);
        }

        for(const path of facts.relationPaths??[]){
          details.push('- 组合关系 `'+path.symbol+'`。'+path.description+' 可用 info 查看来源去重条件。');
        }
        if(facts.kind==='Event')details.push('每行是一条事件记录。');
        const grainKeys:readonly string[] = c.grainKeys??[];
        const identityKeys:readonly string[] = c.identityKeys??[];
        const keyList=(keys:readonly string[])=>keys.map(key=>'`'+key+'`').join(' + ');
        if(grainKeys.length)details.push('源记录唯一键为 '+keyList(grainKeys)+'。');
        if(identityKeys.length)details.push('按节点身份分组 `group_by(node)` 使用'+
          (isDeepStrictEqual(grainKeys,identityKeys)?'源记录唯一键':keyList(identityKeys))+'。');
        if(facts.clock&&facts.kind==='Event')details.push('时间口径为事件发生时间。');
        const dimensions:readonly GroupingDimension[] = c.dimensions??[];
        if(dimensions.some(d=>d.temporal))details.push('时间粒度与周期位置见 `ops::time_bucket`。');
        if(dimensions.length){
          details.push('', '### 分组维度', '');
          for(const dimension of dimensions){
            const [identity,domain]=[dimension.lookup_identity,dimension.lookup_domain];
            const policy=dimension.keys.length>1&&dimension.nullable_keys.length
              ? '，`group_by(deny_none({'+dimension.keys.map(key=>key+': node.'+key).join(', ')+'}))` 排空，保留空组换用 `allow_none`'
              :dimension.nullable_keys.length?'，可空':'';
            details.push('- `'+dimensionLabel(dimension)+'`'+policy+
              (dimension.description?'。'+dimension.description:'')+
              (identity&&domain?' 排除空值并保留完整键后，可用 `lookup_identity(rows.'+identity+', rows.'+domain+', "label")` 补实体名称。':''));
          }
        }

        const members: DirectoryMember[] = c.members??[];
        const parentCard=parent&&datasets.get(parent.parent);
        const parentMembers: DirectoryMember[] = parentCard?.dari.members??[];
        const parentBySymbol=new Map(parentMembers.map(member=>[member.symbol,member]));
        const differences=members.filter(member=>!isDeepStrictEqual(parentBySymbol.get(member.symbol),member));
        const sharedCount=members.length-differences.length;
        if(sharedCount){
          const memberSymbols=new Set(members.map(member=>member.symbol));
          const absent=parentMembers.filter(member=>!memberSymbols.has(member.symbol)).map(member=>'`'+member.symbol+'`');
          details.push('- '+sharedCount+' 个同名同契约成员见父数据集 `'+parentCard.dari.dataset+'`，引用时使用当前数据集的行类型。');
          if(absent.length)details.push('- 父数据集独有成员 '+absent.join('、'));
        }
        for(const alignment of c.alignments??[]){
          const mappings=alignment.fields.map(([target,source]:[string,string])=>'`'+source+'` → `'+target+'`');
          details.push('- 本集字段 → `'+alignment.target+'` 联合字段　'+mappings.join('、'));
        }
        if(c.directRelations?.length){
          details.push('', '### 子集直接关系', '');
          for(const r of c.directRelations)
            details.push('- `'+r.symbol+'` · `'+r.from+'` ('+r.fromCardinality+') → `'+r.to+'` ('+r.toCardinality+')');
        }
        if(c.inheritedRelations?.length){
          details.push('', '### 继承的关系', '');
          for(const relation of c.inheritedRelations)
            details.push('- `'+relation.symbol+'` · `'+relation.from+'` → `'+relation.to+'`');
        }
        directory=memberDirectory(c.rowType??c.dataset,differences,3);
      }
      if(item.kind==='Measure' && facts.sampling && facts.aggregate==='Avg' && item.origin?.length===1 && item.origin[0].kind==='dimension'){
        details.push('按实际采样时刻绘图时，投影逐点观测成员 `'+item.origin[0].symbol+'` 与采样时间。');
      }
      if(item.kind==='Measure'&&!description&&!facts.computed&&facts.aggregate==='Count'){
        const predicate=facts.predicate;
        if(!predicate)details.push('统计查询范围内的记录数。');
        else details.push('统计符合模型预设条件的记录数。');
      }
      if(item.kind==='Type'&&c.representation&&c.typeSymbol){
        details.push('底层类型 `'+c.representation+'`。用 `'+c.typeSymbol+'(value)` 构造常量，value 须为该类型的值。');
      }
      const body=item.kind==='Type'&&declaration.some(line=>line.startsWith('type '))
        ?['```telora',...declaration,'```']
        :declaration.map(line=>'- '+line.replace(/^# /,''));
      sections.push([`## ${heading}`,...(label?['',String(label)]:[]),...(details.length?['',...details]:[]),
        ...(body.length?['',...body]:[]),
        ...(directory.length?['',...directory]:[])].join('\n'));
      continue;
    }
    const lines=[`## ${heading}`,'',`- kind: ${item.kind}`];
    const query=['dataset','entity','relation','field','dimension','measure','role'].filter(k=>Object.hasOwn(item,k));
    if(query.length)lines.push('- query: '+query.map(k=>`${k}=${literal(item[k])}`).join(', '));
    if(item.names?.length)lines.push('- names: '+literal(item.names));
    if(item.doc?.trim())lines.push('',item.doc);
    const facts={...item.facts};
    if(c && c.available!==false){
      for(const key of ['wire','wires','canonical_values','canonical_aliases'])delete facts[key];
      if(c?.type)delete facts.type;
      if(c?.variants?.length&&item.kind==='Type'){
        for(const key of ['variants','representation','arguments','field_types'])delete facts[key];
      }
    }
    // Suppress aliases only when the complete values agree; conflicts remain visible.
    for(const [alias,primary] of [['filters','ops'],['order','canonical_order']])
      if(Object.hasOwn(facts,alias)&&Object.hasOwn(facts,primary)&&isDeepStrictEqual(facts[alias],facts[primary]))delete facts[alias];
    for(const [key,v] of Object.entries(facts)){
      if(v===null||v===undefined||((key==='doc'||key==='description')&&v===''))continue;
      // Nested nulls, empty containers and literal values may affect expressions.
      if(typeof v==='object'&&!Array.isArray(v)||Array.isArray(v)&&v.some(x=>x!==null&&typeof x==='object')){
        const json=JSON.stringify(v),fence='`'.repeat(Math.max(3,...[...json.matchAll(/`+/g)].map(m=>m[0].length+1)));
        lines.push('',`### ${key}`,'',fence+'json',json,fence);
      }else lines.push(`- ${key}: ${literal(v)}`);
    }
    if(item.dari){
      lines.push('', '### .dari', '');

      if(c.available===false)lines.push('此知识点没有公开的 .dari 源码契约');
      else {
        if(c.dataset)lines.push('- dataset: `'+c.dataset+'`');
        if(c.symbol)lines.push('- symbol: `'+c.symbol+'`');
        if(c.type)lines.push('- type: `'+c.type+'`');
        for(const d of c.datasets??[])lines.push('- dataset: `'+d.symbol+'`');
        for(const m of c.members??[])lines.push('- '+m.kind+' `'+m.symbol+'`: `'+m.type+'`');
        for(const r of c.relations??(c.kind==='relation'?[c]:[]))lines.push('- relation `'+r.symbol+'`: '+r.from+' ('+r.fromCardinality+') → '+r.to+' ('+r.toCardinality+')');
      }
    }
    sections.push(lines.join('\n'));
  }
  for(const manual of value.data.manuals??[])addManual(manual);
  for(const error of value.data.errors??[])sections.push(`## ${error.id}\n\n读取失败：${error.error}`);
  return [{type:'text',text:sections.join('\n\n')}];
}
