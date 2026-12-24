# DWLF Block: connect your agent

DWLF Block is Bitcoin conditions, not calls: on-chain cost basis, holders, miners, cycles and dated events. This server's
`block` profile gives your agent the Block API's tools for them. No key is needed:

- **No key:** 6 tools on the public Block API: conditions, events, on-chain series, every time an on-chain event
  happened, the event catalogue and one event explained. Events cover the last 30 days; the free series and the free
  families' occurrences reach back through all history. Items of a paid family come back `locked`.
- **A DWLF Block key (`dwlfk_…`):** set `DWLF_BLOCK_KEY` and the same tools read your plan's view: a
  free account's key adds the free families' events older than 30 days. Keys come from https://block.dwlf.co.uk/account/,
  which says whether accounts are open. Calls made with a key count towards the plan's allowance.
- **A DWLF platform key (`dwlf_sk_…`):** not used by `--profile block`. Custom events and alerts are on the DWLF
  platform, in the default `full` profile ([below](#custom-events-and-alerts-the-dwlf-platform)).
  `--block-backend block-api` is still accepted and changes nothing.

## Claude Code

```bash
claude mcp add dwlf -- npx -y @dwlf/mcp-server@latest --profile block
```

With a Block key: `claude mcp add dwlf -e DWLF_BLOCK_KEY=dwlfk_your_key_here -- npx -y @dwlf/mcp-server@latest --profile block`.

## Claude Desktop (`claude_desktop_config.json`)

```json
{
  "mcpServers": {
    "dwlf": {
      "command": "npx",
      "args": ["-y", "@dwlf/mcp-server@latest", "--profile", "block"]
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
      "args": ["-y", "@dwlf/mcp-server@latest", "--profile", "block"]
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
      "args": ["-y", "@dwlf/mcp-server@latest", "--profile", "block"]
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
  as it is ("MVRV below 1: 11 times since 22 Jan 2015…"). Items are each type's newest `latest`: by default
  30 shared across the types asked (one type: its newest 30; twenty: the newest of each); a count above `latest` means
  older ones are read with `from` / `to`. A type of a paid family is not read: `byType` names the plan.
- `dwlf_describe_onchain_events` (`family`, `search` or `eventType`): find an event type or series; with no
  parameters, each family's counts.
- `dwlf_explain_event` (`eventType`, `from`, `to`): one event type in full, with its occurrences.

Without a key, events cover the last 30 days, and the free series (`price-close` included) and the free families'
occurrences all history. Items from a paid family come back `locked`, with the plan that reads them.

## Custom events and alerts: the DWLF platform

`--block-backend spt`, the platform-backed `block` set kept for one release after 0.78.0, was removed in 0.79.0. A
config that still names it starts on the Block API, with a warning. With a DWLF platform key (`dwlf_sk_…`), the same
tools are in the default `full` profile, beside the platform's other tools. The DWLF platform (not DWLF Block) is in
private beta: its accounts are invite-only, and `dwlf_register_agent` (`POST /v2/agent/register`) answers 403 while sign-up is closed.

```bash
claude mcp add dwlf -e DWLF_API_KEY=dwlf_sk_your_key_here -- npx -y @dwlf/mcp-server@latest
```

Prompts that need it: "Alert me when price crosses the short-term-holder realised price." and "Make a custom event:
price below the short-term-holder realised price AND inside a weekly cycle-low window. When did it last happen?"

## Reading the answers

The exact tool list is `BLOCK_API_TOOLS` in `src/profiles.ts`. Tests fail if a Block tool's description, or the
instructions, name a tool the profile doesn't offer.

**Read the answers as conditions.** Nothing here is a recommendation to buy, sell or hold, and nothing is scored as
a predictor. Each item carries `knowableAt`, the moment it became knowable.
