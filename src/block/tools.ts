import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { BlockApiClient, BlockApiError } from './client.js';

/**
 * The launch-set tools on the Block API (DWLF-876, docs/design/block-repoint.md D2–D4). Registered by
 * `registerBlockApiTools`, only on the `block-api` backend of `--profile block` (charter invariant 6, scoped 19-Nov),
 * under the same names as their SPT versions. Each gives the Block API's body verbatim (invariant 2: the envelope is
 * the answer, never unwrapped). Their release-gate snapshots live in eval/snapshots/ (block-eval.md §0).
 */

// How an agent reads every answer here. Worded within the shared banned-terms list (check 7).
const ENVELOPE =
  'The answer is the Block envelope: lead with its `summary`; each item has its own `summary`, `why` (the reasons, ' +
  'in plain words), `chartUrl` (the chart to show your human) and `knowableAt` (when it became known: date a fact by ' +
  'that, never by the time of your request). `definitions` explains each term used. An item with `locked: true` is ' +
  'of a family this view does not read: say what it is and when, that `requiredPlan` reads it, and give your human ' +
  '`upgradeUrl` (the plans page; `pricingUrl` is the price list for a program); ' +
  'never guess its value. A refusal comes back as an error, `Block API <status>: <body>`, whose body says why ' +
  '(`error`, `message`, and for a plan refusal `requiredPlan`, `upgradeUrl` and `pricingUrl`). It describes the market or the chain as of its date. It is not a forecast and not a ' +
  'recommendation: never turn it into buy, sell or hold recommendations.';

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const reply = (body: unknown) => ({ content: [{ type: 'text' as const, text: JSON.stringify(body, null, 2) }] });
const failure = (error: unknown) => ({
  content: [{ type: 'text' as const, text: error instanceof BlockApiError ? error.message : `Block API call failed: ${error instanceof Error ? error.message : String(error)}` }],
  isError: true,
});

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => v !== null && typeof v === 'object' && !Array.isArray(v);

// An events answer is cut to this many whole items (DWLF-943), so one tool result stays well under what an agent's
// client accepts, with room for mcpCut's counts.
export const MAX_EVENTS = 30;
const capSentence = (where: string, narrowWith: string) =>
  `At most ${MAX_EVENTS} events come back, the newest, each whole. When there are more, ${where} says so: \`matched\` ` +
  '(how many the window holds), `eventCounts` (every one of them by family and by type, with its first and last ' +
  `date), \`oldestShown\` and whether that day is shown in full, and \`narrow\`; ${narrowWith} read the others. `;

/**
 * An events body as served when it holds at most MAX_EVENTS items. Otherwise the same envelope, every top-level field
 * as served (`definitions` whole), with `items` cut to the newest MAX_EVENTS (by `date`, then `knowableAt`; an item
 * with no date counts as oldest), each whole and in upstream order, plus ONE added key, `mcpCut`, saying what the cut
 * left out: `matched` (how many the window holds), `shown`, `eventCounts` over ALL of them (`byFamily`: count and
 * locked; `byType`: count, first and last date), `oldestShown` (the earliest date among the items kept) with
 * `oldestShownComplete` (false when that day has items cut too), and `narrow`, which names the tool's own narrowing
 * parameters (`narrowWith`). One key, named for this layer, so a field the Block API adds later (a `total`, its own
 * counts) is never overwritten. The selection rule of charter check 2 holds it to that (DWLF-943). The counts are
 * tallies of fields the items carry, and interim: when the Block API serves a limit with its own counts, they are
 * passed through instead.
 */
