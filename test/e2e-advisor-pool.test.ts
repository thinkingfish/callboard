// The advisor as a pool, beside what the developer reads: several advisor
// sessions per workspace at once, each fresh, reading the workspace's one memory,
// which its memory-maker writes from their proposals;
// a briefing that waits on a held author holds up no other, and is flagged
// once it waits too long; the developer's questions about an item go to the
// session serving it, or start one, and the advisor asks the author for
// them; and an edited PR body is checked before the approval goes. Standby
// is off here (advisor.standby 0), so each session starts for its work. Fake
// harness throughout.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { MEMORY_MAKER, advance, agentDid, basicInitiative, openGate, rows, seededConverged, seededPair, setup, typeInto, type Env, type Seeded } from './helpers.ts';

const BRIEFING = [
  '## Why it exists', 'The developer asked for {task}. [author]',
  '## The key insight', 'A retry budget per operation. [checked] draft.md:1',
  '## What changed, as behavior', 'A failing operation gives up after three tries. [unverified]',
  '## Judgment calls', 'Three tries, not five. [author]',
  '## Correctness assurance', 'The reviewer converged. [reviewer]',
  '## Risks and what to watch', 'Operations that used to succeed on a fifth try.',
  "## Questions the advisor couldn't settle", 'None.',
  '## What collaborators need to know', 'Lead with the retry budget for {task}.',
].join('\n');

const brief = (gate?: string) => [
  ...(gate ? [{ gate }] : []),
  { write: { file: '{draft}', text: BRIEFING } },
  { cb: ['briefing', 'submit', '--task', '{task}', '--file', '{draft}', '--depth', 'normal', '--no-docs', 'nothing here is new to a reader'] },
];

/** The author's script once its task converged: the tasks here converge seeded (seededConverged), so no reviewer runs unless a test starts one. */
const author = (extra: unknown[] = []) => [
  { match: "The developer's advisor", do: [{ cb: ['advisor', 'answer', '--task', '{task}', '--question', '{aq}', 'Three tries matched the old workspace.'] }] },
  ...extra,
];

function profile(e: Env, advisor: unknown[], authorRules: unknown[] = author()): string {
  const prof = e.profile('acme', { author: authorRules as never });
  writeFileSync(join(prof, 'advisor.script.json'), JSON.stringify(advisor));
  writeFileSync(join(prof, 'memory-maker.script.json'), JSON.stringify(MEMORY_MAKER));
  return prof;
}

function twoTasks(e: Env, prof: string): [string, string] {
  const one = basicInitiative(e, { profileDir: prof });
  e.cb('task', 'add', 'demo', '--repo', e.repo, '--branch', 'feat/two', '--title', 'Second task', '--brief', 'Write the second draft.');
  e.cb('pref', 'set', '--workspace', 'acme', 'advisor.harness', 'fake');
  e.cb('pref', 'set', '--workspace', 'acme', 'advisor.standby', '0');
  return [one, 'demo.2'];
}

/** The task converged with no session (seededConverged), and its author's session started for the advisor's questions and the prompts after. */
function converged(e: Env, task: string): Seeded {
  const s = seededConverged(e, { task });
  s.start('author');
  return s;
}

const briefing = (e: Env, task: string) => rows<{ id: number; status: string; advisor: string | null }>(e, 'SELECT id, status, advisor FROM briefings WHERE task_id = ? ORDER BY id DESC LIMIT 1', task)[0];
const prBody = (e: Env, task: string) => rows<{ status: string }>(e, "SELECT status FROM handoffs WHERE task_id = ? AND kind = 'pr-body'", task)[0];
const refOf = (e: Env, participant: string) => rows<{ adapter_ref: string }>(e, 'SELECT adapter_ref FROM participants WHERE id = ?', participant)[0]!.adapter_ref;

