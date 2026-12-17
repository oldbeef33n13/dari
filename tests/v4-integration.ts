import assert from 'node:assert/strict';
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {generateSql} from '../packages/dari/src/generate-sql.ts';
import {openModel,replayModel} from '../packages/dari-model/src/telora-model.ts';
import {check, ModelCheckFailure, type EncodedIntent} from '@local/dari-core';
const draft = `data rows = query_remote! {
    let a = from(ic::NetworkDevice::SOURCE);
    let b = from(ic::NetworkDevice::SOURCE);
    let c = from(ic::NetworkDevice::SOURCE);
    let first = a |> filter(a.device_name == "Alpha") |> project({id:a.id, label:a.device_name});
    let second = b |> filter(b.device_name != "Beta") |> project({peer:b.id});
    let third = c |> filter(c.device_name != "Gamma") |> project({other:c.id});
    let matched = first |> filter(exists(second));
    let remaining = matched |> filter(!exists(third));
    remaining |> order_by(asc(remaining.id)) |> truncate(1)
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
            const declarations = [...statement.sql.matchAll(/(__rel_[\d_]+) AS \(/g)].map(match => match[1]);
            assert.ok(declarations.length >= 4);
            assert.equal(new Set(declarations).size, declarations.length);
            const references = [...statement.sql.matchAll(/(?:FROM|JOIN) (__rel_[\d_]+)/g)].map(match => match[1]);
            assert.deepEqual(new Set(references), new Set(declarations));
        }

        const query = (body: string) => `data rows=query_remote! {${body}}; answer tree! {Answer [Table(data=rows)]};`;
        const observations = query(`
            let k=from(ic::NetworkDeviceKpi::SOURCE);
            let ids=k |> project({id:k.device_kpi_res_id}) |> distinct();
            let selected=k |> filter(exists(ids));
            let g=selected |> group_by({device:k,hour:utc_bucket(k.device_kpi_ts_raw,BucketUnit::Hour)});
            let result=g |> project({id:g.device.device_kpi_res_id,hour:g.hour,cpu:avg(g.device.device_cpu_sample)});
            result |> filter(exists(ids)) |> order_by(asc(result.id)) |> top(5)
        `);
        for (const condition of ['exists(ids)', '!exists(ids)', 'exists(ids) || is_some(k.device_cpu_sample)']) {
            check(observations.replace('exists(ids)',condition),bridge.model);
        }
        assert.throws(() => check(observations.replace('g.device.device_kpi_res_id','g.device.device_name'),bridge.model), /does not determine/);
        const composite = query(`
            let a=from(ic::CurrentAlarm::SOURCE);
            let devices=from_union!(ic::AbstractDevice,ic::AbstractDevice::ALL);
            let chosen=devices |> filter(deny_none(devices.vendor == "Huawei"));
            let hit=a |> filter(exists(ic::DEVICE_HAS_MAIN_ALARM,chosen,a,True));
            let g=hit |> group_by({device:deny_none({kind:a.resource_kind,id:a.main_device_id})});
            let result=g |> project({id:g.device.id,kind:g.device.kind,n:count()});
            result |> order_by(desc(result.n)) |> top(5)
        `);
        check(composite,bridge.model);
        const rematched = composite.replace('result |> order_by','result |> filter(exists(devices)) |> order_by');
        check(rematched,bridge.model);
        check(rematched.replaceAll('g.device.', 'g.'),bridge.model);
        const repeated = composite.replace('device:deny_none', 'other:deny_none({kind:a.resource_kind,id:a.main_device_id}),device:deny_none');
        assert.throws(() => check(repeated.replace('g.device.id','g.id'),bridge.model), /Ambiguous dimension member/);
        check(composite.replace('device:deny_none','device:allow_none'),bridge.model);
        assert.throws(() => check(composite.replace('g.device.id','g.device.other'),bridge.model));
        assert.throws(() => check(composite.replace('kind:a.resource_kind,',''),bridge.model), /published dimension/);
        for (const policy of ['allow_none','deny_none']) {
            const publicJoin = query(`
                let a=from(ic::CurrentAlarm::SOURCE);
                let d=from_union!(ic::AbstractDevice,ic::AbstractDevice::ALL);
                let chosen=d |> filter(deny_none(d.vendor == "Huawei"));
                let hit=a |> connect(${policy}(ic::DEVICE_HAS_MAIN_ALARM),chosen,a);
                let result=hit |> project({device:chosen.device_id,csn:a.alarm_csn});
                result |> order_by(asc(result.csn)) |> top(3)
            `);
            check(publicJoin,bridge.model);
        }
        const bridgeJoin=query(`
            let a=from(ic::CurrentAlarm::SOURCE);
            let x=from_union!(ic::AbstractDevice,[ic::NetworkDevice::SOURCE,ic::ServerDevice::SOURCE]);
            let y=from_union!(ic::AbstractDevice,[ic::NetworkDevice::SOURCE,ic::ServerDevice::SOURCE]);
            let z=from_union!(ic::AbstractDevice,[ic::NetworkDevice::SOURCE,ic::ServerDevice::SOURCE]);
            let p=a |> connect(deny_none(ic::DEVICE_HAS_MAIN_ALARM),x,a);
            let q=p |> connect(deny_none(ic::DEVICE_HAS_MAIN_ALARM),y,a);
            let r=q |> connect(deny_none(ic::DEVICE_HAS_MAIN_ALARM),z,a);
            let out=r |> project({x:x.device_id,y:y.device_id,z:z.device_id});
            out |> order_by(asc(out.x)) |> top(3)
        `);
        check(bridgeJoin,{...bridge.model,check_type(intent,input) {
            assert.equal(intent.source.kind,'identity_join');
            assert.equal(intent.source.inputs[0].source.kind,'identity_join');
            return bridge.model.check_type(intent,input);
        }});
        const related = query(`
            let k=from(ic::PonOnuKpi::SOURCE);
            let g=k |> group_by(k);
            let avg_rx=g |> project({key:g.res_id,power:avg(k.onu_hw_optics_rx_power)});
            let onu=from(ic::PonDevice::ONU);
            let matched=onu |> filter(exists(ic::ONU_KPI_OF_ONU_ROLE,avg_rx,onu,is_some(avg_rx.power)));
            let joined=matched |> connect(deny_none(ic::ONU_KPI_OF_ONU_ROLE),avg_rx,onu);
            let result=joined |> project({name:onu.pon_onu_name,power:avg_rx.power});
            result |> order_by(asc(result.name)) |> top(5)
        `);
        check(related,bridge.model);
        assert.throws(() => check(related.replace('avg_rx,onu','onu,avg_rx'),bridge.model), /published direction/);
        assert.throws(() => check(related.replace('key:g.res_id,',''),bridge.model), /complete endpoint/);

        // A second edge can branch from the root after the cursor has
        // moved to another role. Both the alias and the next edge use it.
        const slotBranch = `
            let d=from(ic::NetworkDevice::SOURCE);
            let s=from(ic::Site::SOURCE);
            let sl=from(ic::NetworkSlot::SOURCE);
            let located=d |> connect(deny_none(ic::NETWORK_DEVICE_LOCATED_AT_SITE),d,s).as!(site);
            let selected=located |> filter(is_some(site.site_name));
            let slots=selected |> connect(deny_none(ic::NETWORK_DEVICE_HAS_NETWORK_SLOT),d,sl).as!(slot);`;
        const branch = query(`${slotBranch}
            let samples=slots |> connect(deny_none(ic::NETWORK_SLOT_HAS_NETWORK_BOARD_KPI)).as!(sample);
            let rows=samples |> project({id:slot.slot_id,cpu:sample.cpu_usage});
            rows |> order_by(asc(rows.id)) |> top(3)
        `);
        check(branch,bridge.model);
        check(branch.replace('let located=d', 'let located=s').replace('is_some(site.site_name)','is_some(s.site_name)'),bridge.model);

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
            let g=slots |> group_by(slot);
            let counts=g |> project({devices:count_distinct(d.id),slots:count_distinct(sl.slot_id)});
            counts |> order_by(asc(counts.devices)) |> top(3)
        `);
        const renameRoot = (source:string) => source
            .replace('let slots=', 'let a=d; let root=a; let slots=')
            .replace(',d,sl)',',root,sl)');
        if (dialect==='Sqlite') {
            const db=new DatabaseSync(':memory:');
            try {
                db.exec(`
                    CREATE VIEW EntNetworkElementView AS SELECT 1 id, 1 projectId, NULL refParentSubnet;
                    CREATE VIEW V_SITE AS SELECT 1 SITE_ID, 'HQ' NAME;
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
        equivalent(branch,branch.replace('let located=', 'let root=d; let located=').replace(',d,s)',',root,s)'));
        equivalent(branch,branch.replace('from(ic::NetworkDevice::SOURCE);','from(ic::NetworkDevice::SOURCE).as!(root);')
            .replace(',d,sl)',',root,sl)'));
        equivalent(branch,branch.replace('is_some(site.site_name));','is_some(site.site_name)).as!(selectedAgain);')
            .replace('slots=selected ', 'slots=selectedAgain '));
        equivalent(related,related.replace('let matched=', 'let p=avg_rx; let matched=')
            .replaceAll(',avg_rx,onu',',p,onu'));
        equivalent(related,related.replace('rx_power)});','rx_power)}).as!(p);')
            .replaceAll(',avg_rx,onu',',p,onu'));
        equivalent(composite,composite.replace('let hit=', 'let root=a; let hit=').replace('chosen,a,','chosen,root,'));
        const witness=query(`
            let d=from(ic::NetworkDevice::SOURCE);
            let sl=from(ic::NetworkSlot::SOURCE);
            let hit=d |> filter(exists(ic::NETWORK_DEVICE_HAS_NETWORK_SLOT,d,sl,True));
            let linked=hit |> connect(deny_none(ic::NETWORK_DEVICE_HAS_NETWORK_SLOT),d,sl);
            let result=linked |> project({id:sl.slot_id});
            result |> order_by(asc(result.id)) |> top(3)
        `);
        const witnessAlias=witness.replace('let hit=', 'let peer=sl; let hit=').replace(',sl,True',',peer,True');
        equivalent(witness,witnessAlias);
        const nestedWitness=witness.replace('let hit=', 'let k=from(ic::NetworkBoardKpi::SOURCE); let hit=')
            .replace(',sl,True',',sl,exists(ic::NETWORK_SLOT_HAS_NETWORK_BOARD_KPI,sl,k,True)');
        equivalent(nestedWitness,nestedWitness.replace('let hit=', 'let inner=sl; let hit=')
            .replace(',sl,k,True',',inner,k,True'));
        assert.throws(()=>check(witnessAlias.replace('result=linked','result=hit'),bridge.model),/only in scope/);
        assert.throws(()=>check(branch.replace('let slots=', 'let other=from(ic::NetworkDevice::SOURCE); let slots=')
            .replace('id:slot.slot_id','id:other.id'),bridge.model),/not an input/);
        assert.throws(()=>check(branch.replace('let located=d', 'let copy=d; let located=d |> pair(copy)'),bridge.model),
            /independent bound model nodes/);
        const paired=query(`
            let a=from(ic::NetworkDeviceKpi::SOURCE);
            let b=from(ic::NetworkDeviceKpi::SOURCE);
            let g=a |> pair(b) |> group_by({before:a,after:b});
            let rows=g |> project({before:avg(a.device_cpu_sample),after:avg(b.device_cpu_sample)});
            rows |> order_by(desc(rows.before)) |> top(1)
        `);
        equivalent(paired,paired.replace('let g=', 'let other=b; let g=').replace('pair(b)','pair(other)'));
        check(paired.replace('top(1)', 'top(1) |> count_distinct(rows.before)'),bridge.model);
        check(query(`let a=from(ic::NetworkDeviceKpi::SOURCE);
            a |> group_by({}) |> project({n:count()}) |> nth(1)`),bridge.model);

        const ranked = query(`
            let k=from(ic::ServerKpi::SOURCE);
            let latest=k |> top_per(k,desc(k.server_kpi_ts_raw),1);
            let hit=latest |> filter(is_some(latest.server_memory_sample));
            let rows=hit |> project({device:hit.res_id});
            rows |> count_distinct(rows.device)
        `);
        check(ranked,bridge.model);
        equivalent(ranked,ranked.replace('let latest=', 'let anchor=k; let latest=')
            .replace('top_per(k,desc(k.', 'top_per(anchor,desc(anchor.'));
        check(ranked.replace('count_distinct(rows.device)','distinct() |> count_distinct(rows.device)'),bridge.model);
        check(ranked.replace('count_distinct(rows.device)','group_by({}) |> project({n:count()})'),bridge.model);
        assert.throws(() => check(ranked.replace('top_per','truncate_per'),bridge.model), /top_per/);

        const relative = (condition:string) => query(`
            let k=from(ic::NetworkDeviceKpi::SOURCE);
            let g=k |> group_by(k);
            let dev=g |> project({id:g.device_kpi_res_id,cpu:avg(g.device_cpu_sample)});
            dev |> filter(${condition}) |> order_by(desc(dev.cpu),asc(dev.id)) |> top(4)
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
        for (const predicate of ['dev.cpu == max(dev.cpu)','dev.cpu > avg(dev.cpu)','dev.cpu > avg(dev.cpu,dev.id)']) {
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
            const union = `data rows=query_remote! {
                let d=from_union!(ic::AbstractDevice,ic::AbstractDevice::ALL);
                let a=d |> filter(d.resource_kind == ic::ResourceKind::Server || d.resource_kind == ic::ResourceKind::Storage)
                    |> project({id:d.device_id});
                a |> order_by(asc(a.id)) |> truncate(5)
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
        data prev_data = query_remote! {
            let t = from(ic::Tenant::SOURCE);
            t |> group_by({}) |> project({n:count()}) |> into_opt()
        };
        data total = map_opt(prev_data, $.n);
        data result = query_remote! {
            let t = from(ic::Tenant::SOURCE);
            let g = t |> group_by({key:t.tenant_id});
            let p = g |> project({key:g.key, share:ratio(count(),total)});
            p |> filter(deny_none(p.share > Ratio(0.25))) |> order_by(desc(p.share)) |> truncate(3)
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
