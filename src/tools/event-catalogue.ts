import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { DWLFClient, normalizeSymbol } from '../client.js';
import { PIVOT_FILED_TYPES_TEXT } from '../eventsText.js';

type CatalogueRow = { type?: string; module?: string; label?: string; description?: string; direction?: string; revisionClass?: string };

/**
 * The event-type catalogue and the on-chain point-in-time read (DWLF-1011). Pass-through reads of
 * GET /v2/meta/events and GET /v2/onchain/events/as-of.
 *
 * The catalogue answer is the backend body with `events` narrowed (prefix / module, and descriptions dropped from the
 * unfiltered list, which is otherwise too large for an agent's context) and `count` matching it; `filtersApplied` says
 * what was done and how many types the whole catalogue holds. Every other backend field passes through. Narrowing
 * `events` is an exception to invariant 2, scoped to this tool (ARCHITECTURE.md); it moves to query parameters if SPT
 * gives /v2/meta/events a filter.
 */
export function registerEventCatalogueTools(server: McpServer, client: DWLFClient) {
  server.tool(
    'dwlf_list_event_types',
    'Every event type id DWLF\'s engine writes, from the catalogue (GET /v2/meta/events): `type` (the exact id ' +
      'dwlf_get_events takes in `type` / `types`), `module`, `label`, `direction` and `revisionClass` (whether a row can ' +
      'be revised after it is written; `revisionTaxonomy` explains each class). Filter by `prefix` (e.g. `smc.` for the ' +
      '21 smart money concepts types, `cycle.`, `rsi.divergence.`) or `module`. Each row\'s `description` comes with a ' +
      'filter or `withDescriptions: true` (the whole catalogue with descriptions is large). Type ids are exact: ' +
      'dwlf_get_events refuses wildcards, so take the ids from here. Where a row is FILED is in dwlf_get_events: ' +
      'pivot-filed types (' + PIVOT_FILED_TYPES_TEXT + ') are dated at their pivot candle whatever a description says.' +
      ' On-chain types are in dwlf_describe_onchain_events too, and ' +
      'dwlf_explain_event gives one type in depth.',
    {
      prefix: z
        .string()
        .min(1)
        .optional()
        .describe('Only ids starting with this, e.g. `smc.`, `smc.orderBlock.`, `cycle.`, `adx.`.'),
      module: z.string().min(1).optional().describe('Only types from this catalogue module (as the rows name it).'),
      withDescriptions: z
        .boolean()
        .optional()
        .describe('Include each row\'s description (default: only when `prefix` or `module` narrows the list).'),
    },
    async ({ prefix, module, withDescriptions }) => {
      try {
        const data = await client.get<Record<string, unknown> & { events?: CatalogueRow[] }>('/meta/events');
        if (!data || typeof data !== 'object' || Array.isArray(data) || !Array.isArray(data.events)) {
          // Not the shape this tool reads: say so, never an empty catalogue.
          const shape = Array.isArray(data) ? 'an array' : data && typeof data === 'object' ? `keys ${Object.keys(data).join(', ')}` : typeof data;
          return {
            isError: true,
            content: [{ type: 'text', text: `GET /v2/meta/events answered in a shape this tool does not read (${shape}); no \`events\` list.` }],
          };
        }
        const all = data.events;
        const rows = all.filter((e) => (!prefix || String(e.type ?? '').startsWith(prefix))
          && (!module || e.module === module));
        const describe = withDescriptions ?? Boolean(prefix || module);
        const events = describe ? rows : rows.map(({ description: _description, ...rest }) => rest);
        const body = {
          ...data,
          count: events.length,
          events,
          filtersApplied: {
            ...(prefix ? { prefix } : {}),
            ...(module ? { module } : {}),
            descriptions: describe,
            catalogueCount: all.length,
            ...(rows.length === 0 && (prefix || module)
              ? { hint: 'Nothing matches: check the prefix (ids are case-sensitive, e.g. `smc.orderBlock.`) or call with no filter.' }
              : {}),
          },
        };
        return { content: [{ type: 'text', text: JSON.stringify(body, null, 2) }] };
      } catch (error) {
        return {
          isError: true,
          content: [{ type: 'text', text: `Error fetching the event catalogue: ${error instanceof Error ? error.message : String(error)}` }],
        };
      }
    }
  );

  server.tool(
    'dwlf_get_onchain_events_as_of',
    'On-chain events exactly as DWLF served them at a past time (GET /v2/onchain/events/as-of): the `onchain.*` rows ' +
      'of BTCOC/USD with every later correction or re-run undone, and nothing confirmed or published after `asOf` ' +
      '(each row has `onchain.confirmedAt <= asOf` and `onchain.firstPublishedAt <= asOf`). Use it to check what an ' +
      'agent or a backtest could have known then, with no look-ahead. On-chain only (other families keep no archived ' +
      'revisions). The window is filed dates, at most 400 days, default the 90 days before `asOf`; not paged ' +
      '(`cursor` is always null). `asOf` in the response says which days were answered from the archive. Unscored: ' +
      'never read a missing score as 0. For today\'s rows use dwlf_get_events; for the list of on-chain types, ' +
      'dwlf_describe_onchain_events.',
    {
      asOf: z.string().min(1).describe('The past moment, ISO-8601, e.g. `2027-01-15T00:00:00Z`.'),
      types: z
        .array(z.string().min(1))
        .min(1)
        .optional()
        .describe('Exact `onchain.*` type ids (default every served on-chain type).'),
      fromDate: z.string().optional().describe('Window start, filed date `YYYY-MM-DD` (default 90 days before toDate).'),
      toDate: z.string().optional().describe('Window end, filed date `YYYY-MM-DD` (default the day of `asOf`).'),
      sortOrder: z.enum(['asc', 'desc']).optional().describe('By time (default desc, newest first).'),
      symbol: z
        .string()
        .optional()
        .describe('Default BTCOC/USD, the only symbol with on-chain events.'),
    },
    async ({ asOf, types, fromDate, toDate, sortOrder, symbol }) => {
      try {
        const data = await client.get('/onchain/events/as-of', {
          symbol: normalizeSymbol(symbol ?? 'BTCOC'),
          asOf,
          eventTypes: types?.join(','),
          fromDate,
          toDate,
          sortOrder,
        });
        return { content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] };
      } catch (error) {
        return {
          isError: true,
          content: [{ type: 'text', text: `Error fetching on-chain events as of ${asOf}: ${error instanceof Error ? error.message : String(error)}` }],
        };
      }
    }
  );
}