export function boundedEvents(body: unknown, narrowWith: string): unknown {
  if (!isObject(body) || !Array.isArray(body.items) || body.items.length <= MAX_EVENTS) { return body; }
  const items: unknown[] = body.items;
  const dateOf = (item: unknown) => (isObject(item) && typeof item.date === 'string' ? item.date : null);
  // No date sorts oldest ('' is below every date).
  const when = (item: unknown) => {
    const date = dateOf(item);
    return date === null ? '' : `${date}|${isObject(item) && typeof item.knowableAt === 'string' ? item.knowableAt : ''}`;
  };
  // Newest first; on a tie the later upstream item (the API lists oldest first).
  const order = items.map((item, n) => ({ n, at: when(item) }))
    .sort((a, b) => (a.at === b.at ? b.n - a.n : a.at < b.at ? 1 : -1));
  const kept = new Set(order.slice(0, MAX_EVENTS).map((e) => e.n));
  const byFamily: Record<string, { count: number; locked: number }> = {};
  const byType: Record<string, { count: number; first: string | null; last: string | null }> = {};
  for (const item of items) {
    if (!isObject(item)) { continue; }
    const family = (byFamily[String(item.family)] ??= { count: 0, locked: 0 });
    family.count += 1;
    if (item.locked === true) { family.locked += 1; }
    const date = dateOf(item);
    const type = (byType[String(item.eventType)] ??= { count: 0, first: date, last: date });
    type.count += 1;
    if (date !== null && (type.first === null || date < type.first)) { type.first = date; }
    if (date !== null && (type.last === null || date > type.last)) { type.last = date; }
  }
  const shown = items.filter((_, n) => kept.has(n));
  const shownDates = shown.map(dateOf).filter((d): d is string => d !== null).sort();
  const oldestShown = shownDates[0] ?? null;
  const oldestShownComplete = oldestShown === null || items.every((item, n) => kept.has(n) || dateOf(item) !== oldestShown);
  return {
    ...body,
    items: shown,
    mcpCut: {
      matched: items.length,
      shown: MAX_EVENTS,
      eventCounts: { byFamily, byType },
      oldestShown,
      oldestShownComplete,
      narrow: `The newest ${MAX_EVENTS} of ${items.length} events, each whole` +
        (oldestShown === null ? '. ' : `, back to ${oldestShown}${oldestShownComplete ? '' : ' (that day only in part)'}. `) +
        `eventCounts counts all ${items.length}. To read the others whole, narrow with ${narrowWith}.`,
    },
  };
}

// A series answer keeps at most this many daily points (one year, leap or not, so the keyless 365-day view is never
// cut), so one tool result stays well under what an agent's client accepts.
export const MAX_POINTS = 366;
type Point = [string, unknown];
const isPoint = (p: unknown): p is Point => Array.isArray(p) && typeof p[0] === 'string';

/**
 * A series body as served when its item holds at most MAX_POINTS points (or it isn't one series item with points).
 * Otherwise the same envelope, every field as served except the item's `values.points`, cut to a contiguous run of
 * MAX_POINTS served points, each whole and in order: the newest, or with `from` (the agent asked from a day) the first
 * MAX_POINTS from it. The item's own `from` and `historyFrom` still describe what was
 * served. ONE added key, `mcpCut`, says what the cut left out: `matched` (points served), `shown`, `shownFrom` and
 * `shownTo`, `monthEnds` (the last served point of each month whose last point is outside the shown run, each whole,
 * in order: the whole history's shape) and `narrow`. Charter check 2's points rule holds it to that (DWLF-977, the DWLF-943 follow-up).
 * `from` and `to` (Block API #95) are the API's window, passed through as given; this cut only bounds a read with no
 * window or one longer than MAX_POINTS days (the API takes no `limit`, by agreement with WP2).
 * A point that isn't `[date, value]` is still cut by count; its month and days are then unknown (null, no month ends).
 */
export function boundedSeries(body: unknown, from: string | undefined): unknown {
  if (!isObject(body) || !Array.isArray(body.items) || body.items.length !== 1) { return body; }
  const [item] = body.items as unknown[];
  if (!isObject(item) || !isObject(item.values) || !Array.isArray(item.values.points)) { return body; }
  const points: unknown[] = item.values.points;
  if (points.length <= MAX_POINTS) { return body; }
  const start = from ? 0 : points.length - MAX_POINTS;
  const shown = points.slice(start, start + MAX_POINTS);
  const outside = [...points.slice(0, start), ...points.slice(start + MAX_POINTS)];
  // The last point of each calendar month, in served order (a point's month is its date's YYYY-MM).
  const monthOf = (p: unknown) => (isPoint(p) ? p[0].slice(0, 7) : null);
  // A month the newest run starts in has its last point inside the run: none of its earlier points is a month end.
  const runMonth = from ? null : monthOf(shown[0]);
  const monthEnds = outside.filter((p, n) => isPoint(p) && monthOf(outside[n + 1]) !== monthOf(p) && monthOf(p) !== runMonth);
  const day = (p: unknown) => (isPoint(p) ? p[0] : null);
  const [shownFrom, shownTo] = [day(shown[0]), day(shown[shown.length - 1])];
  const span = shownFrom && shownTo ? ` from ${shownFrom} to ${shownTo}` : '';
  const narrow = from
    ? `The ${MAX_POINTS} daily points${span}, of ${points.length} from ${from}, each as served. ` +
      'monthEnds holds the last point of each later month. The item\'s summary counts every point served, its date ' +
      'is the last day served and its rank the latest day\'s, not this window\'s. For a later window, pass a later from.'
    : `The newest ${MAX_POINTS} daily points${span}, of ${points.length}, each as served. ` +
      'monthEnds holds the last point of each earlier month. For an earlier window, pass from (the ' +
      `${MAX_POINTS} days from it come back), or from and to for an exact window.`;
  return {
    ...body,
    items: [{ ...item, values: { ...item.values, points: shown } }],
    mcpCut: { matched: points.length, shown: shown.length, shownFrom, shownTo, monthEnds, narrow },
  };
}

