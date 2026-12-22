const MAX_REDIRECTS = 5;
const REDIRECTS = new Set([301, 302, 303, 307, 308]);
const TIMEOUT_MS = 60_000;

/** A site may add or drop a leading "www." when it redirects; that is still the same site. */
const bare = (hostname: string) => hostname.replace(/^www\./, "");

/**
 * Fetches `url` for the refresh. Redirects are followed by hand and only within `host` (the registry entry's
 * own host), so a page cannot send the refresh to read some other site. The body is read as a stream and
 * stopped at `maxBytes`, so an endless body can't fill memory.
 */
export async function download(url: string, host: string, headers: Record<string, string>, maxBytes: number, fetchImpl: typeof fetch = fetch): Promise<Uint8Array> {
  const signal = AbortSignal.timeout(TIMEOUT_MS);
  let current = url;
  for (let hops = 0; ; hops++) {
    if (new URL(current).protocol !== "https:") throw new Error(`${current}: not https`);
    if (bare(new URL(current).hostname) !== bare(host)) throw new Error(`${current}: not on ${host}`);
    const response = await fetchImpl(current, { headers, redirect: "manual", signal });
    if (REDIRECTS.has(response.status)) {
      await response.body?.cancel();
      const location = response.headers.get("location");
      if (!location || hops >= MAX_REDIRECTS) throw new Error(`${current}: bad redirect`);
      try {
        current = new URL(location, current).href;
      } catch {
        throw new Error(`${current}: bad redirect`);
      }
      continue;
    }
    if (!response.ok) throw new Error(`${current}: HTTP ${response.status}`);
    const chunks: Uint8Array[] = [];
    let total = 0;
    for await (const chunk of response.body ?? []) {
      total += chunk.length;
      if (total > maxBytes) throw new Error(`${current}: more than ${maxBytes} bytes`);
      chunks.push(chunk);
    }
    return Buffer.concat(chunks);
  }
}
