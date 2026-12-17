import {ENABLE_KNOWLEDGE_SEARCH} from '@local/dari-model';
import {operatorGroups} from './help-entries.ts';
import {figureEntries} from './figure-entries.ts';
import workflow from './help/workflow.md';
import guide from './help/dari.md';
import rules from './help/rules.md';
import search from './help/search.md';
import binding from './help/let.md';
import alias from './help/as.md';
import query from './help/query-remote.md';
import components from './help/figures-components.md';
import formats from './help/figures-formats.md';
import delivery from './help/delivery.md';
import faqComparePeriods from './help/faq/compare-periods.md';
import faqDeduplicate from './help/faq/deduplicate.md';
import faqFilterByAggregate from './help/faq/filter-by-aggregate.md';
import faqGroupByEntity from './help/faq/group-by-entity.md';
import faqIntermediateQuery from './help/faq/intermediate-query.md';
import faqJoinAfterProject from './help/faq/join-after-project.md';
import faqKeepZero from './help/faq/keep-zero.md';
import faqLatestPerEntity from './help/faq/latest-per-entity.md';
import faqMultiSeries from './help/faq/multi-series.md';
import faqNullPredicate from './help/faq/null-predicate.md';
import faqPeriodPosition from './help/faq/period-position.md';
import faqRankThenQuery from './help/faq/rank-then-query.md';
import faqTimeRange from './help/faq/time-range.md';

export interface Manual {
  id: string;
  title: string;
  body: string;
}

const syntax = {
  'syntax::let': binding,
  'syntax::as!': alias,
  'syntax::query_remote!': query,
  'syntax::tree!': delivery,
  'syntax::spec': components,
  'syntax::formats': formats,
};

const questions = {
  'faq::COMPARE_PERIODS': faqComparePeriods,
  'faq::DEDUPLICATE': faqDeduplicate,
  'faq::FILTER_BY_AGGREGATE': faqFilterByAggregate,
  'faq::GROUP_BY_ENTITY': faqGroupByEntity,
  'faq::INTERMEDIATE_QUERY': faqIntermediateQuery,
  'faq::JOIN_AFTER_PROJECT': faqJoinAfterProject,
  'faq::KEEP_ZERO': faqKeepZero,
  'faq::LATEST_PER_ENTITY': faqLatestPerEntity,
  'faq::MULTI_SERIES': faqMultiSeries,
  'faq::NULL_PREDICATE': faqNullPredicate,
  'faq::PERIOD_POSITION': faqPeriodPosition,
  'faq::RANK_THEN_QUERY': faqRankThenQuery,
  'faq::TIME_RANGE': faqTimeRange,
};

export function isManualId(id: string): boolean {
  return /^(?:(?:help|syntax|ops|figures|faq)::|help\/)/.test(id);
}

// Old conversations can still request a previous ID without publishing a second catalog.
const redirects = new Map([
  ['help::REMOTE_UNION', 'ops::from_union!'], ['help::UNIONSET', 'ops::from_union!'],
  ['help::DATASET', 'ops::from'], ['help::LET_BINDING', 'syntax::let'],
  ['help::REMOTE_GROUPING', 'ops::group_by'], ['help::REMOTE_IDENTITY', 'faq::GROUP_BY_ENTITY'],
  ['help::REMOTE_RELATIONS', 'ops::connect'], ['help::REMOTE_RESULTS', 'ops::project'],
  ['help::REMOTE_TIME', 'faq::COMPARE_PERIODS'], ['help::TIME', 'faq::TIME_RANGE'],
  ['help::TIME_DIMENSION', 'ops::time_bucket'], ['help::NULL_BOUNDS', 'syntax::query_remote!'],
  ['help::WORK_WITH_NONE', 'faq::NULL_PREDICATE'], ['help::DELIVERY', 'syntax::tree!'],
  ['help::FIGURES_COMPONENTS', 'syntax::spec'], ['help::FIGURES_FORMATS', 'syntax::formats'],
  ['help::FIGURES_SERIES', 'faq::MULTI_SERIES'], ['ops::as!', 'syntax::as!'],
  ['ops::context!', 'syntax::context!'],
]);

export function canonicalManualId(id: string): string {
  if (id.startsWith('help/operators/')) id = 'ops::' + id.slice('help/operators/'.length);
  if (/^help\/figures\/[A-Z]/.test(id)) return 'figures::' + id.slice('help/figures/'.length);
  if (/^help\/[a-z]+(?:[/-][a-z]+)*$/.test(id)) {
    id = 'help::' + id.slice('help/'.length).toUpperCase().replace(/[/-]/g, '_');
  }
  return redirects.get(id) ?? id;
}

export function createManuals(): ReadonlyMap<string, Manual> {
  const manuals = new Map<string, Manual>();
  function add(id: string, title: string, body: string) {
    if (manuals.has(id)) throw new Error(`重复的手册条目 ${id}`);
    manuals.set(id, {id, title, body});
  }
  const files = {
    'help::RULES': rules,
    'help::WORK_METHODS': workflow,
    ...syntax,
    ...questions,
    ...(ENABLE_KNOWLEDGE_SEARCH ? {'help::SEARCH': search} : {}),
  };
  for (const [id, text] of Object.entries(files)) {
    const [heading, ...lines] = text.trim().split('\n');
    const body = lines.map(line => line.replace(/^(#{2,5})(?= )/, '$1#')).join('\n').trim();
    add(id, heading.trim().replace(/^# /, ''), body);
  }
  add('syntax::context!', '查询上下文', '`data ctx = context! { now: Context::Now, tz: Context::ClientTz };` 固定同次查询快照。字段名可自定，按需声明。Now 为 EpochMillis，ClientTz 为 TimeZone，缺失或无效时报错。');
  add('syntax::do', '标量表达式块', '`data end_at = do { let t = ctx.now; to_datetime_utc(t) };` 在块内按顺序绑定局部值，最后一个表达式给出结果。');
  const groups = Object.entries(operatorGroups).map(([title, entries]) => {
    for (const [name, body] of Object.entries(entries)) add('ops::' + name, name, body);
    return '- ' + title + ' · `ops::{' + Object.keys(entries).join(', ') + '}`';
  });
  add('help::OPERATORS', '算子清单', groups.join('\n'));
  for (const [name, body] of Object.entries(figureEntries)) add('figures::' + name, name, body);
  add('help::FIGURES', '图表清单', '`figures::{' + Object.keys(figureEntries).join(', ') + '}`');
  return manuals;
}

export function createSkillContent(manuals: ReadonlyMap<string, Manual>): string {
  const entries = [...manuals.values()];
  const syntaxNames = entries.filter(m => m.id.startsWith('syntax::')).map(m => m.id.slice(8));
  const faq = entries.filter(m => m.id.startsWith('faq::')).map(m => '- ' + m.title + ' `' + m.id + '`');
  return [workflow.trim(), guide.trim(), '# 单点参考',
    '用 `dari_kg_info({ids: ["ops::connect", "faq::KEEP_ZERO"]})` 点读，可与模型符号同查。花括号仅用于目录，调用时传完整 ID。',
    '`syntax::{' + syntaxNames.join(', ') + '}`',
    '## 算子清单', manuals.get('help::OPERATORS')!.body,
    '## 图表清单', manuals.get('help::FIGURES')!.body,
    '# 常见问题', faq.join('\n'), rules.trim(),
  ].join('\n\n');
}
