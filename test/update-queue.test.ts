import { PGlite } from "@electric-sql/pglite";
import { describe, expect, it, onTestFinished } from "vitest";
import type { BotCore } from "../src/core/bot.ts";
import { fromPGlite } from "../src/db/db.ts";
import { migrate } from "../src/db/migrate.ts";
import { claimUpdate } from "../src/telegram/update-claims.ts";
import { queueUpdatesPerChat } from "../src/telegram/update-queue.ts";
import { APOLOGY, eventually, fakeTelegramBot, sleep, textUpdate } from "./fake-telegram.ts";

async function queuedBot(core: BotCore, options: Parameters<typeof queueUpdatesPerChat>[1] = {}) {
  const fake = fakeTelegramBot(core);
  await fake.bot.init();
  const queue = queueUpdatesPerChat(fake.bot, options);
  return { ...fake, queue };
}

/** A core that records when each message starts and ends, sleeping as many ms as the message says. */
function recordingCore() {
  const events: string[] = [];
  const core: BotCore = {
    handle: async (incoming) => {
      const text = incoming.kind === "text" ? incoming.text : incoming.kind;
      events.push(`start ${text}`);
      await sleep(Number(/\d+/.exec(text)?.[0] ?? 0));
      events.push(`end ${text}`);
      return [];
    },
  };
  return { core, events };
}

describe("queueUpdatesPerChat", () => {
  it("takes an update at once and handles it in the background", async () => {
    const { core, events } = recordingCore();
    const { bot, queue } = await queuedBot(core);
    await bot.handleUpdate(textUpdate("slow 100"));
    expect(events).not.toContain("end slow 100");
    await queue.settled(1000);
    expect(events).toEqual(["start slow 100", "end slow 100"]);
  });

  it("handles one chat's updates one at a time, in the order they arrived", async () => {
    const { core, events } = recordingCore();
    const { bot, queue } = await queuedBot(core);
    await bot.handleUpdate(textUpdate("first 80", 1));
    await bot.handleUpdate(textUpdate("second 0", 1));
    await queue.settled(1000);
    expect(events).toEqual(["start first 80", "end first 80", "start second 0", "end second 0"]);
  });

  it("doesn't make one User wait for another User's slow update", async () => {
    const { core, events } = recordingCore();
    const { bot, queue } = await queuedBot(core);
    await bot.handleUpdate(textUpdate("slow 150", 1));
    await bot.handleUpdate(textUpdate("quick 0", 2));
    await eventually(() => expect(events).toContain("end quick 0"));
    expect(events).not.toContain("end slow 150");
    await queue.settled(1000);
  });

  it("handles an update Telegram sends again only once", async () => {
    let handled = 0;
    const { bot, queue } = await queuedBot({ handle: async () => (handled++, await sleep(50), []) });
    const update = textUpdate("chicken rice");
    await bot.handleUpdate(update);
    await bot.handleUpdate(update);
    await queue.settled(1000);
    await bot.handleUpdate(update);
    await queue.settled(1000);
    expect(handled).toBe(1);
  });

  it("apologises when handling fails, without rejecting", async () => {
    const { bot, queue, sent } = await queuedBot({
      handle: async () => {
        throw new Error("model is down");
      },
    });
    await expect(bot.handleUpdate(textUpdate("chicken rice"))).resolves.toBeUndefined();
    await queue.settled(1000);
    expect(sent()).toEqual([expect.objectContaining({ chat_id: 42, text: APOLOGY })]);
  });

  it("keeps handling updates after one that isn't an update at all", async () => {
    const { bot, queue, sent } = await queuedBot({ handle: async (incoming) => [{ text: `got: ${incoming.kind === "text" ? incoming.text : incoming.kind}` }] });
    await bot.handleUpdate(null as never);
    await bot.handleUpdate(textUpdate("chicken rice"));
    await queue.settled(1000);
    expect(sent()).toEqual([expect.objectContaining({ text: "got: chicken rice" })]);
  });

  it("keeps a chat's next update waiting while one runs past the warning time", async () => {
    const { core, events } = recordingCore();
    const { bot, queue } = await queuedBot(core, { warnAfterMilliseconds: 20 });
    await bot.handleUpdate(textUpdate("slow 120", 7));
    await bot.handleUpdate(textUpdate("next 0", 7));
    await queue.settled(1000);
    expect(events).toEqual(["start slow 120", "end slow 120", "start next 0", "end next 0"]);
  });

  it("gives up waiting in settled() at its limit for an update that never finishes", async () => {
    const { bot, queue } = await queuedBot({ handle: () => new Promise(() => {}) });
    await bot.handleUpdate(textUpdate("hang"));
    await bot.handleUpdate(textUpdate("queued behind it"));
    const started = Date.now();
    await queue.settled(100);
    expect(Date.now() - started).toBeLessThan(500);
  });

  it("rejects, and doesn't handle the update, when claiming it fails", async () => {
    let handled = 0;
    const { bot } = await queuedBot(
      { handle: async () => (handled++, []) },
      {
        claim: async () => {
          throw new Error("database is down");
        },
      },
    );
    await expect(bot.handleUpdate(textUpdate("chicken rice"))).rejects.toThrow("database is down");
    await sleep(20);
    expect(handled).toBe(0);
  });

  it("handles an update only once across instances that claim in the same database", async () => {
    const db = fromPGlite(new PGlite());
    onTestFinished(() => db.close());
    await migrate(db);
    let handled = 0;
    const core: BotCore = { handle: async () => (handled++, []) };
    const claim = (updateId: number) => claimUpdate(db, updateId);
    const before = await queuedBot(core, { claim });
    const afterRestart = await queuedBot(core, { claim });
    const update = textUpdate("chicken rice");
    await before.bot.handleUpdate(update);
    await before.queue.settled(1000);
    await afterRestart.bot.handleUpdate(update);
    await afterRestart.queue.settled(1000);
    expect(handled).toBe(1);
  });
});
