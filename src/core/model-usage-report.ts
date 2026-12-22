import { AsyncLocalStorage } from "node:async_hooks";
import type { ModelUsage } from "./model-pricing.ts";

/** Permission for one paid search request; give it back when the request is done and its usage reported. */
export type PaidSearchPermit = { release(): Promise<void> };

/** One paid search request, as asked for before it is sent. */
export type PaidSearchRequest = {
  model: string;
  maxSearches: number;
  /** Most pages or PDFs the request may fetch; their tokens are billed as input. */
  maxFetches?: number;
  /** True for a request that carries on a lookup already under way, which isn't a skipped search when refused. */
  continuation?: boolean;
};

/** A retry of a failed call on Anthropic, as asked for before it is sent. */
export type FallbackRequest = {
  model: string;
  /** Why the first provider's attempt failed, e.g. "Gemini 503"; it goes in the log. */
  reason: string;
};

/**
 * Thrown when a call's fallback to Anthropic was skipped because the User's or everyone's Anthropic budget
 * can't cover its worst case. The User is told the model is busy, not that something broke.
 */
export class ModelBusyError extends Error {
  readonly cause: unknown;
  constructor(cause: unknown) {
    super("The model is busy and the Anthropic fallback is over budget");
    this.cause = cause;
  }
}

/** What the bot offers a model provider while it handles one call. */
export type ModelCallContext = {
  record(usage: ModelUsage): void;
  /**
   * Asks to retry the call on Anthropic: counts it as a model call and reserves its worst-case cost.
   * Null when the Anthropic budget can't cover it; throws ModelLimitReached when the call limit is used up.
   */
  beginFallback(request: FallbackRequest): Promise<PaidSearchPermit | null>;
  /** Null when the User's or everyone's Anthropic budget can't cover the request's worst case. */
  beginPaidSearch(request: PaidSearchRequest): Promise<PaidSearchPermit | null>;
};

/**
 * Set by the bot around every model-port call, so providers report what they
 * used without the port's methods or their callers changing. Outside a bot
 * call (a script, a provider test) there is no context: usage goes nowhere
 * and nothing is limited.
 */
export const modelCallContext = new AsyncLocalStorage<ModelCallContext>();

/** Tells the bot what one response used. Call it once per provider response, as soon as it arrives. */
export function reportModelUsage(usage: ModelUsage): void {
  modelCallContext.getStore()?.record(usage);
}

/**
 * Asks for permission before a paid search request. Null means the budget
 * can't cover it, and the search must be skipped. Always `release` the permit.
 */
export async function beginPaidSearch(request: PaidSearchRequest): Promise<PaidSearchPermit | null> {
  const context = modelCallContext.getStore();
  return context ? context.beginPaidSearch(request) : { release: async () => {} };
}

/**
 * Asks for permission to retry a failed call on Anthropic. Null means the budget can't cover it, and the retry
 * must be skipped. Always `release` the permit once the retry is done, which also logs it.
 */
export async function beginFallback(request: FallbackRequest): Promise<PaidSearchPermit | null> {
  const context = modelCallContext.getStore();
  return context ? context.beginFallback(request) : { release: async () => {} };
}
