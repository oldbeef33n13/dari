import assert from 'node:assert/strict';
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {generateSql} from '../packages/dari/src/generate-sql.ts';
import {openModel,replayModel,fetchWasmGcKnowledge} from '../packages/dari-model/src/telora-model.ts';
import {infoContracts} from '../packages/dari-model/src/dari-info-contract.ts';
import {routesByDatasetSymbol} from '../packages/dari-model/src/dataset-routes.ts';
import {collectProgrammedKnowledge} from '../packages/dari-model/src/programmed-knowledge.ts';
import {derivePublishedKnowledge} from '../packages/dari-model/src/published-knowledge.ts';
import {check, ModelCheckFailure, type EncodedIntent} from '@local/dari-core';
const draft = `data second = query! {
    from(ic::NetworkDevice::SOURCE as b) |> filter(b.device_name != "Beta") |> project({peer:b.id})
};
data third = query! {
    from(ic::NetworkDevice::SOURCE as c) |> filter(c.device_name != "Gamma") |> project({other:c.id})
};
data rows = query! {
    from(ic::NetworkDevice::SOURCE as a)
    |> filter(a.device_name == "Alpha") |> project({id:a.id, label:a.device_name})
    |> filter(exists(second))
    |> filter(!exists(third))
    |> order_by(asc($.id)) |> truncate(1)
}; answer tree! {Answer [Table(data=rows)]};`;

