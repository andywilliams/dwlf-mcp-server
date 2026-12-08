import axios, { AxiosInstance, AxiosRequestConfig } from 'axios';

/**
 * Normalize symbol input to DWLF's expected format.
 *
 * Accepts:
 *   BTC, BTC/USD, BTC-USD, btc, btc/usd, BTCUSD, PAAS, AAPL, etc.
 * Returns:
 *   BTC-USD (paired assets) or PAAS / AAPL (stocks — no suffix needed)
 *
 * Stocks/ETFs pass through unchanged. Only known paired assets (crypto and
 * commodity FX like XAU/XAG) get the "-USD" suffix appended.
 *
 * Previous implementation used a KNOWN_STOCKS allow-list, which meant any
 * unknown stock ticker got "-USD" appended and the API rejected it (PAAS, DRD,
 * HMY, NEM, SPY, etc. all failed). The KNOWN_PAIRED list is much narrower
 * and stable — far less maintenance burden than tracking every stock symbol.
 */
const KNOWN_PAIRED = new Set([
  // Crypto majors and common alts
  'BTC', 'ETH', 'SOL', 'ADA', 'DOT', 'LINK', 'UNI', 'AAVE', 'AVAX', 'MATIC',
  'XRP', 'DOGE', 'LTC', 'BCH', 'ATOM', 'FIL', 'NEAR', 'ALGO', 'ICP', 'TRX',
  'XLM', 'XMR', 'INJ', 'OP', 'ARB', 'TIA', 'SEI', 'PEPE', 'SHIB', 'BNB',
  'TON', 'APT', 'SUI', 'STX', 'KAS', 'RNDR', 'FTM', 'HBAR', 'CRO', 'VET',
  // DWLF's own on-chain BTC price (BTCOC/USD, Block): BTCOC and BTCOCUSD mean BTCOC-USD for every tool.
  'BTCOC',
  // Commodity / FX pairs that DWLF treats with the same shape
  'XAU', 'XAG', 'XPT', 'XPD',
  'EUR', 'GBP', 'JPY', 'AUD', 'CAD', 'CHF', 'NZD',
]);

export function normalizeSymbol(input: string): string {
  let s = input.trim().toUpperCase();

  // Already has separator: BTC/USD → BTC-USD, BTC-USD stays.
  if (s.includes('/')) {
    return s.replace('/', '-');
  }
  if (s.includes('-')) {
    return s;
  }

  // Detect concatenated pair: BTCUSD, ETHUSD, etc. Only treat as a pair if
  // the base is in the known-paired list, so a stock like "JPYUSD" (doesn't
  // exist) or oddly-shaped tickers don't get falsely split.
  const pairMatch = s.match(/^([A-Z]{2,5})(USD|USDT|EUR|GBP|BTC|ETH)$/);
  if (pairMatch && KNOWN_PAIRED.has(pairMatch[1])) {
    return `${pairMatch[1]}-${pairMatch[2]}`;
  }

  // Bare paired-asset symbol: BTC → BTC-USD, XAU → XAU-USD.
  if (KNOWN_PAIRED.has(s)) {
    return `${s}-USD`;
  }

  // Default: stock or ETF ticker — pass through as-is.
  return s;
}

/**
 * The plan facts of a refusal (SPT: a DWLF Block plan, quota or family refusal is flat JSON carrying `error`, `family`,
 * `requiredPlan`, `upgradeUrl`, `pricingUrl`), as a suffix on the error message: every tool reports `error.message`,
 * and the agent is told to say which plan unlocks a locked family, so these must reach it, not only the message.
 */
function planFacts(body: unknown): string {
  if (!body || typeof body !== 'object') return '';
  const top = body as Record<string, unknown>;
  // Either envelope: flat (today's SPT refusals) or `{ error: { code, … } }` (the shape the backend is standardising on).
  const nested = top.error && typeof top.error === 'object' ? (top.error as Record<string, unknown>) : {};
  const pick = (k: string) => (typeof top[k] === 'string' && top[k] ? top[k] : typeof nested[k] === 'string' && nested[k] ? nested[k] : undefined);
  const code = typeof top.error === 'string' ? top.error : pick('code');
  const facts = (['family', 'requiredPlan', 'upgradeUrl', 'pricingUrl'] as const)
    .map((k) => [k, pick(k)] as const)
    .filter(([, v]) => v)
    .map(([k, v]) => `${k}=${v}`);
  if (!facts.length) return '';
  return ` [${[code, ...facts].filter(Boolean).join('; ')}]`;
}

