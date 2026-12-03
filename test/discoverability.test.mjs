import { test } from 'node:test';
import assert from 'node:assert/strict';
import { registerMarketDataTools } from '../dist/tools/market-data.js';
import { registerCycleStateTools } from '../dist/tools/cycle-state.js';
import { registerStructureTools } from '../dist/tools/structure.js';
import { registerCotTools } from '../dist/tools/cot.js';
import { registerEventCatalogueTools } from '../dist/tools/event-catalogue.js';
import { registerSignalTools } from '../dist/tools/signals.js';

// DWLF-1011 (discoverability T4): multi-type events, and the read tools an agent could not reach before.
const setup = (register, reply = () => ({ ok: true })) => {
  const calls = [];
  const tools = new Map();
  const server = { tool: (name, description, schema, fn) => { tools.set(name, { description, schema, fn }); } };
  const client = { get: async (path, params) => { calls.push({ path, params }); return reply(path, params); } };
  register(server, client);
  return { calls, tools, call: (name, args) => tools.get(name).fn(args) };
};
const sent = (calls) => calls.map(({ path, params }) => ({
  path,
  params: params && Object.fromEntries(Object.entries(params).filter(([, v]) => v !== undefined)),
}));

test('dwlf_get_events: `types` goes as eventTypes in one call, `type` joins it, and no `type` is sent beside it', async () => {
  const { calls, call } = setup(registerMarketDataTools);
  await call('dwlf_get_events', {
    symbol: 'xauusd', types: ['smc.orderBlock.formed', 'smc.orderBlock.tested'], type: 'smc.orderBlock.mitigated', fromDate: '2026-06-01',
  });
  assert.deepEqual(sent(calls), [{
    path: '/events',
    params: { symbol: 'XAU-USD', eventTypes: 'smc.orderBlock.formed,smc.orderBlock.tested,smc.orderBlock.mitigated', fromDate: '2026-06-01' },
  }]);
});

test('dwlf_get_events: a single `type` and a caller cursor are sent as before; filtersApplied echoes the list', async () => {
  const { calls, call } = setup(registerMarketDataTools, () => ({ events: [], cursor: null }));
  await call('dwlf_get_events', { type: 'cycle.low.confirmed', cursor: 'abc' });
  const out = await call('dwlf_get_events', { types: ['cycle.low.confirmed', 'cycle.low.confirmed'], days: 30 });
  assert.deepEqual(sent(calls), [
    { path: '/events', params: { type: 'cycle.low.confirmed', cursor: 'abc' } },
    { path: '/events', params: { eventTypes: 'cycle.low.confirmed', days: 30 } },
  ]);
  assert.deepEqual(JSON.parse(out.content[0].text).filtersApplied.types, ['cycle.low.confirmed']);
});

test('dwlf_get_events: `types` with a custom-event filter is refused, not silently ignored by the API', async () => {
  const { calls, call } = setup(registerMarketDataTools);
  const out = await call('dwlf_get_events', { types: ['custom_event'], customEventId: 'e1' });
  assert.equal(out.isError, true);
  assert.equal(calls.length, 0);
});

test('dwlf_get_events: the description names the SMC families, the smc block and the filed-date rule; no 4h timeframe', () => {
  const { tools } = setup(registerMarketDataTools);
  const { description, schema } = tools.get('dwlf_get_events');
  for (const phrase of ['smc.orderBlock.formed', 'smc.fvg.formed', 'smc.bos.bullish', 'smc.choch.bullish', 'smc.liquidity.sweep.bullish',
    'smc.range.discount', '`smc` block', 'FILED', 'eventTimestamp', 'PIVOT candle']) {
    assert.ok(description.includes(phrase), phrase);
  }
  assert.deepEqual(schema.timeframe.unwrap().options, ['1w', '1d', '1h']);
  assert.ok(!/fired in the last/.test(schema.days.description), 'days is worded as the filed date');
  // DWLF-1017: the DSS ids, on daily and weekly, with the weekly dating rule.
  for (const phrase of ['DSS (daily and weekly)', 'dss.cross.bullish', 'dss.level.oversold', 'dss.exit.oversold', 'knowable at the week\'s close']) {
    assert.ok(description.includes(phrase), phrase);
  }
});

test('dwlf_get_cycle_state and dwlf_get_watchlist_setups read /cycles/state and /cycles/setups; state points at the windows tool', async () => {
  const { calls, tools, call } = setup(registerCycleStateTools);
  await call('dwlf_get_cycle_state', { symbol: 'nem', timeframe: '1d' });
  await call('dwlf_get_cycle_state', { symbol: 'btc', timeframe: '1w', side: 'low' });
  await call('dwlf_get_watchlist_setups', {});
  await call('dwlf_get_watchlist_setups', { recencyBars: 5 });
  assert.deepEqual(sent(calls), [
    { path: '/cycles/state', params: { symbol: 'NEM', timeframe: '1d' } },
    { path: '/cycles/state', params: { symbol: 'BTC-USD', timeframe: '1w', side: 'low' } },
    { path: '/cycles/setups', params: undefined },
    { path: '/cycles/setups', params: { recencyBars: '5' } },
  ]);
  assert.ok(tools.get('dwlf_get_cycle_state').description.includes('dwlf_get_cycle_windows'));
  // DWLF-1015: daily serves the stored window too; the engine buffer is engineQuantiles, never the window.
  for (const phrase of ['`window-store` (weekly and daily)', '`engineQuantiles`', '`state-row` (hourly)', '`windowUnavailable`']) {
    assert.ok(tools.get('dwlf_get_cycle_state').description.includes(phrase), phrase);
  }
});

