import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {randomUUID} from 'node:crypto';
import {createRequire} from 'node:module';
import {check, resolve} from '@local/dari-core';
import {createIntegration} from '../packages/dari-model/src/dari-integration.ts';
import {pivotSql} from '../packages/dari-model/src/sqlite-pivot.ts';

const model = process.argv[2];
const postgres = process.env.DARI_TEST_POSTGRES;
if (!model || !postgres) throw Error('Pass the IC model path and set DARI_TEST_POSTGRES to a disposable PostgreSQL database');

const require = createRequire(new URL('../packages/dari-model/package.json', import.meta.url));
const {Client} = require('pg');
const client = new Client({connectionString: postgres});
const schema = 'dari_test_' + randomUUID().replaceAll('-', '');
const scoped = new URL(postgres);
scoped.searchParams.set('options', '-c search_path=' + schema);
const directory = mkdtempSync(join(tmpdir(), 'dari-postgres-'));
const database = join(directory, 'fixture.sqlite');
const local = new DatabaseSync(':memory:');
const seed = `CREATE TABLE "ServerDeviceKPI" ("resId" text, "tenantId" text, ts text, "memUsage" double precision);
INSERT INTO "ServerDeviceKPI" VALUES ('a','t','1',10),('a','t','2',85),('b','t','1',99),('b','t','2',NULL);
CREATE TABLE "PhysicalServerView" (id text, name text, "oriResId" text);
INSERT INTO "PhysicalServerView" VALUES ('a','A','oa'),('b','B','ob');
CREATE TABLE "PhysicalServerFan" (id text, "parentResId" text, name text);
INSERT INTO "PhysicalServerFan" VALUES ('1','oa','F1'),('2','oa','F2'),('3','ob','F3');
CREATE TABLE "EntNetworkElementView" (id text, name text, "ipAddress" text,
    classification text, "unifiedStatus" text, sn text, "productName" text, manufacturer text);
INSERT INTO "EntNetworkElementView" (id, name, "ipAddress") VALUES
    ('a', 'Alpha', '10.4.2.3'), ('b', 'Beta', '10.40.2.3'), ('c', 'Beta', '10.4.2.4');
CREATE TABLE "EnterprisePhysicalLink" (id text, "aNeResId" text, "zNeResId" text, "linkStatus" integer);
INSERT INTO "EnterprisePhysicalLink" VALUES ('l1', 'b', 'b', 2), ('l2', 'b', 'c', 4);
CREATE TABLE "NetworkDeviceKPI" ("resId" bigint, "tenantId" bigint, ts TIME_TYPE,
    "cpuUsage" double precision);
INSERT INTO "NetworkDeviceKPI" VALUES
    (1, 1, '2026-02-01T01:00:00Z', 20),
    (1, 1, '2026-02-02T01:00:00Z', 40),
    (2, 1, '2026-02-02T01:00:00Z', 60);`;

function source(filter = '', terminal = 'truncate(4)') {
    return `data rows = query_remote! {
        let a = from(ic::NetworkDevice::SOURCE);
        let b = from(ic::NetworkDevice::SOURCE);
        let x = a ${filter};
        let both = union_all!(ic::AbstractDevice, [x, b]);
        let projected = both |> project({id:both.device_id, Name:both.name});
        projected |> order_by(asc(projected.Name), asc(projected.id)) |> ${terminal}
    };
    answer tree! {Answer [Table(data=rows)]};`;
}

// Swapping the two bound strings changes both the selected rows and their count.
function membership(op: 'semi_join' | 'anti_join') {
    return `data rows = query_remote! {
        let a = from(ic::NetworkDevice::SOURCE);
        let b = from(ic::NetworkDevice::SOURCE);
        let lhs = a |> filter(a.device_name ${op === 'semi_join' ? '!=' : '=='} "Alpha") |> project({id:a.id, label:a.device_name});
        let rhs = b |> filter(b.device_name == "Beta") |> project({peer:b.id});
        let matched = lhs |> filter(${op === 'semi_join' ? '' : '!'}exists(rhs));
        matched |> order_by(asc(matched.id)) |> truncate(1)
    }; answer tree! {Answer [Table(data=rows)]};`;
}

const grouped = `data rows = query_remote! {
    let a = from(ic::NetworkDeviceKpi::SOURCE);
    let g = a |> group_by({day: utc_bucket(a.device_kpi_ts_raw, CalendarUnit::Day)});
    let grouped = g |> project({day: g.day, cpu: avg(a.device_cpu_sample)});
    grouped |> order_by(asc(grouped.day)) |> truncate(5)
}; answer tree! {Answer [Table(data=rows)]};`;

const paired = `data rows = query_remote! {
    let a = from(ic::NetworkDeviceKpi::SOURCE);
    let b = from(ic::NetworkDeviceKpi::SOURCE);
    let combined = a |> pair(b) |> filter(deny_none(a.device_cpu_sample < ic::CpuUtilization(30.0))) |> group_by({before:a,after:b});
    let results = combined |> project({before: avg(a.device_cpu_sample), after: avg(b.device_cpu_sample)});
    results |> order_by(desc(difference(results.after, results.before))) |> truncate(1)
}; answer tree! {Answer [Table(data=rows)]};`;

