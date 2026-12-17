import {readRelationPaths} from './relation-paths.ts';
import type {UnionBranch,GroupingDimension,IdentityTarget,IdentityLift} from "../../dari-core/src/model.ts";
import {readUnionSets} from './abstract-dataset-unions.ts';
import {readBuildInformation} from './service-metadata.ts';
import {readDisplayLabels,readPresentationCatalog} from './display-labels.ts';
import {readSubsets} from './virtual-subdatasets.ts';
import {modelErrorText,ModelCheckFailure,type InputOrigin} from '@local/dari-core';
import {DeferredParameter,sharedTypes,show,storage} from '@local/dari-core';
import {Worker} from 'node:worker_threads';
import {accessSync,readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {resolve as pathResolve} from 'node:path';
import type {ModelCheckPort,IntentType,MemberSymbol,DatasetSymbol,RelationSymbol,ResultColumn,ValueCodec} from '@local/dari-core';
import {MODEL_ABI_VERSION,type EncodedIntent,type ProofReceipt} from '@local/dari-core';
import type {Type} from '@local/dari-core';
import {primaryCodecs} from '@local/dari-core/codecs';
import type {ModelDialect} from './dialect.ts';

type WireMember={id:string;symbol:string;kind:'dimension'|'measure';logical:string;storage:string;nullable:boolean;observation?:boolean;sum_source?:string|null}&Partial<import("../../dari-core/src/model.ts").MemberCapabilities>;
type WireDataset={id:string;symbol:string;row_type?:string|null;identity_keys?:string[]|null;grain_keys?:string[]|null;identity_attributes?:string[]|null;identity_targets?:IdentityTarget[];identity_lifts?:IdentityLift[];dimensions?:GroupingDimension[];members:WireMember[]};
type Fragment={sql:string;bindings?:any[]|null};
type Statement=Fragment&{prefix?:Fragment[]|null};
type WireTemplate=Statement&{pivot_column_bound?:number|null;pivot_rank?:Statement|null;pivot?:import('../../dari-core/src/model.ts').PivotOptions|null;container:'table'|'option';receipt:ProofReceipt;sql:string;total_sql?:string|null;total_bindings?:any[]|null;bindings?:any[]|null;columns:(ResultColumn&{logical:string})[];max_rows:number|null;key_columns?:string[]|null};
export async function openModel(artifact:string,dialect:ModelDialect='Sqlite',loadPresentation=true){
    accessSync(artifact);
    const artifactBytes=readFileSync(artifact);
    const metadata=readBuildInformation(artifactBytes);
    const digest=createHash('sha256').update(artifactBytes);
    const catalog=loadPresentation?readPresentationCatalog(artifact,digest.copy().digest('hex')):undefined;
    const labels=metadata && Object.hasOwn(metadata,'ontology.display_labels')
        ? {declarations:metadata['ontology.display_labels'],knowledge:metadata['ontology.knowledge'],catalog}
        : catalog?{labels:catalog}:undefined;
    const virtualSubDatasets=metadata?.["ontology.virtual_subdatasets"];
    const abstractDatasetUnions=metadata?.["ontology.abstract_dataset_unions"];
    const buffer=new SharedArrayBuffer(8+8*1024*1024),state=new Int32Array(buffer,0,2),bytes=new Uint8Array(buffer,8);
    const worker=new Worker(new URL('./model-worker.mjs',import.meta.url),{execArgv:[],workerData:{buffer,artifact:pathResolve(artifact)}});
    const stats={requests:0,checkMs:[] as number[],contractMs:0};
    let closed=false;const exited=new Promise<void>(resolve=>worker.once('exit',()=>resolve()));
    function request(method:string,input:unknown,origins:InputOrigin[]=[]):any{
        if(closed)throw Error('Model bridge is closed');
        Atomics.store(state,0,0);worker.postMessage({method,input,origins});
        if(Atomics.wait(state,0,0,60000)==='timed-out'){closed=true;void worker.terminate();throw Error('Model ABI request timed out');}
        const response=JSON.parse(new TextDecoder().decode(bytes.subarray(0,Atomics.load(state,1))));
        stats.requests++;
        if(response.error){if(Array.isArray(response.error))throw new ModelCheckFailure(response.error);throw Error(modelErrorText(response.error));}return response.value;
    }
    return buildModelBridge(request, digest.update(dialect).digest('hex'), dialect, stats, async ()=>{
        if(!closed){closed=true;worker.postMessage({close:true});}
        await exited;
    }, virtualSubDatasets, abstractDatasetUnions,metadata?.["ontology.relation_paths"],labels);
}

type RequestModel = (method:string,input:unknown,origins?:InputOrigin[],digest?:string)=>any;
export type ModelProofs = ReturnType<Awaited<ReturnType<typeof buildModelBridge>>['proofs']>;

async function buildModelBridge(request:RequestModel,implementationId:string,dialect:ModelDialect,
    stats={requests:0,checkMs:[] as number[],contractMs:0},close=async()=>{},virtualSubDatasets?:unknown,abstractDatasetUnions?:unknown,relationPaths?:unknown,
    labelSource?:Parameters<typeof readDisplayLabels>[0]){
    const expansions=new Map<string,UnionBranch[]>();
    let templates:Map<string,WireTemplate>|undefined;
    function scalar(name:string):Type{return sharedTypes[name]??{kind:'scalar',name};}
    const types:Record<string,Type>=Object.create(null),businessTypes=new Map<string,Type>(),resolvingMeans=new Set<string>();
    let meanResults:Record<string,{logical:string;storage:string}>;
    let codecs:Record<string,ValueCodec>,presentations:Record<string,Type["presentation"]>,semantics:Record<string,{identity?:string;semantic?:string}>;
    function business(logical:string,physical:string):Type{
        const key=logical+'@'+physical;
        if(resolvingMeans.has(key))throw Error('Cyclic model mean result type '+key);
        const previous=businessTypes.get(key);
        if(previous)return previous;
        const base=scalar(physical);
        const primary=Object.hasOwn(primaryCodecs,logical);
        const codec=primary?primaryCodecs[physical]:codecs[key];
        if(!codec)throw Error('Missing model type codec '+key);
        const metadata=semantics?.[key],shared=metadata?.identity?sharedTypes[metadata.identity]:undefined;
        if(metadata?.identity&&!shared)throw Error('Unknown shared ontology type '+metadata.identity);
        if(shared&&JSON.stringify(shared.codec?.operations)!==JSON.stringify(codec.operations))throw Error('Shared type calculation contract mismatch '+metadata!.identity);
        const type:Type=shared??(primary?{...base,codec}:{kind:'nominal',name:logical,inner:base,codec,semantic:metadata?.semantic??undefined,presentation:presentations?.[key]??undefined});
        const published={...type,modelLogical:logical};
        businessTypes.set(key,published);
        const mean=meanResults?.[key];
        if(mean){resolvingMeans.add(key);try{published.meanResult=business(mean.logical,mean.storage);}finally{resolvingMeans.delete(key);}}
        return published;
    }
    const started=performance.now();
    let mappings:Record<string,{cases:{name:string;wires:unknown[]}[]}>;
    let contract:{supports_literal_false?:boolean;cast_targets?:{target:string;source:string;dimensions:{name:string;type_name:string}[];measures:{name:string;type_name:string}[]}[];contract_id:string;abi_version:string;datasets:WireDataset[];relations:Omit<RelationSymbol,'kind'>[];types:{name:string;logical:string;storage:string;preferred?:boolean}[];codec_module:string};
    try{
        contract=request('ontology/model',{method:'contract',input:{}});
        if(contract.abi_version!==MODEL_ABI_VERSION)throw Error('Unsupported model proof ABI '+contract.abi_version);
        // Trusted model build output; .dari text is never executed as JavaScript.
        const generated=await import('data:text/javascript;base64,'+Buffer.from(contract.codec_module).toString('base64'));
        mappings=generated.mappings??{};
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
    }catch(e){await close();throw e;}
    stats.contractMs=performance.now()-started;
    const datasets:Record<string,DatasetSymbol>=Object.create(null);
    const datasetIds=new Set(contract.datasets.map(dataset=>dataset.id));
    const subsets=virtualSubDatasets===undefined?undefined:readSubsets(virtualSubDatasets,id=>datasetIds.has(id));
    for(const item of contract.datasets){
        const parent=subsets?.get(item.id)?.parent;
        const members:Record<string,MemberSymbol>=Object.create(null);
        for(const m of item.members){
            if(Object.hasOwn(members,m.symbol))throw Error('Ambiguous published model member '+item.symbol+'.'+m.symbol);
            const type=business(m.logical,m.storage);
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
                const logical='types/'+encodeURIComponent(dimension.type_name);
                const symbol=target.slice(0,target.lastIndexOf('::')+2)+dimension.type_name.split('::').at(-1);
                const type=types[symbol];
                return {...dimension,type_name:type?.modelLogical===logical?symbol:dimension.type_name};
            }),
            measures
        });
    }
    const displayLabels=await readDisplayLabels(labelSource,datasets).catch(async error=>{await close();throw error;});
    const relations=contract.relations.map(r=>({...r,kind:'relation' as const}));
    const model:ModelCheckPort={
        ...(displayLabels && {displayLabels}),
        ...(abstractDatasetUnions===undefined?{}:{abstractDatasetUnions:readUnionSets(abstractDatasetUnions,id=>datasetIds.has(id))}),
        ...(subsets?{virtualSubDatasets:subsets}:{}),
        expandUnion(input){
            const key=JSON.stringify(input);
            const result=request('ontology/model',{method:'expand_union',input},[],key);
            if(templates)expansions.set(key,result);
            return result;
        },
        contractId:contract.contract_id,
        supportsLiteralFalse:contract.supports_literal_false===true,
        identityLifts:contract.datasets.flatMap(dataset=>dataset.identity_lifts??[]),
        implementationId,
        datasets,types,castTargets,
        relations:Object.fromEntries(relations.filter(r=>!r.inherited_from).map(r=>[r.symbol,r])),
        inheritedRelations:relations.filter(r=>r.inherited_from),
        check_type(intent:IntentType,encoded:EncodedIntent){
            const start=performance.now();
            const checked:WireTemplate=request('ontology/model',{method:'transform',input:{intent:encoded.wire,dialect}},encoded.origins.map(o=>({...o,path:['input','intent',...o.path]})),encoded.digest);
            templates?.set(encoded.digest,checked);
            stats.checkMs.push(performance.now()-start);
            const fields:Record<string,Type>=Object.create(null);
            for(const c of checked.columns){const t=business(c.logical,c.type);fields[c.name]=c.nullable?{kind:'option',inner:t}:t;}
            const keyColumns=checked.key_columns??undefined;
            if(keyColumns&&(new Set(keyColumns).size!==keyColumns.length||keyColumns.some(name=>!Object.hasOwn(fields,name))))throw Error('Invalid model result key');
            return {element:{kind:'schema',fields},container:checked.container,receipt:checked.receipt,hasTotal:typeof checked.total_sql==='string'&&checked.container==='table',maxRows:checked.pivot?.max_rows??checked.max_rows??undefined,keyColumns,pivot:checked.pivot??undefined,pivotColumnBound:checked.pivot_column_bound??undefined,plan:{checked,constants:encoded.constants,parameterTypes:encoded.parameterTypes}};
        }
    };
    if(relationPaths!==undefined){
        try {
            for(const path of readRelationPaths(relationPaths)){
                const {from,to,symbol,paths}=path;
                if(model.relations![symbol])throw Error('Duplicate relation '+symbol);
                for(const [left,right] of paths){
                    const first=model.relations![left],second=model.relations![right];
                    if(!first||!second||first.paths||second.paths||first.from!==from||second.to!==to||first.to!==second.from)
                        throw Error('Invalid path endpoints for '+symbol);
                }
                model.relations![symbol]={id:symbol,symbol,kind:'relation',from,to,fromCardinality:'Many0',toCardinality:'Many0',paths};
            }
        }catch(error){await close();throw error;}
    }
    function bind(plan:unknown,parameters:unknown[],total=false,bindingTypes?:string[]){
            const {checked,constants,parameterTypes}=plan as {checked:WireTemplate;constants:Map<number,unknown>;parameterTypes:Map<number,Type>};
            const bindings:any[]=[];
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
                ?/'(?:''|[^'])*'|"(?:""|[^"])*"|`(?:``|[^`])*`|--[^\n]*|\/\*[\s\S]*?\*\/|[?$](\d+)|:__dari_(?:epoch_)?(\d+)|\?/g
                :/'(?:''|[^'])*'|"(?:""|[^"])*"|--[^\n]*|\/\*[\s\S]*?\*\/|[?$](\d+)|:__dari_(\d+)/g;
            const bindSql=(template:string, allocated:NonNullable<WireTemplate["bindings"]>):string=>{
                const positions=new Map<string,number>();
                let occurrences=0;
                const sql=template.replace(pattern,(token,constant,parameter)=>{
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
                if(epoch && (!type || storage(type).type!=='DateTimeUtc'))throw Error('Expected a DateTimeUtc binding');
                const epochType:Type={kind:'scalar',name:'EpochMillis'};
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
                    const millis=encoded===null?null:Date.parse(String(encoded));
                    if(millis!==null&&!Number.isSafeInteger(millis))throw Error('Invalid DateTimeUtc binding');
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
            return {sql,rankSql,bindings,columns:checked.columns.map(({logical,...column})=>column),max_rows:checked.pivot?.max_rows??checked.max_rows??undefined,pivot:checked.pivot??undefined};
    }
    return {model,bind,stats,contract,codecs,codecModuleSource:contract.codec_module,
        solve(input:unknown){return request('ontology/model',{method:'capability.solve',input});},
        observation(method:'inventory'|'catalog'|'discover'|'explain'|'verify',input:unknown){return request('ontology/model',{method:'capability.'+method,input});},
        proofs(){return {contract,implementationId,dialect,virtualSubDatasets,abstractDatasetUnions,relationPaths,...(displayLabels && {displayLabels}),expansions:[...expansions],templates:[...(templates??[])]};},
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
    },proofs.implementationId,proofs.dialect,undefined,undefined,proofs.virtualSubDatasets,proofs.abstractDatasetUnions,proofs.relationPaths,
        proofs.displayLabels===undefined?undefined:{labels:proofs.displayLabels});
}
