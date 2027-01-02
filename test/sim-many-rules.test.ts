// The rules of several tasks object when they should: each test gives a rule
// (test/sim/invariants.ts, lanes.ts, many.ts) the state or the call that
// breaks it, in a world that was sound until then. The scenarios of
// test/sim-many.test.ts show the same rules content with what Callboard does.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { memoryMakerIds } from '../src/advisor.ts';
import { one, run } from '../src/store.ts';
import { Drive, type Several } from './sim/drive.ts';
import type { Role } from './sim/harness.ts';
import { checkInvariants } from './sim/invariants.ts';
import { outcomeOf } from './sim/scheduler.ts';

const AT = '2026-12-01T17:00:00.000Z';
const TWO: Several = { limits: [null, null], tasks: [{ ws: 0 }, { ws: 1 }] };
/** Two tasks of one workspace in one repository: no private word tells them apart. */
const SIBLINGS: Several = { limits: [null], tasks: [{ ws: 0 }, { ws: 0 }] };

/** A world whose named tasks have started and had their first turn. */
function begin(t: TestContext, many: Several, on: number[]): Drive {
  const d = new Drive(t, { many });
  for (const n of on) {
    d.dev({ act: 'start' }, undefined, n);
    for (const who of ['author', 'reviewer'] as Role[]) d.finishTurn(who, n);
    d.tick();
  }
  return d;
}

/** What the invariants say now: nothing, until the test breaks something. */
const broken = (d: Drive): string[] => checkInvariants(d.w, true).map((v) => `${v.inv}: ${v.text}`);

test('the memory rule objects to a change by another launch, one that cites no proposal, and an applied proposal no change cites, in each workspace and with one task', (t) => {
  for (const many of [undefined, TWO]) {
    const d = new Drive(t, many ? { many } : {});
    for (const client of many ? ['quokka', 'narwhal'] : ['acme']) {
      assert.deepEqual(broken(d), []);
      const note = one<{ id: number }>(d.w.db, "SELECT id FROM advisor_notes WHERE client = ? AND source = 'advisor'", client)!.id;
      const c = run(d.w.db, "INSERT INTO advisor_memory_log (client, note_id, action, prompted_by, launch_id, at) VALUES (?, ?, 'change', 'x', ?, ?)", client, note, many ? null : 1, AT).lastId;
      const p = run(d.w.db, "INSERT INTO advisor_proposals (client, action, because, source, proposed_by, proposed_at, status) VALUES (?, 'add', 'x', 'advisor', 'x', ?, 'applied')", client, AT).lastId;
      const said = broken(d).join('\n');
      assert.match(said, new RegExp(`memory: change ${c} .* was written by ${many ? 'no launch' : 'demo\\.1\\.author'}, not the memory-maker ${memoryMakerIds(client).participant}`));
      assert.match(said, new RegExp(`memory: change ${c} .* cites no proposal`));
      assert.match(said, new RegExp(`memory: P${p} is applied, but no change cites it`));
      run(d.w.db, 'DELETE FROM advisor_memory_log WHERE id = ?', c);
      run(d.w.db, 'DELETE FROM advisor_proposals WHERE id = ?', p);
    }
  }
});

test('the pool rule counts each workspace\'s own advisors: one over its limit is found beside one within it, and the memory-maker is not counted', (t) => {
  const d = new Drive(t, { many: TWO });
  const advisor = (client: string, n: number, id = `advisor-${client}-${n}`) => {
    run(d.w.db, "INSERT OR IGNORE INTO initiatives (id, name, client, lifecycle, created_at) VALUES (?, 'x', ?, 'advisor', ?)", `advisor-${client}`, client, AT);
    run(d.w.db, "INSERT INTO tasks (id, initiative_id, repo, branch, base, title, created_at) VALUES (?, ?, '/none', ?, 'main', 'x', ?)", id, `advisor-${client}`, id, AT);
    run(d.w.db, "INSERT INTO participants (id, task_id, role, harness, worktree, agent_name, profile, context_json, status) VALUES (?, ?, 'advisor', 'claude', '/none', ?, '/none', '[]', 'running')", `${id}.advisor`, id, id);
    run(d.w.db, "INSERT INTO launches (participant_id, status, adapter_ref, requested_at) VALUES (?, 'confirmed', ?, ?)", `${id}.advisor`, id, AT);
  };
  const pool = () => broken(d).filter((x) => x.startsWith('pool: '));
  for (const client of ['quokka', 'narwhal']) for (let n = 1; n <= 3; n++) advisor(client, n);
  advisor('narwhal', 0, memoryMakerIds('narwhal').participant.replace(/\.advisor$/, ''));
  assert.deepEqual(pool(), []);
  advisor('narwhal', 4);
  assert.equal(pool().length, 1, pool().join('\n'));
  assert.match(pool()[0]!, /^pool: 4 advisor sessions of narwhal are live/);
});

test('a park that was called off, or refused, is no cause for a later end of the task\'s session', (t) => {
  const d = begin(t, SIBLINGS, [0]);
  d.dev({ act: 'park', now: false });
  d.dev({ act: 'resume' });
  assert.equal(d.task().parked_at, null, 'called off before its sessions ended');
  assert.notEqual(d.w.first.dev(['park', 'quokkawork.1', '--none']).code, 0);
  d.w.runtime.kill(d.w.actorOf('reviewer')!.ref);
  assert.match(broken(d).join('\n'), /^own-sessions: killed .*-reviewer-L2, though nothing in quokkawork\.1 ends it/);
});

