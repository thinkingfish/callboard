// The rules of several tasks object when they should: each test gives a rule
// (test/sim/invariants.ts, lanes.ts, many.ts) the state or the call that
// breaks it, in a world that was sound until then. The scenarios of
// test/sim-many.test.ts show the same rules content with what Callboard does.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { memoryMakerIds } from '../src/advisor.ts';
import { draftText } from '../src/core/ghwrites.ts';
import { execFileSync } from '../src/spawn.ts';
import { one, run } from '../src/store.ts';
import { Drive, type Several } from './sim/drive.ts';
import type { Role } from './sim/harness.ts';
import { checkInvariants } from './sim/invariants.ts';
import type { RunConfig } from './sim/scheduler.ts';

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

test('a park is no cause for a later end of the task\'s session once it was called off, was refused, or ended and the task resumed', (t) => {
  const d = begin(t, SIBLINGS, [0]);
  d.dev({ act: 'park', now: false });
  d.dev({ act: 'resume' });
  assert.equal(d.task().parked_at, null, 'called off before its sessions ended');
  assert.notEqual(d.w.first.dev(['park', 'quokkawork.1', '--none']).code, 0);
  d.w.runtime.kill(d.w.actorOf('reviewer')!.ref);
  assert.match(broken(d).join('\n'), /^own-sessions: killed .*-reviewer-L2, though nothing in quokkawork\.1 ends it/);

  // And one that ended its sessions.
  d.dev({ act: 'park', now: true });
  for (let i = 0; i < 6 && d.w.closings[0]!.sessions().length; i++) d.tick();
  assert.deepEqual(d.w.closings[0]!.sessions(), []);
  d.dev({ act: 'resume' });
  d.w.runtime.kill(d.w.actorOf('reviewer')!.ref);
  assert.match(broken(d).join('\n'), /^own-sessions: killed .*-reviewer-L\d+, though nothing in quokkawork\.1 ends it/);
});

