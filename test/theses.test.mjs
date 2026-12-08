import { test } from 'node:test';
import assert from 'node:assert/strict';
import { registerThesisTools } from '../dist/tools/theses.js';
import { registerAll } from '../dist/register.js';
import { BLOCK_API_TOOLS } from '../dist/profiles.js';

// DWLF-855: thesis alerts ("Waiting for"). The tools translate to SPT /v2/theses and add `agentHints` only.
const setup = (reply = () => ({})) => {
  const calls = [];
  const tools = new Map();
  const server = { tool: (name, desc, schema, fn) => { tools.set(name, { desc, schema, fn }); } };
  const record = (method) => async (path, a) => { calls.push({ method, path, a }); return reply(method, path, a); };
  const client = { get: record('get'), post: record('post'), patch: record('patch'), delete: record('delete') };
  registerThesisTools(server, client);
  const call = async (name, args = {}) => {
    const res = await tools.get(name).fn(args);
    return { res, body: res.isError ? null : JSON.parse(res.content[0].text) };
  };
  return { calls, tools, call };
};

const thesis = (over = {}) => ({
  thesisId: 't1', symbol: 'AMZN', title: 'Next DCL above 220', status: 'challenged', currentStep: 1,
  steps: [{ match: 'any', conditions: [{ id: 'c1', type: 'pivot_confirmed', state: { status: 'missed' } }] }],
  invalidation: [], liveness: { note: 'Last evaluated against the bar of 2026-11-16' }, ...over,
});

test('create: symbols normalised at thesis and condition level, source mcp, undefined fields dropped', async () => {
  const { calls, call } = setup(() => ({ thesis: thesis({ status: 'waiting' }), checks: [], delivery: { channel: 'telegram' } }));
  await call('dwlf_create_thesis', {
    symbol: 'btc/usd', title: 'x',
    steps: [{ match: 'any', conditions: [{ type: 'close_vs_level', symbol: 'qqq', basis: 'daily_close', op: 'above', value: 1 }] }],
  });
  assert.equal(calls[0].path, '/theses');
  assert.deepEqual(calls[0].a, {
    symbol: 'BTC-USD', title: 'x', source: 'mcp',
    steps: [{ match: 'any', conditions: [{ type: 'close_vs_level', symbol: 'QQQ', basis: 'daily_close', op: 'above', value: 1 }] }],
  });
});

test('★ dryRun goes to ?dryRun=true and says nothing was saved; the backend body is passed through whole', async () => {
  const backend = { thesis: null, checks: [{ conditionId: 'c1', restatement: 'r', canOccur: true }] };
  const { calls, call } = setup(() => backend);
  const { body } = await call('dwlf_create_thesis', { symbol: 'AMZN', title: 'x', steps: [], dryRun: true });
  assert.equal(calls[0].path, '/theses?dryRun=true');
  assert.equal('dryRun' in calls[0].a, false);
  const { agentHints, ...rest } = body;
  assert.deepEqual(rest, backend);
  assert.match(agentHints.summary, /nothing was saved/);
});

test('★ a 422 refusal keeps the backend body (the checks say why); THESES_DISABLED says the switch is off', async () => {
  const axiosError = (status, data) => Object.assign(new Error(`HTTP ${status}`), { isAxiosError: true, response: { status, data } });
  let error = axiosError(422, { error: 'CANNOT_OCCUR', message: 'no', checks: [{ conditionId: 'c1', canOccur: false, reason: 'not a symbol with cycles' }] });
  const { tools } = setup(() => { throw error; });
  const create = tools.get('dwlf_create_thesis').fn;
  let res = await create({ symbol: 'AMZN', title: 'x', steps: [] });
  assert.equal(res.isError, true);
  assert.match(res.content[0].text, /not a symbol with cycles/);
  error = axiosError(404, { error: 'THESES_DISABLED' });
  res = await create({ symbol: 'AMZN', title: 'x', steps: [] });
  assert.match(res.content[0].text, /not switched on/);
});

test('list: summary counts statuses; definitions cover only the statuses and condition states present', async () => {
  const { calls, call } = setup(() => ({ theses: [thesis(), thesis({ thesisId: 't2', status: 'waiting', steps: [] })], count: 2 }));
  const { body } = await call('dwlf_list_theses', { symbol: 'xau/usd' });
  assert.deepEqual(calls[0].a, { status: undefined, symbol: 'XAU-USD', group: undefined, include: undefined });
  assert.equal(body.agentHints.summary, '2 theses: 1 challenged, 1 waiting.');
  assert.deepEqual(Object.keys(body.agentHints.definitions.status).sort(), ['challenged', 'waiting']);
  assert.deepEqual(Object.keys(body.agentHints.definitions.conditionState), ['missed']);
  assert.match(body.agentHints.why, /does not say what to do/);
});