test('dwlf_get_swings and dwlf_get_fib_levels pick their route from timeframe / source', async () => {
  const { calls, call } = setup(registerStructureTools);
  await call('dwlf_get_swings', { symbol: 'aapl' });
  await call('dwlf_get_swings', { symbol: 'xau', timeframe: 'weekly', type: 'low' });
  await call('dwlf_get_swings', { symbol: 'aapl', timeframe: 'hourly' });
  await call('dwlf_get_fib_levels', { symbol: 'xau' });
  await call('dwlf_get_fib_levels', { symbol: 'xau', source: 'mine' });
  assert.deepEqual(sent(calls), [
    { path: '/swings/AAPL', params: {} },
    { path: '/swings/weekly/XAU-USD', params: { type: 'low' } },
    { path: '/swings/AAPL', params: { timeframe: 'hourly' } },
    { path: '/fib-levels/system/XAU-USD', params: undefined },
    { path: '/fib-levels/XAU-USD', params: undefined },
  ]);
});

test('dwlf_get_cot: market is required (the API alone defaults to SILVER); 52 weeks unless a window or limit is given', async () => {
  const { calls, tools, call } = setup(registerCotTools);
  assert.equal(tools.get('dwlf_get_cot').schema.market.isOptional(), false);
  await call('dwlf_get_cot', { market: 'GOLD' });
  await call('dwlf_get_cot', { market: 'BTC', fromDate: '2026-01-01' });
  await call('dwlf_get_cot', { market: 'SILVER', limit: 10 });
  assert.deepEqual(sent(calls), [
    { path: '/markets/cot', params: { market: 'GOLD', limit: 52 } },
    { path: '/markets/cot', params: { market: 'BTC', fromDate: '2026-01-01' } },
    { path: '/markets/cot', params: { market: 'SILVER', limit: 10 } },
  ]);
});

test('dwlf_list_event_types filters by prefix and drops descriptions only for the unfiltered list', async () => {
  const catalogue = {
    events: [
      { type: 'smc.orderBlock.formed', module: 'smc', label: 'OB formed', description: 'd1' },
      { type: 'cycle.low.confirmed', module: 'cycle', label: 'Cycle low', description: 'd2' },
    ],
    revisionTaxonomy: { version: 1 },
  };
  const { call } = setup(registerEventCatalogueTools, () => catalogue);
  const smc = JSON.parse((await call('dwlf_list_event_types', { prefix: 'smc.' })).content[0].text);
  assert.deepEqual(smc.events, [catalogue.events[0]]);
  assert.equal(smc.filtersApplied.catalogueCount, 2);
  assert.deepEqual(smc.revisionTaxonomy, { version: 1 }, 'other backend fields pass through');
  const all = JSON.parse((await call('dwlf_list_event_types', {})).content[0].text);
  assert.equal(all.count, 2);
  assert.ok(all.events.every((e) => !('description' in e)));
  const none = JSON.parse((await call('dwlf_list_event_types', { prefix: 'smc.*' })).content[0].text);
  assert.equal(none.count, 0);
  assert.ok(none.filtersApplied.hint);
});

test('dwlf_get_onchain_events_as_of defaults to BTCOC and sends types as eventTypes', async () => {
  const { calls, call } = setup(registerEventCatalogueTools);
  await call('dwlf_get_onchain_events_as_of', { asOf: '2026-11-01T00:00:00Z', types: ['onchain.sth_sopr.lose'] });
  assert.deepEqual(sent(calls), [{
    path: '/onchain/events/as-of',
    params: { symbol: 'BTCOC-USD', asOf: '2026-11-01T00:00:00Z', eventTypes: 'onchain.sth_sopr.lose' },
  }]);
});

test('dwlf_get_signal_track_record reads /signals/track-record for one symbol', async () => {
  const { calls, call } = setup(registerSignalTools);
  await call('dwlf_get_signal_track_record', { symbol: 'btcusd', event: 'dss.cross.bullish' });
  assert.deepEqual(sent(calls), [{ path: '/signals/track-record', params: { symbol: 'BTC-USD', event: 'dss.cross.bullish' } }]);
});

test('dwlf_get_events, scoped read: a caller cursor is not used, and `limit` caps the total with filtersApplied.capped', async () => {
  const pages = [{ events: [1, 2, 3], cursor: 'p2' }, { events: [4, 5], cursor: null }];
  let i = 0;
  const { calls, call } = setup(registerMarketDataTools, () => pages[i++]);
  const out = JSON.parse((await call('dwlf_get_events', { customEventId: 'e1', limit: 4, cursor: 'stale', days: 2000 })).content[0].text);
  assert.equal(calls[0].params.cursor, undefined);
  assert.equal(calls[1].params.cursor, 'p2');
  assert.deepEqual(out.events, [1, 2, 3, 4]);
  assert.equal(out.cursor, null);
  assert.deepEqual(out.filtersApplied.capped, { returned: 4, matched: 5 });
});

test('dwlf_list_event_types: a catalogue answer without an `events` list is an error, never an empty catalogue', async () => {
  for (const reply of [{ data: { events: [] } }, [{ type: 'x' }], null]) {
    const { call } = setup(registerEventCatalogueTools, () => reply);
    const out = await call('dwlf_list_event_types', {});
    assert.equal(out.isError, true, JSON.stringify(reply));
  }
});