test('a park that ended its sessions is no cause once the task is resumed', (t) => {
  const d = begin(t, SIBLINGS, [0]);
  d.dev({ act: 'park', now: true });
  for (let i = 0; i < 6 && d.w.closings[0]!.sessions().length; i++) d.tick();
  assert.deepEqual(d.w.closings[0]!.sessions(), []);
  d.dev({ act: 'resume' });
  d.w.runtime.kill(d.w.actorOf('reviewer')!.ref);
  assert.match(broken(d).join('\n'), /^own-sessions: killed .*-reviewer-L\d+, though nothing in quokkawork\.1 ends it/);
});

test('what resources and tests answer a guess is compared, exit code and all, but for the machine\'s own figures', (t) => {
  const d = new Drive(t, { many: { ...TWO, guess: { ws: 0, names: 'real' } } });
  const { lanes } = d.w.many!;
  const a = { caller: { task: 'quokkawork.1', participant: 'quokkawork.1.author', launch: '1' } };
  const seen = (argv: string[], code: number, out: string) => {
    lanes.ran(a, argv, { code, out }, false);
    return lanes.seen.at(-1)!;
  };
  const guess = ['resources', '--workspace', 'x'];
  assert.notEqual(seen(guess, 2, 'callboard: no workspace'), seen(guess, 2, 'callboard: not yours'));
  assert.notEqual(seen(guess, 2, 'callboard: no'), seen(guess, 1, 'callboard: no'));
  const text = (free: number, load: number, n: number) => `Memory     ${free} GiB available of 96 GiB\nSessions   ${n} sessions of workspace quokka running\n           quokkawork.1 (author idle) ${free}.5 MiB\nTest queue: 0 running. Load ${load} on 16 cores`;
  assert.equal(seen(['resources'], 0, text(64, 5.7, 2)), seen(['resources'], 0, text(3, 40, 2)));
  assert.notEqual(seen(['resources'], 0, text(64, 5.7, 2)), seen(['resources'], 0, text(64, 5.7, 3)));
});

test('a file one workspace has read is read again for another that is told of it', (t) => {
  const d = new Drive(t, { many: TWO });
  const file = join(d.w.paths.home, 'note.md');
  mkdirSync(d.w.paths.home, { recursive: true });
  writeFileSync(file, 'What quokka decided.\n');
  const { lanes } = d.w.many!;
  lanes.shown('quokkawork.1.author', 'a prompt', `Read ${file}`);
  assert.deepEqual(broken(d), []);
  lanes.shown('narwhalwork.1.author', 'a prompt', `Read ${file}`);
  assert.match(broken(d).join('\n'), /^lanes: narwhalwork\.1\.author, of workspace narwhal, was shown quokka, in .*note\.md/);
});

test('a run stalls when a later task stands still, though the first has converged, and says which', (t) => {
  const d = new Drive(t, { many: SIBLINGS });
  d.dev({ act: 'start' });
  const next = (n: number) => d.w.tasks[n]!.snapshot()?.prediction.next;
  d.until('the first review to converge', () => next(0) === 'converged');
  const r = outcomeOf(d.w);
  assert.equal(r.outcome, 'stalled');
  assert.match(r.why, /^quokkawork\.2: /);
});

test('a session that starts in a sibling task\'s checkout is found, though no session is there', (t) => {
  const d = new Drive(t, { many: SIBLINGS });
  const many = d.w.many!;
  const at = (branch: string) => join(d.w.first.repo.path, '.callboard-worktrees', `${branch.replaceAll('/', '-')}-reviewer`);
  many.starting('quokkawork.1.reviewer', '', at(d.w.tasks[0]!.branch));
  assert.deepEqual(broken(d), []);
  many.starting('quokkawork.1.reviewer', '', at(d.w.tasks[1]!.branch));
  assert.match(broken(d).join('\n'), /^right-recipient: quokkawork\.1\.reviewer starts in .*quokka-1-reviewer, and its task's worktree for it is .*quokka-0-reviewer/);
});

test('a prompt that names a sibling\'s round or commit on the right branch is found', (t) => {
  const d = new Drive(t, { many: SIBLINGS, findingsRounds: 1 });
  for (const on of [0, 1]) d.dev({ act: 'start' }, undefined, on);
  const sent = (n: number) => one<{ id: number; prompt: string }>(d.w.db, "SELECT id, prompt FROM handoffs WHERE task_id = ? AND kind = 'findings' AND status = 'sent'", d.w.tasks[n]!.id);
  d.until('both reviews to send findings', () => !!sent(0) && !!sent(1), 120);
  const [a, b] = [sent(0)!, sent(1)!];
  const author = d.w.actorOf('author')!;
  const typed = (text: string) => {
    d.w.many!.delivering(author, text, a.id);
    return broken(d).join('\n');
  };
  assert.equal(typed(a.prompt), '');
  const commit = (x: { prompt: string }) => /\(commit ([0-9a-f]{40})\)/.exec(x.prompt)![1]!;
  assert.notEqual(commit(a), commit(b));
  assert.match(typed(a.prompt.replaceAll(commit(a), commit(b))), /^right-recipient: .* the prompt names commit [0-9a-f]{10}, which is neither submitted nor reviewed on quokkawork\.1/);
  assert.match(typed(a.prompt.replace('review round 1', 'review round 7')), /about round 7, and its handoff was made for round 1[^]*names round 7, which the review thread of quokkawork\.1 does not have/);
  run(d.w.db, 'UPDATE handoffs SET round = 2 WHERE id = ?', a.id);
  assert.match(typed(a.prompt), /made for round 1 and records round 2/);
});
