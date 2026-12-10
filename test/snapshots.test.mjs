// The Block profile's release gate (block-eval §0, 18-Nov-2026): output snapshots (T1), banned terms on sentence text
// in every tool output (T2), coverage, and the fixture lint (T3). No model calls. Proven here on synthetic recordings
// of dwlf_get_divergences (an SPT pass-through tool); the real calls files arrive tool by tool with B4's re-point.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, readdirSync, existsSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fixtureKey, fixtureFile } from '../eval/fixture-server.mjs';
import { runSnapshots, sentenceFailures, mcpLayer, blockReachFailures } from '../eval/snapshot.mjs';
import { vendorFailures } from '../eval/fixture-lint.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const evalDir = join(root, 'eval');
const readJson = (f) => JSON.parse(readFileSync(f, 'utf8'));

/** A throwaway eval tree: one recording of the divergences screener (a platform tool, so `full`), one calls file, an empty pass-through list. */
const synthetic = (body) => {
  const dir = mkdtempSync(join(tmpdir(), 'dwlf-snap-'));
  const fixturesDir = join(dir, 'fixtures');
  const callsDir = join(dir, 'calls');
  mkdirSync(fixturesDir); mkdirSync(callsDir);
  const key = fixtureKey('GET', '/v2/screener/divergences?limit=50');
  if (body) { writeFileSync(fixtureFile(fixturesDir, key), JSON.stringify({ key, status: 200, recordedAt: new Date().toISOString(), body })); }
  writeFileSync(join(callsDir, 'divergences.json'), JSON.stringify({ tool: 'dwlf_get_divergences', calls: [{ id: 'default', args: {} }] }));
  writeFileSync(join(dir, 'passthrough.json'), JSON.stringify({ tools: [] }));
  return { root, fixturesDir, callsDir, snapshotsDir: join(dir, 'snapshots'), passthroughFile: join(dir, 'passthrough.json'), profile: 'full' };
};
const BODY = { responseVersion: 2, asOf: '2026-11-16T00:00:00Z', summary: 'One divergence on BTCOC/USD.', definitions: { regular: 'Price and RSI disagree at two lows.' },
  items: [{ id: 'd1', eventType: 'rsi.divergence.regular.bullish', direction: 'bearish', summary: 'A regular divergence at two daily lows.', knowableAt: '2026-11-10T00:00:00Z' }] };

test('T1: --update writes the MCP layer; a re-run against the same recording passes; an edited snapshot fails', async () => {
  const opts = synthetic(BODY);
  const first = await runSnapshots({ ...opts, update: true });
  assert.deepEqual(first.failures, []);
  const file = join(opts.snapshotsDir, 'dwlf_get_divergences.default.json');
  assert.ok(existsSync(file), 'the snapshot was written');
  assert.deepEqual((await runSnapshots(opts)).failures, []);
  const snap = readJson(file);
  writeFileSync(file, JSON.stringify({ ...snap, added: { ...snap.added, extra: 1 } }));
  assert.match((await runSnapshots(opts)).failures.join('\n'), /MCP layer differs from its snapshot/);
});

test('T1: with no snapshot, or no recording, the call fails', async () => {
  assert.match((await runSnapshots(synthetic(BODY))).failures.join('\n'), /no snapshot/);
  assert.match((await runSnapshots(synthetic(null))).failures.join('\n'), /no recording: GET \/v2\/screener\/divergences/);
});

test('T2: a banned term in a sentence anywhere in the output fails; identifiers and enum values do not', async () => {
  const opts = synthetic({ ...BODY, summary: 'Price will rise from here.' });
  const { failures } = await runSnapshots({ ...opts, update: true });
  assert.match(failures.join('\n'), /banned term: summary: "will"/);
  assert.equal(failures.length, 1, `only the sentence fails, not rsi.divergence.regular.bullish or direction "bearish": ${failures}`);
  assert.ok(!existsSync(join(opts.snapshotsDir, 'dwlf_get_divergences.default.json')), 'a failing call writes no snapshot');
  assert.deepEqual(sentenceFailures({ id: 'smc.bos.bullish', direction: 'bearish', label: 'supply-in-profit-pct' }), []);
  assert.equal(sentenceFailures({ why: ['It crossed above on 2023-01-13.', 'You should buy now.'] }).length, 1);
});

