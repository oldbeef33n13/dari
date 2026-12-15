import { isRecord } from './host.ts';
import type { Subset } from './knowledge-graph.ts';

export function readSubsets(declarations:unknown,hasDataset:(id:string)=>boolean):Map<string,Subset> {
  if (!Array.isArray(declarations)) throw new Error('Invalid virtual subdatasets');
  const subsets = new Map<string,Subset>();
  for (const declaration of declarations) {
    if (!isRecord(declaration) || typeof declaration.dataset !== 'string' ||
        typeof declaration.parent !== 'string' || declaration.dataset === declaration.parent ||
        !hasDataset(declaration.dataset) ||
        !hasDataset(declaration.parent) ||
        !isRecord(declaration.predicate) || typeof declaration.predicate.member !== 'string' ||
        !/^[A-Za-z_][A-Za-z_0-9]*$/.test(declaration.predicate.member) ||
        typeof declaration.predicate.equals !== 'string' ||
        !/^[A-Za-z_][A-Za-z_0-9]*(?:::[A-Za-z_][A-Za-z_0-9]*)+$/.test(declaration.predicate.equals) ||
        subsets.has(declaration.dataset)) throw new Error('Invalid virtual subdataset declaration');
    subsets.set(declaration.dataset, {dataset:declaration.dataset,parent:declaration.parent,
      predicate:{member:declaration.predicate.member,equals:declaration.predicate.equals}});
  }
  return subsets;
}
