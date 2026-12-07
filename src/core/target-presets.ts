import type { Db } from "../db/db.ts";
import type { Reply } from "./bot.ts";
import { addDays, dayOf } from "./days.ts";
import {
  NO_PRESETS,
  OVERRIDE_HOW_TO,
  pastDayKeepsTarget,
  overrideCleared,
  overridePicker,
  overrideSet,
  PRESET_HOW_TO,
  presetList,
  presetSaved,
  SCHEDULE_HOW_TO,
  STALE_BUTTON,
  schedulePicker,
  scheduleView,
  unknownPreset,
  type DayWord,
} from "./preset-replies.ts";
import {
  clearDayOverride,
  findPreset,
  freezePastDays,
  getSchedule,
  listPresets,
  savePreset,
  saveDayTarget,
  setDayOverride,
  setSchedule,
  type Preset,
  type PresetName,
  type Weekday,
} from "./preset-store.ts";
import { parseTarget } from "./set-target.ts";
import { ensureUser, type User } from "./users.ts";

/**
 * Target Presets, the Weekly Schedule and Day Overrides: the /preset, /schedule
 * and /override commands, plain-language versions of them, and their inline buttons.
 * A Day's Target is frozen before a change could reach it, so past Days keep theirs.
 */

type Deps = { db: Db };
type Message = { userId: number; text: string; now: Date };

// ---------------------------------------------------------------------------
// Reading messages

type PresetRequest =
  | { kind: "list" }
  | {
      kind: "save";
      name: PresetName;
      target: NonNullable<ReturnType<typeof parseTarget>>;
    }
  | { kind: "save-unreadable" }
  | { kind: "schedule-view" }
  | { kind: "schedule"; weekdays: Weekday[]; presetName: PresetName }
  | { kind: "schedule-unreadable" }
  | { kind: "override-pick"; dayWord: DayWord }
  | { kind: "override-unreadable" }
  | { kind: "override"; dayWord: DayWord; presetName: PresetName }
  | { kind: "override-clear"; dayWord: DayWord };

/** A request and whether the message said so with a command. A plain-language one that names no preset is a Meal instead. */
type Parsed = { request: PresetRequest; command: boolean };

const NAME = String.raw`[a-z][\w-]*`;
/** Plain language names today or tomorrow; a past Day changes only by command, so "yesterday was keto" stays a Meal. */
const DAY_WORD = String.raw`(today|tomorrow)`;
const COMMAND = /^\s*\/(presets?|schedule|override)(?:@\w+)?(?=\s|$)\s*([\s\S]*)$/i;

/** Words that can't name a preset, because they'd read as something else. */
const RESERVED = new Set([
  "target",
  "targets",
  "preset",
  "presets",
  "schedule",
  "override",
  "clear",
  "today",
  "tomorrow",
  "yesterday",
  "week",
  "weekday",
  "weekdays",
  "weekend",
  "weekends",
  "day",
  "days",
  "my",
  "the",
  "new",
  "a",
  "an",
  ...Object.keys(weekdayWords()),
]);

function validName(name: string): boolean {
  return name.length <= 20 && /^[a-z][a-z0-9_-]*$/.test(name) && !RESERVED.has(name);
}

function weekdayWords(): Record<string, Weekday> {
  const words: Record<string, Weekday> = {};
  const days: [Weekday, string[]][] = [
    [1, ["mon", "monday"]],
    [2, ["tue", "tues", "tuesday"]],
    [3, ["wed", "weds", "wednesday"]],
    [4, ["thu", "thur", "thurs", "thursday"]],
    [5, ["fri", "friday"]],
    [6, ["sat", "saturday"]],
    [7, ["sun", "sunday"]],
  ];
  for (const [weekday, names] of days) {
    for (const name of names) {
      words[name] = weekday;
      words[`${name}s`] = weekday;
    }
  }
  return words;
}
const WEEKDAY_WORDS = weekdayWords();

