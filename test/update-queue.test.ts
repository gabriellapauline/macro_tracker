import { describe, expect, it } from "vitest";
import type { BotCore } from "../src/core/bot.ts";
import { queueUpdatesPerChat } from "../src/telegram/update-queue.ts";
import { APOLOGY, eventually, fakeTelegramBot, sleep, textUpdate } from "./fake-telegram.ts";

async function queuedBot(core: BotCore, options: { timeoutMilliseconds?: number } = {}) {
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
      events.push(`start ${incoming.text}`);
      await sleep(Number(/\d+/.exec(incoming.text)?.[0] ?? 0));
      events.push(`end ${incoming.text}`);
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
    const { bot, queue, sent } = await queuedBot({ handle: async (incoming) => [{ text: `got: ${incoming.text}` }] });
    await bot.handleUpdate(null as never);
    await bot.handleUpdate(textUpdate("chicken rice"));
    await queue.settled(1000);
    expect(sent()).toEqual([expect.objectContaining({ text: "got: chicken rice" })]);
  });

  it("lets a chat's next update start when one hangs past the time limit", async () => {
    const handled: string[] = [];
    const { bot, queue } = await queuedBot(
      {
        handle: async (incoming) => {
          if (incoming.text === "hang") await new Promise(() => {});
          handled.push(incoming.text);
          return [];
        },
      },
      { timeoutMilliseconds: 50 },
    );
    await bot.handleUpdate(textUpdate("hang"));
    await bot.handleUpdate(textUpdate("next"));
    await eventually(() => expect(handled).toEqual(["next"]));
    // Shutdown gives up on the hung one at its limit.
    const started = Date.now();
    await queue.settled(100);
    expect(Date.now() - started).toBeLessThan(500);
  });

  it("waits on settled() for an update still running past the time limit", async () => {
    const { core, events } = recordingCore();
    const { bot, queue } = await queuedBot(core, { timeoutMilliseconds: 50 });
    await bot.handleUpdate(textUpdate("slow 150"));
    await sleep(80);
    await queue.settled(1000);
    expect(events).toContain("end slow 150");
  });
});
