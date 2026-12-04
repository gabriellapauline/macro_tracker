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

  const underscored = trimmed.replace(/\s+/g, "_"); // "America/New York" → "America/New_York"
  if (trimmed.includes("/") || /^(utc|gmt)$/i.test(trimmed)) return validTimeZone(underscored);

  const wanted = normalise(trimmed);
  const listed = Intl.supportedValuesOf("timeZone").find((zone) => normalise(zone.split("/").at(-1)!) === wanted);
  if (listed) return listed;

  // The runtime's list can lag the IANA database (it has Asia/Calcutta, not
  // Asia/Kolkata), but the runtime still knows the newer names.
  for (const area of AREAS) {
    const zone = validTimeZone(`${area}/${underscored}`);
    if (zone) return zone;
  }
  return null;
}

/**
 * The IANA time zone at a point on Earth, worked out offline. At sea this is
 * an Etc/GMT zone, which is right there, so it isn't refused like a typed one.
 */
export function timeZoneAt(latitude: number, longitude: number): string | null {
  try {
    return runtimeName(tzLookup(latitude, longitude));
  } catch {
    return null; // tz-lookup throws on coordinates outside the globe
  }
}

/**
 * The runtime's name for an IANA time zone, or null if it isn't one we accept.
 * Fixed offsets are refused: "+08:00" isn't an IANA name, and "Etc/GMT+8" is
 * UTC-8, the reverse of what it looks like.
 */
function validTimeZone(name: string): string | null {
  if (!/^[A-Za-z]/.test(name)) return null;
  const zone = runtimeName(name);
  return zone && /^Etc\/GMT[+-]/i.test(zone) ? null : zone;
}

/** The runtime's name for a time zone, or null if the runtime doesn't know it. */
function runtimeName(name: string): string | null {
  try {
    return new Intl.DateTimeFormat("en", { timeZone: name }).resolvedOptions().timeZone;
  } catch {
    return null;
  }
}

/** "Kuala Lumpur", "kuala_lumpur" and "KUALA-LUMPUR" all become "kualalumpur"; "St. John's" becomes "stjohns". */
function normalise(name: string): string {
  return name.toLowerCase().replace(/[\s_.'’-]+/g, "");
}
