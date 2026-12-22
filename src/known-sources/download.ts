const MAX_REDIRECTS = 5;

/**
 * Fetches `url` for the refresh. Redirects are followed by hand and only within `host` (the registry entry's
 * own host), so a page cannot send the refresh to read some other site. The body is read as a stream and
 * stopped at `maxBytes`, so an endless body can't fill memory.
 */
export async function download(url: string, host: string, headers: Record<string, string>, maxBytes: number, fetchImpl: typeof fetch = fetch): Promise<Uint8Array> {
  let current = url;
  for (let hops = 0; ; hops++) {
    if (new URL(current).hostname !== host) throw new Error(`${current}: not on ${host}`);
    const response = await fetchImpl(current, { headers, redirect: "manual", signal: AbortSignal.timeout(60_000) });
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get("location");
      if (!location || hops >= MAX_REDIRECTS) throw new Error(`${current}: bad redirect`);
      current = new URL(location, current).href;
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
