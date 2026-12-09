import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolveProfile, profiledServer, BLOCK_TOOLS, PROFILE_INSTRUCTIONS, PLATFORM_KEY_NOTE, blockApiInstructions, keysPageFor } from '../dist/profiles.js';

const BLOCK_API_INSTRUCTIONS = blockApiInstructions('https://api.block.dwlf.co.uk', false);
import { registerAll } from '../dist/register.js';
import { BLOCK_DESCRIPTIONS, BLOCK_SCHEMAS, BLOCK_HANDLERS, NOTED_TOOLS, READING_NOTE } from '../dist/blockDescriptions.js';

// DWLF-621: tool profiles. `full` is unchanged; `block` is the Bitcoin subset.
const fakeServer = () => {
  const tools = [];
  const resources = [];
  return { tools, resources, server: { tool: (name) => { tools.push(name); }, resource: (name) => { resources.push(name); } } };
};

// Call vocabulary a Block agent is never sent (DWLF-835, invariant 5), on either backend.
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
  registerAll(profiledServer(viaFull.server, 'full'), {});
  assert.deepEqual(viaFull.tools, direct.tools);
  assert.ok(direct.tools.length > 100);
});

test('every Block tool exists (a renamed tool fails here, not silently in the profile)', () => {
  const offered = new Set();
  const f = fakeServer();
  registerAll(profiledServer(f.server, 'block', offered), {});
  const missing = [...BLOCK_TOOLS].filter((t) => !offered.has(t));
  assert.deepEqual(missing, []);
  assert.deepEqual([...f.tools].sort(), [...BLOCK_TOOLS].sort());
  assert.ok(f.resources.length > 0, 'resources pass through the profile');
});

test('no Block tool sends the agent to a tool the profile hides', () => {
  const desc = {};
  registerAll({ tool: (name, d) => { desc[name] = String(d); }, resource: () => {} }, {});
  // What a Block agent actually reads, as profiledServer registers it (DWLF-835).
  const seenBlock = {};
  registerAll(profiledServer({ tool: (name, d) => { seenBlock[name] = String(d); }, resource: () => {} }, 'block'), {});
  const blockDesc = (t) => seenBlock[t];
  const hiddenRefs = [];
  for (const t of BLOCK_TOOLS) {
    for (const ref of blockDesc(t).match(/dwlf_[a-z_]+/g) || []) {
      if (desc[ref] !== undefined && !BLOCK_TOOLS.has(ref)) {hiddenRefs.push(`${t} → ${ref}`);}
    }
  }
  assert.deepEqual(hiddenRefs, []);
  const refsInInstructions = (PROFILE_INSTRUCTIONS.block.match(/dwlf_[a-z_]+/g) || []).filter((r) => !BLOCK_TOOLS.has(r));
  assert.deepEqual(refsInInstructions, []);
});

