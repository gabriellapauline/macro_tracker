import type { Db, Queryable } from "../db/db.ts";
import type { Incoming, Reply } from "./bot.ts";
import { addDays, DEFAULT_TIME_ZONE, dayOf } from "./days.ts";
import type { UsageLimits } from "./model-limit.ts";
import { toMicros } from "./model-pricing.ts";
import { totalSpendMicros } from "./model-usage-store.ts";
import { formatUsd } from "./replies.ts";
import { sanitizeName } from "./sanitize.ts";
import { ensureUser } from "./users.ts";
import { escapeHtml } from "./view-replies.ts";

const USAGE_COMMAND = /^\/usage(?:@\w+)?\s*$/i;
const LIMITS_COMMAND = /^\/limits(?:@\w+)?(?:\s+(.*))?$/is;

const MAX_TABLE_ROWS = 30;

const LIMITS_HELP =
  "🚫 Say what to set:\n• /limits <user> calls <n>\n• /limits <user> usd <amount>\n• /limits <user> default\n• /limits lists them";

/** A User's Day as the owner sees it: what they used, against the limits that apply to them. */
type DayUsage = { calls: number; searches: number; spendMicros: number };

type Limited = { callsLimit: number | null; usdLimitMicros: number | null };

/**
 * The `/usage` command for every User and the owner's `/limits`. Null when the message is neither,
 * so it goes on to the rest of the bot. Neither command calls a model.
 * `/limits` is the owner's only: from anyone else it falls through like any unknown command.
 */
export async function handleUsageCommand(
  deps: { db: Db; ownerTelegramId?: number; limits: UsageLimits },
  incoming: Incoming,
  now: Date,
): Promise<Reply[] | null> {
  if (incoming.kind !== "text") return null;
  const text = incoming.text.trim();
  const isOwner = deps.ownerTelegramId !== undefined && incoming.from.id === deps.ownerTelegramId;
  if (USAGE_COMMAND.test(text)) return [await showUsage(deps, { userId: incoming.from.id, isOwner, now })];
  const limits = LIMITS_COMMAND.exec(text);
  if (limits && isOwner) return [await handleLimits(deps, limits[1]?.trim() ?? "")];
  return null;
}

async function showUsage(
  deps: { db: Db; ownerTelegramId?: number; limits: UsageLimits },
  who: { userId: number; isOwner: boolean; now: Date },
): Promise<Reply> {
  const { db, limits } = deps;
  const user = await ensureUser(db, who.userId);
  const [usage, overrides] = await Promise.all([
    dayUsage(db, { userId: who.userId, day: dayOf(who.now, user.timeZone) }),
    limitsOf(db, [who.userId]),
  ]);
  const mine = usageLine(usage, effective(limits, overrides.get(who.userId)));
  if (!who.isOwner) return { text: `📊 Your day so far\n${mine}` };

  const everyone = await everyonesDay(db, limits, who.now);
  const utcDay = dayOf(who.now, "UTC");
  const { rows } = await db.query<{ calls: number }>(`SELECT calls FROM model_usage_total WHERE day = $1`, [utcDay]);
  const totalCalls = rows[0]?.calls ?? 0;
  const totalSpend = await totalSpendMicros(db, utcDay);
  const table = everyone.length === 0 ? "No one has used the model today." : formatTable(everyone);
  return {
    text: [
      `📊 Your day so far\n${mine}`,
      `👥 Every User's Day\n<pre>${table}</pre>`,
      [
        "🌍 Today (UTC), all Users",
        `• 🤖 calls ${totalCalls} / ${limits.callsPerDayTotal}`,
        `• 💵 ${formatUsd(totalSpend)} / ${formatUsd(limits.usdPerDayTotalMicros)}`,
      ].join("\n"),
    ].join("\n\n"),
    html: true,
  };
}

/** `🤖 calls 12 / 50 · 🔎 searches 3 · 💵 $0.031 / $0.10` */
function usageLine(usage: DayUsage, limits: { calls: number; usdMicros: number }): string {
  return `🤖 calls ${usage.calls} / ${limits.calls} · 🔎 searches ${usage.searches} · 💵 ${formatUsd(usage.spendMicros)} / ${formatUsd(limits.usdMicros)}`;
}

