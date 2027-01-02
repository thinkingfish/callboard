// Named scenarios of tmux and GitHub that do not answer, driven event by
// event on the simulator with silence (test/sim/silence.ts): a prompt caught
// at each step of its typing, sessions nobody can see, a launch nobody
// confirms, a write whose answer is lost, and an outage at every kind of
// call to GitHub. Each rule there has a scenario here that fails when a bug
// it is for is put back (docs/journal/2027-01-02-sim-silence.md lists
// them). Random runs are in test/sim-silence-seeds.test.ts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { one, type PrRow } from '../src/store.ts';
import { Drive } from './sim/drive.ts';
import type { Ev } from './sim/scheduler.ts';
import type { GhTrouble, Side } from './sim/github.ts';
import type { TmuxTrouble } from './sim/tmuxserver.ts';

const tmux = (t: TmuxTrouble | null): Ev => ({ k: 'tmux', t });
const github = (side: Side, t: GhTrouble | null): Ev => ({ k: 'github', side, t });
const jump = (s: number): Ev => ({ k: 'jump', ms: s * 1000 });

/** The run goes on fairly until a pass reaches the point, where these events happen. */
function meet(d: Drive, point: string, ...evs: Ev[]): void {
  let met = false;
  for (let i = 0; i < 80 && !met; i++) {
    const e = d.w.fairNext(i);
    d.do(e, (p) => {
      if (met || e.k !== 'tick' || p !== point) return d.exits();
      met = true;
      return evs;
    });
  }
  assert.ok(met, `no pass reached ${point}\n${d.said().slice(-30).join('\n')}`);
}

/** Whether a pass found that the review converged, and told the author. */
const converged = (d: Drive) => !!one(d.w.db, "SELECT 1 FROM handoffs WHERE to_participant = ? AND prompt LIKE '%converged%'", `${d.w.taskId}.author`);

/** tmux answers again, and the adapter's pause after a timeout is over. */
function back(d: Drive): void {
  d.do(tmux(null));
  d.do(jump(11));
}

const last = (d: Drive) => one<{ id: number; status: string; hold_reason: string | null }>(d.w.db, 'SELECT id, status, hold_reason FROM handoffs WHERE sending_at IS NOT NULL OR hold_reason IS NOT NULL ORDER BY COALESCE(sending_at, created_at) DESC, id DESC LIMIT 1')!;
const arrived = (d: Drive, h: number) => d.w.silence!.tmux.arrivals.filter((a) => a.text.includes(`[callboard handoff H${h}]`)).length;
const lists = (d: Drive, kind: string) => d.w.silence!.items().some((i) => i.kind === kind);
const pr = (d: Drive) => one<PrRow>(d.w.db, 'SELECT * FROM prs WHERE task_id = ?', d.w.taskId);

test('a prompt tmux does not answer for is uncertain from its paste to its Enter, arrives once, and goes out later if nothing was pasted', (t) => {
  const d = new Drive(t, { silence: true, findingsRounds: 2 });
  // Each at the next prompt of the review, whoever it is for.
  const steps: [string, TmuxTrouble, string, number][] = [
    ['tmux:load-buffer', 'stopped', 'pending', 0],
    ['tmux:paste-buffer', 'stopped', 'uncertain', 1],
    ['tmux:pace', 'stopped', 'uncertain', 1],
    ['tmux:send-keys', 'unlinked', 'uncertain', 1],
    ['tmux:send-keys', 'replaced', 'uncertain', 1],
  ];
  const came: unknown[] = [];
  for (const [point, trouble, status, times] of steps) {
    meet(d, point, tmux(trouble));
    const h = last(d);
    const listed = lists(d, 'tmux');
    back(d);
    const then = arrived(d, h.id);
    d.until(`H${h.id} taken by its session`, () => d.w.received(h.id));
    assert.ok(listed, `${trouble} at ${point}`);
    came.push([point, trouble, h.status, then]);
    assert.equal(then, times, `${trouble} at ${point}`);
  }
  // Judged last: first the rules have their say on what comes of it.
  assert.deepEqual(came, steps);
});

test('a prompt whose Enter tmux does only later is not typed again, though nothing its session does next shows that it came', (t) => {
  const d = new Drive(t, { silence: true });
  // The one that says that the review converged.
  d.until('the review request taken', () => d.w.received(1));
  meet(d, 'tmux:send-keys', tmux('stopped'));
  const h = last(d);
  assert.match(one<{ prompt: string }>(d.w.db, 'SELECT prompt FROM handoffs WHERE id = ?', h.id)!.prompt, /converged/);
  back(d);
  for (let i = 0; i < 4; i++) {
    d.finishTurn('author');
    d.tick();
  }
  assert.deepEqual([h.status, arrived(d, h.id)], ['uncertain', 1]);
});