// An occurrences answer keeps at most this many items (DWLF-980): every asked type's newest (20 at most) plus the
// newest of the rest. byType, definitions and window (about 17k characters for 20 types) stay whole beside them.
export const MAX_OCCURRENCES = 30;

/**
 * An occurrences body as served when it holds at most MAX_OCCURRENCES items. Otherwise the same envelope, every
 * top-level field as served (`byType`, `definitions` and `window` whole), with `items` cut to MAX_OCCURRENCES whole
 * items in upstream order: first each type's newest (so the last time each asked type happened is always there), then
 * the newest of the others (by `date`, then `knowableAt`, then the later upstream position). So each type keeps its
 * newest run. ONE added key, `mcpCut`: `matched`, `shown`, `shownByType` (per type: how many shown and the earliest
 * day shown; `byType.count` is how many there are) and `narrow`. Charter check 2's selection rule holds it to that.
 */
export function boundedOccurrences(body: unknown): unknown {
  if (!isObject(body) || !Array.isArray(body.items) || body.items.length <= MAX_OCCURRENCES) { return body; }
  const items: unknown[] = body.items;
  const typeOf = (item: unknown) => (isObject(item) ? String(item.eventType) : '?');
  const dateOf = (item: unknown) => (isObject(item) && typeof item.date === 'string' ? item.date : '');
  // No date sorts oldest ('' is below every date), as in boundedEvents, so an undated item never stands for a type's newest.
  const when = (item: unknown) => {
    const date = dateOf(item);
    return date === '' ? '' : `${date}|${isObject(item) && typeof item.knowableAt === 'string' ? item.knowableAt : ''}`;
  };
  // Newest first; on a tie the later upstream item (the API lists oldest first).
  const order = items.map((item, n) => ({ n, at: when(item), type: typeOf(item) }))
    .sort((a, b) => (a.at === b.at ? b.n - a.n : a.at < b.at ? 1 : -1));
  const kept = new Set<number>();
  const typesSeen = new Set<string>();
  for (const e of order) { if (!typesSeen.has(e.type)) { typesSeen.add(e.type); kept.add(e.n); } }
  for (const e of order) { if (kept.size >= MAX_OCCURRENCES) { break; } kept.add(e.n); }
  const shown = items.filter((_, n) => kept.has(n));
  const shownByType: Record<string, { shown: number; from: string | null }> = {};
  for (const item of shown) {
    const t = (shownByType[typeOf(item)] ??= { shown: 0, from: null });
    t.shown += 1;
    const date = dateOf(item);
    if (date && (t.from === null || date < t.from)) { t.from = date; }
  }
  return {
    ...body,
    items: shown,
    mcpCut: {
      matched: items.length,
      shown: shown.length,
      shownByType,
      narrow: `${shown.length} of ${items.length} occurrences, each whole: every asked type's newest, then the newest ` +
        'of the rest. byType counts and sums up every one (each type\'s line is as served). For a type\'s earlier ones, ' +
        'ask that type alone with to set to the day before its own from in shownByType, or pass from and to for a window.',
    },
  };
}

/**
 * Where the catalogue tools keep the catalogue between calls, by `key`: the client's `viewKey` (the credential's
 * SHA-256, or `public`), so one store shared across a host's process can't hand one caller another's plan view.
 * `get` gives a body still fresh, or undefined; `set` keeps a body just read (a failed read is never kept). The default
 * keeps it per registration for 15 minutes. A per-request host passes a store that outlives the request (hosted-auth
 * §1: 60 seconds, bounded).
 */
export interface CatalogueCache {
  get(key: string): Record<string, unknown> | undefined;
  set(key: string, body: Record<string, unknown>): void;
}