/** The limits that apply to a User: the owner's overrides, else the defaults. */
function effective(defaults: UsageLimits, overrides: Limited | undefined): { calls: number; usdMicros: number } {
  return {
    calls: overrides?.callsLimit ?? defaults.callsPerDay,
    usdMicros: overrides?.usdLimitMicros ?? defaults.usdPerUserMicros,
  };
}

async function dayUsage(db: Queryable, input: { userId: number; day: string }): Promise<DayUsage> {
  const [calls, spent] = await Promise.all([
    db.query<{ calls: number }>(`SELECT calls FROM model_usage WHERE user_id = $1 AND day = $2`, [input.userId, input.day]),
    db.query<{ searches: string; micros: string }>(
      `SELECT COALESCE(SUM(web_searches), 0) AS searches, COALESCE(SUM(cost_micros), 0) AS micros
       FROM model_calls WHERE user_id = $1 AND day = $2`,
      [input.userId, input.day],
    ),
  ]);
  return { calls: calls.rows[0]?.calls ?? 0, searches: Number(spent.rows[0]!.searches), spendMicros: Number(spent.rows[0]!.micros) };
}

async function limitsOf(db: Queryable, userIds: number[]): Promise<Map<number, Limited>> {
  const { rows } = await db.query<{ telegram_id: string; calls_limit: number | null; anthropic_limit_micros: string | null }>(
    `SELECT telegram_id, calls_limit, anthropic_limit_micros FROM users WHERE telegram_id = ANY($1::bigint[])`,
    [userIds],
  );
  return new Map(
    rows.map((row) => [
      Number(row.telegram_id),
      { callsLimit: row.calls_limit, usdLimitMicros: row.anthropic_limit_micros === null ? null : Number(row.anthropic_limit_micros) },
    ]),
  );
}

type Row = { name: string; calls: string; searches: string; spend: string };

/** Each User's own Day (it ends at their midnight), for the Users who used the model on it. */
async function everyonesDay(db: Queryable, defaults: UsageLimits, now: Date): Promise<Row[]> {
  const utcDay = dayOf(now, "UTC");
  // Time zones run from UTC-12 to UTC+14, so a User's Day is within a day of the UTC one.
  const [from, to] = [addDays(utcDay, -1), addDays(utcDay, 1)];
  const { rows } = await db.query<{
    telegram_id: string;
    first_name: string | null;
    username: string | null;
    time_zone: string | null;
    calls_limit: number | null;
    anthropic_limit_micros: string | null;
    day: string;
    calls: number;
  }>(
    `SELECT u.telegram_id, u.first_name, u.username, u.time_zone, u.calls_limit, u.anthropic_limit_micros, mu.day::text AS day, mu.calls
     FROM model_usage mu JOIN users u ON u.telegram_id = mu.user_id
     WHERE mu.day BETWEEN $1::date AND $2::date AND mu.calls > 0 ORDER BY mu.calls DESC, u.telegram_id`,
    [from, to],
  );
  const current = rows.filter((row) => row.day === dayOf(now, row.time_zone ?? DEFAULT_TIME_ZONE));
  if (current.length === 0) return [];
  const spent = await db.query<{ user_id: string; day: string; searches: string; micros: string }>(
    `SELECT user_id, day::text AS day, SUM(web_searches) AS searches, SUM(cost_micros) AS micros
     FROM model_calls WHERE day BETWEEN $1::date AND $2::date GROUP BY user_id, day`,
    [from, to],
  );
  const byUserDay = new Map(spent.rows.map((row) => [`${row.user_id}|${row.day}`, row]));
  return current.map((row) => {
    const cost = byUserDay.get(`${row.telegram_id}|${row.day}`);
    const limit = effective(defaults, { callsLimit: row.calls_limit, usdLimitMicros: row.anthropic_limit_micros === null ? null : Number(row.anthropic_limit_micros) });
    return {
      name: nameOf(row),
      calls: `${row.calls}/${limit.calls}`,
      searches: String(Number(cost?.searches ?? 0)),
      spend: `${formatUsd(Number(cost?.micros ?? 0)).slice(1)}/${formatUsd(limit.usdMicros).slice(1)}`,
    };
  });
}

