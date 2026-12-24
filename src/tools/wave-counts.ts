import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { DWLFClient, normalizeSymbol } from '../client.js';

/**
 * Elliott wave counts (DWLF-179). Backed by GET /v2/wave-counts/{symbol}.
 * Pass-through: the engine owns the counts, their order and the statement that goes with them.
 */
export function registerWaveCountTools(server: McpServer, client: DWLFClient) {
  server.tool(
    'dwlf_get_wave_counts',
    'The Elliott wave counts that fit a symbol\'s DAILY and WEEKLY charts without breaking a rule: up to three ' +
      'different counts per timeframe, each with the prices that would rule it out. Use it for "what wave is gold in?", ' +
      '"what are the Elliott counts on X?", "what would rule this count out?".\n\n' +
      '⚠️ These are ways of reading a chart, NOT a signal: when the prices were shuffled, the counts fitted just as well. ' +
      'Always give the response\'s `statement`, give EVERY count and both timeframes (they often disagree), and never ' +
      'call one "the" count, say how likely one is, or turn one into a buy, sell or hold recommendation. The first count is only ' +
      'the closest to the usual wave ratios.\n\n' +
      'SHAPE: `{ symbol, statement, verification, methodVersion, freshness, timeframes: { "1d", "1w" }, unavailable }`. ' +
      'Each timeframe: `{ status, counts, validCount, bars, lastClosedBar, pivotSource, rulesVersion }`; `validCount` is how many counts broke ' +
      'no rule, listed or not. `status` is `counted`, `no-sensible-count` (looked, nothing fitted) or `too-little-history` ' +
      '(did not look): say which. Each count: `title`, `points` (the wave labels with date and price; `knownOn` is when ' +
      'that turn could first be seen), `live` (the wave under way), `ruledOutBy` (prices that end the count, with the ' +
      'reason), `relabelAt` (nearer prices that only move a label), `usualZone` (where the usual ratios put the end of ' +
      'the live wave: not a target) and `guidelines` (how it measures up, in words).\n\n' +
      'An error says nothing about the chart. "Wave counts are not available yet" means the feature is switched off, a 403 ' +
      'that this key may not read it, and "Unknown symbol" that the symbol is not one DWLF tracks.',
    {
      symbol: z
        .string()
        .min(1)
        .describe('One symbol: accepts BTC, BTC/USD, BTC-USD, BTCUSD, XAU/USD, or tickers like SPY'),
    },
    async ({ symbol }) => {
      const one = symbol.trim();
      if (!one) {
        return { isError: true, content: [{ type: 'text', text: 'Usage: symbol was blank. Give one symbol, e.g. XAU/USD.' }] };
      }
      try {
        const data = await client.get(`/wave-counts/${encodeURIComponent(normalizeSymbol(one))}`);
        return { content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] };
      } catch (error) {
        return {
          isError: true,
          content: [{ type: 'text', text: `Error fetching wave counts: ${error instanceof Error ? error.message : String(error)}` }],
        };
      }
    }
  );
}
