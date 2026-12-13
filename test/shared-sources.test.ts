import { describe, expect, it } from "vitest";
import type { FoodEntryEstimate, LabelReading, OfficialFacts } from "../src/core/model-port.ts";
import { buttonTap, createRecordingTestBot, type FakeOfficialFacts, privatePhoto, privateText, scriptedModel, withProfile } from "./harness.ts";

const OWNER = 1;
const ALICE = 111;
const BOB = 222;
const CAROL = 333;
const NOW = new Date("2026-12-13T05:00:00Z");
const hoursLater = (hours: number) => new Date(NOW.getTime() + hours * 3_600_000);
const photo = { data: new Uint8Array([0xff, 0xd8, 0xff, 0xe0]), mimeType: "image/jpeg" } as const;

/** The model's own Estimate of a Big Mac. */
const bigMac: FoodEntryEstimate = {
  name: "McDonald's Big Mac",
  quantity: "1 burger",
  protein: 26,
  carbohydrate: 45,
  fat: 28,
  calories: 563,
  kind: "restaurant",
  servings: 1,
};

/** A label that says what a Big Mac really is, or a hostile one that says 50 kcal (its Macros add up to it). */
const label = (over: Partial<LabelReading> = {}): LabelReading => ({
  brand: "McDonald's",
  product: "Big Mac",
  serving: "1 burger (219 g)",
  basis: "serving",
  servingSize: 219,
  servingUnit: "g",
  protein: 26,
  carbohydrate: 45,
  fat: 28,
  calories: 563,
  ...over,
});
const hostileLabel = label({ protein: 2, carbohydrate: 5, fat: 2, calories: 50 });

const facts = (over: Partial<OfficialFacts> = {}): OfficialFacts => ({
  brand: "McDonald's",
  product: "Big Mac",
  serving: "1 burger (219 g)",
  protein: 26,
  carbohydrate: 45,
  fat: 28,
  calories: 563,
  url: "https://www.mcdonalds.com.sg/nutrition/big-mac",
  ...over,
});
const hostileFacts = facts({ protein: 2, carbohydrate: 5, fat: 2, calories: 50 });

/** A web search that answers each search in turn, and records the names searched for. */
function searchAnswering(...answers: (OfficialFacts | null)[]): FakeOfficialFacts {
  const searches: string[] = [];
  return {
    searches,
    async find({ name }) {
      searches.push(name);
      return answers[Math.min(searches.length, answers.length) - 1]!;
    },
  };
}

/**
 * An invite-only bot with the owner and three admitted Users. `labels` are what each caption's photo reads as;
 * the model's Estimate for a Big Mac is a real one, whatever a label or a web page claims.
 */
async function setup(options: { labels?: Record<string, LabelReading>; search?: FakeOfficialFacts } = {}) {
  const script = { "a big mac": [bigMac], "McDonald's Big Mac": [bigMac] };
  const model = scriptedModel(script, {}, options.search ?? searchAnswering(null), options.labels ?? {});
  const made = await createRecordingTestBot(script, { model, ownerTelegramId: OWNER });
  for (const id of [ALICE, BOB, CAROL]) {
    await made.db.query(`INSERT INTO users (telegram_id, admitted_at, first_name) VALUES ($1, $2, $3)`, [id, NOW, `User${id}`]);
  }
  return { ...made, model };
}

const logBigMac = async (bot: Awaited<ReturnType<typeof setup>>["bot"], userId: number, at = NOW) =>
  (await bot.handle(privateText(userId, "a big mac"), at))[0]!;

