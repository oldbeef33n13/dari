import assert from 'node:assert/strict';
import test from 'node:test';
import { dariHost, presentTable } from '../packages/dari-model/src/dari-host.ts';

const string = { kind: 'scalar', name: 'String' };
const float = { kind: 'scalar', name: 'Float' };
const ratio = { kind: 'option', inner: { ...float, presentation: { multiplier: 100, suffix: '%', precision: 2 } } };
const percent = { multiplier: 100, suffix: '%', decimals: 3, truncate: true };

test('展示只换算一次，精度、枚举和单位允许按列覆盖', () => {
  const fields = { fraction: ratio, raw: ratio, speed: float, capacity: string, temp: string, id: string, state: string };
  const source = { fraction: 0.29, raw: 29, speed: 125.3, capacity: '-3.678999', temp: '22.4', id: '000012', state: 'Normal' };
  const spec = {
    value_labels: { state: { entries: [['Normal', '可用']] } },
    displayFormats: {
      fraction: percent, raw: { suffix: '%' }, speed: { multiplier: 8, suffix: 'bps' },
      capacity: { decimals: 3, truncate: true, suffix: 'MB' }, temp: { suffix: '°C' },
    },
  };
  const visible = presentTable(spec, [source], fields).shown[0];
  assert.deepEqual(visible, {
    fraction: '29.000%', raw: '29%', speed: '1,002.4 bps', capacity: '-3.678 MB',
    temp: '22.4 °C', id: '000012', state: '可用',
  });
  const precise = presentTable({ ...spec, precision: 2 }, [source], fields).shown[0];
  assert.equal(precise.capacity, '-3.68 MB');
  assert.equal(presentTable({}, [{ fraction: 0.29 }], fields).shown[0].fraction, '29%');
  assert.equal(presentTable(spec, [{ raw: 0.1 + 0.2 }], fields).shown[0].raw, '0.3%');
  assert.equal(presentTable(spec, [{ speed: 0 }], fields).shown[0].speed, '0 bps');
  assert.equal(presentTable(spec, [{ temp: '未知' }], fields).shown[0].temp, '未知');
  const table = dariHost.renderFigure('Table', spec, [source], fields);
  assert.match(table.content, /29\.000% \| 29% \| 1,002\.4 bps \| -3\.678 MB/);
  assert.equal(source.fraction, 0.29);
});

test('时标、显式时区和零值规则分别生效，原始时刻与转换后时刻一致', () => {
  const fields = { raw: { kind: 'scalar', name: 'Int' }, converted: { kind: 'scalar', name: 'DateTimeUtc' }, stamp: string };
  const milliseconds = { timeEncoding: 'EpochMillis', timeZone: 'Asia/Shanghai', zeroIsNull: true };
  const spec = { displayFormats: {
    raw: milliseconds, converted: milliseconds, stamp: { timeEncoding: 'Rfc3339Text', timeZone: 'UTC' },
  } };
  const converted = '2026-12-12T00:00:00.000Z';
  const data = { raw: Date.parse(converted), converted, stamp: converted };
  const [first, zero] = presentTable(spec, [data, { raw: 0, converted: '1970-01-01T00:00:00Z', stamp: '未记录' }], fields).shown;
  assert.equal(first.raw, '2026-12-12 08:00:00 +08:00 [Asia/Shanghai]');
  assert.equal(first.converted, first.raw);
  assert.equal(first.stamp, '2026-12-12 00:00:00 +00:00 [UTC]');
  assert.deepEqual(zero, { raw: '—', converted: '—', stamp: '未记录' });
  const formats = { converted: { time_zone: 'America/New_York', date_style: 'Date' } };
  assert.equal(presentTable({ ...spec, formats }, [data], fields).shown[0].converted, '2026-12-11');
  assert.equal(presentTable({}, [{ raw: 0 }], fields).shown[0].raw, '0');
});

test('模型展示信息只进入图表显示，原始行标识、嵌入数据和显式单位保持不变', () => {
  const rows = [{ day: 'A', amount: 125 }, { day: 'B', amount: null }, { day: 'C', amount: 2 }];
  const fields = { day: string, amount: float };
  const spec = { x: 'day', value: 'amount', displayFormats: { amount: { multiplier: 8, suffix: 'bps' } } };
  const chart = dariHost.renderFigure('LineChart', spec, rows, fields);
  assert.equal(chart.lineChart?.unit, 'bps');
  assert.deepEqual(chart.lineChart?.rows.map(r => r.value), [1000, null, 16]);
  assert.match(chart.content, /A,125/);
  assert.match(chart.dataText!, /A,125/);
  assert.doesNotMatch(chart.content, /displayFormats/);
  assert.equal(rows[0].amount, 125);
  const explicit = dariHost.renderFigure('LineChart', { ...spec, unit: 'B/s' }, rows, fields);
  assert.equal(explicit.lineChart?.unit, 'B/s');
  assert.equal(explicit.lineChart?.rows[0].value, 125);
  const percentChart = dariHost.renderFigure('LineChart', { ...spec, displayFormats: { amount: percent } },
    [{ day: 'A', amount: 0.29 }], { day: string, amount: ratio });
  assert.equal(percentChart.lineChart?.rows[0].value, 29);
  assert.throws(() => dariHost.checkFigure('Table', { displayFormats: {} }, fields), /reserved/);
  assert.throws(() => dariHost.checkFigure('LineChart', spec, fields), /reserved/);
});
