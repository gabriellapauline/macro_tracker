import { dayOf } from "./days.ts";
import type { LoggedMeal } from "./meal-store.ts";
import type { Nutrition } from "./nutrition.ts";
import type { PresetTargetSource, Preset, PresetName, Weekday } from "./preset-store.ts";
import { WEEKDAY_SHORT } from "./preset-replies.ts";
import { formatDay, formatNutrition, TELEGRAM_MAX_MESSAGE_LENGTH } from "./replies.ts";

/**
 * Wording and layout of the Today, Day and Week views. They are HTML replies:
 * numbers sit in aligned monospace <pre> tables, and every piece of User text is escaped.
 */

export const DAY_HOW_TO = 'To see a Day, send /day with a date that is not in the future, e.g. "/day 2026-12-03" or "/day yesterday".';

/** The labels of the persistent reply keyboard, and the command each one stands for. */
export const MENU_BUTTONS = [
  { label: "📅 Today", command: "/today" },
  { label: "📊 Week", command: "/week" },
  { label: "🎯 Targets", command: "/targets" },
  { label: "⚙️ Settings", command: "/timezone" },
] as const;

export function escapeHtml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

const MAX_NAME_LENGTH = 34;
/** Longest assumption or Note line after its 2-space indent, so the table stays within about 40 columns. */
const MAX_DETAIL_LENGTH = 38;

function clip(text: string, max: number): string {
  const characters = Array.from(text);
  return characters.length > max ? `${characters.slice(0, max - 1).join("")}…` : text;
}

const ASSUMPTION_PREFIX = "🍳 ";
const SOURCE_PREFIXES = ["your numbers for ", "label photo ", "USDA ", "HPB ", ""];

/** "🍳 USDA chicken + oil + no rice" reads "🍳 oil + no rice · USDA chicken", so clipping cuts the source, not the correction. */
function assumptionLine(preparation: string, name: string): string {
  if (!preparation.startsWith(ASSUMPTION_PREFIX)) return preparation;
  const rest = preparation.slice(ASSUMPTION_PREFIX.length);
  // The source is the Food's name with a known prefix, which may itself contain " + "; otherwise split at the first one.
  const source = SOURCE_PREFIXES.map((p) => p + name).find((s) => rest.startsWith(`${s} + `));
  const end = source !== undefined ? source.length : rest.indexOf(" + ");
  return end < 0 ? preparation : `${ASSUMPTION_PREFIX}${rest.slice(end + 3)} · ${rest.slice(0, end)}`;
}

const pre = (lines: string[]) => `<pre>${lines.map(escapeHtml).join("\n")}</pre>`;

/** One Day: each Meal and Food Entry, then totals against the Target and the Budget. */
export function dayView(view: {
  day: string;
  isToday: boolean;
  meals: LoggedMeal[];
  total: Nutrition;
  target: Nutrition | null;
  timeZone: string;
}): string {
  const full = render(view, false);
  if (full.length <= TELEGRAM_MAX_MESSAGE_LENGTH) return full;
  const collapsed = render(view, true);
  return collapsed.length <= TELEGRAM_MAX_MESSAGE_LENGTH ? collapsed : summaryOnly(view);
}

function render(view: Parameters<typeof dayView>[0], collapse: boolean): string {
  const { day, isToday, meals, total, target, timeZone } = view;
  const clock = new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  const blocks = [`📅 <b>${escapeHtml(formatDay(day))}</b>${isToday ? " (today)" : ""}`];
  if (meals.length === 0) blocks.push("Nothing logged.");
  for (const meal of meals) {
    // A Meal logged for an earlier Day was eaten at an unknown time: its receipt time would mislead.
    const eatenOnDay = dayOf(meal.receivedAt, timeZone) === meal.day;
    const heading = eatenOnDay ? `🍽 <b>${clock.format(meal.receivedAt)}</b>` : "🍽 <b>Logged later</b>";
    if (collapse) {
      const mealTotal = sum(meal.foodEntries);
      blocks.push(`${heading} · ${meal.foodEntries.length} ${meal.foodEntries.length === 1 ? "food" : "foods"} · ${Math.round(mealTotal.calories)} kcal`);
      continue;
    }
    blocks.push(
      `${heading}\n${pre(
        meal.foodEntries.flatMap((e) => [
          clip(`${e.name} (${e.quantity})`, MAX_NAME_LENGTH),
          `  ${Math.round(e.protein)}p ${Math.round(e.carbohydrate)}c ${Math.round(e.fat)}f · ${Math.round(e.calories)} kcal`,
          // The assumption already starts with its 🍳; a Note gets a 📝. Both are clipped to the table's width.
          ...(e.preparation ? [`  ${clip(assumptionLine(e.preparation, e.name), MAX_DETAIL_LENGTH)}`] : []),
          ...(e.note ? [`  ${clip(`📝 ${e.note}`, MAX_DETAIL_LENGTH)}`] : []),
        ]),
      )}`,
    );
  }
  blocks.push(totalsTable(total, target));
  return blocks.join("\n\n");
}

/** Last resort for a Day too big to list even by Meal. */
function summaryOnly(view: Parameters<typeof dayView>[0]): string {
  const { day, isToday, meals, total, target } = view;
  return [
    `📅 <b>${escapeHtml(formatDay(day))}</b>${isToday ? " (today)" : ""}`,
    `${meals.length} meals, too many to list.`,
    totalsTable(total, target),
  ].join("\n\n");
}

