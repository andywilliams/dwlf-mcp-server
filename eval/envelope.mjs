/**
 * Charter check 4 (DWLF-804, WP7): the Block envelope, as this repo checks it. Pure functions, no I/O.
 *
 *   - `requiredFrom(openapi)`: the `required` lists the Block API's OWN published OpenAPI gives for a data route's
 *     envelope and its items. This repo keeps no copy of the field list, so a field the Block API adds or renames
 *     needs no edit here.
 *   - `envelopeFailures(body, required, { family })`: what a data-route body is missing, plus the `knowableAt` value
 *     rules (DWLF-853, live 16-Nov): no item later than the envelope, the envelope the latest item's and no later than
 *     `asOf`, a reading exactly the latest time its values show (its state's start `values.sinceKnowableAt`, its
 *     measurements' knowable times, the close of each day it shows; only no earlier with a `distancePct` gap)
 *     (DWLF-955), an event no earlier than its date, and on conditions (where the Block API promises it: "never the
 *     time of the request") no item at `asOf`.
 *   - `containmentFailures(result, pages)`: invariant 2's pass-through rule. A tool's result keeps the first upstream
 *     page's top-level fields unchanged and holds every item of every page whole. Extra keys are allowed (additive
 *     enrichment); dropping, renaming or rewriting an upstream field fails. Auto-pagination as SPT's events tool does
 *     it (page 1's `cursor` rewritten, items sliced to `limit`) does NOT pass: whether a Block-backed tool may merge
 *     pages is open for WP4 (design doc §2).
 */
import { isDeepStrictEqual } from 'node:util';

/** The data routes (charter §2: catalogue, conditions, events, series; occurrences since DWLF-980), by path, under /v1 or /public/v1. */
export const DATA_ROUTE = /^\/(?:public\/)?v1\/(catalogue|conditions|events|occurrences|series\/[^/]+)$/;
/** The route family of a Block API path ('catalogue' | 'conditions' | 'events' | 'occurrences' | 'series'), or null for any other path. */
export const dataFamily = (path) => {
  const m = DATA_ROUTE.exec(path);
  return m ? m[1].split('/')[0] : null;
};

const deref = (doc, node) => {
  let n = node;
  for (let i = 0; n && n.$ref && i < 20; i += 1) {
    n = n.$ref.replace(/^#\//, '').split('/').reduce((o, k) => (o ? o[k] : undefined), doc);
  }
  return n || {};
};
/** Every `required` name a schema imposes, through `$ref` and `allOf`. */
const requiredOf = (doc, schema) => {
  const s = deref(doc, schema);
  return [...new Set([...(s.required || []), ...(s.allOf || []).flatMap((part) => requiredOf(doc, part))])];
};
/** The properties a schema declares, through `$ref` and `allOf`. */
const propertiesOf = (doc, schema) => {
  const s = deref(doc, schema);
  return Object.assign({}, ...(s.allOf || []).map((part) => propertiesOf(doc, part)), s.properties || {});
};

/**
 * From the Block API's OpenAPI: for each data route (as its path template), the envelope's required fields and the
 * fields EVERY item variant requires (an item is one of OpenItem / LockedItem, so only what both require is checked).
 */
export const requiredFrom = (openapi) => {
  const routes = {};
  for (const [path, ops] of Object.entries(openapi.paths || {})) {
    const family = dataFamily(path.replace(/\{[^}]+\}/g, 'x'));
    const schema = ops.get?.responses?.['200']?.content?.['application/json']?.schema;
    if (!family || !schema) { continue; }
    const itemSchema = deref(openapi, propertiesOf(openapi, schema).items).items;
    const variants = itemSchema ? (deref(openapi, itemSchema).oneOf || [itemSchema]) : [];
    const perVariant = variants.map((v) => requiredOf(openapi, v));
    const item = perVariant.length ? perVariant.reduce((a, b) => a.filter((k) => b.includes(k))) : [];
    routes[path] = { family, envelope: requiredOf(openapi, schema), item };
  }
  return routes;
};
/** The required lists for a concrete request path, matched against the OpenAPI path templates. */
export const requiredForPath = (routes, path) => {
  for (const [template, req] of Object.entries(routes)) {
    const re = new RegExp(`^${template.replace(/[.*+?^$()|[\]\\]/g, '\\$&').replace(/\\?\{[^}]+\\?\}/g, '[^/]+')}$`);
    if (re.test(path)) { return req; }
  }
  return null;
};

const time = (v) => (typeof v === 'string' && v ? Date.parse(v) : NaN);

