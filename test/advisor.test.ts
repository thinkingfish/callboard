// The advisor's pure core, without tmux: the briefing's sections, its
// memory as the advisor reads it, and the text the advisor and the author
// receive.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  SECTIONS, advisorAnswerPrompt, advisorBriefing, advisorQuestionPrompt, briefingLines, checkPrompt, consultPrompt, itemWords, memoryRefusedPrompt, missingSections, parseFindings,
  parseItem, renderMemory, sectionText, type CaseCtx,
} from '../src/core/advisor.ts';
import { convergedPrompt, type TaskCtx } from '../src/core/prompts.ts';
import { resolvePrefs } from '../src/core/prefs.ts';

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

test('memory reads by kind, each note with its number; none says so', () => {
  assert.match(renderMemory([]), /^No notes yet/);
  assert.equal(renderMemory([
    { id: 3, kind: 'project', topic: 'lanes', text: 'Each client is a lane.' },
    { id: 1, kind: 'understands', topic: 'tmux', text: 'Knows the adapter\nwell.' },
  ]), "What the developer understands:\n- N1 [tmux] Knows the adapter well.\nThe project:\n- N3 [lanes] Each client is a lane.");
});

const k: CaseCtx = {
  taskId: 'demo.4', title: 'Retry budget', initiative: 'Demo', goal: 'Ship it', branch: 'feat/retry', base: 'main', round: 5, commit: 'abc123',
  author: 'claude-author', reviewer: 'codex-reviewer', checkout: '/r/.callboard-worktrees/feat-retry-advisor', caseDir: '/h/cases/demo.4', draft: '/h/advisors/acme/briefing-demo.4.md',
};

test("the advisor's briefing: its role, its notes, the case, how to ask, the fixed sections with source labels, then memory and stop", () => {
  const b = advisorBriefing({ client: 'acme', agentName: 'codex-advisor', worktree: k.checkout, memory: [{ id: 2, kind: 'asks', topic: 'tests', text: 'Asks what ran.' }], case: k });
  assert.match(b, /^You are the advisor for client acme in Callboard\. You are briefing the developer on Callboard task demo\.4 \("Retry budget"\) in initiative Demo/);
  assert.match(b, /Branch: feat\/retry \(base main\)\. Your worktree: \/r\/\.callboard-worktrees\/feat-retry-advisor, a detached checkout of the converged commit abc123 \(round 5\)\./);
  assert.match(b, /claude-author wrote it and codex-reviewer reviewed it; you are neither/);
  assert.match(b, /- N2 \[tests\] Asks what ran\./);
  assert.match(b, /\/h\/cases\/demo\.4\/diff\.patch/);
  assert.match(b, /callboard advisor ask --task demo\.4 --section <section> "<question>"\n<section> is one of why, insight, behavior, judgment, assurance, risks, open, collaborators\./);
  for (const s of SECTIONS) assert.ok(b.includes(`## ${s.title}\n`), s.title);
  assert.match(b, /\[checked\].*\[author\].*\[reviewer\].*\[unverified\]/);
  assert.match(b, /callboard briefing submit --task demo\.4 --file \/h\/advisors\/acme\/briefing-demo\.4\.md/);
  assert.match(b, /callboard advisor remember --task demo\.4 --kind <kind>/);
  assert.match(b, /Never run callboard ask, submit, done, derive, or idea/);
  assert.ok(b.indexOf('briefing submit') < b.indexOf('advisor remember'), 'memory after the briefing');
  // Between briefings: its notes only, and it waits.
  const idle = advisorBriefing({ client: 'acme', agentName: 'codex-advisor', worktree: '/h/advisors/acme', memory: [], case: null });
  assert.match(idle, /No briefing is due now\./);
  assert.doesNotMatch(idle, /--task/);
  assert.match(idle, /Reply only with the word ready\.$/);
});

