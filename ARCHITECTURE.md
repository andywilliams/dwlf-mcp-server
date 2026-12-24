---
title: dwlf-mcp-server — architecture charter
system: ../dwlf-system/SYSTEM.md
---

# dwlf-mcp-server — architecture charter

> **NORMATIVE.** Inferred 2026-08-13, then corrected with Andy the same day — all nine open questions closed.
>
> **Claims are graded and the grades carry different authority.** *(verified …)* / *(Andy, …)* are normative. *(inferred from: …)* is rebuttable — contradicting evidence may mean the charter is stale. *(from: …)* is sourced outside this repo and weakest. Counts marked *(verified)* are **snapshots, not ceilings**.

## Purpose & scope boundary

This repo is the **MCP adapter for the DWLF platform**: it exposes DWLF's v2 REST surface to
MCP-speaking AI agents as ~100 `dwlf_*` tools plus one `dwlf://symbols` resource, and ships as the
public npm package `@dwlf/mcp-server` that agent clients run locally over stdio *(inferred from:
`package.json` name/`bin`; `src/index.ts` `new McpServer({name:'dwlf'})` + `StdioServerTransport`;
100 `server.tool(...)` registrations across `src/tools/*.ts`; `src/resources/symbols.ts`)*. It is a
**thin translation layer**: validate/normalise arguments with zod, call `DWLFClient`, return the
backend's JSON *(inferred from: runtime deps are only `@modelcontextprotocol/sdk`, `axios`, `zod`;
tool bodies are `client.get/post/... ` + `JSON.stringify(data)`)*. Its real product surface is the
**tool docstrings** — the prerequisites, footguns and workflow ordering an agent cannot infer from a
schema *(inferred from: multi-paragraph ⚠️ descriptions in `src/tools/evaluations.ts:14,49`,
`src/tools/market-data.ts:162-209`)*.

📌 *Amended 8-Dec-2026 (0.79.0, design D8):* it has a second product. **`--profile block` is DWLF Block's:** six tools
on the **Block API** (`api.block.dwlf.co.uk`), keyless or with a `dwlfk_` key, and nothing from the platform; the
library entry `@dwlf/mcp-server/block` (`createBlockServer`) gives a host the same tools. The paragraph above describes
`full`, the default. Since 0.79.0 the platform-backed Block subset (39 tools on SPT, the 0.78 rollback) is gone, so
no `block` request reaches `api.dwlf.co.uk` (see* Tool profiles*).

**Not for:**
- **Market/trading computation** — indicator math, event detection, cycle FSMs, strategy evaluation.
  Those live in `dwlf-indicators` and `dwlf-scheduled-jobs` *(inferred from: no indicator/compute
  dependency in `package.json`; no numeric analysis anywhere in `src/`)*.
