// Schedules' pure rules (src/core/schedule.ts): a cadence and its due times
// in any time zone, across a change of offset; the brief's placeholders; the
// names a run gets from its due date; and what a scheduled run's session is
// told, in the worker's briefing.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  cadenceText, changeCadence, dateStart, dueAfter, dueAtOrBefore, dueBy, dueDate, dueTimes, editedCadence, fillBrief, nextDueOf, parseCadence, policyText, runBranch, runName, runTitle,
  scheduledSection, scheduleNameProblem, unknownPlaceholders, type Cadence, type Due, type DueState, type ScheduledCtx,
} from '../src/core/schedule.ts';
import { briefing, type TaskCtx } from '../src/core/prompts.ts';
import { resolvePrefs } from '../src/core/prefs.ts';
import { readPoll } from '../src/prwatch.ts';

const iso = (ms: number) => new Date(ms).toISOString();
const at = (s: string) => Date.parse(s);
const isoOf = (d: Due | number) => iso(typeof d === 'number' ? d : d.at);

test('a cadence from schedule add\'s options: every day or week, a weekday, a time, a zone; and what each refuses', () => {
  assert.deepEqual(parseCadence({ every: 'week', on: 'Sun', after: '12:00', tz: 'UTC' }), { every: 'week', on: 0, at: 720, tz: 'UTC' });
  assert.deepEqual(parseCadence({ every: 'day' }), { every: 'day', on: null, at: 0, tz: 'UTC' });
  assert.deepEqual(parseCadence({ every: 'weekly', on: 'friday' }), { every: 'week', on: 5, at: 0, tz: 'UTC' });
  assert.equal(cadenceText(parseCadence({ every: 'week', on: 'sun', after: '12:00' })), 'every Sunday after 12:00 UTC');
  assert.equal(cadenceText(parseCadence({ every: 'day', after: '6:30', tz: 'Europe/Berlin' })), 'every day after 06:30 Europe/Berlin');
  assert.throws(() => parseCadence({ every: 'month' }), /--every is day or week, not "month"/);
  assert.throws(() => parseCadence({ every: 'day', on: 'mon' }), /--on names the day of a weekly schedule/);
  assert.throws(() => parseCadence({ every: 'week', on: 'xyz' }), /--on is a day of the week/);
  assert.throws(() => parseCadence({ every: 'day', after: '24:00' }), /--after is a time of day/);
  assert.throws(() => parseCadence({ every: 'day', after: 'noon' }), /--after is a time of day/);
  assert.throws(() => parseCadence({ every: 'day', tz: 'Nowhere/Here' }), /--tz is a time zone/);
  assert.equal(scheduleNameProblem('weekly-summary'), null);
  assert.match(scheduleNameProblem('Weekly')!, /lowercase letters, digits, and hyphens/);
  assert.match(scheduleNameProblem('a'.repeat(25))!, /at most 24 characters/);
});

test('due times: the latest at or before a time, the first after, and those between, weekly and daily', () => {
  const weekly = parseCadence({ every: 'week', on: 'sun', after: '12:00' });
  // 2026-12-02 is a Wednesday; the Sundays around it are 11-29 and 12-06.
  assert.equal(iso(dueAtOrBefore(weekly, at('2026-12-02T09:00:00Z'))), '2026-11-29T12:00:00.000Z');
  assert.equal(iso(dueAfter(weekly, at('2026-12-02T09:00:00Z'))), '2026-12-06T12:00:00.000Z');
  // Exactly at the due time: it is due, and the next is a week on.
  assert.equal(iso(dueAtOrBefore(weekly, at('2026-12-06T12:00:00Z'))), '2026-12-06T12:00:00.000Z');
  assert.equal(iso(dueAfter(weekly, at('2026-12-06T12:00:00Z'))), '2026-12-13T12:00:00.000Z');
  // Sunday before noon: last week's.
  assert.equal(iso(dueAtOrBefore(weekly, at('2026-12-06T11:59:00Z'))), '2026-11-29T12:00:00.000Z');
  const daily = parseCadence({ every: 'day', after: '06:00' });
  assert.deepEqual(dueTimes(daily, at('2026-12-01T07:00:00Z'), at('2026-12-04T06:00:00Z')).map(isoOf),
    ['2026-12-02T06:00:00.000Z', '2026-12-03T06:00:00.000Z', '2026-12-04T06:00:00.000Z']);
  assert.deepEqual(dueTimes(daily, at('2026-12-01T07:00:00Z'), at('2026-12-04T05:59:00Z'), 1).map(isoOf), ['2026-12-03T06:00:00.000Z'], 'at most max, the latest');
  assert.deepEqual(dueTimes(daily, at('2026-12-01T07:00:00Z'), at('2026-12-02T05:00:00Z')), []);
});

