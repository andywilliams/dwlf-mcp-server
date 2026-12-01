/**
 * Shared phrases of dwlf_get_events' description (DWLF-1011), in their own module so blockDescriptions.ts can
 * replace them whole without importing an SPT tool module (test/blockServer.test.mjs).
 */

/** The SMC paragraph of dwlf_get_events (exported so the Block wording can replace it whole). */
export const SMC_EVENTS_TEXT =
  'SMC (smart money concepts; daily and weekly), 21 types. Order blocks: `smc.orderBlock.formed`, `.tested`, ' +
    '`.retested`, `.mitigated`, `.breaker`. Fair value gaps: `smc.fvg.formed`, `.tested`, `.retested`, `.partialFill`, ' +
    '`.filled`. Structure: `smc.bos.bullish` / `.bearish` (break of structure), `smc.choch.bullish` / `.bearish` (change ' +
    'of character). Liquidity: `smc.liquidity.bsl` / `.ssl` (buy-side / sell-side pools), `smc.liquidity.sweep.bullish` / ' +
    '`.bearish`. Range: `smc.range.discount`, `.premium`, `.equilibrium`. Order-block and FVG rows carry an `smc` block: ' +
    '{ direction (bullish = demand, bearish = supply), top, bottom, state (order block: active / tested / mitigated / ' +
    'breaker / expired; FVG: open / partial / filled / expired), fillPercent (FVG), touchCount (retests) }, plus ' +
    '`rulesVersion`. An order block\'s lifecycle in one call: `types: ["smc.orderBlock.formed", "smc.orderBlock.tested", ' +
    '"smc.orderBlock.retested", "smc.orderBlock.mitigated", "smc.orderBlock.breaker"]` with a `fromDate`. ';

/** Where dwlf_get_events sends an agent for the exact ids (a tool Block hides, so Block rewords it). */
export const EVENT_IDS_SOURCE_TEXT = 'dwlf_list_event_types lists every id';
