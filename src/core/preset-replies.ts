import type { InlineButton, Reply } from "./bot.ts";
import type { Nutrition } from "./nutrition.ts";
import type { Preset, PresetName, Weekday } from "./preset-store.ts";
import { formatNutrition } from "./replies.ts";

/** What the bot says about Target Presets, the Weekly Schedule and Day Overrides: bullet lines with emojis. */

export const WEEKDAY_SHORT = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"] as const;
export const WEEKDAY_LONG = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"] as const;

export const PRESET_HOW_TO = [
  "🎯 To make or change a Target Preset:",
  "• ➕ /preset training 160p 250c 70f",
  "• 🔥 Add Calories if you like: /preset rest 100p 100c 50f 1500 kcal",
  "• 🏷️ Names are one word: letters, digits, - or _ (up to 20)",
].join("\n");

export const SCHEDULE_HOW_TO = [
  "🗓️ To set your Weekly Schedule:",
  "• ➕ /schedule mon-fri training",
  "• ➕ /schedule weekends rest",
  '• 💬 Or just say it: "weekends are rest days"',
].join("\n");

export const NO_PRESETS = ["🎯 No Target Presets yet", "• ➕ Make one: /preset training 160p 250c 70f"].join("\n");

export function presetSaved(name: PresetName, target: Nutrition, created: boolean): string {
  return [
    `✅ Preset "${name}" ${created ? "created" : "updated"}`,
    `• 🎯 ${formatNutrition(target)}`,
    "• 📅 Today and later Days use the new numbers; past Days are unchanged",
    "• 🗓️ Put it to use: /schedule or /override",
  ].join("\n");
}

export function presetList(presets: Preset[]): string {
  if (presets.length === 0) return NO_PRESETS;
  return [
    "🎯 Target Presets",
    ...presets.map((p) => `• 🏷️ ${p.name}: ${formatNutrition(p.target)}`),
    "",
    "✏️ Change one: /preset training 160p 250c 70f",
    "🗓️ Weekly Schedule: /schedule · 🔁 Day Override: /override",
  ].join("\n");
}

export function unknownPreset(name: string, presets: Preset[]): string {
  return [
    `🤷 No preset called "${name}"`,
    presets.length > 0 ? `• 🎯 Your presets: ${presets.map((p) => p.name).join(", ")}` : "• 🎯 You have no presets yet",
    "• ➕ Make one: /preset training 160p 250c 70f",
  ].join("\n");
}

function scheduleLines(schedule: Map<Weekday, PresetName>): string[] {
  return WEEKDAY_SHORT.map((short, i) => `• ${short}: ${schedule.get((i + 1) as Weekday) ?? "—"}`);
}

/** The Weekly Schedule, with a button per weekday to pick its preset. */
export function scheduleView(schedule: Map<Weekday, PresetName>, headline = "🗓️ Weekly Schedule"): Reply {
  const buttons: InlineButton[] = WEEKDAY_SHORT.map((short, i) => ({
    text: `📅 ${short}`,
    data: `tp:wd:${i + 1}`,
  }));
  return {
    text: [
      headline,
      ...scheduleLines(schedule),
      "",
      "👇 Tap a weekday to change it, or /schedule mon-fri training",
    ].join("\n"),
    buttons: [buttons.slice(0, 4), buttons.slice(4)],
  };
}

/** Buttons to pick a preset for a weekday. */
export function schedulePicker(weekday: Weekday, presets: Preset[]): Reply {
  return {
    text: `🗓️ Which preset for ${WEEKDAY_LONG[weekday - 1]}?`,
    buttons: presets.map((p) => [
      {
        text: `🏷️ ${p.name} · ${formatNutrition(p.target)}`,
        data: `tp:sch:${weekday}:${p.name}`,
      },
    ]),
  };
}

/** Buttons to pick a preset for `day`; a Day that has passed (before `today`) has no override to clear. */
export function overridePicker(dayWord: DayWord, day: string, presets: Preset[], today: string): Reply {
  return {
    text: `🔁 Which preset for ${dayWord} (${day})?`,
    buttons: [
      ...presets.map((p) => [
        {
          text: `🏷️ ${p.name} · ${formatNutrition(p.target)}`,
          data: `tp:ov:${day}:${p.name}`,
        },
      ]),
      ...(day < today ? [] : [[{ text: "↩️ Clear override", data: `tp:ov:${day}:-` }]]),
    ],
  };
}

export type DayWord = "today" | "tomorrow" | "yesterday";

export function overrideSet(dayWord: string, day: string, preset: Preset): string {
  return [
    `✅ Day Override set for ${dayWord} (${day})`,
    `• 🏷️ ${preset.name}: ${formatNutrition(preset.target)}`,
    "• 🗓️ Weekly Schedule unchanged",
  ].join("\n");
}

export function overrideCleared(dayWord: string, day: string, had: boolean): string {
  return had
    ? `✅ Day Override cleared for ${dayWord} (${day})\n• 🗓️ Back to the Weekly Schedule`
    : `🤷 No Day Override on ${dayWord} (${day})`;
}

export const OVERRIDE_HOW_TO = [
  "🔁 To switch one Day to a preset:",
  "• ➕ /override rest (today)",
  "• ➕ /override tomorrow rest",
  "• ↩️ /override clear",
  '• 💬 Or just say it: "today is a rest day"',
].join("\n");

/** A Day that has passed keeps the Target it had, so its Day Override can't be cleared. */
export function pastDayKeepsTarget(day: string): string {
  return `🔒 ${day} has passed, so it keeps its Target\n• 🔁 Switch it to another preset: /override yesterday rest`;
}

export const STALE_BUTTON = "🤷 That button is out of date. Try /preset, /schedule or /override.";

/** /target while the Weekly Schedule or a Day Override decides today's Target. */
export const TARGET_FROM_PRESETS = [
  "🎯 Today's Target comes from your Weekly Schedule or a Day Override",
  "• ✏️ Change a preset: /preset training 160p 250c 70f",
  "• 🔁 Switch today: /override rest",
].join("\n");
