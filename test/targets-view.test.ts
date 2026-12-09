import { describe, expect, it } from "vitest";
import { createTestBot, privateText } from "./harness.ts";

// Days are UTC+8: 05:00Z is 13:00 the same Day. 7 Dec 2026 is a Monday.
const mon = new Date("2026-12-07T05:00:00Z");

async function view(bot: Awaited<ReturnType<typeof createTestBot>>, text = "/targets") {
  const replies = await bot.handle(privateText(1, text), mon);
  expect(replies).toHaveLength(1);
  return replies[0]!;
}

describe("Targets view", () => {
  it("explains how to set a Target when there is none, and is a plain reply", async () => {
    const bot = await createTestBot({});
    const reply = await view(bot);
    expect(reply.text).toContain("No Target");
    expect(reply.text).toContain("/target 160p 250c 70f");
    expect(reply.text).toContain("/preset");
    expect(reply.buttons).toBeUndefined();
  });

  it("shows a plain /target as today's Target and its origin", async () => {
    const bot = await createTestBot({});
    await bot.handle(privateText(1, "/target 160p 250c 70f 2200 kcal"), mon);
    const reply = await view(bot);
    expect(reply.text).toContain("160p 250c 70f · 2200 kcal");
    expect(reply.text).toContain("/target");
    expect(reply.text).not.toContain("Weekly Schedule:");
  });

  it("shows the Weekly Schedule preset as the origin, one line per weekday, and the presets", async () => {
    const bot = await createTestBot({});
    await bot.handle(privateText(1, "/preset training 160p 250c 70f"), mon);
    await bot.handle(privateText(1, "/preset rest 100p 100c 50f"), mon);
    await bot.handle(privateText(1, "/schedule mon-fri training"), mon);
    await bot.handle(privateText(1, "/schedule weekends rest"), mon);
    const reply = await view(bot);
    expect(reply.html).toBe(true);
    expect(reply.text).toMatch(/Today's Target<\/b>\n• 160p 250c 70f · 2270 kcal\n• [^\n]*Weekly Schedule: training/);
    for (const [day, name] of [
      ["Mon", "training"],
      ["Fri", "training"],
      ["Sat", "rest"],
      ["Sun", "rest"],
    ]) {
      expect(reply.text).toMatch(new RegExp(`${day}\\s+${name}`));
    }
    expect(reply.text).toMatch(/rest\s+100p 100c 50f/);
    for (const command of ["/preset", "/schedule", "/override"]) expect(reply.text).toContain(command);
    expect(reply.buttons).toBeUndefined();
  });

  it("shows a Day Override as the origin, over the Weekly Schedule", async () => {
    const bot = await createTestBot({});
    await bot.handle(privateText(1, "/preset training 160p 250c 70f"), mon);
    await bot.handle(privateText(1, "/preset rest 100p 100c 50f"), mon);
    await bot.handle(privateText(1, "/schedule mon training"), mon);
    await bot.handle(privateText(1, "/override rest"), mon);
    const reply = await view(bot);
    expect(reply.text).toMatch(/Today's Target<\/b>\n• 100p 100c 50f · 1250 kcal\n• [^\n]*Day Override: rest/);
  });

  it("lists presets and the schedule even when no Target applies today", async () => {
    const bot = await createTestBot({});
    await bot.handle(privateText(1, "/preset training 160p 250c 70f"), mon);
    const reply = await view(bot);
    expect(reply.text).toContain("No Target");
    expect(reply.text).toMatch(/training\s+160p 250c 70f/);
    expect(reply.text).toMatch(/Mon\s+—/);
  });

  it("matches the 🎯 Targets button, and /target with amounts still sets a Target", async () => {
    const bot = await createTestBot({});
    expect(await bot.handle(privateText(1, "🎯 Targets"), mon)).toEqual(await bot.handle(privateText(1, "/targets"), mon));
    expect((await bot.handle(privateText(1, "/target 160p 250c 70f"), mon))[0]!.text).toContain("160p 250c 70f");
    expect((await view(bot, "🎯 Targets")).text).toContain("160p 250c 70f");
    expect((await view(bot, "/targets@macro_bot")).text).toContain("160p 250c 70f");
  });
});

describe("Targets view limits", () => {
  it("stays within Telegram's message limit with very many presets", async () => {
    const bot = await createTestBot({});
    for (let i = 0; i < 150; i++) await bot.handle(privateText(1, `/preset preset-number-${i} 160p 250c 70f`), mon);
    const reply = await view(bot);
    expect(reply.text.length).toBeLessThanOrEqual(4096);
    expect(reply.text).toMatch(/and \d+ more/);
    expect(reply.text).toContain("/override");
  });

  it("points /targets with amounts to /target instead of dropping them", async () => {
    const bot = await createTestBot({});
    const reply = await view(bot, "/targets 160p 250c 70f");
    expect(reply.text).toContain("/target 160p 250c 70f");
    expect(reply.text).not.toContain("Weekly Schedule");
  });
});
