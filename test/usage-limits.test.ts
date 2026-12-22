import { describe, expect, it } from "vitest";
import type { FoodEntryEstimate, OfficialFacts } from "../src/core/model-port.ts";
import { createModelLimit } from "../src/core/model-limit.ts";
import { costMicros, searchWorstCaseMicros } from "../src/core/model-pricing.ts";
import { formatUsd } from "../src/core/replies.ts";
import { runConfigFromEnv } from "../src/run-config.ts";
import {
  createRecordingTestBot,
  fakeAnthropicClient,
  fakeOfficialFacts,
  modelWithAnthropicSearch,
  privateText,
  scriptedModel,
  withProfile,
  type FakeAnthropicUsage,
} from "./harness.ts";

const OWNER = 900;
const ALICE = 111;
const BOB = 222;
const now = new Date("2026-12-04T05:00:00Z");

function fact(brand: string, product: string, calories: number): OfficialFacts {
  return {
    brand,
    product,
    serving: "1 burger",
    protein: 20,
    carbohydrate: 40,
    fat: 20,
    calories,
    url: `https://${brand.toLowerCase().replace(/\W+/g, "")}.example/${product.toLowerCase().replace(/\W+/g, "-")}`,
  };
}

const FACTS = [fact("McDonald's", "Big Mac", 563), fact("Burger King", "Whopper", 677), fact("KFC", "Zinger Burger", 450)];

function burger(name: string): FoodEntryEstimate[] {
  return [{ name, quantity: "1 burger", protein: 20, carbohydrate: 40, fat: 20, calories: 500, kind: "restaurant", servings: 1 }];
}

const SCRIPT = {
  "a big mac": burger("McDonald's Big Mac"),
  "a whopper": burger("Burger King Whopper"),
  "a zinger": burger("KFC Zinger Burger"),
  "an unknown": burger("Mystery Bun Burger"),
  "all three": [...burger("McDonald's Big Mac"), ...burger("Burger King Whopper"), ...burger("KFC Zinger Burger")],
};

/**
 * A bot whose Official Source searches run on the real Anthropic model with a fake client, so
 * what a search costs comes from the usage the response reports. Each lookup of the default fake
 * costs 3 searches ($0.03) + 5,000 in / 500 out tokens ($0.00075) + 100 in / 100 out ($0.00006) = $0.03081.
 * Its worst case is 3 x $0.01 + $0.02 = $0.05.
 */
async function usageBot(
  options: { usd?: number; usdTotal?: number; owner?: boolean; usage?: { search?: FakeAnthropicUsage; read?: FakeAnthropicUsage } } = {},
) {
  const anthropic = fakeAnthropicClient(FACTS, options.usage);
  const made = await createRecordingTestBot(SCRIPT, {
    model: modelWithAnthropicSearch(SCRIPT, anthropic.client),
    ownerTelegramId: OWNER,
    anthropicUsdPerUserPerDay: options.usd,
    anthropicUsdPerDayTotal: options.usdTotal,
  });
  for (const [id, name] of [[ALICE, "Alice"], [BOB, "Bob"]] as const) {
    await made.db.query(`INSERT INTO users (telegram_id, first_name, admitted_at) VALUES ($1, $2, now())`, [id, name]);
  }
  return { ...made, requests: anthropic.requests };
}

const NAMES: Record<number, string> = { [OWNER]: "Owner", [ALICE]: "Alice", [BOB]: "Bob" };

/** Sent with the sender's Telegram first name, which the bot keeps up to date. */
const send = async (bot: Awaited<ReturnType<typeof usageBot>>["bot"], userId: number, text: string, at = now) =>
  bot.handle(withProfile(privateText(userId, text), { firstName: NAMES[userId] }), at);

/** Telegram rejects an HTML reply with a tag it doesn't know: here only <pre> may appear, as `<` otherwise must be escaped. */
function isValidTelegramHtml(text: string): boolean {
  return !/<(?!\/?pre>)/.test(text);
}

const SEARCH_BUDGET_NOTE = "🔎 Search budget used up today, so this is an Estimate";

