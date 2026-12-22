import { cpSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { createBotCore } from "../src/core/bot.ts";
import { migrate } from "../src/db/migrate.ts";
import { createRecordingTestBot, privateDocument, privatePhoto, privateText, scriptedModel, testDatabase } from "./harness.ts";

const egg = [{ name: "Egg", quantity: "1 large", protein: 6, carbohydrate: 0, fat: 5, calories: 70 }];
const OWNER = 1;
const FRIEND = 222;
const STRANGER = 333;
const NOW = new Date("2026-12-12T05:00:00Z");
const hoursLater = (hours: number) => new Date(NOW.getTime() + hours * 3_600_000);
const daysLater = (days: number) => hoursLater(days * 24);

const INVITE_ONLY = "🔒 This bot is invite-only. Ask the owner for an invite code.";
const CODE = /[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}/;

async function inviteBot(options: Parameters<typeof createRecordingTestBot>[1] = {}) {
  const made = await createRecordingTestBot({ egg }, { ownerTelegramId: OWNER, ...options });
  const newCode = async (now = NOW) => {
    const [reply] = await made.bot.handle(privateText(OWNER, "/invite"), now);
    return CODE.exec(reply!.text)![0];
  };
  return { ...made, newCode };
}

describe("invite-only access", () => {
  it("an uninvited User gets only the invite-only reply, with no model call and no User row", async () => {
    const { bot, modelCalls, db } = await inviteBot();

    const replies = await bot.handle(privateText(STRANGER, "2 eggs"), NOW);

    expect(replies).toEqual([{ text: INVITE_ONLY }]);
    expect(modelCalls).toEqual([]);
    expect((await db.query("SELECT 1 FROM users WHERE telegram_id = $1", [STRANGER])).rows).toEqual([]);
  });

  it("answers every kind of message from an uninvited User alike, without downloading their photo or file", async () => {
    const { bot, modelCalls } = await inviteBot();
    const image = { data: new Uint8Array([0xff, 0xd8]), mimeType: "image/jpeg" } as const;
    const photo = privatePhoto(STRANGER, image);

    expect(await bot.handle(photo, NOW)).toEqual([{ text: INVITE_ONLY }]);
    expect(photo.loads()).toBe(0);
    expect(await bot.handle(privateDocument(444, "a,b"), NOW)).toEqual([{ text: INVITE_ONLY }]);
    expect(await bot.handle({ kind: "button", chat: { type: "private" }, from: { id: 555 }, data: "x" }, NOW)).toEqual([
      { text: INVITE_ONLY },
    ]);
    expect(modelCalls).toEqual([]);
  });

  it("replies to an uninvited User once an hour, however much they send", async () => {
    const { bot, modelCalls } = await inviteBot();

    expect(await bot.handle(privateText(STRANGER, "hi"), NOW)).toHaveLength(1);
    expect(await bot.handle(privateText(STRANGER, "hello"), hoursLater(0.1))).toEqual([]);
    expect(await bot.handle(privateText(STRANGER, "/start"), hoursLater(0.5))).toEqual([]);
    expect(await bot.handle(privateText(STRANGER, "2 eggs"), hoursLater(1.1))).toEqual([{ text: INVITE_ONLY }]);
    expect(modelCalls).toEqual([]);
  });

  it("the owner can always use the bot, without a code", async () => {
    const { bot, modelCalls } = await inviteBot();

    const replies = await bot.handle(privateText(OWNER, "egg"), NOW);

    expect(replies[0]!.text).toContain("Logged:");
    expect(modelCalls.filter((c) => c.method !== "findOfficialFacts")).toHaveLength(1);
  });

  it("ignores group chats", async () => {
    const { bot } = await inviteBot();
    const message = { ...privateText(STRANGER, "hi"), chat: { type: "group" as const } };
    expect(await bot.handle(message, NOW)).toEqual([]);
  });

  it("lets everyone in when no owner is set, as in local development", async () => {
    const { bot } = await createRecordingTestBot({ egg });
    expect((await bot.handle(privateText(STRANGER, "egg"), NOW))[0]!.text).toContain("Logged:");
  });
});

describe("/invite", () => {
  it("gives the owner a one-time code, valid for 7 days", async () => {
    const { bot } = await inviteBot();

    const [reply] = await bot.handle(privateText(OWNER, "/invite"), NOW);

    expect(reply!.text).toMatch(/^🎟️ [A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}\n/);
    expect(reply!.text).toContain("7 days");
    expect(reply!.text).toContain("Sat 19 Dec");
  });

  it("still works when the owner adds words, rather than going to the model", async () => {
    const { bot, modelCalls } = await inviteBot();
    const [reply] = await bot.handle(privateText(OWNER, "/invite for my friend"), NOW);
    expect(reply!.text).toMatch(CODE);
    expect(modelCalls).toEqual([]);
  });

  it("is for the owner only: an invited friend is treated as with any unknown command, a stranger is turned away", async () => {
    const { bot, newCode } = await inviteBot();
    await bot.handle(privateText(FRIEND, `/start ${await newCode()}`), NOW);

    const friend = await bot.handle(privateText(FRIEND, "/invite"), NOW);
    const stranger = await bot.handle(privateText(STRANGER, "/invite"), NOW);

    expect(friend).toHaveLength(1);
    expect(friend[0]!.text).not.toMatch(CODE);
    expect(stranger).toEqual([{ text: INVITE_ONLY }]);
  });

  it("makes codes that differ every time, and stores no code in the clear", async () => {
    const { newCode, db } = await inviteBot();
    const codes = new Set<string>();
    for (let i = 0; i < 100; i++) codes.add(await newCode());
    expect(codes.size).toBe(100);

    const { rows } = await db.query<Record<string, unknown>>("SELECT * FROM invite_codes");
    expect(rows).toHaveLength(100);
    const stored = JSON.stringify(rows);
    for (const code of codes) {
      expect(stored).not.toContain(code);
      expect(stored).not.toContain(code.replace("-", ""));
    }
  });
});

describe("joining with a code", () => {
  it("/start <code> admits the User, who can then use the bot", async () => {
    const { bot, newCode, modelCalls } = await inviteBot();
    const code = await newCode();

    const joined = await bot.handle(privateText(FRIEND, `/start ${code}`), NOW);
    const meal = await bot.handle(privateText(FRIEND, "egg"), NOW);

    expect(joined[0]!.text).toContain("You're in");
    expect(meal[0]!.text).toContain("Logged:");
    expect(modelCalls.filter((c) => c.method !== "findOfficialFacts")).toHaveLength(1);
  });

  it("just the code works too, in any case", async () => {
    const { bot, newCode } = await inviteBot();
    const code = await newCode();

    const joined = await bot.handle(privateText(FRIEND, code.toLowerCase()), NOW);

    expect(joined[0]!.text).toContain("You're in");
  });

  it("/start takes the code without its hyphen, but an ordinary 8-letter word alone is no code attempt", async () => {
    const { bot, newCode } = await inviteBot();
    const code = await newCode();

    expect((await bot.handle(privateText(STRANGER, "PASTRAMI"), NOW))[0]!.text).toBe(INVITE_ONLY);
    const joined = await bot.handle(privateText(FRIEND, `/start ${code.replace("-", "")}`), NOW);

    expect(joined[0]!.text).toContain("You're in");
  });

  it("a code admits exactly one User, once", async () => {
    const { bot, newCode } = await inviteBot();
    const code = await newCode();

    await bot.handle(privateText(FRIEND, code), NOW);
    const second = await bot.handle(privateText(STRANGER, code), NOW);

    expect(second).toHaveLength(1);
    expect(second[0]!.text).toContain("didn't work");
    expect((await bot.handle(privateText(STRANGER, "egg"), hoursLater(2)))[0]!.text).toBe(INVITE_ONLY);
  });

  it("refuses an expired code", async () => {
    const { bot, newCode } = await inviteBot();
    const code = await newCode();

    const replies = await bot.handle(privateText(FRIEND, code), daysLater(7));

    expect(replies[0]!.text).toContain("didn't work");
    expect((await bot.handle(privateText(FRIEND, code), daysLater(8)))[0]!.text).toContain("didn't work");
  });

  it("accepts a code on the last day it is valid", async () => {
    const { bot, newCode } = await inviteBot();
    const code = await newCode();
    expect((await bot.handle(privateText(FRIEND, code), hoursLater(24 * 7 - 1)))[0]!.text).toContain("You're in");
  });

  it("refuses an unknown code", async () => {
    const { bot } = await inviteBot();
    const replies = await bot.handle(privateText(FRIEND, "/start ABCD-EFGH"), NOW);
    expect(replies[0]!.text).toContain("didn't work");
  });

  it("an admitted User sending a code doesn't use it up", async () => {
    const { bot, newCode } = await inviteBot();
    const code = await newCode();
    const unusedCode = await newCode();
    await bot.handle(privateText(FRIEND, code), NOW);

    await bot.handle(privateText(FRIEND, `/start ${unusedCode}`), NOW);

    expect((await bot.handle(privateText(STRANGER, unusedCode), NOW))[0]!.text).toContain("You're in");
  });

  it("stops answering a User who keeps guessing codes, even with a right one, until the next hour", async () => {
    const { bot, newCode } = await inviteBot();
    const code = await newCode();

    for (const guess of ["AAAA-AAAB", "AAAA-AAAC", "AAAA-AAAD", "AAAA-AAAE", "AAAA-AAAF"]) {
      expect((await bot.handle(privateText(STRANGER, guess), NOW))[0]!.text).toContain("didn't work");
    }

    expect(await bot.handle(privateText(STRANGER, code), NOW)).toEqual([]);
    expect((await bot.handle(privateText(STRANGER, code), hoursLater(1.1)))[0]!.text).toContain("You're in");
  });
});

describe("Users who had data before invites", () => {
  it("are admitted by the migration, so nobody is locked out", async () => {
    const dir = mkdtempSync(join(tmpdir(), "migrations-"));
    const all = new URL("../src/db/migrations/", import.meta.url);
    try {
      cpSync(all, dir, { recursive: true, filter: (source) => !source.includes("20261212100000") });
      const db = testDatabase();
      await migrate(db, pathToFileURL(`${dir}/`));
      await db.query("INSERT INTO users (telegram_id) VALUES (777)");
      await migrate(db);
      const bot = createBotCore({ db, model: scriptedModel({ egg }), ownerTelegramId: OWNER });

      expect((await bot.handle(privateText(777, "egg"), NOW))[0]!.text).toContain("Logged:");
      expect(await bot.handle(privateText(STRANGER, "egg"), NOW)).toEqual([{ text: INVITE_ONLY }]);
      await db.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("the global daily model-call cap", () => {
  it("stops every User's model calls once the total is reached, and tells the owner once", async () => {
    const { bot, newCode, modelCalls, ownerNotices } = await inviteBot({ modelCallsPerDayTotal: 3 });
    await bot.handle(privateText(FRIEND, await newCode()), NOW);

    await bot.handle(privateText(OWNER, "egg"), NOW);
    await bot.handle(privateText(FRIEND, "egg"), NOW);
    await bot.handle(privateText(FRIEND, "egg"), NOW);
    const friend = await bot.handle(privateText(FRIEND, "egg"), NOW);
    const owner = await bot.handle(privateText(OWNER, "egg"), NOW);

    expect(friend[0]!.text).toContain("across everyone");
    expect(owner).toEqual(friend);
    expect(modelCalls).toHaveLength(3);
    expect(ownerNotices).toHaveLength(1);
    expect(ownerNotices[0]).toContain("3");
  });

  it("doesn't use a User's own daily calls on a call the cap refused", async () => {
    const { bot, newCode, db } = await inviteBot({ modelCallsPerDayTotal: 1 });
    await bot.handle(privateText(FRIEND, await newCode()), NOW);
    await bot.handle(privateText(OWNER, "egg"), NOW);

    await bot.handle(privateText(FRIEND, "egg"), NOW);

    const { rows } = await db.query("SELECT 1 FROM model_usage WHERE user_id = $1", [FRIEND]);
    expect(rows).toEqual([]);
  });

  it("starts again the next day, and tells the owner again when that day's cap is reached", async () => {
    const { bot, modelCalls, ownerNotices } = await inviteBot({ modelCallsPerDayTotal: 1 });

    await bot.handle(privateText(OWNER, "egg"), NOW);
    await bot.handle(privateText(OWNER, "egg"), NOW);
    const nextDay = await bot.handle(privateText(OWNER, "egg"), daysLater(1));
    await bot.handle(privateText(OWNER, "egg"), daysLater(1));

    expect(nextDay[0]!.text).toContain("Logged:");
    expect(modelCalls).toHaveLength(2);
    expect(ownerNotices).toHaveLength(2);
  });

  it("tries again to tell the owner when sending the notice failed", async () => {
    const failing = await inviteBot({ modelCallsPerDayTotal: 1, failOwnerNotices: true });
    await failing.bot.handle(privateText(OWNER, "egg"), NOW);
    await failing.bot.handle(privateText(OWNER, "egg"), NOW);
    const { rows } = await failing.db.query("SELECT 1 FROM owner_notices");
    expect(rows).toEqual([]);
  });

  it("is checked even when invites are off", async () => {
    const { bot, modelCalls } = await createRecordingTestBot({ egg }, { modelCallsPerDayTotal: 1 });
    await bot.handle(privateText(STRANGER, "egg"), NOW);
    await bot.handle(privateText(STRANGER, "egg"), NOW);
    expect(modelCalls.filter((c) => c.method !== "findOfficialFacts")).toHaveLength(1);
  });

  it("doesn't touch the cap for messages that make no model call", async () => {
    const { bot, ownerNotices } = await inviteBot({ modelCallsPerDayTotal: 0 });
    const replies = await bot.handle(privateText(OWNER, "/target 160p 250c 70f"), NOW);
    expect(replies[0]!.text).toContain("Target");
    expect(ownerNotices).toEqual([]);
    // A cap of 0 is the owner turning the model off, so refusing a call isn't news to them.
    await bot.handle(privateText(OWNER, "egg"), NOW);
    expect(ownerNotices).toEqual([]);
  });
});
