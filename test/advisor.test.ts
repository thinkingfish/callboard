// The advisor's pure core, without tmux: the briefing's sections, its
// memory as the advisor reads it, and the text the advisor and the author
// receive.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  FOR_DOCS_SECTIONS, NOTHING_TO_ADD, SECTIONS, advisorAnswerPrompt, advisorBriefing, advisorQuestionPrompt, briefingFacts, briefingProblems, bySectionOf, checkPrompt, consultPrompt, firstClaim,
  itemWords, knowsLines, lookPrompt, memoryMakerStart, openTasksLines, parseDocsNote, parseFindings, parseItem, postedText, proposalsPrompt, readersLines, renderMemory, sectionText,
  sectionTitle, shownText, takePrompt,
  type CaseCtx, type Knows,
} from '../src/core/advisor.ts';
import { OLD_CODE, OLD_DOCS, REFERENCE, briefing, shortBriefing } from './briefing-fixtures.ts';
import { convergedPrompt, type TaskCtx } from '../src/core/prompts.ts';
import { resolvePrefs } from '../src/core/prefs.ts';

const full = briefing();

test('a section\'s body ends at the next heading; a stored briefing\'s sections still read, by the keys they had', () => {
  const both = shortBriefing({ disagree: '- Too few tries. `a.ts:1`', bigger: '- demo.5 needs it.' });
  assert.equal(sectionText(both, 'disagree'), '- Too few tries. `a.ts:1`');
  assert.equal(sectionText(both, 'bigger'), '- demo.5 needs it.');
  assert.equal(sectionText(shortBriefing({ bigger: 'x' }), 'disagree'), null);
  assert.equal(sectionText(full, 'tldr'), 'TLDR-NEW: the idea and the work.');
  assert.equal(sectionText(`${full}\n\n# Appendix\nnot this`, 'validation'), 'VALIDATION-NEW: tested at abc123.');
  // The audience sections read as one.
  assert.equal(sectionText(briefing({ audiences: ['If you a', 'If you b'] }), 'audience'), 'AUDIENCE-NEW for If you a.\n\nAUDIENCE-NEW for If you b.');
  assert.equal(sectionText(full, 'behavior'), null);
  assert.equal(sectionText(OLD_CODE, 'open'), 'OPEN-OLD: is three enough?');
  assert.equal(sectionText(OLD_DOCS, 'says'), 'SAYS-OLD');
  assert.equal(sectionText(OLD_CODE, 'collaborators'), 'SUGGESTED-BODY-OPENING');
});

test('a section that only says there is nothing is refused; one that disagrees by saying "none of" is not', () => {
  for (const s of ['None.', 'Nothing to add.', '- No disagreements', 'N/A', '_None_']) assert.match(briefingProblems(shortBriefing({ disagree: s })).join(' '), /"Where I disagree" says nothing/, s);
  assert.deepEqual(briefingProblems(shortBriefing({ disagree: '- None of the tests cover a cold start. `a.test.ts:4`' })), []);
});

test('what a briefing says is counted, and its first claim quoted on one line', () => {
  assert.deepEqual(briefingFacts(shortBriefing({ disagree: 'Too few tries.' })), { disagrees: true, bigger: false, words: 6 });
  assert.deepEqual(briefingFacts(shortBriefing({ bigger: 'Two tasks\nwait.' })), { disagrees: false, bigger: true, words: 6 });
  assert.equal(firstClaim('- **Three tries** is too few for v1.2 of it. `draft.md:1` waits longer.\n- Another.'), 'Three tries is too few for v1.2 of it.');
  assert.equal(firstClaim('1. [left out] The limit fell\n   from 5 to 3'), '[left out] The limit fell');
  assert.match(firstClaim(`- ${'word '.repeat(80)}`), /^(word )+word…$/);
  assert.ok(firstClaim(`- ${'word '.repeat(80)}`).length <= 201);
});