describe("recording what each model call costs", () => {
  it("stores the User, Day, provider, kind and cost of every call, from the response's usage", async () => {
    const { bot, db } = await usageBot();

    const replies = await send(bot, ALICE, "a big mac");
    expect(replies[0]!.text).toContain("(source: https://mcdonalds.example/big-mac)");

    const { rows } = await db.query<Record<string, string | number>>(
      `SELECT user_id::int, day::text, provider, kind, input_tokens, output_tokens, web_searches, cost_micros::int
       FROM model_calls ORDER BY id`,
    );
    expect(rows).toEqual([
      { user_id: ALICE, day: "2026-12-04", provider: "gemini", kind: "meal", input_tokens: 100, output_tokens: 50, web_searches: 0, cost_micros: 0 },
      // 5,000 in at $0.10/MTok (500) + 500 out at $0.50/MTok (250) + 3 searches at $0.01 (30,000)
      { user_id: ALICE, day: "2026-12-04", provider: "anthropic", kind: "search", input_tokens: 5000, output_tokens: 500, web_searches: 3, cost_micros: 30750 },
      // The second step reads the notes: 100 in (10) + 100 out (50)
      { user_id: ALICE, day: "2026-12-04", provider: "anthropic", kind: "search", input_tokens: 100, output_tokens: 100, web_searches: 0, cost_micros: 60 },
    ]);
  });

  it("records a call that gets no response, as a row costing nothing", async () => {
    const { bot, db } = await usageBot();

    await expect(send(bot, ALICE, "unscripted")).rejects.toThrow();

    const { rows } = await db.query(`SELECT provider, kind, cost_micros::int FROM model_calls`);
    expect(rows).toEqual([{ provider: "gemini", kind: "meal", cost_micros: 0 }]);
  });

  it("prices cache writes at 1.25x input, cache reads at 0.1x, and long prompts at the long rates", () => {
    const base = { provider: "anthropic", model: "claude-haiku-5-5" } as const;
    expect(costMicros({ ...base, inputTokens: 100_000 })).toBe(10_000);
    expect(costMicros({ ...base, outputTokens: 100_000 })).toBe(50_000);
    expect(costMicros({ ...base, cacheCreationTokens: 100_000 })).toBe(12_500);
    expect(costMicros({ ...base, cacheReadTokens: 100_000 })).toBe(1_000);
    expect(costMicros({ ...base, webSearches: 3 })).toBe(30_000);
    // Over 100K prompt tokens (input and cache together): $0.50 in, $2.50 out
    expect(costMicros({ ...base, inputTokens: 100_001, outputTokens: 1000 })).toBe(Math.ceil(100_001 * 0.5 + 1000 * 2.5));
    expect(costMicros({ ...base, inputTokens: 100_000, outputTokens: 1000 })).toBe(10_000 + 500);
    expect(costMicros({ ...base, inputTokens: 50_000, cacheReadTokens: 50_001 })).toBe(Math.ceil(50_000 * 0.5 + 50_001 * 0.05));
    expect(costMicros({ provider: "gemini", model: "gemini-3.5-flash-lite", inputTokens: 1_000_000, webSearches: 5 })).toBe(0);
  });

  it("takes prices from the settings, so a price change needs no deploy", async () => {
    const env = { TELEGRAM_BOT_TOKEN: "t", ANTHROPIC_WEB_SEARCH_USD_PER_1000: "20", ANTHROPIC_INPUT_USD_PER_MTOK: "0.2", ANTHROPIC_OUTPUT_USD_PER_MTOK: "" };
    const { prices } = runConfigFromEnv(env);
    expect(prices).toEqual({ webSearchPer1000: 20, inputPerMTok: 0.2 });
    expect(costMicros({ provider: "anthropic", model: "claude-haiku-5-5", webSearches: 3, inputTokens: 1000 }, prices)).toBe(60_000 + 200);
    expect(searchWorstCaseMicros({ model: "claude-haiku-5-5", maxSearches: 3 }, prices)).toBe(60_000 + 20_000);
    expect(() => runConfigFromEnv({ ...env, ANTHROPIC_WEB_SEARCH_USD_PER_1000: "ten" })).toThrow("ANTHROPIC_WEB_SEARCH_USD_PER_1000");
    expect(() => runConfigFromEnv({ ...env, ANTHROPIC_USD_PER_USER_PER_DAY: "-1" })).toThrow("ANTHROPIC_USD_PER_USER_PER_DAY");
    expect(runConfigFromEnv({ ...env, ANTHROPIC_USD_PER_USER_PER_DAY: "0.25", ANTHROPIC_USD_PER_DAY_TOTAL: "3" })).toMatchObject({
      anthropicUsdPerUserPerDay: 0.25,
      anthropicUsdPerDayTotal: 3,
    });
  });

  it("prices a lookup with the overridden prices", async () => {
    const anthropic = fakeAnthropicClient(FACTS);
    const { bot, db } = await createRecordingTestBot(SCRIPT, {
      model: modelWithAnthropicSearch(SCRIPT, anthropic.client),
      prices: { webSearchPer1000: 20 },
    });

    await send(bot, ALICE, "a big mac");

    const { rows } = await db.query<{ cost: string }>(`SELECT SUM(cost_micros) AS cost FROM model_calls WHERE kind = 'search'`);
    expect(Number(rows[0]!.cost)).toBe(60_000 + 250 + 500 + 60);
  });

  it("formats dollars with at least 2 decimals", () => {
    expect([0, 100_000, 31_000, 30_810, 2_000_000, 1].map(formatUsd)).toEqual(["$0.00", "$0.10", "$0.031", "$0.03081", "$2.00", "$0.000001"]);
  });
});

