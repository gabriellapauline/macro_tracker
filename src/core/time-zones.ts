import tzLookup from "@photostructure/tz-lookup";

/** IANA areas a city can sit under, for names the runtime lists under an older spelling (e.g. Kolkata). */
const AREAS = ["Africa", "America", "Antarctica", "Arctic", "Asia", "Atlantic", "Australia", "Europe", "Indian", "Pacific"];

/**
 * Turns what a User typed after /timezone (a city such as "Kuala Lumpur", or an
 * IANA name such as "Europe/London") into an IANA time zone, with no network
 * call. Null when nothing matches. Abbreviations ("EST") and fixed offsets
 * ("+08:00", "Etc/GMT+8", "SystemV/EST5") are refused on purpose: they don't
 * follow daylight saving, and Etc/GMT+8 is UTC-8, the reverse of what it looks like.
 */
export function resolveTimeZone(query: string): string | null {
  const trimmed = withoutAccents(query.trim()); // "São Paulo" → "Sao Paulo"
  if (!trimmed) return null;

  const underscored = trimmed.replace(/\s+/g, "_"); // "America/New York" → "America/New_York"
  if (trimmed.includes("/") || /^(utc|gmt)$/i.test(trimmed)) return currentName(placeTimeZone(underscored));

  const wanted = normalise(trimmed);
  const bigCity = BIG_CITIES[wanted];
  if (bigCity) return bigCity;

  const listed = Intl.supportedValuesOf("timeZone").find((zone) => normalise(zone.split("/").at(-1)!) === wanted);
  if (listed) return currentName(listed);

  // The runtime's list can lag the IANA database (it has Asia/Calcutta, not
  // Asia/Kolkata), but the runtime still knows the current names.
  for (const area of AREAS) {
    const zone = placeTimeZone(`${area}/${underscored}`);
    if (zone) return currentName(zone);
  }
  return null;
}

/**
 * The runtime (ICU) names some zones by an old spelling, even when given the
 * current one: Asia/Kolkata comes back as Asia/Calcutta. Store and show the current IANA name.
 */
const CURRENT_NAMES: Record<string, string> = {
  "Africa/Asmera": "Africa/Asmara",
  "America/Buenos_Aires": "America/Argentina/Buenos_Aires",
  "America/Godthab": "America/Nuuk",
  "America/Indianapolis": "America/Indiana/Indianapolis",
  "America/Louisville": "America/Kentucky/Louisville",
  "Asia/Calcutta": "Asia/Kolkata",
  "Asia/Katmandu": "Asia/Kathmandu",
  "Asia/Rangoon": "Asia/Yangon",
  "Asia/Saigon": "Asia/Ho_Chi_Minh",
  "Atlantic/Faeroe": "Atlantic/Faroe",
  "Europe/Kiev": "Europe/Kyiv",
  "Pacific/Enderbury": "Pacific/Kanton",
  "Pacific/Ponape": "Pacific/Pohnpei",
  "Pacific/Truk": "Pacific/Chuuk",
};

function currentName(zone: string | null): string | null {
  return zone && (CURRENT_NAMES[zone] ?? zone);
}

/**
 * Big cities that no IANA zone is named after, keyed by normalised name. The
 * hint for an unknown city says to try the nearest big city, so these must work.
 */
const BIG_CITIES: Record<string, string> = {
  // Asia
  beijing: "Asia/Shanghai",
  shenzhen: "Asia/Shanghai",
  guangzhou: "Asia/Shanghai",
  mumbai: "Asia/Kolkata",
  delhi: "Asia/Kolkata",
  newdelhi: "Asia/Kolkata",
  bangalore: "Asia/Kolkata",
  bengaluru: "Asia/Kolkata",
  chennai: "Asia/Kolkata",
  hyderabad: "Asia/Kolkata",
  osaka: "Asia/Tokyo",
  kyoto: "Asia/Tokyo",
  busan: "Asia/Seoul",
  hanoi: "Asia/Ho_Chi_Minh",
  penang: "Asia/Kuala_Lumpur",
  johorbahru: "Asia/Kuala_Lumpur",
  bali: "Asia/Makassar",
  denpasar: "Asia/Makassar",
  surabaya: "Asia/Jakarta",
  cebu: "Asia/Manila",
  abudhabi: "Asia/Dubai",
  // Europe
  manchester: "Europe/London",
  birmingham: "Europe/London",
  edinburgh: "Europe/London",
  glasgow: "Europe/London",
  munich: "Europe/Berlin",
  frankfurt: "Europe/Berlin",
  hamburg: "Europe/Berlin",
  barcelona: "Europe/Madrid",
  milan: "Europe/Rome",
  geneva: "Europe/Zurich",
  // Americas
  sanfrancisco: "America/Los_Angeles",
  seattle: "America/Los_Angeles",
  sandiego: "America/Los_Angeles",
  lasvegas: "America/Los_Angeles",
  washington: "America/New_York",
  washingtondc: "America/New_York",
  boston: "America/New_York",
  miami: "America/New_York",
  atlanta: "America/New_York",
  philadelphia: "America/New_York",
  houston: "America/Chicago",
  dallas: "America/Chicago",
  austin: "America/Chicago",
  montreal: "America/Toronto",
  riodejaneiro: "America/Sao_Paulo",
  // Oceania
  canberra: "Australia/Sydney",
  wellington: "Pacific/Auckland",
};

/**
 * The IANA time zone at a point on Earth, worked out offline. At sea this is
 * an Etc/GMT zone, which is right there, so it isn't refused like a typed one.
 */
export function timeZoneAt(latitude: number, longitude: number): string | null {
  try {
    return currentName(runtimeName(tzLookup(latitude, longitude)));
  } catch {
    return null; // tz-lookup throws on coordinates outside the globe
  }
}

/**
 * The runtime's name for the time zone of a place (one the runtime lists, which
 * leaves out every fixed offset), or UTC. Null for anything else.
 */
function placeTimeZone(name: string): string | null {
  const zone = runtimeName(name);
  return zone && (zone === "UTC" || Intl.supportedValuesOf("timeZone").includes(zone)) ? zone : null;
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

function withoutAccents(text: string): string {
  return text.normalize("NFD").replace(/\p{M}/gu, "");
}