const integrations: Awaited<ReturnType<typeof createIntegration>>[] = [];
let seeded = false;
try {
    const disk = new DatabaseSync(database);
    try { disk.exec(seed.replace("TIME_TYPE", "text")); } finally { disk.close(); }
    await client.connect();
    await client.query('CREATE SCHEMA ' + schema);
    seeded = true;
    await client.query('SET search_path TO ' + schema);
    await client.query(seed.replace("TIME_TYPE", "timestamptz"));
    integrations.push(await createIntegration({model, database}));
    integrations.push(await createIntegration({model, postgres: scoped.href}));
    for (const [draft, expected] of [
        [`data rows=query_remote! {
            let a=from(ic::NetworkDevice::SOURCE);
            let l=from(ic::PhysicalLink::SOURCE);
            let hit=a |> filter(a.device_name == "Alpha" ||
                exists(ic::PHYSICAL_LINK_ATTACHED_DEVICE,l,a,deny_none(l.physical_link_status == ic::PhysicalLinkStatus::Fault)));
            let r=hit |> project({id:a.id});
            r |> order_by(asc(r.id)) |> truncate(5)
        };answer tree! {Answer [Table(data=rows)]};`, /共 2 条/],
        [`data rows=query_remote! {
            let kpi=from(ic::ServerKpi::SOURCE).as!(k);
            let srv=kpi |> connect(deny_none(ic::SERVER_KPI_OF_SERVER)).as!(d);
            let latest=srv |> top_per({device:d.id},desc(k.server_kpi_ts_raw),1);
            let hit=latest |> filter(deny_none(k.server_memory_sample > ic::MemoryUtilization(80.0)));
            let fans=hit |> connect(deny_none(ic::FAN_PARENT_SERVER)).as!(fan);
            let rows=fans |> project({dev_name:d.name,fan_name:fan.server_fan_name,mem:k.server_memory_sample});
            rows |> order_by(asc(rows.dev_name),asc(rows.fan_name)) |> truncate(100)
        };answer tree! {Answer [Table(data=rows)]};`, /共 2 条[\s\S]*F1[\s\S]*F2/],
        [`data rows=query_remote! {
            let d=from(ic::ServerDevice::SOURCE);
            let f=from(ic::ServerFan::SOURCE);
            let details=d |> connect(deny_none(ic::FAN_PARENT_SERVER),f,d)
                |> project({id:d.id,fan:f.server_fan_name});
            let page=details |> order_by(desc(details.fan)) |> truncate(2);
            page |> project({fan:page.id,label:page.fan})
        };answer tree! {Answer [Table(data=rows)]};`, /共 3 条，展示 2 条[\s\S]*F3[\s\S]*F2/],
        [source(), /共 6 条，展示 4 条/],
        [source('|> filter(a.device_name == "Beta" || a.device_name == "Beta")'), /共 5 条，展示 4 条/],
        [source('', 'top(4)'), /\| b \| Beta \|/],
        [source('|> filter(in_subnet(a.device_ip_address_ipv4, "10.4.0.0/16") |> unwrap_or(False))'), /共 5 条，展示 4 条/],
        [membership('semi_join').replace('filter(exists(rhs))','connect(deny_none(rhs))')
            .replace('project({peer:b.id})','group_by(b) |> project({peer:b.id,n:count()})'),
            /共 2 条，展示 1 条[\s\S]*\| b \| Beta \| b \| 1 \|/],
        [membership('semi_join'), /共 2 条，展示 1 条[\s\S]*\| b \| Beta \|/],
        [membership('anti_join'), /共 1 条[\s\S]*\| a \| Alpha \|/],
        [grouped, /2026-02-02 00:00:00 .*50%/],
        [paired, /共 1 条[\s\S]*20% \| 30%/],
        [grouped.replace('avg(a.device_cpu_sample)', 'max(a.device_cpu_sample)'), /60%/],
        [grouped.replace('utc_bucket(a.device_kpi_ts_raw, CalendarUnit::Day)', 'calendar_bucket(a.device_kpi_ts_raw, CalendarUnit::Day, TimeZone("America/New_York"))'), /2026-01-31 05:00:00 .*20%/],
    ] as const) {
        const output = integrations.map(integration => {
            const program = check(draft, integration.checker, integration.options);
            if(draft.includes('union_all!'))assert.ok(program.bindings.get('rows')?.type.inner?.fields?.Name);
            return resolve(program, {}, {
                model: integration.executor,
                contextContractId: integration.options.contextContractId
            }).answer;
        });
        assert.equal(output[1], output[0]);
        assert.match(output[1], expected);
    }
    const coordinates = "SELECT * FROM (VALUES (1, 'A', 20), (2, 'B', 40), (2, 'A', 10)) AS grid";
    const grid = `SELECT column1 AS day, column2 AS name, column3 AS value FROM (${coordinates}) AS cell`;
    const options = {index: 'day', columns: 'name', values: 'value', maxRows: 2, maxColumns: 1, rankColumns: 'SumDescKeyAsc' as const};
    const sqliteGrid = local.prepare(pivotSql(grid, options)).all();
    const pgGrid = (await client.query(pivotSql(coordinates + '(day, name, value)', options, 'postgres', true))).rows;
    assert.deepEqual(pgGrid.map(row => JSON.parse(row.cells)), sqliteGrid.map(row => JSON.parse(String(row.cells))));
    assert.deepEqual(JSON.parse(pgGrid[0].cells), [['B', 40]]);
    console.log('PostgreSQL and SQLite agree on UTC grouping and ranked sparse Pivot packing');
    console.log('SQLite and PostgreSQL agree on union_all, semi_join, anti_join, bindings, duplicate rows, ordering, and counts');
} finally {
    await Promise.all(integrations.map(integration => integration.close()));
    if (seeded) await client.query('DROP SCHEMA ' + schema + ' CASCADE');
    await client.end();
    local.close();
    rmSync(directory, {recursive: true, force: true});
}
