import { describe, expect, it } from "vitest";
import { createTestBot, privateLocation, privateText } from "./harness.ts";

const egg = [{ name: "Egg", quantity: "1 large", protein: 6, carbohydrate: 0, fat: 5, calories: 70 }];

describe("setting a time zone", () => {
  it("sets the time zone from a city name and shows the new local time", async () => {
    const bot = await createTestBot({});

    const replies = await bot.handle(privateText(111, "/timezone London"), new Date("2026-12-04T14:05:00Z"));

    expect(replies).toEqual([{ text: "Your time zone is now Europe/London. It's 14:05 on Fri 4 Dec there." }]);
  });

  it("matches city names without regard to case, spaces or underscores", async () => {
    const bot = await createTestBot({});
    const now = new Date("2026-12-04T14:05:00Z");

    const kualaLumpur = await bot.handle(privateText(111, "/timezone kuala lumpur"), now);
    const newYork = await bot.handle(privateText(111, "/timezone NEW_YORK"), now);

    expect(kualaLumpur[0]!.text).toBe("Your time zone is now Asia/Kuala_Lumpur. It's 22:05 on Fri 4 Dec there.");
    expect(newYork[0]!.text).toBe("Your time zone is now America/New_York. It's 09:05 on Fri 4 Dec there.");
  });

  it("accepts an IANA time zone name", async () => {
    const bot = await createTestBot({});

    const replies = await bot.handle(privateText(111, "/timezone europe/london"), new Date("2026-12-04T14:05:00Z"));

    expect(replies[0]!.text).toBe("Your time zone is now Europe/London. It's 14:05 on Fri 4 Dec there.");
  });

  it("finds cities the runtime lists under an older name, such as Kolkata", async () => {
    const bot = await createTestBot({});

    const replies = await bot.handle(privateText(111, "/timezone Kolkata"), new Date("2026-12-04T14:05:00Z"));

    expect(replies[0]!.text).toMatch(/^Your time zone is now Asia\/Kolkata\. It's 19:35 on Fri 4 Dec there\.$/);
  });

  it("knows big cities that IANA doesn't name a zone after", async () => {
    const bot = await createTestBot({});
    const now = new Date("2026-12-04T14:05:00Z");

    const sanFrancisco = await bot.handle(privateText(111, "/timezone San Francisco"), now);
    const beijing = await bot.handle(privateText(111, "/timezone beijing"), now);
    const manchester = await bot.handle(privateText(111, "/timezone Manchester"), now);

    expect(sanFrancisco[0]!.text).toMatch(/^Your time zone is now America\/Los_Angeles\./);
    expect(beijing[0]!.text).toMatch(/^Your time zone is now Asia\/Shanghai\./);
    expect(manchester[0]!.text).toMatch(/^Your time zone is now Europe\/London\./);
  });

  it("shows a renamed city under its current name", async () => {
    const bot = await createTestBot({});

    const replies = await bot.handle(privateText(111, "/timezone kyiv"), new Date("2026-12-04T14:05:00Z"));

    expect(replies[0]!.text).toBe("Your time zone is now Europe/Kyiv. It's 16:05 on Fri 4 Dec there.");
  });

  it("uses the current name when given an IANA name or an old city spelling", async () => {
    const bot = await createTestBot({});
    const now = new Date("2026-12-04T14:05:00Z");

    const iana = await bot.handle(privateText(111, "/timezone Asia/Kolkata"), now);
    const oldSpelling = await bot.handle(privateText(111, "/timezone Saigon"), now);

    expect(iana[0]!.text).toMatch(/^Your time zone is now Asia\/Kolkata\./);
    expect(oldSpelling[0]!.text).toMatch(/^Your time zone is now Asia\/Ho_Chi_Minh\./);
  });

  it("works when Telegram adds the bot's username to the command", async () => {
    const bot = await createTestBot({});

    const replies = await bot.handle(privateText(111, "/timezone@MacroBot London"), new Date("2026-12-04T14:05:00Z"));

    expect(replies[0]!.text).toBe("Your time zone is now Europe/London. It's 14:05 on Fri 4 Dec there.");
  });

  it("replies with a hint, and keeps the time zone, when the city is unknown", async () => {
    const bot = await createTestBot({ egg });

    const replies = await bot.handle(privateText(111, "/timezone Atlantis"), new Date("2026-12-04T14:05:00Z"));
    await bot.handle(privateText(111, "egg"), new Date("2026-12-04T15:00:00Z")); // 23:00 on 4 Dec in UTC+8
    const next = await bot.handle(privateText(111, "egg"), new Date("2026-12-04T16:30:00Z")); // 00:30 on 5 Dec in UTC+8

    expect(replies).toEqual([
      {
        text:
          'I couldn\'t find a time zone for "Atlantis". Try the nearest big city, e.g. "/timezone London", ' +
          "or share your location.",
      },
    ]);
    expect(next[0]!.text).toContain("Day total: 6p 0c 5f · 70 kcal");
  });

  it("doesn't take time zone abbreviations or UTC offsets, which can't follow daylight saving", async () => {
    const bot = await createTestBot({});
    const now = new Date("2026-12-04T14:05:00Z");

    const abbreviation = await bot.handle(privateText(111, "/timezone EST"), now);
    const offset = await bot.handle(privateText(111, "/timezone +08:00"), now);

    expect(abbreviation[0]!.text).toMatch(/^I couldn't find a time zone for "EST"/);
    expect(offset[0]!.text).toMatch(/^I couldn't find a time zone for "\+08:00"/);
  });

  it("doesn't take Etc/GMT zones, whose signs are the reverse of what they look like", async () => {
    const bot = await createTestBot({});

    const replies = await bot.handle(privateText(111, "/timezone Etc/GMT+8"), new Date("2026-12-04T14:05:00Z"));

    expect(replies[0]!.text).toMatch(/^I couldn't find a time zone for "Etc\/GMT\+8"/);
  });

  it("doesn't take the runtime's other fixed-offset zones either", async () => {
    const bot = await createTestBot({});

    const replies = await bot.handle(privateText(111, "/timezone SystemV/EST5"), new Date("2026-12-04T14:05:00Z"));

    expect(replies[0]!.text).toMatch(/^I couldn't find a time zone for "SystemV\/EST5"/);
  });

  it("matches city names typed with accents", async () => {
    const bot = await createTestBot({});
    const now = new Date("2026-12-04T14:05:00Z");

    const saoPaulo = await bot.handle(privateText(111, "/timezone São Paulo"), now);
    const zurich = await bot.handle(privateText(111, "/timezone Zürich"), now);

    expect(saoPaulo[0]!.text).toMatch(/^Your time zone is now America\/Sao_Paulo\./);
    expect(zurich[0]!.text).toMatch(/^Your time zone is now Europe\/Zurich\./);
  });

  it("still takes UTC by name", async () => {
    const bot = await createTestBot({});

    const replies = await bot.handle(privateText(111, "/timezone UTC"), new Date("2026-12-04T14:05:00Z"));

    expect(replies[0]!.text).toBe("Your time zone is now UTC. It's 14:05 on Fri 4 Dec there.");
  });

  it("keeps the hint short enough for Telegram when the city is very long", async () => {
    const bot = await createTestBot({});

    const replies = await bot.handle(privateText(111, `/timezone ${"x".repeat(5000)}`), new Date("2026-12-04T14:05:00Z"));

    expect(replies[0]!.text.length).toBeLessThan(200);
    expect(replies[0]!.text).toMatch(/^I couldn't find a time zone for "x+…"/);
  });

  it("shows the current time zone and how to change it when no city is given", async () => {
    const bot = await createTestBot({});

    const replies = await bot.handle(privateText(111, "/timezone"), new Date("2026-12-04T14:05:00Z"));

    expect(replies).toEqual([
      {
        text:
          "Your time zone is Asia/Singapore. It's 22:05 on Fri 4 Dec there.\n" +
          'To change it, send /timezone with a city, e.g. "/timezone London", or share your location.',
      },
    ]);
  });

  it("sets the time zone from a shared location", async () => {
    const bot = await createTestBot({});

    const replies = await bot.handle(privateLocation(111, 51.5072, -0.1276), new Date("2026-12-04T14:05:00Z"));

    expect(replies).toEqual([{ text: "Your time zone is now Europe/London. It's 14:05 on Fri 4 Dec there." }]);
  });

  it("takes the sea's fixed-offset zone from a location shared at sea", async () => {
    const bot = await createTestBot({});

    const replies = await bot.handle(privateLocation(111, 0, -140), new Date("2026-12-04T14:05:00Z"));

    // Etc/GMT+9 is UTC-9, so it's shown as UTC-9.
    expect(replies[0]!.text).toBe("Your time zone is now UTC-9. It's 05:05 on Fri 4 Dec there.");
  });

  it("takes an IANA name typed with spaces, and city names with dots and apostrophes", async () => {
    const bot = await createTestBot({});
    const now = new Date("2026-12-04T14:05:00Z");

    const spaced = await bot.handle(privateText(111, "/timezone America/New York"), now);
    const dotted = await bot.handle(privateText(111, "/timezone St. John's"), now);

    expect(spaced[0]!.text).toMatch(/^Your time zone is now America\/New_York\./);
    expect(dotted[0]!.text).toMatch(/^Your time zone is now America\/St_Johns\./);
  });

  it("ignores locations shared in group chats", async () => {
    const bot = await createTestBot({});

    const replies = await bot.handle(
      { kind: "location", chat: { type: "group" }, from: { id: 111 }, latitude: 51.5, longitude: -0.12, shared: "once" },
      new Date("2026-12-04T14:05:00Z"),
    );

    expect(replies).toEqual([]);
  });

  it("keeps the time zone, and says how to set it, for a live location, a venue or a forwarded pin", async () => {
    const bot = await createTestBot({ egg });
    const now = new Date("2026-12-04T14:05:00Z");

    for (const shared of ["live", "venue", "forwarded"] as const) {
      const replies = await bot.handle(privateLocation(111, 51.5072, -0.1276, shared), now);
      expect(replies, shared).toEqual([
        {
          text:
            "To set your time zone from a location, share your current location once (not live), " +
            'or send /timezone with a city, e.g. "/timezone London".',
        },
      ]);
    }
    // Still UTC+8: 00:30 on 5 Dec there starts a new Day (in London it would still be 4 Dec).
    await bot.handle(privateText(111, "egg"), new Date("2026-12-04T15:00:00Z"));
    const meal = await bot.handle(privateText(111, "egg"), new Date("2026-12-04T16:30:00Z"));
    expect(meal[0]!.text).toContain("Day total: 6p 0c 5f · 70 kcal");
  });
});

describe("Days in the User's time zone", () => {
  it("counts a Meal at 00:30 in Singapore (the default) toward the new Day", async () => {
    const bot = await createTestBot({ egg });

    await bot.handle(privateText(111, "egg"), new Date("2026-12-04T15:59:00Z")); // 23:59 on 4 Dec
    const replies = await bot.handle(privateText(111, "egg"), new Date("2026-12-04T16:30:00Z")); // 00:30 on 5 Dec

    expect(replies[0]!.text).toContain("Day total: 6p 0c 5f · 70 kcal");
  });

  it("counts a Meal at 00:30 in London toward the new Day, and 23:59 toward the old one", async () => {
    const bot = await createTestBot({ egg });
    await bot.handle(privateText(111, "/timezone London"), new Date("2026-12-04T10:00:00Z"));

    // In UTC+8 all three would fall on 5 Dec.
    await bot.handle(privateText(111, "egg"), new Date("2026-12-04T22:00:00Z")); // 22:00 on 4 Dec
    const lastOfDay = await bot.handle(privateText(111, "egg"), new Date("2026-12-04T23:59:00Z")); // 23:59 on 4 Dec
    const firstOfNext = await bot.handle(privateText(111, "egg"), new Date("2026-12-05T00:30:00Z")); // 00:30 on 5 Dec

    expect(lastOfDay[0]!.text).toContain("Day total: 12p 0c 10f · 140 kcal");
    expect(firstOfNext[0]!.text).toContain("Day total: 6p 0c 5f · 70 kcal");
  });

  it("follows daylight saving: midnight in London summer time is 23:00 UTC", async () => {
    const bot = await createTestBot({ egg });
    await bot.handle(privateText(111, "/timezone London"), new Date("2027-06-30T10:00:00Z"));

    await bot.handle(privateText(111, "egg"), new Date("2027-06-30T22:30:00Z")); // 23:30 BST on 30 Jun
    const replies = await bot.handle(privateText(111, "egg"), new Date("2027-06-30T23:30:00Z")); // 00:30 BST on 1 Jul

    expect(replies[0]!.text).toContain("Day total: 6p 0c 5f · 70 kcal");
  });

  it("counts a Meal at 00:30 in New York, behind UTC, toward the new Day", async () => {
    const bot = await createTestBot({ egg });
    await bot.handle(privateText(111, "/timezone New York"), new Date("2026-12-04T10:00:00Z"));

    await bot.handle(privateText(111, "egg"), new Date("2026-12-05T04:00:00Z")); // 23:00 on 4 Dec
    const replies = await bot.handle(privateText(111, "egg"), new Date("2026-12-05T05:30:00Z")); // 00:30 on 5 Dec

    expect(replies[0]!.text).toContain("Day total: 6p 0c 5f · 70 kcal");
  });
});