test('a zone\'s due times follow its wall clock across a change of offset', () => {
  const berlin = parseCadence({ every: 'day', after: '09:00', tz: 'Europe/Berlin' });
  // CET is UTC+1 in winter, CEST UTC+2 from the last Sunday of March (2027-03-28).
  assert.equal(iso(dueAfter(berlin, at('2027-03-27T00:00:00Z'))), '2027-03-27T08:00:00.000Z');
  assert.equal(iso(dueAfter(berlin, at('2027-03-27T09:00:00Z'))), '2027-03-28T07:00:00.000Z');
  // A time the change skips (02:30 on the day clocks go forward) is read with the offset before the change: 03:30 that day, east or west of UTC.
  const skipped = parseCadence({ every: 'day', after: '02:30', tz: 'Europe/Berlin' });
  const due = dueAfter(skipped, at('2027-03-27T12:00:00Z'));
  assert.equal(iso(due), '2027-03-28T01:30:00.000Z', '03:30 CEST');
  assert.equal(iso(dueAfter(skipped, due)), '2027-03-29T00:30:00.000Z', 'and 02:30 CEST the day after');
  const laSkipped = parseCadence({ every: 'day', after: '02:30', tz: 'America/Los_Angeles' });
  assert.equal(iso(dueAfter(laSkipped, at('2027-03-13T12:00:00Z'))), '2027-03-14T10:30:00.000Z', '03:30 PDT, not 01:30 PST before the change');
  // A time the change back repeats (01:30 on the day clocks go from 02:00 back to 01:00) is due at its first instant, once.
  const laRepeated = parseCadence({ every: 'day', after: '01:30', tz: 'America/Los_Angeles' });
  const rep = dueAfter(laRepeated, at('2027-11-06T12:00:00Z'));
  assert.equal(iso(rep), '2027-11-07T08:30:00.000Z', '01:30 PDT');
  assert.equal(iso(dueAfter(laRepeated, rep)), '2027-11-08T09:30:00.000Z', 'not again at 01:30 PST');
  assert.equal(iso(dueAfter(parseCadence({ every: 'day', after: '02:30', tz: 'Europe/Berlin' }), at('2027-10-30T12:00:00Z'))), '2027-10-31T00:30:00.000Z', '02:30 CEST');
  // A weekly due time in a zone west of UTC: Sunday evening in Los Angeles is Monday in UTC.
  const la = parseCadence({ every: 'week', on: 'sun', after: '20:00', tz: 'America/Los_Angeles' });
  const d = dueAfter(la, at('2026-12-02T00:00:00Z'));
  assert.equal(iso(d), '2026-12-07T04:00:00.000Z');
  assert.equal(dueDate(d, 'America/Los_Angeles'), '2026-12-06');
  assert.equal(dueDate(d, 'UTC'), '2026-12-07');
  assert.equal(iso(dateStart('2026-12-06', 'America/Los_Angeles')), '2026-12-06T08:00:00.000Z');
  assert.ok(Number.isNaN(dateStart('2026-02-30', 'UTC')));
});

/** A schedule whose last run was due then, counting from long before. */
const ran = (cadence: Cadence, last: string | null, o: Partial<DueState> = {}): DueState => ({ cadence, countsFrom: at('2026-12-01T00:00:00Z'), last: last === null ? null : at(last), owed: [], ...o });
const daily = (after: string, tz = 'UTC') => parseCadence({ every: 'day', after, tz });
const weekly = (on: string, after = '02:00') => parseCadence({ every: 'week', on, after });

test('after a change of time, the next due time is the first one more than half a period after the last run\'s', () => {
  const next = (c: Cadence, last = '2026-12-31T02:00:00Z') => isoOf(nextDueOf(ran(c, last)));
  assert.equal(next(daily('06:00')), '2027-01-01T06:00:00.000Z', 'not four hours later');
  assert.equal(next(daily('20:00')), '2026-12-31T20:00:00.000Z');
  assert.equal(next(daily('01:00')), '2027-01-01T01:00:00.000Z');
  assert.equal(next(daily('00:30')), '2027-01-01T00:30:00.000Z');
  assert.equal(next(daily('14:00')), '2027-01-01T14:00:00.000Z', 'half a period exactly is not more than half');
  assert.equal(next(daily('01:00'), '2026-12-30T23:00:00Z'), '2027-01-01T01:00:00.000Z', 'not two hours later');
  assert.equal(next(daily('02:00', 'Asia/Tokyo')), '2026-12-31T17:00:00.000Z', 'another zone is another time');
  // 2026-12-27 is a Sunday.
  assert.equal(next(weekly('fri'), '2026-12-27T02:00:00Z'), '2027-01-01T02:00:00.000Z');
  assert.equal(next(weekly('mon'), '2026-12-27T02:00:00Z'), '2027-01-04T02:00:00.000Z', 'not the day after');
  assert.equal(next(weekly('mon')), '2027-01-04T02:00:00.000Z', 'daily made weekly');
  assert.equal(next(weekly('fri')), '2027-01-08T02:00:00.000Z');
});

