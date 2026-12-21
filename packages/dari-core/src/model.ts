import {isCalendarPart} from './calendar.ts';
export type BucketUnit='Year'|'Quarter'|'Month'|'Week'|'Day'|'Hour'|'Raw'|'HourOfDay'|'DayOfWeek'|'MonthOfYear';
import type {SqlRow} from './database.ts';
import type {Type} from './compiler.ts';
import {canonicalIntent,type InputOrigin,type SourceEvidence} from './source.ts';
import type {ModelLocation} from './syntax.ts';
import {createHash} from 'node:crypto';
export const MODEL_ABI_VERSION='dari-model/v4';

export type ValueCodec={variantLabels?:Readonly<Record<string,string>>;variants?:readonly string[];order?:readonly string[];operations?:readonly string[];parse(value:unknown):unknown;encode(value:unknown):unknown;decode(value:unknown):unknown};

// Exported identities are static model symbols, never runtime String parameters.
export type GroupingDimension = {
    temporal?:boolean;
    name:string;
    keys:readonly string[];
    nullable_keys:readonly string[];
    description:string;
    lookup_identity?:string|null;
    lookup_domain?:string|null;
};
export type IdentityTarget = {member:string;logical:string;role:'record'|'subject'|'reference'};
export type IdentityLift = {concrete:string;abstract_type:string};
export type DatasetSymbol = {
    kind:'dataset'; id:string; symbol:string; rowType?:string; dimensions?:readonly GroupingDimension[]; grainKeys?:readonly string[]; identityKeys?:readonly string[]; identityAttributes?:readonly string[]; identityTargets?:readonly IdentityTarget[]; members:Record<string,MemberSymbol>;
};
export type MemberCapabilities = {projectable:boolean;groupable:boolean;filters:readonly string[];orderable:boolean};
export type MemberSymbol = {
    variantSourceCounts?:Readonly<Record<string,number>>;
    kind:'dimension'|'measure'; id:string; symbol:string; owner:string; type:Type; capabilities?:MemberCapabilities; sumSource?:string; observation?:boolean;
};
export type RelationSymbol={fromIdentityDeterminesJoin?:boolean;toIdentityDeterminesJoin?:boolean;paths?:readonly (readonly [string,string])[];fromRole?:string;toRole?:string;kind:'relation';id:string;symbol:string;wireSymbol?:string;inherited_from?:string|null;from:string;to:string;fromCardinality:'One'|'Optional'|'Many0'|'Many1';toCardinality:'One'|'Optional'|'Many0'|'Many1'};
export type NodeType = {kind:'node';index:number;id:string;dataset:DatasetSymbol};
export type QueryExprType =
    {kind:'exists_ref';index:number} |
    {kind:'literal';value:null|boolean|number|string;type:Type} |
    {kind:'parameter';index:number;type:Type;literalFalse?:true} |
    {kind:'member';node:number;member:MemberSymbol} |
    {kind:'collection_count';member:string} |
    {kind:'cast_null';dataset:string;member:string} |
    {kind:'subnet';value:QueryExprType;cidr:string;negate:boolean} |
    {kind:'mapped_comparison';node:number;member:MemberSymbol;logical:string;value:string;op:'Eq'|'Ne'} |
    {kind:'convert';value:QueryExprType;target:string} |
    {kind:'projected_bucket';value:QueryExprType;unit:BucketUnit;timeZone?:QueryExprType} |
    {kind:'fixed_bucket';value:QueryExprType;origin:QueryExprType;width:number;count:number} |
    {kind:'calendar_bucket';node:number;member:MemberSymbol;conversion?:true;unit:BucketUnit;timeZone:QueryExprType} |
    {kind:'to_datetime_utc';node:number;member:MemberSymbol} |
    {kind:'utc_bucket';node:number;member:MemberSymbol;conversion?:true;unit:BucketUnit} |
    {kind:'output';name:string} |
    {kind:'record';fields:Record<string,QueryExprType>} |
    {kind:'call';name:string;args:QueryExprType[]} |
    {kind:'binary';op:string;left:QueryExprType;right:QueryExprType} |
    {kind:'unary';op:string;value:QueryExprType};
