import type { ModelPort } from "../core/model-port.ts";
import { DEFAULT_ANTHROPIC_MODEL } from "../core/model-pricing.ts";
import { beginFallback, ModelBusyError } from "../core/model-usage-report.ts";

/** Network error codes (on an error or its cause) that a second attempt can get past. */
const NETWORK_CODES = new Set(["ECONNRESET", "ECONNREFUSED", "ETIMEDOUT", "EAI_AGAIN", "ENOTFOUND", "EPIPE", "UND_ERR_SOCKET", "UND_ERR_CONNECT_TIMEOUT", "UND_ERR_HEADERS_TIMEOUT", "UND_ERR_BODY_TIMEOUT", "ECONNABORTED", "EHOSTUNREACH", "ENETUNREACH"]);

/**
 * Why `error` is worth a second attempt on another provider, or null when it isn't: only a 5xx, a 429, a
 * timeout or a network error. A 4xx (a bad request would fail again, and cost twice), a schema or validation
 * failure, and anything unrecognised are not retried, so a bug never doubles the spend.
 */
export function retryableReason(error: unknown): string | null {
  if (!(error instanceof Error)) return null;
  const status = (error as { status?: unknown }).status;
  if (typeof status === "number") {
    if (status === 429) return "Gemini 429 (quota)";
    // An outage or overload; 501 and 505 are mismatches Anthropic can't fix.
    if (status === 408 || status === 500 || (status >= 502 && status <= 504)) return `Gemini ${status}`;
    return null;
  }
  if (error.name === "TimeoutError" || error.name === "AbortError") return "Gemini timed out";
  const code = (error as { code?: unknown }).code ?? (error.cause as { code?: unknown } | undefined)?.code;
  if (typeof code === "string" && NETWORK_CODES.has(code)) return `Gemini network error (${code})`;
  if (error instanceof TypeError && error.message === "fetch failed") return "Gemini network error";
  return null;
}

/**
 * Answers with `primary`, and when it fails with a retryable error, once more with `fallback`. The retry asks
 * the bot first (a model call of its own, within the Anthropic budget); without the budget it isn't made and
 * the caller gets a ModelBusyError. Official Source search keeps its own provider and is never retried.
 */
export function withFallback(primary: ModelPort, fallback: ModelPort, fallbackModel = DEFAULT_ANTHROPIC_MODEL): ModelPort {
  const retried =
    <Input, Output>(method: (port: ModelPort) => (input: Input) => Promise<Output>) =>
    async (input: Input): Promise<Output> => {
      try {
        return await method(primary).call(primary, input);
      } catch (error) {
        const reason = retryableReason(error);
        if (!reason) throw error;
        const permit = await beginFallback({ model: fallbackModel, reason });
        if (!permit) throw new ModelBusyError(error);
        try {
          return await method(fallback).call(fallback, input);
        } finally {
          // Never lets a bookkeeping failure replace the fallback's answer.
          await permit.release().catch((error: unknown) => console.error("Couldn't release the fallback's reservation", error));
        }
      }
    };
  return {
    splitMeal: retried((port) => port.splitMeal),
    readEdit: retried((port) => port.readEdit),
    readLabel: retried((port) => port.readLabel),
    findOfficialFacts: (input) => primary.findOfficialFacts(input),
  };
}