/** "mon-fri", "sat, sun", "weekends", "mondays and wednesdays", "every day"; null when it isn't weekdays. */
function parseWeekdays(text: string): Weekday[] | null {
  const found = new Set<Weekday>();
  const whole = text.trim().toLowerCase().replace(/\s+/g, " ");
  if (/^(?:every ?day|each day|all days|daily|all week|every day of the week)$/.test(whole)) {
    return [1, 2, 3, 4, 5, 6, 7];
  }
  for (const part of whole.split(/\s*(?:,|&|\band\b|\/)\s*/)) {
    if (/^weekdays?$/.test(part)) [1, 2, 3, 4, 5].forEach((d) => found.add(d as Weekday));
    else if (/^weekends?$/.test(part)) [6, 7].forEach((d) => found.add(d as Weekday));
    else {
      const range = /^([a-z]+)\s*(?:-|–|to|through|until)\s*([a-z]+)$/.exec(part);
      const from = WEEKDAY_WORDS[range ? range[1]! : part];
      const to = range ? WEEKDAY_WORDS[range[2]!] : from;
      if (!from || !to) return null;
      // A range may wrap past Sunday: "sat-mon".
      for (let d = from; ; d = (d % 7) + 1) {
        found.add(d as Weekday);
        if (d === to) break;
      }
    }
  }
  return found.size > 0 ? [...found].sort() : null;
}

function parseCommand(name: string, args: string): PresetRequest {
  const words = args.trim().split(/\s+/).filter(Boolean);
  switch (name.toLowerCase()) {
    case "schedule": {
      if (words.length === 0) return { kind: "schedule-view" };
      const presetName = words.at(-1)!.toLowerCase();
      const weekdays = words.length > 1 ? parseWeekdays(words.slice(0, -1).join(" ")) : null;
      return weekdays && validName(presetName)
        ? { kind: "schedule", weekdays, presetName }
        : { kind: "schedule-unreadable" };
    }
    case "override": {
      const first = words[0]?.toLowerCase();
      const dayWord: DayWord = first === "tomorrow" || first === "yesterday" || first === "today" ? first : "today";
      const rest = (dayWord === first ? words.slice(1) : words).map((w) => w.toLowerCase());
      if (rest.length === 0) return { kind: "override-pick", dayWord };
      if (rest.length === 1 && rest[0] === "clear") return { kind: "override-clear", dayWord };
      return rest.length === 1 && validName(rest[0]!)
        ? { kind: "override", dayWord, presetName: rest[0]! }
        : { kind: "override-unreadable" };
    }
    default: {
      if (words.length === 0) return { kind: "list" };
      const presetName = words[0]!.toLowerCase();
      const target = words.length > 1 ? parseTarget(words.slice(1).join(" ")) : null;
      return target && validName(presetName) ? { kind: "save", name: presetName, target } : { kind: "save-unreadable" };
    }
  }
}

const SAVE_PLAIN = new RegExp(
  String.raw`^\s*(?:(?:please|can\s+you|could\s+you)\s+)*(?:create|add|make|save|set|edit|update|change)\s+` +
    String.raw`(?:(?:a|an|the|my|new)\s+)*(preset\s+)?(?:(?:called|named)\s+)?(${NAME})\s*(preset\b)?\s*(to\b|as\b|of\b|is\b|:|=)?\s*(.+)$`,
  "i",
);
const SCHEDULE_PLAIN = [
  new RegExp(
    String.raw`^\s*(?:please\s+)?(.+?)\s+(?:is|are|=)\s+(?:a\s+|an\s+|my\s+)?(${NAME})(?:\s+days?)?[.!]*\s*$`,
    "i",
  ),
  new RegExp(
    String.raw`^\s*(?:please\s+)?(?:set|schedule|make|change)\s+(.+?)\s+(?:to|as)\s+(?:a\s+|an\s+)?(${NAME})(?:\s+days?)?[.!]*\s*$`,
    "i",
  ),
];
const OVERRIDE_PLAIN = [
  new RegExp(
    String.raw`^\s*(?:please\s+)?${DAY_WORD}\s+(?:is|was|will\s+be|=)\s+(?:a\s+|an\s+|my\s+)?(${NAME})(?:\s+day)?[.!]*\s*$`,
    "i",
  ),
  new RegExp(
    String.raw`^\s*(?:please\s+)?(?:switch|change|set|make)\s+${DAY_WORD}\s+(?:to|as|a|an)\s+(?:a\s+|an\s+)?(${NAME})(?:\s+day)?[.!]*\s*$`,
    "i",
  ),
];
const OVERRIDE_USE = new RegExp(
  String.raw`^\s*(?:please\s+)?(?:use|apply)\s+(?:the\s+|my\s+)?(${NAME})(?:\s+preset)?\s+(?:for|on)\s+${DAY_WORD}[.!]*\s*$`,
  "i",
);
const OVERRIDE_CLEAR = new RegExp(
  String.raw`^\s*(?:please\s+)?(?:clear|remove|cancel|reset)\s+(?:the\s+)?(?:${DAY_WORD}['’]?s?\s+)?(?:day\s+)?override[.!]*\s*$`,
  "i",
);