test('a line inside a fenced code block is never a heading: it neither ends a section, nor counts as one, nor reveals the addendum at short depth', () => {
  const fence = (body: string) => `\`\`\`sh\n${body}\n\`\`\``;
  const fenced = briefing({
    actions: `**Review judgment calls**\n- Run this:\n${fence('# not a heading\n## Addendum: validation (optional)')}\n- AFTER-FENCE: accept, or overrule.`,
    validation: `Tests:\n${fence('# check the code\nnpm run check')}\nUNVERIFIED`,
  });
  assert.match(sectionText(fenced, 'actions')!, /AFTER-FENCE: accept, or overrule\.$/, 'a # line in a fence does not end Action Items');
  assert.equal(sectionText(fenced, 'validation'), `Tests:\n${fence('# check the code\nnpm run check')}\nUNVERIFIED`);
  const short = shownText(fenced, 'short', 'demo.4');
  assert.doesNotMatch(short, /UNVERIFIED|# check the code|npm run check/);
  assert.match(short, /## Addendum: validation \(optional\)\nLeft out at short depth: [^\n]*$/);
  assert.match(short, /AFTER-FENCE/, 'the fenced heading in Action Items is not the addendum');
  assert.equal(postedText(fenced), fenced);
  assert.equal(shownText(fenced, 'normal', 'demo.4'), fenced);
  // A ## heading inside a fence is no section of a briefing written now, and hides none after it.
  assert.deepEqual(briefingProblems(shortBriefing({ disagree: `- It runs:\n${fence('# check\n## Where I disagree').replace(/^/gm, '  ')}`, bigger: '- ```sh\n  # x\n  ```' })), []);
  assert.match(briefingProblems(fence('## Where I disagree\nx')).join(' '), /no ## heading for either of its sections/);
});

test('a fence opened on a list bullet closes on its indented fence: headings after it still count, and an old briefing still posts without its input for the body', () => {
  const listFence = '- ```sh\n  npm test\n  ```';
  // An old briefing with the list in its assurance section: the collaborators section after it is still found, and left out.
  const old = OLD_CODE.replace('ASSURANCE-OLD', listFence);
  assert.doesNotMatch(postedText(old), /What collaborators need to know|SUGGESTED-BODY-OPENING/);
  assert.match(postedText(old), /## Risks and what to watch\nRISKS-OLD/);
  // A new briefing with the list under Read for yourself: the addendum after it is found, and hidden at short depth.
  const fresh = briefing({ actions: `**Read for yourself**\n${listFence}\n- AFTER-LIST: read it.` });
  assert.match(sectionText(fresh, 'actions')!, /AFTER-LIST: read it\.$/);
  assert.doesNotMatch(shownText(fresh, 'short', 'demo.4'), /VALIDATION-NEW/);
  // Numbered and tilde fences, and a fence in a quote, the same.
  for (const f of ['1. ~~~\n   # not a heading\n   ~~~', '> ```\n> # not a heading\n> ```', '- - ```\n    # not a heading\n    ```']) {
    const b = briefing({ actions: `**Read for yourself**\n${f}\n- AFTER: read it.` });
    assert.match(sectionText(b, 'actions')!, /AFTER: read it\.$/, f);
  }
});

test('with CRLF line ends, a fence still closes: an old briefing posts without its input for the body, and a new one keeps its addendum', () => {
  const crlf = (t: string) => t.replace(/\r?\n/g, '\r\n');
  const block = '```sh\nnpm test\n```';
  const old = crlf(OLD_CODE.replace('ASSURANCE-OLD', block));
  assert.doesNotMatch(postedText(old), /What collaborators need to know|SUGGESTED-BODY-OPENING/);
  assert.match(postedText(old), /## Risks and what to watch\r\nRISKS-OLD/, 'the text keeps its line ends');
  const fresh = crlf(briefing({ actions: `**Read for yourself**\n${block}\n- AFTER: read it.` }));
  assert.match(sectionText(fresh, 'actions')!, /AFTER: read it\.$/);
  assert.doesNotMatch(shownText(fresh, 'short', 'demo.4'), /VALIDATION-NEW/);
});

test('a briefing has two sections; a key from before still names its section for what was stored', () => {
  assert.deepEqual(SECTIONS.map((s) => [s.key, s.title]), [['disagree', 'Where I disagree'], ['bigger', 'The bigger picture']]);
  assert.equal(sectionTitle('summary'), 'Summary');
  assert.equal(sectionTitle('insight'), 'The key insight');
  assert.equal(sectionTitle('actions'), 'Action Items');
  assert.equal(sectionTitle('judgment'), 'Judgment calls');
  assert.equal(sectionTitle('trials'), 'The reader trials');
  // Questions count by section, new keys first, then old ones, as stored.
  assert.deepEqual(bySectionOf(['open', 'actions', 'judgment', 'actions', 'says', 'summary', null]),
    [['Summary', 1], ['Action Items', 2], ['Judgment calls', 1], ["Questions the advisor couldn't settle", 1], ['What the docs now say, and for whom', 1]]);
});

test("case.md names the task's declared readers, and the other open tasks of the repository", () => {
  assert.deepEqual(readersLines(['A lead running several workspaces', 'A new user']), ['## Readers', '', 'The task declares these readers:', '', '- A lead running several workspaces', '- A new user', '']);
  assert.deepEqual(readersLines([]), []);
  assert.deepEqual(openTasksLines([{ id: 'demo.5', title: 'Budgets', branch: 'feat/budget', state: 'in progress' }, { id: 'demo.6', title: '', branch: 'x', state: 'parked' }]),
    ['## Other open tasks in this repository', '', '- demo.5 "Budgets", branch feat/budget: in progress', '- demo.6, branch x: parked', '']);
  assert.match(openTasksLines([]).join('\n'), /\nNone\.\n/);
});

test('posted on the PR: a new briefing whole, addendum included; an old one without the section it wrote for the body', () => {
  assert.equal(postedText(REFERENCE), REFERENCE);
  assert.match(postedText(OLD_CODE), /## Questions the advisor couldn't settle\nOPEN-OLD/);
  assert.doesNotMatch(postedText(OLD_CODE), /What collaborators need to know|SUGGESTED-BODY-OPENING/);
});

test("at short depth the developer's copy leaves the validation addendum out, says where it is, and keeps its heading; other depths and old briefings show whole", () => {
  const short = shownText(full, 'short', 'demo.4');
  assert.doesNotMatch(short, /VALIDATION-NEW/);
  assert.match(short, /## Addendum: validation \(optional\)\nLeft out at short depth: `callboard briefing show demo\.4 --full` shows it, and the copy on the PR keeps it\.$/);
  assert.match(short, /## Action Items\n\*\*Review judgment calls\*\*/);
  assert.equal(shownText(full, 'normal', 'demo.4'), full);
  assert.equal(shownText(full, 'deep', 'demo.4'), full);
  assert.equal(shownText(full, null, 'demo.4'), full);
  assert.equal(shownText(OLD_CODE, 'short', 'demo.4'), OLD_CODE);
  // Something after the addendum stays.
  assert.match(shownText(`${full}\n\n# Appendix\nAfter.`, 'short', 'demo.4'), /--full` shows it, and the copy on the PR keeps it\.\n\n# Appendix\nAfter\.$/);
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
  kind: 'code', forDocs: '/h/cases/demo.4/for-docs.md',
};

test("the advisor's briefing: its role, its notes, the case, how to ask, the two sections and their limit, nothing to add, then the docs, memory, and stop", () => {
  const b = advisorBriefing({ client: 'acme', agentName: 'codex-advisor', worktree: k.checkout, memory: [{ id: 2, kind: 'asks', topic: 'tests', text: 'Asks what ran.' }], case: k });
  assert.match(b, /^You are the advisor for workspace acme in Callboard\. You are briefing the developer on Callboard task demo\.4 \("Retry budget"\) in initiative Demo/);
  assert.match(b, /Branch: feat\/retry \(base main\)\. Your worktree: \/r\/\.callboard-worktrees\/feat-retry-advisor, a detached checkout of the converged commit abc123 \(round 5\)\./);
  assert.match(b, /claude-author wrote it and codex-reviewer reviewed it; you are neither/);
  assert.match(b, /- N2 \[tests\] Asks what ran\./);
  assert.match(b, /\/h\/cases\/demo\.4\/diff\.patch/);
  assert.match(b, /callboard advisor ask --task demo\.4 "<question>"\n/);
  for (const s of SECTIONS) assert.ok(b.includes(`## ${s.title}\n`), s.title);
  assert.match(b, /At most 250 words in all, with nothing before the first section and no other section/);
  assert.match(b, /A doubt with evidence belongs here, however small it is/, 'short is no reason to leave a doubt out');
  assert.match(b, /Leave out a summary of the change, "wait for CI", "read this yourself"/);
  assert.match(b, /case\.md lists them/);
  assert.match(b, /Callboard may post it as a comment on the task's PR, where anyone who can read the repository sees it/);
  assert.match(b, /callboard briefing submit --task demo\.4 --file \/h\/advisors\/acme\/briefing-demo\.4\.md\n/);
  assert.match(b, /With neither section, write no file:\n {2}callboard briefing submit --task demo\.4 --nothing\n/);
  assert.doesNotMatch(b, /--depth|--no-docs|--kind code|TL;DR|[Aa]ddendum|Action Items/);
  assert.match(b, /Run no test suite, no type check, and no check command/);
  assert.match(b, /you may run one small experiment, with only the files it needs; undo it, and say what you ran/);
  assert.match(b, /to check the PR's text once the author has written it/);
  assert.match(b, /callboard advisor propose --task demo\.4 --kind <kind>/);
  assert.match(b, /callboard advisor propose --task demo\.4 --forget N<n>/);
  assert.match(b, /add --developer "<their words, quoted>": their word wins over any advisor's inference\. Never use it for what you inferred\./);
  assert.match(b, /You do not change them yourself: you propose a change, and the workspace's memory-maker, the one session that writes them, settles each proposal/);
  assert.doesNotMatch(b, /advisor remember|--over/);
  assert.match(b, /Never run callboard ask, callboard submit, callboard done, callboard derive, or callboard idea; the callboard advisor commands are your own/);
  assert.ok(b.indexOf('briefing submit') < b.indexOf('briefing docs'), 'the note for the docs after the briefing');
  assert.ok(b.indexOf('briefing docs') < b.indexOf('advisor propose'), 'then the proposals');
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
  assert.match(b, /callboard briefing submit --task demo\.4 --nothing\n[\s\S]*callboard briefing docs --task demo\.4 --file \S+for-docs\.md/, 'a standby session gets the same form');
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

test("the advisor's question reaches the author, and the answer comes back labeled as the author's", () => {
  const qp = advisorQuestionPrompt({ id: 7, qid: 3, taskId: 'demo.4', advisor: 'codex-advisor', for: 'briefing', question: 'Why three?' });
  assert.match(qp, /^\[callboard handoff H7\]\nThe developer's advisor, codex-advisor, is reading task demo\.4 for the developer, and asks you \(question A3\):\nWhy three\?\n/);
  assert.match(qp, /callboard advisor answer --task demo\.4 --question A3 "<answer>"/);
  const ap = advisorAnswerPrompt({ id: 8, qid: 3, taskId: 'demo.4', author: 'claude-author', question: 'Why three?', answer: 'Old workspace.', for: 'briefing' });
  assert.match(ap, /^\[callboard handoff H8\]\nclaude-author, the author of task demo\.4, answered your question A3\.\nQuestion: Why three\?\nAnswer: Old workspace\.\nIt is the author's report \(\[author\]\) unless you check it\. Continue the briefing\.$/);
  // Asked for the developer's question, or for the check: the author is told which, and the advisor where to go on.
  assert.match(advisorQuestionPrompt({ id: 7, qid: 4, taskId: 'demo.4', advisor: 'codex-advisor', for: { consult: 2 }, question: 'Why?' }),
    /codex-advisor, is answering a question the developer asked about task demo\.4 \(C2\), and asks you \(question A4\):\nWhy\?/);
  assert.match(advisorQuestionPrompt({ id: 7, qid: 5, taskId: 'demo.4', advisor: 'codex-advisor', for: { check: 6 }, question: 'Why?' }), /is checking the PR body the developer edited for task demo\.4 \(K6\)/);
  assert.match(advisorQuestionPrompt({ id: 7, qid: 6, taskId: 'demo.4', advisor: 'codex-advisor', for: { check: 7, look: true }, question: 'Why?' }), /is checking the PR's text you wrote for task demo\.4 \(K7\)/);
  assert.match(advisorAnswerPrompt({ id: 8, qid: 4, taskId: 'demo.4', author: 'a', question: 'q', answer: 'x', for: { consult: 2 } }), /Continue your answer to the developer's question C2\.$/);
});

test("the PR-body prompt quotes nothing from the briefing: the author writes the body from its own work", () => {
  const t: TaskCtx = { taskId: 'demo.4', title: 'Retry budget', initiative: 'Demo', goal: '', branch: 'feat/retry', base: 'main', brief: '', prefs: resolvePrefs([]), journal: false };
  const a = { id: 9, round: 5, commit: 'abc123', reviewer: 'codex-reviewer', stage: 'pr-body' as const, journal: 'none' as const, bodyFile: '/w/pr-bodies/x.md' };
  const reading = convergedPrompt(t, { ...a, advisor: true });
  assert.match(reading, /No PR is open yet\.\nThe developer's advisor reads the change while you write\. It may ask you something/);
  assert.doesNotMatch(reading, /\n> /);
  assert.equal(convergedPrompt(t, a), convergedPrompt(t, { ...a, advisor: false }));
  assert.doesNotMatch(convergedPrompt(t, a), /advisor/);
  // Both say how the text opens, whatever the skill says.
  for (const p of [reading, convergedPrompt(t, a)]) {
    assert.match(p, /opens with "## TL;DR": at most 3 sentences and 75 words/);
    assert.match(p, /"## To decide or check" comes next, one line per item/);
  }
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
  assert.match(p, /- \[left out\] each judgment call they must make, or behavior change, that the body leaves out, and what your briefing said when they saw it \(the item carries it\)\./);
  assert.match(p, /Never rewrite for style or suggest wording/);
  assert.match(p, /callboard advisor checked K3 --file \/h\/cases\/demo\.4\/check-K3\.md\n  With nothing to report: callboard advisor checked K3 --none|callboard advisor checked K3 --none/);
  assert.match(p, /With nothing to report, Callboard sends the developer's approval to the author at once/);
});

test("the look at the author's text says how long the question may wait for it, that nothing is the usual answer, and never asks for wording", () => {
  const p = lookPrompt({ id: 10, kid: 3, question: 7, task: 'demo.4', author: 'claude-author', findingsFile: '/h/check-K3.md' });
  assert.match(p, /^\[callboard handoff H10\]\nclaude-author asked the developer to approve the PR's text of task demo\.4 \(question Q7\)[^\n]*\(look K3\)[^\n]*callboard advisor item pr-body:Q7\n/);
  for (const tag of ['[unsupported]', '[overstated]', '[left out]']) assert.ok(p.includes(`- ${tag}`), tag);
  assert.match(p, /With nothing to report, which is the usual case: callboard advisor checked K3 --none\n/);
  assert.match(p, /never suggest wording/);
  assert.match(p, /may wait for you, for at most 15 minutes: be quick/);
  assert.doesNotMatch(p, /approval to the author|approve anyway/);
  assert.match(lookPrompt({ id: 10, kid: 3, question: 7, task: 'demo.4', author: 'a', findingsFile: '/f', itemFile: '/h/item-K3.md' }), /Read it: \/h\/item-K3\.md, which Callboard wrote for you/);
});

test('a question about a change that moved on says from which commit to which, and that the case was brought up to date', () => {
  const p = consultPrompt({ id: 9, cid: 4, item: { kind: 'briefing', id: 'demo.4' }, task: 'demo.4', question: 'q', answerFile: '/a', canAsk: null, moved: { from: 'a'.repeat(40), to: 'b'.repeat(40), round: 7 } });
  assert.match(p, /The change moved on since you read it: from commit a{10} to b{10}, which the review converged on \(round 7\)\. Callboard brought your case[^\n]*up to date/);
});

test('in a lane, a question or check names the file Callboard wrote the item to, since advisor item is refused there', () => {
  const c = consultPrompt({ id: 9, cid: 4, item: { kind: 'briefing', id: 'demo.4' }, task: 'demo.4', question: 'q', answerFile: '/h/cases/demo.4/answer-C4.md', canAsk: null, itemFile: '/h/cases/demo.4/item-C4.md' });
  assert.match(c, /Read what they are reading, as Callboard wrote it for you when it gave you this question: \/h\/cases\/demo\.4\/item-C4\.md\n/);
  assert.doesNotMatch(c, /callboard advisor item/);
  const k = checkPrompt({ id: 10, kid: 3, question: 7, task: 'demo.4', author: 'a', findingsFile: '/f', canAsk: false, itemFile: '/h/cases/demo.4/item-K3.md' });
  assert.match(k, /Read it, and the author's draft it started from: \/h\/cases\/demo\.4\/item-K3\.md, which Callboard wrote for you/);
  assert.doesNotMatch(k, /callboard advisor item/);
});

test("a session for the developer's questions starts with the item, its task's case, and the shared notes, then waits", () => {
  const { draft: _d, kind: _k, forDocs: _f, ...caseOf } = k;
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

test('case.md says what the developer already knows: their answers, when they last looked, the briefings before this one, and related notes', () => {
  const knows: Knows = {
    answered: 2, open: 1, added: '3 days ago', lastLooked: { ago: '2 hours ago', what: 'answered Q7' },
    earlier: [{ round: 3, ago: 'yesterday', read: true, docs: false }], related: [{ task: 'demo.2', title: 'Lanes', notes: [4, 6] }],
  };
  assert.deepEqual(knowsLines(knows), [
    'Their questions on this task: 2 answered, 1 still open; the brief and the answers are above.',
    'They last looked at this task 2 hours ago: answered Q7. It was added 3 days ago.',
    'You briefed them on this task before: round 3, yesterday, read. Say only what is new since.',
    'Your notes from briefings on other tasks of this repository: N4, N6 (demo.2, "Lanes").',
  ]);
  const none = knowsLines({ ...knows, answered: 0, open: 0, lastLooked: null, earlier: [], related: [] });
  assert.equal(none[0], 'Their questions on this task: none answered; the brief and the answers are above.');
  assert.match(none[1]!, /^They have not looked at this task since it was added, 3 days ago/);
  assert.equal(none[2], 'You have not briefed them on this task before.');
  // An earlier note for the docs is proposed at close too: only what is new goes in this one.
  assert.match(knowsLines({ ...knows, earlier: [{ round: 3, ago: 'yesterday', read: false, docs: true }] })[2]!, /round 3, yesterday, not read, with a note for the docs\. Say only what is new since\. Each note for the docs is proposed at close, so hand over only what is new since\.$/);
});

test("a docs task's briefing has the same two sections; its prompt says whose judgment the docs are, and that its reviewer edited it", () => {
  const b = advisorBriefing({ client: 'acme', agentName: 'codex-advisor', worktree: k.checkout, memory: [], case: { ...k, kind: 'docs' } });
  for (const s of SECTIONS) assert.ok(b.includes(`## ${s.title}\n`), s.title);
  assert.match(b, /This is a docs task.*The developer's own read is the final judgment/);
  assert.match(b, /codex-reviewer edited it/);
  assert.match(b, /every round, with the editor's reader trials in the rounds that ran them/);
  assert.match(b, /this task wrote docs, so only what it left out/);
  assert.doesNotMatch(b, /## Summary|--kind docs/);
});

test('with nothing to add, the line is one Callboard wrote', () => {
  assert.equal(NOTHING_TO_ADD, 'The advisor read the change, its brief, and its review, and has nothing to add.');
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
  assert.match(b, /With nothing for the docs, do nothing\./);
});
