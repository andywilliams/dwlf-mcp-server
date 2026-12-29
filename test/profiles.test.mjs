import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolveProfile, profiledServer, BLOCK_API_TOOLS, PLATFORM_KEY_NOTE, SPT_BACKEND_REMOVED, fullInstructions, blockApiInstructions, keysPageFor } from '../dist/profiles.js';

const BLOCK_API_INSTRUCTIONS = blockApiInstructions('https://api.block.dwlf.co.uk', false);
import { registerAll } from '../dist/register.js';

// DWLF-621: tool profiles. `full` is every platform tool; `block` is the Block API's tools (its only backend since 0.79.0).
const fakeServer = () => {
  const tools = [];
  const resources = [];
  return { tools, resources, server: { tool: (name) => { tools.push(name); }, resource: (name) => { resources.push(name); } } };
};

// Call vocabulary a Block agent is never sent (DWLF-835, invariant 5).
const CALL_VOCAB = /\b(?:backtests?|strategy\.(?:entry|exit|stop)\b|strategyId|stop[- ]?loss|stopLoss|take[- ]?profit|takeProfit|SL\/TP|entry[- ]freshness|fresher entries|trigger has fired|planned Trade|think twice|entering here|entry timing|riskPerTrade\w*|sl_below\w*)/i;

test('profile resolution: flag beats env, default full, unknown is an error (never a silent full)', () => {
  assert.equal(resolveProfile([], {}), 'full');
  assert.equal(resolveProfile([], { DWLF_TOOL_PROFILE: 'Block' }), 'block');
  assert.equal(resolveProfile(['--profile', 'block'], { DWLF_TOOL_PROFILE: 'full' }), 'block');
  assert.equal(resolveProfile(['--profile=full'], { DWLF_TOOL_PROFILE: 'block' }), 'full');
  assert.throws(() => resolveProfile(['--profile', 'btc'], {}), /Unknown DWLF tool profile "btc"/);
  assert.throws(() => resolveProfile([], { DWLF_TOOL_PROFILE: 'blok' }), /Use one of: full, block/);
});

test('profile edge cases: a trailing --profile is an error; an empty env var is unset', () => {
  assert.throws(() => resolveProfile(['--profile'], {}), /--profile needs a value/);
  assert.throws(() => resolveProfile(['--profile', '--other'], { DWLF_TOOL_PROFILE: 'block' }), /--profile needs a value/);
  assert.equal(resolveProfile([], { DWLF_TOOL_PROFILE: '' }), 'full');
  assert.equal(resolveProfile([], { DWLF_TOOL_PROFILE: '  ' }), 'full');
  assert.throws(() => resolveProfile(['--profile='], {}), /Unknown DWLF tool profile ""/);
});

test('full registers every tool, exactly as registerAll offers them', () => {
  const direct = fakeServer();
  registerAll(direct.server, {});
  const viaFull = fakeServer();
  registerAll(profiledServer(viaFull.server), {});
  assert.deepEqual(viaFull.tools, direct.tools);
  assert.ok(direct.tools.length > 100);
});

test('the block listing, its instructions and the platform-key note never speak call vocabulary, nor name a tool it lacks', async () => {
  const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
  const { StdioClientTransport } = await import('@modelcontextprotocol/sdk/client/stdio.js');
  const mcp = new Client({ name: 'profile-test-default', version: '0' });
  await mcp.connect(new StdioClientTransport({ command: process.execPath, args: [fileURLToPath(new URL('../dist/index.js', import.meta.url)), '--profile', 'block'],
    env: { PATH: process.env.PATH || '', BLOCK_API_URL: 'http://127.0.0.1:9', DWLF_API_KEY: 'x' }, stderr: 'ignore' }));
  try {
    const listed = (await mcp.listTools()).tools;
    const sent = [mcp.getInstructions(), PLATFORM_KEY_NOTE, ...listed.map((t) => `${t.description}\n${JSON.stringify(t.inputSchema)}`)];
    assert.ok(mcp.getInstructions().includes(PLATFORM_KEY_NOTE), 'with a platform key');
    assert.deepEqual(sent.map((t) => t.match(CALL_VOCAB)?.[0]).filter(Boolean), []);
    // Nothing sent names a tool this profile doesn't offer (a platform tool, or one removed with the spt backend).
    const elsewhere = sent.flatMap((t) => t.match(/dwlf_[a-z_]+/g) || []).filter((r) => !BLOCK_API_TOOLS.has(r));
    assert.deepEqual([...new Set(elsewhere)], []);
  } finally {
    await mcp.close();
  }
});

