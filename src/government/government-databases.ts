import type { GovernmentDatabasePort, GovernmentFacts } from "../core/government-database-port.ts";
import { nameWords, singular } from "../core/food-names.ts";
import { createUsdaDatabase, type DatabaseLookup } from "./usda-database.ts";

type Env = Record<string, string | undefined>;

/**
 * The government database port over the databases that are set up. Each is
 * asked at the same time; one that fails is logged and left out, so one
 * database being down never loses the other's answer.
 */
export function governmentDatabases(lookups: DatabaseLookup[]): GovernmentDatabasePort {
  // Foods no database had, as the time to ask again. Most local dishes aren't in USDA, and each
  // ask spends the key's hourly rate limit. A failed lookup is not a miss, so it is retried.
  const misses = new Map<string, number>();
  // When every database failed (down, or the key's rate limit used up), none is asked for a minute,
  // so later Meals don't wait out a timeout or add requests to a spent limit. (Lookups of one Meal
  // run together, and are capped per Meal.)
  let downUntil = 0;
  return {
    async lookUp({ name, signal }) {
      const key = nameWords(name).map(singular).join(" ");
      if (downUntil > Date.now() || (misses.get(key) ?? 0) > Date.now()) return [];
      const answers = await Promise.allSettled(lookups.map((lookup) => lookup.find({ name, signal })));
      const found: GovernmentFacts[] = [];
      let failed = false;
      for (const answer of answers) {
        if (answer.status === "rejected") {
          failed = true;
          console.error(`Government database lookup failed for ${name}`, answer.reason);
        } else if (answer.value) found.push(answer.value);
      }
      // Not after a lookup the caller gave up on (a slow answer isn't a database that is down).
      if (failed && !signal?.aborted && answers.every((answer) => answer.status === "rejected")) {
        downUntil = Date.now() + DOWN_MEMORY_MS;
      }
      if (found.length === 0 && !failed) {
        if (misses.size >= MAX_MISSES) misses.clear(); // Names come from Users, so the memory is bounded.
        misses.set(key, Date.now() + MISS_MEMORY_MS);
      }
      return found;
    },
  };
}

const MISS_MEMORY_MS = 60 * 60 * 1000;
const MAX_MISSES = 5000;
const DOWN_MEMORY_MS = 60 * 1000;

/**
 * The databases whose keys are in the environment. USDA_API_KEY turns USDA
 * FoodData Central on (free at https://fdc.nal.usda.gov/api-key-signup). A
 * database without its key is skipped, not an error; with none set up,
 * generic Foods stay Estimates. HPB (Singapore) has no public API to call,
 * so it is not wired up here; it would join this list as another DatabaseLookup.
 */
export function governmentDatabasesFromEnv(env: Env = process.env): GovernmentDatabasePort | undefined {
  const lookups: DatabaseLookup[] = [];
  const usdaKey = env.USDA_API_KEY?.trim();
  if (usdaKey) lookups.push(createUsdaDatabase({ apiKey: usdaKey }));
  return lookups.length > 0 ? governmentDatabases(lookups) : undefined;
}