/** A User as the owner knows them, for a column: first name, else @username, else the id. */
function nameOf(user: { telegram_id: string; first_name: string | null; username: string | null }): string {
  return user.first_name || (user.username ? `@${user.username}` : String(user.telegram_id));
}

/** A `<pre>` table of every User's Day. Names are untrusted text, so they are cut short and escaped. */
function formatTable(all: Row[]): string {
  // Telegram caps a message at 4096 characters: the busiest Users first, and a count of the rest.
  const rows = all.slice(0, MAX_TABLE_ROWS);
  const NAME = 12;
  // By code points, so a name with emoji is never cut in the middle of one.
  const cut = (name: string) => {
    const chars = Array.from(name);
    return chars.length > NAME ? `${chars.slice(0, NAME - 1).join("")}…` : name;
  };
  const pad = (name: string) => name + " ".repeat(Math.max(0, NAME - Array.from(name).length));
  const width = (pick: (row: Row) => string, heading: string) => Math.max(heading.length, ...rows.map((row) => pick(row).length));
  const [calls, searches, spend] = [
    width((r) => r.calls, "calls"),
    width((r) => r.searches, "🔎"),
    width((r) => r.spend, "$"),
  ];
  // Padded before escaping, so the columns line up whatever the name holds.
  const line = (name: string, c: string, s: string, d: string) =>
    `${escapeHtml(pad(cut(name)))} ${c.padStart(calls)} ${s.padStart(searches)} ${d.padStart(spend)}`;
  const more = all.length > rows.length ? [`… and ${all.length - rows.length} more`] : [];
  return [line("User", "calls", "🔎", "$"), ...rows.map((row) => line(row.name, row.calls, row.searches, row.spend)), ...more].join("\n");
}

type Candidate = { telegram_id: string; first_name: string | null; username: string | null };

/** The User an id, @username or first name names; a message to send instead when it names none or several. */
async function findUser(db: Queryable, query: string): Promise<Candidate | { error: string }> {
  const find = async (condition: string, parameter: string) =>
    (await db.query<Candidate>(
      `SELECT telegram_id, first_name, username FROM users WHERE ${condition} ORDER BY telegram_id`,
      [parameter],
    )).rows;
  // A name that is nothing once cleaned names no one, not the Users stored with no name.
  const byName = async () => (sanitizeName(query) === "" ? [] : await find(`lower(first_name) = lower($1)`, sanitizeName(query)));
  let rows: Candidate[];
  if (query.startsWith("@")) {
    rows = await find(`lower(username) = lower(substr($1::text, 2))`, query);
  } else if (/^\d+$/.test(query)) {
    // An id first (a longer digit string can't be one, and would overflow bigint), else a first name such as "2024".
    rows = query.length <= 16 ? await find(`telegram_id = $1::bigint`, query) : [];
    if (rows.length === 0) rows = await byName();
  } else {
    rows = await byName();
  }
  if (rows.length === 0) return { error: "🤷 No User matches that. /users lists everyone." };
  if (rows.length > 1) {
    return { error: ["🤔 More than one User is called that. Use the id:", ...rows.slice(0, MAX_TABLE_ROWS).map((c) => `• ${whoText(c)}`)].join("\n") };
  }
  return rows[0]!;
}

function whoText(c: Candidate): string {
  const name = c.first_name ? escapeHtml(c.first_name) : "(no name)";
  return `${name}${c.username ? ` (@${escapeHtml(c.username)})` : ""} · ${c.telegram_id}`;
}

