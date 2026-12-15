import { test } from 'node:test';
import assert from 'node:assert/strict';
import { withLatestMovingAverages, MA_TYPES, indicatorsQuery, registerIndicatorTools } from '../dist/tools/indicators.js';

// DWLF-329: dwlf_get_indicators passes the backend response through and adds
// the newest value per stored moving average.

test('adds the newest finite value per average and lists the missing ones', () => {
  const data = {
    symbol: 'BTC/USD',
    combined: true,
    indicators: [
      { type: 'sma50', data: [{ date: '2026-09-30', value: 77295.59 }, { date: '2026-10-01', value: 77723.59 }] },
      { type: 'sma50', data: [{ date: '2026-09-29', value: 76895.12 }] },
      { type: 'ema200', data: [{ date: '2026-10-01', value: 70100.1 }] },
      { type: 'sma10', data: [{ date: '2026-10-01', value: null }] },
    ],
  };
  const out = withLatestMovingAverages(data);
  assert.deepEqual(out.latest, {
    sma50: { date: '2026-10-01', value: 77723.59 },
    ema200: { date: '2026-10-01', value: 70100.1 },
  });
  assert.equal(out.missing.length, MA_TYPES.length - 2);
  assert.ok(out.missing.includes('sma10'));
  assert.equal(out.indicators, data.indicators, 'backend rows pass through');
  assert.equal(out.symbol, 'BTC/USD');
});

test('withheld values (a key not licensed for raw prices) are not reported as missing', () => {
  const data = {
    symbol: 'CAT',
    combined: true,
    valuesWithheld: { reason: 'licensing', alternative: 'dwlf_get_regime' },
    indicators: [{ type: 'ema10', data: [{ date: '2026-11-20', value: null }] }],
  };
  const out = withLatestMovingAverages(data);
  assert.deepEqual(out.latest, {});
  assert.equal(out.missing, null, 'withheld is not missing, and an empty list would read as complete');
  assert.deepEqual(out.valuesWithheld, data.valuesWithheld, 'the reason passes through');
});

test('an unexpected response shape is an error, not "no averages"', () => {
  assert.throws(() => withLatestMovingAverages({ success: true, data: {} }), /no indicators array/);
  assert.throws(() => withLatestMovingAverages(null), /no indicators array/);
});

test('MA_TYPES are the ten stored averages', () => {
  assert.deepEqual([...MA_TYPES].sort(), ['ema10', 'ema100', 'ema20', 'ema200', 'ema50', 'sma10', 'sma100', 'sma20', 'sma200', 'sma50']);
});

// DWLF-1084: a stored item can hold up to 500 values, so `days` is sent as `points` (values), with `limit` kept
// for an API that predates it.
test('days is asked for as points (values per average), limit kept for older APIs', () => {
  assert.deepEqual(indicatorsQuery(undefined), { types: MA_TYPES.join(','), points: 1, limit: 1, combine: 'true' });
  assert.deepEqual(indicatorsQuery(30), { types: MA_TYPES.join(','), points: 30, limit: 30, combine: 'true' });
});

// The handler: it sends that query, and an API that ignores `points` (500-value items) is cut to `days` values.
const setup = (reply) => {
  const calls = [];
  const handlers = {};
  const server = { tool: (name, _desc, _schema, fn) => { handlers[name] = fn; } };
  const client = { get: async (path, params) => { calls.push({ path, params }); return reply; } };
  registerIndicatorTools(server, client);
  return { calls, call: async (args) => JSON.parse((await handlers.dwlf_get_indicators(args)).content[0].text) };
};
const day = (i) => new Date(Date.UTC(2025, 0, 1) + i * 86400000).toISOString().slice(0, 10);
const series = (from, n) => Array.from({ length: n }, (_, k) => ({ date: day(from + k), value: from + k }));

test('dwlf_get_indicators sends points and limit, and returns at most days values per average', async () => {
  const reply = { combined: true, indicators: [{ type: 'sma50', data: series(0, 500) }, { type: 'sma50', data: series(500, 20) }] };
  const { calls, call } = setup(reply);
  const one = await call({ symbol: 'btc/usd' });
  const three = await call({ symbol: 'BTC-USD', days: 3 });
  assert.deepEqual(calls.map((c) => c.params.points), [1, 3]);
  assert.deepEqual(calls.map((c) => c.params.limit), [1, 3]);
  assert.equal(calls[0].path, '/chart-indicators/BTC-USD');
  assert.deepEqual(one.indicators.flatMap((r) => r.data.map((p) => p.date)), [day(519)]);
  assert.deepEqual(three.indicators.flatMap((r) => r.data.map((p) => p.date)).sort(), [day(517), day(518), day(519)]);
  assert.deepEqual(three.latest.sma50, { date: day(519), value: 519 });
});