test('sessions nobody can see are neither ended nor started again, whatever the reason, and [tmux] says so until they are seen', (t) => {
  const d = new Drive(t, { silence: true });
  d.until('both sessions confirmed', () => d.status('author').status === 'running' && d.status('reviewer').status === 'running');
  for (const trouble of ['stopped', 'unlinked', 'replaced', 'nowhere', 'elsewhere'] as const) {
    d.do(tmux(trouble));
    for (let i = 0; i < 3; i++) {
      d.tick();
      d.do(jump(61));
    }
    assert.deepEqual([d.status('author').status, d.status('reviewer').status], ['running', 'running'], trouble);
    assert.ok(lists(d, 'tmux'), trouble);
    back(d);
    d.tick();
    assert.ok(!lists(d, 'tmux'), `after ${trouble}`);
  }
  assert.equal(d.w.actors.length, 2);
  d.until('the convergence', () => converged(d));
});

test('a launch tmux does not answer for is not a failed one: its session is found, and the role gets no second one', (t) => {
  const d = new Drive(t, { silence: true });
  d.until('both sessions confirmed', () => d.status('author').status === 'running' && d.status('reviewer').status === 'running');
  d.dev({ act: 'park', now: true });
  d.until('the task parked', () => !!d.task().parked_at);
  const before = d.w.actors.length;
  // The harness of the first session to come back starts once tmux goes on.
  let met = false;
  d.dev({ act: 'resume' }, (p) => {
    if (met || p !== 'tmux:respawn-pane') return d.exits();
    met = true;
    return [tmux('stopped')];
  });
  const l = one<{ status: string }>(d.w.db, 'SELECT status FROM launches ORDER BY id DESC LIMIT 1')!;
  back(d);
  // Nor does the developer get a second one by asking.
  for (let i = 0; i < 3; i++) {
    for (const who of ['author', 'reviewer'] as const) if (d.status(who).status !== 'running') d.w.dev(['retry', `${d.w.taskId}.${who}`]);
    d.tick();
  }
  d.until('both sessions back', () => d.status('author').status === 'running' && d.status('reviewer').status === 'running');
  assert.ok(met);
  assert.deepEqual(d.w.actors.slice(before).map((a) => a.caller.participant).sort(), [`${d.w.taskId}.author`, `${d.w.taskId}.reviewer`]);
  assert.notEqual(l.status, 'failed');
});

test('a pass that had no answer from tmux types nothing, though tmux answers again while the pass waits for GitHub', (t) => {
  const d = new Drive(t, { silence: true, prFlow: true });
  d.until('the PR text approved', () => d.w.silence!.approvals.length > 0);
  const asked = d.w.silence!.tmux.asked.length;
  d.tick((() => {
    let waited = false;
    return (p: string) => {
      if (p === 'tmux:list-panes' && d.w.silence!.tmux.trouble === null && !waited) return [tmux('stopped')];
      if (p === 'github:push') return [github('publishing', 'slow')];
      if (p !== 'github-wait' || waited) return d.exits();
      waited = true;
      return [jump(11), tmux(null)];
    };
  })());
  assert.equal(d.w.silence!.tmux.trouble, null);
  assert.equal(d.w.silence!.tmux.asked.length, asked);
  assert.ok(lists(d, 'tmux'));
  d.until('the PR on GitHub', () => d.w.silence!.approvals[0]!.carried);
});

test('an /exit tmux did not answer for is not typed again, into a session that stays', (t) => {
  const d = new Drive(t, { silence: true, closing: { ignoreExit: 1 } });
  d.until('the convergence', () => converged(d));
  for (const who of ['author', 'reviewer'] as const) d.finishTurn(who);
  d.tick();
  for (const who of ['author', 'reviewer'] as const) d.finishTurn(who);
  d.tick();
  assert.deepEqual([d.status('author').state, d.status('reviewer').state], ['idle', 'idle']);
  let stopped = false;
  d.dev({ act: 'close' }, (p) => {
    if (p !== 'tmux:send-keys' || stopped) return d.exits();
    stopped = true;
    return [tmux('stopped')];
  });
  assert.ok(stopped);
  back(d);
  for (let i = 0; i < 6; i++) {
    d.tick();
    d.do(jump(61));
  }
  for (const who of ['author', 'reviewer'] as const) {
    const a = d.w.actorOf(who)!;
    assert.equal(d.w.silence!.tmux.arrivals.filter((x) => x.launchId === a.launchId && x.text === '/exit').length, 1, who);
  }
  assert.equal(d.items().filter((i) => i.kind === 'close-left').length, 2);
});

