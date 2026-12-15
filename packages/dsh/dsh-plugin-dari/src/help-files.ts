import {ENABLE_KNOWLEDGE_SEARCH} from '@local/dari-model';
import {figureEntries, operatorGroups} from './help-entries.ts';
import search from './help/search.md';
import workflow from './help/workflow.md';
import dari from './help/dari.md';
import rules from './help/rules.md';
import grouping from './help/remote-grouping.md';
import identity from './help/remote-identity.md';
import relations from './help/remote-relations.md';
import results from './help/remote-results.md';
import binding from './help/let-binding.md';
import workWithNone from './help/work-with-none.md';
import dataset from './help/dataset.md';
import unionSet from './help/union-set.md';
import remoteTime from './help/remote-time.md';
import time from './help/time.md';
import nullBounds from './help/dari-null-bounds.md';
import components from './help/figures-components.md';
import series from './help/figures-series.md';
import formats from './help/figures-formats.md';
import delivery from './help/delivery.md';

export interface Manual {
  id: string;
  title: string;
  body: string;
}

export function isManualId(id: string): boolean {
  return /^(help::|ops::|figures::|help\/)/.test(id);
}

export function canonicalManualId(id: string): string {
  if (id === 'help::REMOTE_UNION' || id === 'help/remote-union') return 'help::UNIONSET';
  if (id.startsWith('help/operators/')) return 'ops::' + id.slice('help/operators/'.length);
  if (/^help\/figures\/[A-Z]/.test(id)) return 'figures::' + id.slice('help/figures/'.length);
  if (/^help\/[a-z]+(?:[/-][a-z]+)*$/.test(id)) {
    return 'help::' + id.slice('help/'.length).toUpperCase().replace(/[/-]/g, '_');
  }
  return id;
}

export function createManuals(): ReadonlyMap<string, Manual> {
  const files = {
    'help::RULES': rules,
    'help::WORK_METHODS': workflow,
    'help::LET_BINDING': binding,
    'help::WORK_WITH_NONE': workWithNone,
    'help::DATASET': dataset,
    'help::UNIONSET': unionSet,
    'help::REMOTE_GROUPING': grouping,
    'help::REMOTE_IDENTITY': identity,
    'help::REMOTE_RELATIONS': relations,
    'help::REMOTE_RESULTS': results,
    'help::REMOTE_TIME': remoteTime,
    'help::TIME': time,
    'help::NULL_BOUNDS': nullBounds,
    'help::FIGURES_COMPONENTS': components,
    'help::FIGURES_SERIES': series,
    'help::FIGURES_FORMATS': formats,
    'help::DELIVERY': delivery,
    ...(ENABLE_KNOWLEDGE_SEARCH ? {'help::SEARCH': search} : {}),
  };
  const manuals = new Map(Object.entries(files).map(([id, text]) => {
    const [heading, ...lines] = text.trim().split('\n');
    const body = lines.map(line => line.replace(/^(#{2,5})(?= )/, '$1#')).join('\n').trim();
    return [id, {id, title: heading.replace(/^# /, ''), body}];
  }));
  const groups = operatorGroups;
  const operators = groups.map(({title, entries}) =>
    '- ' + title + ' · `ops::{' + entries.map(([name]) => name).join(', ') + '}`');
  manuals.set('help::OPERATORS', {
    id: 'help::OPERATORS', title: '算子清单',
    body: ['按名称点读 `ops::<算子名>`，例如 `ops::pivot`。', '', ...operators].join('\n'),
  });
  for (const group of groups) {
    for (const [name, body, chapter = group.chapter] of group.entries) {
      const id = 'ops::' + name;
      manuals.set(id, {id, title: name, body: body + '\n\n详见 `help::' + chapter + '`。'});
    }
  }
  manuals.set('help::FIGURES', {
    id: 'help::FIGURES', title: '图表清单',
    body: ['按组件名点读 `figures::<组件名>`，例如 `figures::LineChart`。', '',
      '`figures::{' + Object.keys(figureEntries).join(', ') + '}`'].join('\n'),
  });
  for (const [name, body] of Object.entries(figureEntries)) {
    const id = 'figures::' + name;
    manuals.set(id, {id, title: name, body: body + '\n\n详见 `help::FIGURES_COMPONENTS`。'});
  }
  return manuals;
}

export function createSkillContent(manuals: ReadonlyMap<string, Manual>): string {
  const catalog = [
    '## 按需查阅',
    '',
    '用 `dari_kg_info({ids: [...]})` 点读所需分册，可在同一次调用中加入模型符号。清单用花括号分组，调用时逐项传完整 ID。',
    '关系查询使用 `query_remote!`。顶层标量和时间计算可直接在分析稿中表达。',
    '',
    '`help::{' + [...manuals.keys()].filter(id => id.startsWith('help::'))
      .map(id => id.slice('help::'.length)).join(', ') + '}`',
  ].join('\n');
  const lists = ['help::OPERATORS', 'help::FIGURES'].map(id => {
    const {title, body} = manuals.get(id)!;
    return '## ' + title + '\n\n`' + id + '`\n\n' + body;
  });
  return [workflow, dari, ...lists, rules, catalog].map(section => section.trim()).join('\n\n');
}
