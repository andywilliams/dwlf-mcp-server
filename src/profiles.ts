import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { withHypotheticalNote } from './caveats.js';

/**
 * Tool profiles (DWLF-621). `full` (the default) registers every tool on the DWLF platform (SPT /v2), exactly as
 * before. `block` is DWLF Block's: the Block API tools (BLOCK_API_TOOLS, `src/block/`), keyless or with
 * `DWLF_BLOCK_KEY`, and nothing from the platform. Since 0.79.0 that is its only backend: the platform-backed Block
 * subset (39 tools on SPT, the 0.78 rollback) is gone (DWLF-876, docs/design/block-repoint.md §3 item 4).
 *
 * Selected by `--profile <name>` or `DWLF_TOOL_PROFILE`; the flag wins. An unknown name is a startup error, never a
 * silent fallback to `full`: an agent configured for Block must not quietly get the whole catalogue.
 */
export type ProfileName = 'full' | 'block';

// Profile names are a published contract (server.json `choices`, client configs in docs/BLOCK.md): a name is never
// removed. A retired or split profile keeps its old name as an alias here, mapped to its successor.
const PROFILE_ALIASES: Record<string, ProfileName> = {};

const PROFILE_NAMES: readonly ProfileName[] = ['full', 'block'];

/**
 * Which API a profile reads (DWLF-876, docs/design/block-repoint.md D1): `block` reads the Block API (`block-api`),
 * every other profile the DWLF platform (`spt`). `--block-backend` / `DWLF_BLOCK_BACKEND` no longer chooses: `block-api`
 * is published (the README's keyless set-up) and accepted for good, and `spt` (published as the 0.78 rollback) is
 * accepted with a start-up warning, never an exit (resolveBlockBackend).
 */
export type BlockBackend = 'spt' | 'block-api';

/** The tools `--profile block` offers on the `block-api` backend (the launch set as it lands; D2). */
export const BLOCK_API_TOOLS: ReadonlySet<string> = new Set(['dwlf_get_conditions', 'dwlf_get_events', 'dwlf_get_series',
  'dwlf_get_occurrences', 'dwlf_describe_onchain_events', 'dwlf_explain_event']);

/** The production DWLF Block site. */
export const PRODUCTION_BLOCK_SITE = 'https://block.dwlf.co.uk';

/**
 * The DWLF Block site of the stage a Block API base URL belongs to: `https://api.<site>` → `https://<site>` for a DWLF
 * Block site (`block.dwlf.co.uk`, `block-staging.dwlf.co.uk`, …), so a staging view sends a person to staging's pages.
 * Anything else (a loopback stand-in, another host) gets production's, where real accounts are made. Built here only
 * because the success envelope names no keys, support or terms page (DWLF-899 asks the Block API to) and no build
 * guide (the Block polish backlog asks WP2 for `{renderer, docs}` in responses); once it does, the instructions point
 * to those fields instead.
 */
export function blockSiteFor(apiBase: string): string {
  try {
    const u = new URL(apiBase);
    const site = u.protocol === 'https:' && !u.port ? /^api\.(block(?:-[a-z0-9]+)*\.dwlf\.co\.uk)$/.exec(u.hostname)?.[1] : undefined;
    return site ? `https://${site}` : PRODUCTION_BLOCK_SITE;
  } catch { return PRODUCTION_BLOCK_SITE; }
}

/** The keys page of `apiBase`'s stage: where a person creates a free DWLF Block account's API key. */
export const keysPageFor = (apiBase: string): string => `${blockSiteFor(apiBase)}/account/`;

/**
 * Server instructions for `--profile block` on the `block-api` backend, read against the Block API at `apiBase`, with
 * or without a key (`signedIn`): they say which, so an agent never infers it, and name that stage's keys, support,
 * terms and build-guide pages (`blockSiteFor`; the build guide, Block polish 30-Nov: so an agent asked to draw
 * finds `@dwlf/charting` and the credit rule). Both arguments are required, so no caller can name pages that don't match the API
 * it reads. Worded within the shared banned-terms list.
 */
export const blockApiInstructions = (apiBase: string, signedIn: boolean): string =>
  (signedIn
    ? 'This connection reads DWLF Block with an API key: what it reads follows that key\'s plan. '
    : 'This connection has no API key: it reads DWLF Block\'s public view: events from the last 30 days, the free ' +
      'on-chain series and every occurrence of the free families over all of their history. ') +
  'DWLF Block: Bitcoin conditions, not calls. Start with dwlf_get_conditions for where Bitcoin is now, then ' +
  'dwlf_get_events for what happened and when, dwlf_get_series for one measure over time, and dwlf_get_occurrences ' +
  'for every time an on-chain event happened and how long each lasted. Find an event type or ' +
  'series with dwlf_describe_onchain_events, and read one event type with dwlf_explain_event. Every answer is the ' +
  'Block envelope: lead with its `summary`, give each item\'s `why` and `chartUrl`, and date each fact by its ' +
  '`knowableAt`. An item with `locked: true` is of a family this view does not read: tell your human what it is, ' +
  'when it happened and which plan reads it (`requiredPlan`), and give them `upgradeUrl` (the plans page); `pricingUrl` ' +
  'is the price list for a program, not a page for a person. Never guess a locked value. A `summary` ' +
  'that says "Recent history only" means this view has no key. Tell your human what that summary says about the ' +
  'rest, and offer nothing it doesn\'t. Never offer an account or a key from these instructions alone: only once a ' +
  'summary you have read offers a free account, its API key, from ' +
  `${keysPageFor(apiBase)}, reads the full history. Help: ${blockSiteFor(apiBase)}/support; the terms: ` +
  `${blockSiteFor(apiBase)}/legal/#terms (an error's \`supportUrl\` and \`termsUrl\` name the same pages). ` +
  `To draw anything (a chart, a page, a dashboard of this data), see ${blockSiteFor(apiBase)}/docs/build/ first. ` +
  'Call each item an event, a condition or a reading. Describe ' +
  'states and conditions; never turn them into buy, sell or hold recommendations. Nothing here is scored as a predictor.';