test('mcpLayer pins only what the tool adds, rewrites or selects', () => {
  const page = { asOf: 'a', summary: 's', items: [{ id: 'x', v: 1 }, { id: 'y', v: 2 }] };
  assert.deepEqual(mcpLayer({ ...page }, [page]), { added: {} }, 'a pure pass-through has an empty layer');
  assert.deepEqual(mcpLayer({ asOf: 'a', summary: 'changed', hint: 'h', items: [{ id: 'y', v: 2, note: 'n' }] }, [page]),
    { added: { summary: 'changed', hint: 'h' }, selection: ['y'], itemsAdded: [{ index: 0, added: { note: 'n' } }] });
  const noIds = { items: [{ t: 1 }, { t: 2 }, { t: 2 }] };
  assert.deepEqual(mcpLayer({ ...noIds }, [noIds]), { added: {} }, 'items with no id or repeated values still match');
  const definition = { kind: 'def', text: 'x' };
  assert.deepEqual(mcpLayer({ definitionSource: 'api', definition }, [definition]), { added: { definitionSource: 'api', definition: { $upstreamPage: 0 } } },
    'an upstream body nested under a key is referenced, not copied');
  assert.deepEqual(mcpLayer('Usage: …', [page]), { output: 'Usage: …' });
  assert.deepEqual(mcpLayer({ a: 1 }, []), { output: { a: 1 } }, 'no upstream: the whole output is the MCP\'s');
});

test('coverage: a call that reaches the Block API from an unregistered tool fails', () => {
  assert.equal(blockReachFailures('dwlf_get_conditions', ['GET /public/v1/conditions'], new Set()).length, 1);
  assert.deepEqual(blockReachFailures('dwlf_get_conditions', ['GET /public/v1/conditions'], new Set(['dwlf_get_conditions'])), []);
  assert.deepEqual(blockReachFailures('dwlf_get_divergences', ['GET /v2/screener/divergences?limit=50'], new Set()), []);
});

test('coverage: every re-pointed tool (passthrough.json `tools`) has a calls file with calls, each with a snapshot', () => {
  const registered = readJson(join(evalDir, 'passthrough.json')).tools.map((t) => t.tool);
  const callsDir = join(evalDir, 'calls');
  const suites = readdirSync(callsDir).filter((f) => f.endsWith('.json')).map((f) => readJson(join(callsDir, f)));
  for (const tool of registered) {
    const suite = suites.find((s) => s.tool === tool);
    assert.ok(suite && suite.calls?.length, `${tool} is re-pointed but has no eval/calls file with calls`);
    for (const c of suite.calls) { assert.ok(existsSync(join(evalDir, 'snapshots', `${tool}.${c.id}.json`)), `${tool}.${c.id} has no snapshot`); }
  }
});

test('the gate: every committed calls file replays to its snapshot, with no banned sentence and no unregistered Block call', async () => {
  const { failures, stale } = await runSnapshots();
  if (stale.length) { console.log(`# stale recordings (re-record before a release candidate): ${stale.join(', ')}`); }
  assert.deepEqual(failures, []);
});

test('T3 fixture lint: no committed recording carries a price on a symbol other than BTCOC/USD', () => {
  const dir = join(evalDir, 'fixtures');
  const files = existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith('.json')) : [];
  const failures = files.flatMap((f) => vendorFailures(readJson(join(dir, f)).body).map((x) => `${f}: ${x}`));
  assert.deepEqual(failures, []);
  assert.deepEqual(vendorFailures({ items: [{ symbol: 'BTCOC/USD', price: 82974 }] }), []);
  assert.equal(vendorFailures({ items: [{ symbol: 'BTC/USD', price: 82974 }] }).length, 1);
  assert.equal(vendorFailures({ items: [{ symbol: 'BTC/USD', values: { close: 1 } }] }).length, 1);
  assert.equal(vendorFailures({ items: [{ priceWithheld: false }] }).length, 1);
  assert.deepEqual(vendorFailures({ items: [{ symbol: 'BTC/USD', summary: 'no price here' }] }), []);
  assert.equal(vendorFailures({ symbol: 'BTC/USD', price: { close: 82974, withheld: false } }).length, 2, 'nested under a symbol parent, and the withheld flag');
  assert.equal(vendorFailures({ symbol: 'BTC/USD', items: [{ level: 60000 }] }).length, 1, 'a symbol applies to its children');
});

