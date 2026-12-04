import { type AddressInfo, connect } from "node:net";
import type { Update } from "grammy/types";
import { describe, expect, it, onTestFinished } from "vitest";
import type { BotCore } from "../src/core/bot.ts";
import { createTelegramBot } from "../src/telegram/adapter.ts";
import { registerWebhook, startWebhookServer } from "../src/telegram/webhook-server.ts";

const SECRET = "test_secret-123";
const PATH = "/telegram";

// Only the fields grammY reads; the result is cast for the fake API anyway.
const ME = {
  id: 123,
  is_bot: true,
  first_name: "Test",
  username: "test_bot",
  can_join_groups: true,
  can_read_all_group_messages: false,
  supports_inline_queries: false,
  can_connect_to_business: false,
  has_main_web_app: false,
};

/**
 * A real grammY bot behind the real HTTP server, with its Telegram API calls
 * captured instead of sent, so nothing leaves the machine.
 */
function fakeTelegramBot(core: BotCore) {
  const bot = createTelegramBot("123:fake", core);
  const calls: { method: string; payload: Record<string, unknown> }[] = [];
  bot.api.config.use(async (_prev, method, payload) => {
    calls.push({ method, payload: payload as Record<string, unknown> });
    return { ok: true, result: method === "getMe" ? ME : true } as never;
  });
  return { bot, calls };
}

async function startServer(
  core: BotCore,
  options: { timeoutMilliseconds?: number } = {},
) {
  const { bot, calls } = fakeTelegramBot(core);
  const server = await startWebhookServer(bot, { port: 0, path: PATH, secretToken: SECRET, ...options });
  onTestFinished(() => server.close());
  const { port } = server.address() as AddressInfo;
  const sent = () => calls.filter((c) => c.method === "sendMessage").map((c) => c.payload);
  return { base: `http://127.0.0.1:${port}`, calls, sent, server };
}

const echoCore: BotCore = {
  handle: async (incoming) => [{ text: `got: ${incoming.text}` }],
};

function countingCore() {
  const core = { handled: 0, handle: async () => (core.handled++, []) };
  return core;
}

function textUpdate(text: string): Update {
  return {
    update_id: 1,
    message: {
      message_id: 1,
      date: 1_700_000_000,
      chat: { id: 42, type: "private", first_name: "U" },
      from: { id: 42, is_bot: false, first_name: "U" },
      text,
    },
  };
}

function post(base: string, body: string, headers: Record<string, string> = {}) {
  return fetch(`${base}${PATH}`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body });
}

const withSecret = { "X-Telegram-Bot-Api-Secret-Token": SECRET };