const artifact = process.argv[2];
if (!artifact) throw Error('Pass the IC model path');
for (const dialect of ['Sqlite', 'Postgres', 'Uql'] as const) {
    const bridge = await openModel(artifact, dialect);
    try {
        let encoded: EncodedIntent;
        let plan: unknown;
        check(draft, {...bridge.model, check_type(intent, input) {
            encoded = input;
            const result = bridge.model.check_type(intent, input);
            plan = result.plan;
            return result;
        }});
        const wire = JSON.parse(encoded.json);
        const [nested, scan] = wire.source.inputs;
        assert.equal(wire.source.kind, 'identity_join');
        assert.equal(nested.source.kind, 'identity_join');
        assert.deepEqual([...nested.source.inputs, scan].map(node => node.source.kind), ['scan', 'scan', 'scan']);
        const path = ['source', 'inputs', 0, 'source', 'inputs', 1, 'steps', 0, 'body', 'left', 'member'];
        const origin = encoded.origins.find(o => !o.key && JSON.stringify(o.path) === JSON.stringify(path));
        assert.ok(origin);
        assert.equal(draft.slice(origin.span.start, origin.span.end), 'b.device_name');
        for (const total of [false, true]) {
            const statement = bridge.bind(plan, [], total);
            assert.deepEqual(statement.bindings, ['Alpha', 'Beta', 'Gamma']);
            assert.deepEqual(statement.sql.match(/\$\d+|\?/g), dialect === 'Postgres' ? ['$1', '$2', '$3'] : ['?', '?', '?']);
            assert.equal(statement.sql.includes('COUNT(*)'), total);
            const declarations = [...statement.sql.matchAll(/(__rel_[\d_]+) AS (?:MATERIALIZED )?\(/g)].map(match => match[1]);
            assert.ok(declarations.length >= 4);
            assert.equal(new Set(declarations).size, declarations.length);
            const references = [...statement.sql.matchAll(/(?:FROM|JOIN) (__rel_[\d_]+)/g)].map(match => match[1]);
            assert.deepEqual(new Set(references), new Set(declarations));
        }

        const query = (body: string, decls = '') => `${decls}\ndata rows=query! {${body}}; answer tree! {Answer [Table(data=rows)]};`;
        const idsDecl = `data ids = query! {
            from(ic::NetworkDeviceKpi::SOURCE as k) |> project({id:k.device_kpi_res_id}) |> distinct()
        };`;
        const observations = query(`
            from(ic::NetworkDeviceKpi::SOURCE as k)
            |> filter(exists(ids))
            |> group_by({device:k,hour:time_bucket(k.device_kpi_ts_raw,BucketUnit::Hour)})
            |> project({id:k.device_kpi_res_id,hour:$.hour,cpu:avg(k.device_cpu_sample)})
            |> filter(exists(ids)) |> order_by(asc($.id)) |> top(5)
        `, idsDecl);
        for (const condition of ['exists(ids)', '!exists(ids)', 'exists(ids) || is_some(k.device_cpu_sample)']) {
            check(observations.replace('filter(exists(ids))',`filter(${condition})`),bridge.model);
        }
        assert.throws(() => check(observations.replace('cpu:avg(k.device_cpu_sample)','cpu:avg(k.device_cpu_sample),bad:k.device_cpu_sample'),bridge.model), /does not determine|grouped|group/i);
        const devicesDecl = `data devices = query! {
            from_union!(ic::AbstractDevice,ic::AbstractDevice::ALL as dev)
            |> filter(deny_none(dev.vendor == "Huawei"))
        };`;
        const composite = query(`
            from(ic::CurrentAlarm::SOURCE as a)
            |> filter(exists(a->main_device, devices))
            |> group_by({device:deny_none({kind:a.reported_resource_kind,id:a.main_device_id})})
            |> project({id:$.id,kind:$.kind,n:count()})
            |> order_by(desc($.n)) |> top(5)
        `, devicesDecl);
        check(composite,bridge.model);
        const rematched = composite.replace('|> order_by','|> filter(exists(devices)) |> order_by');
        check(rematched,bridge.model);
        const repeated = composite.replace('device:deny_none', 'other:deny_none({kind:a.reported_resource_kind,id:a.main_device_id}),device:deny_none');
        assert.throws(() => check(repeated.replace('id:$.id','id:$.id'),bridge.model), /Ambiguous dimension member/);
        check(composite.replace('device:deny_none','device:allow_none'),bridge.model);
        assert.throws(() => check(composite.replace('id:$.id','id:$.other'),bridge.model));
        assert.throws(() => check(composite.replace('kind:a.reported_resource_kind,id:a.main_device_id','kind:a.reported_resource_kind,csn:a.alarm_csn'),bridge.model), /published dimension/);
        for (const policy of ['allow_none','deny_none']) {
            const publicJoin = query(`
                from(ic::CurrentAlarm::SOURCE as a)
                |> connect(${policy}(a->main_device), devices as dev)
                |> project({device:dev.device_id,csn:a.alarm_csn})
                |> order_by(asc($.csn)) |> top(3)
            `, devicesDecl);
            check(publicJoin,bridge.model);
        }
        const xyzDecls = `
            data x = query! { from_union!(ic::AbstractDevice,[ic::NetworkDevice::SOURCE,ic::ServerDevice::SOURCE]) };
            data y = query! { from_union!(ic::AbstractDevice,[ic::NetworkDevice::SOURCE,ic::ServerDevice::SOURCE]) };
            data z = query! { from_union!(ic::AbstractDevice,[ic::NetworkDevice::SOURCE,ic::ServerDevice::SOURCE]) };`;
        const bridgeJoin=query(`
            from(ic::CurrentAlarm::SOURCE as a)
            |> connect(deny_none(a->main_device), x as rx)
            |> connect(deny_none(a->main_device), y as ry)
            |> connect(deny_none(a->main_device), z as rz)
            |> project({x:rx.device_id,y:ry.device_id,z:rz.device_id})
            |> order_by(asc($.x)) |> top(3)
        `, xyzDecls);
        check(bridgeJoin,{...bridge.model,check_type(intent,input) {
            assert.equal(intent.source.kind,'identity_join');
            assert.equal(intent.source.inputs[0].source.kind,'identity_join');
            return bridge.model.check_type(intent,input);
        }});
        const avgRxDecl = `data avg_rx = query! {
            from(ic::PonOnuKpi::SOURCE as k)
            |> group_by(k)
            |> project({key:k.res_id,power:avg(k.onu_hw_optics_rx_power)})
        };`;
        const related = query(`
            from(ic::PonDevice::ONU as onu)
            |> filter(exists(onu->onu_kpis, avg_rx))
            |> connect(deny_none(onu->onu_kpis), avg_rx as rx)
            |> project({name:onu.pon_onu_name,power:rx.power})
            |> order_by(asc($.name)) |> top(5)
        `, avgRxDecl);
        check(related,bridge.model);
        assert.throws(() => check(related.replace('key:k.res_id,',''),bridge.model), /complete endpoint|identity/i);

        // A second edge can branch from the root after the cursor has
        // moved to another role. Both the alias and the next edge use it.
        const slotBranch = `
            from(ic::NetworkDevice::SOURCE as d)
            |> connect(deny_none(d->site) as site)
            |> filter(is_some(site.site_name))
            |> connect(deny_none(d->slots) as slot)`;
        const branch = query(`${slotBranch}
            |> connect(deny_none(slot->board_kpis) as sample)
            |> project({id:slot.slot_id,cpu:sample.cpu_usage})
            |> order_by(asc($.id)) |> top(3)
        `);
        check(branch,bridge.model);
        check(query(`
            from(ic::Site::SOURCE as s)
            |> connect(deny_none(s->network_devices) as d)
            |> filter(is_some(s.site_name))
            |> connect(deny_none(d->slots) as slot)
            |> connect(deny_none(slot->board_kpis) as sample)
            |> project({id:slot.slot_id,cpu:sample.cpu_usage})
            |> order_by(asc($.id)) |> top(3)
        `),bridge.model);

        function statementFor(source:string) {
            let checked:unknown;
            check(source,{...bridge.model,check_type(intent,input) {
                const result=bridge.model.check_type(intent,input);
                checked=result.plan;
                return result;
            }});
            return bridge.bind(checked,[]);
        }
        function equivalent(source:string,variant:string) {
            const expected=statementFor(source);
            const actual=statementFor(variant);
            assert.equal(actual.sql,expected.sql);
            assert.deepEqual(actual.bindings,expected.bindings);
        }
        const bySlot = query(`${slotBranch}
            |> group_by(slot)
            |> project({devices:count_distinct(d.id),slots:count_distinct(slot.slot_id)})
            |> order_by(asc($.devices)) |> top(3)
        `);
        const renameRoot = (source:string) => source
            .replace('as d','as root')
            .replaceAll('d->','root->')
            .replaceAll('(d.','(root.');
        if (dialect==='Sqlite') {
            const db=new DatabaseSync(':memory:');
            try {
                db.exec(`
                    CREATE VIEW EntNetworkElementView AS SELECT 1 id, 1 projectId, NULL refParentSubnet, 'T' tenantId;
                    CREATE VIEW V_SITE AS SELECT 1 SITE_ID, 'T' TENANT_ID, 'HQ' NAME;
                    CREATE VIEW EnterpriseSlot AS SELECT 10 id, 1 refParentNE UNION ALL SELECT 11, 1;
                `);
                for (const source of [bySlot,renameRoot(bySlot)]) {
                    const statement=statementFor(source);
                    const rows=db.prepare(statement.sql).all(...statement.bindings);
                    assert.deepEqual(rows.map(row=>[row.devices,row.slots]),[[1,1],[1,1]]);
                }
            } finally {
                db.close();
            }
        }
        equivalent(bySlot,renameRoot(bySlot));
        equivalent(branch,renameRoot(branch));
        const witness=query(`
            from(ic::NetworkDevice::SOURCE as d)
            |> filter(exists(d->slots))
            |> connect(deny_none(d->slots) as sl)
            |> project({id:sl.slot_id})
            |> order_by(asc($.id)) |> top(3)
        `);
        const witnessAlias=query(`
            from(ic::NetworkDevice::SOURCE as d)
            |> filter(exists(d->slots as peer, True))
            |> connect(deny_none(d->slots) as sl)
            |> project({id:sl.slot_id})
            |> order_by(asc($.id)) |> top(3)
        `);
        equivalent(witness,witnessAlias);
        const nestedWitness=witness.replace('exists(d->slots)','exists(d->slots as sl2, exists(sl2->board_kpis))');
        equivalent(nestedWitness,nestedWitness.replace('as sl2, exists(sl2->board_kpis)','as inner, exists(inner->board_kpis)'));
        assert.throws(()=>check(branch.replace('slot.slot_id','other.id'),bridge.model),/Unknown binding other/);
        assert.throws(()=>check(query(`from(ic::NetworkDevice::SOURCE as d) |> pair(from(ic::NetworkDevice::SOURCE as d)) |> project({n:count()})`),bridge.model),
            /Duplicate alias d|independent bound model nodes/);
        const paired=query(`
            from(ic::NetworkDeviceKpi::SOURCE as a)
            |> pair(from(ic::NetworkDeviceKpi::SOURCE as b))
            |> group_by({before:a,after:b})
            |> project({before:avg(a.device_cpu_sample),after:avg(b.device_cpu_sample)})
            |> order_by(desc($.before)) |> top(1)
        `);
        equivalent(paired,paired.replaceAll('as b','as other').replace('after:b','after:other').replace('b.device_cpu_sample','other.device_cpu_sample'));
        check(paired.replace('top(1)', 'top(1) |> count_distinct($.before)').replace('Table(data=rows)', 'UseValue(ref=rows)'),bridge.model);
        check(query(`from(ic::NetworkDeviceKpi::SOURCE as a)
            |> group_by({}) |> project({n:count()}) |> nth(1)`),bridge.model);

        const ranked = query(`
            from(ic::ServerKpi::SOURCE as k)
            |> top_per(k,desc(k.server_kpi_ts_raw),1)
            |> filter(is_some($.server_memory_sample))
            |> project({device:$.res_id})
            |> count_distinct($.device)
        `).replace('Table(data=rows)', 'UseValue(ref=rows)');
        check(ranked,bridge.model);
        equivalent(ranked,ranked.replace('as k','as anchor').replace('top_per(k,desc(k.', 'top_per(anchor,desc(anchor.'));
        check(ranked.replace('count_distinct($.device)','distinct() |> count_distinct($.device)'),bridge.model);
        check(ranked.replace('count_distinct($.device)','group_by({}) |> project({n:count()})').replace('UseValue(ref=rows)', 'Table(data=rows)'),bridge.model);
        assert.throws(() => check(ranked.replace('top_per','truncate_per'),bridge.model), /top_per/);

        const relative = (condition:string) => query(`
            from(ic::NetworkDeviceKpi::SOURCE as k)
            |> group_by(k)
            |> project({id:k.device_kpi_res_id,cpu:avg(k.device_cpu_sample)})
            |> filter(${condition}) |> order_by(desc($.cpu),asc($.id)) |> top(4)
        `);
        function filterSql(condition:string) {
            let filtered:unknown;
            check(relative(condition),{...bridge.model,check_type(intent,input) {
                const result=bridge.model.check_type(intent,input);
                filtered=result.plan;
                return result;
            }});
            return bridge.bind(filtered,[]).sql;
        }
        for (const predicate of ['$.cpu == max($.cpu)','$.cpu > avg($.cpu)','$.cpu > avg($.cpu,$.id)']) {
            const keep=filterSql(`(${predicate}) |> unwrap_or(True)`);
            const drop=filterSql(`(${predicate}) |> unwrap_or(False)`);
            assert.equal(keep,filterSql(`allow_none(${predicate})`));
            assert.equal(drop,filterSql(`deny_none(${predicate})`));
            assert.notEqual(keep,drop);
        }

        // Reuse slots inside one fragment only. Each prefix and rank fragment starts a fresh allocation.
        const slot = dialect === 'Postgres' ? '$1' : dialect === 'Sqlite' ? '?1' : '?';
        const prefix = [{sql: `WITH a AS (SELECT ${slot}, ${slot}), `, bindings: dialect === 'Uql' ? [11, 11] : [11]},
                        {sql: `b AS (SELECT ${slot}) `, bindings: [22]}];
        const checked = {columns: [], prefix, sql: `SELECT ${slot} FROM a,b`, bindings: [33],
            total_sql: `SELECT ${slot} FROM a,b`, total_bindings: [44],
            pivot_rank: {prefix: [{sql: `WITH r AS (SELECT ${slot}) `, bindings: [55]}],
                         sql: `SELECT ${slot} FROM r`, bindings: [66]}};
        const synthetic = {checked, constants: new Map(), parameterTypes: new Map()};
        const page = bridge.bind(synthetic, []);
        const head = dialect === 'Postgres' ? [11, 22] : [11, 11, 22];
        assert.deepEqual(page.bindings, [...head, 33, 55, 66]);
        if (dialect === 'Postgres') {
            assert.equal(page.sql, 'WITH a AS (SELECT $1, $1), b AS (SELECT $2) SELECT $3 FROM a,b');
            assert.equal(page.rankSql, 'WITH r AS (SELECT $4) SELECT $5 FROM r');
        }
        const count = bridge.bind({...synthetic, checked: {...checked, pivot_rank: null}}, [], true);
        assert.deepEqual(count.bindings, [...head, 44]);

        if (dialect === 'Sqlite') {
            const union = `data rows=query! {
                from_union!(ic::AbstractDevice,ic::AbstractDevice::ALL as d)
                |> filter(d.resource_kind == ic::ResourceKind::Server || d.resource_kind == ic::ResourceKind::Storage)
                |> project({id:d.device_id})
                |> order_by(asc($.id)) |> truncate(5)
            };answer tree! {Answer [Table(data=rows)]};`;
            bridge.startProofs();
            check(union,bridge.model);
            const proofs=JSON.parse(JSON.stringify(bridge.proofs()));
            bridge.resetProofs();
            assert.equal(proofs.expansions.length,1);
            assert.equal(proofs.expansions[0][1].filter(branch=>branch.retain).length,2);
            const replay=await replayModel(proofs);
            try { check(union,replay.model); } finally { await replay.close(); }

            const reject = (bad: unknown) => assert.throws(() => bridge.checkWire(JSON.stringify(bad)), ModelCheckFailure);
            const inputs = wire.source.inputs;
            for (const source of [
                {inputs}, {kind: 'unknown', inputs}, {kind: 'identity_join', inputs: []},
                {kind: 'identity_join', inputs: [scan]}, {kind: 'identity_join', inputs: [...inputs, scan]},
                {kind: 'union_all', inputs}, {kind: 'lookup_identity', inputs}, {kind: 'regroup', inputs},
            ]) reject({...wire, source});
            const child = (node: unknown) => ({...wire, source: {...wire.source, inputs: [nested, node]}});
            reject(child({...scan, source: {...scan.source, inputs}}));
            reject(child({...scan, source: null}));
            reject(child({nodes: scan.source.nodes, root: scan.source.root, steps: scan.steps}));
            assert.doesNotThrow(() => bridge.checkWire(encoded.json));

            // Real ic-model.wasm row-evidence navigation end-to-end checks
            // (all proof & nullability validation lives in lab-ontology)
            const checkAndBind = (src: string) => {
                let checkedPlan: unknown;
                check(src, {...bridge.model, check_type(intent, input) {
                    const result = bridge.model.check_type(intent, input);
                    checkedPlan = result.plan;
                    return result;
                }});
                return bridge.bind(checkedPlan, []).sql;
            };
            const renamedNavSql = checkAndBind(query(`
                from(ic::NetworkDevice::SOURCE as d)
                |> project({dev: d.id})
                |> connect(deny_none($->site) as st)
                |> project({dev: $.dev, sid: st.site_id})
                |> order_by(asc($.dev)) |> top(5)
            `));
            assert.ok(renamedNavSql.length > 0);
            check(query(`
                from(ic::NetworkDevice::SOURCE as d)
                |> group_by({dev: d.id})
                |> project({dev: $.dev, n: count()})
                |> connect(deny_none($->site) as st)
                |> project({dev: $.dev, sid: st.site_id, n: $.n})
                |> order_by(asc($.dev)) |> top(5)
            `), bridge.model);
            assert.throws(() => check(query(`
                from(ic::NetworkDevice::SOURCE as d)
                |> group_by({cls: d.device_class})
                |> project({cls: $.cls, n: count()})
                |> connect(deny_none($->site) as st)
                |> project({cls: $.cls, sid: st.site_id, n: $.n})
                |> order_by(asc($.cls)) |> top(5)
            `), bridge.model));
            const refNavSql = checkAndBind(query(`
                from(ic::NetworkPort::SOURCE as p)
                |> project({dev: deny_none(p.ref_parent_ne)})
                |> connect(deny_none($->site) as st)
                |> project({dev: $.dev, sid: st.site_id})
                |> order_by(asc($.dev)) |> top(5)
            `));
            assert.ok(refNavSql.length > 0);
            assert.throws(() => check(query(`
                from(ic::NetworkPort::SOURCE as p)
                |> project({dev: p.ref_parent_ne})
                |> connect(deny_none($->site) as st)
                |> project({dev: $.dev, sid: st.site_id})
                |> order_by(asc($.dev)) |> top(5)
            `), bridge.model), /可空/);
            check(query(`
                from(ic::NetworkDevice::SOURCE as d)
                |> project({dev: d.id})
                |> connect(deny_none($->site) as st)
                |> connect(deny_none(st->tenant) as tn)
                |> project({dev: $.dev, tid: tn.tenant_id})
                |> order_by(asc($.dev)) |> top(5)
            `), bridge.model);
            assert.throws(() => check(query(`
                from(ic::NetworkDevice::SOURCE as d)
                |> project({dev: d.id})
                |> connect(allow_none($->site) as st)
                |> connect(deny_none(st->tenant) as tn)
                |> project({dev: $.dev, tid: tn.tenant_id})
                |> order_by(asc($.dev)) |> top(5)
            `), bridge.model), /可空/);
        }
        if (dialect === 'Uql') {
            const bindQuery = (src: string) => {
                let checkedPlan: unknown;
                check(src, {...bridge.model, check_type(intent, input) {
                    const result = bridge.model.check_type(intent, input);
                    checkedPlan = result.plan;
                    return result;
                }});
                const bound = bridge.bind(checkedPlan, []);
                return {sql: bound.sql, bindings: bound.bindings};
            };
            for (const projected of [false, true]) {
                const body = (zoneArg: string) => query(`
                    from(ic::NetworkDeviceKpi::SOURCE as k)
                    ${projected ? '|> project({ts: k.device_kpi_ts_raw})' : ''}
                    |> project({bucket: time_bucket(${projected ? '$.ts' : 'k.device_kpi_ts_raw'}, BucketUnit::Hour${zoneArg})})
                    |> order_by(asc($.bucket)) |> top(5)
                `);
                const implicit = bindQuery(body(''));
                const explicitUtc = bindQuery(body(', TimeZone("UTC")'));
                const explicitEtcUtc = bindQuery(body(', TimeZone("Etc/UTC")'));
                assert.deepEqual(explicitUtc, implicit);
                assert.deepEqual(explicitEtcUtc, implicit);
            }
        }
        console.log(dialect, 'recursive inputs, source locations and fragment bindings passed');
    } finally {
        await bridge.close();
    }
}

const directory = mkdtempSync(join(tmpdir(), 'dari-sql-'));
try {
    writeFileSync(join(directory, 'cases.txt'), 'queries.dari\n');
    writeFileSync(join(directory, 'queries.dari'), `
        data prev_data = query! {
            from(ic::Tenant::SOURCE as t)
            |> group_by({}) |> project({n:count()}) |> into_opt()
        };
        data total = map_opt(prev_data, $.n);
        data result = query! {
            from(ic::Tenant::SOURCE as t)
            |> group_by({key:t.tenant_id})
            |> project({key:$.key, share:ratio(count(),total)})
            |> filter(deny_none($.share > Ratio(0.25))) |> order_by(desc($.share)) |> truncate(3)
        };
        answer tree! {Answer [Table(data=result)]};`);
    await generateSql(['--model', artifact, '-o', directory, '-f', 'sqlite,postgres,uql', '@'+join(directory,'cases.txt')]);
    for (const dialect of ['sqlite', 'postgres', 'uql']) {
        const text = readFileSync(join(directory, dialect, 'queries.sql'), 'utf8');
        const sections = [...text.matchAll(/^--- data (.+)$/gm)].map(match=>match[1]);
        assert.deepEqual(sections, ['prev_data', 'result', 'result.total']);
        const slots = [...text.matchAll(/^--- bindings: (.+)$/gm)].map(match=>JSON.parse(match[1]));
        assert.deepEqual(slots[0], {1:{type:'Int',value:1}});
        assert.deepEqual(slots[1], {
            1:{type:'Int',ref:'prev_data'},
            2:{type:'Float',value:0.25},
        });
        assert.deepEqual(slots[2], slots[1]);
    }
} finally {
    rmSync(directory, {recursive:true, force:true});
}

// Single-worker WasmGC knowledge + contract SSOT and query-oriented route bridge smoke test
{
    const payload = await fetchWasmGcKnowledge(artifact);
    assert.ok(payload.knowledge);
    assert.ok(payload.contractModel);
    const collected = await collectProgrammedKnowledge(payload.knowledge);
    const index = derivePublishedKnowledge(collected.graph, undefined, collected.vocabulary);
    const portCard = infoContracts(payload.contractModel, [{id: 'datasets/port', kind: 'Dataset', dataset: 'port'}]);
    const portInfo = portCard['datasets/port'] as {evidenceTargets?: {member: string; targets: string[]}[]; navigations?: unknown[]};
    assert.ok(portInfo.evidenceTargets?.some(t => t.member === 'ref_parent_ne' && t.targets.includes('ic::NetworkDevice::SOURCE')));
    assert.ok((portInfo.navigations?.length ?? 0) > 0);
    const route = await routesByDatasetSymbol(
        index.knowledge,
        {from: 'ic::NetworkPort::SOURCE', to: 'ic::Site::SOURCE'},
        async points => infoContracts(payload.contractModel, points),
        payload.contractModel,
    );
    assert.ok(route.referenceBridges?.some(b => b.member === 'ref_parent_ne' && b.nextRole === 'site'));
    console.log('WasmGC RPC knowledge+contract SSOT and query-oriented discovery smoke test passed');
}