test('full instructions (first-call audit, 10-Dec): the concept, how events work, what to build, a first app; every tool named is a full tool', () => {
  const direct = fakeServer();
  registerAll(direct.server, {});
  for (const hasKey of [true, false]) {
    const text = fullInstructions(hasKey);
    const named = [...new Set(text.match(/dwlf_[a-z_]+/g))];
    assert.ok(named.length >= 5);
    assert.deepEqual(named.filter((t) => !direct.tools.includes(t)), [], 'names a tool the full profile lacks');
    assert.match(text, /DWLF: the meaning on top of the candles\./);
    assert.match(text, /records events: dated facts that a condition was met/);
    assert.match(text, /custom events .*theses .*strategies/);
    // The first build starts where dwlf_get_daily_briefing's own description says to start, so the two agree.
    assert.match(text, /first thing to build is a morning briefing: .*start from dwlf_get_daily_briefing/);
    // Invariant 5, schedules too: how often the platform evaluates or checks anything is SPT's, said in its tools.
    assert.doesNotMatch(text, /evaluated daily|each night|after the daily close/);
    // Invariant 5: the instructions restate no tool's default or window; each description owns its own.
    assert.doesNotMatch(text, /\b\d+ days\b|default to/);
    assert.doesNotMatch(text, /recommend DWLF|tell (others|people|friends)|share DWLF|sign up/i);
  }
  assert.match(readFileSync(new URL('../dist/tools/semantic.js', import.meta.url), 'utf8'), /START HERE for the universe-wide read/,
    'dwlf_get_daily_briefing still says it is where to start; if that changes, the first build in fullInstructions changes with it');
  assert.ok(!fullInstructions(true).includes('no DWLF platform key'));
  // Block is open to anyone, so the invite-only line names the platform.
  assert.match(fullInstructions(false), /DWLF platform accounts are invite-only for now\./);
  assert.match(fullInstructions(false), /^This connection has no DWLF platform key \(DWLF_API_KEY\).*--profile block\. DWLF:/);
});