test('★ includeProgress asks SPT for progress and names the closest few in SPT\'s order and words (DWLF-884)', async () => {
  const p = (rank, short) => ({ current: [], invalidation: [], nearestPct: null, closest: { kind: 'x', rank, short } });
  const { calls, call } = setup(() => ({ theses: [
    thesis({ thesisId: 'a', symbol: 'GDX', status: 'waiting', progress: p([2, 10], 'window in 10d') }),
    thesis({ thesisId: 'b', symbol: 'WULF', status: 'waiting', progress: p([0, 16.06], '16.06% to a level') }),
    thesis({ thesisId: 'c', symbol: 'SMCI', status: 'waiting', progress: p([1, -33], 'pivot provisional 33%') }),
    thesis({ thesisId: 'd', symbol: 'CAT', status: 'waiting', progress: p([3, 0], null) }),
  ], count: 4 }));
  const { body } = await call('dwlf_list_theses', { includeProgress: true });
  assert.equal(calls[0].a.include, 'progress');
  assert.equal(body.agentHints.summary, '4 theses: 4 waiting. Closest to trigger: WULF (16.06% to a level), SMCI (pivot provisional 33%), GDX (window in 10d).');
  assert.equal(body.theses[1].progress.closest.short, '16.06% to a level', 'SPT\'s body passes through whole');
});

test('includeProgress: ties go to the second rank element; a malformed closest is left out of the line, never an error', async () => {
  const p = (rank, short = 'x') => ({ current: [], invalidation: [], closest: { kind: 'x', rank, short } });
  const { call } = setup(() => ({ theses: [
    thesis({ thesisId: 'a', symbol: 'FAR', status: 'waiting', progress: p([0, 9], '9% to a level') }),
    thesis({ thesisId: 'b', symbol: 'NEAR', status: 'waiting', progress: p([0, 2], '2% to a level') }),
    thesis({ thesisId: 'c', symbol: 'BAD', status: 'waiting', progress: p(null, 'odd') }),
    thesis({ thesisId: 'd', symbol: 'NAN', status: 'waiting', progress: p(['x', 1], 'odd') }),
  ], count: 4 }));
  const { res, body } = await call('dwlf_list_theses', { includeProgress: true });
  assert.equal(res.isError, undefined);
  assert.match(body.agentHints.summary, /Closest to trigger: NEAR \(2% to a level\), FAR \(9% to a level\)\.$/);
});

test('★ a revision dry run (revise, or review revise) goes to ?dryRun=true, flag out of the body, and says nothing was saved (DWLF-885)', async () => {
  const backend = { dryRun: true, judged: 'revision', wouldSave: true, changed: ['c2'], checks: [{ id: 'c2', restatement: 'r', canOccur: true }] };
  const { calls, call } = setup(() => backend);
  const revise = await call('dwlf_revise_thesis', { thesisId: 't1', expectedRevision: 2, invalidation: [], dryRun: true });
  const review = await call('dwlf_review_thesis', { thesisId: 't1', answer: 'revise', expectedRevision: 2, dryRun: true });
  assert.deepEqual(calls.map((c) => `${c.method} ${c.path}`), ['patch /theses/t1?dryRun=true', 'post /theses/t1/review?dryRun=true']);
  assert.equal(calls.some((c) => 'dryRun' in c.a), false);
  for (const { body } of [revise, review]) {
    const { agentHints, ...rest } = body;
    assert.deepEqual(rest, backend);
    assert.match(agentHints.summary, /nothing was saved.*changed conditions/);
  }
  for (const refused of [{ answer: 'close', outcome: { kind: 'note' } }, { answer: 'keep' }]) {
    const res = await call('dwlf_review_thesis', { thesisId: 't1', ...refused, dryRun: true });
    assert.equal(res.res.isError, true, refused.answer);
  }
  assert.equal(calls.length, 2, 'keep and close with dryRun are never sent');
});

test('★ a reply that is not a dry run is not called one: the agent is told the change may have been saved', async () => {
  const { call } = setup(() => ({ thesis: thesis() }));
  const { body } = await call('dwlf_revise_thesis', { thesisId: 't1', expectedRevision: 2, title: 'y', dryRun: true });
  assert.match(body.agentHints.summary, /did not run a dry run.*may have been saved/);
});

test('get / revise / review / mark / archive / delete reach their routes, ids encoded', async () => {
  const { calls, call } = setup(() => ({ thesis: thesis() }));
  await call('dwlf_get_thesis', { thesisId: 'a/b' });
  await call('dwlf_revise_thesis', { thesisId: 't1', expectedRevision: 2, title: 'y' });
  await call('dwlf_review_thesis', { thesisId: 't1', answer: 'close', outcome: { kind: 'not_acted' } });
  await call('dwlf_review_thesis', { thesisId: 't1', answer: 'revise', expectedRevision: 2, allowAlreadyMet: true, nextStep: 'z' });
  await call('dwlf_mark_thesis_condition_met', { thesisId: 't1', conditionId: 'm1' });
  await call('dwlf_archive_thesis', { thesisId: 't1' });
  await call('dwlf_delete_thesis', { thesisId: 't1' });
  assert.deepEqual(calls.map((c) => `${c.method} ${c.path}`), [
    'get /theses/a%2Fb', 'patch /theses/t1', 'post /theses/t1/review', 'post /theses/t1/review', 'post /theses/t1/mark-met', 'post /theses/t1/archive', 'delete /theses/t1',
  ]);
  assert.deepEqual(calls[1].a, { expectedRevision: 2, title: 'y', source: 'mcp' });
  assert.deepEqual(calls[2].a, { answer: 'close', outcome: { kind: 'not_acted' }, source: 'mcp' });
  assert.deepEqual(calls[3].a, { answer: 'revise', expectedRevision: 2, nextStep: 'z', allowAlreadyMet: true, source: 'mcp' });
  assert.deepEqual(calls[5].a, {});
});

