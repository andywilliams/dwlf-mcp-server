import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { DWLFClient } from '../dist/client.js';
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

test('a refusal reaches the agent in the words the description names, through the real client', async () => {
  const refusals = [
    [404, { error: { code: 'WAVE_COUNTS_DISABLED', message: 'Wave counts are not available yet.', status: 404 } }, /Wave counts are not available yet/],
    [404, { error: { code: 'UNKNOWN_SYMBOL', message: "Unknown symbol 'NOPE'.", status: 404 }, symbol: 'NOPE' }, /Unknown symbol/],
  ];
  for (const [status, body, words] of refusals) {
    const server = http.createServer((_req, res) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); });
    await new Promise((r) => { server.listen(0, '127.0.0.1', r); });
    try {
      const client = new DWLFClient({ baseURL: `http://127.0.0.1:${server.address().port}`, apiKey: 'k' });
      const { tool } = setup(() => client.get('/wave-counts/X'));
      const res = await tool.handler({ symbol: 'X' });
      assert.equal(res.isError, true);
      assert.match(res.content[0].text, words);
      assert.match(tool.description, words);
    } finally { server.close(); }
  }
});

test('the description tells an agent to give every count and the statement, and that it is no signal', () => {
  const { tool } = setup();
  for (const said of [/NOT a signal/, /shuffled/, /`statement`/, /EVERY count/, /both timeframes/]) {
    assert.match(tool.description, said);
  }
});
