// The advisor: a session of the workspace's pool reads each converged pair
// task's change while the author writes the PR's text, and says only where it
// disagrees and what the change means for the bigger picture. Its questions
// reach the author and the answers come back; the session that read the change
// then checks the text it did not see; its briefing is stored, shown, and
// deleted at close, but for a disagreement the developer had not read; what it
// learned goes as a proposal to the workspace's memory-maker, which writes the
// memory, logged, and carried alone into a fresh session for the next
// briefing; and each workspace's advisor and memory stay apart. Standby is off
// here (advisor.standby 0), so each session starts for its work;
// e2e-advisor-standby.test.ts covers standby. Fake harness throughout.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { KEEPS_POINTS, LOOK_CLEAN, briefSteps } from './briefing-fixtures.ts';
import { MEMORY_MAKER, advance, agentDid, basicInitiative, fakeGh, openGate, rows, seededConverged, setup, type Env, type Seeded, type SeedOpts } from './helpers.ts';
import { writeSpool } from '../src/spool.ts';

/** The advisor set up for workspace acme on the fake harness, standby off. */
function fakeAdvisor(e: Env, client = 'acme'): void {
  e.cb('pref', 'set', '--workspace', client, 'advisor.harness', 'fake');
  e.cb('pref', 'set', '--workspace', client, 'advisor.standby', '0');
}

const FOR_DOCS = [
  '# Explain retry budgets to operators',
  '## The key insight', 'A budget per operation bounds the work a failure costs.',
  '## The behavior, as users and agents see it', 'A failing operation gives up after three tries.',
  '## Concepts the docs do not explain', 'The retry budget: docs/operations.md, under "Failures".',
  '## Readers', 'Operators who want to know why an operation gave up.',
].join('\n');

/**
 * An author that answers the advisor, and an advisor that briefs (asking the
 * author first when asked to). The tasks converge seeded (converged below),
 * so the reviewer never runs.
 */
function profiles(e: Env, opts: { ask?: boolean; gate?: string; look?: unknown; settle?: string } = {}): string {
  const answers = join(e.dir, 'settle.md');
  const prof = e.profile('acme', {
    author: [
      { match: 'asks you \\(question A', do: [{ cb: ['advisor', 'answer', '--task', '{task}', '--question', '{aq}', 'Three tries matched the old workspace.'] }] },
      { match: 'draft the PR body', do: [{ askAsPrompted: true }] },
      // The advisor's points, before the developer is asked: kept, unless the test says otherwise.
      opts.settle ? { match: 'holds this against them', do: [{ write: { file: answers, text: opts.settle } }, { cb: ['advisor', 'settle', '--task', '{task}', '--file', answers] }] } : KEEPS_POINTS,
    ],
  });
  const brief = [
    ...briefSteps({ gate: opts.gate, docs: FOR_DOCS }),
    { cb: ['advisor', 'propose', '--task', '{task}', '--kind', 'asks', '--topic', 'retries', '--because', 'the briefing on {task}', 'Asks first how a retry limit was chosen.'] },
  ];
  writeFileSync(join(prof, 'memory-maker.script.json'), JSON.stringify(MEMORY_MAKER));
  writeFileSync(join(prof, 'advisor.script.json'), JSON.stringify([
    ...(opts.ask
      ? [
        { match: 'You are briefing the developer', do: [{ cb: ['advisor', 'ask', '--task', '{task}', 'Why three tries and not five?'] }] },
        { match: 'answered your question A', do: brief },
      ]
      : [{ match: 'You are briefing the developer', do: brief }]),
    opts.look ?? LOOK_CLEAN,
  ]));
  return prof;
}

/** The task converged with no session (seededConverged), and its author's session started for the advisor's questions and the prompts after. */
function converged(e: Env, task: string, files?: SeedOpts['files']): Seeded {
  const s = seededConverged(e, { task, files, inputs: files ? [] : ['spec.md'] });
  s.start('author');
  return s;
}

