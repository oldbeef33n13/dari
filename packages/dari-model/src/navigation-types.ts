import type {CheckOptions,ModelCheckPort,ModelExecutionPort,RemoteResult} from '@local/dari-core';

export type Backend={
 checker:ModelCheckPort;
 executor:ModelExecutionPort;
 options:CheckOptions;
 readOffset?:(plan:unknown,parameters:unknown[],offset:number,includeTotal?:boolean,deviceKindIndex?:number)=>RemoteResult;
};
export type Display={locale?:'zh-CN'|'en-US';context?:unknown;clientTimeZoneStatus?:unknown};

// Internal identities are never accepted in an HTTP request. The host replaces
// every target, including continuation pages, with a scoped action ticket.
export type Address={
 domain:string;id:string;kind?:string;offset?:number;tenant?:string;
 site?:boolean;tenantInfo?:boolean;alarms?:boolean;
};
export type NavLink={label:string;target:Address;group?:string;fieldIndex?:number};
export type NavDetail={
 title:string;fields:{label:string;value:string}[];
 links?:NavLink[];note?:string;kind?:string;
};