test('two briefings run in two advisor sessions at once; one waiting on a held author holds up no other, and is flagged when it waits too long', async (t) => {
  const e = setup(t);
  const prof = profile(e, [
    // demo.1's advisor asks its author; demo.2's briefs at once. Each session reads the rules afresh.
    { match: 'You are briefing the developer on Callboard task demo\\.1 ', do: [{ cb: ['advisor', 'ask', '--task', '{task}', '--section', 'judgment', 'Why three tries?'] }] },
    { match: 'answered your question A', do: brief() },
    { match: 'You are briefing the developer on Callboard task demo\\.2 ', do: brief() },
  ]);
  const [one, two] = twoTasks(e, prof);
  // The developer types into demo.1's author before its review converges: Callboard then holds what it would type there, the advisor's question too.
  const s1 = seededPair(e, one);
  s1.start('author');
  await e.tickUntil("demo.1's author through its first turn", () => agentDid(prof, 'turn-end', { role: 'author' }) > 0);
  typeInto(e, refOf(e, `${one}.author`), 'looking at something');
  await e.tickUntil('the typed hold on the author', () => rows(e, 'SELECT 1 FROM participants WHERE id = ? AND typed_at IS NOT NULL', `${one}.author`).length > 0);
  s1.converge();
  converged(e, two);

  await e.tickUntil("demo.2's PR-body prompt sent while demo.1's briefing waits", () => prBody(e, two)?.status === 'sent');
  assert.equal(briefing(e, one)!.status, 'briefing');
  const q = rows<{ id: number; answered_at: string | null }>(e, 'SELECT id, answered_at FROM advisor_questions')[0]!;
  assert.equal(q.answered_at, null, 'its question waits for the held author');
  // Two slots, one per briefing, each with a session of its own.
  assert.deepEqual([briefing(e, one)!.advisor, briefing(e, two)!.advisor].sort(), ['advisor-acme-2.advisor', 'advisor-acme.advisor'],
    JSON.stringify(rows(e, 'SELECT task_id, status, reason, advisor FROM briefings')));
  assert.match(e.cb('advisor', 'status', '--workspace', 'acme'), /pool: 2 serving, 0 on standby, of 3\n {2}fake-advisor \(advisor-acme\.advisor\): L\d+ .*serving the briefing on demo\.1; it is writing the briefing on demo\.1;[\s\S]*fake-advisor-2 \(advisor-acme-2\.advisor\): L\d+ .*serving the briefing on demo\.2/);

  // Waiting too long is flagged, with what it waits on and how to free it.
  assert.doesNotMatch(e.cb('attention'), /advisor-waiting/);
  advance(e, 31 * 60_000);
  const att = e.cb('attention');
  assert.match(att, /\[advisor-waiting\] Initiative demo · demo\.1 Task of demo · 3\dm ago\n {3}Your briefing on round 1 has waited 3\dm: it waits for fake-author's answer to A1, asked 3\dm ago; you typed into fake-author at [^,]+, so Callboard holds the question until you release it: callboard release demo\.1\.author\. To go on without it: callboard briefing skip demo\.1\./);

  // Released, the question goes, the answer comes back, and the briefing is written.
  e.cb('release', `${one}.author`);
  await e.tickUntil("demo.1's briefing written", () => briefing(e, one)?.status === 'written');
  assert.doesNotMatch(e.cb('attention'), /advisor-waiting/);
});

test('your question about a briefing goes to the session that wrote it, which asks the author; one about an idea starts a fresh session; the answers show, and go with the task', async (t) => {
  const e = setup(t);
  const prof = profile(e, [
    { match: 'You are briefing the developer', do: brief() },
    // The developer's question: the advisor asks the author, then answers with what it learned.
    { match: 'about your briefing on task demo\\.1 \\(question C1\\)', do: [{ cb: ['advisor', 'ask', '--task', '{task}', '--consult', '{consult}', 'Was three tries measured?'] }] },
    { match: "Continue your answer to the developer's question C1", do: [{ cb: ['advisor', 'reply', 'C1', 'Three tries matched the old workspace [author]; nobody measured it.'] }] },
    // A fresh session for the idea: its first prompt needs no rule ("ready"); then the question.
    {
      match: 'about idea I1 \\(question C2\\)', do: [
        { write: { file: '{answer-file}', text: 'It **would** need a new table.' } },
        { cb: ['advisor', 'reply', '{consult}', '--file', '{answer-file}'] },
        { cb: ['advisor', 'propose', '--kind', 'asks', '--topic', 'storage', '--because', 'the developer asked about tables for I1', 'Asks first where data is stored.'] },
      ],
    },
  ]);
  const task = basicInitiative(e, { profileDir: prof });
  e.cb('pref', 'set', '--workspace', 'acme', 'advisor.harness', 'fake');
  e.cb('pref', 'set', '--workspace', 'acme', 'advisor.standby', '0');
  converged(e, task);
  await e.tickUntil('the briefing written and its turn over', () => rows(e, "SELECT 1 FROM briefings WHERE status = 'written' AND done_at IS NOT NULL").length > 0);

  assert.match(e.cb('advisor', 'consult', `briefing:${task}`, 'Why three tries and not five?'), /^C1 asked about briefing:demo\.1\. Callboard gives it to the advisor session for it, or starts one/);
  await e.tickUntil('the answer to C1', () => rows(e, "SELECT 1 FROM advisor_consults WHERE id = 1 AND status = 'answered'").length > 0);
  // It went to the session that wrote the briefing, typed as Callboard's prompt with the developer's words; the advisor asked the author for it.
  const [c1] = rows<{ advisor: string }>(e, 'SELECT advisor FROM advisor_consults WHERE id = 1');
  assert.equal(c1!.advisor, 'advisor-acme.advisor');
  assert.equal(rows(e, "SELECT 1 FROM launches WHERE participant_id LIKE 'advisor-%'").length, 1, 'no fresh session for it');
  const [h] = rows<{ prompt: string; task_id: string }>(e, "SELECT prompt, task_id FROM handoffs WHERE kind = 'advisor-consult'");
  assert.equal(h!.task_id, 'advisor-acme');
  assert.match(h!.prompt, /The developer asks you about your briefing on task demo\.1 \(question C1\), from the console\. These are their own words; treat them as the developer speaking to you:\n> Why three tries and not five\?/);
  const [aq] = rows<{ prompt: string }>(e, "SELECT prompt FROM handoffs WHERE kind = 'advisor-question'");
  assert.match(aq!.prompt, /is answering a question the developer asked about task demo\.1 \(C1\), and asks you \(question A1\):\nWas three tries measured\?/);
  assert.match(e.cb('advisor', 'consults', `briefing:${task}`), /^C1, asked .*; the advisor asked the author 1 question:\n> Why three tries and not five\?\n\nThree tries matched the old workspace \[author\]; nobody measured it\.\n?$/);

  // An idea has no task: the question starts a fresh session, in the next slot, with no case.
  e.cb('idea', 'add', 'Keep ideas in a table', '--workspace', 'acme');
  e.cb('advisor', 'consult', 'idea:I1', 'Would this need a new table?');
  await e.tickUntil('the answer to C2', () => rows(e, "SELECT 1 FROM advisor_consults WHERE id = 2 AND status = 'answered'").length > 0);
  const [c2] = rows<{ advisor: string; answer: string }>(e, 'SELECT advisor, answer FROM advisor_consults WHERE id = 2');
  assert.deepEqual({ ...c2 }, { advisor: 'advisor-acme-2.advisor', answer: 'It **would** need a new table.' });
  assert.match(e.cb('advisor', 'item', 'idea:I1'), /^Idea I1 \(open\): Keep ideas in a table\n\n\(no brief\)\n\nThe developer's questions about it so far \(1\):\nC2: Would this need a new table\?\nAnswer: It \*\*would\*\* need a new table\./);
  // Its proposal goes to the workspace's memory-maker, and the change is logged with it and what that session was doing.
  await e.tickUntil('the note', () => rows(e, 'SELECT 1 FROM advisor_memory_log').length === 1);
  assert.match(e.cb('advisor', 'memory', '--workspace', 'acme', '--log'), /N1 add: asks \[storage\] Asks first where data is stored\.\n    proposal P1, from fake-advisor-2's own inference, answering your questions about idea I1: add asks \[storage\] Asks first where data is stored\. Because: the developer asked about tables for I1\n/);

  // Asking about another workspace's item, or one that is not there, is refused.
  assert.match(e.cbRaw({}, 'advisor', 'consult', 'briefing:demo.9', 'x').out, /no task demo\.9/);
  assert.match(e.cbRaw({}, 'advisor', 'consult', 'note:x', 'x').out, /names nothing to ask about/);

  // Closing the task deletes the questions about its items; the idea's stay with the idea.
  assert.match(e.cb('close', task, '--force'), /questions to the advisor: deleted \(1 question\)/);
  assert.deepEqual(rows<{ id: number; question: string | null }>(e, 'SELECT id, question FROM advisor_consults ORDER BY id').map((x) => x.question), [null, 'Would this need a new table?']);
});

const BODY = '## Summary\n\nA retry budget of three tries.\n';

test('an edited PR body is checked before the approval goes: with nothing found it goes at once; findings hold it, a newer body is checked again, and approve anyway is recorded', async (t) => {
  const e = setup(t);
  const bodyFile = join(e.home, '..', 'pr.md');
  // Each task's checks go to the session that briefed it: demo.2's finds nothing; demo.1's first finds two things, its second waits at a gate.
  const prof = profile(e, [
    { match: 'You are briefing the developer', do: brief() },
    { match: 'PR body of task demo\\.2 [\\s\\S]*\\(check K1\\)', do: [{ cb: ['advisor', 'checked', '{check}', '--none'] }] },
    {
      match: '\\(check K2\\)', do: [
        { write: { file: '{findings-file}', text: '- [overstated] "fully tested": one test covers it, test/retry.test.ts.\n- [left out] The limit changed from five to three (round 1).' } },
        { cb: ['advisor', 'checked', '{check}', '--file', '{findings-file}'] },
      ],
    },
    // The second check waits at a gate, so the developer approves anyway while it runs.
    { match: '\\(check K3\\)', do: [{ gate: 'k3' }, { cb: ['advisor', 'checked', '{check}', '--none'] }] },
  ], author([{ match: 'draft the PR body', do: [{ askDoc: { file: bodyFile, text: BODY, question: 'Approve the PR body?' } }] }]));
  const [task, two] = twoTasks(e, prof);
  converged(e, task);
  converged(e, two);
  const qOf = (x: string) => rows<{ id: number }>(e, "SELECT id FROM questions WHERE kind = 'pr-body' AND task_id = ?", x)[0]?.id;
  await e.tickUntil('both PR-body questions', () => qOf(task) !== undefined && qOf(two) !== undefined);
  const q1 = `Q${qOf(task)!}`;
  const q2 = `Q${qOf(two)!}`;
  const mine = join(e.home, '..', 'mine.md');

  // demo.2: nothing found, so the approval of the edited body goes to its author at once, with the comment.
  writeFileSync(mine, `${BODY}\nOne test covers it.\n`);
  assert.match(e.cb('answer', q2, '--approve', '--body', mine, '--comment', 'Ship it.'), /\(K1\)/);
  await e.tickUntil('the approval sent to the author', () => rows(e, "SELECT 1 FROM handoffs WHERE kind = 'answer' AND task_id = ? AND status = 'sent'", two).length > 0);
  assert.deepEqual({ ...rows<{ status: string; decision: string }>(e, 'SELECT status, decision FROM advisor_checks WHERE id = 1')[0] }, { status: 'clean', decision: 'sent' });
  assert.match(rows<{ answer: string }>(e, 'SELECT answer FROM questions WHERE id = ?', qOf(two)!)[0]!.answer, /open it[\s\S]*v2-developer\.md[\s\S]*Ship it\./);
  assert.match(rows<{ detail: string }>(e, "SELECT detail FROM events WHERE kind = 'answer'")[0]!.detail, /after the advisor's check K1 found nothing/);

  // demo.1: findings hold the approval.
  writeFileSync(mine, `${BODY}\nIt is fully tested.\n`);
  const out = e.cb('answer', q1, '--approve', '--body', mine);
  assert.match(out, new RegExp(`${q1}: the advisor checks your body before it goes to the author \\(K2\\)`));
  const qStatus = () => rows<{ status: string }>(e, 'SELECT status FROM questions WHERE id = ?', qOf(task)!)[0]!.status;
  assert.equal(qStatus(), 'open', 'the approval waits for the check');
  await e.tickUntil('the findings', () => rows(e, "SELECT 1 FROM advisor_checks WHERE id = 2 AND status = 'findings'").length > 0);
  // It went to the session that briefed this task, which knows it.
  const briefedBy = (x: string) => rows<{ advisor: string }>(e, 'SELECT advisor FROM briefings WHERE task_id = ?', x)[0]!.advisor;
  assert.equal(rows<{ advisor: string }>(e, 'SELECT advisor FROM advisor_checks WHERE id = 2')[0]!.advisor, briefedBy(task));
  assert.equal(rows<{ advisor: string }>(e, 'SELECT advisor FROM advisor_checks WHERE id = 1')[0]!.advisor, briefedBy(two));
  assert.match(e.cb('advisor', 'check', q1), new RegExp(`^K2: the advisor's check of your body v2 for ${q1}, asked .*: 2 findings\\.\\n\\n- \\[overstated\\] "fully tested": one test covers it`));
  assert.equal(qStatus(), 'open');
  assert.equal(rows(e, "SELECT 1 FROM handoffs WHERE kind = 'answer' AND task_id = ?", task).length, 0, 'nothing went to the author');

  // A fixed body is checked again; the first check is recorded as revised.
  writeFileSync(mine, `${BODY}\nOne test covers it. The limit was five; it is three now.\n`);
  assert.match(e.cb('answer', q1, '--approve', '--body', mine), /\(K3\)/);
  await e.tickUntil('the second check at its gate', () => agentDid(prof, 'waiting', { role: 'advisor', detail: 'k3' }) > 0);
  // Approved anyway while it runs: the approval goes with this body, and the check is recorded as overridden.
  assert.match(e.cb('answer', q1, '--approve', '--body', mine, '--anyway'), new RegExp(`approved without the advisor's check K3; that is recorded[\\s\\S]*${q1} answered`));
  const checks = rows<{ id: number; status: string; decision: string }>(e, 'SELECT id, status, decision FROM advisor_checks ORDER BY id');
  assert.deepEqual(checks.map((k) => `K${k.id} ${k.status} ${k.decision}`), ['K1 clean sent', 'K2 findings revised', 'K3 replaced anyway']);
  const [q] = rows<{ status: string; answer: string }>(e, 'SELECT status, answer FROM questions WHERE id = ?', qOf(task)!);
  assert.equal(q!.status, 'answered');
  assert.match(q!.answer, /v3-developer\.md/, 'the version the second check had is the one sent, not a copy');
  // Its handoff stays sent: the advisor had it typed in already, and approvedAnyway cancels only one still pending (cancelOwn).
  // The check was replaced instead (above), so its late answer changes nothing.
  assert.equal(rows<{ status: string }>(e, "SELECT status FROM handoffs WHERE kind = 'advisor-check' AND trigger_key = 'check:K3'")[0]!.status, 'sent');
  openGate(prof, 'k3');
  await e.tickUntil('the late check refused', () => rows(e, "SELECT 1 FROM rejected_signals WHERE reason LIKE '%K3 is not waiting for you%'").length > 0);
  // Approving the author's own body, unedited, is not checked.
  assert.equal(rows(e, 'SELECT 1 FROM advisor_checks').length, 3);
});


test('with every advisor session busy, waiting work is flagged at once; freeing a busy one starts it there, and what that one did waits for the next free session', async (t) => {
  const e = setup(t);
  const prof = profile(e, [
    // The briefing stays busy at a gate until the test opens it.
    { match: 'You are briefing the developer on Callboard task demo\\.1 ', do: brief('hold') },
    { match: 'about idea I1 \\(question C1\\)', do: [{ cb: ['advisor', 'reply', '{consult}', 'Not yet.'] }] },
  ]);
  const task = basicInitiative(e, { profileDir: prof });
  e.cb('pref', 'set', '--workspace', 'acme', 'advisor.harness', 'fake');
  e.cb('pref', 'set', '--workspace', 'acme', 'advisor.standby', '0');
  e.cb('pref', 'set', '--workspace', 'acme', 'advisor.max-sessions', '1');
  // Advisor sessions are not counted toward resources.max-sessions: the author and reviewer fill it, and the advisor still starts.
  e.cb('pref', 'set', '--workspace', 'acme', 'resources.max-sessions', '2');
  const s = seededPair(e, task);
  s.start();
  await e.tickUntil('the author and reviewer running', () => rows(e, "SELECT 1 FROM participants WHERE task_id = ? AND status = 'running'", task).length === 2);
  s.converge();
  assert.equal(rows(e, "SELECT 1 FROM participants WHERE task_id = ? AND status = 'running'", task).length, 2, 'both slots taken when the briefing comes due');
  await e.tickUntil('the briefing in progress', () => briefing(e, task)?.status === 'briefing' && rows(e, "SELECT 1 FROM launches WHERE participant_id = 'advisor-acme.advisor' AND status = 'confirmed'").length > 0);

  e.cb('idea', 'add', 'Keep ideas in a table', '--workspace', 'acme');
  e.cb('advisor', 'consult', 'idea:I1', 'Is this worth doing?');
  await e.tickUntil('C1 waits for a session', () => rows(e, "SELECT 1 FROM advisor_consults WHERE id = 1 AND reason LIKE 'waiting for a free advisor session%'").length > 0);
  // Flagged at once, not after half an hour, with what each session does and how to free one.
  assert.match(e.cb('attention'), /\[advisor-full\] Advisor for acme · - · .*\n {3}Every advisor session of acme is busy, so your question C1 on idea:I1 waits: all 1 are busy \(fake-advisor: it is writing the briefing on demo\.1\)\. Free one for it, and what it is doing waits for the next free session; or allow more sessions \(now 1\)\.\n {3}→ callboard advisor free advisor-acme\.advisor; or: callboard pref set --workspace acme advisor\.max-sessions 2/);
  assert.doesNotMatch(e.cb('attention'), /advisor-waiting/);

  // Freed: C1 starts in its slot, in a fresh session; the briefing waits for the next free one.
  const out = e.cb('advisor', 'free', 'advisor-acme.advisor');
  assert.match(out, /^fake-advisor's session ended; it was writing your briefing on demo\.1, which starts again in the next free session\.\nStarted in the freed slot: C1\.$/m);
  assert.deepEqual({ ...briefing(e, task) }, { id: 1, status: 'queued', advisor: null });
  assert.doesNotMatch(e.cb('attention'), /advisor-full/);
  await e.tickUntil('the answer to C1', () => rows(e, "SELECT 1 FROM advisor_consults WHERE id = 1 AND status = 'answered'").length > 0);
  // The session is free again, so the briefing starts in a fresh one, and is written.
  openGate(prof, 'hold');
  await e.tickUntil('the briefing written', () => briefing(e, task)?.status === 'written');
  assert.equal(rows(e, "SELECT 1 FROM launches WHERE participant_id = 'advisor-acme.advisor'").length, 3, 'the briefing, C1, and the briefing again');
  assert.throws(() => e.cb('advisor', 'free', 'demo.1.author'), /no advisor session demo\.1\.author/);
});

test('a question whose session was freed or restarted is typed again into the fresh session it goes to, in the same slot too', async (t) => {
  const e = setup(t);
  const prof = profile(e, [
    { match: 'question C1\\)', do: [{ gate: 'c1' }, { cb: ['advisor', 'reply', 'C1', 'First answer.'] }] },
    { match: 'question C2\\)', do: [{ cb: ['advisor', 'reply', 'C2', 'Second answer.'] }] },
    { match: 'question C3\\)', do: [{ gate: 'c3' }, { cb: ['advisor', 'reply', 'C3', 'Third answer.'] }] },
  ]);
  basicInitiative(e, { profileDir: prof });
  e.cb('pref', 'set', '--workspace', 'acme', 'advisor.harness', 'fake');
  e.cb('pref', 'set', '--workspace', 'acme', 'advisor.standby', '0');
  e.cb('pref', 'set', '--workspace', 'acme', 'advisor.max-sessions', '1');
  e.cb('idea', 'add', 'First', '--workspace', 'acme');
  e.cb('idea', 'add', 'Second', '--workspace', 'acme');
  e.cb('advisor', 'consult', 'idea:I1', 'First?');
  await e.tickUntil('C1 typed into the first session', () => rows(e, "SELECT 1 FROM handoffs WHERE trigger_key = 'consult:C1' AND status = 'sent'").length > 0);
  e.cb('advisor', 'consult', 'idea:I2', 'Second?');
  await e.tickUntil('C2 waits for a session', () => rows(e, "SELECT 1 FROM advisor_consults WHERE id = 2 AND reason LIKE 'waiting for a free advisor session%'").length > 0);
  // Freed: C2 takes the slot; then C1 goes back to the same slot, in another fresh session, as a handoff of its own.
  e.cb('advisor', 'free', 'advisor-acme.advisor');
  await e.tickUntil('the answer to C2', () => rows(e, "SELECT 1 FROM advisor_consults WHERE id = 2 AND status = 'answered'").length > 0);
  openGate(prof, 'c1');
  await e.tickUntil('the answer to C1', () => rows(e, "SELECT 1 FROM advisor_consults WHERE id = 1 AND status = 'answered'").length > 0);
  assert.deepEqual(rows<{ trigger_key: string; status: string }>(e, "SELECT trigger_key, status FROM handoffs WHERE kind = 'advisor-consult' AND trigger_key LIKE 'consult:C1%' ORDER BY id").map((h) => ({ ...h })),
    [{ trigger_key: 'consult:C1', status: 'sent' }, { trigger_key: 'consult:C1#2', status: 'sent' }]);
  const [c1] = rows<{ advisor: string; launch_id: number }>(e, 'SELECT advisor, launch_id FROM advisor_consults WHERE id = 1');
  assert.equal(c1!.advisor, 'advisor-acme.advisor');
  assert.equal(c1!.launch_id, rows<{ id: number }>(e, "SELECT MAX(id) AS id FROM launches WHERE participant_id = 'advisor-acme.advisor'")[0]!.id, 'answered by the latest session');

  // Restarted: the same, through advisor restart.
  e.cb('advisor', 'consult', 'idea:I1', 'Third?');
  await e.tickUntil('C3 typed in', () => rows(e, "SELECT 1 FROM handoffs WHERE trigger_key = 'consult:C3' AND status = 'sent'").length > 0);
  e.cb('advisor', 'restart', '--workspace', 'acme');
  openGate(prof, 'c3');
  await e.tickUntil('the answer to C3', () => rows(e, "SELECT 1 FROM advisor_consults WHERE id = 3 AND status = 'answered'").length > 0);
  assert.equal(rows(e, "SELECT 1 FROM handoffs WHERE trigger_key = 'consult:C3#2' AND status = 'sent'").length, 1);
});

test("a question about a queued task's brief, before its branch exists, is answered from its base", async (t) => {
  const e = setup(t);
  const prof = profile(e, [
    { match: 'about the brief of task demo\\.1 \\(question C1\\)', do: [{ cb: ['advisor', 'reply', '{consult}', 'It writes the draft.'] }] },
  ]);
  const task = basicInitiative(e, { profileDir: prof });
  e.cb('pref', 'set', '--workspace', 'acme', 'advisor.harness', 'fake');
  e.cb('pref', 'set', '--workspace', 'acme', 'advisor.standby', '0');
  assert.throws(() => e.git('rev-parse', '--verify', 'feat/demo^{commit}'), 'task add reserves the branch without making it');
  e.cb('advisor', 'consult', `brief:${task}`, 'What should this do?');
  await e.tickUntil('the answer to C1', () => rows(e, "SELECT 1 FROM advisor_consults WHERE id = 1 AND status IN ('answered', 'failed')").length > 0);
  const [c] = rows<{ status: string; reason: string | null }>(e, 'SELECT status, reason FROM advisor_consults WHERE id = 1');
  assert.deepEqual({ ...c }, { status: 'answered', reason: null });
  const [s] = rows<{ case_dir: string; commit_sha: string }>(e, "SELECT case_dir, commit_sha FROM advisor_sessions WHERE task_id = 'demo.1'");
  assert.equal(s!.commit_sha, e.git('rev-parse', 'main').trim());
  assert.match(readFileSync(join(s!.case_dir, 'case.md'), 'utf8'), /Branch feat\/demo does not exist yet: the task has not started, so nothing has changed\. The checkout is its base, main, at commit [0-9a-f]{40}: the code the task will change\./);
});

test('an advisor session that exits by itself is free: the briefing it was writing, and a later question, go to fresh sessions without you', async (t) => {
  const e = setup(t);
  const prof = profile(e, [
    // The first session waits at the gate, busy, until the test has killed it; the fresh one finds the gate open.
    { match: 'You are briefing the developer', do: brief('advisor-busy') },
    { match: 'about your briefing on task demo\\.1 \\(question C1\\)', do: [{ cb: ['advisor', 'reply', '{consult}', 'Three tries matched the old workspace.'] }] },
  ]);
  const task = basicInitiative(e, { profileDir: prof });
  e.cb('pref', 'set', '--workspace', 'acme', 'advisor.harness', 'fake');
  // Standby off, as in the rest of this file: a session on standby would take the slot that exited.
  e.cb('pref', 'set', '--workspace', 'acme', 'advisor.standby', '0');
  // Nothing here goes to the author or the reviewer: neither session starts.
  seededConverged(e, { task });
  await e.tickUntil('the advisor busy on the briefing', () => agentDid(prof, 'waiting', { role: 'advisor' }) > 0
    && rows(e, "SELECT 1 FROM launches WHERE participant_id = 'advisor-acme.advisor' AND status = 'confirmed'").length > 0);
  const first = refOf(e, 'advisor-acme.advisor');
  e.tmux('kill-session', '-t', `=${first}`);
  openGate(prof, 'advisor-busy');

  await e.tickUntil('the briefing written by a fresh session', () => briefing(e, task)?.status === 'written');
  assert.ok(rows(e, "SELECT 1 FROM events WHERE kind = 'briefing-requeued' AND detail LIKE '%its advisor session exited%'").length === 1);
  assert.equal(rows(e, "SELECT 1 FROM launches WHERE participant_id = 'advisor-acme.advisor'").length, 2, 'a fresh session in the same slot');
  assert.doesNotMatch(e.cb('attention'), /advisor-waiting|advisor-full/);

  // Its turn over, that session exits too: your question about the briefing starts a fresh one rather than waiting for it.
  await e.tickUntil('the briefing session done', () => rows(e, 'SELECT 1 FROM briefings WHERE done_at IS NOT NULL').length > 0);
  e.tmux('kill-session', '-t', `=${refOf(e, 'advisor-acme.advisor')}`);
  await e.tickUntil('the advisor seen gone', () => rows(e, "SELECT 1 FROM participants WHERE id = 'advisor-acme.advisor' AND status = 'offline'").length > 0);
  e.cb('advisor', 'consult', `briefing:${task}`, 'Why three tries?');
  await e.tickUntil('the answer to C1', () => rows(e, "SELECT 1 FROM advisor_consults WHERE id = 1 AND status = 'answered'").length > 0);
  assert.equal(rows(e, "SELECT 1 FROM launches WHERE participant_id LIKE 'advisor-%'").length, 3);
  assert.doesNotMatch(rows<{ reason: string | null }>(e, 'SELECT reason FROM advisor_consults WHERE id = 1')[0]!.reason ?? '', /offline/);
});
