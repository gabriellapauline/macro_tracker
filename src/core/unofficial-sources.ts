/** The site a page is on, as shown to the User: the host without a leading "www.", e.g. "fatsecret.com". Null for a link that isn't an https URL. */
export function siteName(url: string | null): string | null {
  if (!url) return null;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "https:") return null;
    return parsed.hostname.toLowerCase().replace(/^www\./, "") || null;
  } catch {
    return null;
  }
}