describe("a User's daily Anthropic budget", () => {
  it("at the budget, logs the Meal as an Estimate without searching, and says so once a Day", async () => {
    const { bot, requests } = await usageBot({ usd: 0.1 });

    await send(bot, ALICE, "a big mac"); // $0.03081 spent
    await send(bot, ALICE, "a whopper"); // $0.06162 spent
    expect(requests.create).toBe(2);

    // $0.06162 + the $0.05 worst case is over $0.10
    const third = await send(bot, ALICE, "a zinger");
    expect(requests.create).toBe(2);
    expect(third).toHaveLength(2);
    expect(third[0]!.text).toContain("Logged:");
    expect(third[0]!.text).toContain("KFC Zinger Burger (1 burger): 20p 40c 20f · 500 kcal");
    expect(third[0]!.text).not.toContain("source:");
    expect(third[1]).toEqual({ text: SEARCH_BUDGET_NOTE });

    const fourth = await send(bot, ALICE, "a zinger");
    expect(fourth).toHaveLength(1);
    expect(fourth[0]!.text).toContain("Logged:");
    expect(requests.create).toBe(2);
  });

  it("skips a search whose worst case is over the remaining budget, before spending anything", async () => {
    // $0.04 can't cover a worst case of $0.05, though one lookup would really cost $0.031
    const { bot, requests, db } = await usageBot({ usd: 0.04 });

    const replies = await send(bot, ALICE, "a big mac");

    expect(requests).toEqual({ create: 0, parse: 0 });
    expect(replies.map((r) => r.text)).toEqual([expect.stringContaining("Logged:"), SEARCH_BUDGET_NOTE]);
    const { rows } = await db.query(`SELECT 1 FROM model_calls WHERE provider = 'anthropic'`);
    expect(rows).toEqual([]);
  });

  it("doesn't count a skipped search as a model call", async () => {
    const { bot, db } = await usageBot({ usd: 0 });

    await send(bot, ALICE, "a big mac");

    const { rows } = await db.query<{ calls: number }>(`SELECT calls FROM model_usage WHERE user_id = $1`, [ALICE]);
    expect(rows).toEqual([{ calls: 1 }]);
  });

  it("starts again at the User's midnight, with a new notice", async () => {
    const { bot, requests } = await usageBot({ usd: 0.04 });

    const today = await send(bot, ALICE, "a big mac", new Date("2026-12-04T05:00:00Z"));
    expect(today[1]).toEqual({ text: SEARCH_BUDGET_NOTE });
    // The Asia/Singapore Day ends at 16:00 UTC
    const sameDay = await send(bot, ALICE, "a big mac", new Date("2026-12-04T15:59:00Z"));
    expect(sameDay).toHaveLength(1);
    const nextDay = await send(bot, ALICE, "a big mac", new Date("2026-12-04T16:00:00Z"));
    expect(nextDay[1]).toEqual({ text: SEARCH_BUDGET_NOTE });
    expect(requests.create).toBe(0);
  });

  it("counts each User's budget separately", async () => {
    const { bot, requests } = await usageBot({ usd: 0.06 });

    await send(bot, ALICE, "a big mac");
    const alice = await send(bot, ALICE, "a whopper"); // $0.03081 + $0.05 is over $0.06
    const bob = await send(bot, BOB, "a whopper");

    expect(alice[1]).toEqual({ text: SEARCH_BUDGET_NOTE });
    expect(bob).toHaveLength(1);
    expect(bob[0]!.text).toContain("(source: https://burgerking.example/whopper)");
    expect(requests.create).toBe(2);
  });

  it("reserves each search's worst case, so searches running together can't all spend the whole budget", async () => {
    // Three lookups in one Meal start together; $0.10 covers two worst cases of $0.05
    const { bot, requests } = await usageBot({ usd: 0.1 });

    const replies = await send(bot, ALICE, "all three");

    expect(requests.create).toBe(2);
    // The third waited for the others, then found $0.06 spent: a real refusal, announced
    expect(replies.at(-1)).toEqual({ text: SEARCH_BUDGET_NOTE });
    expect(replies[0]!.text).toContain("Logged:");
  });

  it("makes a Meal's lookup wait for the others' reservations instead of skipping it, when the budget can cover it", async () => {
    // $0.14 holds two worst cases ($0.10) at once; the third goes ahead once one is done ($0.031 spent + $0.10 reserved)
    const { bot, requests } = await usageBot({ usd: 0.14 });

    const replies = await send(bot, ALICE, "all three");

    expect(requests.create).toBe(3);
    expect(replies).toHaveLength(1);
    expect(replies[0]!.text.match(/source: /g)).toHaveLength(3);
  });

  it("charges a lookup's cost even when it finds no Official Source", async () => {
    const { bot, db } = await usageBot();

    await send(bot, ALICE, "an unknown");

    const { rows } = await db.query<{ cost: string }>(`SELECT SUM(cost_micros) AS cost FROM model_calls`);
    // The search ran, so it is charged, though its answer named no Official Source (and no second step ran).
    expect(Number(rows[0]!.cost)).toBe(30_750);
  });

  it("doesn't limit Gemini searches, which cost nothing", async () => {
    const search = fakeOfficialFacts({ "McDonald's Big Mac": FACTS[0]! });
    const { bot } = await createRecordingTestBot(SCRIPT, {
      model: { ...scriptedModel(SCRIPT), findOfficialFacts: search.find },
      anthropicUsdPerUserPerDay: 0,
      anthropicUsdPerDayTotal: 0,
    });

    const replies = await bot.handle(privateText(ALICE, "a big mac"), now);

    expect(replies).toHaveLength(1);
    expect(replies[0]!.text).toContain("(source: https://mcdonalds.example/big-mac)");
  });
});