test('Block has no strategy signals, strategies or backtests; what a Block agent is SENT never speaks their language (DWLF-835)', async () => {
  for (const t of ['dwlf_get_recent_signals', 'dwlf_list_strategies', 'dwlf_create_strategy', 'dwlf_evaluate_strategy', 'dwlf_run_backtest',
    'dwlf_get_backtest_results', 'dwlf_activate_strategy_symbols']) {
    assert.equal(BLOCK_TOOLS.has(t), false, t);
  }
  // Every Block override (wording, schema or handler) is for a tool Block offers: a stale one would silently stop applying.
  const overridden = [...Object.keys(BLOCK_DESCRIPTIONS), ...Object.keys(BLOCK_SCHEMAS), ...Object.keys(BLOCK_HANDLERS)];
  assert.deepEqual(overridden.filter((t) => !BLOCK_TOOLS.has(t)), []);
  const all = {};
  registerAll({ tool: (name) => { all[name] = true; }, resource: () => {} }, {});
  const hidden = new Set(Object.keys(all).filter((t) => !BLOCK_TOOLS.has(t)));
  // What the built server lists under --profile block: descriptions AND input schemas (parameters speak too).
  const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
  const { StdioClientTransport } = await import('@modelcontextprotocol/sdk/client/stdio.js');
  const mcp = new Client({ name: 'profile-test', version: '0' });
  await mcp.connect(new StdioClientTransport({ command: process.execPath, args: [fileURLToPath(new URL('../dist/index.js', import.meta.url)), '--profile', 'block', '--block-backend', 'spt'],
    env: { PATH: process.env.PATH || '', DWLF_API_URL: 'http://127.0.0.1:9', DWLF_API_KEY: 'x' }, stderr: 'ignore' }));
  try {
    const listed = (await mcp.listTools()).tools;
    const offenders = [];
    for (const t of listed) {
      const sent = `${t.description}\n${JSON.stringify(t.inputSchema)}`;
      const m = sent.match(CALL_VOCAB);
      if (m) { offenders.push(`${t.name}: ${m[0]}`); }
      for (const ref of sent.match(/dwlf_[a-z_]+/g) || []) { if (hidden.has(ref)) { offenders.push(`${t.name} → ${ref}`); } }
    }
    assert.deepEqual(offenders, []);
    // WP7: a market reading says what it is (each noted tool carries the note), every description is long enough to say
    // what the tool returns (the audit's line: 120 characters), and none still sends an agent to a compile step that
    // saving already does.
    const byName = Object.fromEntries(listed.map((t) => [t.name, t.description]));
    assert.deepEqual(NOTED_TOOLS.filter((n) => !byName[n]?.includes(READING_NOTE)), []);
    assert.doesNotMatch(byName.dwlf_get_quote, /trade\/skip/);
    assert.doesNotMatch(byName.dwlf_get_indicators, /cross signals/);
    assert.deepEqual(listed.filter((t) => t.description.length < 120).map((t) => `${t.name} (${t.description.length})`), []);
    assert.deepEqual(listed.filter((t) => /\bCompile\b\s*→|re-call dwlf_compile_custom_event|after compiling/i.test(t.description)).map((t) => t.name), []);
    // The node catalogue answers with condition nodes and logic gates only: a stop-loss node is refused, the gates a
    // custom event needs are reachable, and the default listing carries no strategy node.
    const text = (r) => r.content.map((c) => c.text).join(' ');
    const sl = await mcp.callTool({ name: 'dwlf_describe_strategy_nodes', arguments: { nodeType: 'sl_below_recent_low' } });
    assert.equal(sl.isError, true);
    assert.doesNotMatch(text(sl), /Place SL|bufferPct/);
    const gate = await mcp.callTool({ name: 'dwlf_describe_strategy_nodes', arguments: { nodeType: 'not_gate' } });
    assert.notEqual(gate.isError, true, text(gate));
    const listing = JSON.parse(text(await mcp.callTool({ name: 'dwlf_describe_strategy_nodes', arguments: {} })));
    assert.ok(listing.nodes.length > 0 && listing.nodes.every((n) => ['condition', 'logic'].includes(n.category)), JSON.stringify(listing.nodes.map((n) => n.category)));
  } finally {
    await mcp.close();
  }
});

test('the default block listing (block-api, 0.78.0), its instructions and the platform-key note never speak call vocabulary', async () => {
  const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
  const { StdioClientTransport } = await import('@modelcontextprotocol/sdk/client/stdio.js');
  const mcp = new Client({ name: 'profile-test-default', version: '0' });
  await mcp.connect(new StdioClientTransport({ command: process.execPath, args: [fileURLToPath(new URL('../dist/index.js', import.meta.url)), '--profile', 'block'],
    env: { PATH: process.env.PATH || '', BLOCK_API_URL: 'http://127.0.0.1:9', DWLF_API_KEY: 'x' }, stderr: 'ignore' }));
  try {
    const listed = (await mcp.listTools()).tools;
    const sent = [mcp.getInstructions(), PLATFORM_KEY_NOTE, ...listed.map((t) => `${t.description}\n${JSON.stringify(t.inputSchema)}`)];
    assert.ok(mcp.getInstructions().includes(PLATFORM_KEY_NOTE), 'the default backend, with a platform key');
    assert.deepEqual(sent.map((t) => t.match(CALL_VOCAB)?.[0]).filter(Boolean), []);
  } finally {
    await mcp.close();
  }
});

test('the Block wording reaches a Block agent; full keeps the shared wording', async () => {
  const seen = { block: {}, full: {} };
  for (const profile of ['block', 'full']) {
    const fake = { tool: (name, d) => { seen[profile][name] = d; }, resource: () => {} };
    registerAll(profiledServer(fake, profile), {});
  }
  assert.equal(seen.block.dwlf_create_subscription, BLOCK_DESCRIPTIONS.dwlf_create_subscription);
  assert.match(seen.full.dwlf_create_subscription, /strategy\.entry\.triggered/);
});

test('block leaves out the retail, metals and trade-journal tools', () => {
  // dwlf_get_intelligence: SPT refuses it to a Block key (403 NOT_ON_BLOCK; DWLF-686 decision D).
  for (const t of ['dwlf_create_trade', 'dwlf_get_portfolio', 'dwlf_get_daily_briefing', 'dwlf_add_to_watchlist', 'dwlf_get_holdings',
    'dwlf_get_intelligence']) {
    assert.equal(BLOCK_TOOLS.has(t), false, t);
  }
  assert.match(PROFILE_INSTRUCTIONS.block, /conditions, not calls/i);
  // The plan→family map is the API's (G22): the instructions point to it and never restate it.
  assert.match(PROFILE_INSTRUCTIONS.block, /\/v2\/public\/block\/pricing/);
  assert.doesNotMatch(PROFILE_INSTRUCTIONS.block, /Free: |cost basis and simple TA/);
  assert.equal(PROFILE_INSTRUCTIONS.full, null);
});