export type PivotOptions = {index:string;columns:string;values:string;max_rows:number;max_columns:number;rank_columns?:'SumDescKeyAsc'|'WindowMeasureDescKeyAsc'|'FirstLastDeclineDescKeyAsc'};
export type ViewportContract = {default_limit:number;max_limit:number};
export type ViewportSlice = {limit:number;offset:number};
export type BoundaryTieContract = {limit:number;keys:string[];displayKeys:string[]};
export type BoundaryTieResult = {tied:boolean;rank:number;keys:string[]};
export type QueryOperation =
    {kind:'include_empty'} |
    {kind:'cast_as';target:string;node?:number;traits?:string[];optionalTraits?:string[];keepKeys?:{name:string;value:QueryExprType}[]} |
    {kind:'pivot';options:PivotOptions} |
    {kind:'viewport'} |
    {kind:'identity_join';minCount?:number;relation?:string;marker?:string;keys:{left:string;right:string}[];mode:'semi_join'|'anti_join'|'inner_join'|'left_join'|'expand'|'expand_optional';stripPeers?:boolean} |
    {kind:'exists';parent?:number;embedded?:true;relation:RelationSymbol;from:number;to:number;predicate:QueryExprType;minCount?:number} |
    {kind:'connect';relation:RelationSymbol;from:number;to:number;required?:boolean;allowMissing?:boolean} |
    {kind:'group_by';value:QueryExprType} |
    {kind:'group_by_identity';node:number} |
    {kind:'filter';predicate:QueryExprType} |
    {kind:'project';value:QueryExprType} |
    {kind:'top_per'|'wide_per';countRows?:boolean;byIdentity?:boolean;keys:string[];terms:{direction:'Asc'|'Desc';column:string}[];tieBreak?:{direction:'Asc'|'Desc';column:string}[];count:number} |
    {kind:'lookup_identity';identity:string;domain:string;label:string} |
    {kind:'order_by';terms:{direction:'Asc'|'Desc';value:QueryExprType}[]} |
    {kind:'take';count:number;checkTie?:boolean;tieBreak?:{direction:'Asc'|'Desc';value:QueryExprType}[]} |
    {kind:'nth';count:number} |
    {kind:'count_distinct';column:string} |
    {kind:'distinct'};
// This is the dependent query type passed to the model's semantic checker.
export type ScanSource = {kind:'scan';nodes:NodeType[];root:number;pair?:{left:number;right:number}};
export type InputSource =
    {kind:'regroup'|'lookup_identity';inputs:[IntentType]} |
    {kind:'identity_join';inputs:[IntentType,IntentType]} |
    {kind:'union_all';inputs:IntentType[]};
export type IntentType = {source:ScanSource|InputSource;steps:(QueryOperation&{id:string})[]};
export type ProofReceipt={contractId:string;inputDigest:string;consumedStepIds:string[]};
export type ModelShape = {element:Type;container:'table'|'option'|'viewport';minRows?:number;maxRows?:number;keyColumns?:readonly string[];pivot?:PivotOptions;pivotColumnBound?:number;viewport?:ViewportContract;boundaryTie?:BoundaryTieContract};
export type CheckedIntent = ModelShape & {plan:unknown;receipt:ProofReceipt;hasTotal?:boolean};
export type ResultColumn = {name:string;type:string;nullable:boolean};
export type Subset = {
    dataset:string;
    parent:string;
    predicate:{member:string;equals:string};
};
export type UnionSet = {
    id:string;
    all?:string;
    identityKeys?:string[];
    subjectKeys?:string[];
    subjectAttributes?:string[];
    referenceKeys?:string[];
    referenceTarget?:string;
    rowType?:string;
    names:string[];
    datasets:string[];
    members?:{dataset:string;traits?:[string,string][];fields:[string,string][];variants?:[string,[string,string][]][];domains?:[string,string[]][];constants?:[string,string][]}[];
    relations?:{symbol:string;peer:string;fromRole?:string;toRole?:string;description?:string;cardinality?:{from:string;to:string};members:{dataset:string;relation?:string;reversed?:boolean;absent?:boolean}[]}[];
};
export type UnionTest={op:string;field:string;choices:string[];lhs:number;rhs:number};
export type UnionRequest={id:string;datasets:string[];tests:UnionTest[];roots:number[];edges:{symbol:string;retain_absent:boolean}[]};
export type UnionBranch={dataset:string;empty:boolean;retain:boolean;decisions:{index:number;literal:boolean|null}[];
    edges:({dataset:string;relation?:string;absent?:boolean;reversed?:boolean}|null)[]};
