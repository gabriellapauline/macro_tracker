import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { type Bot, BotError, webhookCallback } from "grammy";

export interface WebhookServer {
  address(): AddressInfo | string | null;
  /** Stops taking requests, then waits for updates already being handled. */
  close(): Promise<void>;
}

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
    /** How long a request waits for its update before it's answered anyway; default 10s. */
    timeoutMilliseconds?: number;
    /** How long one update may hold up the ones behind it; default 60s. */
    updateTimeoutMilliseconds?: number;
  },
): Promise<WebhookServer> {
  const handled = handleUpdatesInOrder(bot, options.updateTimeoutMilliseconds ?? 60_000);
  // Fetch the bot's info now, so a bad token fails startup and a request is
  // checked for the secret token before anything calls Telegram.
  await bot.init();
  const handleWebhook = webhookCallback(bot, "http", {
    secretToken: options.secretToken,
    // A slow Meal (the model can take a while) is answered 200 after the
    // timeout and finished in the background. Failing the request instead
    // would make Telegram send the update again, and the Meal would be logged twice.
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
    const path = new URL(req.url ?? "/", "http://localhost").pathname;
    if (req.method === "GET" && path === "/health") {
      res.writeHead(200, { "Content-Type": "text/plain" }).end("ok");
    } else if (req.method === "POST" && path === options.path) {
      handleWebhook(req, res).catch((error: unknown) => {
        // Update errors go to the bot's error handler, so this is a request that
        // passed the secret check but couldn't be read, e.g. a body that isn't JSON.
        console.error("Webhook request failed", error);
        if (!res.headersSent) res.writeHead(error instanceof SyntaxError ? 400 : 500);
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
        await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
        await handled();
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
 * (bot.catch), which grammY only calls when polling. An update answered early
 * after the request timeout waits here for the one before it, but no update
 * holds up the rest for longer than `updateTimeoutMs`. Returns a function that
 * resolves once every update queued so far is handled (or timed out), so
 * shutdown can wait for them.
 */
function handleUpdatesInOrder(bot: Bot, updateTimeoutMs: number): () => Promise<void> {
  let queue = Promise.resolve();
  const handleUpdate = bot.handleUpdate.bind(bot);
  bot.handleUpdate = (...args) => {
    const handling = queue.then(() => withTimeLimit(handleUpdate(...args).catch(handleError), args[0].update_id));
    queue = handling;
    return handling;
  };

  // Never rejects: a failed update is answered 200 like any other, so
  // Telegram doesn't send it again and the Meal isn't logged twice.
  function withTimeLimit(handling: Promise<void>, updateId: number): Promise<void> {
    let timer: NodeJS.Timeout | undefined;
    const timeLimit = new Promise<void>((resolve) => {
      timer = setTimeout(() => {
        console.error(`Update ${updateId} still running after ${updateTimeoutMs}ms; handling the next one`);
        resolve();
      }, updateTimeoutMs);
    });
    return Promise.race([handling, timeLimit]).finally(() => clearTimeout(timer));
  }

  async function handleError(error: unknown): Promise<void> {
    try {
      if (error instanceof BotError) await bot.errorHandler(error);
      else console.error("Error handling update", error);
    } catch (handlerError) {
      console.error("Error in the bot's error handler", handlerError);
    }
  }

  return () => queue;
}
