import type { GovernmentDatabasePort, GovernmentFacts } from "../core/government-database-port.ts";
import { createUsdaDatabase, type DatabaseLookup } from "./usda-database.ts";

type Env = Record<string, string | undefined>;

/**
 * The government database port over the databases that are set up. Each is
 * asked at the same time; one that fails is logged and left out, so one
 * database being down never loses the other's answer.
 */
export function governmentDatabases(lookups: DatabaseLookup[]): GovernmentDatabasePort {
  return {
    async lookUp({ name, signal }) {
      const answers = await Promise.allSettled(lookups.map((lookup) => lookup.find({ name, signal })));
      const found: GovernmentFacts[] = [];
      for (const answer of answers) {
        if (answer.status === "rejected") console.error(`Government database lookup failed for ${name}`, answer.reason);
        else if (answer.value) found.push(answer.value);
      }
      return found;
    },
  };
}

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