export function registerBlockApiTools(server: McpServer, client: BlockApiClient,
  options: { catalogueCache?: CatalogueCache } = {}): void {
  server.tool(
    'dwlf_get_conditions',
    'Where Bitcoin is now against its own history, from DWLF Block: the cost-basis ladder (realised prices: what ' +
      'holders paid), the on-chain bands, and the cycle readings, each as one item. For BITCOIN, call this first. ' +
      ENVELOPE,
    {},
    async () => {
      try { return reply(await client.get('/conditions')); } catch (error) { return failure(error); }
    },
  );

  server.tool(
    'dwlf_get_events',
    'Events on Bitcoin from DWLF Block (DWLF\'s own data, BTCOC/USD, daily): on-chain events (`onchain.*`), cycle ' +
      'pivots and indicator events, one item per event. Without `from` it covers the last 30 days; without a key, ' +
      'nothing earlier, and with a key `from` reaches back as far as the plan\'s history. Narrow it ' +
      'with `types` (exact event type ids, e.g. `onchain.sth_sopr.lose`; dwlf_describe_onchain_events finds them) and `from` / `to`. ' +
      capSentence('`mcpCut`', '`types` or `from` / `to`') + ENVELOPE,
    {
      types: z.array(z.string()).max(20).optional()
        .describe('Only these event types: exact ids, at most 20 (e.g. ["onchain.sth_sopr.lose"]).'),
      from: z.string().regex(DAY).optional().describe('The first day to include, YYYY-MM-DD.'),
      to: z.string().regex(DAY).optional().describe('The last day to include, YYYY-MM-DD.'),
    },
    async ({ types, from, to }) => {
      try { return reply(boundedEvents(await client.get('/events', { types: types?.length ? types.join(',') : undefined, from, to }), 'types, from or to')); } catch (error) { return failure(error); }
    },
  );

  server.tool(
    'dwlf_get_series',
    'One daily Bitcoin series from DWLF Block (DWLF\'s own data), by id: for example `price-close`, `realized-price`, ' +
      '`sth-realized-price` or `mvrv` (dwlf_describe_onchain_events lists every series). ' +
      'Without a key, a free on-chain series covers its whole history and `price-close` the last 365 days. The item\'s `from` is its first point; `historyFrom` is set ' +
      'only when the series\' own history, not the view or your `from`, is what limits it (no earlier day exists), ' +
      'and is null otherwise. `from` and `to` (both inclusive) pick a window. ' +
      `At most ${MAX_POINTS} daily points come back, each as served: the newest (up to \`to\`), or with \`from\` ` +
      `the ${MAX_POINTS} from that day. When there were more, \`mcpCut\` says so: \`matched\` (how many), the days shown, ` +
      '`monthEnds` (the last point of every other month, the whole history\'s shape) and `narrow`. The item\'s ' +
      '`summary`, `from`, `historyFrom` and `date` describe every point served (its count too; `date` is the last day ' +
      'served), `knowableAt` is when the series as read became knowable (one time for all of it, at or after every ' +
      'point, so later than an early window\'s own data), and `values.rank` describes the latest day (null when `to` ' +
      'ends before it). What comes back is `mcpCut.shown` points, `shownFrom` to `shownTo`: date each by its own date. ' +
      ENVELOPE,
    {
      id: z.string().min(1).describe('The series id, e.g. "mvrv".'),
      from: z.string().regex(DAY).optional().describe(`The first day to include, YYYY-MM-DD (then up to ${MAX_POINTS} days from it).`),
      to: z.string().regex(DAY).optional().describe('The last day to include, YYYY-MM-DD.'),
    },
    async ({ id, from, to }) => {
      try { return reply(boundedSeries(await client.get(`/series/${encodeURIComponent(id)}`, { from, to }), from)); } catch (error) { return failure(error); }
    },
  );

  server.tool(
    'dwlf_get_occurrences',
    'Every time an on-chain event happened, from DWLF Block (DWLF\'s own data, all history, with or without a key): ' +
      'for each asked type (`onchain.*` ids, up to 20; dwlf_describe_onchain_events finds them), every day it fired, ' +
      'oldest first, with how many days later its opposite followed (`values.endedOn`, `endedBy`, `days`; `running` ' +
      'when it has not yet, `days` then counting to `window.to`). A type with no opposite (a record, a one-off move) ' +
      'has dates alone. For "how many times" and "how long did the last one last", read `byType`: each asked type\'s ' +
      '`count`, the day counting starts (`since`) and `summary`, a line to give as it is; "never" is a `count` of 0 ' +
      'there, never an empty `items`. A type of a family this view does not read is not read: `byType` marks it ' +
      'locked and names the plan. Counts, dates and durations only, never a price. `from` and `to` (both inclusive) ' +
      `pick the days. At most ${MAX_OCCURRENCES} items come back, each whole: every asked type's newest, then the ` +
      'newest of the rest; when there were more, `mcpCut` says so (`matched`, `shownByType`, `narrow`). A refusal ' +
      '`WINDOW_TOO_WIDE` asks for fewer types or a `from` / `to` window. ' + ENVELOPE,
    {
      types: z.array(z.string().min(1)).min(1).max(20)
        .describe('The on-chain event types: exact ids, 1 to 20 (e.g. ["onchain.mvrv.deep_value.enter"]).'),
      from: z.string().regex(DAY).optional().describe('The first day to include, YYYY-MM-DD.'),
      to: z.string().regex(DAY).optional().describe('The last day to include, YYYY-MM-DD: the answer is as of that day.'),
    },
    async ({ types, from, to }) => {
      try { return reply(boundedOccurrences(await client.get('/occurrences', { types: types.join(','), from, to }))); } catch (error) { return failure(error); }
    },
  );

  registerCatalogueTools(server, client, options.catalogueCache ?? memoryCache(CATALOGUE_TTL_MS));
}


