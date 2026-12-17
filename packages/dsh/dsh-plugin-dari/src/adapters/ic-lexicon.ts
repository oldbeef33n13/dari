import type {Vocabulary} from '@local/dari-model';

// X contains reusable lexical categories. Business identities, filters and
// physical expressions belong to the adapter, never to a language entry.
export const vocabulary:Vocabulary={
  nouns:{
    site:{labels:['站点'],unit:'个'},
    tenant:{labels:['租户'],unit:'个'},
    network:{labels:['网络设备'],unit:'台'},
    server:{labels:['服务器'],unit:'台'},
    all:{labels:['五域设备','六域设备','六类设备'],unit:'台'},
    unspecified:{labels:['设备'],unit:'台'},
  },
  framing:/^任务 [A-Z]\d+-\d+：/,
  operators:['总数','数量','总量'],
  questions:['多少'],
  verbs:['数数','数一下','数一数'],
  restrictions:['只算','仅算','仅限','只统计','只看','仅'],
  quantifiers:['几'],
  classifiers:{台:['个']},
  modifiers:[
    '请','请问','麻烦','帮忙','帮我','能','能否','想知道','想问','给我','给个','告诉我','直接',
    '统计','查看','查','查询','看','看下','看看','一下','查查','汇总','算一下','算算',
    '平台','平台上','建','了解','我想','想','知道','系统','IC','台账','在册','登记','记录','当前','现在','目前','现有','现阶段',
    '总共','共','一共','总计','共有','有','是','为','存在',
    '里','中','内','的','了','下','在','按台账','按当前台账','吗','呢','呀','啊',
    '只返回数字和单位','只要数字和单位','不需要分析',
  ],
  connector:['和','与','以及','、'],
  separate:['分别','各自','各','分开'],
  combined:['合计','加起来','合并'],
  alternative:['还是','先确认'],
  clarification:{
    mode:{question:'每个主体分别统计，还是合并统计？',separate:'分别统计',combined:'合并统计'},
    precedence:{question:'条件中同时有且和或，请确认条件的分组顺序。',and:'先算且',or:'先算或'},
  },
  constraints:{
    fields:{name:['名称','名字'],vendor:['厂商','制造商'],duration:['服务时长原始值']},
    comparisons:{contains:['包含','含有','中含有','中包含'],excludes:['不包含','不含','中不含'],
      eq:['为','等于','是'],ne:['不等于'],gt:['大于','超过'],ge:['至少','大于等于','不低于'],
      lt:['小于','低于'],le:['不超过','小于等于','至多']},
    joins:{and:['且','并且','同时'],or:['或','或者']},
  },
  qualifiers:{all:['（含无源分光器）','(含无源分光器)']},
  predicates:{online:['在线'],alarm:['告警']},
  groups:{site:['按站点','各站点','每个站点']},
  requiresGroup:{site:['列出站点名称和数量','展示站点名称和数量']},
  requiresScope:{tenant:['名下','所属'],site:['这一个站点','这个站点','该站点','此站点']},
  references:{
    tenant:[/^([\p{Script=Han}A-Za-z0-9]{2,64}?有限公司)/u],
    site:[/^(?:位于|坐落于)([\p{Script=Han}A-Za-z0-9_-]{1,64}?)(?:站点)?的/u,
          /^“([\p{Script=Han}A-Za-z0-9_-]{1,64})”(?:这个)?站点/u,
          /^「([\p{Script=Han}A-Za-z0-9_-]{1,64})」(?:这个)?站点/u,
          /^([\p{Script=Han}A-Za-z0-9_-]{1,64}?)这个站点/u],
  },
  decisions:{
    unspecified:{question:'要统计哪类设备？全量范围含网络、服务器、存储、光接入和协作，旧称六域的 FC 交换机现归入存储。',options:{
      '六域设备（含无源分光器）':{population:'all'},'网络设备':{population:'network'},'其他设备范围':null}},
    'all/online':{question:'六域设备如何认定在线？',options:{
      '仅正常':{population:'all',condition:'normal'},'正常和告警':{population:'all',condition:'online'}}},
    'server/alarm':{question:'按哪种依据认定服务器存在告警？',options:{
      '台账当前状态为告警':null,'存在未清除的告警记录':null,'存在历史告警记录':null}},
  },
  manual(q){
    if(/(?:总部|分公司|指定站点|单个站点|某站点|仅限|排除|不含|只看)/.test(q)||
      /(?:总数|多少|几台|几个|数量|总量)/.test(q)&&!/(?:按|各|每个)站点/.test(q))
      return '分组能力无法证明这些范围条件，请加载 dari-work 保留原条件逐项核验，不能扩大为全部站点。';
  },
};

