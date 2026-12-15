import type {ModelShape} from '@local/dari-core';

// A checked unique key proves uniqueness of any projected superset.
// Keep all requested columns and the identity needed for drill-through.
// Never infer uniqueness from an absent key or from column names alone.
export function provesGrain(shape:Pick<ModelShape,'element'|'keyColumns'>,columns:readonly string[],identity:readonly string[]=columns){
 const key=shape.keyColumns,fields=shape.element.fields;
 return !!fields&&!!key?.length&&new Set(key).size===key.length&&
  columns.every(name=>Object.hasOwn(fields,name))&&key.every(name=>columns.includes(name))&&
  identity.every(name=>key.includes(name));
}
