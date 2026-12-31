// Schedules' pure rules: a cadence and its due times, in any time zone; the
// run's brief, with its window filled in; the names a run's task gets from
// its due date; and the text a scheduled run's session is briefed with.
// src/schedule.ts keeps schedules and their runs in the database and acts
// on them in the watcher's pass.

export const CADENCES = ['day', 'week'] as const;
export type Every = (typeof CADENCES)[number];

export const WEEKDAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'] as const;
const WEEKDAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

/**
 * What happens to a run's pull request. review: it waits for the developer,
 * as any task's does. auto-merge: Callboard merges it once the run reports
 * done and its checks pass. auto-merge-unless-asked: the same, unless the run
 * asked the developer anything, when it waits for the developer as review.
 */
export const PR_POLICIES = ['review', 'auto-merge', 'auto-merge-unless-asked'] as const;
export type PrPolicy = (typeof PR_POLICIES)[number];

/** Due times missed while nothing ran (the machine off, the watcher stopped): run once (latest), or once each, in turn (all). */
export const CATCH_UPS = ['latest', 'all'] as const;
export type CatchUp = (typeof CATCH_UPS)[number];

/** The placeholders a schedule's brief may hold, filled for each run. */
export const PLACEHOLDERS = ['since', 'until', 'previous'] as const;

/** Longest schedule name: a run's task name is the schedule's name and its due date's month and day, within NAME_MAX. */
export const SCHEDULE_NAME_MAX = 24;
const SCHEDULE_NAME = /^[a-z0-9][a-z0-9-]*$/;

export interface Cadence {
  every: Every;
  /** The weekday of a weekly cadence, 0 for Sunday; null for a daily one. */
  on: number | null;
  /** Minutes after midnight, in tz. */
  at: number;
  tz: string;
}

/** Why the name cannot be a schedule's, or null. */
export function scheduleNameProblem(name: string): string | null {
  if (!SCHEDULE_NAME.test(name)) return `a schedule's name is lowercase letters, digits, and hyphens, such as weekly-summary, not "${name}"`;
  if (name.length > SCHEDULE_NAME_MAX) return `a schedule's name is at most ${SCHEDULE_NAME_MAX} characters; "${name}" has ${name.length}`;
  return null;
}

const formats = new Map<string, Intl.DateTimeFormat>();

function format(tz: string): Intl.DateTimeFormat {
  let f = formats.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
    formats.set(tz, f);
  }
  return f;
}

/** Whether the time zone is one the runtime knows (UTC, Europe/Berlin, ...). */
export function knownZone(tz: string): boolean {
  try {
    format(tz);
    return true;
  } catch {
    return false;
  }
}

interface Wall { y: number; m: number; d: number; hh: number; mm: number; ss: number }

function wallOf(ms: number, tz: string): Wall {
  const p = Object.fromEntries(format(tz).formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return { y: Number(p['year']), m: Number(p['month']), d: Number(p['day']), hh: Number(p['hour']) % 24, mm: Number(p['minute']), ss: Number(p['second']) };
}

/** The zone's offset from UTC at that instant, in milliseconds. */
function offsetAt(ms: number, tz: string): number {
  const w = wallOf(ms, tz);
  return Date.UTC(w.y, w.m - 1, w.d, w.hh, w.mm, w.ss) - Math.floor(ms / 1000) * 1000;
}

const DAY_MS = 24 * 3600_000;

/**
 * The instant a wall-clock time on a date has in the zone. Of the zone's
 * offsets that day (one, or the two around a change of offset), the time is
 * read with the one before the change when that gives the time: so a time a
 * change back repeats is its first instant. A time a change forward skips
 * has neither, and is read with the offset before the change too, which
 * puts it as far past the change as it was meant to be: 02:30 on a day
 * clocks go from 02:00 to 03:00 is 03:30.
 */
function instant(y: number, m: number, d: number, minutes: number, tz: string): number {
  const wall = Date.UTC(y, m - 1, d, 0, minutes);
  const before = wall - offsetAt(wall - DAY_MS, tz);
  const after = wall - offsetAt(wall + DAY_MS, tz);
  const reads = (t: number) => t + offsetAt(t, tz) === wall;
  return !reads(before) && reads(after) ? after : before;
}

/** The instant a date (YYYY-MM-DD) begins in the zone, or NaN for text that is not a date. */
export function dateStart(date: string, tz: string): number {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date.trim());
  if (!m) return NaN;
  const t = instant(Number(m[1]), Number(m[2]), Number(m[3]), 0, tz);
  return dueDate(t, tz) === date.trim() ? t : NaN;
}

