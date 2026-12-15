import type {RequestContract,RequestExtension} from '../request-contract.ts';
import {compileStatus} from './ic/status-request.ts';

// The binding comes from the installed adapter, never from a definition file.
const installed=new Map([['inventory',compileStatus]]);
export function bindRequest(domain:string,n?:RequestContract,x?:RequestExtension){
  const bind=installed.get(domain);
  if(!bind||!n)throw Error('INVALID_REQUEST_DOMAIN');
  return bind(n,x);
}
