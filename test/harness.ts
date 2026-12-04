import { PGlite } from "@electric-sql/pglite";
import { pg_trgm } from "@electric-sql/pglite/contrib/pg_trgm";
import { onTestFinished } from "vitest";
import { createBotCore, type Incoming } from "../src/core/bot.ts";
import type { FoodEntryEstimate, ModelPort, OfficialFacts } from "../src/core/model-port.ts";
import { fromPGlite } from "../src/db/db.ts";
import { migrate } from "../src/db/migrate.ts";

/** A fake model port that answers from a script keyed by the message text. */
export function scriptedModel(
  script: Record<string, FoodEntryEstimate[]>,
  officialFacts: FakeOfficialFacts = fakeOfficialFacts({}),
): ModelPort {
  return {
    async splitMeal({ text }) {
      const foodEntries = script[text];
      if (!foodEntries) throw new Error(`No scripted answer for: ${text}`);
      return foodEntries;
    },
    findOfficialFacts: officialFacts.find,
  };
}

export type FakeOfficialFacts = {
  find: ModelPort["findOfficialFacts"];
  /** Every name the bot searched for, in order. */
  searches: string[];
};

/** A fake web search for Official Sources, answering from a script keyed by Food name and recording each search. */
export function fakeOfficialFacts(script: Record<string, OfficialFacts | null>): FakeOfficialFacts {
  const searches: string[] = [];
  return {
    searches,
    async find({ name }) {
      searches.push(name);
      if (!(name in script)) throw new Error(`No scripted Official Source search for: ${name}`);
      return script[name]!;
    },
  };
}

/** A bot core backed by a fresh, real (in-process) Postgres and a scripted model. */
export async function createTestBot(
  script: Record<string, FoodEntryEstimate[]>,
  options: { officialFacts?: FakeOfficialFacts } = {},
) {
  const db = fromPGlite(new PGlite({ extensions: { pg_trgm } }));
  onTestFinished(() => db.close());
  await migrate(db);
  return createBotCore({ db, model: scriptedModel(script, options.officialFacts) });
}

export function privateText(userId: number, text: string): Incoming {
  return { kind: "text", chat: { type: "private" }, from: { id: userId }, text };
}