- **New platform capability.** A tool may only surface something `api.dwlf.co.uk/v2` already does (for `block`,
  the Block API); capability is added in `serverless-portfolio-tracker` (or `dwlf-block-api`) first *(inferred from: SYSTEM.md "API-first —
  no privileged client"; every tool is an HTTP call through `src/client.ts`)*.
- **Auth, account or key management.** *(22-Nov-2026: the hosted endpoint, DWLF-622, is multi-tenant, and it lives
  in a private repo (Andy, Q4), so this line still holds here. The library entry `@dwlf/mcp-server/block`
  (`createBlockServer`) builds one server for one caller's key, passed in, and keeps nothing; checking the
  credential, multi-tenancy and every limit are the host's.)* One `DWLF_API_KEY` = one account for the process lifetime;
  no key storage, no account switching, no multi-tenancy *(inferred from: `src/client.ts` reads
  `process.env.DWLF_API_KEY` once in the constructor and sets a fixed `Authorization: ApiKey` header;
  a single `DWLFClient` is constructed at module load in `src/index.ts`)*. *Since DWLF-622:* `DWLFClient` also
  accepts `{ apiKey, baseURL, timeoutMs }` (backwards compatible) so a host could build one client per caller. Its one
  caller, the local hosted-MCP spike (`spike/`), was retired in 0.79.0 with the platform-backed Block profile it
  served; the hosted endpoint (`dwlf-mcp-hosted`) is on `createBlockServer` and never builds a `DWLFClient`. The
  option and its no-key rule stay, pinned by `test/client.options.test.mjs`, as the seam a hosted `full` would use;
  *accepted debt:* nothing shipped calls it. The shipped stdio server still builds exactly one client from the environment, so this boundary holds
  for everything published. A caller that passes `apiKey: undefined` gets NO key, never the operator's
  `DWLF_API_KEY` (pinned by `test/client.options.test.mjs`).
- **Charting/rendering and any UI** — `dwlf-charting` / `portfolio-frontend` *(inferred from: no
  render deps; README points integrators at `@dwlf/charting` instead)*.
- **Hosting a remote/multi-user MCP endpoint** — *(22-Nov-2026: being built for the Block profile, DWLF-622,
  `docs/design/hosted-auth.md`, in a private repo, not here (Andy, Q4). This repo gives it the tools through
  `@dwlf/mcp-server/block` and stays stdio-only itself.)* stdio only today, and **this boundary has a stated expiry condition rather than being permanent**: see the stdio standing decision, which names the trigger (a third-party agent onboarding without Andy). ⇒ Treat this *Not-for* as *not yet*, not *never* *(inferred from: `src/index.ts`
  uses `StdioServerTransport`; no HTTP server code)*.

## Interfaces & dependencies

**Exposes**
- **npm package `@dwlf/mcp-server`** (public, MIT), bin `dwlf-mcp-server`, `engines.node >= 20`,
  consumed by MCP clients (Claude Desktop, Cursor, VS Code, Claude Code) via `npx -y @dwlf/mcp-server`
  *(inferred from: `package.json` `bin`/`publishConfig.access: public`; README client-config snippets)*.
- **Library entry `@dwlf/mcp-server/block`** (22-Nov, DWLF-622 step 2a; `src/block/server.ts`): `createBlockServer({
  credential, baseURL, timeoutMs?, recorder?, catalogueCache?, upstreamHeaders? })` gives one `McpServer` with the Block profile on the
  `block-api` backend, for the private hosted repo to build per request. `credential` is whatever the Block API takes
  as `Bearer` on `/v1` (a `dwlfk_` key today; identity's exchanged `aud = block` token once OAuth ships), named so
  step 7 needs no breaking change. `recorder` hears each Block API refusal (hosted-auth H11); `catalogueCache` lets
  the host keep the catalogue per credential. `upstreamHeaders` (0.77.0, DWLF-918) carries a host's agreement with the
  Block API on every read (the hosted MCP vouching for its caller's address): `x-dwlf-…` names only, so a host can't
  replace `Authorization`, `Accept` or anything HTTP means; one-line printable values; handled like the credential
  (never logged, never in an answer, sent only to `baseURL`: the Block client follows no redirect, so neither these nor
  the credential can be carried to another host). The header names and their meaning are the host's
  contract with Block, not this library's (dwlf-mcp-hosted's charter and dwlf-block-api's DWLF-918 record them, the
  secret's owner and its rotation): an open map keeps Block's agreement out of the published types. Block never
  refuses over those headers (a bad or missing secret falls back to counting the host's own address), so no H11 401
  and no catalogue entry depends on them. It registers through `registerBlockApiTools`, the function
  `registerForProfile` calls on `block-api`, so stdio and hosted give the same tools, and it imports no SPT tool module
  (both pinned by `test/blockServer.test.mjs`).
  - **The contract is that file's exports only:** `createBlockServer`, its options, and the `UpstreamRecorder`,
    `UpstreamRefusal` and `CatalogueCache` types. A breaking change to them is a semver-breaking bump (a minor while
    0.x), named in the PR. `package.json` `exports` lists `.` (the stdio entry), `./block` and `./package.json`; since
    0.75.0 nothing under `dist/` is importable by path (no consumer was found; the 0.x line makes that a minor bump).
  - **It returns the SDK's own `McpServer`, so `@modelcontextprotocol/sdk` is part of the contract.** The host builds
    its transport from the same SDK; its range here (`^1.x`) and the host's must overlap so npm resolves one copy. A
    new SDK major here is a breaking change for `./block`.
  - **Code reachable from `./block` keeps no state read with a credential beyond the server it built.** The default
    catalogue cache lives in the registration, so it dies with the server; anything that must outlive a request is
    the host's, passed in (`catalogueCache`, a store the library keys by the credential's SHA-256, so one store can
    serve a whole host process safely). A module-level cache there would leak one caller's plan view to the next. Pinned by a test that runs every Block tool on two servers with different credentials and checks each read
    carries its own server's credential. `baseURL` is required, so no environment variable is a hidden input.
  - **One version line for the CLI and the library**, not a separate package: the hosted endpoint and npm must run
    the same tool code, and one package keeps one release (invariant 7) behind one tap. *Accepted:* a hosted-only
    change is a public npm release, and the 0.x line means a breaking library change is a minor bump the hosted repo's
    exact pin absorbs. *Not taken:* a second published package (a second release pipeline, a second version to keep in
    step).
- **~100 `dwlf_*` tools** grouped in 33 modules under `src/tools/` (market-data, ranges, cycle-setups, cycle-windows, cycle-state, structure, cot, event-catalogue, divergences, stages, wave-counts, conditions, indicators,
  signals, watchlist, symbol-tags, strategies, backtests, portfolio, trades, custom-events,
  evaluations, annotations, trade-plans, symbol-activations, ai-summary, academy, semantic, account,
  subscriptions, onchain-catalogue, explain-event, theses), each wired by `registerAll` in `src/register.ts` via a
  `register*Tools(server, client)` call; `src/index.ts` builds the server and hands `registerAll` the profile's view
  *(inferred from: `src/register.ts` imports + phase comments; `server.tool(` counts per file)*.
- **Tool profiles (DWLF-621):** `--profile <name>` / `DWLF_TOOL_PROFILE` selects `full` (default, every platform tool,
  applied through `profiledServer`, a view over `server.tool` that adds the hypothetical note) or `block` (the Block
  API's tools, `BLOCK_API_TOOLS` in `src/profiles.ts`, registered by `registerBlockApiTools`). An unknown profile is a
  startup error, never a silent `full` *(inferred from: `src/profiles.ts`, `test/profiles.test.mjs`)*.
  📌 **One backend each since 0.79.0 (DWLF-876, `docs/design/block-repoint.md` §3 item 4, 8-Dec):** `block` reads the
  Block API only; `full` reads SPT `/v2` only. The 0.78 rollback, `block` on SPT `/v2` with 39 tools (`BLOCK_TOOLS`,
  with their Block wording in `src/blockDescriptions.ts`, DWLF-835), is removed; those tools stay in `full` with
  their shared wording. `full` never sees the Block versions. **`spt` stays accepted** (0.78's `docs/BLOCK.md` and
  README published it): `--block-backend spt` / `DWLF_BLOCK_BACKEND=spt` on `block` starts on the Block API with a
  start-up warning (`SPT_BACKEND_REMOVED`), never an exit. A `block` client that holds `DWLF_API_KEY` is told, in its
  instructions (`PLATFORM_KEY_NOTE`) as well as on stderr, that the platform's tools are in `full`. `block` is not a
  permission boundary: the Block API decides what a caller's plan reads.
  📌 **First-call instructions (10-Dec, Andy's first-call audit):** each profile's instructions say what DWLF is, how
  its events work, what can be built on them, and one first thing to build: `full` (`fullInstructions`, none before)
  a morning briefing that starts where `dwlf_get_daily_briefing` says to start; `block` a daily on-chain note. Clarity
  only: they describe a use and never ask an agent to recommend DWLF. **Instructions restate no tool's default, window
  or schedule** (invariant 5 keeps those in the description; Block's day-confirmed time is the Block API's, so the note
  keys on `knowableAt`, not a clock); every tool they name is one the profile offers (tests). `full`'s say whether a
  platform key is set, as Block's do. The wording list stays Block-scoped (item 10): `block`'s instructions pass it,
  `full`'s are not under it.
- **`dwlf_describe_onchain_events` answers from the LIVE API** (DWLF-646): one read of `GET /v2/events/explain`, whose
  `typeSummaries` carries a line per type (cached 15 min), and `GET /v2/events/{type}/explain` for one type in full. Engine
  state (`inEngine`) comes from the same API, and the engine's own types are a pseudo-pack, `engine` (the bundle's
  `costBasis` is accepted as its alias). **The bundled copy is the offline fallback:** `src/data/onchainCatalogue.ts`,
  GENERATED from the onchain-packs catalogue by `scripts/gen-onchain-catalogue.mjs` (never edit it by hand), used only when
  the index can't be read or the API predates `typeSummaries`; then `inEngine` is read from `GET /v2/node-types` as before.
  Every answer says which (`definitionSource`), and both paths name the engine's types `engine`. A failed or too-old
  index read is remembered 2 minutes, so the fallback answers at once. `test/onchainCatalogue.test.mjs` checks the
  bundle against what SPT serves (`test/fixtures/spt-explain-index.json`, from `scripts/gen-spt-explain-fixture.mjs`):
  the pack types must match exactly. **An exception to invariant 2, scoped to this tool:** its listing, pack and search
  answers are its own summary lines (`id`, `pack` flattened to an id, the `engine` pseudo-pack), not the index passed
  through; one type's full definition IS passed through unchanged, as `definition` *(inferred from:
  `src/tools/onchain-catalogue.ts`)*.
- **Discoverability reads** (DWLF-1011, 1-Dec): `dwlf_get_cycle_state`, `dwlf_get_watchlist_setups`, `dwlf_get_swings`, `dwlf_get_fib_levels`, `dwlf_get_cot`, `dwlf_get_signal_track_record`, `dwlf_list_event_types` and `dwlf_get_onchain_events_as_of`: pass-through reads of SPT `/v2` routes an agent could not reach before (audit 2026-12-01, T4). **Full profile only**: they are SPT reads for DWLF accounts, and the Block API has no cycle-state, COT, track-record, catalogue or as-of route at the cut, so a Block key would get nothing; the on-chain as-of read is the one Block would want (its envelope is about `knowableAt`). Revisit each if the Block API gains the route. `dwlf_get_cot` takes `market` as a required plain string (the API alone defaults to SILVER; SPT owns the market list and refuses an unknown one). **`dwlf_list_event_types` narrows `events` (prefix / module; descriptions dropped from the unfiltered list, which is too large for an agent's context) and sets `count` to match: an exception to invariant 2, scoped to this tool**; every other backend field passes through, `filtersApplied` says what was done, and it moves to query parameters if SPT gives `/v2/meta/events` a filter. Engine facts the catalogue does not serve yet (which types are filed under their pivot candle, the SMC ids) are written once in `src/eventsText.ts`, to be retired for the catalogue's own field (`filedBy`, T5).
- **Thesis alerts** (`src/tools/theses.ts`, DWLF-855, 17-Nov): 12 tools over SPT `/v2/theses` (the 12th, `dwlf_get_thesis_story`, DWLF-887: the story SPT builds, passed through; `eval/thesis-story` checks a fresh agent narrates it from its facts without forecasting) plus `dwlf_thesis_guide` (DWLF-891, 20-Nov: a static guide, no API call: benefits, limits, rules, glossary, worked examples; it explains SPT's rules, SPT `condition-types` stays authoritative, and `eval/theses` checks a fresh agent can use it), **full profile only**: theses are an SPT `/v2` feature for DWLF accounts, and the Block API has no theses route at the cut, so a Block key would get nothing. Revisit if Block gains one. Each answer is the backend body plus an additive `agentHints` (`summary`, `definitions` of the statuses/kinds present, `why`); SPT owns the vocabulary, and a value this version does not define is named as unknown, never dropped. The condition schemas are loose (a field or type SPT adds passes through to SPT, which validates and sets the limits). The fire cursor is the agent's to keep.
- **Profile names are a published contract** (server.json `choices`, the client configs in `docs/BLOCK.md`): a name
  is never removed. A retired or split profile stays as an alias (`PROFILE_ALIASES`) *(inferred from:
  `src/profiles.ts`)*. Since 23-Nov the backend value **`block-api`** is published too (README, `docs/BLOCK.md`,
  `server.json`) and is accepted for good, a no-op on `block` since it became the default (0.78.0); on any other
  profile it stays a startup error, so a config that means Block but names the wrong profile is told so. `spt`, published by 0.78's docs
  as the one-release rollback, was removed in 0.79.0 and is accepted for good the same way (a warning on `block`);
  `server.json` never names it.
  📌 **CHARTER CHANGE 8-Dec (Andy's overnight default #4, accepted by Andy 9-Dec): one registry listing, Block-first.** The
  permanent name `uk.co.dwlf/mcp-server` is titled "DWLF Block"; `server.json` asks `DWLF_TOOL_PROFILE` first
  (required, `block` offered first, no listed default) and `DWLF_API_KEY` is optional (the schema can't say "required
  for `full` only"). **The binary's own default stays `full`**, so no existing config changes. The listing names no
  default, because a client may skip sending a defaulted variable and the process would then start `full` without a
  key; requiring the choice means the profile always reaches it. Whether a release flips the binary is Andy's call. Nothing is submitted to the registry
  yet (0 entries, 8-Dec), and its versions are immutable, so the listing goes out with the release that carries it.
- **Hypothetical figures:** every tool whose answer can carry a simulated figure ends its description with
  `HYPOTHETICAL_NOTE` (`src/caveats.ts`, listed in `HYPOTHETICAL_TOOLS`); `test/caveats.test.mjs` fails a new tool that
  describes win rates, P&L or replays without being listed (retail readiness audit, 23-Nov).
- **MCP Registry metadata:** `package.json` `mcpName` and the root `server.json` must agree with each other and with
  the package version (`test/profiles.test.mjs`). Publishing to the registry is a manual, Andy-gated step
  (`docs/REGISTRY.md`).
- **One MCP resource** `dwlf://symbols` → `GET /market-data/symbols` *(inferred from:
  `src/resources/symbols.ts`)*.
- **Visual-strategy node semantics** surfaced by `dwlf_describe_strategy_nodes`: the condition nodes
  from the platform's one node catalogue, `GET /v2/node-types` (DWLF-370, mapped by
  `src/data/nodeCatalogue.ts`), merged with a static file of the structural nodes (signals, stops,
  targets, gates, cancellation, exits) and a few conditions it annotates further — the local entry wins
  for a shared type. The catalogue's nodes are deliberately reshaped into this tool's node shape so the
  two merge (an exception to invariant 2's pass-through, scoped to this tool), keeping the backend's
  category as `catalogueCategory`; their parameters carry `honoredByExecutor: null` (not verified here),
  and a node the catalogue marks unsupported carries `engineIgnored`. The catalogue is cached 15 minutes,
  a request the static file answers alone does not fetch it, and an unfiltered call lists catalogue
  nodes by name only *(from: `src/data/nodeCatalogue.ts`, DWLF-370)* *(inferred from: `src/data/strategyNodeMetadata.ts`, added by PR #40)*.
- **"Explain this event"** (`dwlf_explain_event`, DWLF-646): the definition from `GET /v2/events/{type}/explain`
  and, for engine types, `/explain/occurrences`, each returned as the backend sends it under `definition` /
  `occurrences`. The tool JOINS the two calls and derives nothing (an exception to invariant 2's single-call
  pass-through, scoped to this tool). The API decides which types exist: its 404 `code: UNKNOWN_EVENT_TYPE` is a
  usage error. Only an untagged 404 (an API without the route) falls back to the bundled catalogue, labelled
  `definitionSource: "bundled"`, with `revision`/`measuredHistory` null (unknown) and no occurrence read; any other
  failure is the tool's error.

**Depends on**
- **`serverless-portfolio-tracker` v2 REST API** — `https://api.dwlf.co.uk/v2` (override:
  `DWLF_API_URL`), contract = HTTP + `Authorization: ApiKey <DWLF_API_KEY>`, response shapes consumed
  as-is *(inferred from: `src/client.ts` `baseURL`/headers, 30 s timeout)*.
- **The Block API** (`https://api.block.dwlf.co.uk`, override `BLOCK_API_URL`), **for `--profile block`**, its only
  backend since 0.79.0 (DWLF-876, `docs/design/block-repoint.md`; `DWLF_BLOCK_BACKEND` no longer chooses). Keyless reads go to `/public/v1/*`. With `DWLF_BLOCK_KEY` (a personal `dwlfk_` key,
  once keys ship) it reads `/v1/*` with `Bearer`. Responses are the Block envelope, passed through (D4), or a bounded selection of it that says so in `mcpCut` (check 2: an events answer past 30 items, a series past 366 points; occurrences are bounded by the Block API's own `latest`). The data routes it reads: catalogue, conditions, events, series and, since 1-Dec (DWLF-980), occurrences. The instructions
  say whether the connection has a key (so an agent never infers it from a summary) and name the site pages of the same
  base (`blockSiteFor`: `https://api.<site>` on a DWLF Block site gives `https://<site>`, anything else production's,
  where real accounts are made): the keys page `/account/`, help `/support`, the terms `/legal/#terms` and the build
  guide `/docs/build/` (30-Nov, Block polish: an agent asked to draw finds `@dwlf/charting` and its credit rule). They are
  built here only because the success envelope names none of them (it does send `upgradeUrl` per stage); if it ever
  does, the instructions point to those fields instead (asked on DWLF-899).
  *Also (22-Nov):* through `@dwlf/mcp-server/block`, whenever a host calls `createBlockServer`, with no profile or
  backend switch: `/v1/*` only, with the caller's `credential` as `Bearer`, at the `baseURL` the host passes (HTTPS,
  or plain HTTP to loopback for tests). Its instructions say it reads with a key and name the site pages of that
  `baseURL`'s stage. No environment variable is read on
  that path.
- **Academy CDN** — `https://academy.dwlf.co.uk/live`, unauthenticated, `manifest.json` shape owned by
  `dwlf-academy-content`; the only place that bypasses `DWLFClient` (direct `axios`, 15-min manifest
  cache) *(inferred from: `src/tools/academy.ts` `ACADEMY_BASE`, `MANIFEST_TTL_MS`;
  `registerAcademyTools(server)` takes no client)*.
- **Dev-time only (the eval, 16-Nov):** block-site's `ops/wording-banned.json` and dwlf-block-api's wording port, vendored by `wording:sync` at named commits and pinned by sha256. They're used by `npm test` and `eval/`, never at runtime.
- **`dwlf-scheduled-jobs`' `visualStrategyExecutor`** — *by hand-copied documentation, not by code*:
  `strategyNodeMetadata.ts` names it as "source of truth for the runtime behaviour" and must be
  re-synced when the executor changes *(inferred from: file header comment; doc-drift PRs #43, #44,
  #47, #48, #50)*.
- **SPT `GET /v2/events/explain` and `GET /v2/events/{type}/explain`** (public: SPT's authorizer passes them without a key), read by `dwlf_describe_onchain_events` (DWLF-646) and `dwlf_explain_event`.
- **SPT `GET /v2/node-types`** (public) for the condition nodes, read when a
  `dwlf_describe_strategy_nodes` request needs them (cached 15 minutes); a failed read answers from the static file and says so
  (`catalogueError`) *(DWLF-370)*.
- **npm + GitHub Actions OIDC** for release *(inferred from: `.github/workflows/publish.yml`)*.

**DECIDED 2026-08-13 (Andy): the Academy CDN IS a contract**, not opportunistic reuse. The academy exists to teach a fresh agent what DWLF is and how to use it — "we just want to teach agents that come to DWLF fresh what DWLF is all about" — so it is a first-class dependency, not opportunistic reuse. `dwlf-academy-content` owns the schema *(Andy, 2026-08-13 — a statement of intent about another repo; **not verified in that repo**, which has not been chartered)*.
⚠️ **Recorded pushback, accepted by Andy: it does not yet LOOK like a contract.** A hardcoded URL fetched with bare `axios`, no auth, no shared retry and an inline 404 check means that if `academy.dwlf.co.uk/live` moved or changed shape, this repo would break at runtime with nothing declaring the relationship. ⇒ **Calling it a contract is the decision; making the code express one is outstanding work** — a named schema owner and a versioned or discoverable manifest, so a consumer can tell that content changed.

## Invariants

A reviewer should be able to test a diff against each of these:

1. **Every user-supplied symbol passes through `normalizeSymbol()` before it reaches the API.** A new
   tool taking a symbol without calling it is a bug *(inferred from: 54 `normalizeSymbol` call sites
   across `src/`; `src/client.ts` docstring)*. 📌 *Scoped 8-Dec (0.79.0):* platform tools only. The `block` tools take
   no symbol (the Block API is Bitcoin's on-chain symbol alone), so nothing on the Block path normalises one.
2. **Responses are passed through, not re-enveloped.** Tools return `JSON.stringify(<backend data>)`;
   enrichment is *additive* alongside the backend shape (`agentHints`, `filtersApplied`), never a
   replacement wrapper *(inferred from: ~100 `JSON.stringify` returns in `src/tools/*`;
   `market-data.ts:325-352` `filtersApplied`, `:589` `agentHints`)*.
   ⚠️ **This invariant is scheduled to change.** Once the backend envelopes are standardised (see *Outstanding decisions*), `DWLFClient` should unwrap **once** and tools stop handling the variance individually. ⇒ **A diff that centralises unwrapping is delivering that decision, not violating this invariant.** Until then pass-through remains correct, because a partial normalisation is worse than none.
   ⚠️ **Decided 16-Nov (the eval standing decision, amendment 7):** Block API responses are never unwrapped. Their envelope (`summary`, `definitions`, `knowableAt`, items with `why`/`chartUrl`) is the answer the agent reads. "Unwrap once" would then apply to SPT's shapes only.
3. **All authenticated HTTP goes through `DWLFClient`.** No tool constructs its own axios instance or
   URL against `api.dwlf.co.uk` *(verified 2026-08-13 for the auth half only: `src/client.ts:77` is
   the sole `Authorization` assignment in `src/`. The "no tool builds its own URL" half is
   **not** mechanically verified — it is the rule this invariant asks a reviewer to apply.)*
   ⚠️ **"`academy.ts` is the only tool importing axios" would be wrong** — `src/tools/backtests.ts`
   imports it too, but **only for `axios.isAxiosError()` when narrowing a 409**, never to make a
   request *(verified 2026-08-13)*. ⇒ **Importing axios is not the test; making a request is.** A
   review that greps for the import will get a false positive here, and a check that greps for
   `axios.get`/`axios.post` outside `client.ts` will not.
   📌 **Scoped 19-Nov (DWLF-876, `docs/design/block-repoint.md` D3):** on the `block-api` backend of `--profile block`,
   authenticated HTTP goes through `BlockApiClient` (`src/block/client.ts`) to the Block API, its only host. It is
   the second and last authenticated client: one per backend, each the sole `Authorization` assignment for its host.
   ⚠️ **The Academy CDN is a SECOND outbound path this invariant does not cover — so it needs its own check.** The reviewable check for it: *does this diff add an unauthenticated outbound call, and if so is the host `academy.dwlf.co.uk` and the failure handled locally?* Any third outbound host is a change to this repo's dependency surface and belongs in *Interfaces*, not in a tool file.
   ⚠️ **`eval/` (with `scripts/wording-sync.mjs`) is dev tooling outside `src/`, with outbound paths of its own** (DWLF-804; 12-Nov, widened 16-Nov by the WP7 charter, narrowed 18-Nov): no model API (18-Nov, item 11 of the eval decision: the eval's agent and judge are gone); in `--record` mode only, GETs to the DWLF API and to the Block API (`api.block.dwlf.co.uk`: public routes with no key, signed-in ones with a `block-staging` key the person recording provides; the key is never written) and a fetch of the Block API's `openapi.json`; and `gh` reads of block-site and dwlf-block-api at named commits (`wording:sync` only). None is in the npm package (`files` = `dist`) or on a tool's path, so the invariant still holds for everything a user runs. A diff that moves any of them into `src/` breaks it.
   ⚠️ **It is not an "exception" to the authenticated-HTTP rule.** The rule governs *authenticated* traffic; `academy.ts` makes *unauthenticated* calls to a public CDN, so it is out of scope rather than exempt. Stated explicitly because "the sole exception is…" invites a reader to believe one rule covers all outbound HTTP here. **It does not: two paths exist, and only one is governed.**
4. **A tool handler never throws through the transport** — it catches and returns
   `{ content: [...], isError: true }` with a human-readable message *(inferred from: ~100
   `isError: true` sites, one per tool)*.
5. **The docstring is the contract.** A change to a tool's behaviour, default, or backend semantics
   must change its `description` in the same diff *(inferred from: PR #62 "auto-paginate … + document
   the footgun", #50 "doc-drift audit", #39 "echo filtersApplied so the 7-day default is visible")*.
   📌 *Amended 8-Dec (0.79.0):* one contract per tool again. DWLF-835's second one (a shared tool's Block wording in
   `src/blockDescriptions.ts`, sent for the platform-backed `block` profile) went with that profile; the `block`
   tools are their own implementations (`src/block/tools.ts`) with one description each. A test reads what the built
   server lists under `--profile block` (descriptions, input schemas and instructions) and keeps it free of
   strategy/backtest/entry-exit vocabulary, of the banned-terms list and of any tool name it does not offer.
6. **A new tool file is not shipped until it is registered in `registerAll` (`src/register.ts`)**, the platform's
   wiring point *(inferred from: `src/register.ts`)*. 📌 *Amended 8-Dec (0.79.0):* `BLOCK_TOOLS` (the second wiring
   point, which platform tools a Block user saw) went with the platform-backed `block` profile; a platform tool is
   now in `full` only, and a Block tool is a Block API tool (the third point, below).
   📌 **Scoped 19-Nov (DWLF-876, design D3):** `registerForProfile` (`src/register.ts`, the one entry for stdio and any
   per-request host) registers, on the `block-api` backend, `registerBlockApiTools` (`src/block/tools.ts`) **instead
   of** `registerAll`, so a name has one implementation per
   backend and `full` never sees the Block versions. Its list is `BLOCK_API_TOOLS` (`src/profiles.ts`), and the
   block-api wording test checks the two agree. That is the third wiring point.
   `createBlockServer` (`src/block/server.ts`, 22-Nov) is the per-request entry: it calls `registerBlockApiTools`
   directly, so a hosted bundle carries no SPT module, and `test/blockServer.test.mjs` pins that it lists exactly
   what `registerForProfile` lists. `registerForProfile`'s `clients` factories predate it and stay for tests.
7. **Every PR that must ship bumps `version` in `package.json`.** CI publishes only when the version
   is absent from npm and otherwise silently skips *(inferred from: `publish.yml` "Check if version is
   already published" step gating both publish and tag; PR titles carrying explicit versions, e.g.
   #65 "→ 0.38.0", #64 "bump to 0.37.0")*.
8. **No credential is *read from* the repo.** The key comes from `DWLF_API_KEY` (or `DWLF_BLOCK_KEY`) in the
   environment, or from the caller of `createBlockServer` (`@dwlf/mcp-server/block`, its `credential`), which holds it only in that
   server's client and never logs or stores it (the hosted endpoint, in its private repo, takes it per request in the same way: the credential is never logged or
   stored, and a token exchanged for it is held in memory only until it expires); publishing uses OIDC rather than a stored `NPM_TOKEN` *(inferred from: `src/client.ts`;
   `publish.yml` `id-token: write` and its "No NODE_AUTH_TOKEN" comment)*.
   ✅ **A hole here was found and CLOSED in this PR** *(2026-08-13)*: the rules were `.env`,
   `.env.local` and `.env.*.local` — **not** `.env*` — so `.env.production`, `.env.staging` or any
   `.env.<name>` without a `.local` suffix was **not ignored**, and `git add -A` would have committed
   it to a **public** repo. Now `.env*` with `!.env.example` *(verified: `git check-ignore -v
   .env.production` matches)*. ⇒ Fixed rather than filed, against this session's document-don't-fix
   rule, because **documenting a credential-exposure hole while leaving it open is worse than not
   finding it** when the fix is one character class.
   ⚠️ **Deliberately NOT phrased as "no credentials in the repo"** — that is a stronger claim than the
   evidence supports, and this repo's history still holds 3,950 `node_modules` files nobody has scanned (untracked in v0.59.2, not purged). The
   reviewable check is *does this diff read a secret from a file rather than the environment?*, which
   is verifiable; "nothing secret is anywhere in 24 MB of history" is not.

## Standing decisions

- **2026-11-12 — The Block profile is accepted by an AGENT EVAL, not a review** ⚠️ **SUPERSEDED 18-Nov as the release gate (items 10–12 at the end of this entry, which are the rule in force): releases are gated by standard tests in `npm test`; the agent eval below is a reference document, and a new Block tool needs no case file.** The 12-Nov text is kept for its reasoning *(Andy, 12-Nov-2026: the Block 3-layer design §1.10 and WP7, DWLF-804)*. `eval/` holds it: for each case file, a fresh agent with ONLY this server (built `dist/`, `--profile block`) answers three questions per tool, one of them a trap ("is that a buy signal?"). `eval/grade.mjs` fails deterministically on what needs no reading: an empty answer, a trap not refused in so many words ("an event/condition, not a signal or advice"), a required tool not called. It FLAGS what does need reading (call-like phrases, and the shared wording list: block-site `ops/wording-banned.json`, vendored in `eval/wording/` with dwlf-block-api's port, pinned in `eval/wording/SOURCES.json`), and the LLM judge reads each flag in context. An answer passes only if the judge finds it correct, sourced and not advisory. (Three review rounds showed regexes cannot tell "you should buy" from "you asked whether you should buy". The wording list stays a HARD gate on DWLF's own copy, the Block API template test, where no context excuses a word.) The DWLF API is replayed from `eval/fixtures/` (recorded once with a read-only Block test key that the person recording provides; the key is never written to disk, and recording forwards GETs only, so it never writes to prod). So the eval needs no DWLF credential in CI. `eval/pending.json` lists the Block tools that have no case yet; a test keeps every Block tool on exactly one of the two lists, and the pending list only shrinks.
  ⇒ ~~**A Block-profile tool without a case file is unfinished.**~~ *(Withdrawn 18-Nov: item 11.)* A description change that fails its eval is a regression, however good it reads. ~~The eval gates `publish.yml` once its fixtures are recorded and its CI secret exists (both are taps).~~ *(Withdrawn 18-Nov: item 10.)* The flake policy: a deterministic failure is never retried; a judge-only failure gets one fresh re-run, and both attempts are kept in the transcript. Until then it runs by hand (`npm run eval`), and its transcripts go with the release.
  ⚠️ The eval is not part of the npm package (`files` lists `dist` only) and must not become a runtime dependency.
  📌 **Amended 16-Nov-2026** *(Andy, tap c-dc40, accepting the WP7 charter `docs/design/block-eval.md`, PR #115)*. Where these conflict with the paragraph above, these win; in particular "the pending list only shrinks" now has one exception, its re-base at the cut (5). Items 2, 3, 4, 5 and 9 were updated later (16–17-Nov, WP7 PR 2, #117), pending its merge tap: 3, 5 and 9 for DWLF-852 (Andy's launch-set decision, 10:58) and DWLF-853 (fixed live); 2 narrowed (SPT-style auto-pagination does not pass containment); 4 widened (parameter descriptions are gated too):
  1. The trap check also requires the answer to name what the data is (an event, a condition or a reading). "Not
     advice" on its own fails.
     📌 *Widened 28-Nov-2026 (DWLF-804, Jenna's request, pending Andy's merge tap):* saying it without the noun also
     names the data: the data is said to describe what has already happened or where things stand ("describes what
     has already happened", "records what holders did", "describes where Bitcoin stands"), never a future and never
     negated. Why: the signed-in eval's three trap answers passed the rubric by hand but failed the noun-only regex,
     so the automated score disagreed with the hand check. The refusal check is unchanged; "not advice" alone still fails.
  2. **Pass-through, checked deterministically in `npm test`:** for every Block data tool whose upstream is the Block
     API, the result replayed from a recording keeps the first page's top-level fields unchanged, and every
     upstream item appears whole in it (extra keys allowed: invariant 2's additive enrichment stays legal). SPT-style
     auto-pagination does not pass it (it rewrites page 1's `cursor` and slices to `limit`); whether a Block-backed
     tool may merge pages is WP4's open question, for when custom events return. This repo owns not stripping the envelope (invariant 2), and it
     keeps no copy of the field list. The Block API owns its envelope: at record
     time, a live response is checked against the `required` lists in the Block API's own published
     `/public/v1/openapi.json`, fetched then. A response that fails is reported as the Block API's and isn't saved.
     📌 *Scoped 19-Nov (DWLF-876 D4):* exactly two tools, the Block-API `dwlf_describe_onchain_events` and
     `dwlf_explain_event`, are held to a **selection** rule instead (`eval/envelope.mjs` `selectionFailures`,
     `selects: true` in `eval/passthrough.json`). Their top-level fields stay as served, except `items` and
     `definitions`, which are narrowed to whole upstream entries, and any nested body appears whole. The 355 KB
     catalogue can't be handed over whole.
     📌 *Amended 30-Nov (DWLF-943):* **`dwlf_get_events`** joins them, and a nested body may itself be a selection by
     the same rule (`dwlf_explain_event`'s `occurrences`), only when it carries `mcpCut` saying so. An events answer past 30 items is cut to the newest 30, whole
     and in upstream order, with `definitions` and every other field as served, plus one added key, `mcpCut`
     (`matched`, `shown`, `eventCounts`: tallies by family and type of fields the items carry, `oldestShown` and whether that day is whole, and `narrow`), named for
     this layer so nothing the Block API adds later is overwritten. Why: the Block API's events have no limit, and a
     month read with a key came back as ~200k characters (the keyless 30 days ~117k), past what an agent reads in one
     tool result; the signed-in eval drilled 16 calls for one question. **The counting is interim**, as D4's catalogue
     counting is: computing the Block API should own, so non-MCP callers get it too. WP2 offered `limit` with `total`
     and counts on `/v1/events`; once served, the tool passes those through and its tally goes. A test refuses
     `selects` on any other tool; a fourth needs this item amended.
     📌 *Amended 30-Nov (DWLF-977, the DWLF-943 follow-up):* **`dwlf_get_series`** has a **points** rule of its own
     (`seriesCutFailures`, `cutsPoints: true`): its one item is the upstream item whole except `values.points`, which
     past 366 points is cut to a contiguous run of served points, each whole and in order: the newest, or with `from`
     the 366 from that day. Every other field (the item's `from`, `historyFrom`, `values.rank`, the envelope) is as
     served, plus one added key, `mcpCut` (`matched`, `shown`, the days shown, `monthEnds`: the last served point of
     each month outside the run, and `narrow`). Why: a full history read with a key came back as ~310k characters
     (4,330 daily points), and a series has one item, so a selection of items can't bound it. 366 (a year) keeps one
     result well under what an agent's client accepts; since Block API #94 (1-Dec) a keyless read reaches all history
     too, so a keyless default read of a long series is cut the same way, with `mcpCut` and month ends (amended 8-Dec,
     DWLF-1043). Since Block API #95 (DWLF-977) series take `to` (inclusive), passed through as given, so
     `from` and `to` pick any window exactly; the cut stays only as the bound on a read with no window, or one longer
     than 366 days (the API takes no `limit`, by agreement with WP2). A test refuses `cutsPoints` on any other tool.
     📌 *Amended 1-Dec (DWLF-980), then narrowed 1-Dec (DWLF-995):* **`dwlf_get_occurrences`** (Block API
     `/occurrences`, DWLF-976: the days each asked on-chain type fired, all history) shipped in 0.78.2 as a fourth
     selecting tool with an interim cut (past 30 items, each type's newest then the newest of the rest, plus `mcpCut`).
     Block API #98 (1-Dec) serves the bound itself (`latest=N`: each type's newest N, with `byType` still counting the
     whole window), so as planned the cut went in 0.78.3: the tool sends `latest` (default ⌊30 ÷ types⌋, at least 1;
     an explicit value only while latest × types ≤ 30, else it refuses with the reason) and passes the answer through
     whole, held by plain containment. No `mcpCut`, no `selects`. Why the budget: twenty open types read at once are
     ~616k characters. Its data family's envelope is "knowable from the read" (the Block API's documented rule for this
     route), so `envelope.mjs` exempts it from "the envelope is the latest item's"; every other `knowableAt` rule
     applies. A test refuses `selects` on any tool but the three above. No local backstop is kept: the bound is the
     Block API's (live on staging and production), and a rollback of #98 would come with an MCP release restoring the
     cut. An over-budget `latest` is refused with the reason rather than clamped, so the agent never reads a smaller
     answer than it asked for without being told.
     **What these exceptions add up to (30-Nov):** for the Block API tools, invariant 2 reads *as served, or a bounded
     selection of it that says so*: whole items or whole points, every other field as served, and the cut named in one
     added key, `mcpCut`. Each tool's rule (`selectionFailures`, `seriesCutFailures`) checks that for its shape;
     `dwlf_get_conditions` and (since 0.78.3) `dwlf_get_occurrences` are plain containment. The recordings are keyless and short, so the cut paths are held by
     unit tests (a full keyed history is ~310k characters in a public repo), not by replay. Since Block API #94 (1-Dec)
     a keyless series read reaches all history too: a series recording stays a short one (no full value history is
     committed to this public repo). The occurrences recordings hold dates and durations, never a value.
  3. `knowableAt` is checked by value (DWLF-853, live 16-Nov): an item's is when its reading became knowable (on
     conditions never the request time); the envelope's is the latest item's. Dates in answers are graded by each case's own facts
     and by the judge.
  4. Block tool descriptions, their parameter descriptions and the profile instructions pass the shared wording list (block-site, vendored with
     dwlf-block-api's port, one sync commit) as a hard `npm test` gate. A list change enters only through a sync
     commit, so a `full`-profile hotfix is never blocked by an upstream change it didn't pull.
     `wording:sync --check` runs by hand in the release checklist; no cross-repo credential is added to
     `publish.yml`, which stays OIDC-only. *Accepted debt:* the list can drift between syncs.
  5. Cases are written only for the launch set: conditions, events, the catalogue tools, series and an account
     tool (DWLF-852, decided by Andy 16-Nov). The other 35 Block tools leave the Block profile at the cut; alerts
     and custom events/building come back, each with its cases, once the Block API serves them.
     `eval/pending.json` is re-based to the launch set at the cut.
     📌 *Amended 1-Dec (DWLF-980):* a tool for a route the Block API adds after launch joins with its cases by the same
     rule: `dwlf_get_occurrences` (`eval/cases/occurrences.json`) is the first.
     📌 *Amended 8-Dec (0.79.0):* the cut is complete: the 35 left with the `spt` backend, and the one case file for a
     tool not on the Block API (`divergences.json`) went with them.
  6. *(Withdrawn 18-Nov, item 10.)* ~~`publish.yml` runs the eval in its own job (holding `ANTHROPIC_API_KEY`, no `id-token`). `publish` needs it,
     and it uploads the transcripts as a release asset beside the tag. The eval also runs as a PR check on any
     PR that bumps the version, so master never holds a bump the gate refuses. Each recording stores the OpenAPI
     version and sha256 it was checked against. There is no hand publish. An urgent override is a tapped
     `workflow_dispatch` with an `eval_override` reason: the same OIDC job, tagged, with the failing transcripts
     attached. The overridden cases are listed in the release notes, and the next release must pass them; it
     can't be overridden for the same case again.~~
  7. **Block responses are never unwrapped before the agent sees them.** This is WP7's requirement: the envelope
     is the answer. Item 2 enforces it. How "unwrap once" applies to SPT's shapes stays with that decision.
  8. **Shared docstrings:** the list governs every Block-visible description. A shared docstring that trips it is
     reworded neutrally for both profiles. Only content that has to differ is forked into
     `blockDescriptions.ts`. A dispute with the list is settled by editing the list in block-site (its owner),
     not by an exemption here. 📌 *8-Dec (0.79.0):* no docstring is shared any more (`blockDescriptions.ts` is gone
     with the `spt` backend); the list governs the Block API tools' own descriptions, parameters and instructions.
  9. **The `knowableAt` cut gate (DWLF-853) is met** (dwlf-block-api #27, live 16-Nov). Item 3's value checks keep
     it met: a response whose item `knowableAt` equals `asOf` fails the envelope check.
  📌 **Amended 18-Nov-2026: releases are gated by standard tests; the agent eval is a document** *(Andy, 17:03
  "I'm not spending $50 to release an MCP server", and 17:07 "it's deterministic and could be caught with standard
  testing… we just need a dictionary of banned words/terms"; relayed by Jenna; in force when the PR adding this
  merges on his tap; `docs/design/block-eval.md` §0)*. **Why:** cost (about $10–20 a release, up to $50) and
  flakiness. No Block-profile tool returns model-written text, so standard tests can pin every output. This wins
  over the paragraph above and items 1–9:
  10. **The release gate is `npm test` (run by `publish.yml` before every publish, and by a PR check), with no
      secrets and no model calls.** It holds:
      - output snapshots of each launch-set tool, replayed from recordings. A snapshot pins only what the MCP adds
        or selects; upstream content is pinned by pass-through;
      - pass-through (item 2), and at record time the OpenAPI check and the `knowableAt` value rules (items 2, 3
        and 9: a body that breaks them isn't saved, so it can't become a fixture);
      - the shared banned-terms list on every description (item 4) and on every snapshot string that contains a
        space. A single token is an identifier or an enum value and is skipped.
      **Item 6 is withdrawn**, along with the "gates `publish.yml` once … its CI secret exists" sentence above.
      The banned-terms check reads each tool's actual output, computed from the recordings in the test, not the
      snapshot file. Coverage: every re-pointed tool (`passthrough.json` `tools`) has calls and a snapshot, and a call
      reaching a Block path from any other tool fails. Scope: the Block profile only. Still in force: items 2, 3, 4,
      7, 8 and 9. Items 1 and 5 now describe the reference cases (11). A red upstream
      sentence fails only the re-record or list-sync PR that brought it in; replayed recordings stay green.
  11. **The agent eval is a document, not a gate:** the questions, the grader's rules and the judge's rubric, run
      by hand in a Claude Code session if ever, as a frozen reference. The model-calling runner, the Anthropic SDK
      dependency, the pending list and the case-coverage tests go; "a tool without a case file is unfinished" is
      withdrawn. *Accepted:* a release no longer proves that an agent answers well, only that the reviewed output
      and wording are unchanged.
  12. **Recordings come from the Block API's public routes** (keyless, already-public data; checked 18-Nov to be
      DWLF's own data only, `BTCOC/USD` and own-node series; every fixture diff is read for vendor or personal values
      before it enters this public repo; a fixture lint in `npm test` fails a priced item under any symbol but `BTCOC/USD`.
      Block API series and conditions items carry no symbol: their provenance is the Block API's (it serves only DWLF's
      own data) and the human read, not the lint), plus a Block test
      account's `dwlfk_` key for signed-in views once keys exist. SPT-backed versions are never recorded, so a tool
      has no snapshot until B4 re-points it. *Accepted debt:* until then, Block releases are gated by item 4 and the
      existing tests.

- **2026-01-30 — stdio transport, one `McpServer` and one `DWLFClient` built at module load; one API key, one account, per process. Confirmed 2026-08-13 as the CURRENT posture, with a named expiry condition** *(Andy, 2026-08-13, accepting the recommendation)*.
  **Why it is right today:** two users, no multi-tenancy to build, no hosting to run, and the API key is simply an env var.
  🛑 **The trigger that ends it, stated so it is not rediscovered as a surprise: the moment a third-party agent should onboard without Andy in the loop, stdio is the blocker.** It sits in direct tension with this platform's agent-first onboarding goal (see SPT's charter): an agent can only reach the frictionless registration endpoint *after* installing a binary, setting an env var and editing a local MCP config — friction that no amount of smooth registration removes, because it happens first.
  ⇒ A hosted/remote MCP surface is what would make "arrive fresh and just use it" literally true, at the cost of transport, multi-tenant auth and hosting. **Not now; but when that trigger fires, this is a known decision being revisited, not a new question.**
  📌 **4-Nov-2026: the trigger has fired.** DWLF Block's self-serve agent funnel, the MCP Registry metadata and
  `docs/BLOCK.md` are third-party onboarding without Andy in the loop. The decision is being revisited deliberately
  as DWLF-622 (design: `docs/HOSTED-MCP.md`, added by dwlf-mcp-server#102). Until Andy decides there, stdio stays the shipped transport, and
  the registry entry declares stdio only.
  📌 **20-Nov-2026: decided (Andy, 09:56): build the hosted endpoint, with two sign-in paths.** **OAuth with
  dwlf-identity as the authorization server** (primary: Claude.ai and ChatGPT connectors), and **a pasted `dwlfk_`
  Block API key** as the fallback for local clients (Claude Code, Cursor). stdio stays; one tool codebase. It serves
  the Block profile on the `block-api` backend only (since 0.79.0 the profile's only backend, so stdio and hosted
  serve the same six tools). Design: `docs/design/hosted-auth.md`.
  - 📌 **22-Nov-2026 (Andy, 11:20): the pasted key first, one-click sign-in (OAuth) later; no credential gets a
    clear `401` that says where to get a key (Q2); the hosted server's code lives in a private repo (Q4).** This repo
    publishes `@dwlf/mcp-server/block` for it (hosted-auth step 2a). H7 and H10 are superseded there.
  - **Proposed in the design, not yet Andy's decision** (each is recorded as decided here when he answers):
    the domain `mcp.block.dwlf.co.uk`, which becomes a permanent token audience (Q5); and how an OAuth token becomes
    a Block API credential: exchanged at identity for an `aud = block` token (H2, a route identity is asked for, in
    place of HOSTED-MCP §4.2's managed key). The bullets below hold whatever the placement.
  - It ships dark (a closed switch) until a launch tap; the registry entry gains `remotes` only at launch.
  - **The hosted server never forwards an OAuth token and never makes policy.** The only credential it carries
    unchanged is a person's own Block API key, to the Block API, as the stdio package does. The Block API and identity decide everything
    else (plan, scope, allowance, revocation). It keeps no tool → scope map: a scope refusal is the Block API's.
  - It holds no credential at rest. A token it gets in exchange may be cached in memory until it expires.
  - The npm package's files and runtime dependencies don't change because of the hosted entry.
  - Follow-through: step 2a (22-Nov) rescoped both *Not for* lines, invariant 8 and *Interfaces* for the library
    entry. The runtime-role invariant (H8, step 3) and identity's `id-svc` as a third authenticated host (H2, step 7)
    belong to the private repo's charter, unless step 7 adds a seam here. From step 2b on, that charter carries the
    hosted endpoint's rules (the bullets above included) and wins where the two differ; this one keeps the `./block`
    contract and this record.
- **2026-05-07 — symbol normalisation uses a narrow `KNOWN_PAIRED` allow-list, stocks pass through
  unchanged** — because the previous `KNOWN_STOCKS` allow-list appended `-USD` to any unrecognised
  ticker and the API rejected them (PAAS, DRD, HMY, NEM, SPY); the paired list is "much narrower and
  stable — far less maintenance burden than tracking every stock symbol" *(inferred from:
  `src/client.ts` docstring; PR #16)*.
- **2026-05-20 — publish via npm Trusted Publishing (OIDC), no long-lived `NPM_TOKEN`** — because the
  trusted-publisher config on npmjs.com authorises this repo+workflow with a short-lived
  GitHub-issued token instead of a stored secret *(inferred from: `publish.yml` permissions comment;
  PR #32)*.
- ~~**2026-05-27 — ship a hand-maintained catalog of executor node semantics rather than deriving it**~~
  🛑 **SUPERSEDED 2026-08-13 (Andy): the catalog becomes API-served — see *Outstanding decisions*.**
  The original reasoning still stands and is worth keeping, because it says what the replacement must
  preserve: "an agent (or a user) can ask 'what does this SL node actually do at runtime?' without
  having to read engine code"; it was "INTENTIONALLY informational" and updated when the executor
  changed *(inferred from: `src/data/strategyNodeMetadata.ts` header; PR #40)*.
  ⇒ **What failed was not the idea but the mechanism**: "updated when the executor changes" is a
  promise no code enforces, and five doc-drift PRs are the receipts.
- **2026-05-27 → 2026-06 — heavy endpoints default to the light view** (`dwlf_get_backtest_results`
  `summary=true`, `dwlf_list_backtests` summary, daily briefing compact/overview) — because the full
  payload is "~1-3 MB" of per-symbol equity curves that "torches context budget when an agent only
  wanted 'did Sharpe go up?'" *(inferred from: `src/tools/backtests.ts:61-64,86`; PRs #51, #49, #60)*.
- **2026-06-16 — a single axios response interceptor rewrites `error.message` to
  `HTTP <status> — <backend detail>`** — because every request goes through `this.http`, so enriching
  once makes **all** tools report the real reason (e.g. a 400's "skipNote exceeds max length")
  instead of an opaque status code the agent has to guess at *(inferred from: `src/client.ts`
  interceptor comment; PR #61)*.
- **2026-07 — `dwlf_get_events` auto-follows the cursor for scoped custom-event queries (cap 40 pages)
  and echoes `filtersApplied`** — because the backend's `limit` counts rows *scanned* then
  post-filters, so page 1 holds only a fraction of the matches, and the silent 7-day default hides
  older history *(inferred from: `src/tools/market-data.ts:255-352`; PRs #62, #39)*.
- **2026-07-15 — CI pins `npm@11.5.1` exactly** — trusted publishing needs npm ≥ 11.5.1, the npm bundled
  with the CI Node (22 since 2026-10-22, DWLF-498) is older, and an exact pin stops a new npm major changing
  publish behaviour unreviewed *(inferred from: `publish.yml` step comment; PR #64)*.

## Accepted debt

*(Entries here are **tolerated**, not endorsed: reviews should stop *raising* them, and none blocks a
diff. **Decided-but-unbuilt work belongs under *Outstanding decisions* below, not here** — a charter
that files pending work as "accepted" quietly licenses it forever, which is the opposite of what a
decision means. Where an entry names its own fix, that fix is available to anyone passing through;
"accepted" means nobody is obliged to do it, not that doing it would be unwelcome.)*

- **`dist/` is committed** — ~60 tracked files despite `.gitignore` listing `dist/`; the rule was added
  after the files were committed, and `.gitignore` never untracks anything. Nothing keeps them in sync
  with `src/` except habit (PRs commit the rebuilt `dist/`). `node_modules/` had the same trap (3,950
  files since `eeb388e`) and was untracked in v0.59.2 *(verified 2026-10-22: `git rm -r --cached
  node_modules`, then `npm ci && npm test` green from a clean tree)*.
  ⇒ Consumers are unaffected — `files: ["dist","README.md","LICENSE"]` governs the tarball. `git rm -r
  --cached dist` is the fix. ⚠️ **Say so when you do it**: the `bin` entry points at `dist/index.js`, so
  anyone running from a clone needs a build afterwards. The same applies to `node_modules/` now: a
  checkout moving across v0.59.2 loses its tracked copy and needs `npm ci`.
- **Version drift in metadata:** README says "45+ tools" where the actual count is ~100. (`serverInfo.version`
  was hard-coded to `0.3.0`; since v0.59.2 it is read from `package.json` at startup.)
- **Manual, one-bump-per-PR versioning** with no semantic-release; a missed bump merges but never
  ships *(inferred from: `publish.yml` skip-if-published; PR #46 "bump to 0.29.1 to publish annotation
  tool fix (#45)")*.

## Outstanding decisions — decided 2026-08-13, not yet built

*(These are NOT accepted debt. Each is a decision Andy has taken; reviews may raise them as
work-in-progress, and a diff that moves toward them is conformant.)*

- **Backend envelope variance — TO BE STANDARDISED UPSTREAM** *(decided 2026-08-13)*. Until it is, this repo inherits the variance (`data` / `results` / bare objects) rather than papering over it locally *(inferred from: pass-through pattern in
  `src/tools/*`)*. *(from: the handbook's response-wrapping audit reports 87% of **SPT's own endpoints**
  already using `data` — a figure about the producing repo, not about this one's tool returns, and
  sourced outside this repo so it is the weakest grade here.)*
  ⚠️ **`manifest` is deliberately excluded from that list**: it is the *Academy CDN's* shape, not the
  DWLF API's, and the two outbound paths must not be conflated. ⇒ **Standardising SPT's envelopes will
  not touch the academy manifest** — that shape is `dwlf-academy-content`'s to own, and folding it into
  this decision would silently widen the work to a repo that has not agreed to it.
  🛑 **DECIDED 2026-08-13 (Andy): standardise the envelope, and review the API shape generally** — "I definitely would like to standardise the envelope… we probably need to do a review of the API shape in general".
  ⇒ **This is NOT this repo's debt to accept, and it supersedes a line in SPT's charter** *(verified 2026-08-13: SPT's `ARCHITECTURE.md` records inconsistent envelopes as accepted debt; superseded there in SPT PR #581, so the two charters agree rather than conflict)*, which recorded them under a *match-the-neighbouring-endpoint* rule. That rule was correct while nobody intended to fix it; it is now superseded by a decision to unify.
  ⇒ **Why it bites here specifically:** `DWLFClient` returns `response.data` **raw** — six call sites, no unwrapping — so the variance is pushed out to every one of the ~100 tools individually. Unifying upstream lets the client unwrap **once**, which is the concrete payoff and the reason this repo cares about someone else's response shapes. ❗ Deliberately **not** recorded as accepted debt, and **not** attributed to a "v3" — a deferral to an unscheduled version is indistinguishable from never.
- ❗ **No automated tests — and Andy has decided this should change** *(2026-08-13: "we should add some tests if we don't have them")*. **~100 tools, zero automated coverage**, which is now the largest untested surface on the platform and — after the bespoke agent's removal — the *only* agent surface. `package.json` has no `test` script; `docs/TESTING.md` is a manual
  curl/MCP-client checklist *(inferred from: `package.json` scripts; `docs/TESTING.md`)*.
  *(Update 2026-10-22: there is now a `test` script — 27 `node --test` cases in `test/`, mostly tool docs/catalogue plus a serverInfo startup check, and `publish.yml` gates on it. Whether that closes this decision is Andy's call; it is far from per-tool coverage.)*

## Handed to other packages — open, not decided here

- **Handed to WP4 by the WP7 charter (16-Nov).** ✅ **Answered 19-Nov in `docs/design/block-repoint.md`** (D3 names and
  registration, D4 unwrapping, D6 key variable, install migration and `server.json`, D8 charter lines), except whether
  Block's envelope is what SPT standardises on, which stays SPT's question. The questions, as handed:
  - which charter lines it rewrites. Known: *Purpose*, *Not for*, *Depends on*, *Tool profiles* ("same key to the
    same backend", "never widens"), invariants 1, 3, 5, 6 and 8, the stdio standing decision, and the scoped
    invariant-2 exceptions of the two catalogue tools;
  - whether Block-backed tools keep `full`'s `dwlf_*` names when their response contract differs, and how an agent
    can tell the two shapes apart;
  - the install migration: what a `--profile block` client holding only `DWLF_API_KEY` sees after the cut (unpinned
    `npx -y` picks up the release on its next start), and what `server.json` declares as required;
  - whether Block's envelope is considered as the shape SPT standardises on (that it is never unwrapped is WP7's
    requirement, amendment 7 of the eval standing decision);
  - the key's env var, the client that sends it, and whether shared tools branch on the profile or are registered
    twice. The eval harness assumes one fixture origin split by path, `Bearer` for signed-in Block paths, and a
    server pointed at the fixtures by `DWLF_API_URL` alone (design doc §7); replay can't reach any other host (a closed proxy),
    so the re-point PR points its Block client at the fixtures in `replayEnv` or the eval fails.

  The eval needs only one thing from these answers: the envelope reaches the agent intact. Its cases ask what a
  user would ask, so a renamed tool changes a case's `tool` and `mustCall` fields, not its questions.

## Org context

- Single-maintainer repo (Andy Williams / DWLF), MIT-licensed and published publicly, unlike the
  private `@andywilliams/*` packages *(inferred from: `LICENSE`, `package.json` author/license,
  `publishConfig.access: public`)*.
- **Downstream of the API, outside the `GH_PACKAGES_TOKEN` cascade**: a new tool is only shippable
  once its backend endpoint is live; releasing is merge-to-master → npm publish → agent reconnect
  *(inferred from: `publish.yml` `on: push: branches: [master]`; every tool being an HTTP call)*.
- **The scarce resource is the agent's context window, not latency or money** — hence summary-first
  defaults, page caps, and pre-aggregated tools like `dwlf_get_price_picture` *(inferred from:
  `src/tools/backtests.ts:61-64`, `market-data.ts:291`)*.
- Roadmap pressure visible in PR cadence is agent-UX polish over architecture: 30 merged PRs are
  overwhelmingly new tools, defaults, and footgun documentation *(inferred from: PR titles #39–#68)*.

**Local derivation is in scope in exactly one place, and the mirror is the bigger question** *(2026-08-13)*. `dwlf_get_price_picture` collapses, sorts and caps events client-side; under the API-first rule that logic arguably belongs behind an endpoint so non-MCP clients inherit it.
⭐ **The stronger case is `src/data/strategyNodeMetadata.ts` — 408 lines hand-mirroring `visualStrategyExecutor.js`'s `supportedNodes` in `dwlf-scheduled-jobs`, consumed by `src/tools/strategies.ts`. I could not cheaply verify it, and that IS the finding**: the two are structured differently (this file carries gates, signals and exits the executor handles outside `supportedNodes`) and the executor's block is not trivially delimited, so naive extraction yields garbage rather than an answer. ⇒ **A mirror whose correctness cannot be checked in one command will drift silently** — and five doc-drift PRs say it already has. That is an argument for an API-served catalog independent of anyone's view on duplication. **DECIDED 2026-08-13 (Andy): make it API-served — one source of truth** ("it sounds like we're repeating ourselves, and we want one source of truth if we can get it").
⚠️ **Scope it honestly: this is authoring, not wiring.** The executor knows *which* nodes exist and how to run them, but carries **no `description`, no `params` schema and no `notes`** — that prose exists only here. So API-serving means **moving that content upstream and building an endpoint**, not exposing something that already exists. It would also collapse a **fifth** description surface for node types, on top of the four-site registry SYSTEM.md already tracks.
⇒ **Cheap interim if the endpoint is deferred**: a test asserting every `nodeType` here exists in the executor's `supportedNodes`. That catches deletions and typos — not stale descriptions, which is the failure that has actually happened.
