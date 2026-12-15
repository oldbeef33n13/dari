import {intentInputs,scanSource} from './model.ts';
import type {Type} from './compiler.ts';
import {tableDetail} from './table-detail.ts';
import type {IntentType,ModelDisplayLabel,QueryExprType} from './model.ts';
import {timeSemantic,type TimeFormat} from './time-display.ts';

type Locale = 'zh-CN'|'en-US';
type DisplayFormat = NonNullable<ModelDisplayLabel['format']>;
type DisplaySpec = {
 labels?:Record<string,string>;
 value_labels?:Record<string,unknown>;
 formats?:Record<string,TimeFormat>;
 columns?:string[];
 precision?:number;
 category?:string; x?:string; series?:string; value?:string; unit?:string;
};

// A simple group_by compiles to a regroup over one projected input. Follow the
// two output references by name, never the spelling of the final alias.
export function directDimension(intent:IntentType,field:QueryExprType){
 if(intent.source.kind!=='regroup'||field.kind!=='output')return;
 const [group,project,...tail]=intent.steps;
 if(group?.kind!=='group_by'||group.value.kind!=='record'||project?.kind!=='project'||
    tail.some(step=>!['filter','order_by','take','take_opt'].includes(step.kind)))return;
 const key=group.value.fields[field.name];
 if(key?.kind!=='output')return;
 const [source]=intent.source.inputs;
 if(source.source.kind!=='scan'||scanSource(source).nodes.length!==1||scanSource(source).pair||
    source.steps.slice(0,-1).some(step=>step.kind!=='filter'))return;
 const select=source.steps.at(-1);
 if(select?.kind!=='project'||select.value.kind!=='record')return;
 const input=select.value.fields[key.name];
 // Excluding a NULL group does not change the identity of any remaining key.
 const member=input?.kind==='call'&&input.name==='deny_none'&&input.args.length===1?input.args[0]:input;
 if(member?.kind==='member'&&member.node===scanSource(source).root&&member.member.kind==='dimension')return member;
}

// Only an unambiguous projection may inherit a model's business labels. An alias
// with the same spelling on another dataset or an expression is not evidence.
function projected(intent:IntentType|undefined,catalog:readonly ModelDisplayLabel[]|undefined,
 raw:DisplaySpec,clientZone:string|undefined,visible:(key:string)=>boolean,scaled?:(key:string)=>boolean){
 const defaults=new Map<string,ModelDisplayLabel>();
 const formats:Record<string,TimeFormat>=Object.assign(Object.create(null),raw.formats);
 const displayFormats:Record<string,DisplayFormat>=Object.create(null);
 if(catalog?.length&&intent&&!(intent.source.kind==='scan'&&intent.source.pair)){
  const projection=intent.steps.findLast(step=>step.kind==='project')?.value;
  const detail=intent.source.kind==='regroup'?tableDetail(intent):undefined;
  if(projection?.kind==='record')for(const [key,output] of Object.entries(projection.fields)){
   if(!visible(key))continue;
   const field=detail?detail.origin(output):intent.source.kind!=='scan'?directDimension(intent,output):output;
   if(field?.kind!=='member'&&field?.kind!=='to_datetime_utc')continue;
   const origin=intentInputs(intent)?.[0]??intent;
   if(origin.source.kind!=='scan')continue;
   const dataset=origin.source.nodes[field.node]?.dataset;
   if(!dataset||dataset.id!==field.member.owner)continue;
   const matches=catalog.filter(item=>item.dataset===dataset.symbol&&item.member===field.member.symbol);
   if(matches.length!==1)continue;
   const meta=matches[0];
   if(scaled?.(key)){
    defaults.set(key,{...meta,values:undefined,format:undefined});
    continue;
   }
   defaults.set(key,meta);
   const converted=field.kind==='to_datetime_utc';
   const time=converted||meta.format?.timeEncoding||meta.format?.timeZone;
   const zone=time?(formats[key]?.time_zone??clientZone??meta.format?.timeZone):undefined;
   // Plain numeric/text encodings are decoded by the host. Only semantic
   // instants can take the regular formats path (including continuous axes).
   if(zone&&(converted||['EpochMillis','DateTimeUtc','DateTimeTz'].includes(timeSemantic(field.member.type)??''))){
    formats[key]={...formats[key],time_zone:zone};
   }
   if(meta.format&&!(key===raw.value&&raw.unit!==undefined)){
    const format={...meta.format,...(zone?{timeZone:zone}:{})};
    if(raw.precision!==undefined){delete format.decimals;delete format.truncate;}
    if(Object.keys(format).length)displayFormats[key]=format;
   }
  }
 }
 return {defaults,spec:{...raw,...(Object.keys(formats).length?{formats}:{}),
  ...(Object.keys(displayFormats).length?{displayFormats}:{})}};
}