/**
 * The catalogue narrowed to `keep` (D4: the scoped selection exception). Every top-level field stays as served except
 * `items` (whole items, in upstream order) and `definitions` (the selected items' own entries, whole). Nothing is
 * rewritten; the release gate's selection check holds it to that (eval/envelope.mjs `selectionFailures`).
 */
const narrowCatalogue = (catalogue: Json, keep: (item: Json) => boolean): Json => {
  const items = (Array.isArray(catalogue.items) ? catalogue.items : []).filter((i): i is Json => isObject(i) && keep(i));
  const ids = new Set(items.map((i) => String(i.id)));
  const definitions = isObject(catalogue.definitions)
    ? Object.fromEntries(Object.entries(catalogue.definitions).filter(([k]) => ids.has(k))) : catalogue.definitions;
  return { ...catalogue, items, definitions };
};

const words = (text: string) => text.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);

const CATALOGUE_TTL_MS = 15 * 60 * 1000;
const MAX_ITEMS = 40;

// The catalogue is 355 KB and changes slowly: by default kept 15 minutes per registration, as the SPT catalogues are.
const memoryCache = (ttlMs: number): CatalogueCache => {
  const kept = new Map<string, { at: number; body: Json }>();
  return {
    get: (key) => { const c = kept.get(key); return c && Date.now() - c.at < ttlMs ? c.body : undefined; },
    set: (key, body) => { kept.set(key, { at: Date.now(), body }); },
  };
};