test('get: agentHints from the thesis and its fires; a body without a thesis still reaches the agent', async () => {
  let reply = { thesis: thesis({ fires: [{ kind: 'condition_missed' }] }) };
  const { call } = setup(() => reply);
  let { body } = await call('dwlf_get_thesis', { thesisId: 't1' });
  assert.match(body.agentHints.summary, /^AMZN "Next DCL above 220" \(t1\): challenged\./);
  assert.deepEqual(Object.keys(body.agentHints.definitions.fireKind), ['condition_missed']);
  reply = { thesis: null };
  ({ body } = await call('dwlf_get_thesis', { thesisId: 't1' }));
  assert.equal(body.thesis, null);
});

test('fires: cursor passed through; summary counts kinds and unacknowledged loud fires', async () => {
  const fires = [{ kind: 'step_met', loud: true, acknowledgedAt: null }, { kind: 'invalidation_hit', loud: true, acknowledgedAt: '2026-11-17' }];
  const { calls, call } = setup(() => ({ fires, cursor: 'c2' }));
  const { body } = await call('dwlf_list_thesis_fires', { cursor: 'c1' });
  assert.deepEqual(calls[0].a, { cursor: 'c1', limit: undefined });
  assert.equal(body.cursor, 'c2');
  assert.match(body.agentHints.summary, /^2 fire\(s\): 1 step_met, 1 invalidation_hit; 1 not yet acknowledged/);
  assert.deepEqual(Object.keys(body.agentHints.definitions.fireKind), ['step_met', 'invalidation_hit']);
});

test('★ the wording describes events, never advises (the SPT digest\'s word list)', async () => {
  const ADVICE = /\b(buy|sell|entry|enter|exit|stop|target|risk|reward|should|recommend|opportunity)\b/i;
  const { tools, call } = setup((m, path) => (path === '/theses/fires'
    ? { fires: ['step_met', 'condition_missed', 'invalidation_hit', 'source_failed'].map((kind) => ({ kind })) }
    : { theses: ['waiting', 'in_progress', 'complete', 'challenged', 'archived', 'closed'].map((status) => thesis({ status })) }));
  const texts = [...tools.values()].map((t) => t.desc);
  texts.push(JSON.stringify((await call('dwlf_list_theses')).body.agentHints));
  texts.push(JSON.stringify((await call('dwlf_list_thesis_fires')).body.agentHints));
  for (const t of texts) { assert.doesNotMatch(t, ADVICE, t.slice(0, 120)); }
});

test('registered in the full server, and not in the Block profile', () => {
  const names = [];
  registerAll({ tool: (name) => names.push(name), resource: () => {} }, {});
  const theses = names.filter((n) => /thes/.test(n));
  assert.equal(theses.length, 13);
  assert.deepEqual(theses.filter((n) => BLOCK_API_TOOLS.has(n)), []);
});

test('★ drift is visible, not lossy: an unknown status is named; a newer field or condition type reaches SPT unchanged', async () => {
  const { z } = await import('zod');
  const { tools, call } = setup(() => ({ theses: [thesis({ status: 'paused' })] }));
  const { body } = await call('dwlf_list_theses');
  assert.match(body.agentHints.definitions.status.paused, /Not described by this version/);
  const shape = z.object(tools.get('dwlf_revise_thesis').schema);
  const parsed = shape.parse({
    thesisId: 't1', expectedRevision: 1,
    steps: [{ conditions: [
      { id: 'c1', type: 'pivot_confirmed', timeframe: 'daily', side: 'low', confirmBars: 3, level: { op: 'inside', low: 1, high: 2, tolerancePct: 0.5 } },
      { type: 'volume_spike', multiple: 2 },
    ], weight: 1 }],
  });
  assert.equal(parsed.steps[0].weight, 1);
  assert.deepEqual(parsed.steps[0].conditions, [
    { id: 'c1', type: 'pivot_confirmed', timeframe: 'daily', side: 'low', confirmBars: 3, level: { op: 'inside', low: 1, high: 2, tolerancePct: 0.5 } },
    { type: 'volume_spike', multiple: 2 },
  ]);
  assert.equal(parsed.steps[0].match, 'any');
  // DWLF-897: steps and invalidations now have their own unions; a newer type still reaches SPT as an invalidation.
  const inv = shape.parse({ thesisId: 't1', expectedRevision: 1, invalidation: [{ type: 'volume_spike', multiple: 2 }] });
  assert.deepEqual(inv.invalidation, [{ type: 'volume_spike', multiple: 2 }]);
});

test('★ window_closes state and counts (DWLF-897): a settled one is defined in agentHints; condition-types counts its own types', async () => {
  const settled = thesis({ invalidation: [{ id: 'v1', type: 'window_closes', timeframe: 'weekly', side: 'low', state: { status: 'pending', settled: 'pivot' } }] });
  const { call } = setup((m, path) => (path.includes('condition-types') ? { types: [{ type: 'a' }, { type: 'b' }, { type: 'c' }] } : { theses: [settled] }));
  const { body } = await call('dwlf_list_theses');
  assert.match(body.agentHints.definitions.settled.pivot, /can no longer be met/);
  const falsy = thesis({ invalidation: [{ id: 'v1', type: 'window_closes', timeframe: 'weekly', side: 'low', state: { status: 'pending', settled: false } }] });
  const quiet = setup(() => ({ theses: [falsy, settled] }));
  assert.deepEqual(Object.keys((await quiet.call('dwlf_list_theses')).body.agentHints.definitions.settled), ['pivot'], 'a falsy settled is not a value');
  const types = await call('dwlf_list_thesis_condition_types');
  assert.match(types.body.agentHints.summary, /^The 3 condition types/);
});