describe("the global Anthropic budget", () => {
  it("stops searches for everyone once it can't cover another, tells those Users once, and tells the owner once", async () => {
    // One lookup is $0.03081; two would be over $0.08 with a worst case of $0.05 for the second
    const { bot, requests, ownerNotices } = await usageBot({ usd: 1, usdTotal: 0.08 });

    const first = await send(bot, ALICE, "a big mac");
    expect(first).toHaveLength(1);
    expect(ownerNotices).toEqual([]);

    const bob = await send(bot, BOB, "a whopper");
    expect(bob.map((r) => r.text)).toEqual([
      expect.stringContaining("Logged:"),
      "🔎 The bot's search budget is used up for today, so this is an Estimate",
    ]);
    expect(bob[0]!.text).not.toContain("source:");
    expect(requests.create).toBe(1);
    expect(ownerNotices).toEqual([
      "💵 The global Anthropic budget of $0.08 is used up for today.\n• Searches stop for every User until midnight UTC\n• Meals are still logged, with Estimates\n• Raise ANTHROPIC_USD_PER_DAY_TOTAL to allow more",
    ]);

    await send(bot, BOB, "a zinger");
    await send(bot, ALICE, "a zinger");
    expect(ownerNotices).toHaveLength(1);
    expect(requests.create).toBe(1);
  });

  it("is told to the owner again the next UTC Day", async () => {
    const { bot, ownerNotices } = await usageBot({ usdTotal: 0 + 0.04 });

    await send(bot, ALICE, "a big mac", new Date("2026-12-04T05:00:00Z"));
    await send(bot, ALICE, "a whopper", new Date("2026-12-05T05:00:00Z"));

    expect(ownerNotices).toHaveLength(2);
  });

  it("isn't announced when the owner set it to 0, to turn paid searches off", async () => {
    const { bot, ownerNotices } = await usageBot({ usdTotal: 0 });

    const replies = await send(bot, ALICE, "a big mac");

    expect(replies).toHaveLength(2);
    expect(ownerNotices).toEqual([]);
  });

  it("does not use up Users' own model calls when it is the global cap that refuses a search", async () => {
    const { bot, db } = await usageBot({ usdTotal: 0.01 });

    await send(bot, ALICE, "a big mac");

    const { rows } = await db.query<{ calls: number }>(`SELECT calls FROM model_usage WHERE user_id = $1`, [ALICE]);
    expect(rows).toEqual([{ calls: 1 }]);
  });
});

