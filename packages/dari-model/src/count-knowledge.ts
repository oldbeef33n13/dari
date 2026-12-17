import type {Population,Vocabulary} from './inventory.ts';

// Only a domain's explicit public projection can supply symbols. Never
// serialize an implementation expression, predicate, candidate or user value.
export function countKnowledge(text:string,v:Vocabulary,populations:Record<string,Population>){
  const labels=Object.entries(v.nouns).flatMap(([id,n])=>n.labels.map(label=>({id,label})))
    .sort((a,b)=>b.label.length-a.label.length);
  const ids:string[]=[];
  for(let i=0;i<text.length;){
    const term=labels.find(t=>t.label&&text.startsWith(t.label,i));
    if(!term){i++;continue;}
    if(!ids.includes(term.id))ids.push(term.id);
    i+=term.label.length;
  }
  if(ids.length!==1)return;
  const id=ids[0];
  if(!Object.hasOwn(populations,id)||v.decisions?.[id])return;
  for(const words of Object.values(v.predicates??{}))if(words.some(w=>text.includes(w)))return;
  const population=populations[id];
  const projection=population.publicCount;
  if(!projection||population.identity||projection.fields.length>12||
    !/^[A-Za-z_]\w*(?:::[A-Za-z_]\w*)+$/.test(projection.source)||
    population.from!=='from('+projection.source+')')return;
  const fields=[];
  for(const key of projection.fields){
    if(!population.fields||!Object.hasOwn(population.fields,key))return;
    const {column,type,allow}=population.fields[key];
    if(!/^[a-z][a-z0-9_]*$/.test(column)||!/^\w+$/.test(key))return;
    fields.push([key,column,type,allow]);
  }
  const catalog=JSON.stringify({subject:id,source:projection.source,fields});
  if(catalog.length>640)return;
  return [
    '按需知识，仅供原生分析稿查阅。候选未获证明，重新对照用户原文确认对象、条件、否定、时间和粒度。口径不清先询问。禁止按缺失约束的候选执行。',
    '公开目录 [语义键,成员,类型,支持比较]。单对象一行的来源可按行计数。'+catalog,
    '仅当原文完整对应单来源简单计数时直接用以下语法写 .dari 文件，替换全部占位符，保持声明、投影和答案结构。宿主在检查与提交时独立核验语义。无需重复加载技能或目录。其他情况加载 dari-work，按需查 dari_kg_info，保留所有要求。',
    '比较口径必须按原文。指定对象或属性值时用原文等值，不得自行猜测后缀或扩大范围。仅用户明确要求子串搜索时才用包含。无法确定先询问。',
    '文件首行直接写 data，不写 Markdown 或双斜线注释。记录口径时使用 DARI 注释语法。',
    'data agg = query_remote! { let d = from('+projection.source+'); let rows = d |> filter(deny_none(TEST)); let g = rows |> group_by({}); g |> project({n: count()}) |> into_opt() };',
    'data n = map_opt(agg, $.n);',
    'answer tree! { Answer [if is_some(n) [p [UseValue(ref = n), " 单位"]] else [p ["0 单位"]]] };',
    'TEST 等值用 d.member == "值"，明确子串检索才用 contains(d.member, "子串")。每个比较独立处理空值。不得推测唯一归属或丢掉关系。用注释记录口径。先 dari_check 并处理诊断，再 dari_submit 一次，不复述结果。'
  ].join('\n');
}
