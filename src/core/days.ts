/** Until a User sets a time zone, Days are UTC+8. */
export const DEFAULT_TIME_ZONE = "Asia/Singapore";

/** The Day (calendar date, YYYY-MM-DD) that `instant` falls on in `timeZone`. */
export function dayOf(instant: Date, timeZone: string): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(
    instant,
  );
}