/** The fields the Block API's OpenAPI requires that a data-route body lacks (the Block API's own rule). */
export const requiredFailures = (body, required) => {
  if (!body || typeof body !== 'object' || Array.isArray(body)) { return ['the body is not an object']; }
  const failures = [];
  for (const k of required.envelope) { if (!(k in body)) { failures.push(`envelope: no \`${k}\``); } }
  (Array.isArray(body.items) ? body.items : []).forEach((item, i) => {
    for (const k of required.item) { if (!item || !(k in item)) { failures.push(`items[${i}] (${item?.id ?? '?'}): no \`${k}\``); } }
  });
  return failures;
};

const DAY_MS = 86_400_000;
/** When a daily bar dated `date` (YYYY-MM-DD) closed: the next day's 00:00 UTC. */
const dayClose = (date) => Date.parse(`${date.slice(0, 10)}T00:00:00Z`) + DAY_MS;
/** A shown measurement's own knowable time, and the day it was measured on (Block's `readingKnowableAt` reads these). */
const MEASURED_AT = ['levelKnowableAt', 'valueKnowableAt'];
const MEASURED_ON = ['levelDate', 'valueDate'];

/**
 * A reading's own time against what it shows (Block API DWLF-955, dwlf-block-api charter invariant 14; its
 * `readingKnowableAt`). An item's `knowableAt` is when its reading became knowable; `values.sinceKnowableAt` is when its
 * state began. The reading is the latest of: the state's start, the close of `since`, the close of each measurement's
 * day (`levelDate`, `valueDate`) and each measurement's own knowable time (`levelKnowableAt`, `valueKnowableAt`). So it
 * is exactly that latest time, except with a gap to the close shown (`distancePct`, measured on the card's data day,
 * which the item doesn't carry), when it is no earlier. A time later than that (the DWLF-853 class: a reading dated
 * at read time) or earlier is refused. The fields are Block's own list; a dated measurement Block adds later makes
 * the reading later than this copy expects, so it is refused, naming this copy, until the list here gains it.
 * No start recorded (`sinceKnowableAt` null or absent): nothing here to check against.
 */
const readingFailures = (item, at, where) => {
  const values = item.values;
  if (!values || typeof values !== 'object' || values.sinceKnowableAt == null) { return []; }
  const failures = [];
  const floors = [['values.sinceKnowableAt', values.sinceKnowableAt, time(values.sinceKnowableAt)]];
  for (const k of MEASURED_AT) { if (values[k] != null) { floors.push([`values.${k}`, values[k], time(values[k])]); } }
  for (const k of ['since', ...MEASURED_ON]) { if (typeof values[k] === 'string') { floors.push([`the close of values.${k}`, values[k], dayClose(values[k])]); } }
  let latest = -Infinity;
  for (const [name, raw, floor] of floors) {
    if (Number.isNaN(floor)) { failures.push(`${where}: \`${name.replace(/^the close of /, '')}\` ${raw} is not a time or a date`); continue; }
    latest = Math.max(latest, floor);
    if (at < floor) { failures.push(`${where}: \`knowableAt\` ${item.knowableAt} is before ${name} (${raw})`); }
  }
  if (!failures.length && typeof values.distancePct !== 'number' && at > latest) {
    failures.push(`${where}: \`knowableAt\` ${item.knowableAt} is later than the latest time its values show (${new Date(latest).toISOString()}): ` +
      'a reading dated after what it rests on, or a dated measurement this copy does not list yet (eval/envelope.mjs MEASURED_AT / MEASURED_ON)');
  }
  return failures;
};

/**
 * The knowableAt rules a body breaks. These are THIS repo's reading of DWLF-853 (the Block API publishes them as prose
 * in its OpenAPI descriptions, not as a schema), so a failure may be the Block API's regression or this copy gone stale:
 * fixture-server reports them apart from `requiredFailures` so whoever is recording can tell which.
 */