describe("a lookup running over several requests", () => {
  it("carries on with what it found when the budget can't cover another request, and doesn't call it a skipped search", async () => {
    // The first request costs $0.03075, so a second one's worst case ($0.05) is over $0.08; its search is used
    const anthropic = fakeAnthropicClient(FACTS, { pauseFirst: true });
    const { bot } = await createRecordingTestBot(SCRIPT, {
      model: modelWithAnthropicSearch(SCRIPT, anthropic.client),
      anthropicUsdPerUserPerDay: 0.08,
    });

    const replies = await bot.handle(privateText(ALICE, "a big mac"), now);

    expect(anthropic.requests).toEqual({ create: 1, parse: 1 });
    expect(replies).toHaveLength(1);
    expect(replies[0]!.text).toContain("(source: https://mcdonalds.example/big-mac)");
  });

  it("counts a search cut off by the timeout as run, though no response said so", async () => {
    const anthropic = fakeAnthropicClient(FACTS, { hang: true });
    const { db } = await createRecordingTestBot(SCRIPT, {});
    const model = modelWithAnthropicSearch(SCRIPT, anthropic.client);
    const abort = new AbortController();
    setTimeout(() => abort.abort(new Error("timed out")), 10);

    // The bot's own timeout is 45 s; this runs the same provider call with a short one, inside the bot's counted port
    const limited = createModelLimit({ db, model });
    await limited.run({ userId: ALICE, now }, async ({ model: counted }) => {
      await counted.findOfficialFacts({ name: "Big Mac", signal: abort.signal }).catch(() => null);
      return [];
    });

    const { rows } = await db.query<{ web_searches: number; cost_micros: number }>(`SELECT web_searches, cost_micros::int AS cost_micros FROM model_calls`);
    expect(rows).toEqual([{ web_searches: 3, cost_micros: 30000 }]);
  });
});