async function handleLimits(deps: { db: Db; limits: UsageLimits }, args: string): Promise<Reply> {
  const { db, limits } = deps;
  if (args === "") return listLimits(db, limits);

  const tokens = args.split(/\s+/);
  let set: { kind: "default" } | { kind: "calls"; value: number } | { kind: "usd"; micros: number };
  let query: string;
  const last = tokens.at(-1)!;
  if (tokens.length >= 2 && /^default$/i.test(last)) {
    set = { kind: "default" };
    query = tokens.slice(0, -1).join(" ");
    if (tokens.length >= 3 && /^(calls|usd)$/i.test(tokens.at(-2)!)) return { text: LIMITS_HELP };
  } else if (tokens.length >= 3 && /^(calls|usd)$/i.test(tokens.at(-2)!)) {
    query = tokens.slice(0, -2).join(" ");
    if (/^calls$/i.test(tokens.at(-2)!)) {
      if (!/^\d+$/.test(last) || Number(last) > 2_147_483_647) {
        return { text: "🚫 calls must be a whole number of 0 or more, like /limits alice calls 100" };
      }
      set = { kind: "calls", value: Number(last) };
    } else {
      if (!/^\$?\d+(\.\d{1,6})?$/.test(last) || Number(last.replace("$", "")) > 1_000_000) {
        return { text: "🚫 usd must be an amount in dollars of 0 or more, like /limits alice usd 0.25" };
      }
      set = { kind: "usd", micros: toMicros(Number(last.replace("$", ""))) };
    }
  } else {
    return { text: LIMITS_HELP };
  }

  const found = await findUser(db, query);
  if ("error" in found) return { text: found.error, html: true };
  const id = Number(found.telegram_id);
  if (set.kind === "default") {
    await db.query(`UPDATE users SET calls_limit = NULL, anthropic_limit_micros = NULL WHERE telegram_id = $1`, [id]);
  } else if (set.kind === "calls") {
    await db.query(`UPDATE users SET calls_limit = $2 WHERE telegram_id = $1`, [id, set.value]);
  } else {
    await db.query(`UPDATE users SET anthropic_limit_micros = $2 WHERE telegram_id = $1`, [id, set.micros]);
  }
  const overrides = (await limitsOf(db, [id])).get(id);
  return { text: `✅ Limits for ${whoText(found)}\n${limitLines(limits, overrides)}`, html: true };
}

/** The two per-User limits as bullets, saying which are the defaults. */
function limitLines(defaults: UsageLimits, overrides: Limited | undefined): string {
  const calls = overrides?.callsLimit ?? null;
  const usd = overrides?.usdLimitMicros ?? null;
  return [
    `• 🤖 calls ${calls ?? defaults.callsPerDay} a Day${calls === null ? " (default)" : ""}`,
    `• 💵 ${formatUsd(usd ?? defaults.usdPerUserMicros)} a Day${usd === null ? " (default)" : ""}`,
  ].join("\n");
}

async function listLimits(db: Queryable, defaults: UsageLimits): Promise<Reply> {
  const { rows } = await db.query<Candidate & { calls_limit: number | null; anthropic_limit_micros: string | null }>(
    `SELECT telegram_id, first_name, username, calls_limit, anthropic_limit_micros FROM users
     WHERE calls_limit IS NOT NULL OR anthropic_limit_micros IS NOT NULL ORDER BY telegram_id`,
  );
  const lines = rows.slice(0, MAX_TABLE_ROWS).map((row) => {
    const parts = [
      row.calls_limit === null ? null : `🤖 ${row.calls_limit}`,
      row.anthropic_limit_micros === null ? null : `💵 ${formatUsd(Number(row.anthropic_limit_micros))}`,
    ].filter(Boolean);
    return `• ${whoText(row)}: ${parts.join(" · ")}`;
  });
  return {
    text: [
      "⚙️ Limits per User per Day",
      `• 🤖 calls ${defaults.callsPerDay} (MODEL_CALLS_PER_DAY)`,
      `• 💵 ${formatUsd(defaults.usdPerUserMicros)} of Anthropic (ANTHROPIC_USD_PER_USER_PER_DAY)`,
      "",
      "🌍 All Users per UTC Day",
      `• 🤖 calls ${defaults.callsPerDayTotal} (MODEL_CALLS_PER_DAY_TOTAL)`,
      `• 💵 ${formatUsd(defaults.usdPerDayTotalMicros)} of Anthropic (ANTHROPIC_USD_PER_DAY_TOTAL)`,
      "",
      lines.length === 0
        ? "No overrides."
        : `✏️ Overrides\n${[...lines, ...(rows.length > lines.length ? [`… and ${rows.length - lines.length} more`] : [])].join("\n")}`,
      "",
      "Set with /limits &lt;user&gt; calls &lt;n&gt;, /limits &lt;user&gt; usd &lt;amount&gt; or /limits &lt;user&gt; default",
    ].join("\n"),
    html: true,
  };
}
