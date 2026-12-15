import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { DWLFClient, normalizeSymbol } from '../client.js';

// The moving averages calculateSMAIndicators stores nightly (dwlf-scheduled-jobs).
export const MA_TYPES = [10, 20, 50, 100, 200].flatMap((p) => [`sma${p}`, `ema${p}`]);

type MaPoint = { date: string; value: number };

const isMaPoint = (p: unknown): p is MaPoint =>
  typeof p === 'object' && p !== null
  && typeof (p as MaPoint).date === 'string' && Number.isFinite((p as MaPoint).value);

// Adds `latest` (newest value per average) and `missing` alongside the backend's
// /chart-indicators?combine=true response, which passes through unchanged.
// Throws on a response without an `indicators` array, so an unexpected shape is
// an error rather than "no stored averages".
export function withLatestMovingAverages(data: unknown) {
  const rows = (data as { indicators?: unknown })?.indicators;
  if (!Array.isArray(rows)) {
    throw new Error('unexpected /chart-indicators response: no indicators array');
  }
  const latest: Record<string, MaPoint> = {};
  for (const row of rows) {
    const type = (row as { type?: unknown })?.type;
    const points = (row as { data?: unknown })?.data;
    if (typeof type !== 'string' || !Array.isArray(points)) {
      continue;
    }
    for (const p of points.filter(isMaPoint)) {
      if (!latest[type] || p.date > latest[type].date) {
        latest[type] = p;
      }
    }
  }
  // DWLF-917: for a key not licensed for raw prices the backend nulls every value and says so in `valuesWithheld`
  // (an MA series gives the closes back). Withheld is not missing, and an empty list would read as complete, so
  // `missing` is null then: not applicable.
  const withheld = Boolean((data as { valuesWithheld?: unknown }).valuesWithheld);
  return {
    ...(data as object),
    latest,
    missing: withheld ? null : MA_TYPES.filter((t) => !latest[t]),
  };
}

// The /chart-indicators query for the newest `days` values per average. `points` is the count of values (DWLF-1084:
// one stored item can hold up to 500, so `limit`, a count of items, no longer is). `limit` goes too, for an API
// that predates `points`; that one may hand back whole 500-value items, so newestPerAverage trims the answer here.
export function indicatorsQuery(days: number | undefined) {
  const n = days ?? 1;
  return { types: MA_TYPES.join(','), points: n, limit: n, combine: 'true' };
}

// Each average's rows cut to its newest `n` points, oldest first, whatever the API sent back.
export function newestPerAverage(data: unknown, n: number) {
  const rows = (data as { indicators?: unknown })?.indicators;
  if (!Array.isArray(rows)) { return data; }
  const rowOf = (row: unknown) => ({ type: (row as { type?: unknown })?.type, points: (row as { data?: unknown })?.data });
  const datesByType = new Map<string, Set<string>>();
  for (const { type, points } of rows.map(rowOf)) {
    if (typeof type !== 'string' || !Array.isArray(points)) { continue; }
    const dates = datesByType.get(type) ?? new Set<string>();
    for (const p of points) { if (typeof p?.date === 'string') { dates.add(p.date); } }
    datesByType.set(type, dates);
  }
  // Each type's oldest date to keep: its n-th newest.
  const cutoff = new Map([...datesByType].map(([type, dates]) => [type, [...dates].sort().slice(-n)[0] ?? '']));
  const trimmed = rows.map((row) => {
    const { type, points } = rowOf(row);
    if (typeof type !== 'string' || !Array.isArray(points)) { return row; }
    return { ...(row as object), data: points.filter((p) => typeof p?.date === 'string' && p.date >= (cutoff.get(type) ?? '')) };
  });
  return { ...(data as object), indicators: trimmed };
}