const APOLOGY = "Sorry, something went wrong. Please try again.";
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe("webhook server", () => {
  it("answers GET /health with 200", async () => {
    const { base } = await startServer(echoCore);
    expect((await fetch(`${base}/health`)).status).toBe(200);
  });

  it("rejects an update without the secret-token header, and doesn't handle it", async () => {
    const core = countingCore();
    const { base, sent } = await startServer(core);
    const response = await post(base, JSON.stringify(textUpdate("chicken rice")));
    expect(response.status).toBe(401);
    expect(core.handled).toBe(0);
    expect(sent()).toEqual([]);
  });

  it("checks the secret token without calling Telegram", async () => {
    const { base, calls } = await startServer(countingCore());
    const before = calls.length;
    expect((await post(base, JSON.stringify(textUpdate("chicken rice")))).status).toBe(401);
    expect(calls.length).toBe(before);
  });

  it("rejects an update with the wrong secret token", async () => {
    const core = countingCore();
    const { base } = await startServer(core);
    const response = await post(base, JSON.stringify(textUpdate("chicken rice")), {
      "X-Telegram-Bot-Api-Secret-Token": "wrong_secret-123",
    });
    expect(response.status).toBe(401);
    expect(core.handled).toBe(0);
  });

  it("hands an update with the right secret token to the bot, which replies", async () => {
    const { base, sent } = await startServer(echoCore);
    const response = await post(base, JSON.stringify(textUpdate("chicken rice")), withSecret);
    expect(response.status).toBe(200);
    expect(sent()).toEqual([expect.objectContaining({ chat_id: 42, text: "got: chicken rice" })]);
  });

  it("answers 404 to other paths and methods", async () => {
    const { base } = await startServer(echoCore);
    expect((await fetch(`${base}/`)).status).toBe(404);
    expect((await fetch(`${base}${PATH}`)).status).toBe(404);
  });

  it("answers 200 to a body that isn't JSON, so Telegram doesn't keep sending it, and keeps serving", async () => {
    const { base } = await startServer(echoCore);
    expect((await post(base, "not json", withSecret)).status).toBe(200);
    expect((await fetch(`${base}/health`)).status).toBe(200);
  });

  it("survives a request target that isn't a valid URL", async () => {
    const { base, server } = await startServer(echoCore);
    const { port } = server.address() as AddressInfo;
    const reply = await new Promise<string>((resolve) => {
      const socket = connect(port, "127.0.0.1", () => socket.write("GET //a:99999/ HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n"));
      let data = "";
      socket.on("data", (chunk) => (data += chunk));
      socket.on("close", () => resolve(data));
    });
    expect(reply).toMatch(/^HTTP\/1\.1 404/);
    expect((await fetch(`${base}/health`)).status).toBe(200);
  });

  it("closes despite a client that never finishes its request", async () => {
    const { server } = await startServer(echoCore);
    const { port } = server.address() as AddressInfo;
    const socket = connect(port, "127.0.0.1");
    onTestFinished(() => void socket.destroy());
    await new Promise<void>((resolve) => socket.once("connect", resolve));
    socket.write("GET /health HTTP/1.1\r\nHost: x\r\n");
    await sleep(50);
    const started = Date.now();
    await server.close();
    expect(Date.now() - started).toBeLessThan(3000);
  });

  it("refuses new connections, health checks included, once it is shutting down", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const { base, server } = await startServer({ handle: async () => (await gate, []) });
    const pending = post(base, JSON.stringify(textUpdate("slow")), withSecret);
    await sleep(50);
    const closed = server.close();
    const health = await fetch(`${base}/health`).then((r) => r.status, () => "refused");
    release();
    await Promise.all([closed, pending]);
    expect(health).toBe("refused");
  });

  it("finishes an update already in flight before close() resolves, without waiting on keep-alive", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let finished = false;
    const { base, server } = await startServer({
      handle: async () => {
        await gate;
        finished = true;
        return [];
      },
    });
    const response = post(base, JSON.stringify(textUpdate("slow")), withSecret);
    await new Promise((resolve) => setTimeout(resolve, 50));
    const closeStarted = Date.now();
    const closed = server.close();
    setTimeout(release, 50);
    await closed;
    expect(finished).toBe(true);
    // Not held open by the client's keep-alive connection.
    expect(Date.now() - closeStarted).toBeLessThan(1000);
    expect((await response).status).toBe(200);
  });

  it("answers 200 and apologises when handling fails, so Telegram doesn't send the update again", async () => {
    const { base, sent } = await startServer({
      handle: async () => {
        throw new Error("model is down");
      },
    });
    const response = await post(base, JSON.stringify(textUpdate("chicken rice")), withSecret);
    expect(response.status).toBe(200);
    expect(sent()).toEqual([expect.objectContaining({ chat_id: 42, text: APOLOGY })]);
  });

  it("survives an update that fails after it was already answered for taking too long", async () => {
    const { base, sent } = await startServer(
      {
        handle: async () => {
          await sleep(100);
          throw new Error("model timed out");
        },
      },
      { timeoutMilliseconds: 20 },
    );
    const response = await post(base, JSON.stringify(textUpdate("chicken rice")), withSecret);
    expect(response.status).toBe(200);
    await sleep(200);
    expect(sent()).toEqual([expect.objectContaining({ text: APOLOGY })]);
    expect((await fetch(`${base}/health`)).status).toBe(200);
  });

  it("handles updates one at a time, in the order they arrive", async () => {
    const events: string[] = [];
    let slowStarted!: () => void;
    const started = new Promise<void>((resolve) => (slowStarted = resolve));
    const { base } = await startServer({
      handle: async (incoming) => {
        events.push(`start ${incoming.text}`);
        if (incoming.text === "slow") {
          slowStarted();
          await sleep(100);
        }
        events.push(`end ${incoming.text}`);
        return [];
      },
    });
    const slow = post(base, JSON.stringify(textUpdate("slow")), withSecret);
    await started;
    const fast = post(base, JSON.stringify(textUpdate("fast")), withSecret);
    await Promise.all([slow, fast]);
    expect(events).toEqual(["start slow", "end slow", "start fast", "end fast"]);
  });

  it("answers a request only once its update is handled, so a backlog stays at Telegram", async () => {
    // Each update gets the full time limit from when it starts, not from when
    // its request arrived, so one queued behind another isn't answered unhandled.
    const finished = new Map<string, number>();
    const { base } = await startServer(
      {
        handle: async (incoming) => {
          await sleep(60);
          finished.set(incoming.text, Date.now());
          return [];
        },
      },
      { timeoutMilliseconds: 100 },
    );
    const first = post(base, JSON.stringify(textUpdate("first")), withSecret);
    const second = post(base, JSON.stringify(textUpdate("second")), withSecret).then(() => Date.now());
    await first;
    const secondAnsweredAt = await second;
    expect(finished.get("second")).toBeDefined();
    expect(secondAnsweredAt).toBeGreaterThanOrEqual(finished.get("second")!);
  });

  it("keeps handling updates after a body that is JSON but not an update", async () => {
    const { base, sent } = await startServer(echoCore);
    await post(base, "null", withSecret);
    const response = await post(base, JSON.stringify(textUpdate("chicken rice")), withSecret);
    expect(response.status).toBe(200);
    expect(sent()).toEqual([expect.objectContaining({ text: "got: chicken rice" })]);
  });

  it("waits on close for an update still running past the time limit", async () => {
    let finished = false;
    const { base, server } = await startServer(
      {
        handle: async () => {
          await sleep(150);
          finished = true;
          return [];
        },
      },
      { timeoutMilliseconds: 100 },
    );
    expect((await post(base, JSON.stringify(textUpdate("slow")), withSecret)).status).toBe(200);
    expect(finished).toBe(false);
    await server.close();
    expect(finished).toBe(true);
  });

  it("moves on to the next update when one hangs, and still closes", async () => {
    const handled: string[] = [];
    const { base, server } = await startServer(
      {
        handle: async (incoming) => {
          if (incoming.text === "hang") await new Promise(() => {});
          handled.push(incoming.text);
          return [];
        },
      },
      { timeoutMilliseconds: 100 },
    );
    expect((await post(base, JSON.stringify(textUpdate("hang")), withSecret)).status).toBe(200);
    await post(base, JSON.stringify(textUpdate("next")), withSecret);
    await sleep(200);
    expect(handled).toEqual(["next"]);
    await server.close();
  });
});

describe("registerWebhook", () => {
  it("registers the URL with the secret token, and asks Telegram for one update at a time", async () => {
    const { bot, calls } = fakeTelegramBot({ handle: async () => [] });
    await registerWebhook(bot, { url: "https://bot.example.com/telegram", secretToken: SECRET });
    expect(calls).toEqual([
      {
        method: "setWebhook",
        payload: { url: "https://bot.example.com/telegram", secret_token: SECRET, max_connections: 1 },
      },
    ]);
  });
});