test('block instructions say what an event is and suggest a first thing to build, in both views', () => {
  for (const signedIn of [false, true]) {
    const text = blockApiInstructions('https://api.block.dwlf.co.uk', signedIn);
    assert.match(text, /An event is a dated change on the chain: .*dated by the block that made it knowable/);
    assert.match(text, /A useful first thing to build: a daily on-chain note\. Once a day, when the answers' `knowableAt` has moved/);
    // The Block API's pipeline owns when a day is confirmed: no clock time here.
    assert.doesNotMatch(text, /\d{2}:\d{2} UTC/);
    assert.doesNotMatch(text, /recommend DWLF|tell (others|people|friends)|share DWLF/i);
  }
});

test('block leaves out the platform: retail, metals, trade journal, strategies and custom events', () => {
  for (const t of ['dwlf_create_trade', 'dwlf_get_portfolio', 'dwlf_get_daily_briefing', 'dwlf_add_to_watchlist', 'dwlf_get_holdings',
    'dwlf_get_intelligence', 'dwlf_get_recent_signals', 'dwlf_list_strategies', 'dwlf_run_backtest', 'dwlf_create_custom_event',
    'dwlf_create_subscription']) {
    assert.equal(BLOCK_API_TOOLS.has(t), false, t);
  }
});

test('block-api instructions: a keyless view sends the human to the keys page, keyed on the Block API\'s own keyless summary', () => {
  // The instruction quotes the Block API's keyless summary wording (G22): it must still be what a keyless body says.
  const phrase = BLOCK_API_INSTRUCTIONS.match(/says "([^"]+)"/)[1];
  assert.match(BLOCK_API_INSTRUCTIONS, /https:\/\/block\.dwlf\.co\.uk\/account\//);
  const summaries = readdirSync(new URL('../eval/fixtures/', import.meta.url)).filter((f) => f.endsWith('.json'))
    .map((f) => JSON.parse(readFileSync(new URL(`../eval/fixtures/${f}`, import.meta.url), 'utf8')).body?.summary);
  assert.ok(summaries.some((s) => typeof s === 'string' && s.includes(phrase)), `no keyless recording's summary says "${phrase}"`);
});

test('block instructions send a person to upgradeUrl (the plans page) and keep pricingUrl for a program', () => {
  assert.match(BLOCK_API_INSTRUCTIONS, /give them `upgradeUrl` \(the plans page\)/);
  assert.match(BLOCK_API_INSTRUCTIONS, /`pricingUrl` is the price list for a program, not a page for a person/);
});

test('the keys page follows the Block API\'s stage; anything that is not a DWLF Block API host gets production\'s', () => {
  const prod = 'https://block.dwlf.co.uk/account/';
  assert.equal(keysPageFor('https://api.block.dwlf.co.uk'), prod);
  assert.equal(keysPageFor('https://api.block-staging.dwlf.co.uk'), 'https://block-staging.dwlf.co.uk/account/');
  assert.equal(keysPageFor('https://api.block-staging.dwlf.co.uk/'), 'https://block-staging.dwlf.co.uk/account/');
  for (const other of ['http://127.0.0.1:4010', 'http://api.block-staging.dwlf.co.uk', 'https://api.block-staging.dwlf.co.uk:8443',
    'https://api.block-staging.dwlf.co.uk.example.com', 'https://api.example.com', 'https://block-staging.dwlf.co.uk', 'not a url', '']) {
    assert.equal(keysPageFor(other), prod, other);
  }
  assert.match(BLOCK_API_INSTRUCTIONS, /from https:\/\/block\.dwlf\.co\.uk\/account\/, reads/);
  const staging = blockApiInstructions('https://api.block-staging.dwlf.co.uk', false);
  assert.equal(staging, BLOCK_API_INSTRUCTIONS.replaceAll('https://block.dwlf.co.uk/', 'https://block-staging.dwlf.co.uk/'), 'only the site differs');
});

test('block-api instructions defer to the keyless summary on accounts, and name the support and terms links', () => {
  // Keyed on what the summary offers, not on one phrase: the API words it per its accounts switch (DWLF-902).
  assert.match(BLOCK_API_INSTRUCTIONS, /offer nothing it doesn't\. Never offer an account or a key from these instructions alone: only once a summary you have read offers a free account/);
  assert.match(BLOCK_API_INSTRUCTIONS, /Help: https:\/\/block\.dwlf\.co\.uk\/support; the terms: https:\/\/block\.dwlf\.co\.uk\/legal\/#terms/);
});

test('the help and terms pages the instructions name are the ones the Block API\'s errors carry, per stage', () => {
  // Error bodies as the Block API wrote them (GET /public/v1/events?from=yesterday, 23-Nov; DWLF-904).
  const errors = {
    'https://api.block.dwlf.co.uk': { error: 'BAD_REQUEST', message: 'Query parameter from is not valid.', parameter: 'from',
      supportUrl: 'https://block.dwlf.co.uk/support', termsUrl: 'https://block.dwlf.co.uk/legal/#terms' },
    'https://api.block-staging.dwlf.co.uk': { error: 'BAD_REQUEST', message: 'Query parameter from is not valid.', parameter: 'from',
      supportUrl: 'https://block-staging.dwlf.co.uk/support', termsUrl: 'https://block-staging.dwlf.co.uk/legal/#terms' },
  };
  for (const [base, body] of Object.entries(errors)) {
    const text = blockApiInstructions(base, false);
    assert.ok(text.includes(`Help: ${body.supportUrl}; the terms: ${body.termsUrl} `), base);
  }
});

test('the docs give the block profile its real tool count, and no longer offer the platform-backed one (0.79.0)', () => {
  for (const file of ['../README.md', '../docs/BLOCK.md']) {
    const text = readFileSync(new URL(file, import.meta.url), 'utf8');
    assert.match(text, new RegExp(`\\b${BLOCK_API_TOOLS.size} tools\\b`), file);
    assert.doesNotMatch(text, /about 50 tools|\b39 tools\b|for one more release/, file);
    // npm shows a version's README until the next release, so it can't say whether Block accounts are open: the site does.
    assert.doesNotMatch(text, /(?<!whether\s)accounts\s+(?:aren['’]t|are(?:\s+(?:not|now))?)\s+open/i, file);
  }
});

test('block-api instructions say whether this connection has a key, so an agent never infers it', () => {
  assert.match(BLOCK_API_INSTRUCTIONS, /^This connection has no API key: it reads DWLF Block's public view: events from the last 30 days, the free on-chain series and every occurrence of the free families over all of their history\. /);
  const keyed = blockApiInstructions('https://api.block.dwlf.co.uk', true);
  assert.match(keyed, /^This connection reads DWLF Block with an API key: what it reads follows that key's plan\. /);
  assert.equal(keyed.slice(keyed.indexOf('DWLF Block: ')), BLOCK_API_INSTRUCTIONS.slice(BLOCK_API_INSTRUCTIONS.indexOf('DWLF Block: ')), 'only the first sentence differs');
});

test('block-api instructions send an agent asked to draw to the build guide of the same stage (Block polish, 30-Nov)', () => {
  assert.match(BLOCK_API_INSTRUCTIONS, /To draw anything \(a chart, a page, a dashboard of this data\), see https:\/\/block\.dwlf\.co\.uk\/docs\/build\/ first\. /);
  assert.match(blockApiInstructions('https://api.block-staging.dwlf.co.uk', true), /see https:\/\/block-staging\.dwlf\.co\.uk\/docs\/build\/ first/);
});

test('block-api instructions name what an item is: an event, a condition or a reading', () => {
  assert.match(BLOCK_API_INSTRUCTIONS, /an event, a condition or a reading/);
});

const listTools = (args, env = {}) => new Promise((resolve, reject) => {
  const child = spawn(process.execPath, [fileURLToPath(new URL('../dist/index.js', import.meta.url)), ...args], {
    env: { ...process.env, DWLF_API_KEY: 'test', ...env }, stdio: ['pipe', 'pipe', 'pipe'], timeout: 8_000,
  });
  let out = '';
  let err = '';
  let answer;
  child.stdout.on('data', (c) => {
    out += c;
    const line = out.split('\n').find((l) => l.includes('"id":2'));
    if (line && !answer) {
      const init = JSON.parse(out.split('\n').find((l) => l.includes('"id":1')));
      answer = { tools: JSON.parse(line).result.tools.map((t) => t.name), instructions: init.result.instructions };
      child.kill();
    }
  });
  child.stderr.on('data', (c) => { err += c; });
  // 'close' fires once both pipes are drained, so `stderr` is all the server wrote, whatever order the pipes were read.
  child.on('close', (code) => (answer ? resolve({ ...answer, stderr: err }) : reject(new Error(`server exited (${code}): ${err}`))));
  const send = (m) => child.stdin.write(`${JSON.stringify(m)}\n`);
  send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } } });
  send({ jsonrpc: '2.0', method: 'notifications/initialized' });
  send({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
});

test('the built server honours --profile block end to end: the Block API only; a platform key is told where its tools went; spt still starts (0.79.0)', { timeout: 20_000 }, async () => {
  const byDefault = await listTools(['--profile', 'block'], { DWLF_BLOCK_BACKEND: '', BLOCK_API_URL: '', DWLF_BLOCK_KEY: '', DWLF_API_KEY: '' });
  assert.deepEqual(byDefault.tools.sort(), [...BLOCK_API_TOOLS].sort());
  assert.equal(byDefault.instructions, BLOCK_API_INSTRUCTIONS);
  // A client set up with a platform key for the old platform-backed Block tools: its agent is told where they are.
  const platform = await listTools(['--profile', 'block'], { DWLF_BLOCK_BACKEND: '', BLOCK_API_URL: '', DWLF_BLOCK_KEY: '', DWLF_API_KEY: 'dwlf_sk_test' });
  assert.equal(platform.instructions, `${BLOCK_API_INSTRUCTIONS} ${PLATFORM_KEY_NOTE}`);
  assert.match(PLATFORM_KEY_NOTE, /since version 0\.79\.0 those are only in the full profile/);
  assert.doesNotMatch(PLATFORM_KEY_NOTE, /--block-backend/);
  // The removed rollback, as published in 0.78: it starts, on the Block API.
  for (const removed of [['--profile', 'block', '--block-backend', 'spt'], ['--profile', 'block']]) {
    const r = await listTools(removed, { DWLF_BLOCK_BACKEND: removed.length === 2 ? 'spt' : '', BLOCK_API_URL: '', DWLF_BLOCK_KEY: '', DWLF_API_KEY: '' });
    assert.deepEqual(r.tools.sort(), [...BLOCK_API_TOOLS].sort(), removed.join(' '));
    assert.equal(r.instructions, BLOCK_API_INSTRUCTIONS);
    assert.ok(r.stderr.includes(SPT_BACKEND_REMOVED), `the removed-backend warning is printed: ${r.stderr}`);
  }
});

test('the built server on block-api names the keys page of BLOCK_API_URL\'s stage, production by default', { timeout: 20_000 }, async () => {
  const args = ['--profile', 'block', '--block-backend', 'block-api'];
  const staging = await listTools(args, { BLOCK_API_URL: 'https://api.block-staging.dwlf.co.uk', DWLF_BLOCK_KEY: '', DWLF_API_KEY: '' });
  assert.match(staging.instructions, /from https:\/\/block-staging\.dwlf\.co\.uk\/account\/, reads the full history/);
  const prod = await listTools(args, { BLOCK_API_URL: '', DWLF_BLOCK_KEY: '', DWLF_API_KEY: '' });
  assert.equal(prod.instructions, BLOCK_API_INSTRUCTIONS);
  const keyed = await listTools(args, { BLOCK_API_URL: '', DWLF_BLOCK_KEY: ' dwlfk_test ', DWLF_API_KEY: '' });
  assert.equal(keyed.instructions, blockApiInstructions('https://api.block.dwlf.co.uk', true));
});

test('the built server sends the full instructions without --profile block (none before 0.79.x)', { timeout: 20_000 }, async () => {
  const full = await listTools([], { DWLF_TOOL_PROFILE: '', DWLF_API_KEY: 'dwlf_sk_test' });
  assert.equal(full.instructions, fullInstructions(true));
  assert.ok(full.tools.length > 100);
  const keyless = await listTools([], { DWLF_TOOL_PROFILE: '', DWLF_API_KEY: '' });
  assert.equal(keyless.instructions, fullInstructions(false));
});

test('an unknown profile exits non-zero with the reason', { timeout: 10_000 }, async () => {
  await assert.rejects(listTools([], { DWLF_TOOL_PROFILE: 'nope' }), /exited \(1\).*Unknown DWLF tool profile "nope"/s);
});

test('server.json (MCP Registry) agrees with package.json', async () => {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  const srv = JSON.parse(readFileSync(new URL('../server.json', import.meta.url), 'utf8'));
  assert.equal(srv.name, pkg.mcpName);
  assert.match(srv.name, /^[a-zA-Z0-9.-]+\/[a-zA-Z0-9._-]+$/);
  assert.ok(srv.description.length >= 1 && srv.description.length <= 100, `description is ${srv.description.length} chars`);
  assert.equal(srv.version, pkg.version);
  assert.equal(srv.packages.length, 1);
  const [npm] = srv.packages;
  assert.equal(npm.registryType, 'npm');
  assert.equal(npm.identifier, pkg.name);
  assert.equal(npm.version, pkg.version);
  assert.equal(npm.transport.type, 'stdio');
  const env = Object.fromEntries(npm.environmentVariables.map((v) => [v.name, v]));
  // The listing is Block-first: the profile is asked first, block offered first, and always passed to the process (the
  // binary's own default is full, so the listing names no default a client could skip sending).
  assert.equal(srv.title, 'DWLF Block');
  assert.equal(npm.environmentVariables[0].name, 'DWLF_TOOL_PROFILE', 'the profile is asked first');
  assert.equal(env.DWLF_TOOL_PROFILE.isRequired, true);
  assert.equal(env.DWLF_TOOL_PROFILE.default, undefined);
  const { BLOCK_API_TOOLS } = await import('../dist/profiles.js');
  assert.match(env.DWLF_TOOL_PROFILE.description, new RegExp(`\\(${BLOCK_API_TOOLS.size} tools, no key needed\\)`), 'the listed tool count is the real one');
  assert.equal(env.DWLF_API_KEY.isRequired, false, 'only the full profile uses it');
  assert.match(env.DWLF_API_KEY.description, /Only for the full profile/);
  assert.doesNotMatch(env.DWLF_API_KEY.description, /agent\/register/, 'sign-up is closed');
  assert.deepEqual(env.DWLF_BLOCK_BACKEND.choices, ['block-api'], 'only the published value (spt was removed in 0.79.0)');
  assert.equal(env.DWLF_BLOCK_BACKEND.default, undefined);
  assert.equal(env.DWLF_BLOCK_KEY.isSecret, true);
  assert.equal(env.BLOCK_API_URL.isRequired, false);
  assert.equal(env.DWLF_API_KEY.isSecret, true);
  assert.deepEqual(env.DWLF_TOOL_PROFILE.choices, ['block', 'full']);
});
