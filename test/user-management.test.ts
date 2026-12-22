import { describe, expect, it } from "vitest";
import { createRecordingTestBot, privateText, withProfile } from "./harness.ts";

const egg = [{ name: "Egg", quantity: "1 large", protein: 6, carbohydrate: 0, fat: 5, calories: 70 }];
const OWNER = 1;
const FRIEND = 222;
const OTHER = 444;
const STRANGER = 333;
const NOW = new Date("2026-12-12T05:00:00Z");
const hoursLater = (hours: number) => new Date(NOW.getTime() + hours * 3_600_000);
const INVITE_ONLY = "🔒 This bot is invite-only. Ask the owner for an invite code.";
const CODE = /[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}/;

type Profile = { firstName?: string; username?: string };

async function setup() {
  const made = await createRecordingTestBot({ egg }, { ownerTelegramId: OWNER });
  const { bot } = made;
  const newCode = async (now = NOW) => CODE.exec((await bot.handle(privateText(OWNER, "/invite"), now))[0]!.text)![0];
  const say = (id: number, text: string, profile: Profile = {}, now = NOW) =>
    bot.handle(withProfile(privateText(id, text), profile), now);
  /** Invites and admits someone, returning the code they used. */
  const join = async (id: number, profile: Profile) => {
    const code = await newCode();
    await say(id, `/start ${code}`, profile);
    return code;
  };
  const owner = async (text: string) => (await bot.handle(privateText(OWNER, text), NOW))[0]!;
  return { ...made, newCode, say, join, owner };
}

const ALICE = { firstName: "Alice", username: "alice" };

describe("/users", () => {
  it("lists each admitted User's name, @username, id, join Day and the start of their code", async () => {
    const { join, owner } = await setup();
    const code = await join(FRIEND, ALICE);

    const reply = await owner("/users");

    expect(reply.html).toBe(true);
    expect(reply.text).toContain(`Alice (@alice) · ${FRIEND} · joined 12 Dec · ${code.slice(0, 4)}-…`);
    expect(reply.text).not.toContain(code);
  });

  it("says so when nobody has joined", async () => {
    const { owner } = await setup();
    expect((await owner("/users")).text).toContain("No one");
  });

  it("is for the owner only", async () => {
    const { join, say } = await setup();
    await join(FRIEND, ALICE);

    expect(await say(STRANGER, "/users")).toEqual([{ text: INVITE_ONLY }]);
    expect((await say(FRIEND, "/users", ALICE))[0]!.text).not.toContain("Alice (@alice)");
  });

  it("treats names as untrusted: sanitized, and escaped in the HTML reply", async () => {
    const { join, owner } = await setup();
    await join(FRIEND, { firstName: "<b>Mal</b>\n&‮" + "x".repeat(200), username: "not a user<name>" });

    const reply = await owner("/users");

    expect(reply.text).toContain("&lt;b&gt;Mal&lt;/b&gt; &amp;");
    expect(reply.text).not.toMatch(/<b>|‮/);
    expect(reply.text).not.toContain("not a user");
    expect(reply.text).not.toContain("x".repeat(100));
  });

  it("refreshes a User's name and @username when they change", async () => {
    const { join, say, owner } = await setup();
    await join(FRIEND, ALICE);

    await say(FRIEND, "/target 160p 250c 70f", { firstName: "Ali", username: "ali_new" });

    const reply = await owner("/users");
    expect(reply.text).toContain("Ali (@ali_new)");
    expect(reply.text).not.toContain("Alice");
  });

  it("doesn't list the owner, even when the migration admitted their row", async () => {
    const { owner, db } = await setup();
    await db.query("INSERT INTO users (telegram_id, admitted_at) VALUES ($1, now())", [OWNER]);
    expect((await owner("/users")).text).toContain("No one");
  });

  it("lists a User admitted before invites without a code", async () => {
    const { owner, db } = await setup();
    await db.query("INSERT INTO users (telegram_id, admitted_at) VALUES (555, now())");
    expect((await owner("/users")).text).toContain("555");
  });
});

