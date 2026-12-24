import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { DWLFClient, normalizeSymbol } from '../client.js';
import { SMC_EVENTS_TEXT, EVENT_IDS_SOURCE_TEXT, PIVOT_FILED_TYPES_TEXT } from '../eventsText.js';

const DEFAULT_CANDLE_LIMIT = 50;
/** GET /v2/smc's cap on symbols per call (SPT smcHandler MAX_SYMBOLS); the API answers 400 above it. */
const MAX_SMC_SYMBOLS = 10;

export function registerMarketDataTools(
  server: McpServer,
  client: DWLFClient
) {
  // 1. Get OHLCV candle data
  server.tool(
    'dwlf_get_market_data',
    'Get OHLCV candle data (open, high, low, close, volume) for a trading symbol at a chosen timeframe. ' +
      'Reach for this when you need ACTUAL BARS — sweeps, ranges, exact intraday highs/lows, ' +
      '"did price touch $X on date D", the close on a specific bar. `dwlf_get_price_picture` / `dwlf_get_events` are ' +
      'something else: dated records of what happened (pivots, crosses, trend-line breaks), each with the price on its date; ' +
      'they describe structure, cycles and breaks, not candles. ' +
      'Timeframes: `daily`, `weekly`, `hourly` (hourly is available only for symbols that have 1h data). ' +
      'Gated to the owner account; other API keys get a 403 with a pivot-based fallback hint.',
    {
      symbol: z
        .string()
        .describe('Trading symbol — accepts BTC, BTC/USD, BTC-USD, BTCUSD, or stock tickers like AAPL, TSLA'),
      timeframe: z
        .enum(['daily', 'weekly', 'hourly'])
        .optional()
        .describe('Candle timeframe (default: daily). Hourly is available only for symbols with 1h data.'),
      limit: z
        .number()
        .optional()
        .describe(`Number of most-recent candles to fetch (default: ${DEFAULT_CANDLE_LIMIT}; the API caps it per timeframe)`),
    },
    async ({ symbol, timeframe, limit }) => {
      try {
        const sym = normalizeSymbol(symbol);
        const data = await client.get(`/market-data/${sym}`, {
          timeframe,
          // Omitted, the API applies its own default of thousands of bars; send the documented one.
          limit: limit ?? DEFAULT_CANDLE_LIMIT,
        });
        return {
          content: [{ type: 'text', text: JSON.stringify(data, null, 2) }],
        };
      } catch (error) {
        return {
          content: [
            {
              type: 'text',
              text: `Error fetching market data for ${symbol}: ${error instanceof Error ? error.message : String(error)}`,
            },
          ],
          isError: true,
        };
      }
    }
  );

  // 1b. Get last-price quote(s) — the lightweight alternative to candles.
  //
  // Unlike dwlf_get_market_data (raw OHLCV, owner-account only — 403 for other API keys), this
  // returns ONLY the latest close + date and works for API-key callers on ANY
  // tracked symbol — including ones off your watchlist. Use it to mark a
  // position/skip to current price, or price a symbol the briefing doesn't
  // cover, without raw candles or a full briefing call.
  server.tool(
    'dwlf_get_quote',
    'Get the latest price (close + date) for one or more symbols. Lightweight and API-key-accessible — ' +
      'works for ANY tracked symbol, including off-watchlist ones the daily briefing does not cover. ' +
      'Gives ONLY the current level (no OHLCV, no history) — for bar data use dwlf_get_market_data (owner-account only) ' +
      'or dwlf_get_price_picture for a pivot narrative. Ideal for marking a trade/skip to current price or pricing ' +
      'an arbitrary symbol. Unknown symbols come back with found:false (not an error).',
    {
      symbols: z
        .array(z.string())
        .optional()
        .describe('Symbols to quote, e.g. ["CAT","BTC-USD"]. Accepts BTC / BTC-USD / BTC/USD / stock-ticker shapes. Max 50.'),
      symbol: z.string().optional().describe('Single-symbol shorthand. Use `symbols` for multiple.'),
    },
    async ({ symbols, symbol }) => {
      try {
        const list = (symbols && symbols.length ? symbols : (symbol ? [symbol] : []))
          .map(normalizeSymbol);
        if (!list.length) {
          return {
            content: [{ type: 'text', text: 'Error: provide `symbols` (array) or `symbol` (string).' }],
            isError: true,
          };
        }
        const data = await client.get('/quotes', { symbols: list.join(',') });
        return {
          content: [{ type: 'text', text: JSON.stringify(data, null, 2) }],
        };
      } catch (error) {
        return {
          content: [{ type: 'text', text: `Error: ${error instanceof Error ? error.message : String(error)}` }],
          isError: true,
        };
      }
    }
  );

  // 2. List all symbols
  server.tool(
    'dwlf_list_symbols',
    'List all available trading symbols with metadata. Use this to discover what symbols are available on DWLF. ' +
      'Each symbol carries a `sector` (with `subSector` and `assetClass`) from a finer classification than the ' +
      'sector ratings in dwlf_get_daily_briefing\'s `crossAsset.sectorSentiment`, so it is not a rating key: to match ' +
      'a symbol to its rating, read that symbol\'s `sector` in the briefing\'s view:"summary" (the overview line omits it).',
    {},
    async () => {
      try {
        const data = await client.get('/market-data/symbols');
        return {
          content: [{ type: 'text', text: JSON.stringify(data, null, 2) }],
        };
      } catch (error) {
        return {
          content: [
            {
              type: 'text',
              text: `Error fetching symbols: ${error instanceof Error ? error.message : String(error)}`,
            },
          ],
          isError: true,
        };
      }
    }
  );

  // 3. Get support/resistance levels
  server.tool(
    'dwlf_get_support_resistance',
    'Get the current key levels (support and resistance) for a trading symbol, from daily candles, recomputed nightly. ' +
      'Each level is a zone (`zone.lower`/`zone.upper`, ATR-wide) built from confirmed cycle pivots (daily and weekly) and the previous week, month and year high/low and year open; ' +
      'round numbers only add confluence. `sources` lists what built it, `score`/`scoreParts` rank it (touches × reaction × recency × timeframe × confluence), ' +
      '`distanceAtr` is how far it sits from the close, and `id` is stable across nights. Up to 5 per side, nearest first. ' +
      'Interactions with these levels are daily events: dwlf_get_events with type `keyLevel.<kind>` (formed, approached, tested, rejected, broken, retested, flipped, reclaimed, expired), each with a `keyLevel` block (levelId, kind, direction, role, levelPrice, zone edges).',
    {
      symbol: z
        .string()
        .describe('Trading symbol — accepts BTC, BTC/USD, BTC-USD, BTCUSD, or stock tickers like AAPL, TSLA'),
    },
    async ({ symbol }) => {
      try {
        const sym = normalizeSymbol(symbol);
        const data = await client.get(`/support-resistance/${sym}`);
        return {
          content: [{ type: 'text', text: JSON.stringify(data, null, 2) }],
        };
      } catch (error) {
        return {
          content: [
            {
              type: 'text',
              text: `Error fetching support/resistance for ${symbol}: ${error instanceof Error ? error.message : String(error)}`,
            },
          ],
          isError: true,
        };
      }
    }
  );

  // 3b. The SMC table for several symbols in one call (DWLF-1058)
  server.tool(
    'dwlf_get_smc_table',
    `The smart money concepts (SMC) table for up to ${MAX_SMC_SYMBOLS} symbols in ONE call, from each one's closed daily bars: ` +
      '`premiumDiscount` (the dealing range: `state` premium | discount | equilibrium, `pct` 0 at the low and 1 at the ' +
      'high, `high`, `low`, `equilibrium`; the same shape as dwlf_get_daily_briefing\'s), and the nearest live ' +
      '`orderBlocks` (active or tested), `fairValueGaps` (open or partial) and resting `liquidity` pools, each as ' +
      '`{ at, above, below }`: `at` holds the zones the close sits inside, `above` / `below` the nearest two each side, ' +
      'with `distancePct`. Also `trend`, `trendStatus`, `strongWeak`, `close` and `lastClose` (the date of that close). ' +
      'Use it instead of one dwlf_get_intelligence call per symbol whenever you need SMC levels for a watchlist ' +
      '(e.g. a morning structure table). For one symbol\'s whole picture (regime, stage, swing ' +
      'ladder, key levels), use dwlf_get_intelligence; dwlf_get_support_resistance\'s levels are a different read (cycle ' +
      'pivots and period highs/lows). How these zones formed, were tested and filled over time are the `smc.*` events ' +
      'in dwlf_get_events. ' +
      'SHAPE: `{ timeframe: "1d", rulesVersion, symbols: { SYMBOL: table }, unavailable: [{ symbol, reason }], ' +
      'freshness, note }`. A symbol it could not read (e.g. too little history) is listed in `unavailable`; an unknown ' +
      'one fails the call (404 UNKNOWN_SYMBOL), or is named in `_meta.unknownSymbols` when others are known. Quote ' +
      '`freshness` / `lastClose` as the date of the read. Each symbol costs one compute unit (at least 2 a call). The ' +
      'Levels family: on a plan without it, a list naming BTCOC/USD is refused whole (403 PLAN_REQUIRED), so on such a ' +
      'plan leave BTCOC out. Zones as they stand, not a call: never turn them into buy, sell or hold recommendations.',
    {
      symbols: z
        .array(z.string().min(1))
        .min(1)
        .max(MAX_SMC_SYMBOLS)
        .describe(`1 to ${MAX_SMC_SYMBOLS} symbols, e.g. ["EUR-USD", "XAU-USD", "SPY"]; each accepts BTC, BTC/USD, BTC-USD, BTCUSD or a ticker; one string per symbol`),
    },
    async ({ symbols }) => {
      // One string per symbol, but an agent may pass a watchlist as one comma-joined string: split it, so each symbol is
      // normalised and the cap counts symbols, not strings. A blank entry is a mistake (an unfilled value): say so.
      const parts = symbols.flatMap((s) => s.split(',')).map((s) => s.trim());
      const list = [...new Set(parts.filter(Boolean).map((s) => normalizeSymbol(s)))];
      if (parts.some((s) => !s) || list.length > MAX_SMC_SYMBOLS) {
        return {
          isError: true,
          content: [{ type: 'text', text: `Usage: give 1 to ${MAX_SMC_SYMBOLS} symbols, none blank, e.g. ["EUR-USD", "XAU-USD"] (${list.length} given).` }],
        };
      }
      try {
        const data = await client.get('/smc', { symbols: list.join(',') });
        return {
          content: [{ type: 'text', text: JSON.stringify(data, null, 2) }],
        };
      } catch (error) {
        return {
          content: [
            {
              type: 'text',
              text: `Error fetching the SMC table for ${list.join(', ')}: ${error instanceof Error ? error.message : String(error)}`,
            },
          ],
          isError: true,
        };
      }
    }
  );

  // 3c. Families of related assets and their pairs (DWLF-367)
  server.tool(
    'dwlf_get_families',
    'Families of related assets (Silver, Gold, Bitcoin, Mag 7): who is in each, how each member is linked, and how the ' +
      'pairs within it stand. A pair is one asset divided by another (`SIL_SLV` = silver miners divided by silver), both ' +
      'priced in the same minute of the US stock session. Rising means the first did better than the second; both can be ' +
      'falling. Use it for "are miners keeping up with the metal?", "is Nvidia beating the S&P 500?" or "what trades with ' +
      'Bitcoin?". No parameters, one compute unit. ' +
      'SHAPE: `{ families: [{ id, name, parent, members: [{ symbol, name, link, mixed }], pairs }], agentHints, ' +
      'levelsWithheld? }`. Per pair: `status`, `lastSession` (quote it: the day the facts are true for), `waitingFor`, ' +
      '`heldAt`, `aboveAverage50` (its last close against its 50-session average; null with under 50 sessions), ' +
      '`recentHighs55` (the days a run of 55-session closing highs began, newest last) and `levels`, which is null for ' +
      'API keys because a level gives a licensed price back: that is not missing data. ' +
      '`status`: current | waiting (a price arrived late; the next night fills it) | held (a split-sized jump is being ' +
      'checked) | stale (the nightly job has not run) | not_started (no history yet) | unavailable (the read failed: try again). Unless it is current, say so. ' +
      'A pair id is NOT a symbol: no other tool takes one, pair facts are not in dwlf_get_events, and there are no ' +
      'alerts on them. Say what happened and when. Never call a pair an early warning, a signal, or bullish or bearish: ' +
      'DWLF tested four such signals and found no reliable lead. Never turn it into buy, sell or hold recommendations.',
    {},
    async () => {
      try {
        const data = await client.get('/families');
        return { content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] };
      } catch (error) {
        return {
          content: [{ type: 'text', text: `Error fetching families: ${error instanceof Error ? error.message : String(error)}` }],
          isError: true,
        };
      }
    }
  );

  // 3d. Share counts from SEC filings (DWLF-1113)
  server.tool(
    'dwlf_get_share_counts',
    'How many shares a US company has, from its own SEC filings, and how that changed: is it issuing shares (dilution) or ' +
      'buying them back? Use it for "is MSTR diluting?", "how many shares has MARA issued?" or "does Apple still buy back ' +
      'stock?". No `symbol` = where every covered company stands; with `symbol` = that company and every count since 2018. ' +
      'One compute unit. A symbol that is not covered is an error naming the list. ' +
      'SHAPE: `{ companies: [company], agentHints }`, or `{ company, history: { counts, splits }, agentHints }`. Per company: ' +
      '`latest` (`shares`, `countedOn` = the date it is for, `filed` = when it became public: quote both), `yearChange` and ' +
      '`sinceFirst` (`pct`, and `from`, the date it is measured from: not always exactly a year), `reportIsOld`, and ' +
      '`basis`: front_page (a count for one date) | quarter_average (the average over a quarter, for a company that files ' +
      'no front-page count, such as MSTR; it runs behind the real number, so say "average"). `quarterAverage` stands beside ' +
      'a front-page count, which can include shares staff have not earned yet. ' +
      '`status`: current | held (a new file contradicts the stored counts and is being checked) | stale (the nightly job ' +
      'has not run). Unless it is current, say so. ' +
      'Splits are taken out, except that between a split and the next report the count is still on the old basis: so never ' +
      'multiply a count by a price to give a market value. Shares that may be issued later (convertible debt, options) are ' +
      'not counted. Say how many, as of when, and the change. Never call it bearish or a signal: DWLF has not tested that. ' +
      'Never turn it into buy, sell or hold recommendations.',
    {
      symbol: z.string().trim().min(1).optional().describe('Stock ticker, e.g. MSTR. Leave out for every covered company.'),
    },
    async ({ symbol }) => {
      try {
        const path = symbol ? `/markets/share-counts/${encodeURIComponent(symbol.trim().toUpperCase())}` : '/markets/share-counts';
        const data = await client.get(path);
        return { content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] };
      } catch (error) {
        return {
          content: [{ type: 'text', text: `Error fetching share counts: ${error instanceof Error ? error.message : String(error)}` }],
          isError: true,
        };
      }
    }
  );

  // 4. Get indicator events
  server.tool(
    'dwlf_get_events',
    'Get indicator events (cycle lows/highs, crossovers, breakouts, divergences, smart money concepts (SMC), etc.). ' +
      'Filter by a single `symbol` or a `symbols` watchlist (a whole watchlist in ONE call: never one call per symbol), by `types` (several exact ids in ONE call, e.g. an order ' +
      'block\'s whole lifecycle) or one `type` (e.g. `cycle.low.confirmed`), ' +
      'by `timeframe` (1w / 1d / 1h — without this the response is dominated by hourly noise), ' +
      'and by FILED date via `days` or explicit `fromDate` / `toDate` (default: the last 7 days). `limit` defaults to ' +
      '50 rows, max 200. Type ids are exact (no wildcards: `smc.*` is refused); ' + EVENT_IDS_SOURCE_TEXT + ', ' +
      'and an id DWLF does not know comes back named in `_meta.unknownTypes`. ' +
      '⚠️ FILED DATE vs KNOWABLE TIME: a row\'s `date` is the day it is FILED under; `eventTimestamp` is when DWLF could ' +
      'first know it. Most types file on the bar they fire. These are filed under their PIVOT candle, earlier than they ' +
      'became knowable: ' + PIVOT_FILED_TYPES_TEXT + '. ' +
      'Daily lags are typically 3–10 days and weekly ones can pass 60, so a recent window misses them: query with a ' +
      '`fromDate` well back (e.g. 120 days for weekly) and quote `eventTimestamp` as when it was knowable. ' +
      '📑 PAGINATION: results are paged. When scoped by `customEventId` or `eventName`, this tool ' +
      'AUTO-FOLLOWS the cursor and gives the event’s COMPLETE history in one call ' +
      '(`filtersApplied.autoPaginated` / `pagesFetched` report what happened) — but you still need to pass a ' +
      'wide `days` (e.g. 2000) or `fromDate`/`toDate`, or the 7-day default caps how far back it looks. ' +
      'For non-scoped queries a `cursor` in the response means there are MORE pages: pass it back as `cursor` (or use a ' +
      'tight `fromDate`/`toDate`) before trusting any count or “oldest” date — page 1 holds only the most-recent matches. ' +
      '💡 Events are dated records of what happened: cycle pivots, swing points, MA/EMA crosses and trend-line breaks, ' +
      'each with the price on its date. They describe structure, cycles and breaks, and are not candles; for accounts ' +
      'without raw OHLC access (most API-key callers) they are how DWLF shows what price did. ' +
      'for a single-call summary across those types, use `dwlf_get_price_picture` instead. ' +
      'RSI(14): `rsi.exit.overbought` / `rsi.exit.oversold` (back inside 70 / 30), `rsi.midline.bullish` / `rsi.midline.bearish` (a close across 50). ' +
      'Divergence: `rsi.divergence.*` and `dss.divergence.*`, each `{regular,hidden}.{bullish,bearish}` (e.g. `rsi.divergence.regular.bullish`), ' +
      'compare price with RSI(14) or DSS at consecutive confirmed daily cycle lows (bullish) or highs (bearish). Each row carries a `divergence` ' +
      'block (both pivots\' prices, both oscillator readings, barsBetween); it is dated by the later pivot and knowable at `eventTimestamp`. ' +
      'DSS (daily and weekly): `dss.cross.bullish` / `dss.cross.bearish` (the DSS line crosses its signal line), `dss.level.oversold` / `dss.level.overbought` ' +
      '(enters below 20 / above 80), `dss.exit.oversold` / `dss.exit.overbought` (leaves that zone). Weekly rows (`timeframe: "1w"`) are filed under the ' +
      'week\'s Monday and knowable at the week\'s close. ' +
      'SMA reclaim / loss (daily): `sma.reclaimed` / `sma.lost` on the 50, 100 and 200-day SMA (`length` on the row): two closes in a row ' +
      'on the other side, each at least half an ATR beyond the average, so a one-day poke through it (`sma.cross.*`) is not one. ' +
      'ADX / DMI (daily, Wilder 14): `adx.trend.started.bullish` / `.bearish` (ADX rises to 25; side from the DIs), `adx.trend.faded` ' +
      '(ADX falls below 20: ranging again), `adx.di.cross.bullish` / `.bearish` (DIs cross while ADX >= 20); each row carries an `adx` block ' +
      '(adx, previousAdx, plusDI, minusDI, threshold). Context (trending vs ranging), not a call, and events only: not builder ' +
      'nodes. Trend starts and fades fire a few times a year per symbol, so pass a wide `days` (e.g. 365) for them. ' +
      SMC_EVENTS_TEXT +
      'On-chain (`onchain.*`, Bitcoin): only on BTCOC/USD and only daily, so pass `symbol: "BTCOC"` and `timeframe: "1d"`; ' +
      'with no `type` its TA events come too, so name a type to read one (dwlf_describe_onchain_events lists them; ' +
      'dwlf_explain_event gives one type\'s definition and occurrences). When a row became knowable: its `confirmedAt` ' +
      '(inside the `onchain` block on on-chain rows) when it has one, else its `eventTimestamp`; give that, not the row\'s date, as when it was known.',
    {
      symbol: z
        .string()
        .optional()
        .describe('Filter by a single trading symbol — accepts BTC, BTC/USD, BTC-USD, BTCUSD, or stock tickers'),
      symbols: z
        .array(z.string())
        .optional()
        .describe(
          'Filter by multiple symbols at once. Each accepts the same shapes as `symbol`. ' +
            'Use this for watchlist queries (e.g. "what cycle lows fired across my watchlist today"): one call for the whole list, not one per symbol.'
        ),
      types: z
        .array(z.string().min(1))
        .min(1)
        .max(50)
        .optional()
        .describe(
          'Several exact event type ids read in ONE call (sent as the API\'s `eventTypes`), e.g. an order block\'s ' +
            'lifecycle `["smc.orderBlock.formed", "smc.orderBlock.tested", "smc.orderBlock.mitigated"]` or both cycle ' +
            'sides `["cycle.low.confirmed", "cycle.high.confirmed"]`. A `type` given as well joins the list. ' +
            'Not with `customEventId` / `eventName` (those read one custom event: use `type`).'
        ),
      type: z
        .string()
        .optional()
        .describe(
          'Filter by one exact event type id, no wildcards (e.g. `cycle.low.confirmed`, `cycle.high.confirmed`, ' +
            '`smc.fvg.formed`, `onchain.sth_sopr.lose`, `custom_event`). For several, use `types`.'
        ),
      timeframe: z
        .enum(['1w', '1d', '1h'])
        .optional()
        .describe(
          'Filter by candle timeframe. Set it — without it the API answers with ' +
            'mostly hourly events and daily-bar fires get truncated past the limit. ' +
            'Use `1w` to query weekly cycle and SMC events (e.g. for multi-timeframe DCL analysis). ' +
            'Every symbol has daily and weekly events, some hourly; none has 4h.'
        ),
      days: z
        .number()
        .optional()
        .describe(
          'Restrict to rows FILED in the last N days (their `date`; e.g. `5` for the last 5 days). ' +
            '⚠️ DEFAULT IS 7 DAYS if omitted — anything filed earlier is hidden. Pivot-filed types (' + PIVOT_FILED_TYPES_TEXT +
            ') are filed under their pivot candle, days or weeks before they became knowable, so they need a wider ' +
            'window than "recent" suggests. ' +
            'For historical lookups pass an explicit larger value like `days: 120` or use `fromDate`/`toDate`.'
        ),
      fromDate: z
        .string()
        .optional()
        .describe('Inclusive lower bound on the FILED date (`date`), ISO `YYYY-MM-DD`. Mutually useful with `toDate`.'),
      toDate: z
        .string()
        .optional()
        .describe('Inclusive upper bound on the FILED date (`date`), ISO `YYYY-MM-DD`.'),
      uniquePerSymbol: z
        .boolean()
        .optional()
        .describe('If true, give only the most recent event per symbol (useful for "latest fire" snapshots).'),
      limit: z
        .number()
        .int()
        .min(1)
        .optional()
        .describe(
          'Rows per page (default 50, the API\'s; the API serves at most 200). More: pass the response\'s `cursor` back. ' +
            'With `customEventId` / `eventName` it is instead a cap on the TOTAL returned from the complete history ' +
            '(default: no cap); `filtersApplied.capped` says when rows were cut.'
        ),
      cursor: z
        .string()
        .optional()
        .describe(
          'The `cursor` from the previous page, to read the next one with the same filters. Null in a response ' +
            'means there are no more pages. Not used with `customEventId` / `eventName`: those reads follow every page ' +
            'from the start themselves.'
        ),
      customEventId: z
        .string()
        .optional()
        .describe(
          'Filter to fires of a specific custom event by its event definition ID. ' +
            'Only honoured when `type` is `custom_event` (the tool defaults `type` to `custom_event` ' +
            'when you set this and leave `type` unset). The tool auto-follows pagination for this scoped ' +
            'query and gives the event’s COMPLETE set — but pass a wide `days` (e.g. 2000) or ' +
            '`fromDate`/`toDate`, or the 7-day default caps how far back it looks. ' +
            'Combine with `symbol` / `symbols` to scope to a single asset, or omit to see fires across the watchlist.'
        ),
      eventName: z
        .string()
        .optional()
        .describe(
          'Filter custom event fires by their human-readable name (e.g. `wcl_confirmed`). ' +
            'Only honoured when `type` is `custom_event`. Useful when you know the name but not the ID.'
        ),
    },
    async ({ symbol, symbols, types, type, timeframe, days, fromDate, toDate, uniquePerSymbol, limit, cursor: startCursor, customEventId, eventName }) => {
      try {
        // Several types go as `eventTypes` (the API then ignores `type`, so a `type` given too joins the list).
        const typeList = types && types.length > 0 ? [...new Set([...types, ...(type ? [type] : [])])] : undefined;
        if (typeList && (customEventId || eventName)) {
          return {
            content: [{
              type: 'text',
              text: '`customEventId` / `eventName` read one custom event\'s fires and need `type: "custom_event"`, not ' +
                '`types` (the API ignores them for a list of types). Drop `types`, or drop the custom-event filter.',
            }],
            isError: true,
          };
        }
        const sym = symbol ? normalizeSymbol(symbol) : undefined;
        const symsCsv =
          symbols && symbols.length > 0
            ? symbols.map((s) => normalizeSymbol(s)).join(',')
            : undefined;

        // A scoped query (a specific custom event by id/name) is a sparse
        // match inside a paginated partition scan: each page returns up to
        // `limit` SCANNED rows post-filtered + a `cursor`, so page 1 holds only
        // the MOST RECENT matches. Reading one page silently undercounts the
        // event's history (looks like "8 fires" when it fired every cycle for
        // years). For scoped queries we auto-follow the cursor and return the
        // COMPLETE set; other queries stay single-page (their `cursor` tells the
        // caller to follow it). `customEventId`/`eventName` are only honoured for
        // `type: 'custom_event'`, so default `type` to that when scoped and unset
        // — otherwise the filter is ignored and we'd paginate ALL events.
        const scoped = Boolean(customEventId || eventName);
        const effectiveType = typeList ? undefined : type ?? (scoped ? 'custom_event' : undefined);

        const fetchPage = (cursor?: string) =>
          client.get('/events', {
            symbol: sym,
            symbols: symsCsv,
            type: effectiveType,
            eventTypes: typeList ? typeList.join(',') : undefined,
            timeframe,
            days,
            fromDate,
            toDate,
            // Backend reads `uniquePerSymbol === 'true'`, so serialise to string.
            uniquePerSymbol: uniquePerSymbol === undefined ? undefined : String(uniquePerSymbol),
            // Scoped: request the backend max per page to minimise round-trips
            // (matches are sparse). Otherwise honour the caller's limit.
            limit: scoped ? 200 : limit,
            customEventId,
            eventName,
            cursor,
          });

        // A scoped read follows every page from the start itself, so a caller's cursor applies to unscoped reads only.
        let data = await fetchPage(scoped ? undefined : startCursor);
        let autoPaginated = false;
        let pagesFetched = 1;
        let pageCapHit = false;
        let cappedAt: { returned: number; matched: number } | null = null;

        if (scoped && data && typeof data === 'object' && !Array.isArray(data)) {
          const record = data as Record<string, unknown>;
          const acc: unknown[] = Array.isArray(record.events) ? [...(record.events as unknown[])] : [];
          let cursor = (record.cursor as string | null | undefined) ?? null;
          const MAX_PAGES = 40; // backstop (~8k scanned rows); real events never approach this
          while (cursor && pagesFetched < MAX_PAGES) {
            // eslint-disable-next-line no-await-in-loop
            const page = await fetchPage(cursor);
            pagesFetched += 1;
            autoPaginated = true;
            if (page && typeof page === 'object' && !Array.isArray(page)) {
              const pageRecord = page as Record<string, unknown>;
              if (Array.isArray(pageRecord.events)) acc.push(...(pageRecord.events as unknown[]));
              cursor = (pageRecord.cursor as string | null | undefined) ?? null;
            } else {
              cursor = null;
            }
          }
          if (cursor) pageCapHit = true;
          // Honour the caller's `limit` as a TOTAL cap when they set one.
          const finalEvents = limit !== undefined ? acc.slice(0, limit) : acc;
          cappedAt = finalEvents.length < acc.length ? { returned: finalEvents.length, matched: acc.length } : null;
          data = { ...record, events: finalEvents, cursor: pageCapHit ? cursor : null };
        }

        // Echo back the effective filter set so agents can see *what window
        // they actually got*. The 7-day default has bitten multiple sessions
        // ("where did that old fire go?") — surfacing it inline is cheaper
        // than tearing the default out and breaking existing callers.
        // `defaulted: true` flags fields where the backend supplied the
        // default; explicit caller values get `defaulted: false`.
        const noTimeWindow = days === undefined && !fromDate && !toDate;
        const filtersApplied: Record<string, unknown> = {};
        if (sym) filtersApplied.symbol = sym;
        if (symsCsv) filtersApplied.symbols = symsCsv.split(',');
        if (effectiveType) filtersApplied.type = effectiveType;
        if (typeList) filtersApplied.types = typeList;
        if (timeframe) filtersApplied.timeframe = timeframe;
        if (days !== undefined) filtersApplied.days = days;
        if (fromDate) filtersApplied.fromDate = fromDate;
        if (toDate) filtersApplied.toDate = toDate;
        if (noTimeWindow) {
          filtersApplied.days = 7;
          filtersApplied.defaulted = { days: true };
          filtersApplied.hint = 'No fromDate/toDate/days supplied — the backend defaults to the last 7 days of FILED dates. ' +
            'Rows filed earlier are hidden, including pivot-filed ones (' + PIVOT_FILED_TYPES_TEXT + ') that became knowable ' +
            'inside the window. Pass an explicit `days` or fromDate/toDate to widen.';
        }
        if (limit !== undefined) filtersApplied.limit = limit;
        if (uniquePerSymbol !== undefined) filtersApplied.uniquePerSymbol = uniquePerSymbol;
        if (customEventId) filtersApplied.customEventId = customEventId;
        if (eventName) filtersApplied.eventName = eventName;
        if (scoped) {
          // Surface that the scoped query was auto-paginated to completeness,
          // and flag if it stopped at the page cap (rare — narrow the window).
          filtersApplied.autoPaginated = autoPaginated;
          filtersApplied.pagesFetched = pagesFetched;
          if (cappedAt) filtersApplied.capped = cappedAt;
          if (pageCapHit) {
            filtersApplied.incomplete = true;
            filtersApplied.paginationHint =
              'Hit the auto-pagination page cap — results may be incomplete. Narrow with fromDate/toDate to fetch the rest.';
          }
        }

        // Preserve the backend's existing top-level shape; just splice
        // filtersApplied alongside it. Keeps existing parsers working.
        //
        // `typeof [] === 'object'` in JS so a bare-array response (some
        // /events callers return one) would silently get spread into
        // `{ '0': item, '1': item, filtersApplied }` — numeric-keyed
        // object, no longer an array. Guard with Array.isArray first
        // and wrap arrays under `events:` so the data structure
        // survives. Per bugbot PR#39.
        const wrapped = Array.isArray(data)
          ? { events: data, filtersApplied }
          : (typeof data === 'object' && data !== null
            ? { ...data as Record<string, unknown>, filtersApplied }
            : { data, filtersApplied });

        return {
          content: [{ type: 'text', text: JSON.stringify(wrapped, null, 2) }],
        };
      } catch (error) {
        return {
          content: [
            {
              type: 'text',
              text: `Error fetching events: ${error instanceof Error ? error.message : String(error)}`,
            },
          ],
          isError: true,
        };
      }
    }
  );

  // 5. Get a chronological price picture from indicator events.
  //
  // Designed as the agent-friendly alternative to raw candle data for callers who
  // can't access `/market-data` (API-key auth is denied raw OHLC). Aggregates the
  // price-meaningful event types — cycle pivots, swing points, MA/EMA crosses,
  // S&R level fires, trendline breaks, bollinger breaks — into a single
  // chronological narrative with date + price + label per row.
  //
  // Rationale: most agent questions ("is BTC trending up?", "where are recent
  // supports?", "did the strategy's entry conditions exist?") are answered better
  // by structural pivots than by raw bars. A 6-line pivot summary is more useful
  // than 60 raw daily candles for narrative context, and we already have the data.
  server.tool(
    'dwlf_get_price_picture',
    'Aggregate the price-meaningful indicator events for a symbol into a chronological narrative — ' +
      'cycle pivots, swing points (HH/HL/LH/LL, breaks, sweeps), MA/EMA crosses, SMA 50/100/200 reclaims and losses ' +
      '(`sma.reclaimed` / `sma.lost`), trendline breaks and breaches, ' +
      'bollinger breaks, key level breaks / flips / reclaims. The levels themselves are not included (use dwlf_get_support_resistance), nor SMC, ' +
      'VWAP, fib or DSS events (use dwlf_get_events). ' +
      'Each row carries date + price (or level) + a human-readable label. ' +
      'Use this when you need structural price context for a symbol but do not have raw OHLC access, ' +
      'or when you want a clean one-call summary instead of stitching together multiple `dwlf_get_events` queries. ' +
      'Events come sorted newest-first.',
    {
      symbol: z
        .string()
        .describe('Trading symbol — accepts BTC, BTC/USD, BTC-USD, BTCUSD, or stock tickers like AAPL, TSLA'),
      days: z
        .number()
        .optional()
        .describe('How many days back to include (default: 90). Smaller = tighter narrative; larger = longer-term structural view.'),
      timeframe: z
        .enum(['1w', '1d', '4h', '1h'])
        .optional()
        .describe('Timeframe of events to include (default: 1d). 1d carries every type listed; 1w carries cycle ' +
          'pivots and trendline breaks; 1h carries cycle events only; 4h has no events today.'),
      limit: z
        .number()
        .optional()
        .describe('Max events to give (default: 50). Most useful narratives fit in 20-40 rows.'),
    },
    async ({ symbol, days, timeframe, limit }) => {
      try {
        const sym = normalizeSymbol(symbol);
        const tf = timeframe ?? '1d';
        const lookback = days ?? 90;
        const cap = limit ?? 50;

        // Single events fetch — we filter to the price-meaningful types client-side
        // so we don't need N round-trips. Use a generous backend limit so we don't
        // lose newer events behind noise from intermediate dates.
        const data: any = await client.get('/events', {
          symbol: sym,
          timeframe: tf,
          days: lookback,
          limit: 500,
        });

        const PRICE_MEANINGFUL_TYPES = new Set([
          // Cycle pivots — the most structurally meaningful events
          'cycle.low.confirmed',
          'cycle.high.confirmed',
          'cycle.low.higher_low',
          'cycle.low.lower_low',
          'cycle.high.higher_high',
          'cycle.high.lower_high',
          // Swing structure
          'higher_low',
          'lower_low',
          'higher_high',
          'lower_high',
          // Swing breaks/sweeps — for stop-runs and structural shifts
          'swing_low_break',
          'swing_low_sweep',
          'swing_high_break',
          'swing_high_sweep',
          // MA / EMA crosses — price-tagged trend changes
          'sma.cross.above',
          'sma.cross.below',
          'ema.cross.above',
          'ema.cross.below',
          // Close-confirmed reclaim / loss of the 50/100/200-day SMA (DWLF-448)
          'sma.reclaimed',
          'sma.lost',
          // Bollinger band breaks
          'bollinger.break.aboveUpper',
          'bollinger.break.belowLower',
          // NB: S/R levels themselves are not events here; use
          // dwlf_get_support_resistance for current levels (keyLevel.* events
          // cover interactions with them).
          // Trendline breaks
          'trendline_break_bullish',
          'trendline_break_bearish',
          'trendline_breach_bullish',
          'trendline_breach_bearish',
          // Key level breaks and their outcomes (DWLF-333). Approached / tested /
          // rejected fire far more often and stay out, like the levels themselves.
          'keyLevel.broken',
          'keyLevel.flipped',
          'keyLevel.reclaimed',
        ]);

        // The /events endpoint normally returns `{ events: [...] }`, but defend
        // against a bare-array payload too (bugbot PR#54) — otherwise a bare
        // array would read `data.events` as undefined and yield an empty
        // narrative even when events exist.
        const events: Array<Record<string, any>> = Array.isArray(data)
          ? (data as Array<Record<string, any>>)
          : (Array.isArray(data?.events) ? data.events : []);

        // Stage 1: project each event into a comparable row shape with a parsed
        // MA length so we can group cross events that share date + family +
        // direction in stage 2.
        type Row = {
          date: string | null;
          eventType: string;
          label: string;
          price: number | null;
          timeframe: any;
          // grouping metadata (not in final output)
          maGroupKey?: string;
          maLength?: number;
        };

        const projected: Row[] = events
          .filter((e) => PRICE_MEANINGFUL_TYPES.has(String(e.eventType ?? '')))
          .map((e) => {
            const eventType = String(e.eventType ?? '');
            const price = e.price ?? e.level ?? (e.keyLevel as { levelPrice?: number } | undefined)?.levelPrice ?? null;
            let label = eventType;
            let maGroupKey: string | undefined;
            let maLength: number | undefined;

            if (eventType.startsWith('cycle.')) {
              label = e.totalScore ? `${eventType} (score ${e.totalScore})` : eventType;
            } else if (
              eventType.startsWith('sma.cross') || eventType.startsWith('ema.cross')
              || eventType === 'sma.reclaimed' || eventType === 'sma.lost'
            ) {
              // The row's own `length` first (served on every per-period MA row), else the
              // `#length=N` in its sortKey.
              const lengthMatch = String(e.sortKey ?? '').match(/length=(\d+)/);
              const rowLength = typeof e.length === 'number' && Number.isFinite(e.length) ? e.length : null;
              maLength = rowLength ?? (lengthMatch ? Number(lengthMatch[1]) : NaN);
              label = Number.isFinite(maLength) ? `${eventType}(${maLength})` : eventType;
              // Group by date + family (sma/ema) + direction (above/below) so
              // same-day same-direction crosses on different MA lengths collapse
              // to a single row like `ema.cross.below(50,100)` instead of two
              // verbose rows. Cuts the same-day MA noise that was crowding out
              // older structural events under the limit cap.
              maGroupKey = `${e.date ?? ''}#${eventType}`;
            } else if (eventType.startsWith('keyLevel.')) {
              const keyLevel = (e.keyLevel ?? {}) as { direction?: string; role?: string };
              label = keyLevel.direction ? `${eventType} (${keyLevel.direction})` : eventType;
            } else if (eventType.startsWith('swing_')) {
              label = e.swingType ? `${eventType} (${e.swingType})` : eventType;
            }
            return {
              date: e.date ?? null,
              eventType,
              label,
              price: price !== null && price !== undefined ? Number(price) : null,
              timeframe: e.timeframe ?? tf,
              maGroupKey,
              maLength,
            };
          });

        // Stage 2: collapse MA-cross groups. Within a (date, type) group, merge
        // the row to carry all MA lengths (`ema.cross.below(50,100)`). Keeps the
        // earliest-seen row's price; lengths sorted ascending for readability.
        const collapsed: Row[] = [];
        const maGroupIndex = new Map<string, number>();
        for (const row of projected) {
          if (!row.maGroupKey) {
            collapsed.push(row);
            continue;
          }
          const existingIdx = maGroupIndex.get(row.maGroupKey);
          if (existingIdx === undefined) {
            maGroupIndex.set(row.maGroupKey, collapsed.length);
            collapsed.push(row);
          } else {
            const existing = collapsed[existingIdx];
            const existingLengths = String(existing.label).match(/\(([\d,]+)\)/)?.[1].split(',').map(Number) ?? [];
            const allLengths = [...existingLengths, row.maLength].filter((n): n is number => Number.isFinite(n));
            const unique = Array.from(new Set(allLengths)).sort((a, b) => a - b);
            existing.label = `${row.eventType}(${unique.join(',')})`;
            // Keep the first price seen (events on same date should agree anyway).
          }
        }

        const narrative = collapsed
          .map(({ maGroupKey: _g, maLength: _m, ...row }) => row)
          .sort((a, b) => {
            // newest first; fall back to string compare if either date missing.
            const dateA = String(a.date ?? '');
            const dateB = String(b.date ?? '');
            return dateA > dateB ? -1 : dateA < dateB ? 1 : 0;
          })
          .slice(0, cap);

        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify(
                {
                  symbol: sym,
                  timeframe: tf,
                  days: lookback,
                  count: narrative.length,
                  narrative,
                  agentHints: {
                    interpretation:
                      'Read top-to-bottom for recent-to-older. Cycle pivots (cycle.low.confirmed / cycle.high.confirmed) anchor the structural narrative. Higher/lower lows-and-highs describe trend shape. MA crosses tag trend regime changes (same-day same-direction crosses across multiple MA lengths are collapsed into one row, e.g. `ema.cross.below(50,100)`). sma.reclaimed(N) / sma.lost(N) are the confirmed version: two closes at least half an ATR beyond the N-day SMA, grouped across lengths the same way. Swing sweeps mark stop-runs / liquidity events. Trendline breaks mark structural inflection. keyLevel.broken / flipped / reclaimed rows are breaks of a key level (price = the level), suffixed (bullish|bearish).',
                    limitations:
                      'This is a pivot-based summary — it cannot tell you intra-day movement, exact bar closes, or volume. For those you need raw OHLC via dwlf_get_market_data (owner-account only). Current key levels are not included (only breaks of them) — call dwlf_get_support_resistance for the levels themselves.',
                  },
                },
                null,
                2
              ),
            },
          ],
        };
      } catch (error) {
        return {
          content: [
            {
              type: 'text',
              text: `Error fetching price picture for ${symbol}: ${error instanceof Error ? error.message : String(error)}`,
            },
          ],
          isError: true,
        };
      }
    }
  );

  // Cycle Setup Screener — "where should I look today", as a tool.
  server.tool(
    'dwlf_get_cycle_setups',
    'The Cycle Setup Screener: universe-wide cross-reference of the WEEKLY cycle timing ' +
      'window with DAILY cycle confirmation, both sides, ranked best-first. Stages: ' +
      '`confirmed_setup` (weekly window open AND daily pivot confirmed fresh <=15d — the ' +
      'multi-timeframe trigger has fired), `awaiting_confirmation` (daily pivot provisional, ' +
      'confidence % included), `window_open` (timing window open, no daily signal yet). ' +
      'Each row: weekly window position (early/mid/late + days-since-pivot), `weekly.timing`, ' +
      'daily pivot price/confidence/freshness, last close and ' +
      '% from pivot (the entry-freshness number — fresher entries pay less confirmation tax). ' +
      'Start daily market reviews here: the long/short counts alone summarise the universe ' +
      'regime (e.g. 9 long vs 33 short = late-cycle topping). `weekly.timing` is the STORED ' +
      'weekly window, the same edges the chart draws: `earliest`, `opens`, `closes`, `hardMax` ' +
      '(dated edges), `phase` (upcoming | open | overdue | missed), `n` (gaps behind the edges), ' +
      '`calibration`, `verification` (always `unverified` while the detection gate stands failed), ' +
      '`rulerAgreesWithState`, `generation` and `projectionHash`; null when the store holds no ' +
      'window for the series. Reads the persistent cycle FSM state — exactly what the cycle ' +
      'engine itself sees — and the window store for timing; no window is computed here. ' +
      '⚠️ A symbol whose weekly window is not yet open is ABSENT from every list, not ' +
      'suppressed — for its window dates call `dwlf_get_cycle_windows`. ' +
      'DEPTH (`depth: true`, DWLF-416): each row also carries `depth`, its weekly window\'s derived price band ' +
      '(the same object `dwlf_get_cycle_windows` gives; long rows = the fall into the weekly low, short rows = ' +
      'the rise into the weekly high), and `depth.reading.position` places the last weekly close: ' +
      '`in-zone` (inside the p25–p75 of past cycles\' moves — call it out), `shallow` / `deep` / `beyond`, or ' +
      '`not-reached` (short of the smallest move on record — not worth raising). Context, NOT a gate or target: it ' +
      'does not change the stage or ranking. A missing band says why in `depthUnavailable` (incl. `ruler-mismatch` ' +
      'when the band\'s window is not the setup\'s). ' +
      'UI equivalent: https://www.dwlf.co.uk/screener',
    {
      depth: z
        .boolean()
        .optional()
        .describe(
          'Add each row\'s weekly depth band and where the last close sits in it (`depth`, DWLF-416). ' +
            'Historical context, no targets.'
        ),
    },
    async ({ depth }) => {
      try {
        const data = await client.get('/screener/cycle-setups', depth ? { depth: '1' } : undefined);
        return {
          content: [{ type: 'text', text: JSON.stringify(data, null, 2) }],
        };
      } catch (error) {
        return {
          content: [{ type: 'text', text: `Error: ${error instanceof Error ? error.message : String(error)}` }],
          isError: true,
        };
      }
    }
  );
}