test('a cadence that did not change keeps every due time, across changes of offset and from any starting point', () => {
  for (const c of [daily('02:30', 'Europe/Berlin'), daily('01:30', 'America/Los_Angeles'), daily('00:00'), parseCadence({ every: 'week', on: 'sun', after: '02:30', tz: 'Europe/Berlin' })]) {
    let t = dueAfter(c, at('2027-01-01T00:00:00Z'));
    while (t < at('2027-12-31T00:00:00Z')) {
      const n = nextDueOf(ran(c, iso(t))).at;
      assert.equal(iso(n), iso(dueAfter(c, t)), cadenceText(c));
      t = n;
    }
  }
  const resumed = ran(daily('06:00'), '2026-12-10T06:00:00Z', { countsFrom: at('2026-12-20T07:00:00Z') });
  assert.equal(isoOf(nextDueOf(resumed)), '2026-12-21T06:00:00.000Z');
  assert.equal(isoOf(nextDueOf(ran(daily('06:00'), null))), '2026-12-01T06:00:00.000Z', 'none yet: the first after it was added');
  assert.deepEqual(dueBy(ran(daily('06:00'), '2026-12-10T06:00:00Z'), at('2026-12-12T07:00:00Z')).map(isoOf), ['2026-12-11T06:00:00.000Z', '2026-12-12T06:00:00.000Z']);
});

test('an edit keeps what the old times owe; a weekly schedule made daily counts from the edit', () => {
  const sunday = ran(weekly('sun'), '2026-12-20T02:00:00Z');
  const edit = at('2026-12-30T10:00:00Z');
  const change = (s: DueState, c: Cadence, now: number, paused = false): DueState => ({ ...s, cadence: c, ...changeCadence(s, c, now, paused) });
  const made = change(sunday, daily('02:00'), edit);
  assert.deepEqual(made.owed.map(isoOf), ['2026-12-27T02:00:00.000Z']);
  assert.deepEqual(dueBy(made, at('2026-12-31T03:00:00Z')).map(isoOf), ['2026-12-27T02:00:00.000Z', '2026-12-31T02:00:00.000Z']);
  assert.equal(isoOf(nextDueOf(made)), '2026-12-27T02:00:00.000Z');
  assert.equal(isoOf(nextDueOf({ ...made, last: at('2026-12-27T02:00:00Z') })), '2026-12-31T02:00:00.000Z', 'once run, it is owed no more');
  assert.deepEqual(change(sunday, daily('02:00'), edit, true).owed, [], 'a paused schedule owes nothing');
  assert.deepEqual(change(made, daily('02:00', 'Asia/Tokyo'), edit).owed, [{ at: at('2026-12-27T02:00:00Z'), tz: 'UTC' }], 'in the zone it came due in');
  // Daily, overdue, to weekly and back.
  const back = change(change(ran(daily('02:00'), '2026-12-28T02:00:00Z'), weekly('sun'), at('2026-12-29T10:00:00Z')), daily('02:00'), at('2026-12-29T10:00:00Z'));
  assert.deepEqual(dueBy(back, at('2026-12-30T03:00:00Z')).map(isoOf), ['2026-12-29T02:00:00.000Z', '2026-12-30T02:00:00.000Z']);
});

test('an edit keeps every due time owed, however many', () => {
  const day = 24 * 3600_000;
  const s = { cadence: daily('00:00'), countsFrom: 0, last: 0, owed: [] };
  const left = changeCadence(s, daily('01:00'), 1001 * day, false);
  assert.equal(left.owed.length, 1001);
  assert.equal(nextDueOf({ ...s, cadence: daily('01:00'), ...left }).at, day);
});

