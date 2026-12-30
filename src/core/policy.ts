// Policies: preferences whose choice has a cost that differs between
// repositories (NEEDS_REASON in src/core/prefs.ts), so the developer is asked
// to look at them again. The pure rules: when, what counts as a clear change,
// and how what Callboard knew then compares with now.
import { duration } from './check.ts';
import { formatBytes } from './prefs.ts';

/** What Callboard knew when a policy was set or kept. A figure it could not read is left out. */
export interface Basis {
  cores?: number;
  memory?: number;
  visibility?: string;
  /** What the repository's CI, and its full check on this machine, usually took, in milliseconds. */
  ci?: number;
  check?: number;
}

const REVISIT_MONTHS = 3;

/** That many calendar months on, on the same day, or the month's last when it has none such. */
export function monthsOn(ms: number, months: number): number {
  const d = new Date(ms);
  const day = d.getDate();
  d.setDate(1);
  d.setMonth(d.getMonth() + months);
  d.setDate(Math.min(day, new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate()));
  return d.getTime();
}

/** When to look at a policy again, from --revisit: a date, a time from now (30d, 2w, 6m), or none; null is never. */
export function revisitDate(text: string | undefined, nowMs: number): string | null {
  const t = text?.trim();
  if (t === undefined) return new Date(monthsOn(nowMs, REVISIT_MONTHS)).toISOString();
  if (t === 'none') return null;
  const wrong = () => new Error(`--revisit is a date after today (2027-03-31), a time from now (30d, 2w, or 6m), or none to never be asked, not "${text}"`);
  const span = /^([1-9]\d{0,3})([dwm])$/.exec(t);
  if (span) {
    const n = Number(span[1]);
    return new Date(span[2] === 'm' ? monthsOn(nowMs, n) : nowMs + n * (span[2] === 'w' ? 7 : 1) * 24 * 3600_000).toISOString();
  }
  const date = /^(\d{4})-(\d\d)-(\d\d)$/.exec(t);
  if (!date) throw wrong();
  const at = new Date(Number(date[1]), Number(date[2]) - 1, Number(date[3]));
  // A day the month does not have would read as one of the next.
  if (at.getDate() !== Number(date[3]) || at.getMonth() !== Number(date[2]) - 1 || at.getTime() <= nowMs) throw wrong();
  return at.toISOString();
}

/** An instant's day where the developer is, as --revisit takes one: 2027-03-31. */
export function localDay(iso: string): string {
  const d = new Date(iso);
  const two = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
}

const doubled = (a: number | undefined, b: number | undefined) => a !== undefined && b !== undefined && (b >= a * 2 || b * 2 <= a);
const open = (v: string | undefined) => (v === 'public' ? true : v === 'private' || v === 'internal' ? false : null);

/** What changed so much that a policy should be looked at before its date: public to private or back, or cores or memory at least doubled or halved. */
export function clearChanges(was: Basis, is: Basis): string[] {
  const out: string[] = [];
  if (open(was.visibility) !== null && open(is.visibility) !== null && open(was.visibility) !== open(is.visibility)) out.push(compare('the repository was', was.visibility!, is.visibility!));
  if (doubled(was.cores, is.cores)) out.push(compare('this machine had', `${was.cores} cores`, `${is.cores}`));
  if (doubled(was.memory, is.memory)) out.push(compare('this machine had', `${formatBytes(was.memory!)} of memory`, formatBytes(is.memory!)));
  return out;
}

const compare = (what: string, was: string, is: string) => `${what} ${was} then, ${is} now`;

/** Everything that differs between two bases, for a policy that is due: small differences in memory or in times are left out. */
export function changes(was: Basis, is: Basis): string[] {
  const out: string[] = [];
  const far = (a: number | undefined, b: number | undefined, by: number) => a !== undefined && b !== undefined && Math.abs(b - a) > a * by;
  if (was.visibility !== undefined && is.visibility !== undefined && was.visibility !== is.visibility) out.push(compare('the repository was', was.visibility, is.visibility));
  if (was.cores !== undefined && is.cores !== undefined && was.cores !== is.cores) out.push(compare('this machine had', `${was.cores} cores`, `${is.cores}`));
  if (far(was.memory, is.memory, 0.05)) out.push(compare('this machine had', `${formatBytes(was.memory!)} of memory`, formatBytes(is.memory!)));
  if (far(was.ci, is.ci, 0.2)) out.push(compare('CI took about', duration(was.ci!), duration(is.ci!)));
  if (far(was.check, is.check, 0.2)) out.push(compare('the full check on this machine took about', duration(was.check!), duration(is.check!)));
  return out;
}

/** The middle of some durations, or null for none. */
export function median(xs: readonly number[]): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
}
