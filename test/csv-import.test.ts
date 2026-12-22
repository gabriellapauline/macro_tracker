import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { buttonTap, createTestBot, privateDocument, privateText } from "./harness.ts";

const fixture = (name: string) => readFileSync(new URL(`./fixtures/imports/${name}`, import.meta.url), "utf8");

// Days are UTC+8 by default: 05:00Z is 13:00 the same Day. 9 Dec 2026 is a Wednesday.
const wed = new Date("2026-12-09T05:00:00Z");
// The Replace and Cancel buttons of the latest prompt a test saw; their data carries the import's token.
let prompt: { yes: string; no: string } = { yes: "", no: "" };
const yes = () => prompt.yes;
const no = () => prompt.no;

/** Sends a CSV file, remembering the buttons of the prompt it gets back. */
async function upload(bot: Awaited<ReturnType<typeof createTestBot>>, content: string, now: Date, fileName?: string) {
  const replies = await bot.handle(privateDocument(1, content, fileName), now);
  const row = replies[0]?.buttons?.[0];
  if (row) prompt = { yes: row[0]!.data, no: row[1]!.data };
  return replies;
}

const script = {
  "chicken rice": [{ name: "Chicken rice", quantity: "1 plate", protein: 30, carbohydrate: 80, fat: 20, calories: 620 }],
  "I had egg": [{ name: "Egg", quantity: "1 large", protein: 6, carbohydrate: 0, fat: 5, calories: 70 }],
  egg: [{ name: "Egg", quantity: "1 large", protein: 6, carbohydrate: 0, fat: 5, calories: 70 }],
};

const GENERIC = "date,food,quantity,protein,carbs,fat,calories\n2026-12-01,Chicken rice,1 plate,30,60,15,525\n2026-12-02,Toast,2 slices,8,30,2,170\n";

