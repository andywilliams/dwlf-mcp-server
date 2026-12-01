import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { DWLFClient, normalizeSymbol } from '../client.js';

const errorText = (what: string, error: unknown) => ({
  isError: true,
  content: [{ type: 'text' as const, text: `Error fetching ${what}: ${error instanceof Error ? error.message : String(error)}` }],
});

/**
 * Price structure reads (DWLF-1011): swing points and Fibonacci legs. Pass-through reads of
 * GET /v2/swings[/weekly]/{symbol} and GET /v2/fib-levels[/system]/{symbol}; this module computes nothing.
 */
export function registerStructureTools(server: McpServer, client: DWLFClient) {
  server.tool(
    'dwlf_get_swings',
    'Swing points for one symbol: the dates of its swing highs and lows (GET /v2/swings/{symbol}, weekly from ' +
      'GET /v2/swings/weekly/{symbol}), newest first, about the last 2000 days. Each row is a date with `type` ' +
      '`high` or `low` (and the stored row\'s fields); there are NO prices here. For swings with their price, and the ' +
      'higher-high / lower-low sequence, read the swing events with dwlf_get_events (`types: ["swing_high_formed", ' +
      '"swing_low_formed", "higher_high", "lower_high", "higher_low", "lower_low"]`, a wide `fromDate`: they are filed ' +
      'under the pivot candle) or dwlf_get_price_picture. Swings are not cycle pivots: for those, cycle.* events and ' +
      'dwlf_get_cycle_windows.',
    {
      symbol: z
        .string()
        .min(1)
        .describe('Trading symbol — accepts BTC, BTC/USD, BTC-USD, BTCUSD, XAU-USD, or tickers like AAPL'),
      timeframe: z
        .enum(['daily', 'weekly', 'hourly'])
        .optional()
        .describe('daily (default), weekly, or hourly (only symbols with hourly data).'),
      type: z
        .enum(['high', 'low'])
        .optional()
        .describe('Only swing highs, or only swing lows. Omit for both.'),
    },
    async ({ symbol, timeframe, type }) => {
      try {
        const sym = encodeURIComponent(normalizeSymbol(symbol));
        const data = timeframe === 'weekly'
          ? await client.get(`/swings/weekly/${sym}`, { type })
          : await client.get(`/swings/${sym}`, { timeframe, type });
        return { content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] };
      } catch (error) {
        return errorText(`swings for ${symbol}`, error);
      }
    }
  );

  server.tool(
    'dwlf_get_fib_levels',
    'Fibonacci levels for one symbol. `source: "system"` (default, GET /v2/fib-levels/system/{symbol}) is DWLF\'s ' +
      'nightly cycle fib: `legs`, each drawn between two confirmed cycle pivots, weekly first, with `timeframe`, ' +
      '`direction`, `status`, `start` / `end` ({ date, price }), `knownDate` (when the leg became knowable) and ' +
      '`levels` ({ id, kind, ratio, label, price }, plus `upper` / `lower` for the golden pocket); the row\'s `date` and ' +
      '`close` are the last daily candle it was drawn on. `null` = no current leg (or no cycle fib for the symbol). ' +
      'Price reactions at those levels are `cycleFib.*` events (dwlf_get_events; each row has a `cycleFib` block). ' +
      '`source: "mine"` (GET /v2/fib-levels/{symbol}) is the fib levels this account saved for the symbol, an empty ' +
      'list when there are none.',
    {
      symbol: z
        .string()
        .min(1)
        .describe('Trading symbol — accepts BTC, BTC/USD, BTC-USD, BTCUSD, XAU-USD, or tickers like AAPL'),
      source: z
        .enum(['system', 'mine'])
        .optional()
        .describe('`system` (default): DWLF\'s cycle fib legs. `mine`: the levels this account saved.'),
    },
    async ({ symbol, source }) => {
      try {
        const sym = encodeURIComponent(normalizeSymbol(symbol));
        const data = await client.get(source === 'mine' ? `/fib-levels/${sym}` : `/fib-levels/system/${sym}`);
        return { content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] };
      } catch (error) {
        return errorText(`fib levels for ${symbol}`, error);
      }
    }
  );
}
