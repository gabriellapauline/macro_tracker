import tzLookup from "@photostructure/tz-lookup";

/** IANA areas a city can sit under, for names the runtime lists under an older spelling (e.g. Kolkata). */
const AREAS = ["Africa", "America", "Antarctica", "Arctic", "Asia", "Atlantic", "Australia", "Europe", "Indian", "Pacific"];

/**
 * Turns what a User typed after /timezone (a city such as "Kuala Lumpur", or an
 * IANA name such as "Europe/London") into an IANA time zone, with no network
 * call. Null when nothing matches. Abbreviations ("EST") and UTC offsets
 * ("+08:00") are refused on purpose: they don't follow daylight saving.
 */
export function resolveTimeZone(query: string): string | null {
  const trimmed = query.trim();
  if (!trimmed) return null;

  if (trimmed.includes("/") || /^(utc|gmt)$/i.test(trimmed)) return validTimeZone(trimmed);

  const wanted = normalise(trimmed);
  const listed = Intl.supportedValuesOf("timeZone").find((zone) => normalise(zone.split("/").at(-1)!) === wanted);
  if (listed) return listed;

  // The runtime's list can lag the IANA database (it has Asia/Calcutta, not
  // Asia/Kolkata), but the runtime still knows the newer names.
  const city = trimmed.replace(/\s+/g, "_");
  for (const area of AREAS) {
    const zone = validTimeZone(`${area}/${city}`);
    if (zone) return zone;
  }
  return null;
}

/** The IANA time zone at a point on Earth, worked out offline. */
export function timeZoneAt(latitude: number, longitude: number): string | null {
  try {
    return validTimeZone(tzLookup(latitude, longitude));
  } catch {
    return null; // tz-lookup throws on coordinates outside the globe
  }
}

/** The runtime's name for an IANA time zone, or null if it isn't one. */
function validTimeZone(name: string): string | null {
  if (!/^[A-Za-z]/.test(name)) return null; // offsets such as "+08:00" aren't IANA names
  try {
    return new Intl.DateTimeFormat("en", { timeZone: name }).resolvedOptions().timeZone;
  } catch {
    return null;
  }
}

/** "Kuala Lumpur", "kuala_lumpur" and "KUALA-LUMPUR" all become "kualalumpur". */
function normalise(name: string): string {
  return name.toLowerCase().replace(/[\s_-]+/g, "");
}
