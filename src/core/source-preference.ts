/**
 * Which Nutrition Facts win when several cover the same Food (ADR-0001): the
 * newest, and between facts of the same age, a fixed order of trust. This is
 * the only place that order lives.
 */

/** Where Nutrition Facts come from, most trusted first. */
export const SOURCE_ORDER = ["correction", "label_photo", "brand", "hpb", "usda", "unofficial"] as const;

/**
 * - correction: the User's own Nutrition Correction (private to them)
 * - label_photo: a photo of the packaging label
 * - brand: the brand's or restaurant's own published facts
 * - hpb: Singapore's Health Promotion Board database
 * - usda: USDA FoodData Central
 * - unofficial: a third-party site or crowd-sourced database (ADR-0002); below every other kind whatever the date
 */
export type SourceKind = (typeof SOURCE_ORDER)[number];

/** Nutrition Facts that can be weighed against each other: where they're from and when they were made or retrieved. */
export type Candidate = { kind: SourceKind; date: Date };

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Same age means the same calendar day (UTC): retrieval dates are timestamps,
 * and facts fetched hours apart are no fresher in any way that matters.
 * Among facts equally old and equally trusted, the later timestamp wins, then
 * the earlier in `candidates`.
 */
export function preferredSource<T extends Candidate>(candidates: readonly T[]): T | undefined {
  let best: T | undefined;
  for (const candidate of candidates) {
    if (best === undefined || beats(candidate, best)) best = candidate;
  }
  return best;
}

function beats(a: Candidate, b: Candidate): boolean {
  // Unofficial facts never replace anything else, however new (ADR-0002).
  if ((a.kind === "unofficial") !== (b.kind === "unofficial")) return b.kind === "unofficial";
  const dayA = Math.floor(a.date.getTime() / DAY_MS);
  const dayB = Math.floor(b.date.getTime() / DAY_MS);
  if (dayA !== dayB) return dayA > dayB;
  const rankA = SOURCE_ORDER.indexOf(a.kind);
  const rankB = SOURCE_ORDER.indexOf(b.kind);
  if (rankA !== rankB) return rankA < rankB;
  return a.date.getTime() > b.date.getTime();
}