/** Localized display defaults refer to public symbols, never query output aliases. */
export type ModelDisplayLabel = {
    dataset:string; member:string; zh:string; en:string;
    values?:readonly {value:string;zh:string;en:string}[];
    format?:{
        multiplier?:number; suffix?:string; decimals?:number; truncate?:boolean;
        timeEncoding?:'EpochMillis'|'Rfc3339Text'; zeroIsNull?:boolean; timeZone?:string;
    };
};
export type ModelCheckPort = {
    displayLabels?:readonly ModelDisplayLabel[];
    expandUnion?:(request:UnionRequest)=>UnionBranch[];
    contractId:string;
    implementationId:string;
    types?:Record<string,Type>;
    supportsLiteralFalse?:boolean;
    identityLifts?:readonly IdentityLift[];
    castTargets?:ReadonlyMap<string, {
        sources:string[];
        dimensions:{name:string;type_name:string;wire_storage?:string}[];
        measures:{name:string;type_name:string}[];
    }>;
    datasets:Record<string,DatasetSymbol>;
    abstractDatasetUnions?:ReadonlyMap<string,UnionSet>;
    virtualSubDatasets?:ReadonlyMap<string,Subset>;
    relations?:Record<string,RelationSymbol>;
    inheritedRelations?:readonly RelationSymbol[];
    check_type(intent:IntentType,encoded:EncodedIntent):CheckedIntent;
};
/** Backend rows use the published column encoding; execution never re-plans the query. */
export type RemoteResult={rows:SqlRow[];columns:ResultColumn[];max_rows?:number;pivot?:{index:unknown;cells:[unknown,unknown][]}[];total?:number;boundaryTie?:BoundaryTieResult};
/** The adapter owns lowering, backend connections and execution. */
export type ModelExecutionPort={
    // Optional final ordering of a single projected result after host reduction.
    finalOrder?:{column:string;direction:'asc'|'desc'};
    contractId:string;
    implementationId:string;
    execute(plan:unknown,parameters:unknown[],includeTotal?:boolean,viewport?:ViewportSlice):RemoteResult;
};
export function findDataset(model:ModelCheckPort,symbol:string):DatasetSymbol|undefined {
    if(Object.hasOwn(model.datasets,symbol))return model.datasets[symbol];
    return Object.values(model.datasets).find(dataset=>{
        const namespace=dataset.symbol.slice(0,dataset.symbol.lastIndexOf('::')+2);
        return namespace+dataset.id.replaceAll('-','_')===symbol;
    });
}
export type ModelPort=ModelCheckPort & ModelExecutionPort;
export function storage(t:Type):{type:string;nullable:boolean}{
    const nullable=t.kind==='option';let base=nullable?t.inner!:t;
    while(base.kind==='nominal')base=base.inner!;
    if(base.kind!=='scalar')throw Error('Model transport columns require logical scalars');
    const name=base.name!;
    const type=base.wireStorage??(name==='Instant'?'DateTimeUtc':name==='Duration'?'Int':name==='Rfc3339'?'DateTimeUtc':['TimeZone','LocalDate'].includes(name)?'String':name);
    return {type,nullable};
}

