import { test } from 'node:test';
import assert from 'node:assert/strict';
import { registerCycleWindowTools } from '../dist/tools/cycle-windows.js';

// DWLF-416: dwlf_get_cycle_windows asks for each window's derived price zone only when `depth` is set.
const setup = () => {
  const calls = [];
  let handler, description, schema;
  const server = { tool: (_name, desc, shape, fn) => { description = desc; schema = shape; handler = fn; } };
  const client = { get: async (path, params) => { calls.push({ path, params }); return { ok: true }; } };
  registerCycleWindowTools(server, client);
  return { calls, description, schema, call: (args) => handler(args) };
};

test('depth: true adds depth=1; without it the request is unchanged', async () => {
  const { calls, call } = setup();
  await call({ symbol: 'aapl', depth: true });
  await call({ symbol: 'aapl', history: 2 });
  assert.deepEqual(calls, [
    { path: '/cycles/windows', params: { symbol: 'AAPL', timeframe: '1w', depth: '1' } },
    { path: '/cycles/windows', params: { symbol: 'AAPL', timeframe: '1w', history: '2' } },
  ]);
});

// Stored history is redrawn on the pivots that still stand, so it leaves out turns that were called and withdrawn.
test('past windows are described as hindsight, never as a way to judge reliability', () => {
  const { description, schema } = setup();
  for (const text of [description, schema.history.description]) {
    assert.match(text, /hindsight/i);
    assert.match(text, /not a track record/i);
    assert.doesNotMatch(text, /judge how/i);
  }
});
