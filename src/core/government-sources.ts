import type { Db } from "../db/db.ts";
import type { GovernmentDatabasePort, GovernmentFacts } from "./government-database-port.ts";
import { findOfficialSource, type OfficialSource, saveOfficialSource, type StoredKind } from "./knowledge-store.ts";
import { preferredSource } from "./source-preference.ts";

/** At most this many Foods per Meal are looked up in a database; the rest stay Estimates. USDA's key has a rate limit shared by every User. */
export const MAX_LOOKUPS_PER_MEAL = 10;

/** A database taking longer than this is abandoned, and the Food Entry stays an Estimate. */
const LOOKUP_TIMEOUT_MS = 15_000;

/** The serving government database facts are stored for. */
export const GOVERNMENT_SERVING = "100 g";

const GOVERNMENT_KINDS: StoredKind[] = ["hpb", "usda"];

/**
 * The Official Source for a generic Food, from what is already stored or else
 * from the government databases (HPB, then USDA, ADR-0001). What a database
 * returns is stored for every User, so each Food is looked up once. Null when
 * no database is configured or none has the Food. A failed lookup or save
 * leaves the Food Entry an Estimate rather than failing the Meal.
 * The facts are per 100 g.
 */
export async function governmentSource(
  deps: { db: Db; governmentDatabase?: GovernmentDatabasePort },
  name: string,
  options: {
    /** Facts the database returned are only stored if they pass, so a bad match for one Meal isn't kept for every User. */
    accept?: (facts: GovernmentFacts) => boolean;
    /** Calls to the databases this Meal may still make; stored sources cost none. */
    liveLookups?: { left: number };
  } = {},
): Promise<OfficialSource | null> {
  const { db, governmentDatabase } = deps;
  try {
    const stored = await findOfficialSource(db, name, GOVERNMENT_KINDS);
    if (stored) return stored;
    if (!governmentDatabase) return null;
    if (options.liveLookups && options.liveLookups.left-- <= 0) return null;
    const found = await lookUp(governmentDatabase, name);
    const retrievedAt = new Date();
    // Same retrieval date, so HPB is preferred over USDA.
    const best = preferredSource(found.map((facts) => ({ kind: facts.database, date: retrievedAt, facts })))?.facts;
    if (!best || !isPlausible(best) || (options.accept && !options.accept(best))) return null;
    return await saveOfficialSource(db, {
      kind: best.database,
      foodName: name,
      product: name,
      serving: GOVERNMENT_SERVING,
      protein: best.protein,
      carbohydrate: best.carbohydrate,
      fat: best.fat,
      calories: best.calories,
      url: best.url,
      retrievedAt,
      entryName: best.description,
      nearMatch: best.nearMatch ?? false,
      portion: best.portion ?? null,
    });
  } catch (error) {
    console.error(`Looking up ${name} in the government databases failed`, error);
    return null;
  }
}

async function lookUp(port: GovernmentDatabasePort, name: string): Promise<GovernmentFacts[]> {
  const abort = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        const error = new Error(`timed out after ${LOOKUP_TIMEOUT_MS} ms`);
        abort.abort(error);
        reject(error);
      }, LOOKUP_TIMEOUT_MS);
    });
    return await Promise.race([port.lookUp({ name, signal: abort.signal }), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

function isPlausible(facts: GovernmentFacts): boolean {
  const values = [facts.protein, facts.carbohydrate, facts.fat, facts.calories ?? 0];
  return values.every((v) => Number.isFinite(v) && v >= 0) && /^https?:\/\//i.test(facts.url);
}