describe("/revoke", () => {
  it("takes an id, an @username or a first name", async () => {
    for (const who of [String(FRIEND), "@Alice", "alice"]) {
      const { join, say, owner } = await setup();
      await join(FRIEND, ALICE);

      const reply = await owner(`/revoke ${who}`);

      expect(reply.text).toContain("Alice");
      expect(reply.text).toContain("data is kept");
      expect((await say(FRIEND, "egg", ALICE, hoursLater(2)))[0]!.text).toBe(INVITE_ONLY);
      expect((await owner("/users")).text).not.toContain("Alice");
    }
  });

  it("finds a first name the way /users shows it, even one the sanitizer changed", async () => {
    const { join, owner } = await setup();
    await join(FRIEND, { firstName: "  Alice\n  B  " });

    expect((await owner("/revoke Alice\n  B")).text).toContain("Revoked");
  });

  it("falls back to the first name when an all-digit argument is no id", async () => {
    const { join, owner } = await setup();
    await join(FRIEND, { firstName: "2024" });

    expect((await owner("/revoke 2024")).text).toContain("Revoked");
  });

  it("asks for the id when a first name matches several Users, and revokes no one", async () => {
    const { join, say, owner } = await setup();
    await join(FRIEND, ALICE);
    await join(OTHER, { firstName: "alice", username: "alice_two" });

    const reply = await owner("/revoke Alice");

    expect(reply.text).toContain(String(FRIEND));
    expect(reply.text).toContain(String(OTHER));
    expect(reply.text).toContain("id");
    expect((await say(FRIEND, "egg", ALICE))[0]!.text).toContain("Logged:");
    expect((await say(OTHER, "egg"))[0]!.text).toContain("Logged:");
  });

  it("says when no one matches, never revokes the owner, and explains itself without an argument", async () => {
    const { owner } = await setup();
    expect((await owner("/revoke nobody")).text).toContain("No admitted User");
    expect((await owner(`/revoke ${OWNER}`)).text).toContain("owner");
    expect((await owner("/revoke")).text).toContain("/revoke");
    expect((await owner(`/revoke ${"9".repeat(25)}`)).text).toContain("No admitted User");
    expect((await owner("egg")).text).toContain("Logged:");
  });

  it("is for the owner only", async () => {
    const { join, say } = await setup();
    await join(FRIEND, ALICE);

    const replies = await say(FRIEND, `/revoke ${FRIEND}`, ALICE);

    expect(replies[0]!.text).not.toContain("Revoked");
    expect((await say(FRIEND, "egg", ALICE))[0]!.text).toContain("Logged:");
  });

  it("keeps a revoked User's data, treats them like a stranger without telling them, and lets a new code bring them back", async () => {
    const { join, say, newCode, owner, db, modelCalls, ownerNotices } = await setup();
    await join(FRIEND, ALICE);
    await say(FRIEND, "egg", ALICE);

    const revoked = await owner(`/revoke ${FRIEND}`);
    const first = await say(FRIEND, "egg", ALICE);
    const second = await say(FRIEND, "egg", ALICE);

    expect(revoked.text).toContain("Revoked");
    expect(first).toEqual([{ text: INVITE_ONLY }]);
    expect(second).toEqual([]);
    expect(modelCalls.filter((c) => c.method !== "findOfficialFacts")).toHaveLength(1);
    expect(ownerNotices).toEqual([]);
    expect((await db.query("SELECT 1 FROM meals WHERE user_id = $1", [FRIEND])).rows).toHaveLength(1);

    const later = hoursLater(2);
    expect((await say(FRIEND, await newCode(later), ALICE, later))[0]!.text).toContain("You're in");
    expect((await say(FRIEND, "egg", ALICE, later))[0]!.text).toContain("Logged:");
    expect((await db.query("SELECT 1 FROM meals WHERE user_id = $1", [FRIEND])).rows).toHaveLength(2);
  });
});
