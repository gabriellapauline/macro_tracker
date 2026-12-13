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

const MEMBERS = `SELECT telegram_id, first_name, username, admitted_at, invite_hint FROM users WHERE admitted_at IS NOT NULL`;

/** "Alice (@alice)": names are Telegram's, so escaped for the HTML replies they appear in. */
function who(member: Member): string {
  const name = member.first_name ? escapeHtml(member.first_name) : "(no name)";
  return member.username ? `${name} (@${escapeHtml(member.username)})` : name;
}

/** The owner's `/users`: everyone admitted, one per line, oldest first. */
export async function listUsers(db: Queryable): Promise<Reply> {
  const { rows } = await db.query<Member>(`${MEMBERS} ORDER BY admitted_at, telegram_id`);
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

  // A digit string longer than a Telegram id can't be an id (and would overflow bigint).
  if (/^\d{17,}$/.test(query)) return { text: "🤷 No admitted User matches that. /users lists everyone." };
  const { rows } = await db.query<Member>(
    /^\d+$/.test(query)
      ? `${MEMBERS} AND telegram_id = $1::bigint`
      : query.startsWith("@")
        ? `${MEMBERS} AND lower(username) = lower(substr($1::text, 2))`
        : `${MEMBERS} AND lower(first_name) = lower($1) ORDER BY admitted_at, telegram_id`,
    [query],
  );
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
