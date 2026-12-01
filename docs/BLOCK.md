# DWLF Block: connect your agent

DWLF Block is Bitcoin conditions, not calls: on-chain cost basis, regime, cycle timing and events. This server's
`block` profile gives your agent the Block API's tools for them. Custom events and alerts are on the DWLF platform
backend, for one more release ([below](#on-the-dwlf-platform-rollback-one-release)).

**Since 0.78.0 (30 Nov 2026) `--profile block` reads the Block API by default.** No key is needed:

- **No key:** 6 tools on the public Block API: conditions, events, on-chain series, every time an on-chain event
  happened, the event catalogue and one event explained. Events cover the last 30 days; the free series and the
  occurrences reach back through all history.
- **A DWLF Block key (`dwlfk_…`):** set `DWLF_BLOCK_KEY` and the same tools read your plan's view. Block accounts
  aren't open yet; once they are, a free account's key from https://block.dwlf.co.uk/account/ reads the full history.
- **A DWLF platform key (`dwlf_sk_…`), for one more release:** add `--block-backend spt` to the args for the previous
  39 tools on the DWLF platform ([below](#on-the-dwlf-platform-rollback-one-release)). It is the rollback and goes in
  the next minor release. `--block-backend block-api` is still accepted and changes nothing.

## Claude Code

```bash
claude mcp add dwlf -- npx -y @dwlf/mcp-server --profile block
```

With a Block key: `claude mcp add dwlf -e DWLF_BLOCK_KEY=dwlfk_your_key_here -- npx -y @dwlf/mcp-server --profile block`.

## Claude Desktop (`claude_desktop_config.json`)

```json
{
  "mcpServers": {
    "dwlf": {
      "command": "npx",
      "args": ["-y", "@dwlf/mcp-server", "--profile", "block"]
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
      "args": ["-y", "@dwlf/mcp-server", "--profile", "block"]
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
      "args": ["-y", "@dwlf/mcp-server", "--profile", "block"]
    }
  }
}
```

With a Block key, add `"env": { "DWLF_BLOCK_KEY": "dwlfk_your_key_here" }` next to `args`.

## Four prompts to try

1. "What are Bitcoin's on-chain conditions today?"
2. "What happened on-chain this month?"
3. "How many times has MVRV gone below 1 since 2015, and how long did each one last?"
4. "Build me a page charting the short-term-holder cost basis against price, with this month's events marked."

## The six tools

Six tools, each answering with the Block envelope (a `summary`, items with `why`, `chartUrl` and `knowableAt`):
- `dwlf_get_conditions` (no parameters): where Bitcoin stands now, one reading per condition.
- `dwlf_get_events` (`types` up to 20 ids, `from`, `to`): what happened and when. At most the newest 30 events, each whole; past that, `mcpCut` says how many there were and counts them all by family and type.
- `dwlf_get_series` (`id`, `from`, `to`): one measure over time. At most 366 daily points, each as served: the newest (up to `to`), or the 366 from `from`; past that, `mcpCut` gives how many there were and the last point of every other month.
- `dwlf_get_occurrences` (`types`: 1 to 20 `onchain.*` ids, `from`, `to`, `latest`): every time each type happened,
  over all history, with how many days later its opposite followed. `byType` gives each type's count and a line to give
  as it is ("MVRV below 1 (deep value): 10 times since 22 Jan 2015…"). Items are each type's newest `latest`: by default
  30 shared across the types asked (one type: its newest 30; twenty: the newest of each); a count above `latest` means
  older ones are read with `from` / `to`. A type of a paid family is not read: `byType` names the plan.
- `dwlf_describe_onchain_events` (`family`, `search` or `eventType`): find an event type or series; with no
  parameters, each family's counts.
- `dwlf_explain_event` (`eventType`, `from`, `to`): one event type in full, with its occurrences.

Without a key, events cover the last 30 days, `price-close` the last 365, and the free series and the occurrences
all history. Items from a paid family come back `locked`, with the plan that reads them.

## On the DWLF platform (rollback, one release)

With a DWLF platform key (`dwlf_sk_…`), `--block-backend spt` gives the previous 39 tools. DWLF is in private beta:
accounts are invite-only, and `dwlf_register_agent` (`POST /v2/agent/register`) answers 403 while sign-up is closed.
This backend goes in the next minor release.

```bash
claude mcp add dwlf -e DWLF_API_KEY=dwlf_sk_your_key_here -- npx -y @dwlf/mcp-server --profile block --block-backend spt
```

Prompts that need it: "Alert me when price crosses the short-term-holder realised price." and "Make a custom event:
price below the short-term-holder realised price AND inside a weekly cycle-low window. When did it last happen?"

### What it includes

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

### What your plan reads (on the platform)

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

The exact list is `BLOCK_TOOLS` in `src/profiles.ts` (the six Block API tools: `BLOCK_API_TOOLS`). Tests fail if any of them stops existing, or if a Block tool's description points to a tool the profile hides.

**Read the answers as conditions.** Nothing here is a recommendation to buy, sell or hold, and nothing is scored as
a predictor. Each on-chain reading carries `confirmedAt`, the moment it became knowable.