test('the options an edit gives change a cadence, and the rest of it stays', () => {
  const was = parseCadence({ every: 'week', on: 'fri', after: '06:30', tz: 'Europe/Berlin' });
  assert.deepEqual(editedCadence(was, {}), was);
  assert.deepEqual(editedCadence(was, { after: '7:00' }), { ...was, at: 420 });
  assert.deepEqual(editedCadence(was, { every: 'weekly', on: 'mon' }), { ...was, on: 1 });
  assert.deepEqual(editedCadence(was, { every: 'day', tz: 'UTC' }), { every: 'day', on: null, at: 390, tz: 'UTC' });
  assert.deepEqual(editedCadence(editedCadence(was, { every: 'day' }), { every: 'week' }), { ...was, on: 0 }, 'Sunday, as schedule add has it');
  assert.throws(() => editedCadence(daily('02:00'), { on: 'mon' }), /--on names the day of a weekly schedule/);
  assert.throws(() => editedCadence(was, { every: 'month' }), /--every is day or week/);
});

test('a run\'s brief has its window filled in; a placeholder no run fills is named; a run\'s names carry its due date', () => {
  const brief = 'From {{since}} to {{ until }}.\nBefore: {{previous}}\nKeep {{other}} and {{ x }} as they are.';
  assert.deepEqual(unknownPlaceholders(brief), ['{{other}}', '{{x}}']);
  assert.deepEqual(unknownPlaceholders('From {{since}} to {{until}}; {{previous}}'), []);
  assert.equal(fillBrief(brief, { since: 'S', until: 'U', previous: null }),
    'From S to U.\nBefore: none: no earlier run of this schedule has succeeded\nKeep {{other}} and {{ x }} as they are.');
  assert.match(fillBrief('{{previous}}', { since: 'S', until: 'U', previous: 'ops.3 (due 2026-11-29)' }), /^ops\.3 \(due 2026-11-29\)$/);
  assert.equal(runTitle('Weekly summary', '2026-12-06'), 'Weekly summary (due 2026-12-06)');
  assert.equal(runName('weekly-summary', '2026-12-06'), 'weekly-summary 12-06');
  assert.equal(runBranch('weekly-summary-', '2026-12-06'), 'weekly-summary-2026-12-06');
});

const sched = (o: Partial<ScheduledCtx> = {}): ScheduledCtx => ({
  schedule: 'digest', cadence: 'every Sunday after 12:00 UTC', due: '2026-12-06', missed: 0, solo: true, policy: 'auto-merge-unless-asked',
  window: { since: '2026-11-29T12:00:00.000Z', until: '2026-12-06T12:00:00.000Z', previous: 'ops.4 (due 2026-11-29); its pull request: https://github.com/acme/notes/pull/9 (merged)' },
  ...o,
});