const prBody = (e: Env, task: string) => rows<{ prompt: string; created_at: string; status: string }>(e, "SELECT prompt, created_at, status FROM handoffs WHERE task_id = ? AND kind = 'pr-body'", task)[0];
const briefing = (e: Env, task: string) => rows<{ status: string; reason: string | null; text: string | null; written_at: string | null; read_at: string | null; deleted_at: string | null; checkout: string | null; launch_id: number | null }>(e,
  'SELECT * FROM briefings WHERE task_id = ? ORDER BY id DESC LIMIT 1', task)[0];
/** The PR text's question: waiting for the advisor or for the author's answers to it, or open. */
const textQuestion = (e: Env, task: string) => rows<{ id: number; status: string; advice: string | null }>(e, "SELECT id, status, advice FROM questions WHERE task_id = ? AND kind = 'pr-body' AND status IN ('open', 'waiting')", task)[0];
const textAsked = (e: Env, task: string) => rows<{ id: number }>(e, "SELECT id FROM questions WHERE task_id = ? AND kind = 'pr-body' AND status = 'open'", task)[0];
const advisorLaunches = (e: Env, client = 'acme') => rows<{ id: number; status: string }>(e, 'SELECT id, status FROM launches WHERE participant_id = ? ORDER BY id', `advisor-${client}.advisor`);

