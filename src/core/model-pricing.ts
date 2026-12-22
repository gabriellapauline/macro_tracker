/** What one provider response used, as the provider reports it. Anything not reported counts as 0. */
export type ModelUsage = {
  provider: "anthropic" | "gemini";
  model: string;
  inputTokens?: number;
  outputTokens?: number;
  cacheCreationTokens?: number;
  cacheReadTokens?: number;
  /** Web searches that ran and were billed; a search that failed with an error isn't. */
  webSearches?: number;
};

/** US dollars per million tokens, and per 1,000 web searches. */
export type Prices = {
  inputPerMTok: number;
  outputPerMTok: number;
  /** Input and output prices for prompts over LONG_PROMPT_TOKENS. */
  longInputPerMTok: number;
  longOutputPerMTok: number;
  webSearchPer1000: number;
};

export const LONG_PROMPT_TOKENS = 100_000;
/** Cache writes cost 1.25x the input price, and cache reads 0.1x. */
const CACHE_WRITE_MULTIPLIER = 1.25;
const CACHE_READ_MULTIPLIER = 0.1;

export const DEFAULT_ANTHROPIC_MODEL = "claude-haiku-5-5";

/** Anthropic's list prices (docs, December 2026). Override with the ANTHROPIC_*_USD_* settings when they change. */
export const DEFAULT_PRICES: Record<string, Prices> = {
  [DEFAULT_ANTHROPIC_MODEL]: {
    inputPerMTok: 0.1,
    outputPerMTok: 0.5,
    longInputPerMTok: 0.5,
    longOutputPerMTok: 2.5,
    webSearchPer1000: 10,
  },
};

/** The env settings that override the default model's prices. */
const PRICE_SETTINGS: [name: string, field: keyof Prices][] = [
  ["ANTHROPIC_INPUT_USD_PER_MTOK", "inputPerMTok"],
  ["ANTHROPIC_OUTPUT_USD_PER_MTOK", "outputPerMTok"],
  ["ANTHROPIC_LONG_INPUT_USD_PER_MTOK", "longInputPerMTok"],
  ["ANTHROPIC_LONG_OUTPUT_USD_PER_MTOK", "longOutputPerMTok"],
  ["ANTHROPIC_WEB_SEARCH_USD_PER_1000", "webSearchPer1000"],
];

/** A non-negative decimal setting such as "0.10"; undefined when unset. Throws on anything else. */
export function usdSetting(name: string, value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  if (!/^\d+(\.\d+)?$/.test(value) || !Number.isFinite(Number(value)) || Number(value) > 1_000_000) {
    throw new Error(`${name} must be an amount in US dollars of 0 or more, like 0.10, got: ${value}`);
  }
  return Number(value);
}

/** Price overrides from env, for the default model; empty settings are unset. */
export function priceOverridesFromEnv(env: Record<string, string | undefined>): Partial<Prices> {
  const overrides: Partial<Prices> = {};
  for (const [name, field] of PRICE_SETTINGS) {
    const value = usdSetting(name, env[name] || undefined);
    if (value !== undefined) overrides[field] = value;
  }
  return overrides;
}

/** The prices for `model`; a model without its own prices is priced like the default one, never as free. */
export function pricesFor(model: string, overrides: Partial<Prices> = {}): Prices {
  const base = DEFAULT_PRICES[model] ?? DEFAULT_PRICES[DEFAULT_ANTHROPIC_MODEL]!;
  return { ...base, ...overrides };
}

/** US dollars to whole millionths of a dollar. */
export function toMicros(usd: number): number {
  return Math.round(usd * 1_000_000);
}

/** What `usage` cost, in millionths of a US dollar, rounded up. Gemini's free tier costs nothing. */
export function costMicros(usage: ModelUsage, overrides: Partial<Prices> = {}): number {
  if (usage.provider !== "anthropic") return 0;
  const prices = pricesFor(usage.model, overrides);
  const input = usage.inputTokens ?? 0;
  const cacheWrite = usage.cacheCreationTokens ?? 0;
  const cacheRead = usage.cacheReadTokens ?? 0;
  const long = input + cacheWrite + cacheRead > LONG_PROMPT_TOKENS;
  const inputPrice = long ? prices.longInputPerMTok : prices.inputPerMTok;
  const outputPrice = long ? prices.longOutputPerMTok : prices.outputPerMTok;
  // A token at $1 per million tokens costs one millionth of a dollar.
  const tokens =
    input * inputPrice +
    cacheWrite * inputPrice * CACHE_WRITE_MULTIPLIER +
    cacheRead * inputPrice * CACHE_READ_MULTIPLIER +
    (usage.outputTokens ?? 0) * outputPrice;
  const searches = (usage.webSearches ?? 0) * prices.webSearchPer1000 * 1000;
  // Trimmed first, so float noise such as 10000.000000000002 doesn't round a whole price up.
  return Math.ceil(Number((tokens + searches).toFixed(6)));
}

/**
 * Room kept for the tokens of one search request (the question, up to 4,096
 * tokens of answer, and the pages the search read), on top of its searches.
 */
export const SEARCH_TOKEN_ALLOWANCE_MICROS = toMicros(0.02);

/**
 * Tokens reserved for each page a search request may fetch. Web pages are capped
 * (max_content_tokens), but Anthropic can't cap a PDF's tokens: a big one costs
 * more than this, and is recorded at what it really cost.
 */
export const FETCH_TOKENS_ALLOWANCE = 40_000;

/** The most one search request can cost: every search it may run, plus the token allowance. */
export function searchWorstCaseMicros(
  request: { model: string; maxSearches: number; maxFetches?: number },
  overrides: Partial<Prices> = {},
): number {
  const searches = costMicros({ provider: "anthropic", model: request.model, webSearches: request.maxSearches }, overrides);
  // Fetching has no fee of its own: what a fetch costs is the tokens of the page it reads, billed as input.
  const fetched = costMicros(
    { provider: "anthropic", model: request.model, inputTokens: (request.maxFetches ?? 0) * FETCH_TOKENS_ALLOWANCE },
    overrides,
  );
  return searches + fetched + SEARCH_TOKEN_ALLOWANCE_MICROS;
}

/** Tokens a fallback call is assumed to send (a prompt and a photo) and the most it may write (the readers' max_tokens). */
const FALLBACK_INPUT_TOKENS_ALLOWANCE = 20_000;
const FALLBACK_OUTPUT_TOKENS_ALLOWANCE = 4096;

/** The most one fallback call to `model` is allowed to cost, reserved before it is made. It has no web search. */
export function fallbackWorstCaseMicros(model: string, overrides: Partial<Prices> = {}): number {
  return costMicros(
    { provider: "anthropic", model, inputTokens: FALLBACK_INPUT_TOKENS_ALLOWANCE, outputTokens: FALLBACK_OUTPUT_TOKENS_ALLOWANCE },
    overrides,
  );
}
