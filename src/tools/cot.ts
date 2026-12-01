import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { DWLFClient } from '../client.js';

/** Weeks returned when the caller gives neither `limit` nor a date window: the API alone would send the whole series. */
const DEFAULT_WEEKS = 52;

/**
 * CFTC Commitments of Traders positioning per market (DWLF-1011). Pass-through read of GET /v2/markets/cot.
 * `market` is required here: the API quietly answers SILVER when it is left out. It is a plain string, not an enum: SPT
 * owns the market list (constants/cotMarkets.js) and refuses an unknown one with a 400 naming the valid markets, so a
 * market SPT adds works without a release here; the description's list is a guide.
 */
export function registerCotTools(server: McpServer, client: DWLFClient) {
  server.tool(
    'dwlf_get_cot',
    'CFTC Commitments of Traders (COT) weekly positioning for one futures market (GET /v2/markets/cot): `series` ' +
      '(oldest first, one row per weekly report), `latest`, `asOf` (the latest report date), `count`, and which CFTC report ' +
      'the groups come from (`report`: disaggregated for the metals, tff for BTC; `legacy`; `source`). Markets: SILVER, ' +
      'GOLD, PLATINUM, PALLADIUM, COPPER, BTC at the time of writing (an unknown one is refused with the list; the response\'s ' +
      '`availableMarkets` gives it too). Name the market: gold miners and XAU-USD read GOLD, silver names read ' +
      'SILVER, BTC/USD and BTCOC/USD read BTC. COT is published weekly (Friday, for the Tuesday before), so it lags ' +
      'price by days. Threshold crossings in the series are `cot.*` events (dwlf_get_events; each row has a `cot` block). ' +
      `Gives the newest ${DEFAULT_WEEKS} weeks unless you pass \`limit\` or a \`fromDate\` / \`toDate\` window.`,
    {
      market: z
        .string()
        .min(1)
        .describe('The futures market, e.g. SILVER, GOLD, PLATINUM, PALLADIUM, COPPER or BTC (required: the API alone defaults to SILVER).'),
      limit: z
        .number()
        .int()
        .min(1)
        .max(1000)
        .optional()
        .describe(`The newest N weekly reports (default ${DEFAULT_WEEKS} when no date window is given).`),
      fromDate: z.string().optional().describe('Inclusive start, report date `YYYY-MM-DD`.'),
      toDate: z.string().optional().describe('Inclusive end, report date `YYYY-MM-DD`.'),
    },
    async ({ market, limit, fromDate, toDate }) => {
      try {
        const windowed = Boolean(fromDate || toDate);
        const data = await client.get('/markets/cot', {
          market: market.trim().toUpperCase(),
          limit: limit ?? (windowed ? undefined : DEFAULT_WEEKS),
          fromDate,
          toDate,
        });
        return { content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] };
      } catch (error) {
        return {
          isError: true,
          content: [{ type: 'text', text: `Error fetching COT for ${market}: ${error instanceof Error ? error.message : String(error)}` }],
        };
      }
    }
  );
}