test("the author writes the PR's text while the advisor reads; the same session then checks that text; its points reach the author, and the developer is asked with the answers; the briefing goes when the task closes", async (t) => {
  const e = setup(t);
  const prof = profiles(e, {
    ask: true, gate: 'brief', settle: 'B1.1 kept: three tries matched the old workspace\nK1.1 kept: the body says it under Changes',
    look: { match: '\\(look K1\\)', do: [
      { write: { file: '{findings-file}', text: '- [left out] The limit changed from five to three. `draft.md:1`' } },
      { cb: ['advisor', 'checked', '{check}', '--file', '{findings-file}'] },
    ] },
  });
  const task = basicInitiative(e, { profileDir: prof });
  fakeAdvisor(e);
  converged(e, task);

  // The question goes to the author, and the answer back to the advisor, each as a handoff of the task.
  await e.tickUntil('the advisor waiting at its gate after the answer', () => agentDid(prof, 'waiting', { role: 'advisor', detail: 'brief' }) > 0);
  const [qn] = rows<{ id: number; section: string | null; text: string; answer: string; answered_by: string }>(e, 'SELECT * FROM advisor_questions');
  assert.equal(qn!.section, null);
  assert.equal(qn!.answer, 'Three tries matched the old workspace.');
  assert.equal(qn!.answered_by, `${task}.author`);
  const hs = rows<{ kind: string; to_participant: string; status: string; prompt: string }>(e, "SELECT * FROM handoffs WHERE kind LIKE 'advisor-%' ORDER BY id");
  assert.deepEqual(hs.map((h) => `${h.kind}>${h.to_participant}:${h.status}`), [`advisor-question>${task}.author:sent`, 'advisor-answer>advisor-acme.advisor:sent']);
  // Their text is advisor.test.ts's (advisorQuestionPrompt, advisorAnswerPrompt).
  // The advisor reads the converged commit in a checkout of its own, with the case Callboard wrote.
  const b0 = briefing(e, task)!;
  assert.equal(b0.status, 'briefing');
  assert.equal(e.git('-C', b0.checkout!, 'rev-parse', 'HEAD'), e.git('rev-parse', 'feat/demo'));
  const caseDir = join(e.home, 'advisors', 'acme', 'cases', task);
  assert.match(String(rows<{ detail: string }>(e, "SELECT detail FROM events WHERE kind = 'launch-requested' AND participant_id = 'advisor-acme.advisor'")[0]!.detail), /requested by Callboard/);
  for (const f of ['case.md', 'diff.patch', 'thread.md']) assert.ok(existsSync(join(caseDir, f)), f);
  // The case says what the developer already knows: here, nothing looked at yet.
  assert.match(readFileSync(join(caseDir, 'case.md'), 'utf8'), /## What the developer already knows\n\n- Their questions on this task: none answered; .*\n- They have not looked at this task since it was added, /);

  // The author is asked for the PR's text meanwhile, and asks for its approval, which waits for the advisor.
  await e.tickUntil("the PR's text asked for", () => textQuestion(e, task) !== undefined);
  assert.equal(briefing(e, task)!.status, 'briefing', 'the advisor still works');
  assert.match(prBody(e, task)!.prompt, /The developer's advisor reads the change while you write/);
  const qid = `Q${textQuestion(e, task)!.id}`;
  const line = () => e.cb('attention').replace(/\n\s+/g, ' ');
  assert.equal(textAsked(e, task), undefined, 'the developer is not asked yet');
  assert.match(line(), /The question to you about the PR's text waits: the advisor is reading the change, for at most \d+ more minutes?; callboard briefing skip demo\.1 brings it to you now\./);

  openGate(prof, 'brief');
  // It drafts in the case's directory, which its launch may write and close removes.
  await e.tickUntil('the draft in the case', () => existsSync(join(caseDir, 'briefing.md')));
  await e.tickUntil("the look at the PR's text", () => rows(e, "SELECT 1 FROM advisor_checks WHERE purpose = 'look' AND status = 'findings'").length === 1);
  assert.equal(briefing(e, task)!.status, 'written');
  // The session that read the change checks the text, in its next turn: no second session.
  assert.equal(rows(e, "SELECT 1 FROM launches WHERE participant_id LIKE 'advisor-acme%' AND participant_id != 'advisor-acme-memory.advisor'").length, 1);
  assert.equal(rows<{ launch_id: number }>(e, "SELECT launch_id FROM advisor_checks WHERE purpose = 'look'")[0]!.launch_id, briefing(e, task)!.launch_id);
  // Both points go to the author's own session, in one prompt, and its answers open the question.
  await e.tickUntil('the question before the developer', () => textAsked(e, task) !== undefined);
  assert.equal(rows(e, "SELECT 1 FROM handoffs WHERE kind = 'advisor-points' AND to_participant = ?", `${task}.author`).length, 1);
  assert.match(line(), /The author answered its 2 points first: 0 fixed, 2 kept, 0 open\./);
  assert.doesNotMatch(line(), /It found 1 thing in the PR's text to look at/, 'the author answered that one too');

  // The briefing is the developer's: show records the first read, and no session may read it.
  const agent = { CALLBOARD_PARTICIPANT: `${task}.author`, CALLBOARD_TASK: task, CALLBOARD_LAUNCH: '1' };
  assert.match(e.cbRaw(agent, 'briefing', 'show', task).out, /briefing show: this is the developer's action/);
  const shown = e.cb('briefing', 'show', task);
  assert.match(shown, new RegExp('^Briefing on demo\\.1 Task of demo, round 1 \\(commit [0-9a-f]{10}\\), written .* by fake-advisor; goes on the PR only if your approval of its text names it\\.\n' +
    'It asked the author 1 question\\.\n' +
    'For the docs: when the task closes, the advisor\'s note is proposed to you as an idea labeled docs: "Explain retry budgets to operators"\\.\n' +
    'To ask about it: callboard advisor consult briefing:demo\\.1 "<question>"\n\n' +
    'Nothing the advisor said is still open: 2 settled\\.\n\n' +
    'The author settled every point of the briefing: they are below\\.\n\n' +
    '2 settled \\(0 fixed, 2 kept\\), 0 open:\n\n' +
    '- B1\\.1 Three tries is too few for demo\\.1: a cold start fails twice\\. `draft\\.md:1`\n  kept: [^\n]+\n' +
    '- K1\\.1 \\[left out\\] The limit changed from five to three\\.[^\n]*\n  kept: '));
  assert.ok(briefing(e, task)!.read_at, 'the read is recorded');
  e.cb('briefing', 'show', task);
  assert.equal(rows<{ reads: number }>(e, 'SELECT reads FROM briefings WHERE task_id = ?', task)[0]!.reads, 2, 'each read counts');
  assert.match(e.cb('advisor', 'briefings', '--workspace', 'acme'), /\ndemo\.1 +1 +\S+ \S+ +1\d +disagrees +2 +- +- +0 +1 +at close/);

  // Memory: the advisor's proposal, written by the workspace's memory-maker and logged with it; the developer cannot write it.
  await e.tickUntil('the memory update', () => rows(e, 'SELECT 1 FROM advisor_memory_log').length === 1);
  assert.match(e.cb('advisor', 'memory', '--workspace', 'acme', '--log'), /What the developer asks first:\n- N1 \[retries\] Asks first how a retry limit was chosen\.\n\nChanges \(1\):\n.*N1 add \(demo\.1\): asks \[retries\] Asks first how a retry limit was chosen\.\n    proposal P1, from fake-advisor's own inference, writing briefing B1 on demo\.1: add asks \[retries\] Asks first how a retry limit was chosen\. Because: the briefing on demo\.1\n?$/);
  assert.deepEqual(rows<{ participant_id: string }>(e, 'SELECT l.participant_id FROM advisor_memory_log m JOIN launches l ON l.id = m.launch_id').map((r) => r.participant_id), ['advisor-acme-memory.advisor'], "the memory-maker's launch wrote it");
  assert.match(e.cbRaw({}, 'advisor', 'remember', '--for', 'P1', '--kind', 'asks', '--topic', 'x', 'z').out, /only a workspace's advisor runs this/);
  // Its work done and none waiting, the memory-maker ends.
  await e.tickUntil('the memory-maker ended', () => rows(e, "SELECT 1 FROM launches WHERE participant_id = 'advisor-acme-memory.advisor' AND status IN ('requested', 'started', 'confirmed')").length === 0);
  assert.match(e.cb('advisor', 'status', '--workspace', 'acme'), new RegExp([
    'Advisor for workspace acme: fake-advisor on fake, up to 3 sessions at once, none kept on standby',
    '  pool: 1 serving, 0 on standby, of 3',
    '  fake-advisor \\(advisor-acme\\.advisor\\): L\\d+ confirmed, idle [^;]*; serving the briefing on demo\\.1; attach: [^\\n]*',
    '  memory-maker: not running; it starts when an advisor proposes a change to the memory',
    '  memory: 1 note, 1 change, read by every session, written by the memory-maker alone \\(callboard advisor memory --workspace acme \\[--log\\]\\)',
  ].join('\n')));

  // Close: the briefing text goes (its record stays), the advisor's session in this task's checkout ends, and the checkout goes.
  const closed = e.cb('close', task, '--force');
  assert.match(closed, /briefing: deleted \(1 briefing\)/);
  // Before it went, its note for the docs became the developer's idea; the idea itself is advisor-depth.test.ts's.
  assert.match(closed, /for the docs: the advisor proposed I1 "Explain retry budgets to operators", labeled docs/);
  assert.match(e.cb('advisor', 'briefings', '--workspace', 'acme'), /demo\.1 +1 +\S+ \S+ +1\d +disagrees +2 +- +- +0 +1 +I1/);
  assert.match(closed, /advisor-acme\.advisor: session ended; it served demo\.1\. A fresh one starts for the next briefing or question/);
  const after = briefing(e, task)!;
  assert.equal(after.text, null);
  assert.ok(after.deleted_at && after.read_at);
  assert.ok(!existsSync(b0.checkout!), 'the checkout is removed');
  assert.ok(!existsSync(caseDir), 'the case is removed, with the draft in it');
  assert.ok(!existsSync(join(e.home, 'advisors', 'acme', `briefing-${task}.md`)), 'no draft is left in the advisor\'s own directory');
  assert.match(e.cbRaw({}, 'briefing', 'show', task).out, /deleted when the task closed/);
  assert.deepEqual(advisorLaunches(e).map((l) => l.status), ['ended']);
});

/** The briefing a launch's session started with: its first prompt, from the fake harness's transcript, or the file that prompt names when the briefing was too long to pass inline. */
function firstPrompt(e: Env, prof: string, launchId: number): string {
  const [l] = rows<{ harness_session: string }>(e, 'SELECT harness_session FROM launches WHERE id = ?', launchId);
  const projects = join(prof, 'projects');
  for (const d of readdirSync(projects)) {
    const f = join(projects, d, `${l!.harness_session}.jsonl`);
    if (!existsSync(f)) continue;
    const prompt = (JSON.parse(readFileSync(f, 'utf8').split('\n')[0]!) as { prompt: string }).prompt;
    const file = /Callboard wrote it to (\S+)\.\n/.exec(prompt)?.[1];
    return file ? readFileSync(file, 'utf8') : prompt;
  }
  throw new Error(`no transcript for L${launchId}`);
}

test('a question waits 15 minutes for the advisor; a disagreement that comes after the approval still reaches the developer: attention lists it until they read it, and close keeps it until then', async (t) => {
  const e = setup(t);
  const prof = profiles(e, { gate: 'brief' });
  const task = basicInitiative(e, { profileDir: prof });
  fakeAdvisor(e);
  // Delivery needs GitHub: the approval goes with no PR to open here.
  e.cb('delivery', 'off', 'demo');
  converged(e, task);
  e.cb('delivery', 'on', 'demo');
  await e.tickUntil("the PR's text asked for, the advisor still at its gate", () => textQuestion(e, task) !== undefined && agentDid(prof, 'waiting', { role: 'advisor', detail: 'brief' }) > 0);
  // The question waits for the advisor 15 minutes, and no longer.
  advance(e, 15 * 60_000);
  await e.tickUntil('the question before the developer', () => textAsked(e, task) !== undefined);
  assert.match(e.cb('answer', `Q${textAsked(e, task)!.id}`, '--approve'), /answered/);
  assert.doesNotMatch(e.cb('attention'), /\[advisor\]/);

  openGate(prof, 'brief');
  await e.tickUntil('the briefing written and its turn over', () => rows(e, "SELECT 1 FROM briefings WHERE status = 'written' AND done_at IS NOT NULL").length === 1);
  const item = () => /\[advisor\][^\n]*\n((?: {3}[^\n]*\n?)*)/.exec(e.cb('attention'))?.[1]?.replace(/\n\s+/g, ' ').trim() ?? '';
  assert.match(item(), /You approved the PR's text before you read this\. → read it: callboard briefing show demo\.1/);

  // Closed unread, it stays, and reading it is what clears it.
  assert.doesNotMatch(e.cb('close', task, '--force'), /briefing: deleted/);
  assert.match(item(), /callboard briefing show demo\.1/);
  assert.match(e.cb('briefing', 'show', task), /## Where I disagree\n- Three tries is too few for demo\.1/);
  assert.equal(item(), '');
});

test('with a pool of one, one advisor serves every briefing of its workspace, each in a fresh session that carries its notes and not the last change', async (t) => {
  const e = setup(t);
  const prof = profiles(e);
  const one = basicInitiative(e, { profileDir: prof });
  e.cb('task', 'add', 'demo', '--repo', e.repo, '--branch', 'feat/two', '--title', 'Second task', '--brief', 'Write the second draft.');
  const two = 'demo.2';
  fakeAdvisor(e);
  e.cb('pref', 'set', '--workspace', 'acme', 'advisor.max-sessions', '1');
  // The second task converges once the memory-maker has written what the first briefing taught, so its session starts with the note.
  converged(e, one);
  await e.tickUntil("the first briefing's note in", () => rows(e, 'SELECT 1 FROM advisor_memory_log').length === 1);
  converged(e, two);
  await e.tickUntil('both PR-body prompts sent and both briefings\' notes in', () => prBody(e, one)?.status === 'sent' && prBody(e, two)?.status === 'sent'
    && rows(e, 'SELECT 1 FROM advisor_memory_log').length === 2);

  // One advisor participant, launched once per briefing: the first session ended for the second briefing.
  assert.deepEqual(rows<{ id: string }>(e, "SELECT id FROM participants WHERE role = 'advisor'").map((p) => p.id), ['advisor-acme.advisor', 'advisor-acme-memory.advisor'], 'one advisor slot, and the memory-maker');
  const launches = advisorLaunches(e);
  assert.equal(launches.length, 2);
  const [first, second] = rows<{ task_id: string; launch_id: number; done_at: string | null }>(e, 'SELECT task_id, launch_id, done_at FROM briefings ORDER BY id');
  assert.deepEqual([first!.launch_id, second!.launch_id], launches.map((l) => l.id));
  assert.ok(first!.done_at, "the first briefing's turn ended before the second started");
  assert.match(String(rows<{ cause: string }>(e, 'SELECT cause FROM launches WHERE id = ?', first!.launch_id)[0]!.cause), new RegExp(`replaced by a fresh session for the briefing on ${second!.task_id.replace('.', '\\.')}`));

  // Context renewed: the second session starts with the notes the first wrote, and only its own task's case.
  const p2 = firstPrompt(e, prof, second!.launch_id);
  assert.match(p2, new RegExp(`You are briefing the developer on Callboard task ${second!.task_id.replace('.', '\\.')} `));
  assert.match(p2, /What the developer asks first:\n- N1 \[retries\] Asks first how a retry limit was chosen\./);
  assert.ok(!p2.includes(`cases/${first!.task_id}`), "the first task's case does not reach the second session");
  assert.match(firstPrompt(e, prof, first!.launch_id), /No notes yet: this is the first time you advise for this workspace\./);
  // Every memory change is logged with what prompted it.
  assert.deepEqual(rows<{ task_id: string; prompted_by: string }>(e, 'SELECT task_id, prompted_by FROM advisor_memory_log ORDER BY id').map((r) => `${r.task_id}: ${r.prompted_by}`),
    [first!, second!].map((b) => `${b.task_id}: the briefing on ${b.task_id}`));
});

test("turning the advisor off, or a workspace that cannot run one, skips the briefing; and each workspace's advisor keeps to its own lane", async (t) => {
  const e = setup(t);
  const prof = profiles(e);
  // acme's advisor is off for initiative demo; beta has no profile for the advisor's default harness, codex.
  const task = basicInitiative(e, { profileDir: prof });
  fakeAdvisor(e);
  e.cb('pref', 'set', '--initiative', 'demo', 'advisor', 'off');
  e.cb('workspace', 'set', 'beta', '--fake', prof);
  e.cb('initiative', 'add', 'other', '--workspace', 'beta', '--name', 'Other', '--repo', e.repo);
  e.cb('task', 'add', 'other', '--repo', e.repo, '--branch', 'feat/other', '--title', 'Other task', '--brief', 'Write the other draft.');
  for (const t2 of [task, 'other.1']) converged(e, t2);
  await e.tickUntil('both PR-body prompts sent', () => prBody(e, task)?.status === 'sent' && prBody(e, 'other.1')?.status === 'sent');
  assert.doesNotMatch(prBody(e, task)!.prompt, /advisor/, 'no advisor to expect a question from');
  assert.deepEqual(rows<{ status: string }>(e, 'SELECT status FROM briefings ORDER BY task_id').map((b) => b.status), ['off', 'failed']);
  assert.equal(rows(e, "SELECT 1 FROM participants WHERE role = 'advisor'").length, 0, 'no advisor was started');
  assert.match(e.cb('attention'), /advisor cannot start: workspace beta has no codex profile binding/);

  // acme's advisor, started by hand between briefings: it reads and writes only its own workspace's notes.
  assert.match(e.cb('advisor', 'restart', '--workspace', 'acme'), /advisor-acme\.advisor: started .*\(on standby, with its notes only; no briefing is in progress\)/);
  const adv = { CALLBOARD_PARTICIPANT: 'advisor-acme.advisor', CALLBOARD_TASK: 'advisor-acme', CALLBOARD_LAUNCH: String(advisorLaunches(e)[0]!.id) };
  assert.match(e.cbRaw(adv, 'advisor', 'memory', '--workspace', 'beta').out, /you can read only your own workspace's work \(workspace acme\)/);
  assert.match(e.cbRaw(adv, 'advisor', 'ask', '--task', 'other.1', 'Why?').out, /advisor ask: you advise workspace acme; other\.1 is not one of its tasks/);
  assert.match(e.cbRaw(adv, 'ask', '--task', 'advisor-acme', 'Anything?').out, /ask: the advisor sends no task signals/);
  // It proposes; only the memory-maker writes.
  assert.match(e.cbRaw(adv, 'advisor', 'remember', '--for', 'P1', '--kind', 'project', '--topic', 'lanes', 'Each workspace is a lane of its own.').out, /only the memory-maker writes the memory; propose the change instead: callboard advisor propose/);
  assert.match(e.cbRaw(adv, 'advisor', 'propose', '--kind', 'project', '--topic', 'lanes', '--because', 'the developer said so', '--developer', 'each workspace is its own lane', 'Each workspace is a lane of its own.').out, /proposed: a new note/);
  // An author is not an advisor, and answers only for its own task.
  const author = { CALLBOARD_PARTICIPANT: 'other.1.author', CALLBOARD_TASK: 'other.1', CALLBOARD_LAUNCH: '1' };
  assert.match(e.cbRaw(author, 'advisor', 'propose', '--kind', 'project', '--topic', 'x', '--because', 'y', 'z').out, /only a workspace's advisor sends this/);
  assert.match(e.cbRaw(author, 'advisor', 'answer', '--task', task, '--question', 'A1', 'no').out, /a session sends signals only for its own task, other\.1/);
  // A signal that never went through the command's check (a session that cannot read the database) is refused when Callboard reads it.
  const home = process.env['CALLBOARD_HOME'];
  process.env['CALLBOARD_HOME'] = e.home;
  try {
    writeSpool('advisor-propose', { participant: 'advisor-acme.advisor', note_kind: 'project', topic: 'beta', text: 'Beta ships weekly.', because: 'its briefing', task: 'other.1', at: new Date().toISOString() });
  } finally {
    if (home === undefined) delete process.env['CALLBOARD_HOME'];
    else process.env['CALLBOARD_HOME'] = home;
  }
  // acme's memory-maker writes the proposal, the developer's own words; beta's memory gets nothing.
  await e.tickUntil('the memory update', () => rows(e, 'SELECT 1 FROM advisor_memory_log').length === 1);
  assert.match(String(rows<{ reason: string }>(e, "SELECT reason FROM rejected_signals WHERE spool_name NOT LIKE 'lane%'")[0]?.reason), /advisor propose: other\.1 is not a task of workspace acme/);
  assert.match(e.cb('advisor', 'memory', '--workspace', 'acme'), /The project:\n- N1 \[lanes\] Each workspace is a lane of its own\. \(the developer's own words\)\n?$/);
  assert.match(e.cb('advisor', 'memory', '--workspace', 'beta'), /No notes yet/);
  assert.match(e.cb('advisor', 'status', '--workspace', 'beta'), /Advisor for workspace beta: codex-advisor on codex, up to 3 sessions at once, 2 kept on standby\n  cannot start: workspace beta has no codex profile binding/);
});

test('one briefing for a PR: a convergence after the approval is pushed with none, and so is the journal close Callboard checks itself; the developer can ask for one', async (t) => {
  const e = setup(t);
  const gh = fakeGh(e);
  const prof = profiles(e);
  // The developer approves the first body and Callboard opens PR #7. Told the PR is open, the author first
  // submits a code fix, and told again once that converges, closes the journal entry, which needs no round.
  const entry = 'docs/journal/2026-12-01-demo.md';
  writeFileSync(join(prof, 'author.script.json'), JSON.stringify([
    { match: 'draft the PR body', do: [{ askAsPrompted: true }] },
    KEEPS_POINTS,
    { match: 'answered your PR-body question', do: [{ say: 'nothing to do' }] },
    { match: 'is open: Callboard pushed', do: [{ commit: { file: 'draft.md', text: 'draft v2\n', message: 'Fix the draft' } }, { submit: { inputs: [] } }] },
    { match: 'is open: Callboard pushed', do: [{ commit: { file: entry, text: '---\nstatus: shipped\nprs: [7]\n---\n# Demo\n', message: 'Close the journal entry: PR #7' } }, { submit: { inputs: [] } }] },
  ]));
  // Review prompts only: the launch's own text ("Do not start reviewing yet") must not set off a convergence.
  writeFileSync(join(prof, 'reviewer.script.json'), JSON.stringify([1, 2, 3, 4, 5, 6].map(() => ({ match: 'Review request|answered in round|submitted a revision of|has verdict converged for commit', do: [{ checkout: '' }, { note: { role: 'reviewer', verdict: 'converged', body: 'Nothing actionable.' } }] }))));
  const task = basicInitiative(e, { profileDir: prof });
  e.cb('config', 'set', 'pr-poll', '0');
  fakeAdvisor(e);
  // The first convergence seeded; both sessions run from there, for the changes after the PR opens.
  converged(e, task, [{ file: entry, text: '---\nstatus: open\n---\n# Demo\n', message: 'Draft' }]).start('reviewer');
  const first = e.git('rev-parse', 'feat/demo');

  // The question on the first convergence's commit, by its ID: a round signed on another commit (as a reviewer that
  // answers its own launch text once did, on the bare base) raises another question first, and Q1 is not this one.
  const [body] = await e.tickUntil('the PR-body question on the first convergence', () => {
    const open = rows<{ id: number }>(e, "SELECT id FROM questions WHERE task_id = ? AND kind = 'pr-body' AND status = 'open' AND commit_sha = ?", task, first);
    return open.length === 1 ? open : null;
  });
  // The first convergence is the review of the author's submission, not a round signed before it.
  const firstSubmitted = rows<{ commit_sha: string; rounds_before: number }>(e, 'SELECT commit_sha, rounds_before FROM submissions WHERE task_id = ? ORDER BY id LIMIT 1', task)[0]!;
  assert.equal(firstSubmitted.rounds_before, 0, 'no round was signed before the first submission');
  assert.equal(firstSubmitted.commit_sha, first);
  assert.equal(rows<{ commit_sha: string }>(e, "SELECT commit_sha FROM rounds WHERE task_id = ? AND verdict = 'converged' ORDER BY n LIMIT 1", task)[0]!.commit_sha, first);
  assert.deepEqual(rows(e, "SELECT id FROM questions WHERE task_id = ? AND kind = 'no-pr'", task), [], 'no round converged on a branch with nothing beyond its base');
  e.cb('answer', `Q${body!.id}`, 'open it');
  const all = () => rows<{ round: number; status: string; commit_sha: string }>(e, 'SELECT round, status, commit_sha FROM briefings ORDER BY round');
  const pushed = () => rows<{ commit_sha: string }>(e, "SELECT commit_sha FROM publishes WHERE step = 'push' AND status = 'done' ORDER BY id").map((r) => r.commit_sha);
  const head = () => e.git('rev-parse', 'feat/demo');
  const journalOnly = (c: string) => e.git('diff-tree', '--no-commit-id', '--name-only', '-r', c) === entry;
  await e.tickUntil('the fix and the journal close made, and the head pushed', () => e.git('rev-list', '--count', 'main..feat/demo') === '3'
    && pushed().at(-1) === head() && all()[0]?.status === 'written');
  for (let i = 0; i < 2; i++) e.cb('tick');
  assert.ok(gh.calls().some((c) => c.startsWith('pr create')), 'Callboard opened the PR');
  // The first convergence is briefed. The fix that converged after the approval is pushed with no briefing, and so is the journal's
  // close, which keeps the convergence before it and has no round.
  assert.deepEqual(all().map((b) => [b.round, b.status, b.commit_sha]), [[1, 'written', first]]);
  assert.equal(pushed().length, 3);
  assert.ok(journalOnly(head()), 'the head is the close');
  assert.equal(rows(e, "SELECT 1 FROM rounds WHERE task_id = ? AND verdict = 'converged'", task).length, 2, 'the close has no round');
  // Asked for, the change made after the PR opened is briefed, in a fresh session.
  e.cb('briefing', 'ask', task);
  await e.tickUntil('the briefing asked for', () => all().length === 2 && all()[1]!.status === 'written');
  assert.match(e.cb('briefing', 'show', task), new RegExp(`^Briefing on demo\\.1 Task of demo, round ${all()[1]!.round} `));
  assert.equal(advisorLaunches(e).length, 2);
});