export const knowableAtFailures = (body, { family } = {}) => {
  if (!body || typeof body !== 'object' || Array.isArray(body)) { return []; }
  const failures = [];
  const items = Array.isArray(body.items) ? body.items : [];
  const asOf = time(body.asOf);
  const top = time(body.knowableAt);
  if ('knowableAt' in body && Number.isNaN(top)) { failures.push('envelope: `knowableAt` is not a time'); }
  if (!Number.isNaN(top) && !Number.isNaN(asOf) && top > asOf) { failures.push(`envelope: \`knowableAt\` ${body.knowableAt} is later than \`asOf\` ${body.asOf}`); }
  let latest = NaN;
  items.forEach((item, i) => {
    if (!item || !('knowableAt' in item)) { return; }
    const at = time(item.knowableAt);
    const where = `items[${i}] (${item.id ?? '?'})`;
    if (Number.isNaN(at)) { failures.push(`${where}: \`knowableAt\` is not a time`); return; }
    latest = Number.isNaN(latest) ? at : Math.max(latest, at);
    if (!Number.isNaN(top) && at > top) { failures.push(`${where}: \`knowableAt\` ${item.knowableAt} is later than the envelope's ${body.knowableAt}`); }
    if (family === 'conditions' && at === asOf) { failures.push(`${where}: \`knowableAt\` is the response's \`asOf\` (the request time), not when its reading became knowable`); }
    failures.push(...readingFailures(item, at, where));
    if ((family === 'events' || family === 'occurrences') && typeof item.date === 'string' && at < Date.parse(`${item.date.slice(0, 10)}T00:00:00Z`)) {
      failures.push(`${where}: \`knowableAt\` ${item.knowableAt} is before the event's date ${item.date}`);
    }
  });
  // Occurrences are the exception the Block API documents: "the answer is knowable from the read" (it lists every
  // day back to 2009, so no item's time stands for the whole), so only the rules above apply to its envelope.
  if (family !== 'occurrences' && !Number.isNaN(latest) && !Number.isNaN(top) && latest !== top) {
    failures.push(`envelope: \`knowableAt\` ${body.knowableAt} is not the latest item's (${new Date(latest).toISOString()})`);
  }
  return failures;
};

/** Both: what a data-route body breaks. Empty = the body passes. */
export const envelopeFailures = (body, required, options = {}) => [...requiredFailures(body, required), ...knowableAtFailures(body, options)];

/**
 * Invariant 2's pass-through, by containment. `result`: the parsed JSON a tool gave the agent. `pages`: the upstream
 * bodies it fetched, in order. Empty = every upstream field reached the agent unchanged.
 */
export const containmentFailures = (result, pages) => {
  const failures = [];
  if (!pages.length) { return ['no upstream page to compare with']; }
  if (!result || typeof result !== 'object') { return ['the tool result is not a JSON object']; }
  failures.push(...topLevelFailures(result, pages[0]));
  const got = Array.isArray(result.items) ? result.items : [];
  pages.forEach((page, p) => (page.items || []).forEach((item, i) => {
    const whole = got.some((g) => g && typeof g === 'object' && Object.entries(item).every(([k, v]) => k in g && isDeepStrictEqual(g[k], v)));
    if (!whole) { failures.push(`page ${p} item ${i} (${item?.id ?? '?'}) is missing or altered`); }
  }));
  return failures;
};

/**
 * The selecting tools' scoped exception (DWLF-876 D4; dwlf_get_events since DWLF-943): a SELECTION of the first page,
 * never a rewrite. Its top-level fields are unchanged except `items` (each one whole, equal to an upstream item) and
 * keyed maps the tool narrowed (each kept entry equal to the upstream entry: `definitions`). Every later page (a nested
 * body, e.g. dwlf_explain_event's `occurrences`) appears as one top-level value, whole or a selection of it by this
 * same rule. Extra keys are allowed. Empty = it passes.
 */
export const selectionFailures = (result, pages) => {
  if (!pages.length) { return ['no upstream page to compare with']; }
  if (!result || typeof result !== 'object') { return ['the tool result is not a JSON object']; }
  const failures = [];
  const page0 = pages[0];
  const isMap = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
  for (const [k, v] of Object.entries(page0)) {
    if (k === 'items') { continue; }
    if (!(k in result)) { failures.push(`dropped \`${k}\``); continue; }
    if (isDeepStrictEqual(result[k], v)) { continue; }
    // Only `definitions` may be narrowed, and only to the selected items' own entries (the charter's scoped rule).
    const ids = new Set((Array.isArray(result.items) ? result.items : []).map((i) => String(i?.id)));
    if (k === 'definitions' && isMap(v) && isMap(result[k]) && Object.entries(result[k]).every(([ek, ev]) => ids.has(ek) && ek in v && isDeepStrictEqual(ev, v[ek]))
      && [...ids].every((id) => !(id in v) || id in result[k])) { continue; }
    failures.push(`changed \`${k}\` (neither as served nor whole entries of it)`);
  }
  const upstreamItems = Array.isArray(page0.items) ? page0.items : [];
  (Array.isArray(result.items) ? result.items : []).forEach((item, i) => {
    if (!upstreamItems.some((u) => isDeepStrictEqual(u, item))) { failures.push(`items[${i}] (${item?.id ?? '?'}) is not an upstream item, whole`); }
  });
  // A nested body appears whole, or, only when it was cut (an events body past the cap, DWLF-943), as a selection of it
  // by this same rule that says so: fewer items than upstream, as many as its `mcpCut.shown`, and `mcpCut.matched` the
  // upstream count.
  const cutFrom = (v, page) => Array.isArray(page?.items) && isMap(v) && Array.isArray(v.items) && isMap(v.mcpCut)
    && v.items.length < page.items.length && v.items.length === v.mcpCut.shown && v.mcpCut.matched === page.items.length
    && !selectionFailures(v, [page]).length;
  pages.slice(1).forEach((page, p) => {
    const kept = (v) => isDeepStrictEqual(v, page) || cutFrom(v, page);
    if (!Object.values(result).some(kept)) { failures.push(`page ${p + 1} does not appear whole in the result`); }
  });
  return failures;
};

