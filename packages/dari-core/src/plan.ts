import type {Type} from './compiler.ts';
export const MAX_RESULT_ROWS=500;
export const MAX_PRESENTATION_ROWS=110;
export const presentationLimit=(component:string,pivot=false)=>
 component==='LineChart'||(component==='Table'&&!pivot)?MAX_RESULT_ROWS:MAX_PRESENTATION_ROWS;
export const MAX_PIVOT_TABLE_COLUMNS=12;
export type Ordering={key:string;direction:'asc'|'desc'};
export type ResultContract={element:Type;container:'table'|'option'|'grouped';maxRows?:number;keyColumns?:readonly string[];ordering:Ordering[]};