export function chartPresentation(intent:IntentType|undefined,catalog:readonly ModelDisplayLabel[]|undefined,
 raw:DisplaySpec,locale:Locale,clientZone:string|undefined,canLabel:(key:string)=>boolean){
 const categories=[raw.category,raw.x,raw.series];
 const {defaults,spec}=projected(intent,catalog,raw,clientZone,key=>categories.includes(key)||key===raw.value);
 const values:Record<string,unknown>=Object.assign(Object.create(null),raw.value_labels);
 const language=locale==='en-US'?'en':'zh';
 for(const [key,item] of defaults){
  if(!item.values?.length||!categories.includes(key)||Object.hasOwn(values,key)||!canLabel(key))continue;
  values[key]={entries:item.values.map(entry=>[entry.value,entry[language]])};
 }
 return Object.keys(values).length?{...spec,value_labels:values}:spec;
}

export function tablePresentation(intent:IntentType|undefined, catalog:readonly ModelDisplayLabel[]|undefined,
 raw:DisplaySpec, sort:{column:string;direction:string}|undefined, locale:Locale, clientZone?:string,
 fields?:Record<string,Type>,original?:Record<string,Type>) {
 // The compiler copies the row schema and replaces individual field types
 // only for explicit Table scales. Keep the header but honor those scales.
 const scales:Record<string,NonNullable<Type['presentation']>>=Object.create(null);
 for(const [key,type] of Object.entries(fields??{})){
  if(!original?.[key]||original[key]===type)continue;
  const scale=(type.kind==='option'?type.inner:type)?.presentation;
  if(scale)scales[key]=scale;
 }
 const {defaults,spec:base}=projected(intent,catalog,raw,clientZone,key=>!raw.columns||raw.columns.includes(key),
  key=>Object.hasOwn(scales,key));
 const inherited=[...defaults].some(([key,item])=>!Object.hasOwn(raw.labels??{},key)||
  (item.values?.length&&!Object.hasOwn(raw.value_labels??{},key)));
 function forLanguage(language:'zh'|'en'){
  const labels:Record<string,string>=Object.assign(Object.create(null),raw.labels);
  const values:Record<string,unknown>=Object.assign(Object.create(null),raw.value_labels);
  for(const [key,item] of defaults){
   if(!Object.hasOwn(labels,key))labels[key]=item[language];
   if(item.values?.length&&!Object.hasOwn(values,key)){
    values[key]={entries:item.values.map(entry=>[entry.value,entry[language]])};
   }
  }
  if(sort)labels[sort.column]=(labels[sort.column]??sort.column)+(sort.direction==='asc'?' ↑':' ↓');
  return {...base,...(Object.keys(labels).length?{labels}:{}),...(Object.keys(values).length?{value_labels:values}:{})};
 }
 const spec=forLanguage(locale==='en-US'?'en':'zh');
 const result={spec,...(Object.keys(scales).length?{scales}:{})};
 if(!inherited)return result;
 const {labels,value_labels}=forLanguage(locale==='en-US'?'zh':'en');
 return {...result,locale,alternateSpec:{labels,value_labels}};
}
