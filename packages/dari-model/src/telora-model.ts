import {readDisplayLabels,readPresentationCatalog} from './display-labels.ts';
import {readRelationPaths} from './relation-paths.ts';
import type {UnionBranch,GroupingDimension,IdentityTarget,IdentityLift} from "../../dari-core/src/model.ts";
import {readUnionSets} from './abstract-dataset-unions.ts';
import {isWasmGcArtifact} from './service-metadata.ts';
import {readSubsets} from './virtual-subdatasets.ts';
import {modelErrorText,ModelCheckFailure,type InputOrigin} from '@local/dari-core';
import {DeferredParameter,instantWireCodec,sharedTypes,show,storage} from '@local/dari-core';
import {Worker} from 'node:worker_threads';
import {accessSync,readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {resolve as pathResolve} from 'node:path';
import type {ModelCheckPort,IntentType,MemberSymbol,DatasetSymbol,RelationSymbol,ResultColumn,ValueCodec} from '@local/dari-core';
import {MODEL_ABI_VERSION,type EncodedIntent,type ProofReceipt} from '@local/dari-core';
import type {Type} from '@local/dari-core';
import {primaryCodecs} from '@local/dari-core/codecs';
import type {ModelDialect} from './dialect.ts';

type WireMeasure={metric:string;quant:string|Record<string,unknown>;calculations?:string[]|null};
type WireMember={id:string;symbol:string;kind:'dimension'|'measure';logical:string;storage:string;nullable:boolean;observation?:boolean;sum_source?:string|null;measure?:WireMeasure|null}&Partial<import("../../dari-core/src/model.ts").MemberCapabilities>;
type WireDataset={id:string;symbol:string;row_type?:string|null;identity_keys?:string[]|null;grain_keys?:string[]|null;identity_attributes?:string[]|null;identity_targets?:IdentityTarget[];identity_lifts?:IdentityLift[];dimensions?:GroupingDimension[];members:WireMember[]};
type Fragment={sql:string;bindings?:any[]|null};
type Statement=Fragment&{prefix?:Fragment[]|null};
type WireTemplate=Statement&{pivot_column_bound?:number|null;pivot_rank?:Statement|null;pivot?:import('../../dari-core/src/model.ts').PivotOptions|null;viewport?:import('../../dari-core/src/model.ts').ViewportContract|null;boundary_tie?:{limit:number;keys:string[];display_keys:string[]}|null;container:'table'|'option'|'viewport';receipt:ProofReceipt;sql:string;total_sql?:string|null;total_bindings?:any[]|null;bindings?:any[]|null;columns:(ResultColumn&{logical:string;measure?:WireMeasure|null})[];min_rows?:number|null;max_rows:number|null;key_columns?:string[]|null};
export class ModelAbiTimeout extends Error {
    readonly modelAbiOperation: string;
    constructor(operation: string) {
        super('Model ABI request timed out');
        this.modelAbiOperation=operation;
    }
}

type ModelStats = {requests:number;checkMs:number[];contractMs:number;timeout?:ModelAbiTimeout};

export async function openModel(artifact:string,dialect:ModelDialect='Sqlite',presentation=true){
    accessSync(artifact);
    const artifactBytes=readFileSync(artifact);
    const catalog=presentation?readPresentationCatalog(artifact,createHash('sha256').update(artifactBytes).digest('hex')):undefined;
    const wasmGc=isWasmGcArtifact(artifactBytes);
    const buffer=new SharedArrayBuffer(8+8*1024*1024),state=new Int32Array(buffer,0,2),bytes=new Uint8Array(buffer,8);
    const worker=new Worker(new URL('./model-worker.mjs',import.meta.url),{execArgv:[],workerData:{buffer,artifact:pathResolve(artifact),wasmGc}});
    const stats:ModelStats={requests:0,checkMs:[],contractMs:0};
    let closed=false;const exited=new Promise<void>(resolve=>worker.once('exit',()=>resolve()));
    try{
        await new Promise<void>((resolve,reject)=>{
            const cleanup=()=>{
                worker.off('message',onMessage);
                worker.off('error',onError);
                worker.off('exit',onExit);
            };
            const onMessage=(message:{ready?:boolean;error?:string})=>{
                cleanup();
                if(message?.ready)resolve();
                else reject(Error(message?.error??'Model worker failed to initialize'));
            };
            const onError=(error:Error)=>{cleanup();reject(error);};
            const onExit=(code:number)=>{cleanup();reject(Error('Model worker exited during initialization with code '+code));};
            worker.on('message',onMessage);
            worker.once('error',onError);
            worker.once('exit',onExit);
        });
    }catch(error){
        closed=true;
        await worker.terminate();
        await exited;
        throw error;
    }
    function request(method:string,input:unknown,origins:InputOrigin[]=[]):any{
        if(closed)throw Error('Model bridge is closed');
        Atomics.store(state,0,0);worker.postMessage({method,input,origins});
        if(Atomics.wait(state,0,0,60000)==='timed-out'){
            const timeout=new ModelAbiTimeout((input as {method?:string}).method??method);
            stats.timeout=timeout;
            closed=true;
            void worker.terminate();
            throw timeout;
        }
        const response=JSON.parse(new TextDecoder().decode(bytes.subarray(0,Atomics.load(state,1))));
        stats.requests++;
        if(response.error){if(Array.isArray(response.error))throw new ModelCheckFailure(response.error);throw Error(modelErrorText(response.error));}return response.value;
    }
    return buildModelBridge(request, createHash('sha256').update(artifactBytes).update(dialect).digest('hex'), dialect, stats, async ()=>{
        if(!closed){closed=true;worker.postMessage({close:true});}
        await exited;
    },undefined,undefined,undefined,catalog);
}

export interface WasmGcKnowledgePayload {
    knowledge: unknown;
    polymorphic_references?: unknown;
    abstract_dataset_unions?: unknown;
    virtual_subdatasets?: unknown;
    relation_paths?: unknown;
    contractModel: ModelCheckPort;
}

type ModelContractPayload = {
    supports_literal_false?:boolean;
    cast_targets?:{target:string;source:string;dimensions:{name:string;type_name:string}[];measures:{name:string;type_name:string}[]}[];
    contract_id:string;
    abi_version:string;
    datasets:WireDataset[];
    relations:(Omit<RelationSymbol,'kind'>&{from_role?:string|null;to_role?:string|null})[];
    types:{name:string;logical:string;storage:string;preferred?:boolean}[];
    codec_module:string;
    virtual_subdatasets?:unknown;
    abstract_dataset_unions?:unknown;
    relation_paths?:unknown;
};

async function parseContractModel(
    contract:ModelContractPayload,
    implementationId:string,
    check_type:ModelCheckPort['check_type'],
    expandUnion:ModelCheckPort['expandUnion'],
    overrides?:{virtualSubDatasets?:unknown;abstractDatasetUnions?:unknown;relationPaths?:unknown},
){
    if(contract.abi_version!==MODEL_ABI_VERSION)throw Error('Unsupported model proof ABI '+contract.abi_version);
    const resolvedVirtualSubDatasets=overrides?.virtualSubDatasets??contract.virtual_subdatasets;
    const resolvedAbstractDatasetUnions=overrides?.abstractDatasetUnions??contract.abstract_dataset_unions;
    const resolvedRelationPaths=overrides?.relationPaths??contract.relation_paths;
    function scalar(name:string):Type{return sharedTypes[name]??{kind:'scalar',name};}
    const types:Record<string,Type>=Object.create(null),businessTypes=new Map<string,Type>(),resolvingMeans=new Set<string>();
    let meanResults:Record<string,{logical:string;storage:string}>;
    let codecs:Record<string,ValueCodec>,presentations:Record<string,Type["presentation"]>,semantics:Record<string,{identity?:string;semantic?:string;conversion_unit?:Type["conversionUnit"]}>;
    function business(logical:string,physical:string):Type{
        const key=logical+'@'+physical;
        if(resolvingMeans.has(key))throw Error('Cyclic model mean result type '+key);
        const previous=businessTypes.get(key);
        if(previous)return previous;
        const primary=Object.hasOwn(primaryCodecs,logical);
        if(['EpochMillis','DateTimeUtc','DateTimeTz'].includes(logical)||(primary&&['EpochMillis','DateTimeUtc'].includes(physical))){
            const wire=physical==='EpochMillis'?'EpochMillis':physical==='DateTimeUtc'?'DateTimeUtc':logical==='DateTimeTz'?'String':'DateTimeUtc';
            const published:Type={...sharedTypes.Instant,wireStorage:wire,codec:instantWireCodec(physical==='EpochMillis'?'EpochMillis':'DateTimeUtc'),modelLogical:logical};
            businessTypes.set(key,published);
            return published;
        }
        const base=scalar(physical);
        const sharedQuant=Object.hasOwn(sharedTypes,logical)&&sharedTypes[logical].kind==='nominal'?sharedTypes[logical]:undefined;
        const codec=primary?primaryCodecs[physical]:codecs[key]??sharedQuant?.codec;
        if(!codec)throw Error('Missing model type codec '+key);
        const metadata=semantics?.[key],shared=metadata?.identity?sharedTypes[metadata.identity]:sharedQuant;
        if(metadata?.identity&&!shared)throw Error('Unknown shared ontology type '+metadata.identity);
        if(shared&&JSON.stringify(shared.codec?.operations)!==JSON.stringify(codec.operations))throw Error('Shared type calculation contract mismatch '+metadata!.identity);
        const semantic=metadata?.semantic,presentation=presentations?.[key];
        const type:Type=shared??(primary?{...base,codec}:{kind:'nominal',name:logical,inner:base,codec,...(semantic!=null?{semantic}:{}),...(presentation!=null?{presentation}:{})});
        const conversionUnit=metadata?.conversion_unit??type.conversionUnit;
        const published={...type,modelLogical:logical,...(conversionUnit!=null?{conversionUnit}:{})};
        businessTypes.set(key,published);
        const mean=meanResults?.[key];
        if(mean){resolvingMeans.add(key);try{published.meanResult=business(mean.logical,mean.storage);}finally{resolvingMeans.delete(key);}}
        return published;
    }
    // Trusted model build output; .dari text is never executed as JavaScript.
    const generated=await import('data:text/javascript;base64,'+Buffer.from(contract.codec_module).toString('base64'));
    const mappings:Record<string,{cases:{name:string;wires:unknown[]}[]}>=generated.mappings??{};
    codecs=generated.createCodecs(primaryCodecs);presentations=generated.presentations;semantics=generated.semantics;meanResults=generated.meanResults??{};
    if(!presentations||!semantics)throw Error('Model must publish independent semantic and presentation contracts');
    for(const t of contract.types){
        types[t.name]=business(t.logical,t.storage);
        if(t.preferred!==false&&types[t.name].kind==='nominal'&&!Object.hasOwn(sharedTypes,types[t.name].name??''))types[t.name].displayName=t.name;
    }
    const typesByLogical=new Map(Object.values(types).map(type=>[type.modelLogical,type]));
    for(const type of typesByLogical.values()){
        const reference=/^Reference\(([^()]+)\)$/.exec(type.modelLogical??'');
        if(!reference)continue;
        const target=typesByLogical.get(reference[1]);
        type.displayName='Reference('+(target?show(target):reference[1])+')';
    }
    function withMeasure(type:Type,measure?:WireMeasure|null):Type{
        if(!measure||typeof measure.quant!=='string'||measure.quant==='Scalar')return type;
        const shared=Object.hasOwn(sharedTypes,measure.quant)?sharedTypes[measure.quant]:undefined;
        if(!shared||shared.kind!=='nominal')return type;
        const inner=type.kind==='scalar'?type:shared.inner!;
        const operations=Array.isArray(measure.calculations)?measure.calculations:shared.codec?.operations;
        return {
            ...shared,
            inner,
            codec:operations?Object.freeze({...(inner.codec??shared.codec!),operations}):(inner.codec??shared.codec!),
            modelLogical:measure.quant,
            measure:{metric:measure.metric,quant:measure.quant},
        };
    }
    const datasets:Record<string,DatasetSymbol>=Object.create(null);
    const datasetIds=new Set(contract.datasets.map(dataset=>dataset.id));
    const subsets=resolvedVirtualSubDatasets===undefined?undefined:readSubsets(resolvedVirtualSubDatasets,id=>datasetIds.has(id));
    for(const item of contract.datasets){
        const parent=subsets?.get(item.id)?.parent;
        const members:Record<string,MemberSymbol>=Object.create(null);
        for(const m of item.members){
            if(Object.hasOwn(members,m.symbol))throw Error('Ambiguous published model member '+item.symbol+'.'+m.symbol);
            const type=withMeasure(business(m.logical,m.storage),m.measure);
            const capabilities=m.filters===undefined?undefined:{projectable:m.projectable!,groupable:m.groupable!,filters:m.filters,orderable:m.orderable!};
            const mapping=mappings[item.id+'/'+m.id]??(parent?mappings[parent+'/'+m.id]:undefined);
            const counts=mapping?.cases.map(entry=>[entry.name,entry.wires.length]);
            members[m.symbol]={...(counts?{variantSourceCounts:Object.fromEntries(counts)}:{}),capabilities,...(m.observation?{observation:true}:{}),sumSource:m.sum_source??undefined,kind:m.kind,id:m.id,symbol:m.symbol,owner:item.id,type:m.nullable?{kind:'option',inner:type}:type};
        }
        if(Object.hasOwn(datasets,item.symbol))throw Error('Ambiguous published Dataset '+item.symbol);
        datasets[item.symbol]={kind:'dataset',id:item.id,symbol:item.symbol,rowType:item.row_type??undefined,grainKeys:item.grain_keys??undefined,identityKeys:item.identity_keys??undefined,identityAttributes:item.identity_attributes??undefined,identityTargets:item.identity_targets,dimensions:item.dimensions,members};
    }
    const castTargets = new Map<string, NonNullable<ModelCheckPort['castTargets']> extends ReadonlyMap<string,infer Target> ? Target : never>();
    for(const {target,source,dimensions,measures} of contract.cast_targets??[]){
        const existing=castTargets.get(target);
        if(existing)existing.sources.push(source);
        else castTargets.set(target,{
            sources:[source],
            dimensions:dimensions.map(dimension=>{
                const storageFor=(name:string)=>name==='EpochMillis'?'EpochMillis':name==='DateTimeUtc'?'DateTimeUtc':name==='DateTimeTz'?'String':undefined;
                if(['EpochMillis','DateTimeUtc','DateTimeTz'].includes(dimension.type_name))return {...dimension,type_name:'Instant',wire_storage:storageFor(dimension.type_name)};
                const opt=/^Option\((EpochMillis|DateTimeUtc|DateTimeTz)\)$/.exec(dimension.type_name);
                if(opt)return {...dimension,type_name:'Option(Instant)',wire_storage:storageFor(opt[1])};
                const logical='types/'+encodeURIComponent(dimension.type_name);
                const symbol=target.slice(0,target.lastIndexOf('::')+2)+dimension.type_name.split('::').at(-1);
                const type=types[symbol];
                return {...dimension,type_name:type?.modelLogical===logical?symbol:dimension.type_name};
            }),
            measures
        });
    }
    const relations=contract.relations.map(r=>({...r,...(r.from_role?{fromRole:r.from_role}:{}),...(r.to_role?{toRole:r.to_role}:{}),kind:'relation' as const}));
    const model:ModelCheckPort={
        ...(resolvedAbstractDatasetUnions===undefined?{}:{abstractDatasetUnions:readUnionSets(resolvedAbstractDatasetUnions,id=>datasetIds.has(id))}),
        ...(subsets?{virtualSubDatasets:subsets}:{}),
        expandUnion,
        contractId:contract.contract_id,
        supportsLiteralFalse:contract.supports_literal_false===true,
        identityLifts:contract.datasets.flatMap(dataset=>dataset.identity_lifts??[]),
        implementationId,
        datasets,types,castTargets,
        relations:Object.fromEntries(relations.filter(r=>!r.inherited_from||r.symbol.includes('::')).map(r=>[r.symbol,r])),
        inheritedRelations:relations.filter(r=>r.inherited_from),
        check_type,
    };
    if(resolvedRelationPaths!==undefined){
        for(const path of readRelationPaths(resolvedRelationPaths)){
            const {from,to,symbol,paths}=path;
            if(model.relations![symbol])throw Error('Duplicate relation '+symbol);
            for(const [left,right] of paths){
                const first=model.relations![left],second=model.relations![right];
                if(!first||!second||first.paths||second.paths||first.from!==from||second.to!==to||first.to!==second.from)
                    throw Error('Invalid path endpoints for '+symbol);
            }
            model.relations![symbol]={id:symbol,symbol,kind:'relation',from,to,...(path.fromRole?{fromRole:path.fromRole}:{}),...(path.toRole?{toRole:path.toRole}:{}),fromCardinality:'Many0',toCardinality:'Many0',paths};
        }
    }
    return {model,codecs,business,withMeasure,resolvedVirtualSubDatasets,resolvedAbstractDatasetUnions,resolvedRelationPaths};
}

export async function fetchWasmGcKnowledge(artifact:string):Promise<WasmGcKnowledgePayload>{
    accessSync(artifact);
    const artifactBytes=readFileSync(artifact);
    const implementationId=createHash('sha256').update(artifactBytes).digest('hex');
    const worker=new Worker(new URL('./model-worker.mjs',import.meta.url),{execArgv:[],workerData:{artifact:pathResolve(artifact),wasmGc:true}});
    const exited=new Promise<void>(resolve=>worker.once('exit',()=>resolve()));
    try{
        await new Promise<void>((resolve,reject)=>{
            const cleanup=()=>{
                worker.off('message',onMessage);
                worker.off('error',onError);
                worker.off('exit',onExit);
            };
            const onMessage=(message:{ready?:boolean;error?:string})=>{
                cleanup();
                if(message?.ready)resolve();
                else reject(Error(message?.error??'Model worker failed to initialize'));
            };
            const onError=(error:Error)=>{cleanup();reject(error);};
            const onExit=(code:number)=>{cleanup();reject(Error('Model worker exited during initialization with code '+code));};
            worker.on('message',onMessage);
            worker.once('error',onError);
            worker.once('exit',onExit);
        });
        const send=<T>(id:number,method:string):Promise<T>=>new Promise<T>((resolve,reject)=>{
            const timer=setTimeout(()=>{reject(new ModelAbiTimeout(method));},60000);
            const cleanup=()=>{
                clearTimeout(timer);
                worker.off('message',onMessage);
                worker.off('error',onError);
                worker.off('exit',onExit);
            };
            const onMessage=(message:{id?:number;response?:{value?:T;error?:unknown}})=>{
                if(message?.id!==id||!message.response)return;
                cleanup();
                if(message.response.error)reject(Error(modelErrorText(message.response.error)));
                else if(!message.response.value)reject(Error(`Model ${method} response was empty`));
                else resolve(message.response.value);
            };
            const onError=(error:Error)=>{cleanup();reject(error);};
            const onExit=(code:number)=>{cleanup();reject(Error('Model worker exited with code '+code));};
            worker.on('message',onMessage);
            worker.once('error',onError);
            worker.once('exit',onExit);
            worker.postMessage({id,method:'ontology/model',input:{method,input:{}}});
        });
        const payload=await send<Omit<WasmGcKnowledgePayload,'contractModel'>>(1,'knowledge');
        const contract=await send<ModelContractPayload>(2,'contract');
        const parsed=await parseContractModel(
            contract,
            implementationId,
            ()=>{throw Error('Read-only knowledge contractModel cannot execute check_type');},
            ()=>{throw Error('Read-only knowledge contractModel cannot execute expandUnion');},
            {
                virtualSubDatasets:payload.virtual_subdatasets,
                abstractDatasetUnions:payload.abstract_dataset_unions,
                relationPaths:payload.relation_paths,
            },
        );
        return {...payload,contractModel:parsed.model};
    }finally{
        worker.postMessage({close:true});
        await Promise.race([exited,new Promise(resolve=>setTimeout(resolve,1000))]);
        await worker.terminate();
    }
}

type RequestModel = (method:string,input:unknown,origins?:InputOrigin[],digest?:string)=>any;
export type ModelProofs = ReturnType<Awaited<ReturnType<typeof buildModelBridge>>['proofs']>;

async function buildModelBridge(request:RequestModel,implementationId:string,dialect:ModelDialect,
    stats:ModelStats={requests:0,checkMs:[],contractMs:0},close=async()=>{},virtualSubDatasets?:unknown,abstractDatasetUnions?:unknown,relationPaths?:unknown,catalog?:unknown[]){
    const expansions=new Map<string,UnionBranch[]>();
    let templates:Map<string,WireTemplate>|undefined;
    const started=performance.now();
    let contract:ModelContractPayload;
    let parsed:Awaited<ReturnType<typeof parseContractModel>>;
    try{
        contract=request('ontology/model',{method:'contract',input:{}});
        parsed=await parseContractModel(
            contract,
            implementationId,
            (intent:IntentType,encoded:EncodedIntent)=>{
                const start=performance.now();
                const checked:WireTemplate=request('ontology/model',{method:'transform',input:{intent:encoded.wire,dialect}},encoded.origins.map(o=>({...o,path:['input','intent',...o.path]})),encoded.digest);
                templates?.set(encoded.digest,checked);
                stats.checkMs.push(performance.now()-start);
                const fields:Record<string,Type>=Object.create(null);
                for(const c of checked.columns){const t=parsed.withMeasure(parsed.business(c.logical,c.type),c.measure);fields[c.name]=c.nullable?{kind:'option',inner:t}:t;}
                const keyColumns=checked.key_columns??undefined;
                if(keyColumns&&(new Set(keyColumns).size!==keyColumns.length||keyColumns.some(name=>!Object.hasOwn(fields,name))))throw Error('Invalid model result key');
                return {element:{kind:'schema',fields},container:checked.container,receipt:checked.receipt,hasTotal:typeof checked.total_sql==='string'&&(checked.container==='table'||checked.container==='viewport'),minRows:typeof checked.min_rows==='number'?checked.min_rows:0,maxRows:checked.pivot?.max_rows??checked.max_rows??undefined,keyColumns,pivot:checked.pivot??undefined,viewport:checked.viewport??undefined,boundaryTie:checked.boundary_tie?{limit:checked.boundary_tie.limit,keys:checked.boundary_tie.keys,displayKeys:checked.boundary_tie.display_keys}:undefined,pivotColumnBound:checked.pivot_column_bound??undefined,plan:{checked,constants:encoded.constants,parameterTypes:encoded.parameterTypes}};
            },
            (input)=>{
                const key=JSON.stringify(input);
                const result=request('ontology/model',{method:'expand_union',input},[],key);
                if(templates)expansions.set(key,result);
                return result;
            },
            {virtualSubDatasets,abstractDatasetUnions,relationPaths},
        );
    }catch(e){await close();throw e;}
    stats.contractMs=performance.now()-started;
    const {model,codecs,resolvedVirtualSubDatasets,resolvedAbstractDatasetUnions,resolvedRelationPaths}=parsed;
    const displayLabels=await readDisplayLabels(catalog?{labels:catalog}:undefined,model.datasets).catch(async e=>{await close();throw e});
    if(displayLabels)model.displayLabels=displayLabels;
    function bind(plan:unknown,parameters:unknown[],total=false,bindingTypes?:string[],viewport?:import('../../dari-core/src/model.ts').ViewportSlice){
            const {checked,constants,parameterTypes}=plan as {checked:WireTemplate;constants:Map<number,unknown>;parameterTypes:Map<number,Type>};
            const bindings:any[]=[];
            const vpSlice=!total&&checked.viewport?(viewport??{limit:checked.viewport.default_limit,offset:0}):undefined;
            if(vpSlice&&checked.viewport){
                if(!Number.isSafeInteger(vpSlice.limit)||vpSlice.limit<1||vpSlice.limit>checked.viewport.max_limit)throw Error('Viewport limit out of bounds: '+vpSlice.limit);
                if(!Number.isSafeInteger(vpSlice.offset)||vpSlice.offset<0)throw Error('Viewport offset must be a non-negative integer: '+vpSlice.offset);
            }
            function append(value:unknown,type?:Type){
                bindings.push(value);
                if(!bindingTypes)return;
                if(type)bindingTypes.push(storage(type).type);
                else if(typeof value==='string')bindingTypes.push('String');
                else if(typeof value==='boolean')bindingTypes.push('Bool');
                else if(typeof value==='number')bindingTypes.push(Number.isInteger(value)?'Int':'Float');
                else bindingTypes.push('Unknown');
            }
            // Scan SQL tokens: placeholders in quoted text/comments are not bindings.
            // PostgreSQL reuses `$n` handles, SQLite renders `?n` handles, and the protocol
            // adds `:__dari_n` parameters; UQL additionally renders bare positional `?` whose
            // values come from the occurrence-ordered `allocated` array in text order.
            const template=total?checked.total_sql:checked.sql;
            if(!template)throw Error('Model transform contradicts published total row count capability');
            const positional=dialect==='Uql';
            const pattern=positional
                ?/'(?:''|[^'])*'|"(?:""|[^"])*"|`(?:``|[^`])*`|--[^\n]*|\/\*[\s\S]*?\*\/|[?$](\d+)|:__dari_(?:epoch_)?(\d+)|:__dari_viewport_(limit|offset)|\?/g
                :/'(?:''|[^'])*'|"(?:""|[^"])*"|--[^\n]*|\/\*[\s\S]*?\*\/|[?$](\d+)|:__dari_(\d+)|:__dari_viewport_(limit|offset)/g;
            const bindSql=(template:string, allocated:NonNullable<WireTemplate["bindings"]>):string=>{
                const positions=new Map<string,number>();
                let occurrences=0;
                const sql=template.replace(pattern,(token,constant,parameter,viewportParam)=>{
                if(viewportParam!==undefined){
                    if(!vpSlice)throw Error('Unexpected viewport parameter in non-viewport query');
                    const value=viewportParam==='limit'?vpSlice.limit:vpSlice.offset;
                    append(value,sharedTypes.Int);
                    positions.set(token,bindings.length);
                    return dialect==='Postgres'?'$'+bindings.length:'?';
                }
                if(constant===undefined&&parameter===undefined){
                    if(!positional||token!=='?')return token;
                    if(occurrences>=allocated.length)throw Error('Model transform contradicts published UQL bindings');
                    append(allocated[occurrences++]);
                    return '?';
                }
                const position=positions.get(token);
                if(dialect==='Postgres'&&position!==undefined)return '$'+position;
                const index=Number(parameter);
                const value=constant!==undefined?allocated[Number(constant)-1]:constants.has(index)?constants.get(index):parameters[index];
                if(value===undefined)throw Error('Missing model binding');
                let type=parameterTypes.get(index);
                const epoch=token.startsWith(':__dari_epoch_');
                if(epoch && (!type || (storage(type).type!=='DateTimeUtc' && type.name!=='Instant')))throw Error('Expected an Instant binding');
                const epochType:Type={...sharedTypes.Instant,wireStorage:'EpochMillis',codec:instantWireCodec('EpochMillis')};
                if(value instanceof DeferredParameter){
                    append(value,epoch?epochType:type);
                    positions.set(token,bindings.length);
                    return dialect==='Postgres'?'$'+bindings.length:'?';
                }
                if(type?.kind==='option')type=type.inner;
                const unwrapped=value?.tag==='None'?null:value?.tag==='Some'?value.value:value;
                let encoded=unwrapped;
                if(parameter!==undefined&&unwrapped!==null&&type?.codec){
                    try{
                        encoded=type.codec.encode(unwrapped);
                    }catch(error){
                        const actual=typeof unwrapped==='number'
                            ? Number.isSafeInteger(unwrapped)?'Int':'Float'
                            : typeof unwrapped==='string'?'String'
                            : typeof unwrapped==='boolean'?'Bool'
                            : Array.isArray(unwrapped)?'Array':'Object';
                        const expected=show(type);
                        const detail=error instanceof Error&&error.message!=='invalid model scalar'
                            ? ' ('+error.message+')' : '';
                        throw new TypeError('远端查询参数 '+(index+1)+' 无法编码为 '+expected+'，实际值类型为 '+actual+detail,{cause:error});
                    }
                }
                const nativeBoolean = (dialect === 'Postgres' || positional) &&
                    typeof unwrapped === 'boolean' && type?.name === 'Bool';
                if(epoch){
                    const millis=encoded===null?null:typeof encoded==='number'?encoded:Date.parse(String(encoded));
                    if(millis!==null&&!Number.isSafeInteger(millis))throw Error('Invalid Instant binding');
                    append(millis,epochType);
                }else append(nativeBoolean ? unwrapped : encoded,type);
                positions.set(token,bindings.length);
                return dialect==='Postgres'?'$'+bindings.length:'?';
                });
                if(positional&&occurrences!==allocated.length)throw Error('Model transform contradicts published UQL bindings');
                return sql;
            };
            const statement=(source:Statement)=>[...(source.prefix??[]),source]
                .map(part=>bindSql(part.sql,part.bindings??[])).join('');
            const sql=statement({...checked,sql:template,bindings:total?checked.total_bindings??checked.bindings:checked.bindings});
            const rankSql=checked.pivot_rank?statement(checked.pivot_rank):undefined;
            return {sql,rankSql,bindings,columns:checked.columns.map(({logical,...column})=>column),max_rows:checked.pivot?.max_rows??checked.max_rows??undefined,pivot:checked.pivot??undefined,boundary_tie:total?undefined:(checked.boundary_tie??undefined)};
    }
    return {model,bind,stats,contract,codecs,codecModuleSource:contract.codec_module,
        proofs(){return {...(displayLabels&&{displayLabels}),contract,implementationId,dialect,virtualSubDatasets:resolvedVirtualSubDatasets,abstractDatasetUnions:resolvedAbstractDatasetUnions,relationPaths:resolvedRelationPaths,expansions:[...expansions],templates:[...(templates??[])]};},
        startProofs(){expansions.clear();templates=new Map();},
        resetProofs(){templates=undefined;},
        checkWire(intentJson:string):WireTemplate{return request('ontology/model',{method:'transform',input:{intent:JSON.parse(intentJson),dialect}});},
        close};
}


export function replayModel(proofs:ModelProofs){
    const templates=new Map(proofs.templates);
    return buildModelBridge((_method,input:any,_origins,digest)=>{
        if(input.method==='contract')return proofs.contract;
        if(input.method==='expand_union'){
            const branches=new Map(proofs.expansions).get(digest!);
            if(!branches)throw Error('Missing abstract union proof');
            return branches;
        }
        const template=digest===undefined?undefined:templates.get(digest);
        if(!template)throw Error('Missing checked model template for this intent');
        return template;
    },proofs.implementationId,proofs.dialect,undefined,undefined,proofs.virtualSubDatasets,proofs.abstractDatasetUnions,proofs.relationPaths,proofs.displayLabels);
}
