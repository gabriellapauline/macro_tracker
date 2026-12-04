import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { type Bot, BotError, webhookCallback } from "grammy";
import type { Update } from "grammy/types";

export interface WebhookServer {
  address(): AddressInfo | string | null;
  /** Stops taking requests, then waits for updates already being handled. */
  close(): Promise<void>;
}

/**
 * Kept well below the (undocumented) time Telegram waits for an answer
 * before it sends the update again, and below Railway's 60s drainingSeconds.
 */
const DEFAULT_TIMEOUT_MS = 25_000;

/**
 * Serves Telegram's webhook on `path` and a health check on GET /health.
 * grammY's webhookCallback rejects any update whose
 * X-Telegram-Bot-Api-Secret-Token header isn't `secretToken`.
 */
export async function startWebhookServer(
  bot: Bot,
  options: {
    port: number;
    path: string;
    secretToken: string;
    /**
     * How long an update may run before its request is answered anyway and the
     * next update starts; default 25s. It goes on running in the background.
     */
    timeoutMilliseconds?: number;
  },
): Promise<WebhookServer> {
  const timeoutMs = options.timeoutMilliseconds ?? DEFAULT_TIMEOUT_MS;
  const updates = handleUpdatesInOrder(bot, timeoutMs);
  // Fetch the bot's info now, so a bad token fails startup and a request is
  // checked for the secret token before anything calls Telegram.
  await bot.init();
  const handleWebhook = webhookCallback(bot, "http", {
    secretToken: options.secretToken,
    // Each request is answered when its update is handled or reaches the time
    // limit, which handleUpdatesInOrder applies from when the update starts.
    timeoutMilliseconds: Infinity,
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
        // Update errors go to the bot's error handler, so this is a request that
        // passed the secret check but couldn't be read, e.g. a body that isn't
        // JSON. Telegram would resend it on an error status, and with
        // max_connections 1 every later update would wait behind it.
        console.error("Webhook request failed", error);
        if (!res.headersSent) res.writeHead(200);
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
        await updates.settled(timeoutMs);
        // Every update is answered by now. A client still holding a connection
        // open, e.g. one that never finished its request, mustn't keep the
        // process alive until the host kills it: give answers a moment to
        // flush, then drop what's left.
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
 * the answer before the next, so updates arrive in order and a backlog stays
 * queued at Telegram rather than in this process's memory.
 */
export async function registerWebhook(bot: Bot, webhook: { url: string; secretToken: string }): Promise<void> {
  await bot.api.setWebhook(webhook.url, { secret_token: webhook.secretToken, max_connections: 1 });
}

/**
 * Makes webhook mode handle updates the way long polling does: one at a time,
 * in the order they arrive, with errors going to the bot's error handler
 * (bot.catch), which grammY only calls when polling. An update that runs past
 * `timeoutMs` stops holding up the next one but goes on in the background.
 */
function handleUpdatesInOrder(bot: Bot, timeoutMs: number) {
  let queue = Promise.resolve();
  /** Every update not yet finished, including ones past the time limit. */
  const running = new Set<Promise<void>>();
  const handleUpdate = bot.handleUpdate.bind(bot);

  // Never rejects: a failed update is answered 200 like any other, so
  // Telegram doesn't send it again and the Meal isn't logged twice.
  bot.handleUpdate = (update, webhookReplyEnvelope) => {
    const turn = queue.then(() => {
      const handling = handleUpdate(update, webhookReplyEnvelope).catch(handleError);
      running.add(handling);
      void handling.finally(() => running.delete(handling));
      return withTimeLimit(handling, update);
    });
    queue = turn;
    return turn;
  };

  async function handleError(error: unknown): Promise<void> {
    try {
      if (error instanceof BotError) await bot.errorHandler(error);
      else console.error("Error handling update", error);
    } catch (handlerError) {
      console.error("Error in the bot's error handler", handlerError);
    }
  }

  function withTimeLimit(handling: Promise<void>, update: Update | null): Promise<void> {
    let timer: NodeJS.Timeout | undefined;
    const timeLimit = new Promise<void>((resolve) => {
      timer = setTimeout(() => {
        console.error(`Update ${update?.update_id} still running after ${timeoutMs}ms; handling the next one`);
        resolve();
      }, timeoutMs);
    });
    return Promise.race([handling, timeLimit]).finally(() => clearTimeout(timer));
  }

  return {
    /** Resolves once every update is finished, or `limitMs` after the queue empties. */
    async settled(limitMs: number): Promise<void> {
      await queue;
      let timer: NodeJS.Timeout | undefined;
      const limit = new Promise<void>((resolve) => (timer = setTimeout(resolve, limitMs)));
      await Promise.race([Promise.allSettled(running), limit]).finally(() => clearTimeout(timer));
      if (running.size > 0) console.error(`Stopping with ${running.size} update(s) still running`);
    },
  };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms).unref());
}
