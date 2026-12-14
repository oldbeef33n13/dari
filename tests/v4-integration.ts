import assert from 'node:assert/strict';
import {openModel,replayModel} from '../packages/dari-model/src/telora-model.ts';
import {check, ModelCheckFailure, type EncodedIntent} from '@local/dari-core';
const draft = `data rows = query_remote! {
    let a = from(ic::NETWORK_DEVICE);
    let b = from(ic::NETWORK_DEVICE);
    let c = from(ic::NETWORK_DEVICE);
    let first = a |> filter(a.device_name == "Alpha") |> project({id:a.id, label:a.device_name});
    let second = b |> filter(b.device_name != "Beta") |> project({peer:b.id});
    let third = c |> filter(c.device_name != "Gamma") |> project({other:c.id});
    let matched = first |> semi_join(second, first.id == second.peer);
    let remaining = matched |> anti_join(third, matched.id == third.other);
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

        if (dialect === 'Uql') {
            const relative = `data rows=query_remote! {
                let k=from(ic::NETWORK_DEVICE_KPI);
                let g=k |> group_by(k);
                let dev=g |> project({id:g.device_kpi_res_id,cpu:avg(g.device_cpu_sample)});
                dev |> filter(deny_none(dev.cpu > avg(dev.cpu)))
                    |> order_by(desc(dev.cpu),asc(dev.id)) |> top(4)
            };answer tree! {Answer [Table(data=rows)]};`;
            check(relative, bridge.model);
            assert.throws(() => check(relative.replace('avg(dev.cpu)', 'avg(dev.cpu,dev.id)'), bridge.model),
                /UQL does not support remote relative filters with a partition key/);
        }
        if (dialect === 'Sqlite') {
            const union = `data rows=query_remote! {
                let d=from_union!(ic::DeviceBase,ic::DeviceBase::ALL);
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