test('mcpLayer pins a keyed map narrowed to whole upstream entries by its keys, not its text', () => {
  const page = { summary: 's', items: [{ id: 'x' }], definitions: { x: 'long text', y: 'other' } };
  assert.deepEqual(mcpLayer({ summary: 's', items: [{ id: 'x' }], definitions: { x: 'long text' } }, [page]),
    { added: { definitions: { $subsetOf: 'definitions', keys: ['x'] } } });
  assert.deepEqual(mcpLayer({ summary: 's', items: [], definitions: { x: 'changed' } }, [page]).added.definitions, { x: 'changed' }, 'a rewritten entry is copied, so it shows in the diff');
});

// The busy-and-locked call (eval/calls/occurrences.json) exists to cover a type the Free plan can't read. Its snapshot
// carries no lock state, so a re-record after Block moves that type to Free would pass silently (DWLF-1042, when the
// hash ribbon went Free). This fails that re-record instead: pick another Block-only type for the call.
test('busy-and-locked: its recording still holds a type locked on the Free plan', () => {
  const { calls } = readJson(join(evalDir, 'calls', 'occurrences.json'));
  const { types } = calls.find((c) => c.id === 'busy-and-locked').args;
  const want = [...types].sort().join(',');
  const recordings = readdirSync(join(evalDir, 'fixtures')).filter((f) => f.endsWith('.json')).map((f) => readJson(join(evalDir, 'fixtures', f))).filter((f) => {
    const url = new URL(f.key.replace(/^GET /, ''), 'http://fixture.local');
    return url.pathname === '/public/v1/occurrences' && (url.searchParams.get('types') ?? '').split(',').sort().join(',') === want;
  });
  assert.equal(recordings.length, 1, 'one recording answers busy-and-locked');
  const locked = Object.entries(recordings[0].body.byType ?? {}).filter(([, v]) => v?.locked === true).map(([t]) => t);
  assert.ok(locked.length > 0, `no type in ${recordings[0].key} is locked on Free: swap the call's locked example for a Block-only type`);
});

// Charter (ARCHITECTURE.md, the invariant-2 exceptions): since Block API #94 (1-Dec) a keyless series read reaches all
// history, but no full value history is committed to this public repo, so a series recording stays short. A call
// with no window would record the whole history on the next re-record (DWLF-1043 caught 4,336 points): give it `from`/`to`.
// Signed-in `/v1/series/` recordings (none yet) are held to it too: a keyed read reaches all history as well.
test('series recordings stay short: none holds more than the MCP cut (a year of points)', async () => {
  const { MAX_POINTS } = await import('../dist/block/tools.js');
  const dir = join(evalDir, 'fixtures');
  for (const f of readdirSync(dir).filter((n) => n.endsWith('.json'))) {
    const { key, body } = readJson(join(dir, f));
    if (!/^GET \/(?:public\/)?v1\/series\//.test(key)) { continue; }
    for (const item of body?.items ?? []) {
      const points = item?.values?.points ?? [];
      assert.ok(points.length <= MAX_POINTS, `${key} holds ${points.length} points: bound the call with from/to`);
    }
  }
});

// A windowed call reads what it asks only while the window is inside the keyless view (events: the last 30 days).
// Once a re-record clamps it, the call silently tests a different window, and once the window empties its snapshot
// shrinks to nothing and still passes. This fails that re-record instead: move the call's window into the view.
test('windowed calls: no recording served a later start than its call asked for (the keyless view clamped it)', () => {
  const dir = join(evalDir, 'fixtures');
  const recordings = readdirSync(dir).filter((n) => n.endsWith('.json')).map((n) => readJson(join(dir, n)));
  for (const file of readdirSync(join(evalDir, 'calls')).filter((n) => n.endsWith('.json'))) {
    for (const { id, args = {} } of readJson(join(evalDir, 'calls', file)).calls) {
      if (typeof args.from !== 'string') { continue; }
      for (const { key, body } of recordings.filter((r) => new URL(r.key.replace(/^GET /, ''), 'http://fixture.local').searchParams.get('from') === args.from)) {
        const served = body?.window?.from;
        if (typeof served === 'string') { assert.equal(served, args.from, `${file} ${id}: ${key} served from ${served}: move the call's window into the keyless view`); }
      }
    }
  }
});
