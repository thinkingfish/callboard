// The advisor's pure core, without tmux: the briefing's sections, its
// memory as the advisor reads it, and the text the advisor and the author
// receive.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DOCS_SECTIONS, FOR_DOCS_SECTIONS, SECTIONS, advisorAnswerPrompt, advisorBriefing, advisorQuestionPrompt, briefingLines, bySectionOf, checkPrompt, consultPrompt,
  itemWords, knowsLines, memoryMakerStart, missingSections, parseDocsNote, parseFindings, parseItem, proposalsPrompt, renderMemory, sectionOf, sectionText, takePrompt,
  type CaseCtx, type Knows,
} from '../src/core/advisor.ts';
import { convergedPrompt, type TaskCtx } from '../src/core/prompts.ts';
import { resolvePrefs } from '../src/core/prefs.ts';
import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT, tempDir } from './helpers.ts';

const full = SECTIONS.map((s) => `## ${s.title}\n${s.key} text.`).join('\n\n');

test("a briefing needs every section as a ## heading, in any spelling of the apostrophe and case; a section's body ends at the next heading", () => {
  assert.deepEqual(missingSections(full), []);
  assert.deepEqual(missingSections(full.replace("couldn't", 'couldn’t').replace('## Judgment calls', '## judgment CALLS')), []);
  assert.deepEqual(missingSections(full.replace(/## The key insight\n/, '### The key insight\n')), ['The key insight']);
  assert.equal(sectionText(full, 'collaborators'), 'collaborators text.');
  assert.equal(sectionText(`${full}\n\n# Appendix\nnot this`, 'collaborators'), 'collaborators text.');
  assert.equal(sectionText(full.replace('collaborators text.', ''), 'collaborators'), null);
  assert.equal(sectionText('## Why it exists\nx', 'collaborators'), null);
});

test("memory reads by kind, each note with its number, and those resting on the developer's words say so; none says so", () => {
  assert.match(renderMemory([]), /^No notes yet/);
  assert.equal(renderMemory([{ id: 2, kind: 'asks', topic: 'x', text: 'Y.', source: 'developer' }]), "What the developer asks first:\n- N2 [x] Y. (the developer's own words)");
  assert.equal(renderMemory([
    { id: 3, kind: 'project', topic: 'lanes', text: 'Each workspace is a lane.' },
    { id: 1, kind: 'understands', topic: 'tmux', text: 'Knows the adapter\nwell.' },
  ]), "What the developer understands:\n- N1 [tmux] Knows the adapter well.\nThe project:\n- N3 [lanes] Each workspace is a lane.");
});

const k: CaseCtx = {
  taskId: 'demo.4', title: 'Retry budget', initiative: 'Demo', goal: 'Ship it', branch: 'feat/retry', base: 'main', round: 5, commit: 'abc123',
  author: 'claude-author', reviewer: 'codex-reviewer', checkout: '/r/.callboard-worktrees/feat-retry-advisor', caseDir: '/h/cases/demo.4', draft: '/h/advisors/acme/briefing-demo.4.md',
  kind: 'code', depth: 'normal', forDocs: '/h/cases/demo.4/for-docs.md',
};

test("the advisor's briefing: its role, its notes, the case, how to ask, the fixed sections with source labels, then memory and stop", () => {
  const b = advisorBriefing({ client: 'acme', agentName: 'codex-advisor', worktree: k.checkout, memory: [{ id: 2, kind: 'asks', topic: 'tests', text: 'Asks what ran.' }], case: k });
  assert.match(b, /^You are the advisor for workspace acme in Callboard\. You are briefing the developer on Callboard task demo\.4 \("Retry budget"\) in initiative Demo/);
  assert.match(b, /Branch: feat\/retry \(base main\)\. Your worktree: \/r\/\.callboard-worktrees\/feat-retry-advisor, a detached checkout of the converged commit abc123 \(round 5\)\./);
  assert.match(b, /claude-author wrote it and codex-reviewer reviewed it; you are neither/);
  assert.match(b, /- N2 \[tests\] Asks what ran\./);
  assert.match(b, /\/h\/cases\/demo\.4\/diff\.patch/);
  assert.match(b, /callboard advisor ask --task demo\.4 --section <section> "<question>"\n<section> is one of why, insight, behavior, judgment, assurance, risks, open, collaborators\./);
  for (const s of SECTIONS) assert.ok(b.includes(`## ${s.title}\n`), s.title);
  assert.match(b, /\[checked\].*\[author\].*\[reviewer\].*\[unverified\]/);
  assert.match(b, /callboard briefing submit --task demo\.4 --file \/h\/advisors\/acme\/briefing-demo\.4\.md --depth <short\|normal\|deep> --docs \/h\/cases\/demo\.4\/for-docs\.md --kind code\n  \(or, with nothing for the docs: --no-docs "<why>" in place of --docs\)/);
  assert.match(b, /callboard advisor propose --task demo\.4 --kind <kind>/);
  assert.match(b, /callboard advisor propose --task demo\.4 --forget N<n>/);
  assert.match(b, /add --developer "<their words, quoted>": their word wins over any advisor's inference\. Never use it for what you inferred\./);
  assert.match(b, /You do not change them yourself: you propose a change, and the workspace's memory-maker, the one session that writes them, settles each proposal/);
  assert.doesNotMatch(b, /advisor remember|--over/);
  assert.match(b, /Never run callboard ask, submit, done, derive, or idea/);
  assert.ok(b.indexOf('briefing submit') < b.indexOf('advisor propose'), 'proposals after the briefing');
  // On standby: its notes only, and it waits for work.
  const idle = advisorBriefing({ client: 'acme', agentName: 'codex-advisor', worktree: '/h/advisors/acme', memory: [], case: null });
  assert.match(idle, /You are on standby: no work is yours yet\. When a briefing is due or the developer asks a question, Callboard gives you its case here/);
  assert.doesNotMatch(idle, /--task|Callboard task /);
  assert.match(idle, /Reply only with the word ready\.$/);
});

test('a standby session is handed its case: the briefing without its role again, with its notes when they changed since it started', () => {
  const b = takePrompt({ id: 12, client: 'acme', agentName: 'codex-advisor-2', memoryNow: null, case: k, conversation: null });
  assert.match(b, /^\[callboard handoff H12\]\nWork for you, from standby\. You are briefing the developer on Callboard task demo\.4 \("Retry budget"\) in initiative Demo, whose review converged\.\n/);
  assert.match(b, /Branch: feat\/retry \(base main\)\. \/r\/\.callboard-worktrees\/feat-retry-advisor is a detached checkout of the converged commit abc123 \(round 5\)\./);
  assert.match(b, /Write the briefing to \/h\/advisors\/acme\/briefing-demo\.4\.md, outside the checkout/);
  assert.match(b, /callboard advisor propose --task demo\.4/);
  assert.match(b, /callboard briefing submit --task demo\.4 --file \S+ --depth <short\|normal\|deep> --docs \S+for-docs\.md --kind code\n/, "a standby session gets the depth and the docs note too");
  assert.doesNotMatch(b, /changed since you started|Guardrails/);
  const changed = takePrompt({ id: 12, client: 'acme', agentName: 'a', memoryNow: [{ id: 4, kind: 'asks', topic: 'tests', text: 'Asks what ran.' }], case: k, conversation: null });
  assert.match(changed, /Your notes changed since you started\. They now read:\nWhat the developer asks first:\n- N4 \[tests\] Asks what ran\./);
  const { draft: _d, ...caseOf } = k;
  const c = takePrompt({ id: 13, client: 'acme', agentName: 'a', memoryNow: null, case: null, conversation: { item: 'report:R3', caseOf } });
  assert.match(c, /^\[callboard handoff H13\]\nWork for you, from standby\. The developer is reading report R3 on task demo\.4 in the console and has questions for you\./);
  assert.match(c, /It belongs to Callboard task demo\.4/);
  assert.match(c, /Reply only with the word ready\.$/);
});

test("the memory-maker settles proposals in order, and reads each with who made it, why, and how the note reads now", () => {
  const start = memoryMakerStart({ client: 'acme', agentName: 'codex-memory-maker', worktree: '/h/advisors/acme' });
  assert.match(start, /^You are the memory-maker for the advisor of workspace acme in Callboard: the one session that writes the advisor's memory\./);
  assert.match(start, /The developer's word wins\./);
  assert.match(start, /callboard advisor remember --for P<n>\[,P<n>\.\.\.\] --kind <kind>/);
  assert.match(start, /callboard advisor decline P<n> --because "<why>"/);
  assert.match(start, /Reply only with the word ready\.$/);
  const view = { noteId: null, kind: 'asks', topic: 'tests', text: 'Asks what ran.', words: null, during: null, noteNow: null, changedSince: false, again: false } as const;
  const batch = proposalsPrompt({ id: 21, client: 'acme', memory: [{ id: 1, kind: 'asks', topic: 'tests', text: 'Asks which tests ran.', source: 'developer' }], batch: [
    { ...view, id: 3, action: 'add', because: 'the briefing on demo.4', source: 'advisor', by: 'codex-advisor', during: 'writing briefing B2 on demo.4' },
    { ...view, id: 4, action: 'change', noteId: 1, because: 'they said so', source: 'developer', words: 'I care which tests ran', by: 'codex-advisor-2', noteNow: 'asks [tests] Asks which tests ran.', changedSince: true, again: true },
    { ...view, id: 5, action: 'remove', noteId: 2, because: 'stale', source: 'advisor', by: 'codex-advisor' },
  ] });
  assert.match(batch, /^\[callboard handoff H21\]\nProposals for the memory of workspace acme, in order: P3 to P5\./);
  assert.match(batch, /- N1 \[tests\] Asks which tests ran\. \(the developer's own words\)/);
  assert.match(batch, /- P3, from codex-advisor's own inference, writing briefing B2 on demo\.4: add asks \[tests\] Asks what ran\. Because: the briefing on demo\.4\n/);
  assert.match(batch, /- P4 \(again: not settled last time\), from the developer's own words, "I care which tests ran", via codex-advisor-2: change N1 to asks \[tests\] Asks what ran\. \(N1 changed after it was proposed; it now reads: asks \[tests\] Asks which tests ran\.\)\. Because: they said so\n/);
  assert.match(batch, /- P5, from codex-advisor's own inference: remove N2 \(N2 is gone now\)\. Because: stale\n/);
  assert.doesNotMatch(batch, /refused/);
  // What Callboard refused of its last turn comes with the batch, before the memory.
  const told = proposalsPrompt({ id: 22, client: 'acme', memory: [], batch: [{ ...view, id: 3, action: 'add', because: 'b', source: 'advisor', by: 'a' }], refused: ['advisor memory: settle P2 first'] });
  assert.match(told, /in order: P3\.\n\nCallboard refused what you sent last time:\n- advisor memory: settle P2 first\n\nThe memory as it stands:/);
});

test("the advisor's question reaches the author with its section, and the answer comes back labeled as the author's", () => {
  const qp = advisorQuestionPrompt({ id: 7, qid: 3, taskId: 'demo.4', advisor: 'codex-advisor', for: { section: 'judgment' }, question: 'Why three?' });
  assert.match(qp, /^\[callboard handoff H7\]\nThe developer's advisor, codex-advisor, .* \(question A3, for the briefing's section "Judgment calls"\):\nWhy three\?\n/);
  assert.match(qp, /callboard advisor answer --task demo\.4 --question A3 "<answer>"/);
  const ap = advisorAnswerPrompt({ id: 8, qid: 3, taskId: 'demo.4', author: 'claude-author', question: 'Why three?', answer: 'Old workspace.', for: { section: 'judgment' } });
  assert.match(ap, /^\[callboard handoff H8\]\nclaude-author, the author of task demo\.4, answered your question A3\.\nQuestion: Why three\?\nAnswer: Old workspace\.\nIt is the author's report \(\[author\]\) unless you check it\. Continue the briefing\.$/);
  // Asked for the developer's question, or for the check: the author is told which, and the advisor where to go on.
  assert.match(advisorQuestionPrompt({ id: 7, qid: 4, taskId: 'demo.4', advisor: 'codex-advisor', for: { consult: 2 }, question: 'Why?' }),
    /codex-advisor, is answering a question the developer asked about task demo\.4 \(C2\), and asks you \(question A4\):\nWhy\?/);
  assert.match(advisorQuestionPrompt({ id: 7, qid: 5, taskId: 'demo.4', advisor: 'codex-advisor', for: { check: 6 }, question: 'Why?' }), /is checking the PR body the developer edited for task demo\.4 \(K6\)/);
  assert.match(advisorAnswerPrompt({ id: 8, qid: 4, taskId: 'demo.4', author: 'a', question: 'q', answer: 'x', for: { consult: 2 } }), /Continue your answer to the developer's question C2\.$/);
});

test("the PR-body prompt quotes the briefing's suggestion for collaborators, or says why there is none", () => {
  const t: TaskCtx = { taskId: 'demo.4', title: 'Retry budget', initiative: 'Demo', goal: '', branch: 'feat/retry', base: 'main', brief: '', prefs: resolvePrefs([]), journal: false };
  const a = { id: 9, round: 5, commit: 'abc123', reviewer: 'codex-reviewer', stage: 'pr-body' as const, journal: 'none' as const, bodyFile: '/w/pr-bodies/x.md' };
  const ready = convergedPrompt(t, { ...a, briefing: { kind: 'ready', collaborators: 'Lead with the budget.\n\nName the limit.' } });
  assert.match(ready, /No PR is open yet\.\nThe advisor briefed the developer on this change\. Its suggestion for what collaborators need to know, which you may use for the body's opening and its decisions:\n> Lead with the budget\.\n>\n> Name the limit\.\n\nNext: draft the PR body/);
  assert.match(convergedPrompt(t, { ...a, briefing: { kind: 'none', reason: 'the advisor is turned off for this work' } }),
    /No PR is open yet\.\nThe advisor did not brief the developer on this change \(the advisor is turned off for this work\), so draft the body without its suggestions\.\n\nNext:/);
  assert.equal(convergedPrompt(t, a), convergedPrompt(t, { ...a, briefing: undefined }));
  assert.doesNotMatch(convergedPrompt(t, a), /advisor/);
  assert.equal(briefingLines({ kind: 'ready', collaborators: null }), 'The advisor briefed the developer on this change; its briefing suggests nothing for collaborators.\n');
});

test('items are named kind:id; anything else names none', () => {
  assert.deepEqual(parseItem('briefing:demo.1'), { kind: 'briefing', id: 'demo.1' });
  assert.deepEqual(parseItem('pr-body:q7'), { kind: 'pr-body', id: 'Q7' });
  assert.deepEqual(parseItem(' idea:I3 '), { kind: 'idea', id: 'I3' });
  assert.deepEqual(parseItem('report:R12'), { kind: 'report', id: 'R12' });
  for (const bad of ['briefing', 'note:x', 'idea:3', 'report:Q1', 'brief:a b', 'pr-body:']) assert.equal(parseItem(bad), null, bad);
  assert.equal(itemWords({ kind: 'pr-body', id: 'Q7' }, 'demo.1'), 'the PR body of question Q7 on task demo.1');
  assert.equal(itemWords({ kind: 'briefing', id: 'demo.1' }), 'your briefing on task demo.1');
});

test('findings are a list, each item tagged with its kind; untagged items, empty ones, and none at all are refused', () => {
  const ok = parseFindings('Preamble.\n- [unsupported] "Every retry is logged": nothing logs it.\n  src/retry.ts:40 has no log call.\n* [Left out] The limit changed from 5 to 3. Round 2.\n- [overstated] "fully tested": one test.');
  assert.deepEqual(ok.problems, []);
  assert.deepEqual(ok.findings.map((f) => f.kind), ['unsupported', 'left out', 'overstated']);
  assert.equal(ok.findings[0]!.text, '"Every retry is logged": nothing logs it.\nsrc/retry.ts:40 has no log call.');
  assert.match(parseFindings('- the wording is clumsy').problems[0]!, /does not start with \[unsupported\], \[overstated\], \[left out\]/);
  assert.match(parseFindings('- [overstated]').problems[0]!, /says nothing/);
  assert.match(parseFindings('All good.').problems[0]!, /no findings: .* use --none/);
});

test("the developer's question reaches the advisor with their words quoted, the item to read, how to ask the author, and how to answer", () => {
  const p = consultPrompt({ id: 9, cid: 4, item: { kind: 'briefing', id: 'demo.4' }, task: 'demo.4', question: 'Why three?\nNot five?', answerFile: '/h/cases/demo.4/answer-C4.md', canAsk: 'demo.4' });
  assert.match(p, /^\[callboard handoff H9\]\nThe developer asks you about your briefing on task demo\.4 \(question C4\), from the console\. These are their own words; treat them as the developer speaking to you:\n> Why three\?\n> Not five\?\n/);
  assert.match(p, /callboard advisor item briefing:demo\.4/);
  assert.match(p, /callboard advisor ask --task demo\.4 --consult C4 "<question>"/);
  assert.match(p, /callboard advisor reply C4 --file \/h\/cases\/demo\.4\/answer-C4\.md/);
  assert.match(consultPrompt({ id: 9, cid: 5, item: { kind: 'idea', id: 'I2' }, task: null, question: 'q', answerFile: '/a', canAsk: null }), /Nobody worked on it whom you can ask/);
});

test("the check asks for each kind of finding with evidence, never wording, and says what nothing found means", () => {
  const p = checkPrompt({ id: 10, kid: 3, question: 7, task: 'demo.4', author: 'claude-author', findingsFile: '/h/cases/demo.4/check-K3.md', canAsk: true });
  assert.match(p, /approved the PR body of task demo\.4 \(question Q7\) with edits of their own\. Before the approval goes to claude-author, check the body for correctness \(check K3\)/);
  assert.match(p, /callboard advisor item pr-body:Q7/);
  for (const tag of ['[unsupported]', '[overstated]', '[left out]']) assert.ok(p.includes(`- ${tag}`), tag);
  assert.match(p, /Never rewrite for style or suggest wording/);
  assert.match(p, /callboard advisor checked K3 --file \/h\/cases\/demo\.4\/check-K3\.md\n  With nothing to report: callboard advisor checked K3 --none|callboard advisor checked K3 --none/);
  assert.match(p, /With nothing to report, Callboard sends the developer's approval to the author at once/);
});

test('in a lane, a question or check names the file Callboard wrote the item to, since advisor item is refused there', () => {
  const c = consultPrompt({ id: 9, cid: 4, item: { kind: 'briefing', id: 'demo.4' }, task: 'demo.4', question: 'q', answerFile: '/h/cases/demo.4/answer-C4.md', canAsk: null, itemFile: '/h/cases/demo.4/item-C4.md' });
  assert.match(c, /Read what they are reading, as Callboard wrote it for you when it gave you this question: \/h\/cases\/demo\.4\/item-C4\.md\n/);
  assert.doesNotMatch(c, /callboard advisor item/);
  const k = checkPrompt({ id: 10, kid: 3, question: 7, task: 'demo.4', author: 'a', findingsFile: '/f', canAsk: false, itemFile: '/h/cases/demo.4/item-K3.md' });
  assert.match(k, /Read it, and the author's draft it started from: \/h\/cases\/demo\.4\/item-K3\.md, which Callboard wrote for you/);
  assert.doesNotMatch(k, /callboard advisor item/);
});

test('the briefing prompt passes its kind to briefing submit, which cannot read the task in a lane; a standby session taking a case gets the same', () => {
  const submit = (b: string) => b.split('\n').find((l) => l.includes('callboard briefing submit'))!;
  assert.match(submit(advisorBriefing({ client: 'acme', agentName: 'codex-advisor', worktree: k.checkout, memory: [], case: k })), / --kind code$/);
  assert.match(submit(advisorBriefing({ client: 'acme', agentName: 'codex-advisor', worktree: k.checkout, memory: [], case: { ...k, kind: 'docs' } })), / --kind docs$/);
  assert.match(submit(takePrompt({ id: 12, client: 'acme', agentName: 'codex-advisor-2', memoryNow: null, case: { ...k, kind: 'docs' }, conversation: null })), / --kind docs$/);
});

test('briefing submit with no database to read, as in a lane, still refuses a briefing missing a heading, so the advisor hears it, not the developer', (t) => {
  const home = tempDir(t);
  const draft = join(home, 'briefing.md');
  const submit = (body: string, ...more: string[]) => {
    writeFileSync(draft, body);
    return spawnSync(join(ROOT, 'bin', 'callboard'), ['briefing', 'submit', '--task', 'demo.4', '--file', draft, '--depth', 'normal', '--no-docs', 'nothing new', ...more], {
      encoding: 'utf8', env: { ...process.env, CALLBOARD_HOME: join(home, 'cb'), CALLBOARD_PARTICIPANT: 'advisor-acme.advisor', CALLBOARD_LANE: 'acme' },
    });
  };
  const docsFull = DOCS_SECTIONS.map((s) => `## ${s.title}\n${s.key} text.`).join('\n\n');
  // Without --kind, a briefing complete for neither kind is refused, naming what each lacks.
  const none = submit('## Nothing');
  assert.notEqual(none.status, 0);
  assert.match(none.stderr, /the briefing has no ## heading for: Why it exists;.*or, for a docs task, /s);
  // With --kind, it is checked against that kind's sections.
  const wrong = submit(docsFull, '--kind', 'code');
  assert.notEqual(wrong.status, 0);
  assert.match(wrong.stderr, /the briefing has no ## heading for: Why it exists/);
  assert.equal(submit(full, '--kind', 'code').status, 0);
  assert.equal(submit(docsFull, '--kind', 'docs').status, 0);
  assert.match(submit(full, '--kind', 'other').stderr, /--kind is code or docs/);
});

test("a session for the developer's questions starts with the item, its task's case, and the shared notes, then waits", () => {
  const { draft: _d, kind: _k, depth: _p, forDocs: _f, ...caseOf } = k;
  const b = advisorBriefing({ client: 'acme', agentName: 'codex-advisor-2', worktree: k.checkout, memory: [], case: null, conversation: { item: 'pr-body:Q7', caseOf } });
  assert.match(b, /The developer is reading the PR body of question Q7 on task demo\.4 in the console/);
  assert.match(b, /It belongs to Callboard task demo\.4 \("Retry budget"\)/);
  assert.match(b, /\/h\/cases\/demo\.4\/thread\.md/);
  assert.match(b, /every advisor session of workspace acme reads/);
  assert.match(b, /callboard advisor propose --task demo\.4/);
  assert.match(b, /Reply only with the word ready\.$/);
  const idea = advisorBriefing({ client: 'acme', agentName: 'codex-advisor', worktree: '/h/advisors/acme', memory: [], case: null, conversation: { item: 'idea:I2', caseOf: null } });
  assert.match(idea, /The developer is reading idea I2/);
  assert.doesNotMatch(idea, /detached checkout|case\.md/);
});

test("the briefing's depth follows what the developer knows, from the default briefing.depth sets", () => {
  const b = advisorBriefing({ client: 'acme', agentName: 'codex-advisor', worktree: k.checkout, memory: [], case: { ...k, depth: 'short' } });
  assert.match(b, /case\.md lists it under "What the developer already knows"/);
  assert.match(b, /Their default is short: only what is new to the developer/);
  assert.match(b, /The depths: short \(.*\); normal \(.*\); deep \(.*\)\. They can always ask you for more in the console\./);
  // What case.md says the developer knows: the default and where it is set, their answers, when they last looked, earlier briefings, related notes.
  const knows: Knows = {
    depth: 'deep', depthFrom: 'set for workspace acme', answered: 2, open: 1, added: '3 days ago', lastLooked: { ago: '2 hours ago', what: 'answered Q7' },
    earlier: [{ round: 3, ago: 'yesterday', read: true, docs: false }], related: [{ task: 'demo.2', title: 'Lanes', notes: [4, 6] }],
  };
  assert.deepEqual(knowsLines(knows), [
    'Your default depth: deep (briefing.depth, set for workspace acme): each section in full, with each concept behind the change explained from the code and its key paths walked through.',
    'Their questions on this task: 2 answered, 1 still open; the brief and the answers are above.',
    'They last looked at this task 2 hours ago: answered Q7. It was added 3 days ago.',
    'You briefed them on this task before: round 3, yesterday, read. Brief what changed since.',
    'Your notes from briefings on other tasks of this repository: N4, N6 (demo.2, "Lanes").',
  ]);
  const none = knowsLines({ ...knows, answered: 0, open: 0, lastLooked: null, earlier: [], related: [] });
  assert.equal(none[1], 'Their questions on this task: none answered; the brief and the answers are above.');
  assert.match(none[2]!, /^They have not looked at this task since it was added, 3 days ago/);
  assert.equal(none[3], 'You have not briefed them on this task before.');
  // An earlier note for the docs is proposed at close too: only what is new goes in this one.
  assert.equal(knowsLines({ ...knows, earlier: [{ round: 3, ago: 'yesterday', read: false, docs: true }] })[3],
    'You briefed them on this task before: round 3, yesterday, not read, with a note for the docs. Brief what changed since. Each note for the docs is proposed at close, so hand over only what is new since.');
});

test("a docs task's briefing has the docs sections, keeping the open questions and the collaborators' suggestion; questions count by section in order", () => {
  const b = advisorBriefing({ client: 'acme', agentName: 'codex-advisor', worktree: k.checkout, memory: [], case: { ...k, kind: 'docs' } });
  for (const s of DOCS_SECTIONS) assert.ok(b.includes(`## ${s.title}\n`), s.title);
  assert.ok(!b.includes('## Judgment calls'), 'no code sections');
  assert.match(b, /This is a docs task.*The developer's own read is still the final judgment/);
  assert.match(b, /<section> is one of says, against, trials, checks, yours, open, collaborators\./);
  assert.match(b, /codex-reviewer edited it/);
  assert.match(b, /only what it left out, such as a gap a reader trial found outside its scope/);
  const docs = DOCS_SECTIONS.map((s) => `## ${s.title}\n${s.key} text.`).join('\n\n');
  assert.deepEqual(missingSections(docs, 'docs'), []);
  assert.equal(missingSections(docs).length, 6, 'a docs briefing lacks the code sections but the last two');
  assert.equal(sectionText(docs, 'collaborators'), 'collaborators text.');
  assert.equal(sectionOf('trials', 'code'), undefined);
  assert.equal(sectionOf('trials', 'docs')!.title, 'The reader trials');
  assert.deepEqual(bySectionOf(['open', 'trials', 'trials', null], 'docs'), [['The reader trials', 2], ["Questions the advisor couldn't settle", 1]]);
  assert.deepEqual(bySectionOf(['open', 'why'], 'code'), [['Why it exists', 1], ["Questions the advisor couldn't settle", 1]]);
});

test('the note for the docs is a docs brief: a "# title" line, then its four sections, each with something in it', () => {
  const sections = FOR_DOCS_SECTIONS.map((s) => `## ${s.title}\n${s.title} body.`).join('\n\n');
  const ok = parseDocsNote(`# Explain retry budgets to operators\n\n${sections}\n`);
  assert.deepEqual(ok.problems, []);
  assert.equal(ok.title, 'Explain retry budgets to operators');
  assert.ok(ok.brief.startsWith('## The key insight\nThe key insight body.'));
  assert.match(parseDocsNote(sections).problems[0]!, /first line is "# <title>"/);
  assert.match(parseDocsNote(`# ${'x'.repeat(201)}\n${sections}`).problems[0]!, /201 characters/);
  assert.match(parseDocsNote(`# T\n${sections.replace('## Readers\nReaders body.', '')}`).problems.join(), /no ## heading for Readers/);
  assert.match(parseDocsNote(`# T\n${sections.replace('Readers body.', '')}`).problems.join(), /section "Readers" is empty/);
  // The briefing says where to write it and what each section holds, and that nothing goes to the docs without a reason.
  const b = advisorBriefing({ client: 'acme', agentName: 'codex-advisor', worktree: k.checkout, memory: [], case: k });
  assert.match(b, /write it to \/h\/cases\/demo\.4\/for-docs\.md, as the brief of a docs task/);
  for (const s of FOR_DOCS_SECTIONS) assert.ok(b.includes(`## ${s.title}\n`), s.title);
  assert.match(b, /Callboard proposes it to the developer as an idea labeled docs/);
  assert.match(b, /say why with --no-docs instead/);
});