describe("CSV import", () => {
  it("imports a generic CSV when no Day overlaps, and the Days show the Imported entries", async () => {
    const bot = await createTestBot(script);

    const replies = await upload(bot, GENERIC, wed);

    expect(replies).toHaveLength(1);
    expect(replies[0]!.html).toBe(true);
    expect(replies[0]!.text).toContain("📥");
    expect(replies[0]!.text).toMatch(/Days\s+2/);
    expect(replies[0]!.text).toMatch(/Food Entries\s+2/);
    const [day] = await bot.handle(privateText(1, "/day 2026-12-01"), wed);
    expect(day!.text).toContain("Chicken rice (1 plate)");
    expect(day!.text).toMatch(/Total\s+30\s+60\s+15\s+525/);
  });

  it("explains /import, and rejects files it can't read", async () => {
    const bot = await createTestBot(script);

    const [how] = await bot.handle(privateText(1, "/import"), wed);
    const [unknown] = await upload(bot, "a,b\n1,2\n", wed);
    const [sheet] = await upload(bot, "PK", wed, "export.xlsx");
    const [empty] = await upload(bot, "date,food,quantity,protein,carbs,fat,calories\n", wed);

    expect(how!.text).toMatch(/MyFitnessPal/);
    expect(how!.text).toMatch(/Cronometer/);
    expect(how!.text).toMatch(/MacroFactor/);
    expect(unknown!.text).toMatch(/couldn't recognise/);
    expect(sheet!.text).toMatch(/\.csv/);
    expect(empty!.text).toMatch(/nothing to import/i);
  });

  it("lists overlapping Days and replaces them only after one confirmation", async () => {
    const bot = await createTestBot(script);
    await bot.handle(privateText(1, "yesterday I had egg"), new Date("2026-12-02T05:00:00Z")); // 1 Dec

    const [ask] = await upload(bot, GENERIC, wed);

    expect(ask!.html).toBe(true);
    expect(ask!.text).toContain("Tue 1 Dec");
    expect(ask!.text).not.toContain("Wed 2 Dec");
    expect(ask!.buttons).toEqual([
      [
        { text: "✅ Replace 1 Day", data: expect.stringMatching(/^imp:yes:\w{8}$/) },
        { text: "❌ Cancel", data: expect.stringMatching(/^imp:no:\w{8}$/) },
      ],
    ]);
    // Nothing changed yet.
    const [before] = await bot.handle(privateText(1, "/day 2026-12-01"), wed);
    expect(before!.text).toContain("Egg (1 large)");
    expect(before!.text).not.toContain("Chicken rice");

    const [done] = await bot.handle(buttonTap(1, yes()), wed);

    expect(done!.text).toContain("📥");
    const [after] = await bot.handle(privateText(1, "/day 2026-12-01"), wed);
    expect(after!.text).toContain("Chicken rice (1 plate)");
    expect(after!.text).not.toContain("Egg");
    // A second tap does nothing twice.
    const [again] = await bot.handle(buttonTap(1, yes()), wed);
    expect(again!.text).toMatch(/no import waiting/);
  });

  it("cancelling leaves the Days as they were", async () => {
    const bot = await createTestBot(script);
    await bot.handle(privateText(1, "yesterday I had egg"), new Date("2026-12-02T05:00:00Z"));
    await upload(bot, GENERIC, wed);

    const [cancelled] = await bot.handle(buttonTap(1, no()), wed);

    expect(cancelled!.text).toMatch(/cancel/i);
    const [day] = await bot.handle(privateText(1, "/day 2026-12-01"), wed);
    expect(day!.text).toContain("Egg (1 large)");
    const [late] = await bot.handle(buttonTap(1, yes()), wed);
    expect(late!.text).toMatch(/no import waiting/);
    const [other] = await bot.handle(privateText(1, "/day 2026-12-02"), wed);
    expect(other!.text).toContain("Nothing logged");
  });

  it("keeps Days outside the import, and other Users' Days", async () => {
    const bot = await createTestBot(script);
    await bot.handle(privateText(1, "egg"), wed);
    await bot.handle(privateText(2, "yesterday I had egg"), new Date("2026-12-02T05:00:00Z"));

    await upload(bot, GENERIC, wed);

    const [today] = await bot.handle(privateText(1, "/today"), wed);
    expect(today!.text).toContain("Egg (1 large)");
    const [other] = await bot.handle(privateText(2, "/day 2026-12-01"), wed);
    expect(other!.text).toContain("Egg (1 large)");
  });

  it("imports MyFitnessPal's daily totals as one 'Imported daily total' Food Entry per Day", async () => {
    const bot = await createTestBot(script);

    await upload(bot, fixture("myfitnesspal.csv"), wed);

    const [day] = await bot.handle(privateText(1, "/day 2026-12-01"), wed);
    expect(day!.text).toContain("Imported daily total (1 day)");
    expect(day!.text).toMatch(/Total\s+65\s+130\s+30\s+1100/);
  });

  it("applies imported Targets to their Days, and the latest becomes the 'imported' preset on every weekday", async () => {
    const bot = await createTestBot(script);
    await bot.handle(privateText(1, "/target 100p 100c 50f"), new Date("2026-12-01T05:00:00Z"));

    const [summary] = await upload(bot, fixture("macrofactor.csv"), wed);

    expect(summary!.text).toMatch(/Targets\s+3/);
    expect(summary!.text).toContain("imported");
    const [first] = await bot.handle(privateText(1, "/day 2026-12-01"), wed);
    expect(first!.text).toMatch(/Target\s+170\s+240\s+65\s+2200/);
    const [last] = await bot.handle(privateText(1, "/day 2026-12-03"), wed);
    expect(last!.text).toMatch(/Target\s+160\s+200\s+60\s+2000/);
    // Today and later Days, on any weekday, use the latest imported Target.
    for (const now of [wed, new Date("2026-12-12T05:00:00Z"), new Date("2026-12-13T05:00:00Z")]) {
      const [view] = await bot.handle(privateText(1, "/today"), now);
      expect(view!.text).toMatch(/Target\s+160\s+200\s+60\s+2000/);
    }
    const [presets] = await bot.handle(privateText(1, "/presets"), wed);
    expect(presets!.text).toContain("imported");
  });

  describe("what imported Targets do to presets and the Weekly Schedule", () => {
    const mon = new Date("2026-12-07T05:00:00Z");
    const TRAINING = /Target\s+160\s+250\s+70\s+2270/;
    const IMPORTED = /Target\s+160\s+200\s+60\s+2000/;

    async function botWithSchedule() {
      const bot = await createTestBot(script);
      await bot.handle(privateText(1, "/preset training 160p 250c 70f"), mon);
      await bot.handle(privateText(1, "/schedule mon-fri training"), mon);
      return bot;
    }
    const todayOn = async (bot: Awaited<ReturnType<typeof createTestBot>>, now: Date) =>
      (await bot.handle(privateText(1, "/today"), now))[0]!.text;

    it("with no presets and no schedule yet, applies 'imported' to every weekday without asking", async () => {
      const bot = await createTestBot(script);

      const [summary] = await upload(bot, fixture("macrofactor.csv"), wed);

      expect(summary!.buttons).toBeUndefined();
      expect(await todayOn(bot, new Date("2026-12-13T05:00:00Z"))).toMatch(IMPORTED); // a Sunday
    });

    it("with an existing schedule, saves the 'imported' preset, leaves the schedule alone and asks", async () => {
      const bot = await botWithSchedule();

      const [summary] = await upload(bot, fixture("macrofactor.csv"), wed);

      expect(summary!.html).toBe(true);
      expect(summary!.buttons).toEqual([
        [
          { text: "🗓️ Use for every day", data: expect.stringMatching(/^isch:use:\w{8}$/) },
          { text: "✋ Keep my schedule", data: expect.stringMatching(/^isch:keep:\w{8}$/) },
        ],
      ]);
      // Each imported Day has its own Target, the schedule still says training.
      const [day] = await bot.handle(privateText(1, "/day 2026-12-03"), wed);
      expect(day!.text).toMatch(IMPORTED);
      expect(await todayOn(bot, wed)).toMatch(TRAINING);
      const [presets] = await bot.handle(privateText(1, "/presets"), wed);
      expect(presets!.text).toContain("imported");
    });

    it("'Use for every day' applies 'imported' to all 7 weekdays from today", async () => {
      const bot = await botWithSchedule();
      const [summary] = await upload(bot, fixture("macrofactor.csv"), wed);

      const [done] = await bot.handle(buttonTap(1, summary!.buttons![0]![0]!.data), wed);

      expect(done!.replace).toBe(true);
      for (const now of [wed, new Date("2026-12-12T05:00:00Z"), new Date("2026-12-13T05:00:00Z")]) {
        expect(await todayOn(bot, now)).toMatch(IMPORTED);
      }
      // Past Days keep what they had.
      const [past] = await bot.handle(privateText(1, "/day 2026-12-08"), wed);
      expect(past!.text).toMatch(TRAINING);
    });

    it("'Keep my schedule' changes nothing, and the buttons work once", async () => {
      const bot = await botWithSchedule();
      const [summary] = await upload(bot, fixture("macrofactor.csv"), wed);

      const [kept] = await bot.handle(buttonTap(1, summary!.buttons![0]![1]!.data), wed);
      const [again] = await bot.handle(buttonTap(1, summary!.buttons![0]![0]!.data), wed);

      expect(kept!.text).toMatch(/kept/i);
      expect(again!.text).toMatch(/no schedule choice waiting/);
      expect(await todayOn(bot, wed)).toMatch(TRAINING);
    });

    it("a button from an older import cannot act on a newer one", async () => {
      const bot = await botWithSchedule();
      const [first] = await upload(bot, fixture("macrofactor.csv"), wed);
      const earlier =
        "Date,Expenditure,Calories (kcal),Protein (g),Fat (g),Carbs (g),Target Protein (g),Target Fat (g),Target Carbs (g)\n2026-11-20,1,,,,,150,50,100\n";
      const [second] = await upload(bot, earlier, wed);
      expect(second!.buttons![0]![0]!.data).not.toBe(first!.buttons![0]![0]!.data);

      const [stale] = await bot.handle(buttonTap(1, first!.buttons![0]![0]!.data), wed);

      expect(stale!.text).toMatch(/older import/);
      expect(await todayOn(bot, wed)).toMatch(TRAINING);
      await bot.handle(buttonTap(1, second!.buttons![0]![0]!.data), wed);
      expect(await todayOn(bot, wed)).toMatch(/Target\s+150\s+100\s+50\s+1450/);
    });

    it("a tap after the choice expired gets a short reply and changes nothing", async () => {
      const bot = await botWithSchedule();
      const [summary] = await upload(bot, fixture("macrofactor.csv"), wed);

      const [late] = await bot.handle(buttonTap(1, summary!.buttons![0]![0]!.data), new Date(wed.getTime() + 11 * 60_000));

      expect(late!.text).toMatch(/timed out/);
      expect(await todayOn(bot, wed)).toMatch(TRAINING);
    });

    it("when the schedule already uses 'imported', a later import changes it only if the User chooses Use", async () => {
      const bot = await createTestBot(script);
      const [first] = await upload(bot, fixture("macrofactor.csv"), wed); // new User: applied to every weekday
      expect(first!.buttons).toBeUndefined();
      const earlier =
        "Date,Expenditure,Calories (kcal),Protein (g),Fat (g),Carbs (g),Target Protein (g),Target Fat (g),Target Carbs (g)\n2026-11-20,1,,,,,150,50,100\n";
      const NEW = /Target\s+150\s+100\s+50\s+1450/;

      const [kept] = await upload(bot, earlier, wed);
      await bot.handle(buttonTap(1, kept!.buttons![0]![1]!.data), wed);
      expect(await todayOn(bot, wed)).toMatch(IMPORTED);

      const [used] = await upload(bot, earlier.replace("2026-11-20", "2026-11-19"), wed);
      await bot.handle(buttonTap(1, used!.buttons![0]![0]!.data), wed);
      expect(await todayOn(bot, wed)).toMatch(NEW);
    });

    it("a later food-only import leaves the earlier schedule choice usable", async () => {
      const bot = await botWithSchedule();
      const [first] = await upload(bot, fixture("macrofactor.csv"), wed);
      const noTargets = "date,food,quantity,protein,carbs,fat,calories\n2026-11-01,Toast,1,8,30,2,170\n";
      await upload(bot, noTargets, wed);

      const [late] = await bot.handle(buttonTap(1, first!.buttons![0]![0]!.data), wed);

      expect(late!.text).toMatch(/now applies on every weekday/);
      expect(await todayOn(bot, wed)).toMatch(IMPORTED);
    });

    it("tapping Cancel on an old prompt says cancelled, not expired", async () => {
      const bot = await createTestBot(script);
      await bot.handle(privateText(1, "yesterday I had egg"), new Date("2026-12-02T05:00:00Z"));
      await upload(bot, GENERIC, wed);

      const [reply] = await bot.handle(buttonTap(1, no()), new Date(wed.getTime() + 11 * 60_000));

      expect(reply!.text).toMatch(/cancelled/);
    });

    it("ignores an image or GIF sent as a file", async () => {
      const bot = await createTestBot(script);
      const document = { ...privateDocument(1, "x", "label.png"), mimeType: "image/png" };

      expect(await bot.handle(document, wed)).toEqual([]);
    });

    it("updates a preset the User already called 'imported'", async () => {
      const bot = await createTestBot(script);
      await bot.handle(privateText(1, "/preset imported 1p 1c 1f"), mon);

      await upload(bot, fixture("macrofactor.csv"), wed);

      const [presets] = await bot.handle(privateText(1, "/presets"), wed);
      expect(presets!.text).toMatch(/imported.*160p 200c 60f/);
    });
  });

  it("never lets Imported data into the knowledge store", async () => {
    const bot = await createTestBot(script);
    await upload(bot, GENERIC, wed);

    const [logged] = await bot.handle(privateText(1, "chicken rice"), wed);

    // Logging the same Food afterwards is still an Estimate from the model, not the imported numbers.
    expect(logged!.text).toContain("Chicken rice (1 plate): 30p 80c 20f · 620 kcal (⚠️ Estimate: no source found)");
  });

  it("replacing a Day deletes nothing but its Meals: its Target stays", async () => {
    const bot = await createTestBot(script);
    await bot.handle(privateText(1, "/target 100p 100c 50f"), new Date("2026-12-01T05:00:00Z"));
    await bot.handle(privateText(1, "egg"), new Date("2026-12-01T05:00:00Z"));
    await bot.handle(privateText(1, "/target 120p 120c 60f"), new Date("2026-12-02T05:00:00Z")); // freezes 1 Dec's Target

    await upload(bot, GENERIC, wed);
    await bot.handle(buttonTap(1, yes()), wed);

    const [day] = await bot.handle(privateText(1, "/day 2026-12-01"), wed);
    expect(day!.text).toContain("Chicken rice");
    expect(day!.text).toMatch(/Target\s+100\s+100\s+50\s+1250/);
  });

  it("asks before overwriting a Day's frozen Target, even when no Meal overlaps", async () => {
    const bot = await createTestBot(script);
    await upload(bot, fixture("macrofactor.csv"), wed);
    const targetsOnly =
      "Date,Expenditure,Calories (kcal),Protein (g),Fat (g),Carbs (g),Target Calories (kcal),Target Protein (g),Target Fat (g),Target Carbs (g)\n2026-12-02,2500,,,,,1800,150,50,180\n";

    const [ask] = await upload(bot, targetsOnly, wed);

    expect(ask!.buttons).toBeDefined();
    expect(ask!.text).toContain("Wed 2 Dec");
    expect(ask!.text).toContain("Targets");
  });

  it("drops a pending import that waited more than 10 minutes", async () => {
    const bot = await createTestBot(script);
    await bot.handle(privateText(1, "yesterday I had egg"), new Date("2026-12-02T05:00:00Z"));
    await upload(bot, GENERIC, wed);

    const [late] = await bot.handle(buttonTap(1, yes()), new Date(wed.getTime() + 11 * 60_000));

    expect(late!.text).toMatch(/waiting too long/);
    const [day] = await bot.handle(privateText(1, "/day 2026-12-01"), wed);
    expect(day!.text).toContain("Egg (1 large)");
  });

  it("tells the User when every row was unreadable", async () => {
    const bot = await createTestBot(script);
    const [reply] = await upload(bot, "date,food,quantity,protein,carbs,fat,calories\n12/03/2026,Egg,1,6,1,5,73\n", wed);
    expect(reply!.text).toMatch(/couldn't read its rows/);
  });

  it("asks again when a Day was logged after the prompt, instead of replacing it unasked", async () => {
    const bot = await createTestBot(script);
    await bot.handle(privateText(1, "yesterday I had egg"), new Date("2026-12-02T05:00:00Z")); // 1 Dec
    await upload(bot, GENERIC, wed);
    await bot.handle(privateText(1, "yesterday I had egg"), new Date("2026-12-03T05:00:00Z")); // 2 Dec, also in the file
    const later = new Date(wed.getTime() + 60_000);

    const [again] = await bot.handle(buttonTap(1, yes()), later);

    expect(again!.text).toContain("Wed 2 Dec");
    const oldYes = yes();
    prompt = { yes: again!.buttons![0]![0]!.data, no: again!.buttons![0]![1]!.data };
    expect(yes()).not.toBe(oldYes);
    const [day] = await bot.handle(privateText(1, "/day 2026-12-02"), later);
    expect(day!.text).toContain("Egg (1 large)");
    // The stale prompt's button no longer works.
    const [stale] = await bot.handle(buttonTap(1, oldYes), later);
    expect(stale!.text).toMatch(/older import/);
    await bot.handle(buttonTap(1, yes()), later);
    const [replaced] = await bot.handle(privateText(1, "/day 2026-12-02"), later);
    expect(replaced!.text).toContain("Toast");
  });

  it("refuses a file that is not valid UTF-8 instead of corrupting names", async () => {
    const bot = await createTestBot(script);
    const bytes = new Uint8Array([0x64, 0x61, 0x74, 0x65, 0x2c, 0x63, 0x72, 0xe8, 0x6d, 0x65]); // "date,cr\xE8me" in Windows-1252
    const document = { ...privateDocument(1, ""), loadFile: async () => bytes, size: bytes.length };

    const [reply] = await bot.handle(document, wed);

    expect(reply!.text).toMatch(/couldn't recognise/);
  });

  it("reads a UTF-16 file", async () => {
    const bot = await createTestBot(script);
    const utf16 = new Uint8Array(Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(GENERIC, "utf16le")]));
    const document = { ...privateDocument(1, ""), loadFile: async () => utf16, size: utf16.length };

    const [reply] = await bot.handle(document, wed);

    expect(reply!.text).toContain("📥");
  });

  it("asks again when a listed Day gained a Meal after the prompt", async () => {
    const bot = await createTestBot(script);
    await upload(bot, fixture("macrofactor.csv"), wed); // gives 1 to 3 Dec a Day Target
    const next = new Date(wed.getTime() + 60_000);
    // Food for 3 Dec, which has a Target but no Meal yet: listed with 0 entries.
    const withFood = "date,food,quantity,protein,carbs,fat,calories\n2026-12-02,Toast,1,8,30,2,170\n";
    const [ask] = await upload(bot, withFood, next);
    expect(ask!.buttons).toBeUndefined(); // no Meal and no Target in this file: nothing to confirm
    const mf =
      "Date,Expenditure,Calories (kcal),Protein (g),Fat (g),Carbs (g),Target Protein (g),Target Fat (g),Target Carbs (g)\n2026-12-02,1,300,10,5,30,150,50,100\n";
    const [prompt] = await upload(bot, mf, next);
    expect(prompt!.text).toContain("Wed 2 Dec"); // listed for its Target (and the Toast just imported)

    await bot.handle(privateText(1, "yesterday I had egg"), new Date("2026-12-03T05:00:00Z")); // a new Egg on 2 Dec
    const [again] = await bot.handle(buttonTap(1, yes()), next);

    expect(again!.buttons).toBeDefined();
    expect(again!.text).toContain("Wed 2 Dec");
    const [day] = await bot.handle(privateText(1, "/day 2026-12-02"), next);
    expect(day!.text).toContain("Egg (1 large)");
  });

  it("only reads files from private chats", async () => {
    const bot = await createTestBot(script);
    const document = { ...privateDocument(1, GENERIC), chat: { type: "group" as const } };

    expect(await bot.handle(document, wed)).toEqual([]);
  });

  it("refuses files that are too big without reading them", async () => {
    const bot = await createTestBot(script);
    let loaded = false;
    const huge = { ...privateDocument(1, GENERIC), size: 50_000_000, loadFile: async () => ((loaded = true), new Uint8Array()) };

    const [reply] = await bot.handle(huge, wed);

    expect(reply!.text).toMatch(/too big/i);
    expect(loaded).toBe(false);
  });
});
