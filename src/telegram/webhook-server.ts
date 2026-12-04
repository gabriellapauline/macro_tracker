import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { type Bot, webhookCallback } from "grammy";

export interface WebhookServer {
  address(): AddressInfo | string | null;
  /** Stops taking requests and closes every connection. */
  close(): Promise<void>;
}

/**
 * Serves Telegram's webhook on `path` and a health check on GET /health.
 * grammY's webhookCallback rejects any update whose
 * X-Telegram-Bot-Api-Secret-Token header isn't `secretToken`.
 *
 * Give it a bot wrapped by queueUpdatesPerChat, so each request is answered
 * as soon as its update is queued.
 */
export async function startWebhookServer(
  bot: Bot,
  options: {
    port: number;
    path: string;
    secretToken: string;
    /** grammY's webhook timeout; default 10s. */
    timeoutMilliseconds?: number;
  },
): Promise<WebhookServer> {
  // Fetch the bot's info now, so a bad token fails startup and a request is
  // checked for the secret token before anything calls Telegram.
  await bot.init();
  const handleWebhook = webhookCallback(bot, "http", {
    secretToken: options.secretToken,
    // Only a backstop: with the update queue, a request is answered at once.
    // If an update ever did run long, answering 200 anyway (rather than an
    // error) keeps Telegram from sending it again.
    onTimeout: "return",
    timeoutMilliseconds: options.timeoutMilliseconds,
  });

  // Requests still being answered, so shutdown can drop their keep-alive
  // connections instead of waiting for them to time out.
  const open = new Set<ServerResponse>();
  let closing: Promise<void> | undefined;

  const server = createServer((req, res) => {
    open.add(res);
    res.once("close", () => open.delete(res));
    if (closing) res.shouldKeepAlive = false;
    // Not `new URL(...)`: it throws on targets Node's parser lets through, like `//a:99999/`.
    const path = (req.url ?? "/").split("?")[0];
    if (req.method === "GET" && path === "/health") {
      res.writeHead(200, { "Content-Type": "text/plain" }).end("ok");
    } else if (req.method === "POST" && path === options.path) {
      handleWebhook(req, res).catch((error: unknown) => {
        // A body that isn't JSON can never be handled: answer 200, since
        // Telegram would resend it on an error status and, with
        // max_connections 1, every later update would wait behind it. Any
        // other failure (e.g. the database couldn't record the update) gets
        // 500, so Telegram sends the update again later.
        console.error("Webhook request failed", error);
        if (!res.headersSent) res.writeHead(error instanceof SyntaxError ? 200 : 500);
        res.end();
      });
    } else {
      res.writeHead(404).end();
    }
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(options.port, () => {
      server.off("error", reject);
      resolve();
    });
  });

  return {
    address: () => server.address(),
    close() {
      closing ??= (async () => {
        for (const res of open) if (!res.headersSent) res.shouldKeepAlive = false;
        const stopped = new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
        // A client still holding a connection open, e.g. one that never
        // finished its request, mustn't keep the process alive until the host
        // kills it: give answers a moment to flush, then drop what's left.
        await Promise.race([stopped, sleep(1000)]);
        server.closeAllConnections();
        await stopped;
      })();
      return closing;
    },
  };
}

/**
 * Registers the webhook. Telegram sends one update at a time and waits for
 * the answer, which comes as soon as the update is queued, so updates arrive
 * in the order they were sent.
 */
export async function registerWebhook(bot: Bot, webhook: { url: string; secretToken: string }): Promise<void> {
  await bot.api.setWebhook(webhook.url, { secret_token: webhook.secretToken, max_connections: 1 });
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms).unref());
}