test('block-api instructions: a keyless view sends the human to the keys page, keyed on the Block API\'s own keyless summary', () => {
  // The instruction quotes the Block API's keyless summary wording (G22): it must still be what a keyless body says.
  const phrase = BLOCK_API_INSTRUCTIONS.match(/says "([^"]+)"/)[1];
  assert.match(BLOCK_API_INSTRUCTIONS, /https:\/\/block\.dwlf\.co\.uk\/account\//);
  const summaries = readdirSync(new URL('../eval/fixtures/', import.meta.url)).filter((f) => f.endsWith('.json'))
    .map((f) => JSON.parse(readFileSync(new URL(`../eval/fixtures/${f}`, import.meta.url), 'utf8')).body?.summary);
  assert.ok(summaries.some((s) => typeof s === 'string' && s.includes(phrase)), `no keyless recording's summary says "${phrase}"`);
});

test('both Block instructions send a person to upgradeUrl (the plans page) and keep pricingUrl for a program', () => {
  for (const text of [PROFILE_INSTRUCTIONS.block, BLOCK_API_INSTRUCTIONS]) {
    assert.match(text, /give them `upgradeUrl` \(the plans page\)/);
    assert.match(text, /`pricingUrl` is the price list for a program, not a page for a person/);
  }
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

test('the docs give the platform-backed block profile its real tool count', () => {
  for (const file of ['../README.md', '../docs/BLOCK.md']) {
    const text = readFileSync(new URL(file, import.meta.url), 'utf8');
    assert.match(text, new RegExp(`\\b${BLOCK_TOOLS.size} tools\\b`), file);
    assert.doesNotMatch(text, /about 50 tools/, file);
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
  child.stdout.on('data', (c) => {
    out += c;
    const line = out.split('\n').find((l) => l.includes('"id":2'));
    if (line) {
      const init = JSON.parse(out.split('\n').find((l) => l.includes('"id":1')));
      resolve({ tools: JSON.parse(line).result.tools.map((t) => t.name), instructions: init.result.instructions });
      child.kill();
    }
  });
  child.stderr.on('data', (c) => { err += c; });
  child.on('exit', (code) => reject(new Error(`server exited (${code}): ${err}`)));
  const send = (m) => child.stdin.write(`${JSON.stringify(m)}\n`);
  send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } } });
  send({ jsonrpc: '2.0', method: 'notifications/initialized' });
  send({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
});

test('the built server honours --profile block end to end: block-api by default (0.78.0), the 39 SPT tools with --block-backend spt', { timeout: 20_000 }, async () => {
  const { BLOCK_API_TOOLS } = await import('../dist/profiles.js');
  const byDefault = await listTools(['--profile', 'block'], { DWLF_BLOCK_BACKEND: '', BLOCK_API_URL: '', DWLF_BLOCK_KEY: '', DWLF_API_KEY: '' });
  assert.deepEqual(byDefault.tools.sort(), [...BLOCK_API_TOOLS].sort());
  assert.equal(byDefault.instructions, BLOCK_API_INSTRUCTIONS);
  // A client set up with a platform key before 0.78.0: its agent is told where the 39 tools went.
  const platform = await listTools(['--profile', 'block'], { DWLF_BLOCK_BACKEND: '', BLOCK_API_URL: '', DWLF_BLOCK_KEY: '', DWLF_API_KEY: 'dwlf_sk_test' });
  assert.equal(platform.instructions, `${BLOCK_API_INSTRUCTIONS} ${PLATFORM_KEY_NOTE}`);
  assert.match(PLATFORM_KEY_NOTE, /--block-backend spt/);
  const rollback = await listTools(['--profile', 'block', '--block-backend', 'spt'], { DWLF_BLOCK_BACKEND: '' });
  assert.deepEqual(rollback.tools.sort(), [...BLOCK_TOOLS].sort());
  assert.equal(rollback.instructions, PROFILE_INSTRUCTIONS.block);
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
  assert.deepEqual(env.DWLF_BLOCK_BACKEND.choices, ['block-api'], 'only the published value; spt is temporary');
  assert.equal(env.DWLF_BLOCK_BACKEND.default, undefined);
  assert.equal(env.DWLF_BLOCK_KEY.isSecret, true);
  assert.equal(env.BLOCK_API_URL.isRequired, false);
  assert.equal(env.DWLF_API_KEY.isSecret, true);
  assert.deepEqual(env.DWLF_TOOL_PROFILE.choices, ['block', 'full']);
});