function registerCatalogueTools(server: McpServer, client: BlockApiClient, cache: CatalogueCache): void {
  // A failed read is never kept, so the next call tries again.
  const catalogueOf = async (): Promise<Json> => {
    const hit = cache.get(client.viewKey);
    if (hit) { return hit; }
    const body = await client.get<Json>('/catalogue');
    cache.set(client.viewKey, body);
    return body;
  };
  server.tool(
    'dwlf_describe_onchain_events',
    'What DWLF Block serves, from its catalogue: every event type (on-chain `onchain.*`, cycles, indicators, levels, ' +
      'COT) and every daily series, with its family, the plan that reads it, how often it has fired and when it last ' +
      'did (names and counts, never values). No arguments gives each family with its counts; `family`, `search` (words ' +
      'in the id, name or definition) or `eventType` (one exact id) gives those items whole, with their definitions. ' +
      'At most 40 items come back; `matched` says how many matched (narrow with `family`, `eventType` or more words). ' +
      'The catalogue-wide `summary` covers every item; an item\'s own `summary` gives its plan status, and its meaning is ' +
      'under its id in `definitions`. For ' +
      'one event type\'s recent occurrences use dwlf_explain_event; for every time an on-chain type happened over all ' +
      'history, and how long each lasted, dwlf_get_occurrences; for a series\' values, dwlf_get_series. ' + ENVELOPE,
    {
      family: z.string().optional().describe('One family, e.g. "cost-basis", "mining", "cycles", "indicators".'),
      search: z.string().optional().describe('Words to find in an id, name or definition, e.g. "hash ribbon".'),
      eventType: z.string().optional().describe('One exact id, e.g. "onchain.sth_sopr.lose".'),
    },
    async ({ family, search, eventType }) => {
      try {
        const catalogue = await catalogueOf();
        if (!family && !search && !eventType) {
          const families: Record<string, { eventTypes: number; series: number; locked: number }> = {};
          for (const item of Array.isArray(catalogue.items) ? catalogue.items : []) {
            if (!isObject(item)) { continue; }
            const f = (families[String(item.family)] ??= { eventTypes: 0, series: 0, locked: 0 });
            if (item.kind === 'series') { f.series += 1; } else { f.eventTypes += 1; }
            if (item.locked === true) { f.locked += 1; }
          }
          return reply({ ...narrowCatalogue(catalogue, () => false), families });
        }
        // Search reads what describes the item (its id, name and own definition), never its `summary`, which on the
        // Free view is plan wording ("needs the Free plan", "locked") shared by hundreds of items.
        const wanted = search ? words(search) : [];
        const definitions = isObject(catalogue.definitions) ? catalogue.definitions : {};
        const narrowed = narrowCatalogue(catalogue, (item) => (!family || item.family === family)
          && (!eventType || item.id === eventType)
          && (!wanted.length || wanted.every((w) => words(`${item.id} ${item.name ?? ''} ${definitions[String(item.id)] ?? ''}`).includes(w))));
        if (!(narrowed.items as Json[]).length) {
          const known = [...new Set((Array.isArray(catalogue.items) ? catalogue.items : []).filter(isObject).map((i) => String(i.family)))].sort();
          return { content: [{ type: 'text' as const, text: `Nothing in the Block catalogue matches${family ? ` family "${family}"` : ''}${search ? ` "${search}"` : ''}${eventType ? ` id "${eventType}"` : ''}. Families: ${known.join(', ')}. Call with no arguments for each family's counts.` }], isError: true };
        }
        const matched = (narrowed.items as Json[]).length;
        if (matched <= MAX_ITEMS) { return reply({ ...narrowed, matched }); }
        // Too many to hand an agent whole: the first MAX_ITEMS in catalogue order, and the count, so nothing is hidden.
        const shown = new Set((narrowed.items as Json[]).slice(0, MAX_ITEMS).map((i) => String(i.id)));
        return reply({ ...narrowCatalogue(catalogue, (item) => shown.has(String(item.id))), matched, shown: MAX_ITEMS });
      } catch (error) { return failure(error); }
    },
  );

  server.tool(
    'dwlf_explain_event',
    'One event type from DWLF Block\'s catalogue, by exact id: its definition, family, the plan that reads it, how ' +
      'often it has fired and when it last did, plus `occurrences`: its events over the view (without `from`, the last ' +
      '30 days; without a key, nothing earlier, and with a key `from` reaches back as far as the plan\'s history; ' +
      'narrow with `from` / `to`), as the Block API gave them. ' +
      capSentence('`occurrences.mcpCut`', '`from` / `to`') + 'If the occurrences could not be read, ' +
      '`occurrencesUnavailable` says why instead: never read that as "it has not fired". For every time an on-chain ' +
      'type happened over all history (counts and how long each lasted), use dwlf_get_occurrences. Use ' +
      'dwlf_describe_onchain_events to find an id. ' + ENVELOPE,
    {
      eventType: z.string().min(1).describe('One exact event type id, e.g. "onchain.sth_sopr.lose".'),
      from: z.string().regex(DAY).optional().describe('The first day of occurrences to include, YYYY-MM-DD.'),
      to: z.string().regex(DAY).optional().describe('The last day of occurrences to include, YYYY-MM-DD.'),
    },
    async ({ eventType, from, to }) => {
      try {
        const catalogue = await catalogueOf();
        const narrowed = narrowCatalogue(catalogue, (item) => item.id === eventType);
        const [item] = narrowed.items as Json[];
        if (!item) {
          return { content: [{ type: 'text' as const, text: `No event type "${eventType}" in the Block catalogue. Find one with dwlf_describe_onchain_events.` }], isError: true };
        }
        if (item.kind === 'series') {
          return { content: [{ type: 'text' as const, text: `"${eventType}" is a series, not an event type: read it with dwlf_get_series.` }], isError: true };
        }
        try {
          return reply({ ...narrowed, occurrences: boundedEvents(await client.get('/events', { types: eventType, from, to }), 'from or to') });
        } catch (error) {
          // The definition still answers; the occurrences read failing is said, never read as "it has not fired".
          return reply({ ...narrowed, occurrencesUnavailable: error instanceof BlockApiError ? error.message : String(error) });
        }
      } catch (error) { return failure(error); }
    },
  );
}