/** Reads a message as a request about presets, the Weekly Schedule or a Day Override; null when it isn't one. */
function parseMessage(text: string): Parsed | null {
  const command = COMMAND.exec(text);
  if (command) return { request: parseCommand(command[1]!, command[2]!), command: true };

  const save = SAVE_PLAIN.exec(text);
  // Without the word "preset", only "set/edit/update/change <name> to ..." counts: "add shake: 30p 5c 2f" is a Meal.
  const changesTo =
    save?.[4]?.toLowerCase() === "to" &&
    /^\s*(?:(?:please|can\s+you|could\s+you)\s+)*(?:set|edit|update|change)\b/i.test(text);
  if (save && (save[1] || save[3] || changesTo)) {
    const name = save[2]!.toLowerCase();
    const target = parseTarget(save[5]!);
    if (target && validName(name)) return { request: { kind: "save", name, target }, command: false };
  }
  for (const pattern of SCHEDULE_PLAIN) {
    const match = pattern.exec(text);
    const weekdays = match ? parseWeekdays(match[1]!) : null;
    if (match && weekdays) {
      return {
        request: {
          kind: "schedule",
          weekdays,
          presetName: match[2]!.toLowerCase(),
        },
        command: false,
      };
    }
  }
  for (const pattern of OVERRIDE_PLAIN) {
    const match = pattern.exec(text);
    if (match) {
      return {
        request: {
          kind: "override",
          dayWord: match[1]!.toLowerCase() as DayWord,
          presetName: match[2]!.toLowerCase(),
        },
        command: false,
      };
    }
  }
  const use = OVERRIDE_USE.exec(text);
  if (use) {
    return {
      request: {
        kind: "override",
        dayWord: use[2]!.toLowerCase() as DayWord,
        presetName: use[1]!.toLowerCase(),
      },
      command: false,
    };
  }
  const clear = OVERRIDE_CLEAR.exec(text);
  if (clear) {
    return {
      request: {
        kind: "override-clear",
        dayWord: (clear[1]?.toLowerCase() ?? "today") as DayWord,
      },
      command: false,
    };
  }
  return null;
}

// ---------------------------------------------------------------------------
// Doing them

/** The Day a word names, in the User's time zone. */
function dayFor(word: DayWord, user: User, now: Date): string {
  const today = dayOf(now, user.timeZone);
  return word === "today" ? today : addDays(today, word === "tomorrow" ? 1 : -1);
}

/**
 * Handles a message about presets, the Weekly Schedule or a Day Override.
 * Returns null when the message isn't one, so it is handled as usual (e.g. as a
 * Meal): plain language only counts when it names a preset the User has.
 */
export async function handlePresetMessage(deps: Deps, message: Message): Promise<Reply[] | null> {
  const parsed = parseMessage(message.text);
  if (!parsed) return null;
  const { request, command } = parsed;
  const user = await ensureUser(deps.db, message.userId);
  const { db } = deps;

  switch (request.kind) {
    case "list":
      return [{ text: presetList(await listPresets(db, user.id)) }];
    case "save-unreadable":
      return [{ text: PRESET_HOW_TO }];
    case "override-unreadable":
      return [{ text: OVERRIDE_HOW_TO }];
    case "schedule-unreadable":
      return [{ text: SCHEDULE_HOW_TO }];
    case "save": {
      const today = dayOf(message.now, user.timeZone);
      const { created } = await db.transaction(async (tx) => {
        // Days before today keep the Target the old numbers gave them.
        await freezePastDays(tx, user.id, today);
        return savePreset(tx, {
          userId: user.id,
          name: request.name,
          target: request.target,
        });
      });
      return [{ text: presetSaved(request.name, request.target, created) }];
    }
    case "schedule-view":
      return [scheduleView(await getSchedule(db, user.id))];
    case "schedule": {
      const preset = await findPreset(db, user.id, request.presetName);
      if (!preset)
        return command
          ? [
              {
                text: unknownPreset(request.presetName, await listPresets(db, user.id)),
              },
            ]
          : null;
      return [await applySchedule(db, user, message.now, request.weekdays, preset)];
    }
    case "override-pick": {
      const presets = await listPresets(db, user.id);
      return presets.length === 0
        ? [{ text: NO_PRESETS }]
        : [
            overridePicker(
              request.dayWord,
              dayFor(request.dayWord, user, message.now),
              presets,
              dayOf(message.now, user.timeZone),
            ),
          ];
    }
    case "override": {
      const preset = await findPreset(db, user.id, request.presetName);
      if (!preset)
        return command
          ? [
              {
                text: unknownPreset(request.presetName, await listPresets(db, user.id)),
              },
            ]
          : null;
      return [
        {
          text: await applyOverride(db, user, message.now, dayFor(request.dayWord, user, message.now), preset),
        },
      ];
    }
    case "override-clear":
      return [
        {
          text: await applyOverrideClear(db, user, message.now, dayFor(request.dayWord, user, message.now)),
        },
      ];
  }
}

