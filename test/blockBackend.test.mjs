// The Block profile's backend switch (DWLF-876, docs/design/block-repoint.md D1/D3).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { resolveBlockBackend, BLOCK_API_TOOLS, BLOCK_TOOLS } from '../dist/profiles.js';
import { BlockApiClient, BlockApiError } from '../dist/block/client.js';

test('block defaults to block-api (0.78.0), every other profile to spt; spt by flag or env is the rollback; an unknown value or a non-block profile is refused', () => {
  assert.equal(resolveBlockBackend([], {}, 'block'), 'block-api');
  assert.equal(resolveBlockBackend([], {}, 'full'), 'spt');
  assert.equal(resolveBlockBackend(['--block-backend', 'spt'], {}, 'block'), 'spt');
  assert.equal(resolveBlockBackend([], { DWLF_BLOCK_BACKEND: 'SPT' }, 'block'), 'spt');
  assert.equal(resolveBlockBackend(['--block-backend', 'block-api'], {}, 'block'), 'block-api');
  assert.equal(resolveBlockBackend(['--block-backend=BLOCK-API'], {}, 'block'), 'block-api');
  assert.equal(resolveBlockBackend([], { DWLF_BLOCK_BACKEND: 'block-api' }, 'block'), 'block-api');
  assert.equal(resolveBlockBackend(['--block-backend', 'spt'], { DWLF_BLOCK_BACKEND: 'block-api' }, 'block'), 'spt', 'the flag wins');
  assert.equal(resolveBlockBackend([], { DWLF_BLOCK_BACKEND: '' }, 'block'), 'block-api', 'an empty env var is unset');
  assert.throws(() => resolveBlockBackend(['--block-backend', 'sptt'], {}, 'block'), /Unknown Block backend/);
  assert.throws(() => resolveBlockBackend(['--block-backend'], {}, 'block'), /needs a value/);
  assert.throws(() => resolveBlockBackend([], { DWLF_BLOCK_BACKEND: 'block-api' }, 'full'), /--profile block only/);
});

test('block-api offers only launch-set tools: every one but the new series and occurrences tools exists on spt too', () => {
  assert.deepEqual([...BLOCK_API_TOOLS].filter((t) => !BLOCK_TOOLS.has(t)), ['dwlf_get_series', 'dwlf_get_occurrences']);
});