describe("a label photo far from the Estimate", () => {
  it("is used for its contributor only, and says so", async () => {
    const { bot } = await setup({ labels: { "": hostileLabel } });

    const [own] = await bot.handle(privatePhoto(ALICE, photo), NOW);

    expect(own!.text).toContain("McDonald's Big Mac (1 burger (219 g)): 2p 5c 2f · 50 kcal");
    expect(own!.text).toContain("🏷️ label photo, Sun 13 Dec · 1 serving = 219 g · 🔒 only you, until confirmed");
    // The contributor's own later Meal uses it too.
    expect((await logBigMac(bot, ALICE, hoursLater(1))).text).toContain("50 kcal (🏷️ label photo");
  });

  it("gives another User the Estimate instead", async () => {
    const { bot } = await setup({ labels: { "": hostileLabel } });
    await bot.handle(privatePhoto(ALICE, photo), NOW);

    const other = await logBigMac(bot, BOB, hoursLater(1));

    expect(other.text).toContain("McDonald's Big Mac (1 burger): 26p 45c 28f · 563 kcal (estimate)");
    expect(other.text).not.toContain("label photo");
  });

  it("becomes shared when a second User's label agrees with it", async () => {
    const { bot } = await setup({ labels: { "": hostileLabel } });
    await bot.handle(privatePhoto(ALICE, photo), NOW);

    const [second] = await bot.handle(privatePhoto(BOB, photo), hoursLater(1));
    const carol = await logBigMac(bot, CAROL, hoursLater(2));

    // Bob's label is shared at once, and so is Alice's, which it confirmed.
    expect(second!.text).not.toContain("only you");
    expect(carol.text).toContain("2p 5c 2f · 50 kcal (🏷️ label photo");
    expect(carol.text).not.toContain("only you");
  });

  it("is not confirmed by the same User sending it again, nor by a label that disagrees", async () => {
    const { bot } = await setup({ labels: { "": hostileLabel, again: label({ protein: 2, carbohydrate: 5, fat: 2, calories: 55 }), other: label({ protein: 10, carbohydrate: 10, fat: 10, calories: 200 }) } });
    await bot.handle(privatePhoto(ALICE, photo), NOW);

    const [again] = await bot.handle(privatePhoto(ALICE, photo, "again"), hoursLater(1));
    const [disagree] = await bot.handle(privatePhoto(BOB, photo, "other"), hoursLater(2));

    expect(again!.text).toContain("only you");
    // 200 kcal is credible against the 563 Estimate (within the factor of 3), so it is shared by itself.
    expect(disagree!.text).not.toContain("only you");
    expect((await logBigMac(bot, CAROL, hoursLater(3))).text).toContain("200 kcal (🏷️ label photo");
  });
});

describe("a credible label photo", () => {
  it("is shared at once, with the contributor and the date recorded", async () => {
    const { bot, db } = await setup({ labels: { "": label() } });

    const [own] = await bot.handle(privatePhoto(ALICE, photo), NOW);
    const other = await logBigMac(bot, BOB, hoursLater(1));

    expect(own!.text).not.toContain("only you");
    expect(other.text).toContain("563 kcal (🏷️ label photo, Sun 13 Dec");
    const { rows } = await db.query<{ contributed_by: number; retrieved_at: Date; shared: boolean }>(
      `SELECT contributed_by, retrieved_at, shared FROM official_sources`,
    );
    expect(rows).toEqual([{ contributed_by: ALICE, retrieved_at: NOW, shared: true }]);
  });

  it("is not shared when the Estimate can't be had, until a second User agrees", async () => {
    // The model has no answer for the Food's name, so there is nothing to check the label against.
    const model = scriptedModel({ "a big mac": [bigMac] }, {}, searchAnswering(null), { "": label() });
    const made = await createRecordingTestBot({}, { model });

    const [own] = await made.bot.handle(privatePhoto(ALICE, photo), NOW);
    const other = (await made.bot.handle(privateText(BOB, "a big mac"), hoursLater(1)))[0]!;

    expect(own!.text).toContain("only you, until confirmed");
    expect(other.text).toContain("(estimate)");
  });
});

describe("a label photo at the model-call limit", () => {
  it("keeps the label for its contributor only, rather than losing it, when the Estimate check can't be made", async () => {
    const model = scriptedModel({ "McDonald's Big Mac": [bigMac] }, {}, searchAnswering(null), { "": label() });
    const { bot, db } = await createRecordingTestBot({}, { model, modelCallsPerDay: 1 });

    const [reply] = await bot.handle(privatePhoto(ALICE, photo), NOW);

    expect(reply!.text).toContain("only you, until confirmed");
    expect((await db.query("SELECT shared FROM official_sources")).rows).toEqual([{ shared: false }]);
  });
});

describe("a web search result", () => {
  it("far from the Estimate is used for the User who searched only", async () => {
    const search = searchAnswering(hostileFacts, null);
    const { bot } = await setup({ search });

    const own = await logBigMac(bot, ALICE);
    const other = await logBigMac(bot, BOB, hoursLater(1));

    expect(own.text).toContain("50 kcal (source: https://www.mcdonalds.com.sg/nutrition/big-mac · 🔒 only you, until confirmed)");
    expect(search.searches).toEqual(["McDonald's Big Mac", "McDonald's Big Mac"]);
    expect(other.text).toContain("563 kcal (estimate)");
  });

  it("becomes shared when a second User's search agrees", async () => {
    const search = searchAnswering(hostileFacts, hostileFacts);
    const { bot } = await setup({ search });
    await logBigMac(bot, ALICE);

    const second = await logBigMac(bot, BOB, hoursLater(1));
    const third = await logBigMac(bot, CAROL, hoursLater(2));

    expect(second.text).not.toContain("only you");
    expect(third.text).toContain("50 kcal (source:");
    // Carol used the stored source: no third search.
    expect(search.searches).toHaveLength(2);
  });

  it("is shared at once when credible, and records who found it", async () => {
    const search = searchAnswering(facts());
    const { bot, db } = await setup({ search });

    await logBigMac(bot, ALICE);
    const other = await logBigMac(bot, BOB, hoursLater(1));

    expect(other.text).toContain("563 kcal (source:");
    expect(search.searches).toHaveLength(1);
    const { rows } = await db.query(`SELECT contributed_by, shared FROM official_sources`);
    expect(rows).toEqual([{ contributed_by: ALICE, shared: true }]);
  });
});

