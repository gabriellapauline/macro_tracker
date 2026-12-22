import { BotError } from "grammy";
import { ApiError } from "@google/genai";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { ModelBusyError } from "../src/core/model-usage-report.ts";
import type { ModelPort } from "../src/core/model-port.ts";
import { reportModelUsage } from "../src/core/model-usage-report.ts";
import { modelFromEnv, type ModelProviders } from "../src/model/model-from-env.ts";
import { APOLOGY, eventually, fakeTelegramBot, textUpdate } from "./fake-telegram.ts";
import { createRecordingTestBot, privatePhoto, privateText } from "./harness.ts";

const ALICE = 111;
const now = new Date("2026-12-04T05:00:00Z");

const BURGER = { name: "Burger", quantity: "1", protein: 20, carbohydrate: 40, fat: 20, calories: 500, kind: "generic" as const, servings: 1 };
const entry = (name: string) => ({ ...BURGER, name });

/** Answers every call with a meal named after the provider, reporting what a real provider would. */
function answering(provider: "gemini" | "anthropic", calls: string[] = []): ModelPort {
  const report = () =>
    provider === "anthropic"
      ? reportModelUsage({ provider, model: "claude-haiku-5-5", inputTokens: 1000, outputTokens: 200 })
      : reportModelUsage({ provider, model: "fake-gemini", inputTokens: 100, outputTokens: 50 });
  return {
    splitMeal: async () => (calls.push(`${provider}:splitMeal`), report(), { kind: "meal", foodEntries: [entry(provider)] }),
    readEdit: async () => (calls.push(`${provider}:readEdit`), report(), { kind: "unclear" }),
    readLabel: async () => (calls.push(`${provider}:readLabel`), report(), null),
    findOfficialFacts: async () => (calls.push(`${provider}:findOfficialFacts`), null),
  };
}

/** A Gemini that fails every call with `error`. */
function failing(error: unknown, calls: string[] = []): ModelPort {
  const fail = (name: string) => async (): Promise<never> => {
    calls.push(`gemini:${name}`);
    throw error;
  };
  return { splitMeal: fail("splitMeal"), readEdit: fail("readEdit"), readLabel: fail("readLabel"), findOfficialFacts: fail("findOfficialFacts") };
}

const apiError = (status: number) => new ApiError({ message: `status ${status}`, status });

function providersOf(gemini: ModelPort, anthropic: ModelPort, made: string[] = []): ModelProviders {
  return {
    gemini: () => (made.push("gemini"), gemini),
    anthropic: () => (made.push("anthropic"), anthropic),
  };
}

const ENV = { GEMINI_API_KEY: "g", ANTHROPIC_API_KEY: "a" };
const EDIT = {
  foodEntry: { name: "Rice", quantity: "1 bowl", protein: 4, carbohydrate: 45, fat: 1, calories: 200, source: "estimate" as const },
  otherFoodEntries: [],
  mealDay: "2026-12-04",
  today: "2026-12-04",
  text: "half",
};

async function mealFrom(model: ModelPort): Promise<string | undefined> {
  const reading = await model.splitMeal({ text: "a burger" });
  return reading.kind === "meal" ? reading.foodEntries[0]?.name : undefined;
}

let warn: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  warn = vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => warn.mockRestore());