/** The date k days after y-m-d (k may be negative). */
function addDays(y: number, m: number, d: number, k: number): { y: number; m: number; d: number } {
  const t = new Date(Date.UTC(y, m - 1, d + k));
  return { y: t.getUTCFullYear(), m: t.getUTCMonth() + 1, d: t.getUTCDate() };
}

const weekday = (y: number, m: number, d: number) => new Date(Date.UTC(y, m - 1, d)).getUTCDay();

/**
 * The cadence from schedule add's options: --every day|week, --on (a weekly
 * cadence's day; Sunday when left out), --after HH:MM (midnight when left
 * out), and --tz (UTC when left out). Throws an Error that says what is wrong.
 */
export function parseCadence(o: { every?: string; on?: string; after?: string; tz?: string }): Cadence {
  const every = (o.every ?? '').trim().toLowerCase().replace(/^(daily)$/, 'day').replace(/^(weekly)$/, 'week');
  if (!(CADENCES as readonly string[]).includes(every)) throw new Error(`--every is day or week, not "${o.every ?? ''}"`);
  let on: number | null = null;
  if (every === 'week') {
    const want = (o.on ?? 'sun').trim().toLowerCase().slice(0, 3);
    on = (WEEKDAYS as readonly string[]).indexOf(want);
    if (on < 0) throw new Error(`--on is a day of the week (${WEEKDAYS.join(', ')}), not "${o.on}"`);
  } else if (o.on !== undefined) {
    throw new Error('--on names the day of a weekly schedule; a daily one runs every day');
  }
  const after = (o.after ?? '00:00').trim();
  const m = /^(\d{1,2}):(\d{2})$/.exec(after);
  if (!m || Number(m[1]) > 23 || Number(m[2]) > 59) throw new Error(`--after is a time of day, HH:MM, such as 12:00, not "${o.after}"`);
  const tz = (o.tz ?? 'UTC').trim();
  if (!knownZone(tz)) throw new Error(`--tz is a time zone such as UTC or Europe/Berlin; "${o.tz}" is not one this machine knows`);
  return { every: every as Every, on, at: Number(m[1]) * 60 + Number(m[2]), tz };
}

/**
 * A time of day, HH:MM, optionally followed by a time zone, as a
 * preference takes it (digest.at): its minutes after midnight, and the zone,
 * machineTz when none is named. what names the preference in an error.
 */
export function parseDailyTime(v: string, machineTz: string, what: string): { minutes: number; tz: string } {
  const m = /^(\d{1,2}):(\d{2})(?:\s+(\S+))?$/.exec(v.trim());
  if (!m || Number(m[1]) > 23 || Number(m[2]) > 59) throw new Error(`${what} is a time of day, HH:MM, optionally with a time zone (18:00 Europe/Berlin), or off; not "${v}"`);
  const tz = m[3] ?? machineTz;
  if (!knownZone(tz)) throw new Error(`${what}: "${tz}" is not a time zone this machine knows, such as UTC or Europe/Berlin`);
  return { minutes: Number(m[1]) * 60 + Number(m[2]), tz };
}

