// The advisor's pure core, without tmux: the briefing's sections, its
// memory as the advisor reads it, and the text the advisor and the author
// receive.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  SECTIONS, advisorAnswerPrompt, advisorBriefing, advisorQuestionPrompt, briefingLines, missingSections, renderMemory, sectionText, type CaseCtx,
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
  const qp = advisorQuestionPrompt({ id: 7, qid: 3, taskId: 'demo.4', advisor: 'codex-advisor', section: 'judgment', question: 'Why three?' });
  assert.match(qp, /^\[callboard handoff H7\]\nThe developer's advisor, codex-advisor, .* \(question A3, for the briefing's section "Judgment calls"\):\nWhy three\?\n/);
  assert.match(qp, /callboard advisor answer --task demo\.4 --question A3 "<answer>"/);
  const ap = advisorAnswerPrompt({ id: 8, qid: 3, taskId: 'demo.4', author: 'claude-author', question: 'Why three?', answer: 'Old client.' });
  assert.match(ap, /^\[callboard handoff H8\]\nclaude-author, the author of task demo\.4, answered your question A3\.\nQuestion: Why three\?\nAnswer: Old client\.\nIt is the author's report/);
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