/** A local stand-in for the Block API that records what it was asked. */
const upstream = async (status, body) => {
  const seen = [];
  const server = createServer((req, res) => { seen.push({ url: req.url, auth: req.headers.authorization }); res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { url: `http://127.0.0.1:${server.address().port}`, seen, close: () => new Promise((r) => server.close(r)) };
};

test('BlockApiClient: no key → /public/v1 with no Authorization; a key → /v1 with Bearer; undefined params dropped', async () => {
  const api = await upstream(200, { summary: 'ok' });
  try {
    await new BlockApiClient({ baseURL: api.url, apiKey: undefined }).get('/events', { types: 'a,b', from: undefined });
    await new BlockApiClient({ baseURL: `${api.url}/`, apiKey: 'dwlfk_test' }).get('/conditions');
    assert.deepEqual(api.seen, [{ url: '/public/v1/events?types=a,b', auth: undefined }, { url: '/v1/conditions', auth: 'Bearer dwlfk_test' }]);
  } finally { await api.close(); }
});

test('BlockApiClient: the Block API\'s error body is kept whole in the error the tool returns', async () => {
  const body = { error: 'PLAN_REQUIRED', requiredPlan: 'block', upgradeUrl: 'https://block.dwlf.co.uk/pricing', pricingUrl: 'https://api.block.dwlf.co.uk/public/v1/pricing' };
  const api = await upstream(403, body);
  try {
    await assert.rejects(new BlockApiClient({ baseURL: api.url, apiKey: undefined }).get('/series/x'), (e) => e instanceof BlockApiError && e.status === 403
      && e.message.includes('PLAN_REQUIRED') && e.message.includes(body.upgradeUrl) && e.message.includes(body.pricingUrl));
  } finally { await api.close(); }
});

test('BlockApiClient: an unreachable API is an error with no status, not a hang or a crash', async () => {
  await assert.rejects(new BlockApiClient({ baseURL: 'http://127.0.0.1:9', apiKey: undefined, timeoutMs: 2000 }).get('/conditions'),
    (e) => e instanceof BlockApiError && e.status === null && /unreachable/.test(e.message));
});

test('registerForProfile refuses the block-api backend on any profile but block', async () => {
  const { registerForProfile } = await import('../dist/register.js');
  const { McpServer } = await import('@modelcontextprotocol/sdk/server/mcp.js');
  assert.throws(() => registerForProfile(new McpServer({ name: 't', version: '0' }), 'full', 'block-api'), /--profile block only/);
});

test('dwlf_explain_event on block-api: an events read that fails still answers with the definition and says why', async () => {
  const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
  const { StdioClientTransport } = await import('@modelcontextprotocol/sdk/client/stdio.js');
  const { join, dirname } = await import('node:path');
  const { fileURLToPath } = await import('node:url');
  const catalogue = { responseVersion: 1, summary: 'c', items: [{ id: 'onchain.x', kind: 'eventType', family: 'cost-basis' }], definitions: { 'onchain.x': 'd' }, pricingUrl: 'p' };
  const server = createServer((req, res) => {
    if (req.url.startsWith('/public/v1/catalogue')) { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(catalogue)); return; }
    res.writeHead(503, { 'content-type': 'application/json' }); res.end(JSON.stringify({ error: 'UNAVAILABLE' }));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const root = join(dirname(fileURLToPath(import.meta.url)), '..');
  const mcp = new Client({ name: 't', version: '0' });
  try {
    await mcp.connect(new StdioClientTransport({ command: process.execPath, args: [join(root, 'dist/index.js'), '--profile', 'block'],
      env: { PATH: process.env.PATH || '', DWLF_BLOCK_BACKEND: 'block-api', BLOCK_API_URL: `http://127.0.0.1:${server.address().port}` }, stderr: 'ignore' }));
    const r = await mcp.callTool({ name: 'dwlf_explain_event', arguments: { eventType: 'onchain.x' } });
    assert.notEqual(r.isError, true);
    const out = JSON.parse(r.content[0].text);
    assert.deepEqual(out.items, catalogue.items);
    assert.equal(out.occurrences, undefined);
    assert.match(out.occurrencesUnavailable, /Block API 503: .*UNAVAILABLE/);
  } finally { await mcp.close().catch(() => {}); await new Promise((r) => server.close(r)); }
});

test('the catalogue is read once per 15 minutes, and a failed read is not kept', async () => {
  const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
  const { StdioClientTransport } = await import('@modelcontextprotocol/sdk/client/stdio.js');
  const { join, dirname } = await import('node:path');
  const { fileURLToPath } = await import('node:url');
  const catalogue = { responseVersion: 1, summary: 'c', items: [{ id: 'onchain.x', kind: 'eventType', family: 'cost-basis', name: 'X' }], definitions: { 'onchain.x': 'hash ribbon' }, pricingUrl: 'p' };
  let hits = 0;
  const server = createServer((req, res) => {
    hits += 1;
    const ok = hits !== 1; // the first catalogue read fails
    res.writeHead(ok ? 200 : 503, { 'content-type': 'application/json' }); res.end(JSON.stringify(ok ? catalogue : { error: 'DOWN' }));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const root = join(dirname(fileURLToPath(import.meta.url)), '..');
  const mcp = new Client({ name: 't', version: '0' });
  try {
    await mcp.connect(new StdioClientTransport({ command: process.execPath, args: [join(root, 'dist/index.js'), '--profile', 'block'],
      env: { PATH: process.env.PATH || '', DWLF_BLOCK_BACKEND: 'block-api', BLOCK_API_URL: `http://127.0.0.1:${server.address().port}` }, stderr: 'ignore' }));
    const call = (args) => mcp.callTool({ name: 'dwlf_describe_onchain_events', arguments: args });
    assert.equal((await call({ family: 'cost-basis' })).isError, true, 'the failed read is the answer');
    assert.notEqual((await call({ family: 'cost-basis' })).isError, true, 'and is not kept: the next call reads again');
    const found = await call({ search: 'hash ribbon' });
    assert.deepEqual(JSON.parse(found.content[0].text).items.map((i) => i.id), ['onchain.x'], 'search reads the definition');
    assert.equal(hits, 2, 'the good read is kept: the third call made no request');
    const none = await call({ family: 'nope' });
    assert.equal(none.isError, true);
    assert.match(none.content[0].text, /Families: cost-basis/);
  } finally { await mcp.close().catch(() => {}); await new Promise((r) => server.close(r)); }
});

test('describe caps an answer at 40 whole items and says how many matched', async () => {
  const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
  const { StdioClientTransport } = await import('@modelcontextprotocol/sdk/client/stdio.js');
  const { join, dirname } = await import('node:path');
  const { fileURLToPath } = await import('node:url');
  const items = Array.from({ length: 45 }, (_, i) => ({ id: `onchain.t${i}`, kind: 'eventType', family: 'mining', name: `T${i}` }));
  const catalogue = { responseVersion: 1, summary: 'c', items, definitions: Object.fromEntries(items.map((i) => [i.id, 'price'])), pricingUrl: 'p' };
  const server = createServer((req, res) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(catalogue)); });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const root = join(dirname(fileURLToPath(import.meta.url)), '..');
  const mcp = new Client({ name: 't', version: '0' });
  try {
    await mcp.connect(new StdioClientTransport({ command: process.execPath, args: [join(root, 'dist/index.js'), '--profile', 'block'],
      env: { PATH: process.env.PATH || '', DWLF_BLOCK_BACKEND: 'block-api', BLOCK_API_URL: `http://127.0.0.1:${server.address().port}` }, stderr: 'ignore' }));
    const out = JSON.parse((await mcp.callTool({ name: 'dwlf_describe_onchain_events', arguments: { search: 'price' } })).content[0].text);
    assert.equal(out.items.length, 40);
    assert.equal(out.matched, 45);
    assert.equal(out.shown, 40);
    assert.equal(Object.keys(out.definitions).length, 40, 'definitions follow the items shown');
  } finally { await mcp.close().catch(() => {}); await new Promise((r) => server.close(r)); }
});

test('events past the cap (DWLF-943): the newest 30 whole, upstream order, every other field as served, counts over all', async () => {
  const { boundedEvents, MAX_EVENTS } = await import('../dist/block/tools.js');
  const { selectionFailures } = await import('../eval/envelope.mjs');
  const { sentenceFailures } = await import('../eval/snapshot.mjs');
  // 45 events over 15 days, oldest first as the API lists them; every third one locked.
  const items = Array.from({ length: 45 }, (_, n) => ({ id: `e${n}`, eventType: n % 2 ? 'onchain.a' : 'onchain.b', family: n % 2 ? 'whales' : 'mining',
    date: `2026-10-${String(1 + Math.floor(n / 3)).padStart(2, '0')}`, knowableAt: `2026-10-0${1 + (n % 3)}T00:00:00Z`, ...(n % 3 ? {} : { locked: true }) }));
  const body = { responseVersion: 1, summary: '45 events.', items, definitions: { 'onchain.a': 'da', 'onchain.b': 'db' }, pricingUrl: 'p' };
  const out = boundedEvents(body, 'types, from or to');
  assert.equal(MAX_EVENTS, 30);
  assert.deepEqual(out.items, items.slice(15), 'the newest 30, whole and in upstream order');
  assert.deepEqual(Object.keys(out).filter((k) => !(k in body)), ['mcpCut'], 'one added key');
  assert.deepEqual([out.mcpCut.matched, out.mcpCut.shown], [45, 30]);
  assert.deepEqual(out.mcpCut.eventCounts.byFamily, { mining: { count: 23, locked: 8 }, whales: { count: 22, locked: 7 } });
  assert.deepEqual(out.mcpCut.eventCounts.byType['onchain.b'], { count: 23, first: '2026-10-01', last: '2026-10-15' });
  assert.deepEqual(selectionFailures(out, [body]), [], 'held to the selection rule');
  assert.deepEqual(sentenceFailures(out.mcpCut.narrow), [], 'the note passes the wording list');
  // Three a day: the newest 30 are items 15..44, so 2026-10-06 (items 15..17) is the oldest day kept, in full.
  assert.deepEqual([out.mcpCut.oldestShown, out.mcpCut.oldestShownComplete], ['2026-10-06', true]);
  assert.match(out.mcpCut.narrow, /^The newest 30 of 45 events, each whole, back to 2026-10-06\. .* narrow with types, from or to\.$/);
  // Drop the newest: the 30 are items 14..43, and 2026-10-05 (items 12..14) is kept only in part.
  const partial = boundedEvents({ ...body, items: items.slice(0, 44) }, 'from or to');
  assert.deepEqual([partial.mcpCut.oldestShown, partial.mcpCut.oldestShownComplete], ['2026-10-05', false]);
  assert.match(partial.mcpCut.narrow, /back to 2026-10-05 \(that day only in part\)\..* narrow with from or to\.$/);
  assert.equal(body.items.length, 45, 'the upstream body is not changed');
  // At or under the cap, and anything that isn't an events body, pass through as the same object.
  const small = { ...body, items: items.slice(0, 30) };
  assert.equal(boundedEvents(small, 'from or to'), small);
  for (const other of [null, 'text', { summary: 'no items' }]) { assert.equal(boundedEvents(other, 'from or to'), other); }
});

test('the newest wins over upstream order: an out-of-order list keeps the latest dates, and a tie keeps the later item', async () => {
  const { boundedEvents } = await import('../dist/block/tools.js');
  const items = Array.from({ length: 31 }, (_, n) => ({ id: `e${n}`, eventType: 't', family: 'f', date: n === 0 ? '2026-12-01' : '2026-10-01' }));
  const out = boundedEvents({ items }, 'from or to');
  assert.deepEqual(out.items.map((i) => i.id), ['e0', ...items.slice(2).map((i) => i.id)], 'e0 (newest) kept; e1 (the earliest of the tie) cut');
  // An item with no date (or a date that is not a string) counts as oldest, so it is the one cut.
  const undated = [...items.slice(1), { id: 'nodate', knowableAt: '2030-01-01T00:00:00Z' }, { id: 'numdate', date: 20301231 }];
  const cut = boundedEvents({ items: undated }, 'from or to');
  assert.deepEqual(cut.items.map((i) => i.id).filter((id) => /date/.test(id)), []);
  assert.equal(cut.items.length, 30);
});

test('dwlf_explain_event caps its occurrences the same way, under occurrences.mcpCut, narrowed by from or to only', async () => {
  const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
  const { StdioClientTransport } = await import('@modelcontextprotocol/sdk/client/stdio.js');
  const { join, dirname } = await import('node:path');
  const { fileURLToPath } = await import('node:url');
  const type = { id: 'onchain.x', kind: 'eventType', family: 'mining', name: 'X' };
  const catalogue = { responseVersion: 1, summary: 'c', items: [type], definitions: { 'onchain.x': 'dx' } };
  const events = { responseVersion: 1, summary: '31 events.', definitions: { 'onchain.x': 'dx' },
    items: Array.from({ length: 31 }, (_, n) => ({ id: `e${n}`, eventType: 'onchain.x', family: 'mining', date: `2026-10-${String(1 + n).padStart(2, '0')}` })) };
  const server = createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(req.url.startsWith('/public/v1/catalogue') ? catalogue : events));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const root = join(dirname(fileURLToPath(import.meta.url)), '..');
  const mcp = new Client({ name: 't', version: '0' });
  try {
    await mcp.connect(new StdioClientTransport({ command: process.execPath, args: [join(root, 'dist/index.js'), '--profile', 'block'],
      env: { PATH: process.env.PATH || '', DWLF_BLOCK_BACKEND: 'block-api', BLOCK_API_URL: `http://127.0.0.1:${server.address().port}` }, stderr: 'ignore' }));
    const { tools } = await mcp.listTools();
    const explain = tools.find((t) => t.name === 'dwlf_explain_event');
    assert.match(explain.description, /`occurrences\.mcpCut`/);
    assert.doesNotMatch(explain.description, /`types`/, 'it has no types parameter to narrow with');
    const out = JSON.parse((await mcp.callTool({ name: 'dwlf_explain_event', arguments: { eventType: 'onchain.x' } })).content[0].text);
    assert.equal(out.occurrences.items.length, 30);
    assert.equal(out.occurrences.items[0].id, 'e1', 'the oldest one is cut');
    assert.equal(out.occurrences.mcpCut.matched, 31);
    assert.match(out.occurrences.mcpCut.narrow, /narrow with from or to\.$/);
  } finally { await mcp.close().catch(() => {}); await new Promise((r) => server.close(r)); }
});

test('a long series (DWLF-977, the DWLF-943 follow-up): the newest 366 points, or 366 from `from`, each as served, with month ends of the rest', async () => {
  const { boundedSeries, MAX_POINTS } = await import('../dist/block/tools.js');
  const { seriesCutFailures } = await import('../eval/envelope.mjs');
  const { sentenceFailures } = await import('../eval/snapshot.mjs');
  // 1,000 daily points from 2024-01-01.
  const day = (n) => new Date(Date.UTC(2024, 0, 1 + n)).toISOString().slice(0, 10);
  const points = Array.from({ length: 1000 }, (_, n) => [day(n), n]);
  const body = { responseVersion: 1, summary: 'One series.', items: [{ id: 'mvrv', seriesId: 'mvrv', from: day(0), historyFrom: null,
    values: { points, rank: { percentile: 40 } } }], definitions: { mvrv: 'd' }, pricingUrl: 'p' };
  assert.equal(MAX_POINTS, 366);
  const newest = boundedSeries(body, undefined);
  assert.deepEqual(newest.items[0].values.points, points.slice(-366));
  assert.deepEqual([newest.mcpCut.matched, newest.mcpCut.shown, newest.mcpCut.shownFrom, newest.mcpCut.shownTo], [1000, 366, day(634), day(999)]);
  // The last point of each month before the run: Jan 2024 to Aug 2025. September 2025's last point is in the run.
  assert.deepEqual(newest.mcpCut.monthEnds[0], ['2024-01-31', 30]);
  assert.deepEqual(newest.mcpCut.monthEnds.at(-1), ['2025-08-31', 608]);
  assert.equal(newest.mcpCut.monthEnds.length, 20, 'Jan 2024 to Aug 2025');
  assert.deepEqual(seriesCutFailures(newest, [body]), []);
  assert.deepEqual(sentenceFailures(newest.mcpCut.narrow), []);
  assert.match(newest.mcpCut.narrow, /^The newest 366 daily points from 2025-09-26 to 2026-09-26, of 1000, each as served\. .*pass from .*, or from and to for an exact window\.$/);
  // With from (the API served points from that day): the first 366, and the month ends after them.
  const later = boundedSeries(body, day(0));
  assert.deepEqual(later.items[0].values.points, points.slice(0, 366));
  assert.deepEqual(later.mcpCut.monthEnds[0], ['2025-01-31', 396]);
  assert.deepEqual(seriesCutFailures(later, [body]), []);
  assert.match(later.mcpCut.narrow, /^The 366 daily points from 2024-01-01 to 2024-12-31, of 1000 from 2024-01-01/);
  assert.deepEqual(sentenceFailures(later.mcpCut.narrow), []);
  assert.equal(body.items[0].values.points.length, 1000, 'the upstream body is not changed');
  // At or under the cap, a locked item (no points), and anything that isn't a one-item series pass through as is.
  const year = { ...body, items: [{ ...body.items[0], values: { points: points.slice(0, 366) } }] };
  for (const same of [year, { ...body, items: [{ id: 'x', locked: true }] }, { ...body, items: [body.items[0], body.items[0]] }, null, 'x']) {
    assert.equal(boundedSeries(same, undefined), same);
  }
  // With from, the item's date, summary and rank are said to describe its latest point, not the window.
  assert.match(later.mcpCut.narrow, /summary counts every point served, its date is the last day served and its rank the latest day's, not this window's/);
  // If the API ever served points as objects, the answer is still bounded by count; days and months are unknown.
  const objects = { ...body, items: [{ ...body.items[0], values: { points: points.map(([d, v]) => ({ date: d, value: v })) } }] };
  const cutObjects = boundedSeries(objects, undefined);
  assert.equal(cutObjects.items[0].values.points.length, 366);
  assert.deepEqual([cutObjects.mcpCut.shownFrom, cutObjects.mcpCut.monthEnds], [null, []]);
  assert.match(cutObjects.mcpCut.narrow, /^The newest 366 daily points, of 1000, each as served\./);
});

test('dwlf_get_series cuts through the tool: the newest 366 by default, and 366 from `from`, which it also sends upstream', async () => {
  const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
  const { StdioClientTransport } = await import('@modelcontextprotocol/sdk/client/stdio.js');
  const { join, dirname } = await import('node:path');
  const { fileURLToPath } = await import('node:url');
  const day = (n) => new Date(Date.UTC(2024, 0, 1 + n)).toISOString().slice(0, 10);
  const seen = [];
  const server = createServer((req, res) => {
    seen.push(req.url);
    const from = new URL(req.url, 'http://x').searchParams.get('from');
    const to = new URL(req.url, 'http://x').searchParams.get('to');
    const all = Array.from({ length: 400 }, (_, n) => [day(n), n]).filter(([d]) => (!from || d >= from) && (!to || d <= to));
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ responseVersion: 1, summary: 's', items: [{ id: 'mvrv', values: { points: all } }], definitions: {} }));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const root = join(dirname(fileURLToPath(import.meta.url)), '..');
  const mcp = new Client({ name: 't', version: '0' });
  try {
    await mcp.connect(new StdioClientTransport({ command: process.execPath, args: [join(root, 'dist/index.js'), '--profile', 'block'],
      env: { PATH: process.env.PATH || '', BLOCK_API_URL: `http://127.0.0.1:${server.address().port}` }, stderr: 'ignore' }));
    const read = async (args) => JSON.parse((await mcp.callTool({ name: 'dwlf_get_series', arguments: args })).content[0].text);
    const newest = await read({ id: 'mvrv' });
    assert.deepEqual([newest.items[0].values.points[0][0], newest.mcpCut.matched], [day(34), 400]);
    const early = await read({ id: 'mvrv', from: day(10) });
    assert.deepEqual([early.items[0].values.points[0][0], early.items[0].values.points.length, early.mcpCut.matched], [day(10), 366, 390]);
    // to (DWLF-977, Block API #95) is sent as given; a window up to it past the cap keeps its newest 366, one within it whole.
    const upTo = await read({ id: 'mvrv', to: day(380) });
    assert.deepEqual([upTo.items[0].values.points.at(-1)[0], upTo.items[0].values.points.length, upTo.mcpCut.matched], [day(380), 366, 381]);
    const window = await read({ id: 'mvrv', from: day(100), to: day(130) });
    assert.deepEqual([window.items[0].values.points.length, window.mcpCut], [31, undefined]);
    assert.deepEqual(seen, ['/public/v1/series/mvrv', `/public/v1/series/mvrv?from=${day(10)}`, `/public/v1/series/mvrv?to=${day(380)}`,
      `/public/v1/series/mvrv?from=${day(100)}&to=${day(130)}`]);
  } finally { await mcp.close().catch(() => {}); await new Promise((r) => server.close(r)); }
});

// Occurrences (DWLF-980): one item per type per day fired, oldest first by date then eventType, as the Block API lists them.
const occurrence = (eventType, date) => ({ eventType, id: `${date}#${eventType}`, date, knowableAt: `${date}T06:00:00.000Z`,
  summary: `${eventType} on ${date}.`, why: ['w'], chartUrl: 'c', locked: false, endedByName: null,
  values: { endedOn: null, endedBy: null, days: null, running: false } });
const occurrencesBody = (items) => ({ responseVersion: 1, asOf: '2026-12-01T06:00:00.000Z', knowableAt: '2026-12-01T06:00:00.000Z',
  summary: `${items.length} occurrences.`, items: [...items].sort((a, b) => (a.date === b.date ? (a.eventType < b.eventType ? -1 : 1) : a.date < b.date ? -1 : 1)),
  definitions: { 'onchain.busy': 'b', 'onchain.rare': 'r' }, window: { from: '2009-01-03', to: '2026-12-01' },
  byType: { 'onchain.busy': { count: 40 }, 'onchain.rare': { count: 1 }, 'onchain.paid': { locked: true, count: null } } });

test('a long occurrences answer (DWLF-980): every asked type\'s newest, then the newest of the rest, each whole, byType as served', async () => {
  const { boundedOccurrences, MAX_OCCURRENCES } = await import('../dist/block/tools.js');
  const { selectionFailures } = await import('../eval/envelope.mjs');
  const { sentenceFailures } = await import('../eval/snapshot.mjs');
  assert.equal(MAX_OCCURRENCES, 30);
  const day = (n) => new Date(Date.UTC(2020, 0, 1 + n * 10)).toISOString().slice(0, 10);
  // A busy type fired 40 times; a rare one once, long before (it would fall outside a plain newest-30 cut).
  const body = occurrencesBody([...Array.from({ length: 40 }, (_, n) => occurrence('onchain.busy', day(n + 5))), occurrence('onchain.rare', day(0))]);
  const out = boundedOccurrences(body);
  assert.equal(out.items.length, 30);
  assert.deepEqual(out.items[0], body.items[0], 'the rare type\'s only (and oldest) occurrence is kept, in upstream order');
  assert.deepEqual(out.items.slice(1), body.items.slice(-29), 'then the busy type\'s newest 29, its newest run');
  assert.deepEqual(out.mcpCut.shownByType, { 'onchain.rare': { shown: 1, from: day(0) }, 'onchain.busy': { shown: 29, from: day(16) } });
  assert.deepEqual([out.mcpCut.matched, out.mcpCut.shown], [41, 30]);
  for (const k of ['byType', 'definitions', 'window', 'summary', 'asOf', 'knowableAt']) { assert.deepEqual(out[k], body[k], `${k} as served`); }
  assert.deepEqual(selectionFailures(out, [body]), []);
  assert.deepEqual(sentenceFailures(out.mcpCut.narrow), []);
  assert.match(out.mcpCut.narrow, /^30 of 41 occurrences, each whole: every asked type's newest, then the newest of the rest\. byType counts/);
  assert.match(out.mcpCut.narrow, /ask that type alone with to set to the day before its own from in shownByType/, 'paging is per type, never one shared to');
  assert.equal(body.items.length, 41, 'the upstream body is not changed');
  // On a tie (same date and time) the later upstream item is newer, as with events.
  const tie = occurrencesBody(Array.from({ length: 31 }, (_, n) => ({ ...occurrence('onchain.busy', day(1)), id: `t${n}` })));
  assert.deepEqual(boundedOccurrences(tie).items.map((i) => i.id), tie.items.slice(1).map((i) => i.id));
  // An item with no date sorts oldest, as in boundedEvents: it never stands for its type's newest.
  const undated = occurrencesBody([{ ...occurrence('onchain.busy', day(0)), date: undefined, id: 'no-date' },
    ...Array.from({ length: 30 }, (_, n) => occurrence('onchain.busy', day(n + 1)))]);
  const cutUndated = boundedOccurrences(undated);
  assert.equal(cutUndated.items.some((i) => i.id === 'no-date'), false, 'the undated item is the one cut');
  assert.equal(cutUndated.items.at(-1).date, day(30), 'the type\'s real newest is kept');
  // At or under the cap, and anything that isn't an items list, pass through as is.
  const small = occurrencesBody([occurrence('onchain.busy', day(1)), occurrence('onchain.rare', day(2))]);
  const thirty = occurrencesBody(Array.from({ length: 30 }, (_, n) => occurrence('onchain.busy', day(n))));
  for (const same of [small, thirty, { ...small, items: 'x' }, null, 'x']) { assert.equal(boundedOccurrences(same), same); }
});

test('dwlf_get_occurrences: types joined into one upstream read with from / to, keyless on /public/v1, cut past the cap; a refusal passes through', async () => {
  const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
  const { StdioClientTransport } = await import('@modelcontextprotocol/sdk/client/stdio.js');
  const { join, dirname } = await import('node:path');
  const { fileURLToPath } = await import('node:url');
  const day = (n) => new Date(Date.UTC(2020, 0, 1 + n)).toISOString().slice(0, 10);
  const seen = [];
  const server = createServer((req, res) => {
    seen.push(req.url);
    const types = new URL(req.url, 'http://x').searchParams.get('types');
    if (types === 'price.cross') {
      res.writeHead(400, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'NOT_ONCHAIN', message: 'Only on-chain event types.' }));
      return;
    }
    const n = types.includes('onchain.rare') ? 35 : 3;
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(occurrencesBody(Array.from({ length: n }, (_, i) => occurrence('onchain.busy', day(i))))));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const root = join(dirname(fileURLToPath(import.meta.url)), '..');
  const mcp = new Client({ name: 't', version: '0' });
  try {
    await mcp.connect(new StdioClientTransport({ command: process.execPath, args: [join(root, 'dist/index.js'), '--profile', 'block'],
      env: { PATH: process.env.PATH || '', BLOCK_API_URL: `http://127.0.0.1:${server.address().port}` }, stderr: 'ignore' }));
    const tool = (await mcp.listTools()).tools.find((t) => t.name === 'dwlf_get_occurrences');
    assert.ok(tool, 'offered on the block-api backend');
    assert.deepEqual([tool.inputSchema.required, tool.inputSchema.properties.types.minItems, tool.inputSchema.properties.types.maxItems], [['types'], 1, 20]);
    const call = async (args) => mcp.callTool({ name: 'dwlf_get_occurrences', arguments: args });
    const few = JSON.parse((await call({ types: ['onchain.busy'] })).content[0].text);
    assert.deepEqual([few.items.length, few.mcpCut], [3, undefined], 'under the cap: as served');
    const many = JSON.parse((await call({ types: ['onchain.busy', 'onchain.rare'], from: day(1), to: day(40) })).content[0].text);
    assert.deepEqual([many.items.length, many.mcpCut.matched], [30, 35]);
    const refused = await call({ types: ['price.cross'] });
    assert.equal(refused.isError, true);
    assert.match(refused.content[0].text, /^Block API 400: .*NOT_ONCHAIN/);
    const none = await call({ types: [] });
    assert.equal(none.isError, true, 'at least one type');
    assert.deepEqual(seen, ['/public/v1/occurrences?types=onchain.busy', `/public/v1/occurrences?types=onchain.busy,onchain.rare&from=${day(1)}&to=${day(40)}`,
      '/public/v1/occurrences?types=price.cross']);
  } finally { await mcp.close().catch(() => {}); await new Promise((r) => server.close(r)); }
});
