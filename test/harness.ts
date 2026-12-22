import { PGlite } from "@electric-sql/pglite";
import { pg_trgm } from "@electric-sql/pglite/contrib/pg_trgm";
import { onTestFinished } from "vitest";
import { createBotCore, type Incoming, type LocationShare } from "../src/core/bot.ts";
import type { PackagedFoodFacts, PackagedFoodPort } from "../src/core/packaged-food-port.ts";
import type { GovernmentDatabasePort, GovernmentFacts } from "../src/core/government-database-port.ts";
import type {
  EditChange,
  EditReading,
  FoodEntryEstimate,
  LabelReading,
  MealImage,
  MealReading,
  ModelPort,
  OfficialFacts,
} from "../src/core/model-port.ts";
import type Anthropic from "@anthropic-ai/sdk";
import type { Prices } from "../src/core/model-pricing.ts";
import { reportModelUsage } from "../src/core/model-usage-report.ts";
import { fromPGlite } from "../src/db/db.ts";
import { migrate } from "../src/db/migrate.ts";
import { createAnthropicModel } from "../src/model/anthropic-model.ts";

/**
 * What the fake model says to a message: Food Entries (none means it isn't
 * food), or `{ question }` with the Foods a nutrition question is about.
 */
export type Script = Record<string, FoodEntryEstimate[] | { question: FoodEntryEstimate[] }>;

function reading(scripted: Script[string]): MealReading {
  if ("question" in scripted) return { kind: "question", foodEntries: scripted.question };
  return scripted.length === 0 ? { kind: "other" } : { kind: "meal", foodEntries: scripted };
}

/** What the fake model reads a reply to an Edit as: one change, several, or nothing usable. */
export type ScriptedEdit = EditChange | EditChange[] | Extract<EditReading, { kind: "unclear" }>;

/**
 * A fake model port that answers from a script keyed by the message text (a
 * photo's caption, or "" for a photo without one). It records every Meal it
 * is asked to split in `calls`. `edits` scripts how replies to an Edit are
 * read (one change, several, or `{ kind: "unclear" }`), keyed by the reply,
 * `officialFacts` the web searches for Official Sources,
 * and `labels` the readings of label photos, keyed by caption (a photo with no
 * scripted label is a photo of food). Every label read is recorded in `labelReads`, every Edit read in `editReads`.
 */
export function scriptedModel(
  script: Script,
  edits: Record<string, ScriptedEdit> = {},
  officialFacts: FakeOfficialFacts = fakeOfficialFacts({}),
  labels: Record<string, LabelReading> = {},
) {
  const calls: Parameters<ModelPort["splitMeal"]>[0][] = [];
  const labelReads: Parameters<ModelPort["readLabel"]>[0][] = [];
  const editReads: Parameters<ModelPort["readEdit"]>[0][] = [];
  const model: ModelPort & { calls: typeof calls; labelReads: typeof labelReads; editReads: typeof editReads } = {
    calls,
    labelReads,
    editReads,
    async readLabel(input) {
      labelReads.push(input);
      return labels[input.text] ?? null;
    },
    async splitMeal(input) {
      calls.push(input);
      // Like Gemini's free tier: tokens used, no cost.
      reportModelUsage({ provider: "gemini", model: "fake-gemini", inputTokens: 100, outputTokens: 50 });
      const scripted = script[input.text];
      if (!scripted) throw new Error(`No scripted answer for: ${input.text}`);
      return reading(scripted);
    },
    async readEdit(input) {
      editReads.push(input);
      const scripted = edits[input.text];
      if (!scripted) throw new Error(`No scripted Edit reading for: ${input.text}`);
      if (Array.isArray(scripted)) return { kind: "changes", changes: scripted };
      return scripted.kind === "unclear" ? scripted : { kind: "changes", changes: [scripted] };
    },
    findOfficialFacts: officialFacts.find,
  };
  return model;
}

export type FakeOfficialFacts = {
  find: ModelPort["findOfficialFacts"];
  /** Every name the bot searched for, in order, except an unscripted snippet-only unofficial search (see `modes`). */
  searches: string[];
  /** Every search, scripted or not, with the unofficial mode each asked for with the unofficial mode each asked for (undefined: official only). */
  modes: { name: string; unofficial?: "fallback" | "only" }[];
};

/** A fake web search for Official Sources, answering from a script keyed by Food name and recording each search. */
export function fakeOfficialFacts(script: Record<string, OfficialFacts | null>): FakeOfficialFacts {
  const searches: string[] = [];
  const modes: FakeOfficialFacts["modes"] = [];
  return {
    searches,
    modes,
    async find({ name, unofficial }) {
      modes.push({ name, unofficial });
      // A snippet-only unofficial search of a Food nobody scripted (a generic Food of an unrelated test) finds nothing.
      if (!(name in script) && unofficial === "only") return null;
      searches.push(name);
      if (!(name in script)) throw new Error(`No scripted Official Source search for: ${name}`);
      return script[name]!;
    },
  };
}

