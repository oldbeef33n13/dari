import type {ComponentContract} from './components.ts';
import type {Type} from './compiler.ts';
/** 由展示宿主给出图上可见的坐标和值，原始行和查询信息留在服务端。 */
export type LineChartData={
 title:string;
 unit:string;
 colors?:string[];
 rows:{category:string;series:string;value:number|null}[];
};
type TableLocale='zh-CN'|'en-US';
type TableCells={headers:string[];rows:string[][]};
/** Only the renderer's selected columns. Typed cells use display units, never
 * unprojected keys, storage enum codes, or untranslated source strings. */
export type TablePreview=TableCells&{
 locale?:TableLocale;localized?:Partial<Record<TableLocale,TableCells>>;
 columns?:{type:'number'|'string'|'date'|'boolean';enum?:boolean}[];
 typedRows?:(string|number|boolean|null)[][];
};
export type TablePreviewOptions={locale?:TableLocale;alternateSpec?:Record<string,unknown>};
export type FigureOutput={kind:'chart'|'table';content:string;html?:string;title?:string;dataText?:string;lineChart?:LineChartData;tablePreview?:TablePreview;
 interactiveFigure?:{type:string;option:unknown;[key:string]:unknown};
 /** Internal: plotted category to source row, before any browser-side filtering. */
 categoryRows?:{index:number;label:string}[];
};
export type HostPort={
 contractId:string;
 types?:Record<string,Type>;
 formatValue?(type:Type|undefined,value:unknown,precision?:number,format?:import('./time-display.ts').TimeFormat):unknown;
 components:readonly string[];
 componentContracts?:Record<string,ComponentContract>;
 checkFigure(name:string,spec:Record<string,unknown>,fields:Record<string,Type>,nodes?:Record<string,Type>):void;
 renderFigure(name:string,spec:Record<string,unknown>,rows:Record<string,unknown>[],fields:Record<string,Type>,nodes?:Record<string,unknown>[],preview?:TablePreviewOptions):FigureOutput;
 functions:Record<string,{check(args:Type[],constants:unknown[]):Type;run(args:unknown[]):unknown}>;
 reportStyle:string;
 reportHtml?(text:string,artifacts:Record<string,string>):string;
};
