# DWLF Block: connect your agent

DWLF Block is Bitcoin conditions, not calls: on-chain cost basis, regime, cycle timing and events you can combine
into your own custom events and alert on. This server's `block` profile gives your agent just the tools for that.

**Two backends, two ways in (status 23 Nov 2026):**
- **No key (works today):** add `--block-backend block-api` to the args and leave out `env`, e.g.
  `claude mcp add dwlf -- npx -y @dwlf/mcp-server --profile block --block-backend block-api`. You get 5 tools on the
  public Block API: conditions, events, on-chain series, the event catalogue and one event explained, recent history
  only. Block accounts aren't open yet; once they are, a free account's key from https://block.dwlf.co.uk/account/
  (`DWLF_BLOCK_KEY`) reads the full history.
- **A DWLF platform key (`dwlf_sk_…`):** the examples below, with 39 tools. DWLF is in private beta: accounts
  are invite-only, and `dwlf_register_agent` (`POST /v2/agent/register`) answers 403 while sign-up is closed.
  Replace `dwlf_sk_your_key_here` below.

## Claude Code

```bash
claude mcp add dwlf -e DWLF_API_KEY=dwlf_sk_your_key_here -- npx -y @dwlf/mcp-server --profile block
```

## Claude Desktop (`claude_desktop_config.json`)

```json
{
  "mcpServers": {
    "dwlf": {
      "command": "npx",
      "args": ["-y", "@dwlf/mcp-server", "--profile", "block"],
      "env": { "DWLF_API_KEY": "dwlf_sk_your_key_here" }
    }
  }
}
```

## Cursor (`~/.cursor/mcp.json`)

```json
{
  "mcpServers": {
    "dwlf": {
      "command": "npx",
      "args": ["-y", "@dwlf/mcp-server", "--profile", "block"],
      "env": { "DWLF_API_KEY": "dwlf_sk_your_key_here" }
    }
  }
}
```

## VS Code (`.vscode/mcp.json`)

```json
{
  "servers": {
    "dwlf": {
      "type": "stdio",
      "command": "npx",
      "args": ["-y", "@dwlf/mcp-server", "--profile", "block"],
      "env": { "DWLF_API_KEY": "dwlf_sk_your_key_here" }
    }
  }
}
```

## Three prompts to try

1. "What are Bitcoin's on-chain conditions today?"
2. "Alert me when price crosses the short-term-holder realised price."
3. "Make a custom event: price below the short-term-holder realised price AND inside a weekly cycle-low window. When did it last happen?"

## On the `block-api` backend (keyless)

Five tools, each answering with the Block envelope (a `summary`, items with `why`, `chartUrl` and `knowableAt`):
- `dwlf_get_conditions` (no parameters): where Bitcoin stands now, one reading per condition.
- `dwlf_get_events` (`types` up to 20 ids, `from`, `to`): what happened and when. At most the newest 30 events, each whole; past that, `mcpCut` says how many there were and counts them all by family and type.
- `dwlf_get_series` (`id`, `from`): one measure over time.
- `dwlf_describe_onchain_events` (`family`, `search` or `eventType`): find an event type or series; with no
  parameters, each family's counts.
- `dwlf_explain_event` (`eventType`, `from`, `to`): one event type in full, with its occurrences.

Without a key each reads recent history only. Items from a paid family come back `locked`, with the plan that reads them.

## What the `block` profile includes (DWLF platform key)

- **Conditions:** `dwlf_get_conditions` (one call: regime, cost-basis ladder, cycle windows, recent events,
  provenance), `dwlf_describe_onchain_events` (what each `onchain.*` event means, read live from the API's public
  explain routes, with this package's copy as the offline fallback; no key needed), `dwlf_explain_event` (one type in full from the API: method, revision class and why, measured
  history, and its occurrences: one day, what changed since a date, or the latest five), `dwlf_get_events`, `dwlf_get_regime`, `dwlf_get_stage`, `dwlf_get_cycle_windows`,
  `dwlf_get_cycle_setups`, `dwlf_get_divergences` (the divergence scan: RSI/DSS divergences at confirmed cycle pivots, with
  optional confluence layers and daily/weekly; the API gates it as the cycles family), `dwlf_get_support_resistance`, `dwlf_get_quote`,
  `dwlf_get_price_picture`, `dwlf_get_market_data` (raw candles only where the key is licensed for them).
- **Technical analysis (BTCOC/USD and the rest):** `dwlf_get_trendlines` (the engine's trend lines, daily; weekly lines
  for BTCOC/USD are not stored yet), `dwlf_get_indicators` (daily SMA/EMA 10–200 values), `dwlf_get_ranges` (where
  price sits in its range, from cycle pivots). The TA events themselves come through `dwlf_get_events`.
- **Build:** custom events (create, which also compiles; activate; evaluate; read their fires), with `dwlf_describe_strategy_nodes`
  for the condition-node catalogue.
- **Not in Block** (Andy, 12-Nov-2026, DWLF-835): strategy signals, strategies and backtests, with their signal/entry/exit
  vocabulary. They stay in the `full` profile, and Block revisits them with the builder in v1.1.
- **Alerts:** subscriptions (`dwlf_create_subscription` and friends).
- **Learning and account:** the academy, `dwlf_get_quotas`, `dwlf_register_agent`.

`dwlf_get_intelligence` is not in the profile: it is a DWLF retail read, and the API refuses it to a Block account's
key (403 `NOT_ON_BLOCK`). For Bitcoin, `dwlf_get_conditions` carries the same picture.

## What your plan reads

What a plan reads in full is its families: `GET https://api.dwlf.co.uk/v2/public/block/pricing` lists them (`families`,
and each plan's `families`) and is the source of truth. Below the plan:

- an event row comes back locked: `{ eventType, date, …, locked: true, lockedFamily, requiredPlan, upgradeUrl, pricingUrl }` (what
  fired and when; no price, levels, values or meaning);
- a conditions section (`regime.daily`, `regime.weekly`, `regime.stage`, `cycleWindows`) is `{ locked: true, … }`;
- a state read of that family (stage, regime, cycle windows, levels, COT) is `403 PLAN_REQUIRED`; the tool's error ends
  `[PLAN_REQUIRED; family=…; requiredPlan=…; upgradeUrl=…; pricingUrl=…]`;
- an alert on that family is refused.

Your assistant is told to say what is locked and which plan unlocks it, to give you `upgradeUrl` (the plans page;
`pricingUrl` is the price list for programs), and never to guess a locked value. The profile
hides tools; the API decides what a plan reads.

The exact list is `BLOCK_TOOLS` in `src/profiles.ts`. Tests fail if any of them stops existing, or if a Block tool's description points to a tool the profile hides.

**Read the answers as conditions.** Nothing here is a recommendation to buy, sell or hold, and nothing is scored as
a predictor. Each on-chain reading carries `confirmedAt`, the moment it became knowable.