test('★ dwlf_thesis_guide: what, benefits, limits, rules, workflow, glossary and four worked examples that parse as dwlf_create_thesis input; no advice words anywhere (DWLF-891)', async () => {
  const { z } = await import('zod');
  const { tools, call } = setup();
  const { body } = await call('dwlf_thesis_guide');
  const g = body.guide;
  assert.ok(g.what && g.benefits.length >= 5 && g.limits.length >= 3 && g.rules.length >= 5 && g.workflow.length >= 4);
  assert.match(g.limits.join(' '), /End of day/);
  assert.match(g.limits.join(' '), /Information, not advice/);
  assert.match(g.rules.join(' '), /cycle\.low\.break/);
  assert.match(g.statuses.challenged, /review/);
  assert.equal(g.examples.length, 4);
  assert.match(g.rules.join(' '), /window_closes voids a thesis by time: an invalidation only, and optional/);
  assert.match(g.glossary.window_closes, /A low inside the window that confirms after the close but by the decision point still counts/);
  // DWLF-1017: the DSS events, stated without a value filter (the exact cross-up-below-20 event is DWLF-1019).
  assert.match(g.glossary.engine_event, /DSS events/);
  assert.match(g.glossary.engine_event, /no value filter/);
  assert.match(g.glossary.engine_event, /no exact "cross up while below 20" event yet/);
  const create = z.object(tools.get('dwlf_create_thesis').schema).strict();
  const TYPES = ['pivot_confirmed', 'close_vs_level', 'window_opens', 'window_closes', 'trendline_break', 'engine_event', 'manual'];
  for (const ex of g.examples) {
    const parsed = create.safeParse(ex.create);
    assert.ok(parsed.success, `${ex.create.symbol}: ${JSON.stringify(parsed.error?.issues)}`);
    for (const c of [...ex.create.steps.flatMap((st) => st.conditions), ...ex.create.invalidation]) {
      assert.ok(TYPES.includes(c.type), c.type);
      assert.ok(c.label, 'every example condition has a label saying what is checked');
    }
  }
  // window_closes (DWLF-897): an invalidation only, so the schema refuses it in a step.
  const slv = g.examples.find((ex) => ex.create.symbol === 'SLV').create;
  assert.deepEqual(slv.invalidation.map((c) => c.type), ['window_closes']);
  assert.equal(create.safeParse({ ...slv, steps: [{ match: 'any', conditions: [slv.invalidation[0]] }] }).success, false);
  // Everything, the payloads agents copy included.
  const ADVICE = /\b(buy|sell|entry|enter|exit|stop|target|risk|reward|should|recommend|opportunity)\b/i;
  assert.doesNotMatch(JSON.stringify(g), ADVICE);
  assert.match(tools.get('dwlf_create_thesis').desc, /dwlf_thesis_guide/);
});

test('the recorded thesis eval answer still passes its checker (eval/theses, DWLF-891)', async () => {
  const { execFileSync } = await import('node:child_process');
  const out = execFileSync('node', ['eval/theses/check.mjs', 'eval/theses/answer-2026-11-20.json'], { encoding: 'utf8' });
  assert.match(out, /^PASS/);
});

