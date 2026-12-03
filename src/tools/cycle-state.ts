import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { DWLFClient, normalizeSymbol } from '../client.js';

const errorText = (what: string, error: unknown) => ({
  isError: true,
  content: [{ type: 'text' as const, text: `Error fetching ${what}: ${error instanceof Error ? error.message : String(error)}` }],
});

/**
 * The cycle engine's live state and the watchlist's compound setups (DWLF-1011). Pass-through reads of
 * GET /v2/cycles/state and GET /v2/cycles/setups; this module computes nothing. The window itself is
 * dwlf_get_cycle_windows (the stored window the chart draws, DWLF-1015).
 */
export function registerCycleStateTools(server: McpServer, client: DWLFClient) {
  server.tool(
    'dwlf_get_cycle_state',
    'The cycle ENGINE\'s live state for one symbol and timeframe, per side (GET /v2/cycles/state): what the engine is ' +
      'tracking now, not the record. The record is the published `cycle.{low,high}.confirmed` events (dwlf_get_events), ' +
      'and THE timing window is `dwlf_get_cycle_windows`: the stored window the chart draws. Read the window there, not ' +
      'here. Read each side\'s `source`: `window-store` (weekly and daily) = its `quantiles` and `window` mirror that ' +
      'stored window, in bars (trading candles on daily); `engineQuantiles` beside them is the engine\'s own gap buffer, ' +
      'which can differ from the chart by weeks, so never quote it as the window. `state-row` (hourly) = `quantiles` ARE ' +
      'that engine buffer. `windowUnavailable` on a daily side = its window read failed (unknown, not absent).\n\n' +
      'Use it for "is a low forming right now?": `low.live` / `high.live` is the pivot the engine is tracking. It can ' +
      'change or be withdrawn on the next run and NEVER counts as a confirmation. Its `status`: `provisional` | ' +
      '`developing` (in flight), or engine-confirmed but not (yet, or ever) in the record: `provisional-live` on daily ' +
      '(say "provisional (live)"), `confirmed` on weekly; `engineConfirmed: true` marks both. `live` null = nothing in ' +
      'flight, unless `liveUnavailable` says why (symbol-inactive, row-stale, record-check-failed). An in-flight `price` ' +
      'is null with `priceWithheld: true` for a key that may not receive raw prices. Daily also gives `lowPending` / ' +
      '`highPending` and `pendingBetween` (the record\'s two newest daily pivots are the same side, so the other side\'s ' +
      'pivot between them is pending). A side is null when the engine holds nothing for it (no cycle data yet; not a failure).',
    {
      symbol: z
        .string()
        .min(1)
        .describe('Trading symbol — accepts BTC, BTC/USD, BTC-USD, BTCUSD, XAU-USD, or tickers like AAPL'),
      timeframe: z
        .enum(['1d', '1w', '1h'])
        .describe('Cycle timeframe: 1d (daily), 1w (weekly) or 1h (hourly, only symbols with hourly data).'),
      side: z
        .enum(['low', 'high'])
        .optional()
        .describe('Omit for both sides.'),
    },
    async ({ symbol, timeframe, side }) => {
      try {
        const data = await client.get('/cycles/state', { symbol: normalizeSymbol(symbol), timeframe, side });
        return { content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] };
      } catch (error) {
        return errorText(`cycle state for ${symbol}`, error);
      }
    }
  );

  server.tool(
    'dwlf_get_watchlist_setups',
    'The compound cycle trigger across YOUR WATCHLIST (GET /v2/cycles/setups): symbols whose stored WEEKLY window for ' +
      'a side has opened AND that printed a DAILY `cycle.{side}.confirmed` within the last `recencyBars` daily bars. ' +
      'The API names the two lists `buy` (weekly low window open + daily low confirmed) and `sell` (weekly high window ' +
      'open + daily high confirmed); read them as cycle conditions, not orders. Each row: `weeklyWindowStage` ' +
      '(early | mid | late | missed), `weeklyWindowRulerPivotTime`, `weeklyWindowRulerAgrees` (the engine\'s last ' +
      'weekly pivot is the window\'s ruler), `dailyConfirmedPivotTime`, `dailyConfirmedPrice`, ' +
      '`dailyConfirmedTotalScore`. `meta.suppressed` counts the open-window rows left out, by reason. ' +
      'Watchlist only: for the whole universe, ranked, with awaiting-confirmation and window-open stages too, use ' +
      '`dwlf_get_cycle_setups`; for one symbol\'s window dates, `dwlf_get_cycle_windows`.',
    {
      recencyBars: z
        .union([z.literal(1), z.literal(3), z.literal(5)])
        .optional()
        .describe('How fresh the daily confirmation must be, in daily bars: 1, 3 (default) or 5.'),
    },
    async ({ recencyBars }) => {
      try {
        const data = await client.get('/cycles/setups', recencyBars ? { recencyBars: String(recencyBars) } : undefined);
        return { content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] };
      } catch (error) {
        return errorText('watchlist cycle setups', error);
      }
    }
  );
}