// Candidate evidence vocabulary. The direct route remains independent.
// A bare place name is accepted only with the exact site resolver in N.
const evidence:Vocabulary={
  ...vocabulary,
  attribution:["的"],
  modifiers:[...vocabulary.modifiers,'要','一查','一看','给','我','盘点','瞧瞧','配','配备','装','配置','这边',
    '算下来','总共有','报','字样','目前为止','能不能','劳驾','帮','看一眼','能帮忙','在内'],
  connector:[...vocabulary.connector!,'跟','及'],
  units:{个:['家','处']},
  operators:[...vocabulary.operators!,'台数','个数'],
  constraints:{
    ...vocabulary.constraints!,inheritField:true,
    fields:{...vocabulary.constraints!.fields,name:['名字','名称','名']},
    comparisons:{...vocabulary.constraints!.comparisons,
      contains:[...vocabulary.constraints!.comparisons.contains!,'里有','里带有','里含有','中带','里带','中有','含','带有'],
      excludes:[...vocabulary.constraints!.comparisons.excludes!,'里不含','里没有','不带']},
    joins:{...vocabulary.constraints!.joins,and:[...vocabulary.constraints!.joins.and!,'但','并']},
  },
};
// Linguistic evidence used for independent native draft verification.
// A relationship term binds an exact value. Do not consume negative,
// temporal or coordinated phrases as part of a free proper name.
const proofLanguage:Vocabulary={
  ...evidence,
  constraints:{
    ...evidence.constraints!,
    attributeValues:[{field:'vendor',op:'eq',
      pattern:/^(?:是|由)((?:(?!非|不|没|或|和|且|与|及|曾|近|去年|今天|昨天|的|仅|除|等|其他|所有|全部)[\p{L}\p{N}_-]){1,32}?)(?:生产|制造)/u}],
    comparisons:{...evidence.constraints!.comparisons,
      contains:[...evidence.constraints!.comparisons.contains!,'能搜到','搜到','可检索到']},
    literalLengths:Object.fromEntries(['一','两','三','四','五','六','七','八','九'].map((n,i)=>['这'+n+'个字',i+1])),
  }
};
export const assistance={
  proofLanguage,
  language:evidence,implicitScopes:['site'],
  signals:[...evidence.operators,...evidence.verbs!,...evidence.questions!,...evidence.quantifiers!,...evidence.alternative!]
};

export const aggregates:import('@local/dari-model').AggregateLanguage={
  operations:{
    avg:['均值','平均值','平均','求平均'],sum:['求和','总和','合计'],
    max:['最大值','最高值','最大'],min:['最小值','最低值','最小'],
    count_distinct:['去重数量','去重数','不同值个数'],group_count:['数量','总数','台数'],
  },
  fields:{duration:['服务时长原始值'],vendor:['厂商','制造商']},
  group:['按','按照'],direction:{asc:['升序','从小到大'],desc:['降序','从大到小']},
  rank:/^(?:前|Top\s*)([1-9]\d{0,2})(?:名|个)?/iu,
  split:{words:['分组','分别','各'],question:'要按哪个字段分组？',overall:'不分组'},
  modifiers:['排列','排序','取','列出','计算','求','显示','给出','看一下'],
  labels:{avg:'平均值',sum:'总和',max:'最大值',min:'最小值',count_distinct:'去重数',group_count:'数量'},
  order:{question:'排名要取数值最高还是最低的分组？',asc:'最低优先',desc:'最高优先',defaultDisplay:'desc'},
  choose:'请选择需要的统计方式。',empty:'无有效值',
  unsupported:'UNPROVEN 当前字段、范围、聚合或排名要求无法完整验证。请说明限制，口径不清先向用户确认。',
};
