import { type AddressInfo, connect } from "node:net";
import { describe, expect, it, onTestFinished } from "vitest";
import type { BotCore } from "../src/core/bot.ts";
import { queueUpdatesPerChat } from "../src/telegram/update-queue.ts";
import { registerWebhook, startWebhookServer } from "../src/telegram/webhook-server.ts";
import { APOLOGY, eventually, fakeTelegramBot, sleep, textUpdate } from "./fake-telegram.ts";

const SECRET = "test_secret-123";
const PATH = "/telegram";
const withSecret = { "X-Telegram-Bot-Api-Secret-Token": SECRET };

/** The real bot, update queue and HTTP server, as main.ts wires them, talking to a fake Telegram. */
async function startServer(
  core: BotCore,
  options: { timeoutMilliseconds?: number; claim?: (updateId: number) => Promise<boolean> } = {},
) {
  const { bot, calls, sent } = fakeTelegramBot(core);
  const queue = queueUpdatesPerChat(bot, { claim: options.claim });
  const server = await startWebhookServer(bot, {
    port: 0,
    path: PATH,
    secretToken: SECRET,
    timeoutMilliseconds: options.timeoutMilliseconds,
  });
  onTestFinished(() => server.close());
  const { port } = server.address() as AddressInfo;
  return { base: `http://127.0.0.1:${port}`, port, calls, sent, server, queue };
}

const echoCore: BotCore = { handle: async (incoming) => [{ text: `got: ${incoming.kind === "text" ? incoming.text : incoming.kind}` }] };

function countingCore() {
  const core = { handled: 0, handle: async () => (core.handled++, []) };
  return core;
}

function post(base: string, body: string, headers: Record<string, string> = {}) {
  return fetch(`${base}${PATH}`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body });
}

/** Sends raw bytes and returns the status line of the answer. */
function rawRequest(port: number, request: string): Promise<string> {
  return new Promise((resolve) => {
    const socket = connect(port, "127.0.0.1", () => socket.write(request));
    let data = "";
    socket.on("data", (chunk) => (data += chunk));
    socket.on("close", () => resolve(data.split("\r\n")[0] ?? ""));
  });
}

describe("webhook server", () => {
  it("answers GET /health with 200", async () => {
    const { base } = await startServer(echoCore);
    expect((await fetch(`${base}/health`)).status).toBe(200);
  });

  it("rejects an update without the secret-token header, and doesn't handle it", async () => {
    const core = countingCore();
    const { base, sent } = await startServer(core);
    expect((await post(base, JSON.stringify(textUpdate("chicken rice")))).status).toBe(401);
    await sleep(50);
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
    await sleep(50);
    expect(core.handled).toBe(0);
  });

  it("hands an update with the right secret token to the bot, which replies", async () => {
    const { base, sent } = await startServer(echoCore);
    expect((await post(base, JSON.stringify(textUpdate("chicken rice")), withSecret)).status).toBe(200);
    await eventually(() => expect(sent()).toEqual([expect.objectContaining({ chat_id: 42, text: "got: chicken rice" })]));
  });

  it("handles an update that outlasts the webhook timeout exactly once, even when Telegram sends it again", async () => {
    let handled = 0;
    let finished = false;
    // grammY's webhook timeout at 50ms; the update takes 300ms.
    const { base, queue } = await startServer(
      {
        handle: async () => {
          handled++;
          await sleep(300);
          finished = true;
          return [];
        },
      },
      { timeoutMilliseconds: 50 },
    );
    const update = JSON.stringify(textUpdate("chicken rice"));
    const first = await post(base, update, withSecret);
    expect(first.status).toBe(200);
    expect(finished).toBe(false);
    // Telegram resending it, e.g. after a lost answer, while it's still being handled and after.
    expect((await post(base, update, withSecret)).status).toBe(200);
    await queue.settled(2000);
    expect((await post(base, update, withSecret)).status).toBe(200);
    await queue.settled(2000);
    expect(finished).toBe(true);
    expect(handled).toBe(1);
  });

  it("answers 500 when the update can't be recorded, so Telegram sends it again later", async () => {
    const core = countingCore();
    const { base } = await startServer(core, {
      claim: async () => {
        throw new Error("database is down");
      },
    });
    expect((await post(base, JSON.stringify(textUpdate("chicken rice")), withSecret)).status).toBe(500);
    await sleep(50);
    expect(core.handled).toBe(0);
  });

  it("answers 200 and apologises when handling fails, so Telegram doesn't send the update again", async () => {
    const { base, sent } = await startServer({
      handle: async () => {
        throw new Error("model is down");
      },
    });
    expect((await post(base, JSON.stringify(textUpdate("chicken rice")), withSecret)).status).toBe(200);
    await eventually(() => expect(sent()).toEqual([expect.objectContaining({ chat_id: 42, text: APOLOGY })]));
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
    const { base, port } = await startServer(echoCore);
    const status = await rawRequest(port, "GET //a:99999/ HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n");
    expect(status).toMatch(/^HTTP\/1\.1 404/);
    expect((await fetch(`${base}/health`)).status).toBe(200);
  });

  it("closes despite a client that never finishes its request", async () => {
    const { port, server } = await startServer(echoCore);
    const socket = connect(port, "127.0.0.1");
    onTestFinished(() => void socket.destroy());
    await new Promise<void>((resolve) => socket.once("connect", resolve));
    socket.write("GET /health HTTP/1.1\r\nHost: x\r\n");
    await sleep(50);
    const started = Date.now();
    await server.close();
    expect(Date.now() - started).toBeLessThan(3000);
  });

  it("closes without waiting on a client's keep-alive connection", async () => {
    const { base, server } = await startServer(echoCore);
    expect((await fetch(`${base}/health`)).status).toBe(200);
    const started = Date.now();
    await server.close();
    expect(Date.now() - started).toBeLessThan(1000);
  });

  it("refuses new connections, health checks included, once it is shutting down", async () => {
    const { base, server } = await startServer(echoCore);
    const closed = server.close();
    const health = await fetch(`${base}/health`).then((r) => r.status, () => "refused");
    await closed;
    expect(health).toBe("refused");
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