export class DWLFClient {
  private http: AxiosInstance;

  /**
   * `options` overrides the environment for one client, so a multi-tenant host could build one client per caller
   * (its one caller, the hosted-MCP spike, DWLF-622, was retired in 0.79.0; kept as recorded debt in the charter). With no options it reads DWLF_API_URL / DWLF_API_KEY, as the stdio server
   * always has. Passing `apiKey` (even as undefined) means "this caller's key": the operator's env key is never
   * used in its place. `timeoutMs` (default 30 s) lets a host keep each request under its gateway's limit.
   */
  constructor(options: { apiKey?: string; baseURL?: string; timeoutMs?: number } = {}) {
    const baseURL = options.baseURL || process.env.DWLF_API_URL || 'https://api.dwlf.co.uk';
    const apiKey = 'apiKey' in options ? options.apiKey : process.env.DWLF_API_KEY;

    if (!apiKey) {
      console.error(
        'Warning: DWLF_API_KEY not set. Authenticated endpoints will fail.\n' +
        'Without a DWLF key, keyless DWLF Block runs with --profile block (see docs/BLOCK.md).'
      );
    }

    this.http = axios.create({
      baseURL: `${baseURL}/v2`,
      headers: {
        'Content-Type': 'application/json',
        ...(apiKey ? { Authorization: `ApiKey ${apiKey}` } : {}),
      },
      timeout: options.timeoutMs ?? 30000,
    });

    // Surface the backend's error message, not just axios's bare "Request
    // failed with status code N". Every request method goes through this.http,
    // so enriching here makes ALL tools report the real reason (e.g. a 400's
    // "skipNote exceeds max length of 500 characters") via their `error.message`
    // catch — instead of an opaque status code the agent has to guess at.
    this.http.interceptors.response.use(
      (response) => response,
      (error) => {
        if (axios.isAxiosError(error) && error.response) {
          const { status, data } = error.response;
          const body = data as unknown;
          let detail: string | undefined;
          if (body && typeof body === 'object') {
            const obj = body as Record<string, any>;
            detail =
              obj.error?.message ||
              obj.message ||
              (typeof obj.error === 'string' ? obj.error : undefined) ||
              JSON.stringify(obj).slice(0, 300);
          } else if (typeof body === 'string' && body.trim()) {
            detail = body.slice(0, 300);
          }
          error.message = `HTTP ${status}${detail ? ` — ${detail}` : ''}${planFacts(body)}`;
        }
        return Promise.reject(error);
      }
    );
  }

  /**
   * Build an Axios request config that strips `undefined` values from query
   * params. Returns `{}` when there are no params so axios doesn't append
   * `?` to the URL. Shared by `get` and `delete` — keep them consistent.
   */
  private buildParamsConfig(params?: Record<string, unknown>): AxiosRequestConfig {
    if (!params) return {};
    const cleanParams: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(params)) {
      if (value !== undefined) {
        cleanParams[key] = value;
      }
    }
    return Object.keys(cleanParams).length > 0 ? { params: cleanParams } : {};
  }

  async get<T = unknown>(
    path: string,
    params?: Record<string, unknown>
  ): Promise<T> {
    const response = await this.http.get<T>(path, this.buildParamsConfig(params));
    return response.data;
  }

  async post<T = unknown>(
    path: string,
    data?: Record<string, unknown>
  ): Promise<T> {
    const response = await this.http.post<T>(path, data);
    return response.data;
  }

  async put<T = unknown>(
    path: string,
    data?: Record<string, unknown>
  ): Promise<T> {
    const response = await this.http.put<T>(path, data);
    return response.data;
  }

  async delete<T = unknown>(
    path: string,
    params?: Record<string, unknown>
  ): Promise<T> {
    const response = await this.http.delete<T>(path, this.buildParamsConfig(params));
    return response.data;
  }

  // DELETE with a request BODY (not query params). Some endpoints read the
  // symbol/tag from the parsed JSON body (e.g. removeSymbolTag) rather than the
  // query string, so `delete()`'s param-only form wouldn't reach them.
  async deleteWithBody<T = unknown>(
    path: string,
    data?: Record<string, unknown>
  ): Promise<T> {
    const response = await this.http.delete<T>(path, { data });
    return response.data;
  }

  async patch<T = unknown>(
    path: string,
    data?: Record<string, unknown>
  ): Promise<T> {
    const response = await this.http.patch<T>(path, data);
    return response.data;
  }
}