export type FakePackagedFoods = PackagedFoodPort & {
  /** Every name the bot looked up, in order. */
  lookups: string[];
};

/** A fake Open Food Facts port answering from a script keyed by Food name; a name without a script has no match, an `Error` fails the lookup. */
export function fakePackagedFoods(script: Record<string, PackagedFoodFacts | Error | null>): FakePackagedFoods {
  const lookups: string[] = [];
  return {
    lookups,
    async lookUp({ name }) {
      lookups.push(name);
      const answer = script[name] ?? null;
      if (answer instanceof Error) throw answer;
      return answer;
    },
  };
}

export type FakeGovernmentDatabase = GovernmentDatabasePort & {
  /** Every name the bot looked up, in order. */
  lookups: string[];
};

/**
 * A fake government database port, answering from a script keyed by Food name
 * (the Food's entries in each database) and recording each lookup. A name
 * without a script has no entries; a script value of `Error` makes the lookup fail.
 */
export function fakeGovernmentDatabase(script: Record<string, GovernmentFacts[] | Error>): FakeGovernmentDatabase {
  const lookups: string[] = [];
  return {
    lookups,
    async lookUp({ name }) {
      lookups.push(name);
      const answer = script[name] ?? [];
      if (answer instanceof Error) throw answer;
      return answer;
    },
  };
}

/** A fresh, real (in-process) Postgres with the extensions the migrations need. */
export function testDatabase() {
  return fromPGlite(new PGlite({ extensions: { pg_trgm } }));
}

/**
 * A bot core backed by a fresh, real (in-process) Postgres and a scripted model.
 * The second argument is a model to use instead, or a fake web search for the scripted model.
 */
export async function createTestBot(
  script: Script,
  modelOrSearch?: ModelPort | { officialFacts?: FakeOfficialFacts; governmentDatabase?: GovernmentDatabasePort; packagedFoods?: PackagedFoodPort },
) {
  const model =
    modelOrSearch && "splitMeal" in modelOrSearch
      ? modelOrSearch
      : scriptedModel(script, {}, modelOrSearch?.officialFacts);
  const governmentDatabase = modelOrSearch && !("splitMeal" in modelOrSearch) ? modelOrSearch.governmentDatabase : undefined;
  const packagedFoods = modelOrSearch && !("splitMeal" in modelOrSearch) ? modelOrSearch.packagedFoods : undefined;
  return (await createRecordingTestBot(script, { model, governmentDatabase, packagedFoods })).bot;
}

/**
 * Like `createTestBot`, but also returns every call the model received
 * (method name and arguments), and can set the daily model-call limit.
 * `model` replaces the scripted model built from `script`.
 */
export async function createRecordingTestBot(
  script: Script,
  options: {
    model?: ModelPort;
    modelCallsPerDay?: number;
    modelCallsPerDayTotal?: number;
    anthropicUsdPerUserPerDay?: number;
    anthropicUsdPerDayTotal?: number;
    prices?: Partial<Prices>;
    /** Turns invite-only on, with this Telegram ID as the owner. Unset, everyone may use the bot. */
    ownerTelegramId?: number;
    /** Makes every message to the owner fail, as when Telegram is down. */
    failOwnerNotices?: boolean;
    governmentDatabase?: GovernmentDatabasePort;
    packagedFoods?: PackagedFoodPort;
  } = {},
) {
  const db = testDatabase();
  onTestFinished(() => db.close());
  await migrate(db);
  const modelCalls: { method: string; args: unknown[] }[] = [];
  /** Every message the bot sent the owner on its own, not as a reply. */
  const ownerNotices: string[] = [];
  const model = recording(options.model ?? scriptedModel(script), modelCalls);
  return { bot: createBotCore({
      db,
      model,
      modelCallsPerDay: options.modelCallsPerDay,
      modelCallsPerDayTotal: options.modelCallsPerDayTotal,
      anthropicUsdPerUserPerDay: options.anthropicUsdPerUserPerDay,
      anthropicUsdPerDayTotal: options.anthropicUsdPerDayTotal,
      prices: options.prices,
      ownerTelegramId: options.ownerTelegramId,
      notifyOwner: async (text) => {
        if (options.failOwnerNotices) throw new Error("Telegram is down");
        ownerNotices.push(text);
      },
      governmentDatabase: options.governmentDatabase,
      packagedFoods: options.packagedFoods,
    }), modelCalls, ownerNotices, db };
}

/** Records every method call on `model`, whatever methods the port grows. */
function recording(model: ModelPort, calls: { method: string; args: unknown[] }[]): ModelPort {
  // An empty target, so a frozen model still works (a Proxy must return read-only properties unchanged).
  return new Proxy({} as ModelPort, {
    has: (_, property) => property in model,
    get(_, property) {
      const value: unknown = Reflect.get(model, property, model);
      // Like the bot's counting, plain-object methods (toString, ...) aren't model calls.
      if (typeof value !== "function" || property in Object.prototype) return value;
      return (...args: unknown[]) => {
        calls.push({ method: String(property), args });
        return value.apply(model, args);
      };
    },
  });
}