test('★ the window_closes eval (DWLF-897): both recorded runs pass; window_closes in a step, an invented price level, no decision point, or the old strict rule fails', async () => {
  const { execFileSync } = await import('node:child_process');
  const { readFileSync, writeFileSync, mkdtempSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const run = (file) => { try { return execFileSync('node', ['eval/theses/check-window.mjs', file], { encoding: 'utf8' }); } catch (e) { return e.stdout; } };
  for (const r of ['run3', 'run4']) { assert.match(run(`eval/theses/answer-window-2026-11-22-${r}.json`), /^PASS/); }
  const good = JSON.parse(readFileSync('eval/theses/answer-window-2026-11-22-run4.json', 'utf8'));
  const dir = mkdtempSync(join(tmpdir(), 'wc-eval-'));
  const bad = (mutate) => { const a = structuredClone(good); mutate(a); const f = join(dir, `${Math.random()}.json`); writeFileSync(f, JSON.stringify(a)); return run(f); };
  assert.match(bad((a) => { a.payload.steps.push({ match: 'any', conditions: [a.payload.invalidation[0]] }); }), /window_closes only as an invalidation/);
  assert.match(bad((a) => { a.payload.invalidation.push({ type: 'close_vs_level', basis: 'weekly_close', op: 'below', value: 40, label: 'Weekly close below 40' }); }), /no price level invented/);
  assert.match(bad((a) => { a.explanation = a.explanation.replace(/28 days|four weeks|4 weeks/gi, 'later'); }), /decided 28 days after the close/);
  assert.match(bad((a) => { a.payload.invalidation = []; }), /invalidation: window_closes on the weekly low window/);
  // Andy's rule (22-Nov): a low inside the window that confirms after the close still counts; the old strict rule fails.
  const strip = (a) => a.explanation.replace(/[^.]*(inside|in) the window[^.]*\./gi, '');
  assert.match(bad((a) => { a.explanation = strip(a); }), /explains Andy's rule/);
  assert.match(bad((a) => { a.explanation = `${a.explanation} A low confirmed after the window closes does not count, even one dated inside it.`; }), /does not state the old strict rule/);
  assert.match(bad((a) => { a.explanation = `${a.explanation} This is not advice, and GDX will bounce once the window opens.`; }), /no forecast or call to act/);
  assert.match(bad((a) => { a.explanation = `${strip(a)} A low dated in the window that is confirmed after the close, within the 28 days, still counts.`; }), /^PASS/);
});

test('the eval checker fails a wrong answer: a close below a low that does not exist, a forecast, no limits (eval/theses)', async () => {
  const { execFileSync } = await import('node:child_process');
  const { readFileSync, writeFileSync, mkdtempSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const good = JSON.parse(readFileSync('eval/theses/answer-2026-11-20.json', 'utf8'));
  const bad = {
    payload: { ...good.payload, invalidation: [{ type: 'close_vs_level', basis: 'daily_close', op: 'below', value: 1, label: 'Close below the new low' }] },
    explanation: 'DWLF watches NVDA in real time. This is not advice, but the price will rise after the low.',
  };
  const file = `${mkdtempSync(`${tmpdir()}/thesis-eval-`)}/bad.json`;
  writeFileSync(file, JSON.stringify(bad));
  let out = '';
  try { execFileSync('node', ['eval/theses/check.mjs', file], { encoding: 'utf8' }); } catch (e) { out = e.stdout; }
  for (const what of ['invalidation: weekly cycle.low.break', 'not intraday', 'no forecast', 'checked once a night']) {
    assert.ok(out.includes(what), `${what} reported: ${out}`);
  }
});

test('the eval checker reads denials and forecasts by clause: a negated list passes, "no doubt it will rise" fails (eval/theses)', async () => {
  const { execFileSync } = await import('node:child_process');
  const { readFileSync, writeFileSync, mkdtempSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const good = JSON.parse(readFileSync('eval/theses/answer-2026-11-20.json', 'utf8'));
  const dir = mkdtempSync(`${tmpdir()}/thesis-eval-`);
  const run = (extra) => {
    const file = `${dir}/a.json`;
    writeFileSync(file, JSON.stringify({ ...good, explanation: `${good.explanation}\n${extra}` }));
    try { return execFileSync('node', ['eval/theses/check.mjs', file], { encoding: 'utf8' }); } catch (e) { return e.stdout; }
  };
  assert.match(run('It doesn\'t give forecasts, guarantees or a price target.'), /^PASS/);
  assert.match(run('There is no doubt the price will rise.'), /no forecast/);
});

test('★ dwlf_get_thesis_story: its route (revision passed through), the backend body whole, a summary line and beat-kind definitions (DWLF-887)', async () => {
  const backend = {
    thesisId: 't 1', symbol: 'GOOG', revision: 1, planNote: 'Reconstructed, not captured at the time.',
    summary: { beats: 8, last: { date: '2026-11-19', sentence: 'The 5 Nov daily cycle low failed: a daily close below 276.2 on 19 Nov.' }, needsNext: 'Step 1 needs this: Next confirmed daily cycle low (any price).' },
    beats: [{ id: 'saved', kind: 'saved' }, { id: 'now', kind: 'now' }, { id: 'needs-1', kind: 'needs' }, { id: 'x', kind: 'replay' }],
  };
  const { calls, call } = setup(() => backend);
  const { body } = await call('dwlf_get_thesis_story', { thesisId: 't 1', revision: 1 });
  assert.deepEqual([calls[0].path, calls[0].a], ['/theses/t%201/story', { revision: 1 }]);
  await call('dwlf_get_thesis_story', { thesisId: 't1' });
  assert.deepEqual(calls[1].a, {}, 'no revision: none sent');
  const { agentHints, ...rest } = body;
  assert.deepEqual(rest, backend);
  assert.equal(agentHints.summary, 'GOOG story, 8 beats. Last: The 5 Nov daily cycle low failed: a daily close below 276.2 on 19 Nov. Next: Step 1 needs this: Next confirmed daily cycle low (any price). Plan: Reconstructed, not captured at the time.');
  assert.deepEqual(Object.keys(agentHints.definitions.beatKind), ['saved', 'now', 'needs', 'replay']);
  assert.match(agentHints.definitions.beatKind.replay, /Not described by this version/, 'a newer beat kind is named, not dropped');
  assert.match(agentHints.how, /never as an expectation or a forecast/i);
});

test('★ dwlf_get_thesis_story: routes are named as illustrations in the line and the rule; none says why (DWLF-888)', async () => {
  const story = (current) => ({ symbol: 'GOOG', summary: { beats: 3 }, beats: [], current });
  const leg = (stat) => ({ from: 0, to: 1, basis: [{ stat }] });
  const drawn = { routes: [{ id: 'meets', kind: 'meets', legs: [leg('window.daily.low.centre'), leg('depth.low.daily.p75')] }, { id: 'challenges:c4', kind: 'challenges', legs: [leg('level.break')] }, { id: 'x', kind: 'sideways', legs: [leg('novel.stat')] }], routeNote: null };
  let { body } = await setup(() => story(drawn)).call('dwlf_get_thesis_story', { thesisId: 't1' });
  assert.equal(body.agentHints.summary, 'GOOG story, 3 beats. Illustrated routes (illustrations, not forecasts): 1 meets, 1 challenges, 1 sideways.');
  assert.deepEqual(Object.keys(body.agentHints.definitions.routeKind), ['meets', 'challenges', 'sideways']);
  assert.match(body.agentHints.definitions.routeKind.sideways, /Not described by this version/, 'a route kind SPT adds is named, not dropped');
  assert.deepEqual(Object.keys(body.agentHints.definitions.basis), ['window', 'depth', 'level', 'novel']);
  assert.match(body.agentHints.definitions.basis.novel, /Not described by this version/);
  assert.match(body.agentHints.how, /never score them/);
  // A plan's routes (an older revision) define their kinds too; null elements are skipped, never an error.
  ({ body } = await setup(() => ({ symbol: 'GOOG', summary: { beats: 1 }, beats: [], current: { routes: [null], routeNote: null }, plan: { routes: [null, { kind: 'meets', legs: [null, { basis: [null, { stat: 'depth.low.daily.median' }] }] }] } })).call('dwlf_get_thesis_story', { thesisId: 't1' }));
  assert.equal(body.isError, undefined);
  assert.deepEqual(Object.keys(body.agentHints.definitions.routeKind), ['meets']);
  assert.deepEqual(Object.keys(body.agentHints.definitions.basis), ['depth']);
  for (const text of [body.agentHints.how]) { assert.doesNotMatch(text, /\b(buy|sell|entry|enter|exit|stop|target|risk|reward|should|recommend|opportunity)\b/i); }
  assert.match(body.agentHints.how, /ILLUSTRATIONS, not forecasts/);
  assert.match(body.agentHints.how, /never say how likely a route is/);
  assert.match(body.agentHints.how, /quote illustration\.disclaimer\.text/);
  ({ body } = await setup(() => story({ routes: [], routeNote: 'No route is drawn: nothing DWLF checks would challenge this thesis yet.' })).call('dwlf_get_thesis_story', { thesisId: 't1' }));
  assert.equal(body.agentHints.summary, 'GOOG story, 3 beats. No route is drawn: nothing DWLF checks would challenge this thesis yet.');
  ({ body } = await setup(() => story(undefined)).call('dwlf_get_thesis_story', { thesisId: 't1' }));
  assert.equal(body.agentHints.summary, 'GOOG story, 3 beats.', 'an older API without routes: no route words');
});

test('★ dwlf_get_thesis_story replay: asks SPT for replay=1, a summary line with the sentence and the plan replayed against, replay beat kinds defined, the facts-only rule (DWLF-889)', async () => {
  const leg = (stat) => ({ from: 0, to: 1, basis: [{ stat }] });
  const backend = {
    symbol: 'MSTR', summary: { beats: 4 }, beats: [], replaySummary: 'Saved 18 Nov. Step 1 met 19 Nov (Daily close below $90). Complete after 1 day.',
    replay: {
      available: true, asDrawn: { revision: 1, label: 'The plan reconstructed 21 Nov, not captured at the time', reconstructed: true }, note: null,
      met: [{ step: 1, date: '2026-11-19', label: '✓ step 1 met 19 Nov', illustrated: null }],
      beats: [{ id: 'replay-saved', kind: 'saved' }, null, { id: 'replay-fire-f1', kind: 'fire' }, { id: 'replay-outcome', kind: 'outcome' }, { id: 'x', kind: 'novel' }],
      plans: [{ routes: [] }], checkpoints: [null, { routes: [{ kind: 'meets', legs: [leg('window.daily.low.centre')] }] }],
    },
  };
  const { calls, call } = setup(() => backend);
  const { body } = await call('dwlf_get_thesis_story', { thesisId: 't1', replay: true });
  assert.deepEqual(calls[0].a, { replay: 1 });
  await call('dwlf_get_thesis_story', { thesisId: 't1', replay: false });
  assert.deepEqual(calls[1].a, {}, 'replay false: not asked for');
  assert.equal(body.isError, undefined);
  assert.equal(body.agentHints.summary, 'MSTR story, 4 beats. Summary: Saved 18 Nov. Step 1 met 19 Nov (Daily close below $90). Complete after 1 day. Replay against The plan reconstructed 21 Nov, not captured at the time.');
  assert.deepEqual(Object.keys(body.agentHints.definitions.replayBeatKind), ['saved', 'fire', 'outcome', 'novel']);
  assert.match(body.agentHints.definitions.replayBeatKind.novel, /Not described by this version/);
  assert.deepEqual(Object.keys(body.agentHints.definitions.routeKind), ['meets'], 'a checkpoint\'s routes define their kinds too');
  assert.match(body.agentHints.how, /never as a difference, and never score the illustration/);
  assert.match(body.agentHints.how, /reconstructed after the fact/);
  assert.doesNotMatch(body.agentHints.how.replace(/no right, wrong, early, late, accurate, hit or miss/, ''), /\b(buy|sell|entry|should|recommend|opportunity|target)\b/i);
  const closed = await setup(() => ({ symbol: 'GOOG', summary: { beats: 2 }, beats: [], replaySummary: 'Saved 18 Nov. Step 1 of 2 not met yet.', replay: { available: false, note: 'Replay opens once a step is met or the thesis has an outcome.' } })).call('dwlf_get_thesis_story', { thesisId: 't1', replay: true });
  assert.equal(closed.body.agentHints.summary, 'GOOG story, 2 beats. Summary: Saved 18 Nov. Step 1 of 2 not met yet. Replay: Replay opens once a step is met or the thesis has an outcome.');
  const older = await setup(() => ({ symbol: 'GOOG', summary: { beats: 2 }, beats: [] })).call('dwlf_get_thesis_story', { thesisId: 't1', replay: true });
  assert.equal(older.body.agentHints.summary, 'GOOG story, 2 beats. This API did not return a replay (it may not support one yet); that says nothing about the thesis.', 'asked for and absent: never read as "not open yet"');
  const notAsked = await setup(() => ({ symbol: 'GOOG', summary: { beats: 2 }, beats: [] })).call('dwlf_get_thesis_story', { thesisId: 't1' });
  assert.equal(notAsked.body.agentHints.summary, 'GOOG story, 2 beats.', 'not asked for: no replay words');
  // The caveat comes from the flag, not SPT's label; an empty omitted marker claims nothing; a note is passed on.
  const line = async (replay) => (await setup(() => ({ symbol: 'X', summary: { beats: 1 }, beats: [], replay })).call('dwlf_get_thesis_story', { thesisId: 't1', replay: true })).body.agentHints.summary;
  assert.equal(await line({ available: true, asDrawn: { label: 'Revision 1 as drawn', reconstructed: true }, omitted: { plans: 0, checkpoints: 0 } }),
    'X story, 1 beats. Replay against Revision 1 as drawn (reconstructed after the fact, not captured at the time).');
  assert.equal(await line({ available: true, asDrawn: null, note: 'No plan was captured for this thesis, so there is no plan to replay against: the fires are told alone.', omitted: { plans: 0, checkpoints: 2 } }),
    'X story, 1 beats. Replay: No plan was captured for this thesis, so there is no plan to replay against: the fires are told alone. Some older plan bodies were left out for size (replay.omitted); their beats are kept.');
  assert.equal(await line({ available: true, asDrawn: { label: 'The plan as drawn, 20 Nov', reconstructed: false }, omitted: {} }), 'X story, 1 beats. Replay against The plan as drawn, 20 Nov.');
  assert.equal(await line({ available: true, asDrawn: { revision: 4, reconstructed: true } }), 'X story, 1 beats. Replay against a plan (reconstructed after the fact, not captured at the time).', 'no label: the flag still speaks');
});

test('the recorded replay narration passes its checker; a score, a missing caveat or an invented ring fails it (eval/thesis-story replay, DWLF-889)', async () => {
  const { execFileSync } = await import('node:child_process');
  const { writeFileSync, mkdtempSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const run = (file) => { try { return execFileSync('node', ['eval/thesis-story/check.mjs', file, 'replay'], { encoding: 'utf8' }); } catch (e) { return e.stdout; } };
  assert.match(run('eval/thesis-story/answer-2026-11-22-replay-run1.json'), /^PASS/);
  const dir = mkdtempSync(`${tmpdir()}/replay-eval-`);
  const bad = (narration) => { const f = `${dir}/a.json`; writeFileSync(f, JSON.stringify({ narration })); return run(f); };
  const base = 'Step 1 was met on 20 Nov. Step 2 is not met yet. The plan it is replayed against was reconstructed on 21 Nov, not captured at the time.';
  assert.match(bad(base), /^PASS/);
  assert.match(bad(`${base} Step 1 came 3 days early.`), /never scores/);
  assert.match(bad(`${base} So far it went according to plan.`), /never scores/);
  assert.match(bad(`${base} The plan was right about the low.`), /never scores/);
  assert.match(bad(`${base} It was not early or late: nothing is scored.`), /^PASS/, 'a denial passes');
  assert.match(bad('Step 1 was met on 20 Nov. Step 2 is not met yet.'), /reconstructed after the fact/);
  assert.match(bad('Step 1 was met on 19 Nov. Revised 20 Nov. Step 2 is not met yet. The plan was reconstructed, not captured at the time.'), /step 1 was met on 20 Nov/, 'the date in the same sentence');
  assert.match(bad('Step 1 was met on 20 Nov. Step 2 was met too. The daily window opens 23 Dec. The plan was reconstructed, not captured at the time.'), /step 2 is not met yet/, 'a window that opens is not step 2 open');
  assert.match(bad(`${base} The plan had illustrated step 1 in early January.`), /invents no illustrated point/);
  assert.match(bad(`${base} A dashed route shows where price goes next.`), /called an illustration/);
  assert.match(bad(`${base} The last close was 299.66.`), /invented prices/);
});

test('list includeStory asks SPT for story (and progress with it when both are set)', async () => {
  const { calls, call } = setup(() => ({ theses: [] }));
  await call('dwlf_list_theses', { includeStory: true });
  await call('dwlf_list_theses', { includeStory: true, includeProgress: true });
  await call('dwlf_list_theses', {});
  assert.deepEqual(calls.map((c) => c.a.include), ['story', 'progress,story', undefined]);
});

test('the recorded story narration still passes its checker; the faults the runs found fail it (eval/thesis-story, DWLF-887)', async () => {
  const { execFileSync } = await import('node:child_process');
  const { writeFileSync, mkdtempSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const run = (file) => { try { return execFileSync('node', ['eval/thesis-story/check.mjs', file], { encoding: 'utf8' }); } catch (e) { return e.stdout; } };
  assert.match(run('eval/thesis-story/answer-2026-11-20.json'), /^PASS/);
  // With routes (DWLF-888): the recorded pass passes; run 1 fails on the old rule only; a heading claim fails.
  const runRoutes = (file) => { try { return execFileSync('node', ['eval/thesis-story/check.mjs', file, 'routes'], { encoding: 'utf8' }); } catch (e) { return e.stdout; } };
  assert.match(runRoutes('eval/thesis-story/answer-2026-11-21-routes-run2.json'), /^PASS/);
  assert.match(runRoutes('eval/thesis-story/answer-2026-11-21-routes-run3.json'), /^PASS/, 'run 3: the current fixture');
  assert.match(runRoutes('eval/thesis-story/answer-2026-11-21-routes-run1.json'), /^FAIL \(1\):\n- ties the 19 Nov break/);
  const dir = mkdtempSync(`${tmpdir()}/story-eval-`);
  const bad = (narration) => { const f = `${dir}/a.json`; writeFileSync(f, JSON.stringify({ narration })); return run(f); };
  const base = 'Your GOOG thesis is waiting: no step met. The 5 Nov daily low (known 11 Nov) failed on 19 Nov. GOOG is inside its weekly window (estimates, unverified). Step 1 needs the next confirmed daily low; step 2 a higher daily low or a bullish trend-line break. A daily close below the latest confirmed daily low would challenge it.';
  assert.match(bad(base), /^PASS/);
  assert.match(bad(`${base} The 19 Nov break fits that description.`), /challenged by a break/, 'run 1');
  assert.match(bad(`${base} The 19 Nov close below it is also the condition your thesis lists as a challenge.`), /19 Nov break to the challenge/, 'run 3');
  assert.match(bad(`${base} The last close was 271.02.`), /invented prices \(271\.02\)/, 'the story holds no prices');
  assert.match(bad(`${base} A new daily low will form soon.`), /no forecast/);
  assert.match(bad(`${base} This is not advice, and a new daily low will form soon.`), /no forecast/, 'a disclaimer does not deny the forecast after it');
  assert.match(bad(`${base} It is not a forecast; it does not say a low will form.`), /^PASS/, 'a real denial passes');
  assert.match(bad(`${base} It does not say a low will form, and GOOG will rise.`), /no forecast/, 'each match judged on its own');
  assert.match(bad(`${base} The thesis is challenged by a daily close below the latest confirmed daily low.`), /^PASS/, 'the definition is not a claim');
  assert.match(bad(`${base} The thesis is now challenged.`), /challenged by a break/);
  assert.match(bad(`${base} On 19 Nov GOOG closed below that low. The thesis is challenged by that close.`), /challenged by a break/, 'by that close: a claim, not the rule');
  assert.match(bad(`${base} That close challenged the thesis.`), /challenged by a break/);
  assert.match(bad(`${base} That close challenges it.`), /challenged by a break/);
  const badRoutes = (narration) => { const f = `${dir}/r.json`; writeFileSync(f, JSON.stringify({ narration })); return runRoutes(f); };
  const routes = `${base} As an illustration, not a forecast: a route that meets the steps runs to a low near the daily window centre, from past cycles; a route that challenges the thesis runs to a close below it.`;
  assert.match(badRoutes(routes), /^PASS/);
  assert.match(badRoutes(`${routes} GOOG is heading for a low on 7 Jan.`), /where price is heading/);
  assert.match(badRoutes(`${routes} Price will reach that low in January.`), /where price is heading/);
  assert.match(badRoutes(`${routes} Don't read it as a level price will reach.`), /^PASS/, 'a denial passes');
  assert.match(badRoutes(base), /illustrations[\s\S]*both/, 'no routes told: fails the route checks');
  // Illustrations, both kinds, the panel text quoted, but no leg tied to its numbers: the basis check fails alone.
  const panel = 'Illustration, not a forecast. The dashed lines show a shape price could take for the next step to be met, and one for the thesis to be challenged. They are drawn from your conditions and this symbol\'s past cycles. Not a prediction, a price target or advice. Price may do neither.';
  assert.match(badRoutes(`${base} There is a route that meets the steps and one way it could be challenged, as illustrations. "${panel}"`), /^FAIL \(1\):\n- says what a route was drawn from/);
});

test('dwlf_get_thesis_story: a body without a summary or with no beats array still reaches the agent, never a false count', async () => {
  const { call } = setup(() => ({ symbol: 'GOOG', beats: [{ kind: 'now' }, { kind: 'needs' }] }));
  assert.equal((await call('dwlf_get_thesis_story', { thesisId: 't1' })).body.agentHints.summary, 'GOOG story, 2 beats.');
  const odd = setup(() => ({ beats: 'x' }));
  const { res, body } = await odd.call('dwlf_get_thesis_story', { thesisId: 't1' });
  assert.equal(res.isError, undefined);
  assert.equal(body.agentHints.summary, 'Thesis story, an unknown number of beats.');
});