describe("the owner's /limits", () => {
  it("lists the defaults and any overrides", async () => {
    const { bot } = await usageBot();

    const before = await send(bot, OWNER, "/limits");
    expect(before[0]!.html).toBe(true);
    expect(isValidTelegramHtml(before[0]!.text)).toBe(true);
    expect(before[0]!.text).toContain("• 🤖 calls 50 (MODEL_CALLS_PER_DAY)");
    expect(before[0]!.text).toContain("• 💵 $0.10 of Anthropic (ANTHROPIC_USD_PER_USER_PER_DAY)");
    expect(before[0]!.text).toContain("• 🤖 calls 500 (MODEL_CALLS_PER_DAY_TOTAL)");
    expect(before[0]!.text).toContain("• 💵 $0.50 of Anthropic (ANTHROPIC_USD_PER_DAY_TOTAL)");
    expect(before[0]!.text).toContain("No overrides.");

    await send(bot, OWNER, "/limits alice usd 0.5");
    await send(bot, OWNER, "/limits 222 calls 7");
    const after = await send(bot, OWNER, "/limits");
    expect(after[0]!.text).toContain("• Alice · 111: 💵 $0.50");
    expect(after[0]!.text).toContain("• Bob · 222: 🤖 7");
  });

  it("raises one User's Anthropic budget, so their searches go ahead", async () => {
    const { bot, requests } = await usageBot({ usd: 0.04 });

    const set = await send(bot, OWNER, "/limits @nobody usd 1");
    expect(set[0]!.text).toContain("No User matches");
    const ok = await send(bot, OWNER, "/limits Alice usd $0.25");
    expect(ok[0]!.text).toBe("✅ Limits for Alice · 111\n• 🤖 calls 50 a Day (default)\n• 💵 $0.25 a Day");

    const alice = await send(bot, ALICE, "a big mac");
    const bob = await send(bot, BOB, "a whopper");

    expect(alice).toHaveLength(1);
    expect(alice[0]!.text).toContain("(source:");
    expect(bob[1]).toEqual({ text: SEARCH_BUDGET_NOTE });
    expect(requests.create).toBe(1);
  });

  it("sets one User's own call limit", async () => {
    const { bot } = await usageBot();
    await send(bot, OWNER, "/limits Bob calls 1");

    await send(bot, BOB, "a big mac");
    const second = await send(bot, BOB, "a whopper");
    const alice = await send(bot, ALICE, "a whopper");

    expect(second[0]!.text).toContain("You've used all 1 of today's AI requests");
    expect(alice[0]!.text).toContain("Logged:");
  });

  it("clears the overrides with default", async () => {
    const { bot } = await usageBot();
    await send(bot, OWNER, "/limits Bob calls 0");
    expect((await send(bot, BOB, "a big mac"))[0]!.text).toContain("AI requests are turned off");

    const cleared = await send(bot, OWNER, "/limits Bob default");

    expect(cleared[0]!.text).toBe("✅ Limits for Bob · 222\n• 🤖 calls 50 a Day (default)\n• 💵 $0.10 a Day (default)");
    expect((await send(bot, BOB, "a big mac"))[0]!.text).toContain("Logged:");
  });

  it("explains a command it can't read, and refuses a bad amount", async () => {
    const { bot } = await usageBot();

    expect((await send(bot, OWNER, "/limits Alice"))[0]!.text).toContain("Say what to set");
    expect((await send(bot, OWNER, "/limits Alice calls many"))[0]!.text).toContain("whole number");
    expect((await send(bot, OWNER, "/limits Alice usd -1"))[0]!.text).toContain("amount in dollars");
    expect((await send(bot, OWNER, "/limits Alice usd 1e3"))[0]!.text).toContain("amount in dollars");
  });

  it("is the owner's only: anyone else gets no change and no answer to it", async () => {
    const { bot, db } = await usageBot();

    const replies = await send(bot, ALICE, "/limits Alice calls 1000");

    expect(replies[0]!.text).not.toContain("Limits");
    const { rows } = await db.query(`SELECT calls_limit FROM users WHERE telegram_id = $1`, [ALICE]);
    expect(rows).toEqual([{ calls_limit: null }]);
  });

  it("escapes a User's name in its replies", async () => {
    const { bot, db } = await usageBot();
    await db.query(`UPDATE users SET first_name = '<b>Mallory' WHERE telegram_id = $1`, [BOB]);

    const replies = await send(bot, OWNER, "/limits 222 calls 3");

    expect(replies[0]!.text).toContain("&lt;b&gt;Mallory");
    expect(replies[0]!.text).not.toContain("<b>");
  });
});

describe("/usage as a command", () => {
  it("cancels a pending Edit like any other command, so the next message is a new Meal", async () => {
    const { bot } = await usageBot();
    const [meal] = await send(bot, ALICE, "a big mac");
    await bot.handle({ kind: "button", chat: { type: "private" }, from: { id: ALICE }, data: meal!.buttons![0]![0]!.data }, now);

    await send(bot, ALICE, "/usage");
    const next = await send(bot, ALICE, "a whopper");

    expect(next[0]!.text).toContain("Logged:");
    expect(next[0]!.text).toContain("Whopper");
  });

  it("caps the owner's table so the reply stays under Telegram's limit", async () => {
    const { bot, db } = await usageBot();
    for (let id = 1000; id < 1040; id++) {
      await db.query(`INSERT INTO users (telegram_id, first_name, admitted_at) VALUES ($1, 'U', now())`, [id]);
      await db.query(`INSERT INTO model_usage (user_id, day, calls) VALUES ($1, '2026-12-04', 1)`, [id]);
    }

    const [reply] = await send(bot, OWNER, "/usage");

    expect(reply!.text).toContain("… and 10 more");
    expect(reply!.text.length).toBeLessThan(4096);
  });
});

