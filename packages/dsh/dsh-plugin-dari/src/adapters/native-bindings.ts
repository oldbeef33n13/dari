import type {Knowledge,PluginConfig} from '@local/dari-model';
import {icInventory} from './ic-inventory.ts';

// Composition root for trusted native domain adapters. No workspace code loading.
export function nativeBindings(knowledge:Knowledge,config:PluginConfig){
  return new Map([['ic',icInventory(knowledge,config)]]);
}