describe("falling back to Anthropic when Gemini fails", () => {
  it.each([
    ["a 503", apiError(503)],
    ["a 500", apiError(500)],
    ["a 429", apiError(429)],
    ["a timeout", Object.assign(new Error("timed out"), { name: "TimeoutError" })],
    ["an abort", Object.assign(new Error("aborted"), { name: "AbortError" })],
    ["a network error", Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNRESET" } })],
  ])("answers %s on Anthropic, for every method but search", async (_, error) => {
    const calls: string[] = [];
    const model = modelFromEnv(ENV, providersOf(failing(error, calls), answering("anthropic", calls)));

    expect(await mealFrom(model)).toBe("anthropic");
    expect(await model.readEdit(EDIT)).toEqual({ kind: "unclear" });
    expect(await model.readLabel({ image: { mimeType: "image/jpeg", data: new Uint8Array() }, text: "" })).toBeNull();
    expect(calls).toEqual([
      "gemini:splitMeal", "anthropic:splitMeal",
      "gemini:readEdit", "anthropic:readEdit",
      "gemini:readLabel", "anthropic:readLabel",
    ]);
  });

  it("does not retry a 400, a 404, a schema error or an unknown error", async () => {
    for (const error of [apiError(400), apiError(404), apiError(403), new z.ZodError([]), new SyntaxError("bad json"), new Error("no text")]) {
      const calls: string[] = [];
      const model = modelFromEnv(ENV, providersOf(failing(error, calls), answering("anthropic", calls)));
      await expect(mealFrom(model)).rejects.toBe(error);
      expect(calls).toEqual(["gemini:splitMeal"]);
    }
  });

  it("retries once only: a failing Anthropic fallback throws its own error", async () => {
    const calls: string[] = [];
    const anthropicError = new Error("anthropic down");
    const model = modelFromEnv(ENV, providersOf(failing(apiError(503), calls), failing(anthropicError, calls)));
    await expect(mealFrom(model)).rejects.toBe(anthropicError);
    expect(calls).toEqual(["gemini:splitMeal", "gemini:splitMeal"]);
  });

  it("does nothing without ANTHROPIC_API_KEY", async () => {
    const made: string[] = [];
    const calls: string[] = [];
    const model = modelFromEnv({ GEMINI_API_KEY: "g" }, providersOf(failing(apiError(503), calls), answering("anthropic", calls), made));
    await expect(mealFrom(model)).rejects.toThrow("status 503");
    expect(made).toEqual(["gemini"]);
    expect(calls).toEqual(["gemini:splitMeal"]);
  });

  it("does nothing with MODEL_FALLBACK=off, in any case", async () => {
    for (const off of ["off", " OFF "]) {
      const made: string[] = [];
      const model = modelFromEnv({ ...ENV, MODEL_FALLBACK: off }, providersOf(failing(apiError(503)), answering("anthropic"), made));
      await expect(mealFrom(model)).rejects.toThrow("status 503");
      expect(made).toEqual(["gemini"]);
    }
  });

  it("is not added when Anthropic already answers everything", async () => {
    const calls: string[] = [];
    const model = modelFromEnv({ ...ENV, MODEL_PROVIDER: "anthropic" }, providersOf(answering("gemini"), failing(apiError(503), calls)));
    await expect(mealFrom(model)).rejects.toThrow("status 503");
    expect(calls).toEqual(["gemini:splitMeal"]); // the one Anthropic provider is the primary, with nothing behind it
  });

  it("leaves Official Source search on its own provider, with no fallback", async () => {
    const calls: string[] = [];
    const model = modelFromEnv({ ...ENV, SEARCH_PROVIDER: "gemini" }, providersOf(failing(apiError(503), calls), answering("anthropic", calls)));
    await expect(model.findOfficialFacts({ name: "Big Mac" })).rejects.toThrow("status 503");
    expect(calls).toEqual(["gemini:findOfficialFacts"]);
  });

  it("rejects an unknown MODEL_FALLBACK value", () => {
    expect(() => modelFromEnv({ ...ENV, MODEL_FALLBACK: "maybe" }, providersOf(answering("gemini"), answering("anthropic")))).toThrow(
      /Unknown MODEL_FALLBACK: maybe/,
    );
  });
});

describe("the fallback and the daily limits", () => {
  async function botWith(gemini: ModelPort, anthropic: ModelPort, options: { usd?: number; usdTotal?: number; calls?: number } = {}) {
    const model = modelFromEnv(ENV, providersOf(gemini, anthropic));
    const made = await createRecordingTestBot({}, {
      model,
      anthropicUsdPerUserPerDay: options.usd,
      anthropicUsdPerDayTotal: options.usdTotal,
      modelCallsPerDay: options.calls,
    });
    const rows = () =>
      made.db.query<{ provider: string; kind: string; cost_micros: number }>(
        `SELECT provider, kind, cost_micros::int FROM model_calls ORDER BY id`,
      ).then((r) => r.rows);
    const calls = () => made.db.query<{ calls: number }>(`SELECT calls FROM model_usage`).then((r) => r.rows.map((x) => x.calls));
    return { ...made, rows, calls };
  }

  it("counts a failed Gemini attempt and the fallback as two model calls, and records the fallback's real cost", async () => {
    const { bot, rows, calls } = await botWith(failing(apiError(503)), answering("anthropic"));

    const replies = await bot.handle(privateText(ALICE, "a burger"), now);

    expect(replies[0]!.text).toContain("anthropic");
    expect(await calls()).toEqual([2]);
    // 1,000 in at $0.10/MTok (100) + 200 out at $0.50/MTok (100)
    expect(await rows()).toEqual([{ provider: "anthropic", kind: "meal", cost_micros: 200 }]);
  });

  it("logs each fallback with its reason, model and cost", async () => {
    const { bot } = await botWith(failing(apiError(503)), answering("anthropic"));
    await bot.handle(privateText(ALICE, "a burger"), now);
    const line = warn.mock.calls.map((c: unknown[]) => c.join(" ")).find((text: string) => text.includes("fallback"));
    expect(line).toMatch(/Gemini 503/);
    expect(line).toContain("claude-haiku-5-5");
    expect(line).toContain("$0.000200");
  });

  it("counts the fallback's cost towards the User's budget", async () => {
    // A fallback's worst case is $0.004048: $0.0042 covers the first, but not the second once the first's $0.0002 is spent.
    const { bot, rows } = await botWith(failing(apiError(503)), answering("anthropic"), { usd: 0.0042 });
    await bot.handle(privateText(ALICE, "a burger"), now);
    await expect(bot.handle(privateText(ALICE, "a burger"), now)).rejects.toBeInstanceOf(ModelBusyError);
    expect((await rows()).filter((r) => r.provider === "anthropic")).toHaveLength(1);
  });

  it("skips the fallback when the User's remaining budget can't cover its worst case", async () => {
    const anthropicCalls: string[] = [];
    const { bot, rows, calls } = await botWith(failing(apiError(503)), answering("anthropic", anthropicCalls), { usd: 0.001 });

    await expect(bot.handle(privateText(ALICE, "a burger"), now)).rejects.toBeInstanceOf(ModelBusyError);

    expect(anthropicCalls).toEqual([]);
    // Only the failed Gemini attempt was counted, and it left a free row.
    expect(await calls()).toEqual([1]);
    expect((await rows()).every((r) => r.cost_micros === 0)).toBe(true);
  });

  it("skips the fallback when the global budget can't cover it", async () => {
    const anthropicCalls: string[] = [];
    const { bot } = await botWith(failing(apiError(503)), answering("anthropic", anthropicCalls), { usdTotal: 0.001 });
    await expect(bot.handle(privateText(ALICE, "a burger"), now)).rejects.toBeInstanceOf(ModelBusyError);
    expect(anthropicCalls).toEqual([]);
  });

  it("gives the User the usual limit reply when the fallback would be over the daily call limit", async () => {
    const anthropicCalls: string[] = [];
    const { bot, calls } = await botWith(failing(apiError(503)), answering("anthropic", anthropicCalls), { calls: 1 });
    const replies = await bot.handle(privateText(ALICE, "a burger"), now);
    expect(replies[0]!.text).toContain("used all 1 of today's AI requests");
    expect(anthropicCalls).toEqual([]);
    expect(await calls()).toEqual([1]);
  });

  it("tells the User Gemini is busy when the fallback is skipped", async () => {
    const { bot } = await botWith(failing(apiError(503)), answering("anthropic"), { usd: 0.001 });
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const telegram = fakeTelegramBot(bot);
    await telegram.bot.init();
    // As the update queue does: a failed update goes to the bot's error handler.
    await telegram.bot.handleUpdate(textUpdate("a burger")).catch((error: BotError) => telegram.bot.errorHandler(error));
    await eventually(() => expect(telegram.sent()).toHaveLength(1));
    errors.mockRestore();
    const text = String(telegram.sent()[0]!.text);
    expect(text).toMatch(/Gemini is busy/);
    expect(text).not.toBe(APOLOGY);
  });
});

describe("review fixes", () => {
  it("retries a body or headers timeout from the network layer", async () => {
    const error = Object.assign(new TypeError("terminated"), { cause: { code: "UND_ERR_BODY_TIMEOUT" } });
    const model = modelFromEnv(ENV, providersOf(failing(error), answering("anthropic")));
    expect(await mealFrom(model)).toBe("anthropic");
  });

  it("lets a skipped fallback in the label step reach the User as Gemini busy, not a second Gemini call", async () => {
    const calls: string[] = [];
    const model = modelFromEnv(ENV, providersOf(failing(apiError(503), calls), answering("anthropic", calls)));
    const made = await createRecordingTestBot({}, { model, anthropicUsdPerUserPerDay: 0.001 });
    await expect(
      made.bot.handle(privatePhoto(ALICE, { mimeType: "image/jpeg", data: new Uint8Array([1]) }), now),
    ).rejects.toBeInstanceOf(ModelBusyError);
    expect(calls).toEqual(["gemini:readLabel"]);
  });
});
