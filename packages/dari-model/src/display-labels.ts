import type { DatasetSymbol, ModelDisplayLabel } from '@local/dari-core';
import { readFileSync } from 'node:fs';
import { join, parse } from 'node:path';
import { isRecord } from './host.ts';
import { collectProgrammedKnowledge } from './programmed-knowledge.ts';

type LabelValue = NonNullable<ModelDisplayLabel['values']>[number];
type LabelSource = { declarations: unknown; knowledge: unknown; catalog?: readonly unknown[] } | { labels: readonly unknown[] };
type LabelFormat = NonNullable<ModelDisplayLabel['format']>;
const maxLabels = 4096;

/** Only the trusted artifact path determines the sibling file. Proof replay never reads it. */
export function readPresentationCatalog(artifact: string, modelSha256: string): unknown[] | undefined {
  const { dir, name } = parse(artifact);
  const path = join(dir, name + '.presentation.json');
  let bytes: Buffer;
  try {
    bytes = readFileSync(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw Error('Cannot read model presentation catalog ' + path, { cause: error });
  }
  let data: unknown;
  try {
    data = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    throw Error('Invalid model presentation catalog JSON in ' + path);
  }
  if (!isRecord(data) || data.schemaVersion !== 1 || !Array.isArray(data.labels) ||
      data.labels.length > maxLabels || !Object.keys(data).every(key => ['schemaVersion', 'modelSha256', 'labels'].includes(key))) {
    throw Error('Invalid model presentation catalog schema in ' + path);
  }
  if (typeof data.modelSha256 !== 'string' || !/^[a-f0-9]{64}$/i.test(data.modelSha256) || data.modelSha256.toLowerCase() !== modelSha256) {
    throw Error('Model presentation catalog SHA-256 mismatch in ' + path);
  }
  return data.labels;
}

function readFormat(value: unknown): LabelFormat | undefined {
  if (value === undefined) return;
  const invalid = () => Error('Invalid model display format');
  if (!isRecord(value) || !Object.keys(value).length) throw invalid();
  const result: LabelFormat = {};
  for (const [key, item] of Object.entries(value)) {
    switch (key) {
      case 'decimals':
        if (typeof item !== 'number' || !Number.isInteger(item) || item < 0 || item > 12) throw invalid();
        result.decimals = item;
        break;
      case 'multiplier':
        if (typeof item !== 'number' || !Number.isFinite(item) || item <= 0) throw invalid();
        result.multiplier = item;
        break;
      case 'suffix':
        if (typeof item !== 'string' || item.length > 64 || /[\x00-\x1f\x7f]/u.test(item)) throw invalid();
        result.suffix = item;
        break;
      case 'truncate':
      case 'zeroIsNull':
        if (typeof item !== 'boolean') throw invalid();
        result[key] = item;
        break;
      case 'timeEncoding':
        if (item !== 'EpochMillis' && item !== 'Rfc3339Text') throw invalid();
        result.timeEncoding = item;
        break;
      case 'timeZone':
        if (typeof item !== 'string' || item.length > 128 || !/^(?:UTC|[A-Za-z][\w+.-]*(?:\/[\w+.-]+)+)$/.test(item)) throw invalid();
        try { new Intl.DateTimeFormat('en', { timeZone: item }); } catch { throw invalid(); }
        result.timeZone = item;
        break;
      default:
        throw invalid();
    }
  }
  if (result.timeEncoding && ['multiplier', 'decimals', 'suffix', 'truncate'].some(key => Object.hasOwn(result, key))) throw invalid();
  return result;
}

function text(value: unknown): string {
  if (typeof value !== 'string' || !value.trim() || value.length > 256 || /[\x00-\x1f\x7f]/u.test(value))
    throw Error('Invalid model display label');
  return value;
}

/** Only the trusted model loader builds knowledge. Execution proofs carry the resolved labels. */
async function enumFacts(knowledge: unknown) {
  const types = new Map<string, unknown>();
  if (knowledge === undefined) return types;
  const { graph } = await collectProgrammedKnowledge(knowledge);
  if (!Array.isArray(graph.facts)) throw Error('Invalid display label knowledge');
  for (const fact of graph.facts) {
    if (typeof fact?.key !== 'string' || !fact.key.startsWith('types/')) continue;
    if (types.has(fact.key)) throw Error('Duplicate display label type');
    types.set(fact.key, fact.value?.variants);
  }
  return types;
}

function enumValues(items: unknown, variants: readonly string[] | undefined, fromModel: boolean) {
  if (items === undefined) return;
  if (!Array.isArray(items) || items.length > 256 || (items.length && !variants))
    throw Error('Invalid display label values');
  const seen = new Set<string>();
  const values: LabelValue[] = [];
  for (const item of items) {
    if (!isRecord(item) || (!fromModel && Object.keys(item).some(key => !['value', 'zh', 'en'].includes(key))))
      throw Error('Invalid display label value');
    const value = text(fromModel ? item.name : item.value);
    if (seen.has(value) || !variants?.includes(value)) throw Error('Unknown or duplicate display label variant');
    seen.add(value);
    if (fromModel) {
      // @ev::description publishes the English name followed by the Chinese name.
      if (item.names === undefined || (Array.isArray(item.names) && item.names.length === 0)) continue;
      if (!Array.isArray(item.names) || item.names.length !== 2 || item.payload != null) throw Error('Invalid bilingual enum description');
      values.push({ value, en: text(item.names[0]), zh: text(item.names[1]) });
    } else values.push({ value, en: text(item.en), zh: text(item.zh) });
  }
  return values.length ? values : undefined;
}

function validateLabels(declarations: unknown, datasets: Record<string, DatasetSymbol>, facts?: Map<string, unknown>) {
  if (!Array.isArray(declarations) || declarations.length > maxLabels) throw Error('Invalid model display labels');
  const labels = new Map<string, ModelDisplayLabel>();
  for (const row of declarations) {
    if (!isRecord(row) || Object.keys(row).some(key => !['dataset', 'member', 'zh', 'en', 'values', 'format'].includes(key)))
      throw Error('Invalid model display label declaration');
    const dataset = text(row.dataset), member = text(row.member);
    const key = JSON.stringify([dataset, member]);
    const fields = Object.hasOwn(datasets, dataset) && datasets[dataset].members;
    if (!fields || !Object.hasOwn(fields, member) || labels.has(key))
      throw Error('Unknown or duplicate display label member');
    const type = fields[member].type;
    const base = type.kind === 'option' ? type.inner : type;
    const variants = base?.codec?.variants;
    const items = facts ? (variants && base?.modelLogical ? facts.get(base.modelLogical) : undefined) : row.values;
    const values = enumValues(items, variants, !!facts);
    const format = readFormat(row.format);
    labels.set(key, { dataset, member, zh: text(row.zh), en: text(row.en), ...(values && { values }), ...(format && { format }) });
  }
  return labels;
}

export async function readDisplayLabels(source: LabelSource | undefined, datasets: Record<string, DatasetSymbol>) {
  if (!source) return;
  if ('labels' in source) return [...validateLabels(source.labels, datasets).values()];
  const labels = validateLabels(source.declarations, datasets, await enumFacts(source.knowledge));
  if (source.catalog) {
    for (const [key, extra] of validateLabels(source.catalog, datasets)) {
      const base = labels.get(key);
      if (!base) labels.set(key, extra);
      else {
        // The model owns its names. Fill only missing enum translations and formats.
        const values = new Map(base.values?.map(item => [item.value, item]));
        for (const item of extra.values ?? []) if (!values.has(item.value)) values.set(item.value, item);
        labels.set(key, { ...extra, ...base, ...(values.size && { values: [...values.values()] }) });
      }
    }
    if (labels.size > maxLabels) throw Error('Too many model display labels');
  }
  return [...labels.values()];
}