const hhmm = (minutes: number) => `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;

/** "every Sunday after 12:00 UTC", "every day after 06:30 Europe/Berlin". */
export function cadenceText(c: Cadence): string {
  return `every ${c.every === 'week' ? WEEKDAY_NAMES[c.on ?? 0] : 'day'} after ${hhmm(c.at)} ${c.tz}`;
}

/** The latest due time at or before ms. */
export function dueAtOrBefore(c: Cadence, ms: number): number {
  const w = wallOf(ms, c.tz);
  for (let k = 0; k <= 8; k++) {
    const day = addDays(w.y, w.m, w.d, -k);
    if (c.every === 'week' && weekday(day.y, day.m, day.d) !== c.on) continue;
    const t = instant(day.y, day.m, day.d, c.at, c.tz);
    if (t <= ms) return t;
  }
  throw new Error(`no due time found before ${new Date(ms).toISOString()}`);
}

/** The first due time after ms. */
export function dueAfter(c: Cadence, ms: number): number {
  const w = wallOf(ms, c.tz);
  for (let k = 0; k <= 8; k++) {
    const day = addDays(w.y, w.m, w.d, k);
    if (c.every === 'week' && weekday(day.y, day.m, day.d) !== c.on) continue;
    const t = instant(day.y, day.m, day.d, c.at, c.tz);
    if (t > ms) return t;
  }
  throw new Error(`no due time found after ${new Date(ms).toISOString()}`);
}

/** The due times after from and at or before to, oldest first, at most max of them (the latest max). */
export function dueTimes(c: Cadence, from: number, to: number, max = 1000): number[] {
  const out: number[] = [];
  for (let t = dueAfter(c, from); t <= to; t = dueAfter(c, t)) {
    out.push(t);
    if (out.length > max) out.shift();
  }
  return out;
}

/** A due time, and the zone the schedule had when it came due, which its date is read in. */
export interface Due {
  at: number;
  tz: string;
}

/** What decides a schedule's due times. */
export interface DueState {
  cadence: Cadence;
  /** Only due times after this count: when it was added or resumed, or when a weekly schedule became daily. */
  countsFrom: number;
  /** The due time of the last run, queued or not; null when there is none. */
  last: number | null;
  /** Due times of an earlier cadence that had come when it changed and that no pass had acted on, oldest first. */
  owed: Due[];
}

/** The least time between two runs' due times: half the cadence's period. */
const HALF_PERIOD: Record<Every, number> = { day: DAY_MS / 2, week: 3.5 * DAY_MS };

/** The owed due times no run has had yet, and the time after which the cadence's own count. */
function pending(s: DueState): { owed: Due[]; from: number } {
  const owed = s.owed.filter((d) => d.at > (s.last ?? -Infinity));
  const last = owed.at(-1)?.at ?? s.last;
  return { owed, from: Math.max(s.countsFrom, last === null ? -Infinity : last + HALF_PERIOD[s.cadence.every]) };
}

/**
 * The due times come by t that no run has had, oldest first, at most max of
 * them (the latest max): the owed ones, then the cadence's more than half a
 * period after the run before them. For a cadence that never changed those
 * are all of its due times; after a change of time, none comes hard on a run
 * of the old one, and none is left out.
 */
export function dueBy(s: DueState, t: number, max = 1000): Due[] {
  const p = pending(s);
  return [...p.owed, ...dueTimes(s.cadence, p.from, t, max).map((at) => ({ at, tz: s.cadence.tz }))].slice(-max);
}

/** The first due time no run has had, come or not. */
export function nextDueOf(s: DueState): Due {
  const p = pending(s);
  return p.owed[0] ?? { at: dueAfter(s.cadence, p.from), tz: s.cadence.tz };
}

/**
 * What a change of cadence leaves of the old one: every due time it owes by
 * now, however many (none while paused, since resuming drops them), and from when due times
 * count. A weekly schedule made daily counts from now: the days before were
 * never due.
 */
export function changeCadence(s: DueState, to: Cadence, now: number, paused: boolean): { owed: Due[]; countsFrom: number } {
  return { owed: paused ? [] : dueBy(s, now, Infinity), countsFrom: s.cadence.every === 'week' && to.every === 'day' ? Math.max(s.countsFrom, now) : s.countsFrom };
}

/** The cadence with schedule edit's options in place of what they name; the rest stays. Throws as parseCadence does. */
export function editedCadence(c: Cadence, o: { every?: string; on?: string; after?: string; tz?: string }): Cadence {
  const every = parseCadence({ every: o.every ?? c.every }).every;
  const on = o.on ?? (every === 'week' && c.on !== null ? WEEKDAYS[c.on] : undefined);
  return parseCadence({ every, on, after: o.after ?? hhmm(c.at), tz: o.tz ?? c.tz });
}

/** The due time's date where the schedule keeps time: YYYY-MM-DD. */
export function dueDate(ms: number, tz: string): string {
  const w = wallOf(ms, tz);
  return `${w.y}-${String(w.m).padStart(2, '0')}-${String(w.d).padStart(2, '0')}`;
}

/** A run's task title, name, and branch, each with its due date. */
export function runTitle(title: string, date: string): string {
  return `${title} (due ${date})`;
}
export function runName(name: string, date: string): string {
  return `${name} ${date.slice(5)}`;
}
export function runBranch(prefix: string, date: string): string {
  return `${prefix}${date}`;
}

/** The placeholders in a brief that are not ones a run fills ({{since}}, {{until}}, {{previous}}). */
export function unknownPlaceholders(brief: string): string[] {
  const out = new Set<string>();
  for (const m of brief.matchAll(/\{\{\s*([^}]*?)\s*\}\}/g)) if (!(PLACEHOLDERS as readonly string[]).includes(m[1]!)) out.add(`{{${m[1]}}}`);
  return [...out];
}

/** What a run fills in its brief: the window it covers, and what the last run that succeeded left. */
export interface RunWindow {
  /** ISO time: the end of the last successful run's window, or the schedule's start for the first run. */
  since: string;
  /** ISO time: this run's due time. */
  until: string;
  /** The last successful run, in words (its task, its PR, its report), or null when none has succeeded. */
  previous: string | null;
}

/** The brief with {{since}}, {{until}}, and {{previous}} filled in. */
export function fillBrief(brief: string, w: RunWindow): string {
  return brief.replace(/\{\{\s*(since|until|previous)\s*\}\}/g, (_, k: string) =>
    k === 'since' ? w.since : k === 'until' ? w.until : (w.previous ?? 'none: no earlier run of this schedule has succeeded'));
}

/** What a scheduled run's session is told about its schedule. */
export interface ScheduledCtx {
  schedule: string;
  cadence: string;
  due: string;
  window: RunWindow;
  policy: PrPolicy;
  /** A solo run: its worker runs the routine and reports; otherwise the run goes through review. */
  solo: boolean;
  /** Earlier due times this run also covers, missed while nothing ran. */
  missed: number;
}

/** How a run's PR is handled, as its session is told: the run reports done (solo), or its review converges and Callboard opens the PR (pair). */
export function policyText(policy: PrPolicy, solo: boolean): string {
  const ready = solo ? 'you report done' : 'the review converges, the developer approves the PR body, and Callboard opens the PR';
  if (policy === 'review') return 'the PR waits for the developer to review and merge it';
  const merge = `Callboard merges the PR once ${ready} and its checks pass`;
  return policy === 'auto-merge' ? merge : `${merge}, unless the run asked the developer anything: then the PR waits for the developer`;
}

/**
 * The briefing's section for a scheduled run: which schedule, the window it
 * covers, how its PR is handled, and that a decision for a human is a
 * Callboard question, never only a line in the PR description.
 */
export function scheduledSection(s: ScheduledCtx, taskId: string): string {
  const lines = [
    `Scheduled run: this task is a run of the schedule ${s.schedule} (${s.cadence}), due ${s.due}. Callboard queued it; nobody typed this request.`,
    `- It covers ${s.window.since} to ${s.window.until}: from where the last successful run stopped up to this run's due time${s.missed ? `, including ${s.missed} earlier due time${s.missed === 1 ? '' : 's'} missed while nothing ran` : ''}. ` +
      'Cover all of it, and nothing before it: a run that fails leaves its window to the next run.',
    `- The last successful run: ${s.window.previous ?? 'none yet; this is the first.'}`,
    `- Its pull request: ${policyText(s.policy, s.solo)}.`,
  ];
  if (s.solo) {
    lines.push(
      `- If the routine opens a pull request, it opens it from this task's branch only, into the task's base, and you record it at once: callboard pr --task ${taskId} --url <url>. ` +
        'This task\'s branch is the only one you push, and you never force a push.',
      `- When the run succeeded, report with callboard done. When it failed, report what failed with callboard done --outcome no-go: the task stays open for the developer, and the next run covers this one's window.`,
    );
  }
  lines.push(
    `- A decision only a human can make goes to the developer with callboard ask --task ${taskId}, never only in the PR description, where it is easy to miss.`,
  );
  return lines.join('\n');
}