test("the advisor's question reaches the author with its section, and the answer comes back labeled as the author's", () => {
  const qp = advisorQuestionPrompt({ id: 7, qid: 3, taskId: 'demo.4', advisor: 'codex-advisor', for: { section: 'judgment' }, question: 'Why three?' });
  assert.match(qp, /^\[callboard handoff H7\]\nThe developer's advisor, codex-advisor, .* \(question A3, for the briefing's section "Judgment calls"\):\nWhy three\?\n/);
  assert.match(qp, /callboard advisor answer --task demo\.4 --question A3 "<answer>"/);
  const ap = advisorAnswerPrompt({ id: 8, qid: 3, taskId: 'demo.4', author: 'claude-author', question: 'Why three?', answer: 'Old client.', for: { section: 'judgment' } });
  assert.match(ap, /^\[callboard handoff H8\]\nclaude-author, the author of task demo\.4, answered your question A3\.\nQuestion: Why three\?\nAnswer: Old client\.\nIt is the author's report \(\[author\]\) unless you check it\. Continue the briefing\.$/);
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

test('in a lane, a question or check names the file Callboard wrote the item to, and the notes say a refused change is typed back, since the read commands are refused there', () => {
  const c = consultPrompt({ id: 9, cid: 4, item: { kind: 'briefing', id: 'demo.4' }, task: 'demo.4', question: 'q', answerFile: '/h/cases/demo.4/answer-C4.md', canAsk: null, itemFile: '/h/cases/demo.4/item-C4.md' });
  assert.match(c, /Read what they are reading, as Callboard wrote it for you when it gave you this question: \/h\/cases\/demo\.4\/item-C4\.md\n/);
  assert.doesNotMatch(c, /callboard advisor item/);
  const k = checkPrompt({ id: 10, kid: 3, question: 7, task: 'demo.4', author: 'a', findingsFile: '/f', canAsk: false, itemFile: '/h/cases/demo.4/item-K3.md' });
  assert.match(k, /Read it, and the author's draft it started from: \/h\/cases\/demo\.4\/item-K3\.md, which Callboard wrote for you/);
  assert.doesNotMatch(k, /callboard advisor item/);
  const laned = advisorBriefing({ client: 'acme', agentName: 'codex-advisor', worktree: '/h/advisors/acme', memory: [], case: null, lane: true });
  assert.match(laned, /the refusal is typed into this session once your turn ends, naming that change and what the note now reads/);
  assert.doesNotMatch(laned, /callboard advisor memory/);
  assert.match(advisorBriefing({ client: 'acme', agentName: 'codex-advisor', worktree: '/h/advisors/acme', memory: [], case: null }), /read the note again \(callboard advisor memory\)/);
  assert.match(memoryRefusedPrompt({ id: 11, refusal: 'N1 was changed.' }), /^.*\nCallboard did not save your last change to your notes: N1 was changed\.\n/);
});

test("a session for the developer's questions starts with the item, its task's case, and the shared notes, then waits", () => {
  const { draft: _d, ...caseOf } = k;
  const b = advisorBriefing({ client: 'acme', agentName: 'codex-advisor-2', worktree: k.checkout, memory: [], case: null, conversation: { item: 'pr-body:Q7', caseOf } });
  assert.match(b, /The developer is reading the PR body of question Q7 on task demo\.4 in the console/);
  assert.match(b, /It belongs to Callboard task demo\.4 \("Retry budget"\)/);
  assert.match(b, /\/h\/cases\/demo\.4\/thread\.md/);
  assert.match(b, /every advisor session of client acme shares/);
  assert.match(b, /Reply only with the word ready\.$/);
  const idea = advisorBriefing({ client: 'acme', agentName: 'codex-advisor', worktree: '/h/advisors/acme', memory: [], case: null, conversation: { item: 'idea:I2', caseOf: null } });
  assert.match(idea, /The developer is reading idea I2/);
  assert.doesNotMatch(idea, /detached checkout|case\.md/);
});
