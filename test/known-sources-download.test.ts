import { describe, expect, it } from "vitest";
import { download } from "../src/known-sources/download.ts";

const page = (body: string, init?: ResponseInit) => new Response(body, init);
const redirect = (to: string) => new Response(null, { status: 302, headers: { location: to } });
const fakeFetch = (routes: Record<string, () => Response>, seen: string[] = []): typeof fetch =>
  (async (input: string | URL | Request) => {
    const url = String(input);
    seen.push(url);
    const route = routes[url];
    if (!route) throw new Error(`unexpected fetch ${url}`);
    return route();
  }) as typeof fetch;

describe("refresh download", () => {
  it("follows a redirect within the registry entry's host", async () => {
    const f = fakeFetch({ "https://a.example/x": () => redirect("/y"), "https://a.example/y": () => page("ok") });
    expect(new TextDecoder().decode(await download("https://a.example/x", "a.example", {}, 1000, f))).toBe("ok");
  });

  it("refuses a redirect to another host without fetching it", async () => {
    const seen: string[] = [];
    const f = fakeFetch({ "https://a.example/x": () => redirect("https://evil.example/y") }, seen);
    await expect(download("https://a.example/x", "a.example", {}, 1000, f)).rejects.toThrow(/not on a\.example/);
    expect(seen).toEqual(["https://a.example/x"]);
  });

  it("stops after too many redirects", async () => {
    const f = fakeFetch({ "https://a.example/x": () => redirect("/x") });
    await expect(download("https://a.example/x", "a.example", {}, 1000, f)).rejects.toThrow(/redirect/);
  });

  it("stops reading at the size cap", async () => {
    const f = fakeFetch({ "https://a.example/x": () => page("0123456789") });
    await expect(download("https://a.example/x", "a.example", {}, 5, f)).rejects.toThrow(/more than 5 bytes/);
  });

  it("treats a www. redirect as the same site", async () => {
    const f = fakeFetch({ "https://a.example/x": () => redirect("https://www.a.example/x2"), "https://www.a.example/x2": () => page("ok") });
    expect(new TextDecoder().decode(await download("https://a.example/x", "a.example", {}, 1000, f))).toBe("ok");
  });

  it("reports a 304 as its HTTP status, not a bad redirect", async () => {
    const f = fakeFetch({ "https://a.example/x": () => new Response(null, { status: 304 }) });
    await expect(download("https://a.example/x", "a.example", {}, 1000, f)).rejects.toThrow(/HTTP 304/);
  });

  it("refuses a redirect down to http on the same host", async () => {
    const seen: string[] = [];
    const f = fakeFetch({ "https://a.example/x": () => redirect("http://a.example/x") }, seen);
    await expect(download("https://a.example/x", "a.example", {}, 1000, f)).rejects.toThrow(/not https/);
    expect(seen).toEqual(["https://a.example/x"]);
  });

  it("names the URL when a redirect's Location is malformed", async () => {
    const f = fakeFetch({ "https://a.example/x": () => redirect("http://[") });
    await expect(download("https://a.example/x", "a.example", {}, 1000, f)).rejects.toThrow(/https:\/\/a\.example\/x: bad redirect/);
  });
});
