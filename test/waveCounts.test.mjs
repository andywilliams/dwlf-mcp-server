import { test } from 'node:test';
import assert from 'node:assert/strict';
import { registerWaveCountTools } from '../dist/tools/wave-counts.js';

// DWLF-179: dwlf_get_wave_counts passes the engine's answer through whole, and says it is not a signal.
const setup = (get = async () => ({ statement: 'not a signal' })) => {
  const calls = [];
  let tool;
  const server = { tool: (name, description, _schema, handler) => { tool = { name, description, handler }; } };
  registerWaveCountTools(server, { get: async (path) => { calls.push(path); return get(); } });
  return { calls, tool };
};

test('one symbol goes to the path form in dash spelling, and the answer comes back whole', async () => {
  const { calls, tool } = setup();
  const res = await tool.handler({ symbol: 'xau/usd' });
  assert.deepEqual(calls, ['/wave-counts/XAU-USD']);
  assert.deepEqual(JSON.parse(res.content[0].text), { statement: 'not a signal' });
});

test('a blank symbol is a usage error, not a call', async () => {
  const { calls, tool } = setup();
  const res = await tool.handler({ symbol: '  ' });
  assert.equal(res.isError, true);
  assert.equal(calls.length, 0);
});

test('a refusal reaches the agent in the engine\'s words', async () => {
  const { tool } = setup(async () => { throw new Error('HTTP 404 — Wave counts are not available yet.'); });
  const res = await tool.handler({ symbol: 'SPY' });
  assert.equal(res.isError, true);
  assert.match(res.content[0].text, /not available yet/);
});

test('the description tells an agent to give every count and the statement, and that it is no signal', () => {
  const { tool } = setup();
  for (const said of [/NOT a signal/, /shuffled/, /`statement`/, /EVERY count/, /both timeframes/]) {
    assert.match(tool.description, said);
  }
});
