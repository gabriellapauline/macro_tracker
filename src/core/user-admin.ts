import type { Queryable } from "../db/db.ts";
import type { Reply } from "./bot.ts";
import { sanitizeName } from "./sanitize.ts";
import { dayOf } from "./days.ts";
import { escapeHtml } from "./view-replies.ts";
import { formatDay } from "./replies.ts";

/** What the owner sees of one admitted User. */
type Member = {
  telegram_id: string | number;
  first_name: string | null;
  username: string | null;
  admitted_at: Date;
  invite_hint: string | null;
};

/** Admitted Users other than the owner, who is always in and may have a row from before invites. $1 is the owner's id. */
const MEMBERS = `SELECT telegram_id, first_name, username, admitted_at, invite_hint FROM users
  WHERE admitted_at IS NOT NULL AND telegram_id <> $1::bigint`;

/** "Alice (@alice)": names are Telegram's, so escaped for the HTML replies they appear in. */
function who(member: Member): string {
  const name = member.first_name ? escapeHtml(member.first_name) : "(no name)";
  return member.username ? `${name} (@${escapeHtml(member.username)})` : name;
}

/** The owner's `/users`: everyone admitted, one per line, oldest first. */
export async function listUsers(db: Queryable, ownerTelegramId: number): Promise<Reply> {
  const { rows } = await db.query<Member>(`${MEMBERS} ORDER BY admitted_at, telegram_id`, [ownerTelegramId]);
  if (rows.length === 0) return { text: "👥 No one has joined yet.\n• Send /invite to get a code for a friend", html: true };
  const lines = rows.map(
    (member) =>
      `• 👤 ${who(member)} · ${member.telegram_id} · joined ${formatDay(dayOf(new Date(member.admitted_at), "UTC")).replace(/^\w+ /, "")} · ` +
      (member.invite_hint ? `${member.invite_hint}-…` : "before invites"),
  );
  return { text: [`👥 ${rows.length} admitted:`, ...lines, "• /revoke followed by an id, @username or first name removes access"].join("\n"), html: true };
}

/**
 * The owner's `/revoke`: clears the User's admission, so they are turned away like any
 * stranger until a new code admits them. Their data stays, and they aren't told.
 * `who` is an id, an @username or a first name; a first name that fits several
 * Users revokes no one.
 */
export async function revokeUser(db: Queryable, input: { ownerTelegramId: number; who: string }): Promise<Reply> {
  // Names are stored sanitized, so the name is looked up the way /users shows it.
  const query = input.who.startsWith("@") || /^\d+$/.test(input.who.trim()) ? input.who.trim() : sanitizeName(input.who);
  if (!query) return { text: "🚫 Say who to revoke: /revoke <id, @username or first name>. /users lists everyone." };
  if (query === String(input.ownerTelegramId)) return { text: "🚫 You're the owner, so you can't be revoked." };

  const find = async (sql: string, parameter: string) =>
    (await db.query<Member>(sql, [input.ownerTelegramId, parameter])).rows;
  const byName = () => find(`${MEMBERS} AND lower(first_name) = lower($2) ORDER BY admitted_at, telegram_id`, query);
  let rows: Member[];
  if (query.startsWith("@")) {
    rows = await find(`${MEMBERS} AND lower(username) = lower(substr($2::text, 2))`, query);
  } else if (/^\d+$/.test(query)) {
    // An id first (a longer digit string can't be one, and would overflow bigint), else a first name such as "2024".
    rows = query.length <= 16 ? await find(`${MEMBERS} AND telegram_id = $2::bigint`, query) : [];
    if (rows.length === 0) rows = await byName();
  } else {
    rows = await byName();
  }
  if (rows.length === 0) return { text: "🤷 No admitted User matches that. /users lists everyone." };
  if (rows.length > 1) {
    return {
      text: [
        "🤔 More than one User is called that. Use the id:",
        ...rows.map((member) => `• ${who(member)} · ${member.telegram_id}`),
      ].join("\n"),
      html: true,
    };
  }
  const member = rows[0]!;
  await db.query(`UPDATE users SET admitted_at = NULL WHERE telegram_id = $1`, [member.telegram_id]);
  return {
    text: `🚫 Revoked ${who(member)} · ${member.telegram_id}.\n• Their data is kept\n• They can only rejoin with a new invite code`,
    html: true,
  };
}