describe("/usage", () => {
  it("shows a User their own Day", async () => {
    const { bot } = await usageBot();
    await send(bot, ALICE, "a big mac");
    await send(bot, BOB, "a whopper");

    const replies = await send(bot, ALICE, "/usage");

    // 2 model calls (the Meal and the search), 3 web searches, $0.03081
    expect(replies).toEqual([{ text: "📊 Your day so far\n🤖 calls 2 / 50 · 🔎 searches 3 · 💵 $0.03081 / $0.10" }]);
  });

  it("costs no model call and works at the call limit", async () => {
    const { bot, modelCalls } = await usageBot();
    await send(bot, OWNER, "/limits Alice calls 0");

    const replies = await send(bot, ALICE, "/usage");

    expect(replies[0]!.text).toBe("📊 Your day so far\n🤖 calls 0 / 0 · 🔎 searches 0 · 💵 $0.00 / $0.10");
    expect(modelCalls).toHaveLength(0);
  });

  it("shows a User their own limits when the owner has set them", async () => {
    const { bot } = await usageBot();
    await send(bot, OWNER, "/limits Alice calls 80");
    await send(bot, OWNER, "/limits Alice usd 0.5");

    const replies = await send(bot, ALICE, "/usage");

    expect(replies[0]!.text).toBe("📊 Your day so far\n🤖 calls 0 / 80 · 🔎 searches 0 · 💵 $0.00 / $0.50");
  });

  it("shows the owner every User's Day and today's total against the global limits", async () => {
    const { bot } = await usageBot({ usdTotal: 5 });
    await send(bot, ALICE, "a big mac");
    await send(bot, BOB, "a whopper");
    await send(bot, BOB, "a zinger");

    const [reply] = await send(bot, OWNER, "/usage");

    expect(reply!.html).toBe(true);
    expect(isValidTelegramHtml(reply!.text)).toBe(true);
    expect(reply!.text).toBe(
      [
        "📊 Your day so far",
        "🤖 calls 0 / 50 · 🔎 searches 0 · 💵 $0.00 / $0.10",
        "",
        "👥 Every User's Day",
        "<pre>User         calls 🔎            $",
        "Bob           4/50  6 0.06162/0.10",
        "Alice         2/50  3 0.03081/0.10</pre>",
        "",
        "🌍 Today (UTC), all Users",
        "• 🤖 calls 6 / 500",
        "• 💵 $0.09243 / $5.00",
      ].join("\n"),
    );
  });

  it("is told a quiet Day with no table rows", async () => {
    const { bot } = await usageBot();

    const [reply] = await send(bot, OWNER, "/usage");

    expect(reply!.text).toContain("<pre>No one has used the model today.</pre>");
  });

  it("shows each User's own Day, which ends at their own midnight", async () => {
    const { bot } = await usageBot();
    await send(bot, ALICE, "a big mac", new Date("2026-12-04T15:00:00Z")); // 4 Dec, 23:00 in Singapore

    const early = await send(bot, OWNER, "/usage", new Date("2026-12-04T15:30:00Z"));
    const later = await send(bot, OWNER, "/usage", new Date("2026-12-04T16:30:00Z")); // 5 Dec in Singapore

    expect(early[0]!.text).toContain("Alice");
    expect(later[0]!.text).not.toContain("Alice");
  });

  it("escapes a User's name in the table", async () => {
    const { bot, db } = await usageBot();
    await bot.handle(withProfile(privateText(ALICE, "a big mac"), { firstName: "<script>x</script>" }), now);

    const [reply] = await send(bot, OWNER, "/usage");

    expect(reply!.text).not.toContain("<script>");
    expect(reply!.text).toContain("&lt;script&gt;");
  });

  it("is plain for a User, who never sees anyone else's Day", async () => {
    const { bot } = await usageBot();
    await send(bot, BOB, "a big mac");

    const [reply] = await send(bot, ALICE, "/usage");

    expect(reply!.html).toBeUndefined();
    expect(reply!.text).not.toContain("Bob");
    expect(reply!.text).not.toContain("<pre>");
  });
});