test('a write whose process died is looked for before it is made again: one PR, and a record of no more than GitHub did', (t) => {
  const d = new Drive(t, { silence: true, prFlow: true, drafts: true });
  const s = d.w.silence!;
  const met: string[] = [];
  // Each write in turn, once: GitHub did it, or never heard of it.
  const die: Record<string, GhTrouble> = { push: 'killed', open: 'gone', body: 'killed', ready: 'gone' };
  s.github.meet = (x) => {
    if (!die[x.kind] || met.includes(x.kind)) return undefined;
    met.push(x.kind);
    return die[x.kind];
  };
  s.draining = true;
  d.until('the draft on GitHub', () => s.github.pr?.draft === true);
  d.until('the PR on GitHub, as approved', () => s.approvals[0]?.carried === true);
  d.until('the PR polled', () => pr(d)?.state === 'OPEN');
  assert.deepEqual(met, ['push', 'open', 'body', 'ready']);
  assert.equal(s.github.prs.length, 1);
  assert.equal(pr(d)!.number, 1);
});

test('a GitHub that answers late holds up no prompt, and a call it never answers is ended and made again', (t) => {
  const d = new Drive(t, { silence: true, prFlow: true });
  d.until('the PR text approved', () => d.w.silence!.approvals.length > 0);
  const gh = d.w.silence!.github;
  const answer = one<{ id: number }>(d.w.db, "SELECT id FROM handoffs WHERE kind = 'answer' ORDER BY id DESC LIMIT 1");
  d.do(github('publishing', 'slow'));
  d.do(github('polling', 'slow'));
  d.tick();
  assert.ok(gh.waited > 2900 && gh.waited <= 3100, `waited ${gh.waited} ms`);
  const told = one<{ id: number; status: string }>(d.w.db, "SELECT id, status FROM handoffs WHERE kind = 'answer' ORDER BY id DESC LIMIT 1")!;
  assert.notEqual(told.id, answer?.id);
  assert.equal(told.status, 'sent', 'the prompt of the same pass went out');
  // Past the limit of a write, without a word: Callboard ends it, and then the read that asks whether it arrived.
  for (let i = 0; i < 3; i++) {
    d.do(jump(121));
    d.tick();
    d.tick();
  }
  const pushes = gh.calls.filter((x) => x.kind === 'push');
  assert.ok(pushes.length > 1 && !gh.toAct.includes(pushes[0]!), 'the first push is over, and another was made');
  assert.ok(lists(d, 'github'));
  d.do(github('publishing', null));
  d.do(github('polling', null));
  for (let i = 0; i < 3; i++) {
    d.do(jump(31 * 60));
    d.tick();
  }
  assert.equal(d.w.silence!.approvals[0]!.carried, true);
  assert.ok(!lists(d, 'github'));
  // A poll that fails changes nothing of what is known.
  d.until('the PR polled', () => pr(d)?.state === 'OPEN' && !!pr(d)!.polled_at);
  const known = pr(d)!;
  d.do(github('polling', 'out'));
  d.do(jump(31 * 60));
  d.tick();
  const now = pr(d)!;
  assert.ok(now.error);
  assert.deepEqual([now.number, now.state, now.polled_at], [known.number, known.state, known.polled_at]);
});

test('a 12-minute outage at the first call of each kind ends by itself: the PR goes from approval to merge with no help', (t) => {
  const d = new Drive(t, { silence: true, prFlow: true, drafts: true });
  const s = d.w.silence!;
  const met: string[] = [];
  let until = 0;
  s.github.meet = (x) => {
    if (d.w.clock.t < until) return 'out';
    if (met.includes(x.kind)) return undefined;
    met.push(x.kind);
    until = d.w.clock.t + 12 * 60_000;
    // By turns, the first breaks off once GitHub acted.
    return met.length % 2 ? 'out' : 'broken';
  };
  const kinds = ['push', 'head', 'open', 'body', 'ready', 'poll', 'base', 'run', 'jobs', 'annotations'];
  const left = () => kinds.filter((k) => !met.includes(k));
  const merged = () => !!one(d.w.db, "SELECT 1 FROM prs WHERE state = 'MERGED'");
  for (let i = 0; i < 110 && !merged(); i++) {
    // Nobody merges before every kind had its outage.
    s.draining = left().length > 0;
    // A few events into an outage, its end: what happens through a whole one is for npm run sim -- --outages.
    if (i % 4 === 3 && d.w.clock.t < until) d.do(jump(Math.ceil((until - d.w.clock.t) / 1000)));
    const e = d.w.fairNext(i);
    // The draft is opened first, and the approval then sets its text and marks it ready.
    d.do(e.k === 'dev' && e.a.act === 'answer' && !s.github.pr && i < 40 ? { k: 'tick' } : e);
  }
  // With an approval still to carry out, rule 9 says what is wrong.
  if (s.outstanding()) {
    for (const e of s.drain()) d.do(e);
    d.tick();
  }
  assert.ok(merged(), `${d.said().slice(-20).join('\n')}\nnot met: ${left().join(', ')}`);
  assert.deepEqual(s.approvals.map((a) => a.carried), [true]);
  assert.equal(s.retries, 0);
});
