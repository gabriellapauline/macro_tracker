import type { ModelPort } from "../core/model-port.ts";
import { createAnthropicModel } from "./anthropic-model.ts";
import { withFallback } from "./fallback-model.ts";
import { createGeminiModel } from "./gemini-model.ts";

type Env = Record<string, string | undefined>;

/** How each provider's model port is made; real ones by default, fakes in tests. */
export type ModelProviders = {
  gemini: (apiKey: string, options: { searchModel?: string }) => ModelPort;
  anthropic: () => ModelPort;
};

const realProviders: ModelProviders = {
  gemini: (apiKey, options) => createGeminiModel(apiKey, options),
  anthropic: () => createAnthropicModel(),
};

/**
 * MODEL_PROVIDER ("gemini", the default, or "anthropic") answers every model
 * call. SEARCH_PROVIDER, when set, takes over Official Source searches only,
 * e.g. Gemini's free tier for Meals with Anthropic's web search for sources.
 *
 * With Gemini answering and ANTHROPIC_API_KEY set, a Gemini call that fails with a
 * retryable error is retried once on Anthropic (MODEL_FALLBACK=off turns it off).
 */
export function modelFromEnv(env: Env = process.env, providers: ModelProviders = realProviders): ModelPort {
  const made = new Map<string, ModelPort>();
  const make = (setting: string, provider: string): ModelPort => {
    if (provider !== "gemini" && provider !== "anthropic") throw new Error(`Unknown ${setting}: ${provider}`);
    let model = made.get(provider);
    if (!model) {
      model = provider === "anthropic" ? providers.anthropic() : providers.gemini(geminiKey(env, setting), {
        searchModel: env.GEMINI_SEARCH_MODEL || undefined,
      });
      made.set(provider, model);
    }
    return model;
  };

  const fallbackOff = fallbackSetting(env.MODEL_FALLBACK);
  const providerName = setting(env.MODEL_PROVIDER) || "gemini";
  let model = make("MODEL_PROVIDER", providerName);
  if (providerName === "gemini" && !fallbackOff) {
    if (env.ANTHROPIC_API_KEY?.trim()) {
      model = withFallback(model, make("MODEL_FALLBACK", "anthropic"));
      console.log("Gemini calls that fail are retried once on Anthropic (MODEL_FALLBACK=off turns it off)");
    } else {
      console.log("No Anthropic fallback for Gemini: set ANTHROPIC_API_KEY to turn it on");
    }
  }
  const searchProvider = setting(env.SEARCH_PROVIDER);
  if (!searchProvider) return model;
  const search = make("SEARCH_PROVIDER", searchProvider);
  return { ...model, findOfficialFacts: (input) => search.findOfficialFacts(input) };
}

/** MODEL_FALLBACK is "on" (the default) or "off". */
function fallbackSetting(value: string | undefined): boolean {
  const mode = setting(value) || "on";
  if (mode !== "on" && mode !== "off") throw new Error(`Unknown MODEL_FALLBACK: ${mode}`);
  return mode === "off";
}

/** "Anthropic " and "anthropic" name the same provider. */
function setting(value: string | undefined): string {
  return (value ?? "").trim().toLowerCase();
}

function geminiKey(env: Env, setting: string): string {
  const apiKey = env.GEMINI_API_KEY;
  if (!apiKey) throw new Error(`${setting} uses Gemini: set GEMINI_API_KEY (free at https://aistudio.google.com/apikey)`);
  return apiKey;
}
