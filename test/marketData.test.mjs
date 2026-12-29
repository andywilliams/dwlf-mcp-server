import { test } from 'node:test';
import assert from 'node:assert/strict';
import { registerMarketDataTools } from '../dist/tools/market-data.js';

// DWLF-435: dwlf_get_market_data sends the documented default of 50 when no limit is given.
const setup = () => {
  const calls = [];
  const handlers = {};
  const server = { tool: (name, _desc, _schema, fn) => { handlers[name] = fn; } };
  const client = { get: async (path, params) => { calls.push({ path, params }); return { candles: [] }; } };
  registerMarketDataTools(server, client);
  return { calls, handlers, call: (args) => handlers.dwlf_get_market_data(args) };
};

test('no limit sends 50 rather than leaving the API default of thousands', async () => {
  const { calls, call } = setup();
  await call({ symbol: 'btc/usd' });
  assert.deepEqual(calls, [{ path: '/market-data/BTC-USD', params: { timeframe: undefined, limit: 50 } }]);
});

test('an explicit limit is passed through', async () => {
  const { calls, call } = setup();
  await call({ symbol: 'XAU-USD', timeframe: 'weekly', limit: 520 });
  assert.deepEqual(calls[0].params, { timeframe: 'weekly', limit: 520 });
});

// DWLF-416: dwlf_get_cycle_setups asks for each setup's depth band only when `depth` is set.
test('cycle setups: depth: true adds depth=1; without it the request is unchanged', async () => {
  const { calls, handlers } = setup();
  await handlers.dwlf_get_cycle_setups({ depth: true });
  await handlers.dwlf_get_cycle_setups({});
  assert.deepEqual(calls, [
    { path: '/screener/cycle-setups', params: { depth: '1' } },
    { path: '/screener/cycle-setups', params: undefined },
  ]);
});

// DWLF-1058: dwlf_get_smc_table reads up to 10 symbols in one /smc call.
test('smc table: one /smc call with the normalised, de-duplicated list', async () => {
  const { calls, handlers } = setup();
  const res = await handlers.dwlf_get_smc_table({ symbols: ['eur/usd', 'XAU-USD', ' EUR-USD ', 'SPY'] });
  assert.equal(res.isError, undefined);
  assert.deepEqual(calls, [{ path: '/smc', params: { symbols: 'EUR-USD,XAU-USD,SPY' } }]);
});

test('smc table: a blank symbol is a usage error, and nothing is called', async () => {
  const { calls, handlers } = setup();
  const res = await handlers.dwlf_get_smc_table({ symbols: ['SPY', ' '] });
  assert.equal(res.isError, true);
  assert.match(res.content[0].text, /none blank/);
  assert.deepEqual(calls, []);
});

test('smc table: an API error comes back as a tool error naming the symbols', async () => {
  const handlers = {};
  const server = { tool: (name, _d, _s, fn) => { handlers[name] = fn; } };
  registerMarketDataTools(server, { get: async () => { throw new Error('HTTP 403 — plan required'); } });
  const res = await handlers.dwlf_get_smc_table({ symbols: ['BTCOC'] });
  assert.equal(res.isError, true);
  assert.match(res.content[0].text, /SMC table for BTCOC.*HTTP 403/);
});

test('smc table: a comma-joined entry is split, so each symbol is normalised and counted', async () => {
  const { calls, handlers } = setup();
  await handlers.dwlf_get_smc_table({ symbols: ['btc,eur/usd', 'SPY'] });
  assert.deepEqual(calls, [{ path: '/smc', params: { symbols: 'BTC-USD,EUR-USD,SPY' } }]);
  const many = Array.from({ length: 11 }, (_, i) => `S${i}`).join(',');
  const res = await handlers.dwlf_get_smc_table({ symbols: [many] });
  assert.equal(res.isError, true);
  assert.match(res.content[0].text, /1 to 10 symbols.*\(11 given\)/);
  assert.equal(calls.length, 1);
});

// DWLF-367: families of related assets and their pairs.
test('families: one /families call, passed through; an API error is a tool error', async () => {
  const { calls, handlers } = setup();
  const res = await handlers.dwlf_get_families({});
  assert.equal(res.isError, undefined);
  assert.deepEqual(JSON.parse(res.content[0].text), { candles: [] });
  assert.deepEqual(calls, [{ path: '/families', params: undefined }]);

  const failing = {};
  registerMarketDataTools({ tool: (name, _d, _s, fn) => { failing[name] = fn; } }, { get: async () => { throw new Error('HTTP 500'); } });
  const failed = await failing.dwlf_get_families({});
  assert.equal(failed.isError, true);
  assert.match(failed.content[0].text, /families: HTTP 500/);
});

test('families: the description tells an agent what a pair is, and what not to say about one', () => {
  const descriptions = {};
  registerMarketDataTools({ tool: (name, description) => { descriptions[name] = description; } }, {});
  const text = descriptions.dwlf_get_families;
  for (const word of ['one asset divided by another', 'lastSession', 'NOT a symbol', 'no reliable lead', 'not missing data']) { assert.ok(text.includes(word), word); }
});