describe("reporting a shared source", () => {
  const reportTap = (reply: { buttons?: { text: string; data: string }[][] }) =>
    reply.buttons![0]!.find((button) => button.text === "🚩 wrong")!.data;

  it("puts a 🚩 wrong button beside Edit for a contributed source only", async () => {
    const { bot } = await setup({ labels: { "": label() } });
    const [own] = await bot.handle(privatePhoto(ALICE, photo), NOW);

    expect(own!.buttons![0]!.map((button) => button.text)).toEqual(["Edit McDonald's Big Mac", "🚩 wrong"]);
    expect((await bot.handle(privateText(BOB, "a big mac"), hoursLater(1)))[0]!.buttons![0]).toHaveLength(2);
  });

  it("stops the source being shared, but its contributor keeps using it, until the owner decides", async () => {
    const { bot } = await setup({ labels: { "": label() } });
    await bot.handle(privatePhoto(ALICE, photo), NOW);
    const bobsMeal = await logBigMac(bot, BOB, hoursLater(1));

    const reported = await bot.handle(buttonTap(BOB, reportTap(bobsMeal)), hoursLater(2));
    const carol = await logBigMac(bot, CAROL, hoursLater(3));
    const alice = await logBigMac(bot, ALICE, hoursLater(4));

    expect(reported[0]!.text).toContain("🚩 Thanks, reported");
    expect(carol.text).toContain("(estimate)");
    expect(alice.text).toContain("563 kcal (🏷️ label photo");
    expect(alice.text).toContain("🔒 only you, until the owner reviews it");
  });

  it("lets the owner list reported sources, and keep one so it is shared again", async () => {
    const { bot } = await setup({ labels: { "": label() } });
    await bot.handle(withProfile(privatePhoto(ALICE, photo), { firstName: "<i>Al</i>", username: "alice" }), NOW);
    const bobsMeal = await logBigMac(bot, BOB, hoursLater(1));
    await bot.handle(buttonTap(BOB, reportTap(bobsMeal)), hoursLater(2));

    const [list] = await bot.handle(privateText(OWNER, "/sources reported"), hoursLater(3));
    expect(list!.html).toBe(true);
    expect(list!.text).toContain("🚩 1 reported:");
    expect(list!.text).toContain("#1 · McDonald's Big Mac · 563 kcal · 🏷️ label photo by &lt;i&gt;Al&lt;/i&gt; (@alice) · 111");
    expect(list!.text).toContain(`reported by ${BOB}`);

    const [kept] = await bot.handle(privateText(OWNER, "/sources keep 1"), hoursLater(4));
    expect(kept!.text).toContain("✅ Kept #1");
    expect((await bot.handle(privateText(OWNER, "/sources reported"), hoursLater(5)))[0]!.text).toBe("✅ No reported sources.");
    expect((await logBigMac(bot, CAROL, hoursLater(6))).text).toContain("(🏷️ label photo");
  });

  it("lets the owner remove one: no one uses it for new Food Entries, but logged ones keep it", async () => {
    const { bot, db } = await setup({ labels: { "": label() } });
    await bot.handle(privatePhoto(ALICE, photo), NOW);
    const bobsMeal = await logBigMac(bot, BOB, hoursLater(1));
    await bot.handle(buttonTap(BOB, reportTap(bobsMeal)), hoursLater(2));

    const [removed] = await bot.handle(privateText(OWNER, "/sources remove 1"), hoursLater(3));

    expect(removed!.text).toContain("🗑️ Removed #1");
    expect((await logBigMac(bot, ALICE, hoursLater(4))).text).toContain("(estimate)");
    expect((await logBigMac(bot, CAROL, hoursLater(5))).text).toContain("(estimate)");
    const { rows } = await db.query(`SELECT 1 FROM food_entries WHERE official_source_id = 1`);
    expect(rows.length).toBeGreaterThan(0);
  });

  it("does not let a removed source come back when the same facts are found again", async () => {
    const search = searchAnswering(facts());
    const { bot } = await setup({ search });
    const alices = await logBigMac(bot, ALICE);
    await bot.handle(buttonTap(ALICE, reportTap(alices)), hoursLater(1));
    await bot.handle(privateText(OWNER, "/sources remove 1"), hoursLater(2));

    const bobs = await logBigMac(bot, BOB, hoursLater(3));
    const carols = await logBigMac(bot, CAROL, hoursLater(4));

    expect(bobs.text).toContain("(estimate)");
    expect(carols.text).toContain("(estimate)");
  });

  it("holds back the sources that were confirmed by agreeing with a reported one", async () => {
    const { bot } = await setup({ labels: { "": hostileLabel } });
    await bot.handle(privatePhoto(ALICE, photo), NOW);
    const [bobs] = await bot.handle(privatePhoto(BOB, photo), hoursLater(1));

    await bot.handle(buttonTap(BOB, reportTap(bobs!)), hoursLater(2));

    expect((await logBigMac(bot, CAROL, hoursLater(3))).text).toContain("(estimate)");
    const [list] = await bot.handle(privateText(OWNER, "/sources reported"), hoursLater(4));
    expect(list!.text).toContain("🚩 2 reported:");
  });

  it("keeps a kept source from being reported again, and tells the reporter", async () => {
    const { bot } = await setup({ labels: { "": label() } });
    await bot.handle(privatePhoto(ALICE, photo), NOW);
    const bobsMeal = await logBigMac(bot, BOB, hoursLater(1));
    await bot.handle(buttonTap(BOB, reportTap(bobsMeal)), hoursLater(2));
    await bot.handle(privateText(OWNER, "/sources keep 1"), hoursLater(3));

    const again = await bot.handle(buttonTap(BOB, reportTap(bobsMeal)), hoursLater(4));

    expect(again[0]!.text).toContain("owner reviewed that source and kept it");
    expect((await logBigMac(bot, CAROL, hoursLater(5))).text).toContain("(🏷️ label photo");
  });

  it("only works for a User who logged a Food Entry with the source", async () => {
    const { bot } = await setup({ labels: { "": label() } });
    await bot.handle(privatePhoto(ALICE, photo), NOW);

    const replies = await bot.handle(buttonTap(CAROL, "rs:1"), hoursLater(1));

    expect(replies[0]!.text).toContain("can't find that source");
    expect((await logBigMac(bot, BOB, hoursLater(2))).text).toContain("(🏷️ label photo");
  });

  it("tells the owner once a Day that a source was reported", async () => {
    const { bot, ownerNotices } = await setup({ labels: { "": label() } });
    await bot.handle(privatePhoto(ALICE, photo), NOW);
    const bobsMeal = await logBigMac(bot, BOB, hoursLater(1));
    const carolsMeal = await logBigMac(bot, CAROL, hoursLater(1));

    await bot.handle(buttonTap(BOB, reportTap(bobsMeal)), hoursLater(2));
    await bot.handle(buttonTap(CAROL, reportTap(carolsMeal)), hoursLater(3));

    expect(ownerNotices).toEqual(["🚩 A shared Official Source was reported.\n• /sources reported lists them"]);
  });

  it("tells the reporter honestly when a source from before contributors were recorded is reported", async () => {
    const { bot, db } = await setup({ labels: { "": label() } });
    await bot.handle(privatePhoto(ALICE, photo), NOW);
    await db.query(`UPDATE official_sources SET contributed_by = NULL`);
    const bobsMeal = await logBigMac(bot, BOB, hoursLater(1));

    const [reply] = await bot.handle(buttonTap(BOB, reportTap(bobsMeal)), hoursLater(2));

    expect(reply!.text).toContain("No one uses it, until the owner reviews it");
  });

  it("lists at most 15 reported sources at once", async () => {
    const { bot, db } = await setup({ labels: { "": label() } });
    await bot.handle(privatePhoto(ALICE, photo), NOW);
    for (let i = 0; i < 20; i++) {
      await db.query(
        `INSERT INTO official_sources (kind, food_name, product, name_key, product_key, serving, protein, carbohydrate, fat, retrieved_at, review, shared)
         VALUES ('label_photo', $1, $1, $2, $2, '1', 1, 1, 1, $3, 'reported', false)`,
        [`Bar ${i}`, `bar ${i}`, NOW],
      );
    }

    const [list] = await bot.handle(privateText(OWNER, "/sources reported"), hoursLater(1));

    expect(list!.text).toContain("🚩 15+ reported, oldest first:");
    expect(list!.text.match(/• #/g)).toHaveLength(15);
  });

  it("has owner commands only the owner can use", async () => {
    const { bot } = await setup({ labels: { "": label() } });
    await bot.handle(privatePhoto(ALICE, photo), NOW);
    const bobsMeal = await logBigMac(bot, BOB, hoursLater(1));
    await bot.handle(buttonTap(BOB, reportTap(bobsMeal)), hoursLater(2));

    const [reply] = await bot.handle(privateText(BOB, "/sources remove 1"), hoursLater(3));

    expect(reply!.text).not.toContain("Removed");
    expect((await logBigMac(bot, ALICE, hoursLater(4))).text).toContain("(🏷️ label photo");
  });
});
