// What a harness says when a turn ends on an error: which kind it is, and
// when a usage limit it names resets. Pure text.

/** connection: the service did not answer, or the connection broke, which passes by itself. limit: the account's use is spent until it resets. other: anything else, which may not pass. */
export type TurnErrorKind = 'connection' | 'limit' | 'other';

/** Which kind an error is, by its words, for a harness that gives no class of its own (Codex). */
export function turnErrorKind(text: string): TurnErrorKind {
  if (/\b(?:usage|session|weekly|quota) limit\b|\bquota (?:exceeded|limit)/i.test(text)) return 'limit';
  return /\bstream (?:disconnected|closed)|\bconnection\b|\btimed? ?out\b|error sending request|\bno response\b|\bstatus:? (?:429|5\d\d)\b|\boverloaded\b|\bat capacity\b/i.test(text) ? 'connection' : 'other';
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const RESET = /\b(?:resets?|try again)(?: at)? (?:([A-Z][a-z]{2})[a-z]* (\d{1,2})(?:st|nd|rd|th)?(?:, (\d{4}))?(?:,| at)? )?(\d{1,2})(?::(\d{2}))? ?([ap]m)\b/i;

/**
 * When a usage limit resets, as its message says it: Claude Code's "resets
 * 3:45pm" and "resets Jan 4, 5pm", Codex's "try again at Jan 4th, 2027 5:50
 * PM", agy's "quota resets Jan 4 at 5:50 PM". Each gives local time; one with
 * no day or year is the next such time after `from`. ISO, or null when it
 * names none.
 */
export function limitReset(text: string, from: number): string | null {
  const m = RESET.exec(text.replace(/\s+/g, ' '));
  if (!m) return null;
  const [, mon, day, year, h, min] = m;
  const hour = Number(h);
  const minute = Number(min ?? 0);
  if (hour < 1 || hour > 12 || minute > 59) return null;
  const month = mon ? MONTHS.indexOf(mon.toLowerCase()) : 0;
  if (month < 0) return null;
  const base = new Date(from);
  const at = (y: number, mo: number, d: number) => new Date(y, mo, d, hour % 12 + (/^p/i.test(m[6]!) ? 12 : 0), minute);
  if (!mon) {
    const today = at(base.getFullYear(), base.getMonth(), base.getDate());
    return (today.getTime() > from ? today : at(base.getFullYear(), base.getMonth(), base.getDate() + 1)).toISOString();
  }
  let on = at(year ? Number(year) : base.getFullYear(), month, Number(day));
  // A day the month does not have.
  if (on.getMonth() !== month || on.getDate() !== Number(day)) return null;
  if (!year && on.getTime() <= from) on = at(base.getFullYear() + 1, month, Number(day));
  return on.toISOString();
}