// This encodes the complete finite intent. It performs no domain lowering.
export function encodeIntent(intent:IntentType,sourceOf:(value:object)=>SourceEvidence|undefined=()=>undefined,supportsLiteralFalse=false){
    const evidence=new WeakMap<object,SourceEvidence>();
    function mark<T extends object>(wire:T,source:object):T{const entry=sourceOf(source);if(entry)evidence.set(wire,entry);return wire;}
    const constants=new Map<number,unknown>(),parameterTypes=new Map<number,Type>();
    let next=0;
    function scan(e:QueryExprType){if(e.kind==='projected_bucket'){scan(e.value);if(e.timeZone)scan(e.timeZone);}if(e.kind==='fixed_bucket'){scan(e.value);scan(e.origin);}if(e.kind==='calendar_bucket')scan(e.timeZone);if(e.kind==='subnet'||e.kind==='convert')scan(e.value);if(e.kind==='parameter')next=Math.max(next,e.index+1);if(e.kind==='binary'){scan(e.left);scan(e.right);}if(e.kind==='unary')scan(e.value);if(e.kind==='record')Object.values(e.fields).forEach(scan);if(e.kind==='call')e.args.forEach(scan);}
    function scanIntent(intent:IntentType){
        if(intent.source.kind!=='scan')intent.source.inputs.forEach(scanIntent);
        for(const step of intent.steps){
            switch(step.kind){
                case 'exists':
                case 'filter': scan(step.predicate); break;
                case 'group_by':
                case 'project': scan(step.value); break;
                case 'order_by': step.terms.forEach(term=>scan(term.value)); break;
                case 'take': step.tieBreak?.forEach(term=>scan(term.value)); break;
                case 'cast_as': step.keepKeys?.forEach(entry=>scan(entry.value)); break;
            }
        }
    }
    scanIntent(intent);
    function encode(intent:IntentType):object{
        const nodes=intent.source.kind==='scan'?intent.source.nodes:[];
        function expression(e:QueryExprType):unknown{return mark(expressionValue(e) as object,e);}
        function expressionValue(e:QueryExprType):unknown{
            switch(e.kind){
                case 'exists_ref':return {kind:e.kind,index:e.index};
                case 'member':return {kind:e.kind,node:nodes[e.node].id,member:e.member.symbol};
                case 'collection_count':return {kind:e.kind,member:e.member};
                case 'cast_null':return {kind:e.kind,dataset:e.dataset,member:e.member};
                case 'subnet':return {kind:e.kind,value:expression(e.value),cidr:e.cidr,negate:e.negate};
                case 'mapped_comparison':return {kind:e.kind,value:expression({kind:'member',node:e.node,member:e.member}),logical:e.logical,member:e.value,op:e.op};
                case 'convert':return {kind:e.kind,value:expression(e.value),target:e.target};
                case 'calendar_bucket':return {kind:e.kind,value:expression({kind:e.conversion?'to_datetime_utc':'member',node:e.node,member:e.member}),unit:e.unit,timeZone:expression(e.timeZone)};
                case 'to_datetime_utc':return {kind:e.kind,value:expression({kind:'member',node:e.node,member:e.member})};
                case 'projected_bucket':{
                    const value=expression(e.value);
                    if(e.unit==='Raw')return {kind:'call',name:'to_datetime_utc',args:[value]};
                    const zone=e.timeZone?{timeZone:expression(e.timeZone)}:{};
                    if(isCalendarPart(e.unit))return {kind:'calendar_part',value,unit:e.unit,timeZone:zone.timeZone??null};
                    return {kind:e.timeZone?'calendar_bucket':'utc_bucket',value,unit:e.unit,...zone};
                }
                case 'fixed_bucket':return {...e,value:expression(e.value),origin:expression(e.origin)};
                case 'utc_bucket':return {kind:e.kind,value:expression({kind:e.conversion?'to_datetime_utc':'member',node:e.node,member:e.member}),unit:e.unit};
                case 'output':return {kind:e.kind,name:e.name};
                case 'record':return {kind:e.kind,fields:Object.entries(e.fields).map(([name,value])=>{const field={name,value:expression(value)},span=sourceOf(e)?.fields?.[name];if(span)evidence.set(field,{span,fields:{name:span}});return field;})};
                case 'call':return {kind:e.kind,name:e.name,args:e.args.map(expression)};
                case 'binary':return {kind:e.kind,op:e.op,left:expression(e.left),right:expression(e.right)};
                case 'unary':return {kind:e.kind,op:e.op,value:expression(e.value)};
                case 'literal':case 'parameter':{
                    const index=e.kind==='literal'?next++:e.index;
                    if(e.kind==='literal')constants.set(index,e.value);
                    parameterTypes.set(index,e.type);
                    const base=e.type.kind==='option'?e.type.inner!:e.type;
                    const logical=base.semantic==='TimeZone'||base.name==='TimeZone'?'TimeZone':base.modelLogical??(base.kind==='nominal'?base.name:undefined);
                    const literalFalse = e.kind === 'literal' ? e.value === false : e.literalFalse;
                    return {kind:'parameter',index,input_type:storage(e.type).type,nullable:e.type.kind==='option',
                        ...(logical?{logical}:{}), ...(supportsLiteralFalse && literalFalse ? {literal_false:true} : {})};
                }
                default:throw Error('Unsupported intent expression '+(e as {kind:string}).kind);
            }
        }
        const input=intent.source;
        const source=input.kind==='scan'
            ? {kind:input.kind,root:nodes[input.root]?.id??'',
               ...(input.pair?{pair:{left:nodes[input.pair.left].id,right:nodes[input.pair.right].id}}:{}),
               nodes:nodes.map(n=>mark({id:n.id,dataset:n.dataset.symbol},n))}
            : {kind:input.kind,inputs:input.inputs.map(encode)};
        return mark({source:mark(source,intent),steps:intent.steps.map(step=>{
            let body:unknown;
            switch(step.kind){
                case 'identity_join':body={keys:step.keys,...(step.minCount===undefined?{}:{min_count:step.minCount}),mode:step.mode,...(step.marker?{marker:step.marker}:{}),...(step.relation?{relation:step.relation}:{}),...(step.stripPeers?{strip_peers:true}:{})};break;
                case 'exists':body={...(step.parent===undefined?{}:{parent:nodes[step.parent].id}),...(step.embedded?{embedded:true}:{}),relation:step.relation.wireSymbol??step.relation.symbol,from:nodes[step.from].id,to:nodes[step.to].id,predicate:expression(step.predicate),...(step.minCount===undefined?{}:{min_count:step.minCount})};break;
                case 'connect':body={relation:step.relation.wireSymbol??step.relation.symbol,from:nodes[step.from].id,to:nodes[step.to].id,...(step.required?{required:true}:step.allowMissing?{allow_missing:true}:{})};break;
                case 'filter':body=expression(step.predicate);break;
                case 'group_by':
                case 'project':body=expression(step.value);break;
                case 'wide_per':case 'top_per':body={keys:step.keys,...(step.byIdentity?{by_identity:true}:{}),terms:step.terms,...(step.tieBreak?.length?{tie_break:step.tieBreak}:{}),count:step.count,...(step.countRows?{count_rows:true}:{})};break;
                case 'order_by':body={terms:step.terms.map(t=>({direction:t.direction,value:expression(t.value)}))};break;
                case 'cast_as':body={target:step.target,...(step.traits?.length?{traits:step.traits}:{}),
                    ...(step.optionalTraits?.length?{optional_traits:step.optionalTraits}:{}),...(step.node===undefined?{}:{node:nodes[step.node].id}),
                    ...(step.keepKeys?.length?{keep_keys:step.keepKeys.map(entry=>({name:entry.name,value:expression(entry.value)}))}:{})};break;
                case 'group_by_identity':body={node:nodes[step.node].id};break;
                case 'nth':body={count:step.count};break;
                case 'take':body={count:step.count,...(step.checkTie?{check_tie:true}:{}),...(step.tieBreak?.length?{tie_break:step.tieBreak.map(t=>({direction:t.direction,value:expression(t.value)}))}:{})};break;
                case 'count_distinct':body={column:step.column};break;
                case 'lookup_identity':body={identity:step.identity,domain:step.domain,label:step.label};break;
                case 'distinct':case 'include_empty':case 'viewport':body={};break;
                case 'pivot':body=mark(step.options,step.options);break;
                default:throw Error('Unsupported model operation '+(step as {kind:string}).kind);
            }
            if(body&&typeof body==='object'&&!evidence.has(body))mark(body,step);
            return mark({id:step.id,kind:step.kind,body},step);
        })},intent);
    }
    const wire=encode(intent);
    const origins:InputOrigin[]=[];
    function collect(value:unknown,path:(string|number)[],parent?:SourceEvidence['span']){
        const entry=value&&typeof value==='object'?evidence.get(value):undefined,span=entry?.span??parent;
        if(span)origins.push({path,span});
        if(Array.isArray(value))value.forEach((item,i)=>collect(item,[...path,i],span));
        else if(value&&typeof value==='object')for(const [key,item]of Object.entries(value)){const field=entry?.fields?.[key]??span;if(field)origins.push({path:[...path,key],span:field,key:true});collect(item,[...path,key],field);}
    }
    collect(wire,[]);
    const json=canonicalIntent(wire),digest=createHash('sha256').update(json).digest('hex');
    return {wire,origins,json,digest,constants,parameterTypes};
}