let lastMessageId = 0;

/** A text message in a private chat. Each gets a new Telegram message id unless one is given. */
export function privateText(userId: number, text: string, messageId = ++lastMessageId): Incoming {
  return { kind: "text", chat: { type: "private" }, from: { id: userId }, messageId, text };
}

export function buttonTap(userId: number, data: string): Incoming {
  return { kind: "button", chat: { type: "private" }, from: { id: userId }, data };
}

export function privateLocation(
  userId: number,
  latitude: number,
  longitude: number,
  shared: LocationShare["shared"] = "once",
): Incoming {
  return { kind: "location", chat: { type: "private" }, from: { id: userId }, latitude, longitude, shared };
}

/** A photo in a private chat. `loads` counts how often the bot core downloaded it. */
export function privatePhoto(
  userId: number,
  image: MealImage,
  caption?: string,
): Extract<Incoming, { kind: "photo" }> & { loads: () => number } {
  let loads = 0;
  return {
    kind: "photo",
    chat: { type: "private" },
    from: { id: userId },
    loadImage: async () => {
      loads++;
      return image;
    },
    ...(caption === undefined ? {} : { caption }),
    loads: () => loads,
  };
}

/** A document (file) in a private chat, with `content` as the file's text. */
export function privateDocument(
  userId: number,
  content: string,
  fileName = "export.csv",
): Extract<Incoming, { kind: "document" }> {
  const data = new TextEncoder().encode(content);
  return {
    kind: "document",
    chat: { type: "private" },
    from: { id: userId },
    fileName,
    size: data.length,
    loadFile: async () => data,
  };
}

/** `incoming` as sent by someone with this Telegram first name and @username. */
export function withProfile<T extends Incoming>(incoming: T, profile: { firstName?: string; username?: string }): T {
  return { ...incoming, from: { id: incoming.from.id, ...profile } };
}

/** What a fake Anthropic response reports using, in the API's own field names. */
export type FakeAnthropicUsage = Partial<Anthropic.Usage> & { web_search_requests?: number };

/**
 * A fake Anthropic client for the real Anthropic model's two-step Official Source search: step 1
 * (`messages.create`) searches and reports `usage.search` (by default 3 web search requests), step 2
 * (`messages.parse`) reads the notes into the `facts` whose product the prompt names.
 * `requests` counts the API requests made, so a skipped search can be seen not to have been sent.
 */
export function fakeAnthropicClient(
  facts: OfficialFacts[],
  usage: { search?: FakeAnthropicUsage; read?: FakeAnthropicUsage; pauseFirst?: boolean; hang?: boolean } = {},
) {
  const requests = { create: 0, parse: 0 };
  const toUsage = (u: FakeAnthropicUsage) => ({
    input_tokens: u.input_tokens ?? 0,
    output_tokens: u.output_tokens ?? 0,
    cache_creation_input_tokens: u.cache_creation_input_tokens ?? 0,
    cache_read_input_tokens: u.cache_read_input_tokens ?? 0,
    server_tool_use: { web_search_requests: u.web_search_requests ?? 0 },
  });
  const searchUsage = toUsage({ input_tokens: 5000, output_tokens: 500, web_search_requests: 3, ...usage.search });
  const readUsage = toUsage({ input_tokens: 100, output_tokens: 100, ...usage.read });
  const named = (prompt: string) => facts.find((f) => prompt.includes(f.product)) ?? null;
  const promptOf = (params: { messages: { content: unknown }[] }) => JSON.stringify(params.messages[0]?.content);
  const client = {
    messages: {
      async create(params: { messages: { content: unknown }[] }, options?: { signal?: AbortSignal }) {
        requests.create++;
        // A search cut off by the timeout: the request never answers.
        if (usage.hang) await new Promise((_, reject) => options?.signal?.addEventListener("abort", () => reject(new Error("aborted"))));
        const found = named(promptOf(params));
        return {
          content: found
            ? [
                { type: "web_search_tool_result", content: [{ url: found.url, title: found.product }] },
                { type: "text", text: `${found.brand} ${found.product}: ${found.calories} kcal`, citations: [{ type: "web_search_result_location", url: found.url }] },
              ]
            : [],
          // Paused once, as the API does mid-search: the lookup carries on with a second request.
          stop_reason: usage.pauseFirst && requests.create === 1 ? "pause_turn" : "end_turn",
          usage: searchUsage,
        };
      },
      async parse(params: { messages: { content: unknown }[] }) {
        requests.parse++;
        return { parsed_output: { facts: named(promptOf(params)) }, usage: readUsage };
      },
    },
  };
  return { client: client as unknown as Anthropic, requests };
}

/**
 * The scripted model for Meals, with Official Source searches made by the real Anthropic model
 * on a fake client, as when SEARCH_PROVIDER=anthropic.
 */
export function modelWithAnthropicSearch(script: Script, client: Anthropic): ModelPort {
  return { ...scriptedModel(script), findOfficialFacts: createAnthropicModel(client).findOfficialFacts };
}