/**
 * Added to the block-api instructions when the stdio server also holds a DWLF platform key (`DWLF_API_KEY`), which
 * these tools never use: a client set up for the platform's Block tools (custom events, alerts) before 0.79.0, whose
 * agent is told where they are now. Worded within the shared banned-terms list.
 */
export const PLATFORM_KEY_NOTE =
  'This connection was also given a DWLF platform key (DWLF_API_KEY), which these tools do not use. If your human set ' +
  'it up for the DWLF platform\'s tools (custom events, alerts), tell them that since version 0.79.0 those are only ' +
  'in the full profile: the same server without --profile block.';

/** What `--block-backend spt` / `DWLF_BLOCK_BACKEND=spt` on `--profile block` now gets: a warning, and the Block API. */
export const SPT_BACKEND_REMOVED =
  'Note: --block-backend spt (DWLF_BLOCK_BACKEND=spt) was removed from --profile block in 0.79.0; starting on the ' +
  'Block API. The DWLF platform\'s tools are in the full profile (run without --profile block).';

/**
 * The backend for `profile`, from `--block-backend X` / `--block-backend=X`, else `DWLF_BLOCK_BACKEND`: `block-api` for
 * `block`, `spt` for every other profile, whatever is named. `warning` is set when `block` was named `spt` (the removed
 * rollback: a config holding it starts, with a warning, never an exit). Throws on an unknown value, and on `block-api`
 * for any profile but `block` (it would otherwise be silently ignored).
 */
export function resolveBlockBackend(argv: readonly string[], env: Record<string, string | undefined>,
  profile: ProfileName): { backend: BlockBackend; warning?: string } {
  let named: string | undefined;
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--block-backend') {
      if (argv[i + 1] === undefined || argv[i + 1].startsWith('--')) throw new Error('--block-backend needs a value (block-api).');
      named = argv[i + 1];
    } else if (argv[i].startsWith('--block-backend=')) named = argv[i].slice('--block-backend='.length);
  }
  const fromEnv = env.DWLF_BLOCK_BACKEND?.trim() ? env.DWLF_BLOCK_BACKEND : undefined;
  const raw = (named ?? fromEnv ?? (profile === 'block' ? 'block-api' : 'spt')).trim().toLowerCase();
  if (raw !== 'spt' && raw !== 'block-api') throw new Error(`Unknown Block backend "${raw}". Use block-api (or leave it out).`);
  if (raw === 'block-api' && profile !== 'block') throw new Error('The block-api backend applies to --profile block only.');
  if (profile === 'block') return raw === 'spt' ? { backend: 'block-api', warning: SPT_BACKEND_REMOVED } : { backend: 'block-api' };
  return { backend: 'spt' };
}

/** The profile named by `--profile X` / `--profile=X`, else `DWLF_TOOL_PROFILE`, else `full`. Throws on an unknown name. */
export function resolveProfile(argv: readonly string[], env: Record<string, string | undefined>): ProfileName {
  let named: string | undefined;
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--profile') {
      // A flag with no value is a broken config, never "use the default".
      if (argv[i + 1] === undefined || argv[i + 1].startsWith('--')) throw new Error('--profile needs a value (full or block).');
      named = argv[i + 1];
    } else if (argv[i].startsWith('--profile=')) named = argv[i].slice('--profile='.length);
  }
  // An empty env var is "unset" (client configs and installers often write optional variables as ""); an empty
  // --profile= is a broken flag and falls through to the unknown-name error.
  const fromEnv = env.DWLF_TOOL_PROFILE?.trim() ? env.DWLF_TOOL_PROFILE : undefined;
  const raw = (named ?? fromEnv ?? 'full').trim().toLowerCase();
  if (raw === 'full' || raw === 'block') return raw;
  if (Object.hasOwn(PROFILE_ALIASES, raw)) return PROFILE_ALIASES[raw];
  throw new Error(`Unknown DWLF tool profile "${raw}". Use one of: ${PROFILE_NAMES.join(', ')}.`);
}

/**
 * A view of `server` for the platform's modules (`registerAll`): it appends the hypothetical note to the tools listed
 * for it (`withHypotheticalNote`). Resources, prompts and everything else pass through unchanged. `registered`
 * collects every tool name offered, so a test can check what exists. `--profile block` never registers through it:
 * its tools are the Block API's (`registerBlockApiTools`).
 */
export function profiledServer(server: McpServer, registered: Set<string> = new Set()): McpServer {
  return new Proxy(server, {
    get(target, prop, receiver) {
      if (prop === 'tool') {
        return (...args: unknown[]) => {
          registered.add(String(args[0]));
          return (target.tool as (...a: unknown[]) => unknown).apply(target, withHypotheticalNote(String(args[0]), args));
        };
      }
      const value = Reflect.get(target, prop, receiver);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}