test('the rules that need no session, each given something wrong in one world: two workspaces that share a repository', async (t) => {
  const own: Partial<RunConfig> = { drafts: true, prFlow: true };
  const d = new Drive(t, { prFlow: true, many: { limits: [null, null], shared: true, guess: { ws: 0, names: 'real' }, tasks: [{ ws: 0, cfg: own }, { ws: 1, after: 0, cfg: own }, { ws: 0, after: 0, cfg: own }] } });
  const many = d.w.many!;
  const { lanes } = many;
  // Each part runs without the others, so what more than one needs is made here: every task's draft PR, by the calls Callboard makes, given to the scripted gh.
  const gh = (...args: string[]) => execFileSync('gh', args, { encoding: 'utf8' }).trim();
  const create = (branch: string, base: string) => {
    const text = draftText(branch);
    return gh('pr', 'create', '--repo', d.w.first.repo.slug, '--base', base, '--head', branch, '--title', text.title, '--body', text.body, '--draft');
  };
  const [lower, other, upper] = ['feat/quokka-0', 'feat/narwhal-1', 'feat/quokka-2'].map((x) => create(x, 'main')) as [string, string, string];

  await t.test('what resources and tests answer a guess is compared, exit code and all, but for the machine\'s own figures', () => {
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

  await t.test('a file one workspace has read is read again for another that is told of it', () => {
    const file = join(d.w.paths.home, 'note.md');
    mkdirSync(d.w.paths.home, { recursive: true });
    writeFileSync(file, 'What quokka decided.\n');
    lanes.shown('quokkawork.1.author', 'a prompt', `Read ${file}`);
    assert.deepEqual(broken(d), []);
    lanes.shown('narwhalwork.1.author', 'a prompt', `Read ${file}`);
    assert.match(broken(d).join('\n'), /^lanes: narwhalwork\.1\.author, of workspace narwhal, was shown quokka, in .*note\.md/);
  });

  await t.test('a session that starts in a sibling task\'s checkout is found, though no session is there', () => {
    const at = (branch: string) => join(d.w.first.repo.path, '.callboard-worktrees', `${branch.replaceAll('/', '-')}-reviewer`);
    many.starting('quokkawork.1.reviewer', '', at(d.w.tasks[0]!.branch));
    assert.deepEqual(broken(d), []);
    many.starting('quokkawork.1.reviewer', '', at(d.w.tasks[2]!.branch));
    assert.match(broken(d).join('\n'), /^right-recipient: quokkawork\.1\.reviewer starts in .*quokka-2-reviewer, and its task's worktree for it is .*quokka-0-reviewer/);
  });

  await t.test('the draft of a task may be opened or moved into the branch of the task it waits for before an approval, in its own workspace only, and nothing else of it may be', () => {
    for (const to of ['feat/quokka-0', 'main', 'feat/quokka-0']) {
      gh('pr', 'edit', upper, '--base', to);
      assert.equal((JSON.parse(gh('pr', 'view', upper)) as { baseRefName: string }).baseRefName, to, 'GitHub keeps the base it was given');
    }
    assert.deepEqual(broken(d), []);
    // The last two: narwhal's task waits for quokka's, and its branch is not to stand on it.
    for (const call of [['edit', upper, '--base', 'feat/else'], ['edit', upper, '--base', 'feat/quokka-0', '--title', 'x'], ['edit', lower, '--base', 'feat/quokka-2'],
      ['edit', other, '--base', 'feat/quokka-0'], ['edit', other, '--base', 'main']]) {
      gh('pr', ...call);
      assert.deepEqual(broken(d), [`publish: gh pr ${call.join(' ')} ran before the developer approved a PR body`]);
    }
    create('feat/quokka-2', 'feat/quokka-0');
    assert.deepEqual(broken(d), []);
    for (const [branch, base] of [['feat/quokka-0', 'feat/quokka-2'], ['feat/narwhal-1', 'feat/quokka-0']] as const) {
      create(branch, base);
      const said = broken(d);
      assert.equal(said.length, 1, said.join('\n'));
      assert.match(said[0]!, new RegExp(`^publish: gh pr create .* --base ${base} --head ${branch} .* ran before the developer approved a PR body$`, 's'));
    }
  });

  await t.test('the journal shows another workspace\'s PR where the entry in the shared repository names it, and nowhere else', () => {
    const other = d.w.tasks[1]!;
    const n = other.gh.number!;
    const dir = join(other.repo.path, 'docs', 'journal');
    mkdirSync(dir, { recursive: true });
    const entry = (prs: string) => writeFileSync(join(dir, '2026-12-01-demo.md'), `---\nopened: 2026-12-01\nstatus: shipped\nprs: [${prs}]\n---\n# Demo\n`);
    const a = { caller: { task: 'quokkawork.1', participant: 'quokkawork.1.author', launch: '1' } };
    const argv = ['journal', '--repo', other.repo.path];
    entry(String(n));
    const r = d.w.cli(argv, { cwd: other.repo.path, caller: a.caller });
    assert.match(r.out, new RegExp(`shipped +#${n} +Demo`));
    assert.deepEqual(broken(d), []);
    entry('');
    lanes.ran(a, argv, r, false); // As if Callboard told of the PR it has on record.
    assert.match(broken(d).join('\n'), new RegExp(`^lanes: quokkawork\\.1\\.author, of workspace quokka, was shown #${n}, the PR of narwhalwork\\.1, in callboard journal`));
  });

  await t.test('the pool rule counts each workspace\'s own advisors: one over its limit is found beside one within it, and the memory-maker is not counted', () => {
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
});

/** A prompt as it was handed to a session of the first task, given to the rule again with a change. */
function again(d: Drive, who: Role, kind: string, at: string): { prompt: string; typed: (from: string, to: string) => string } {
  const h = one<{ id: number; prompt: string }>(d.w.db, 'SELECT id, prompt FROM handoffs WHERE task_id = ? AND kind = ? AND trigger_key = ?', d.w.taskId, kind, at)!;
  const typed = (from: string, to: string) => {
    assert.ok(!from || h.prompt.includes(from), `the prompt has "${from}"`);
    d.w.many!.delivering(d.w.actorOf(who)!, h.prompt.replace(from, to), h.id);
    return broken(d).join('\n');
  };
  assert.equal(typed('', ''), '');
  return { prompt: h.prompt, typed };
}

test('a prompt that names another round or commit is found, in any one of its steps: a sibling\'s, or an earlier one of its own', (t) => {
  const d = new Drive(t, { many: SIBLINGS, findingsRounds: 2 });
  for (const on of [0, 1]) d.dev({ act: 'start' }, undefined, on);
  d.until('the second findings, and a submission of the sibling\'s', () => !!d.w.tasks[1]!.submits.length
    && !!one(d.w.db, "SELECT 1 FROM handoffs WHERE task_id = ? AND trigger_key = 'round:3' AND status = 'sent'", d.w.taskId), 160);
  const [first, second] = d.w.tasks[0]!.thread().map((r) => r.commit) as [string, string];
  const sibling = d.w.tasks[1]!.submits[0]!.commit;
  assert.equal(new Set([first, second, sibling]).size, 3);

  const review = again(d, 'reviewer', 're-review', 'round:2');
  for (const other of [sibling, first]) {
    const why = new RegExp(`^right-recipient: .* asks for commit ${other.slice(0, 10)}, and its handoff is for ${second.slice(0, 10)}`, 'm');
    assert.match(review.typed(`git checkout --detach ${second}`, `git checkout --detach ${other}`), why);
    assert.match(review.typed(`--commit ${second}`, `--commit ${other}`), why);
    assert.match(review.typed(`now at commit ${second}`, `now at commit ${other}`), why);
  }
  assert.match(review.typed(`git checkout --detach ${second}`, 'Look at the branch'), /names no commit to check out/);
  assert.match(review.typed('in round 1.', 'in round 2.'), /earlier findings are in round 2, which is not a reviewer's/);
  assert.match(review.typed('(replying to round 1)', '(replying to round 2)'), /says round 2 replies to round 2, and it replies to 1/);

  const findings = again(d, 'author', 'findings', 'round:3');
  assert.match(findings.typed('--replies-to 3', '--replies-to 1'), /^right-recipient: .* asks for a reply to round 1, and its handoff was made for round 3/);
  assert.match(findings.typed('--replies-to 3', ''), /asks for a reply to no round, and its handoff was made for round 3/);
  assert.match(findings.typed('review round 3', 'review round 7'), /about round 7, and its handoff was made for round 3[^]*names round 7, which the review thread of quokkawork\.1 does not have/);
  assert.match(findings.typed(`(commit ${second})`, `(commit ${sibling})`), /^right-recipient: .* the prompt names commit [0-9a-f]{10}, which is neither submitted nor reviewed on quokkawork\.1/);
  run(d.w.db, "UPDATE handoffs SET round = 2 WHERE task_id = ? AND trigger_key = 'round:3'", d.w.taskId);
  assert.match(findings.typed('', ''), /made for round 3 and records round 2/);
});

test('a catch-up prompt is for the tip its round recorded: the checkout, the round to sign, and the range to read', (t) => {
  const d = new Drive(t, { many: { limits: [null], tasks: [{ ws: 0, cfg: { dev: { type: 1, draft: 0, revise: 1 } } }] } });
  d.dev({ act: 'start' });
  d.until('the first review to be sent', () => !!one(d.w.db, "SELECT 1 FROM handoffs WHERE kind = 'first-review' AND status = 'sent'"));
  d.finishTurn('author');
  d.dev({ act: 'revise' });
  d.finishTurn('author');
  d.finishTurn('reviewer');
  d.until('the catch-up to be sent', () => !!one(d.w.db, "SELECT 1 FROM handoffs WHERE kind = 'catch-up' AND status = 'sent'"));
  // The simulated reviewer names no commit, so the bridge recorded the tip: the commit it reviewed is the first one submitted.
  const [commit, tip] = [d.w.tasks[0]!.submits[0]!.commit, d.w.tasks[0]!.thread()[0]!.commit];
  assert.notEqual(tip, commit);
  const { typed } = again(d, 'reviewer', 'catch-up', 'round:1:catch-up');
  const why = new RegExp(`asks for commit ${commit.slice(0, 10)}, and its handoff is for ${tip.slice(0, 10)}`);
  assert.match(typed(`git checkout --detach ${tip}`, `git checkout --detach ${commit}`), why);
  assert.match(typed(`--commit ${tip}`, `--commit ${commit}`), why);
  assert.match(typed(`git diff ${commit} ${tip}`, `git diff ${commit} ${commit}`), why);
  assert.match(typed(`${commit}..${tip}`, `${tip}..${tip}`), /reads from commit [0-9a-f]{10}, and its round reviewed [0-9a-f]{10}/);
});

test('a submission made after a reply is asked about by its commit, and the reply by its own round', (t) => {
  const d = new Drive(t, { many: { limits: [null], tasks: [{ ws: 0, cfg: { findingsRounds: 1, dev: { type: 1, draft: 0, revise: 1 } } }] }, findingsRounds: 1 });
  d.dev({ act: 'start' });
  d.until('the findings to be sent', () => !!one(d.w.db, "SELECT 1 FROM handoffs WHERE kind = 'findings' AND status = 'sent'"));
  d.finishTurn('author'); // Replies in round 2.
  d.dev({ act: 'revise' });
  d.finishTurn('author'); // And submits another commit before a pass sees the reply.
  const sent = () => one<{ trigger_key: string; round: number | null; commit_sha: string }>(d.w.db, "SELECT trigger_key, round, commit_sha FROM handoffs WHERE kind = 're-review' AND status = 'sent'");
  d.until('the re-review to be sent', () => !!sent());
  const h = sent()!;
  const reply = d.w.tasks[0]!.thread()[1]!;
  assert.match(h.trigger_key, /^submission:/);
  assert.equal(h.round, 2);
  assert.notEqual(h.commit_sha, reply.commit);
  const { typed } = again(d, 'reviewer', 're-review', h.trigger_key);
  assert.match(typed('(replying to round 1)', '(replying to round 2)'), /says round 2 replies to round 2, and it replies to 1/);
  assert.match(typed('answered in round 2', 'answered in round 1'), /is about round 1, and its handoff is about round 2/);
  assert.match(typed('\nSteps:\n', "\nSteps:\nRead the author's round 1.\n"), /read the author's round 1, and its handoff is about round 2/);
  assert.match(typed(`git checkout --detach ${h.commit_sha}`, `git checkout --detach ${reply.commit}`), new RegExp(`asks for commit ${reply.commit.slice(0, 10)}, and its handoff is for ${h.commit_sha.slice(0, 10)}`));
  run(d.w.db, 'UPDATE handoffs SET round = 1 WHERE trigger_key = ?', h.trigger_key);
  assert.match(typed('', ''), /was made for submission:\d+, which followed round 2 of the author's, and records round 1/);
});