export function registerIndicatorTools(
  server: McpServer,
  client: DWLFClient
) {
  // 1. Daily moving averages
  server.tool(
    'dwlf_get_indicators',
    'Get the stored DAILY moving averages for a symbol: SMA and EMA at 10, 20, 50, 100 and 200 periods ' +
      '(computed nightly from daily closes). `latest` holds the most recent value of each, with its date; ' +
      '`missing` lists any average with no stored value. ' +
      'Moving-average values give the daily closes back exactly, so they are licensed like raw candles: with an API key ' +
      'that is not licensed for raw prices every value is null and `valuesWithheld` says why (`latest` is then empty and ' +
      '`missing` is null). Then use dwlf_get_regime for the trend read (built from EMA alignment and price against the EMAs), and dwlf_get_events ' +
      '(`ema.cross.*`, `sma.cross.*`, `sma.reclaimed` / `sma.lost`) for crosses, reclaims and losses. ' +
      'The backend response (`indicators`: rows grouped by average, each with its daily `data` points) is returned as is, ' +
      'with `latest` and `missing` added. ' +
      'This is the only indicator data stored as values: there is no RSI, MACD or Bollinger value series, and ' +
      'there is no 4h/1h data. For momentum, band and cross signals use dwlf_get_events (e.g. `dss.cross.*`, ' +
      '`bollinger.break.*`, `ema.cross.*`, `sma.reclaimed` / `sma.lost` for a confirmed reclaim or loss of the 50/100/200-day SMA, `atr.regime.*` for volatility expansion/contraction, `adx.trend.*` / `adx.di.cross.*` for ADX/DMI trend strength (trending vs ranging), `rsi.exit.*` / `rsi.midline.*` for RSI(14), ' +
      '`rsi.divergence.*` / `dss.divergence.*` for price vs oscillator at confirmed cycle pivots), ' +
      'or dwlf_get_regime for the trend/momentum/volatility read. ' +
      '`atr.regime.*`, `adx.trend.*` and the divergences are daily and fire rarely (ATR once when an episode starts), so pass a wide `days` for those.',
    {
      symbol: z
        .string()
        .describe('Trading symbol — accepts BTC, BTC/USD, BTC-USD, BTCUSD, or stock tickers like AAPL, TSLA'),
      days: z
        .number()
        .int()
        .min(1)
        .max(250)
        .optional()
        .describe('Daily values to give per average (default 1 = latest only; max 250).'),
    },
    async ({ symbol, days }) => {
      try {
        const sym = normalizeSymbol(symbol);
        const data = newestPerAverage(await client.get(`/chart-indicators/${sym}`, indicatorsQuery(days)), days ?? 1);
        return {
          content: [{ type: 'text', text: JSON.stringify(withLatestMovingAverages(data), null, 2) }],
        };
      } catch (error) {
        return {
          content: [
            {
              type: 'text',
              text: `Error fetching moving averages for ${symbol}: ${error instanceof Error ? error.message : String(error)}`,
            },
          ],
          isError: true,
        };
      }
    }
  );

  // 2. Get detected trendlines
  server.tool(
    'dwlf_get_trendlines',
    'Get the automatically detected trendlines for a symbol on one timeframe (daily by default; weekly; ' +
      'hourly only for symbols with 1h data). Each line carries its type (support/resistance), its two anchors ' +
      '(date + price), slope and whether it is still active. Breaks of these lines are the ' +
      '`trendline_break_*` / `trendline_breach_*` events in dwlf_get_events. ' +
      'Weekly lines are not stored for every symbol yet (BTCOC/USD has daily lines only): an empty weekly list means ' +
      '"none stored", not "no trend". The engine\'s weekly detection still emits weekly `trendline_break_*` events ' +
      '(for BTCOC/USD too), so read those with dwlf_get_events.',
    {
      symbol: z
        .string()
        .describe('Trading symbol — accepts BTC, BTC/USD, BTC-USD, BTCUSD, or stock tickers like AAPL, TSLA'),
      timeframe: z
        .enum(['daily', 'weekly', 'hourly'])
        .optional()
        .describe('Which trendlines (default: daily). Hourly exists only for symbols with 1h data.'),
    },
    async ({ symbol, timeframe }) => {
      try {
        const sym = normalizeSymbol(symbol);
        const tf = timeframe ?? 'daily';
        const data = tf === 'weekly'
          ? await client.get(`/trendlines/weekly/${sym}`)
          : await client.get(`/trendlines/${sym}`, { timeframe: tf });
        return {
          content: [{ type: 'text', text: JSON.stringify(data, null, 2) }],
        };
      } catch (error) {
        return {
          content: [
            {
              type: 'text',
              text: `Error fetching trendlines for ${symbol}: ${error instanceof Error ? error.message : String(error)}`,
            },
          ],
          isError: true,
        };
      }
    }
  );
}