/** Every field of `page` but `items` (and any in `skip`) is in `result`, unchanged. */
const topLevelFailures = (result, page, skip = []) => Object.entries(page).flatMap(([k, v]) => {
  if (k === 'items' || skip.includes(k)) { return []; }
  if (!(k in result)) { return [`dropped \`${k}\``]; }
  return isDeepStrictEqual(result[k], v) ? [] : [`changed \`${k}\``];
});

/** Each `marks` entry is one of `outside`, in order (a subsequence). */
const isSubsequence = (marks, outside) => {
  let n = 0;
  for (const p of marks) {
    while (n < outside.length && !isDeepStrictEqual(outside[n], p)) { n += 1; }
    if (n === outside.length) { return false; }
    n += 1;
  }
  return true;
};

/** `run` is a contiguous run of `all` and, when shorter, `cut` says so and its `monthEnds` lie outside the run. */
const pointsRunFailures = (all, run, cut) => {
  const at = all.findIndex((p) => isDeepStrictEqual(p, run[0]));
  const contiguous = run.length === 0 ? all.length === 0 : at >= 0 && isDeepStrictEqual(all.slice(at, at + run.length), run);
  if (!contiguous) { return ['values.points is not a contiguous run of the upstream points']; }
  if (run.length === all.length) { return []; }
  const failures = [];
  if (!cut || cut.matched !== all.length || cut.shown !== run.length) { failures.push('a cut series does not say so in mcpCut (matched, shown)'); }
  const outside = [...all.slice(0, at), ...all.slice(at + run.length)];
  if (!isSubsequence(Array.isArray(cut?.monthEnds) ? cut.monthEnds : [], outside)) { failures.push('monthEnds is not upstream points outside the run, in order'); }
  return failures;
};

/**
 * dwlf_get_series' scoped exception (DWLF-977, the DWLF-943 follow-up): a long series is cut to a run of its points,
 * never rewritten. Every top-level field is as served; the one item is the upstream item whole except
 * `values.points`, a contiguous run of the upstream points (each whole, in order), with every other `values` field as
 * served. When cut, `mcpCut` says so: `matched` the upstream count, `shown` the run's length, and its `monthEnds` whole
 * upstream points outside the run, in order. An uncut answer passes as it is. Extra top-level keys are allowed.
 */
export const seriesCutFailures = (result, pages) => {
  if (pages.length !== 1) { return [`expected one upstream page, got ${pages.length}`]; }
  if (!result || typeof result !== 'object') { return ['the tool result is not a JSON object']; }
  const [page] = pages;
  const failures = topLevelFailures(result, page);
  const up = Array.isArray(page.items) ? page.items : [];
  const got = Array.isArray(result.items) ? result.items : [];
  if (up.length !== 1 || got.length !== 1) { return isDeepStrictEqual(got, up) ? failures : [...failures, 'items changed (only a one-item series may be cut)']; }
  const [u] = up; const [g] = got;
  if (!g || typeof g !== 'object') { return [...failures, 'the item is not an object']; }
  failures.push(...topLevelFailures(g, u, ['values']).map((f) => `item: ${f}`));
  if (Object.keys(g).some((k) => !(k in u))) { failures.push('the item gained a field'); }
  const uv = u.values || {}; const gv = g.values || {};
  failures.push(...topLevelFailures(gv, uv, ['points']).map((f) => `values: ${f}`));
  failures.push(...pointsRunFailures(Array.isArray(uv.points) ? uv.points : [], Array.isArray(gv.points) ? gv.points : [], result.mcpCut));
  return failures;
};