async function applySchedule(db: Db, user: User, now: Date, weekdays: Weekday[], preset: Preset): Promise<Reply> {
  const today = dayOf(now, user.timeZone);
  await db.transaction(async (tx) => {
    // The new assignment applies from today; earlier Days keep the preset they had.
    await freezePastDays(tx, user.id, today);
    await setSchedule(tx, {
      userId: user.id,
      weekdays,
      presetName: preset.name,
      from: today,
    });
  });
  return scheduleView(await getSchedule(db, user.id), "✅ Weekly Schedule updated");
}

/** "today", "tomorrow" or "yesterday" for those Days, else the date. */
function dayLabel(day: string, today: string): string {
  if (day === today) return "today";
  if (day === addDays(today, 1)) return "tomorrow";
  if (day === addDays(today, -1)) return "yesterday";
  return day;
}

async function applyOverride(db: Db, user: User, now: Date, day: string, preset: Preset): Promise<string> {
  const today = dayOf(now, user.timeZone);
  await db.transaction(async (tx) => {
    if (day < today) {
      // A Day that has passed takes the preset's Target as its frozen Target.
      await saveDayTarget(tx, { userId: user.id, day, target: preset.target });
    } else {
      await setDayOverride(tx, {
        userId: user.id,
        day,
        presetName: preset.name,
      });
    }
  });
  return overrideSet(dayLabel(day, today), day, preset);
}

async function applyOverrideClear(db: Db, user: User, now: Date, day: string): Promise<string> {
  const today = dayOf(now, user.timeZone);
  // A Day that has passed keeps the Target it had.
  if (day < today) return pastDayKeepsTarget(day);
  const had = await clearDayOverride(db, user.id, day);
  return overrideCleared(dayLabel(day, today), day, had);
}

/** Handles a tap on one of the preset buttons (callback data starting "tp:"). */
export async function handlePresetButton(
  deps: Deps,
  tap: { userId: number; data: string; now: Date },
): Promise<Reply[]> {
  const { db } = deps;
  const user = await ensureUser(db, tap.userId);
  const parts = tap.data.split(":");
  const presetFor = async (name: string | undefined) => {
    const preset = name && validName(name) ? await findPreset(db, user.id, name) : null;
    return (
      preset ?? {
        text: unknownPreset(name ?? "", await listPresets(db, user.id)),
      }
    );
  };

  if (parts[1] === "wd" && /^[1-7]$/.test(parts[2] ?? "")) {
    const presets = await listPresets(db, user.id);
    if (presets.length === 0) return [{ text: NO_PRESETS }];
    return [schedulePicker(Number(parts[2]) as Weekday, presets)];
  }
  if (parts[1] === "sch" && /^[1-7]$/.test(parts[2] ?? "")) {
    const preset = await presetFor(parts[3]);
    if ("text" in preset) return [preset];
    return [await applySchedule(db, user, tap.now, [Number(parts[2]) as Weekday], preset)];
  }
  // The Day is in the button, so a picker left open past midnight still changes the Day it showed.
  if (parts[1] === "ov" && /^\d{4}-\d{2}-\d{2}$/.test(parts[2] ?? "")) {
    const day = parts[2]!;
    if (parts[3] === "-") return [{ text: await applyOverrideClear(db, user, tap.now, day) }];
    const preset = await presetFor(parts[3]);
    if ("text" in preset) return [preset];
    return [{ text: await applyOverride(db, user, tap.now, day, preset) }];
  }
  return [{ text: STALE_BUTTON }];
}
