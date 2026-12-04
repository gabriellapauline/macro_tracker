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
  },
): Promise<WebhookServer> {
  const handled = handleUpdatesInOrder(bot);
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
 * Makes webhook mode handle updates the way long polling does: one at a time,
 * in the order they arrive, with errors going to the bot's error handler
 * (bot.catch), which grammY only calls when polling. Returns a function that
 * resolves once every update queued so far is handled, including ones already
 * answered early after a timeout, so shutdown can wait for them.
 */
function handleUpdatesInOrder(bot: Bot): () => Promise<void> {
  let queue = Promise.resolve();
  const handleUpdate = bot.handleUpdate.bind(bot);
  bot.handleUpdate = (...args) => {
    // Never rejects: a failed update is answered 200 like any other, so
    // Telegram doesn't send it again and the Meal isn't logged twice.
    const handling = queue.then(() => handleUpdate(...args)).catch(handleError);
    queue = handling;
    return handling;
  };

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
