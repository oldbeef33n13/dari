import {mkdirSync, readFileSync, renameSync, writeFileSync} from 'node:fs';
import {basename, dirname, join, resolve} from 'node:path';
import {parseArgs} from 'node:util';
import {check, DeferredParameter, queryParameters} from '@local/dari-core';
import {createIntegration, loadWorkspaceConfig, type ModelDialect} from '@local/dari-model';

export const generateUsage = 'dari generate-sql -o directory -f sqlite,uql,postgres [--model model.wasm] [--now instant] [--timezone zone] [--inputs json] (file.dari ... | @list.txt)';
const dialects: ModelDialect[] = ['Sqlite','Uql','Postgres'];
type Integration = Awaited<ReturnType<typeof createIntegration>>;
type Context = {now:string; epochMillis:number; timeZone:string};

function files(args:string[]) {
    const paths = args.flatMap(arg => {
        if (!arg.startsWith('@')) return [resolve(arg)];
        const list = resolve(arg.slice(1));
        return readFileSync(list,'utf8').split(/\r?\n/).map(line=>line.trim())
            .filter(Boolean).map(file=>resolve(dirname(list),file));
    });
    return [...new Set(paths)];
}

function exportSql(integration:Integration, source:string, context:Context, inputs:Record<string,unknown>) {
    const program = check(source,integration.checker,integration.options);
    const evaluate = queryParameters(program,inputs,context);
    const sections:string[] = [];
    const queries = [];
    for (const [name,binding] of program.bindings) {
        if (binding.kind !== 'model') continue;
        const parameters = evaluate(binding.parameters!);
        for (const total of binding.includeTotal ? [false,true] : [false]) {
            const {sql,bindings,bindingTypes} = integration.prepare(binding.modelPlan,parameters,total);
            const label = total ? name+'.total' : name;
            const slots:Record<string,unknown> = {};
            const deferred:number[] = [];
            bindings.forEach((value,index)=>{
                const position = index+1;
                const type = bindingTypes[index];
                if (value instanceof DeferredParameter) {
                    deferred.push(position);
                    const ref = value.sources.length === 1 ? value.sources[0] : value.sources;
                    slots[position] = {type,ref};
                } else {
                    slots[position] = {type,value};
                }
            });
            const line = source.slice(0,binding.ast.at).split('\n').length;
            queries.push({name:label,line,deferred});
            sections.push(`--- data ${label}\n${sql}\n--- bindings: ${JSON.stringify(slots)}\n`);
        }
    }
    return {queries,text:sections.join('\n')};
}

function writeOutput(file:string, text:string) {
    mkdirSync(dirname(file),{recursive:true});
    const pending = file+'.'+process.pid+'.pending';
    writeFileSync(pending,text);
    renameSync(pending,file);
}

export async function generateSql(args:string[]) {
    const {values,positionals} = parseArgs({args,allowPositionals:true,options:{
        output:{type:'string',short:'o'},o:{type:'string'},format:{type:'string',short:'f'},
        model:{type:'string'},now:{type:'string'},timezone:{type:'string'},inputs:{type:'string'},
        help:{type:'boolean',short:'h'}
    }});
    if (values.help) { console.log(generateUsage); return; }
    const output = values.output ?? values.o;
    const sources = files(positionals);
    if (!sources.length || !output || !values.format) throw Error(generateUsage);
    const requested = values.format.split(',').map(format=>{
        const dialect = dialects.find(d=>d.toLowerCase()===format.trim().toLowerCase());
        if (!dialect) throw Error('Unknown dialect: '+format);
        return dialect;
    });
    const epochMillis = values.now === undefined ? Date.now() : Date.parse(values.now);
    if (!Number.isFinite(epochMillis) || (values.now && !/(Z|[+-]\d\d:\d\d)$/i.test(values.now))) {
        throw Error('--now requires a timestamp with Z or an explicit UTC offset');
    }
    const timeZone = values.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
    new Intl.DateTimeFormat('en',{timeZone});
    const context = {now:new Date(epochMillis).toISOString(),epochMillis,timeZone};
    const inputs = JSON.parse(values.inputs ?? '{}');
    if (!inputs || typeof inputs!=='object' || Array.isArray(inputs)) throw Error('--inputs requires a JSON object');
    const results = [];
    const names = new Set<string>();
    const cases = sources.map(file=>{
        const stem = basename(file,'.dari');
        let name = stem;
        for (let i=2; names.has(name.toLowerCase()); i++) name = stem+'-'+i;
        names.add(name.toLowerCase());
        return {file,name};
    });
    let failures = 0;
    for (const dialect of new Set(requested)) {
        const integrations = new Map<string,Integration>();
        try {
            for (const {file,name} of cases) {
                const format = dialect.toLowerCase();
                const target = join(format,name+'.sql');
                try {
                    if (!file.endsWith('.dari')) throw Error('Expected a .dari file');
                    const source = readFileSync(file,'utf8');
                    const model = values.model ?? loadWorkspaceConfig(dirname(file)).model;
                    if (!model) throw Error('Specify --model or declare model in dari.json');
                    let integration = integrations.get(model);
                    if (!integration) {
                        integration = await createIntegration({model,dialect,checkOnly:true});
                        integrations.set(model,integration);
                    }
                    const {queries,text} = exportSql(integration,source,context,inputs);
                    writeOutput(join(output,target),text);
                    results.push({file,format,target,queries});
                } catch (error) {
                    const message = error instanceof Error ? error.message : String(error);
                    failures++;
                    console.error(`${file} (${format}) ${message}`);
                    results.push({file,format,error:message});
                }
            }
        } finally {
            for (const integration of integrations.values()) await integration.close();
        }
    }
    writeOutput(join(output,'manifest.json'),JSON.stringify({context,results},null,2)+'\n');
    console.log(`${results.length-failures} generated, ${failures} failed`);
    if (failures) process.exitCode=1;
}