export type EncodedIntent=ReturnType<typeof encodeIntent>;
export function proofTarget(intent:IntentType,contractId:string,encoded:EncodedIntent):ProofReceipt{
    return {contractId,inputDigest:encoded.digest,consumedStepIds:intent.steps.map(s=>s.id)};
}
export function verifyReceipt(actual:ProofReceipt|undefined,expected:ProofReceipt){
    if(!actual||actual.contractId!==expected.contractId||actual.inputDigest!==expected.inputDigest||!Array.isArray(actual.consumedStepIds)||actual.consumedStepIds.length!==expected.consumedStepIds.length||actual.consumedStepIds.some((id,i)=>id!==expected.consumedStepIds[i]))throw Error('Model proof receipt does not cover the complete intent');
}

/** Structured backend diagnostics retain rule locations and temporary input subjects. */
export type ModelDiagnostic={message:string;locs?:ModelLocation[];code?:string;reason?:string;suggestion?:string};
const MODEL_DIAG_MARKER='\n@model-diag ';
export function parseModelDiagnostic(raw:string):{message:string;code?:string;reason?:string;suggestion?:string}{
 const idx=raw.indexOf(MODEL_DIAG_MARKER);
 if(idx<0)return {message:raw};
 const message=raw.slice(0,idx);
 try{
  const meta=JSON.parse(raw.slice(idx+MODEL_DIAG_MARKER.length)) as Record<string,unknown>;
  return {
   message,
   code:typeof meta.code==='string'&&meta.code?meta.code:undefined,
   reason:typeof meta.reason==='string'&&meta.reason?meta.reason:undefined,
   suggestion:typeof meta.suggestion==='string'&&meta.suggestion?meta.suggestion:undefined,
  };
 }catch{return {message};}
}
export function normalizeModelDiagnostic(d:ModelDiagnostic):ModelDiagnostic{
 const parsed=parseModelDiagnostic(d.message);
 return {
  ...d,
  message:parsed.message,
  code:d.code??parsed.code,
  reason:d.reason??parsed.reason,
  suggestion:d.suggestion??parsed.suggestion,
 };
}
export class ModelCheckFailure extends Error {
 readonly diagnostics:ModelDiagnostic[];
 constructor(diagnostics:ModelDiagnostic[]){
  const normalized=diagnostics.map(normalizeModelDiagnostic);
  super(normalized.map(d=>d.message).join('; ')||'Model query validation failed');
  this.diagnostics=normalized;
 }
}

/** Traverse only checked inputs. Derived sources have no scan nodes of their own. */
export function intentInputs(q?:IntentType){
    return q && q.source.kind!=='scan' ? q.source.inputs : undefined;
}
export function scanSource(q:IntentType):ScanSource{
    if(q.source.kind!=='scan')throw Error('Expected a checked scan source');
    return q.source;
}