function sum(entries: Nutrition[]): Nutrition {
  const total = { protein: 0, carbohydrate: 0, fat: 0, calories: 0 };
  for (const e of entries) {
    total.protein += e.protein;
    total.carbohydrate += e.carbohydrate;
    total.fat += e.fat;
    total.calories += e.calories;
  }
  return total;
}

function totalsTable(total: Nutrition, target: Nutrition | null): string {
  const cells = (label: string, n: Nutrition) =>
    [label.padEnd(6), ...[n.protein, n.carbohydrate, n.fat].map((v) => String(Math.round(v)).padStart(4)), String(Math.round(n.calories)).padStart(6)].join(" ");
  const rows = ["       P    C    F   kcal", cells("Total", total)];
  if (target) {
    rows.push(cells("Target", target));
    // From the rounded figures, like the Budget line of a logged Meal.
    const left = (key: keyof Nutrition) => Math.round(target[key]) - Math.round(total[key]);
    rows.push(
      cells("Budget", {
        protein: left("protein"),
        carbohydrate: left("carbohydrate"),
        fat: left("fat"),
        calories: left("calories"),
      }),
    );
  }
  return `${pre(rows)}${target ? "" : "\nNo Target set. Send /target to set one."}`;
}

/** The last 7 Days, each compared with the Target it had (eaten/target). */
export function weekView(days: { day: string; total: Nutrition; target: Nutrition | null }[]): string {
  const cell = (eaten: number, target: number | null) =>
    target === null ? String(Math.round(eaten)) : `${Math.round(eaten)}/${Math.round(target)}`;
  const table = days.map(({ day, total, target }) => [
    formatDay(day).split(" ").slice(0, 2).join(" "),
    cell(total.protein, target?.protein ?? null),
    cell(total.carbohydrate, target?.carbohydrate ?? null),
    cell(total.fat, target?.fat ?? null),
    cell(total.calories, target?.calories ?? null),
  ]);
  const header = ["Day", "P", "C", "F", "kcal"];
  // Each column is as wide as its widest cell plus a gap, so cells never run together.
  const widths = header.map((h, i) => Math.max(h.length, ...table.map((r) => r[i]!.length)) + 2);
  const line = (cells: string[]) => cells.map((c, i) => c.padEnd(widths[i]!)).join("").trimEnd();
  const rows = table.map((cells, i) => {
    const { total, target } = days[i]!;
    const status = !target || total.calories === 0 ? "" : Math.round(total.calories) > Math.round(target.calories) ? " ⚠️" : " ✅";
    return `${line(cells)}${status}`;
  });
  return [
    "📊 <b>Last 7 days</b> (eaten/Target)",
    pre([line(header), ...rows]),
    "✅ within Calories Target · ⚠️ over · no icon: nothing logged or no Target",
  ].join("\n");
}

const MAX_PRESETS_LISTED = 30;

/** /targets with amounts after it: the User most likely meant /target. */
export const TARGETS_TAKES_NO_AMOUNTS = ["🎯 /targets only shows your Targets", "• ➕ To set one, drop the s: /target 160p 250c 70f"].join("\n");

/** The Targets view: today's Target and where it comes from, the Weekly Schedule, the presets and how to change them. */
export function targetsView(view: {
  today: { target: Nutrition; source: PresetTargetSource | { kind: "target" } } | null;
  schedule: Map<Weekday, PresetName>;
  presets: Preset[];
}): string {
  const { today, schedule, presets } = view;
  const blocks: string[] = [];
  if (!today) {
    blocks.push(
      [
        "🎯 <b>No Target today</b>",
        "• ➕ Set one: /target 160p 250c 70f",
        "• 🏷️ Or make presets: /preset training 160p 250c 70f",
      ].join("\n"),
    );
  } else {
    const { source } = today;
    const origin =
      source.kind === "schedule"
        ? `🗓️ Weekly Schedule: ${escapeHtml(source.presetName)}`
        : source.kind === "override"
          ? `🔁 Day Override: ${escapeHtml(source.presetName)}`
          : source.kind === "day_target"
            ? "🔒 Fixed for today"
            : "✏️ Your /target";
    blocks.push([`🎯 <b>Today's Target</b>`, `• ${formatNutrition(today.target)}`, `• ${origin}`].join("\n"));
  }
  blocks.push(
    `🗓️ <b>Weekly Schedule</b>\n${pre(WEEKDAY_SHORT.map((short, i) => `${short}  ${schedule.get((i + 1) as Weekday) ?? "—"}`))}`,
  );
  // Names are ASCII (letters, digits, - and _), so padEnd aligns. Past 30 presets the rest is only counted, to fit one message.
  const shown = presets.slice(0, MAX_PRESETS_LISTED);
  const nameWidth = Math.max(0, ...shown.map((p) => p.name.length));
  const more = presets.length - shown.length;
  blocks.push(
    presets.length === 0
      ? "🏷️ <b>Target Presets</b>\n• None yet"
      : `🏷️ <b>Target Presets</b>\n${pre(shown.map((p) => `${p.name.padEnd(nameWidth)}  ${formatNutrition(p.target)}`))}${more > 0 ? `\n• … and ${more} more` : ""}`,
  );
  blocks.push(
    [
      "✏️ <b>Change</b>",
      "• 🎯 /target 160p 250c 70f (when no preset applies)",
      "• 🏷️ /preset training 160p 250c 70f",
      "• 🗓️ /schedule mon-fri training",
      "• 🔁 /override rest",
    ].join("\n"),
  );
  return blocks.join("\n\n");
}