test('a scheduled run\'s section: the window, the last run, the PR policy, how to report a failure, and that a decision is a Callboard question', () => {
  const s = scheduledSection(sched({ missed: 2 }), 'ops.5');
  assert.match(s, /^Scheduled run: this task is a run of the schedule digest \(every Sunday after 12:00 UTC\), due 2026-12-06\. Callboard queued it; nobody typed this request\.$/m);
  assert.match(s, /It covers 2026-11-29T12:00:00\.000Z to 2026-12-06T12:00:00\.000Z: from where the last successful run stopped up to this run's due time, including 2 earlier due times missed while nothing ran\./);
  assert.match(s, /The last successful run: ops\.4 \(due 2026-11-29\); its pull request: https:\/\/github\.com\/acme\/notes\/pull\/9 \(merged\)/);
  assert.match(s, /Its pull request: Callboard merges the PR once you report done and its checks pass, unless the run asked the developer anything: then the PR waits for the developer\./);
  assert.match(s, /callboard pr --task ops\.5 --url <url>/);
  assert.match(s, /report what failed with callboard done --outcome no-go: the task stays open for the developer, and the next run covers this one's window/);
  assert.match(s, /callboard ask --task ops\.5, never only in the PR description/);
  const pair = scheduledSection(sched({ solo: false, policy: 'review', window: { since: 'S', until: 'U', previous: null } }), 'ops.6');
  assert.match(pair, /The last successful run: none yet; this is the first\./);
  assert.match(pair, /Its pull request: the PR waits for the developer to review and merge it\./);
  assert.doesNotMatch(pair, /callboard pr --task|callboard done/, 'a pair run goes through review: Callboard opens its PR');
  assert.match(policyText('auto-merge', false), /once the review converges, the developer approves the PR body, and Callboard opens the PR and its checks pass$/);
});

test('a scheduled worker\'s briefing carries the section, and its guardrails let it push its own branch and open the routine\'s PR', () => {
  const t: TaskCtx = {
    taskId: 'ops.5', title: 'Digest (due 2026-12-06)', initiative: 'Maintenance', goal: '', branch: 'digest-2026-12-06', base: 'main',
    brief: 'Write the digest.', prefs: resolvePrefs([]), journal: false, scheduled: sched(),
  };
  const p = { role: 'worker' as const, agentName: 'claude-worker', worktree: '/w', context: [] };
  const b = briefing(t, p);
  assert.match(b, /Task:\nWrite the digest\.\n\nScheduled run: this task is a run of the schedule digest/);
  assert.match(b, /- Push only digest-2026-12-06, never with force, and open a pull request only from it, as the routine does; never push to a branch someone else is using\./);
  assert.doesNotMatch(b, /Never open a pull request/);
  // One push rule throughout: the preferences say the same as the guardrails, and still ask before any other push.
  const rule = /- The developer's schedule lets this run push digest-2026-12-06, never with force, and open its pull request from it, without asking\. Push no other branch\./;
  assert.match(b, rule);
  assert.doesNotMatch(b, /before every push|Anything that leaves this machine \(a push|any other push/i);
  // The push policy allowed changes nothing for a run: its own branch only, as the guardrails and the section say.
  const allowed = briefing({ ...t, prefs: resolvePrefs([{ layer: 'global', scope: '', key: 'push.policy', value: 'allowed' }]) }, p);
  assert.match(allowed, rule);
  assert.match(allowed, /- Push only digest-2026-12-06, never with force/);
  assert.match(allowed, /This task's branch is the only one you push/);
  assert.doesNotMatch(allowed, /You may push without asking|any other push you may make/i);
  const named = briefing({ ...t, prefs: resolvePrefs([{ layer: 'global', scope: '', key: 'privacy.names', value: 'Zanzibar' }]) }, p);
  assert.match(named, /Before every push, run callboard private-check --task <this task>/, 'the private-name check still comes before the run\'s push');
  const plain = briefing({ ...t, scheduled: null }, p);
  assert.match(plain, /- Never open a pull request, and never push to a branch someone else is using\./);
  assert.match(plain, /- Ask the developer with callboard ask before every push, and wait for the answer\./);
  assert.doesNotMatch(plain, /Scheduled run/);
});

test('a scheduled pair run\'s author and reviewer both get the section; the reviewer is told the window and the PR policy it reviews against', () => {
  const t: TaskCtx = {
    taskId: 'ops.6', title: 'Digest (due 2026-12-06)', initiative: 'Maintenance', goal: '', branch: 'digest-2026-12-06', base: 'main',
    brief: 'Write the digest.', prefs: resolvePrefs([]), journal: false, pair: true, scheduled: sched({ solo: false, policy: 'auto-merge' }),
  };
  for (const role of ['author', 'reviewer'] as const) {
    const b = briefing(t, { role, agentName: `claude-${role}`, worktree: '/w', context: [] });
    assert.match(b, /Scheduled run: this task is a run of the schedule digest \(every Sunday after 12:00 UTC\), due 2026-12-06\./, role);
    assert.match(b, /It covers 2026-11-29T12:00:00\.000Z to 2026-12-06T12:00:00\.000Z/, role);
    assert.match(b, /Its pull request: Callboard merges the PR once the review converges/, role);
    assert.doesNotMatch(b, /The developer's schedule lets this run push/, `${role}: Callboard pushes a pair run's branch`);
  }
});

test('a check that was cancelled, needs action, or ended with a result Callboard does not know is neither failing nor passed: it is unsettled', () => {
  const run = (name: string, conclusion: string) => ({ __typename: 'CheckRun', name, status: 'COMPLETED', conclusion });
  const p = readPoll(JSON.stringify({
    state: 'OPEN', headRefOid: 'abc', baseRefName: 'main',
    statusCheckRollup: [run('lint', 'SUCCESS'), run('docs', 'SKIPPED'), run('style', 'NEUTRAL'), run('test', 'CANCELLED'), run('deploy', 'ACTION_REQUIRED'), run('old', 'STALE'), run('odd', 'SOMETHING_NEW'),
      { __typename: 'StatusContext', context: 'ci/legacy', state: 'SUCCESS' }],
  }), null);
  assert.equal(p.checks, 'passing', 'nothing failed and nothing runs: what the PR line shows is unchanged');
  assert.deepEqual(p.unsettled, [{ name: 'test', result: 'CANCELLED' }, { name: 'deploy', result: 'ACTION_REQUIRED' }, { name: 'old', result: 'STALE' }, { name: 'odd', result: 'SOMETHING_NEW' }]);
  assert.equal(p.baseRef, 'main');
});
