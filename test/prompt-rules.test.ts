// The end-to-end tests' fake agents act on a prompt by a rule that matches
// its words (test/fake-agent.ts). A prompt reworded past a rule leaves its
// agent with "no rule", which shows only when that end-to-end file runs. Here
// every rule is held against every prompt Callboard can make, in seconds: a
// rule no prompt matches any more is named, with its file.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import ts from 'typescript';
import * as advisor from '../src/core/advisor.ts';
import * as docs from '../src/core/docs.ts';
import { resolvePrefs } from '../src/core/prefs.ts';
import * as prompts from '../src/core/prompts.ts';
import type { OwedRebase } from '../src/core/stackwork.ts';
import * as writer from '../src/core/writer.ts';
import { ROOT } from './base.ts';
import { testFiles } from './suite.ts';

/** Words the tests themselves type, answer, or say to an agent, which a rule may match too: no prompt of Callboard's own has them. */
const TYPED = ['are you there?', 'Put it in the report and signal done.', 'The progress one', 'Write the report and signal done.', 'Use British spelling.'];
/** What the tests' handoff notes say, which a resumed session's briefing quotes. */
const NOTES = ['NOTE-author: the draft is half done', 'NOTE-author: in the lane', 'NOTE-reviewer: in the lane'];

const t: prompts.TaskCtx = {
  taskId: 'demo.1', title: 'T', initiative: 'I', goal: '', branch: 'feat/x', base: 'main', brief: 'Do it.', prefs: resolvePrefs([]), journal: true, pair: true, check: 'npm run check',
};
const part = (role: prompts.PartCtx['role']): prompts.PartCtx => ({ role, agentName: `fake-${role}`, worktree: '/w', context: [] });
const url = 'https://github.com/o/r/pull/7';
const pr = { number: 7, url };
const at = { id: 1, round: 2, commit: 'c0ffee' };
const scheduled = (schedule: string, cadence: string): prompts.TaskCtx => ({ ...t, scheduled: {
  schedule, cadence, due: '2026-12-31', window: { since: '2026-12-30', until: '2026-12-31', previous: null }, policy: 'auto-merge', solo: true, missed: 0,
} });
const rebase: OwedRebase = { move: 1, old: 'a1', onto: 'b2', cut: 'c3', why: 'demo.1 changed.', changed: { commits: ['abc1234 Subject'], files: ['a.ts'] }, conflicts: [] };
const failed = { id: 1, number: 7, url, repo: 'o/r', head: 'c0ffee', failing: [{ name: 'check', run: '9' }] };
const resume = (o: Partial<prompts.ResumeCtx>): prompts.ResumeCtx => ({ ended: 'was ended when the developer parked the task at 14:05', note: null, known: [], owed: [], waiting: 0, ...o });

const k: advisor.CaseCtx = {
  taskId: 'demo.1', title: 'T', initiative: 'I', goal: '', branch: 'feat/x', base: 'main', round: 2, commit: 'c0ffee', author: 'fake-author', reviewer: 'fake-reviewer',
  checkout: '/w', caseDir: '/c', stack: '/c/stack', draft: '/c/briefing.md', kind: 'code', forDocs: '/c/for-docs.md',
};
const adv = { client: 'acme', agentName: 'fake-advisor', worktree: '/w', memory: [] };
const talk = { item: 'overview:O1', caseOf: k };
const text = { id: 1, kid: 1, question: 1, task: 'demo.1', author: 'fake-author', findingsFile: '/f' };
const asked: advisor.AskedFor[] = ['briefing', { consult: 1 }, { check: 1 }, { check: 1, look: true }];
const question = { id: 1, qid: 1, taskId: 'demo.1', question: 'Why?' };
const items: advisor.Item[] = [...advisor.ITEM_KINDS].map((kind) => ({ kind, id: { briefing: 'demo.1', brief: 'demo.1', report: 'R1', 'pr-body': 'Q1', idea: 'I1', overview: 'O1' }[kind] }));
const overview = { id: 1, oid: 1, reading: 1, version: 0, task: 'demo.1', dir: '/c', svg: false, after: false, asked: false, moved: false, again: null };

const input = (kind: writer.InputKind): writer.InputFacts => ({ id: 1, kind, text: 'x', created: '2026-12-31', repo: '/r', idea: kind === 'idea'
  ? { id: 'I1', title: 'T', status: 'open', brief: null, briefPath: null, source: null, initiative: null, answers: [] } : null });
const wrote = (i: writer.InputFacts | null) => writer.writerBriefing({
  client: 'acme', agentName: 'fake-writer', worktree: '/w', ownTask: 'writer-acme', memory: [], input: i, briefFile: '/b', initiatives: [], tracked: [], started: [], asked: [], waiting: 0,
});

/** Every function that makes a prompt, by name, with the prompts it makes in each of its forms. */
const PROMPTS: Record<string, string[]> = {
  restackPrompt: [prompts.restackPrompt(t, { id: 1, rebase, pr })],
  briefingFilePrompt: [prompts.briefingFilePrompt('/b.md')],
  workerBriefing: [prompts.workerBriefing(t, part('worker')), prompts.workerBriefing(scheduled('nightly', 'every day after 06:00 UTC'), part('worker')), prompts.workerBriefing(scheduled('weekly', 'every Monday'), part('worker'))],
  briefing: [
    prompts.briefing(t, part('author')), prompts.briefing(t, part('reviewer')),
    ...NOTES.map((n) => prompts.briefing(t, part('author'), resume({ note: { text: n, at: '14:04' }, owed: [{ id: 3, kind: 'first-review' }] }))),
    prompts.briefing(t, part('author'), resume({})), prompts.briefing(t, part('author'), resume({ ended: 'ended unexpectedly at 14:05' })),
  ],
  firstReviewPrompt: [prompts.firstReviewPrompt(t, part('reviewer'), { ...at, revision: 'c0ffee', inputs: [], note: '' })],
  reReviewPrompt: [2, null].map((round) => prompts.reReviewPrompt(t, part('reviewer'), { ...at, round, repliesTo: 1, priorRounds: [1], author: 'fake-author' })),
  catchUpPrompt: [true, false].map((named) => prompts.catchUpPrompt(t, part('reviewer'), { id: 1, round: 2, reviewed: 'a1', tip: 'b2', named })),
  findingsPrompt: [prompts.findingsPrompt(t, part('author'), { ...at, reviewer: 'fake-reviewer' })],
  submitPrompt: [prompts.submitPrompt(t, { ...at, submitted: null })],
  implementPrompt: [prompts.implementPrompt(t, { ...at, reviewer: 'fake-reviewer' })],
  answerPrompt: [prompts.answerPrompt(t, { id: 1, qid: 1, question: 'Which?', answer: 'That.' })],
  prBodyAnswerPrompt: [true, false].map((approved) => prompts.prBodyAnswerPrompt(t, { id: 1, qid: 1, question: 'Ready?', answer: 'open it', approved })),
  noPrAnswerPrompt: [prompts.noPrAnswerPrompt(t, { id: 1, answer: 'Do it.' })],
  goOnPrompt: [true, false].map((limit) => prompts.goOnPrompt({ id: 1, task: 'demo.1', error: 'x', limit })),
  stackNotePrompt: [prompts.stackNotePrompt({ id: 1, below: 'demo.1', branch: 'feat/y', what: 'demo.1 is parked' })],
  signalRejectedPrompt: Object.values(prompts.SIGNAL_WORDS).map((w) => prompts.signalRejectedPrompt({ id: 1, task: null, to: null, reason: 'x', ...w })),
  messagePrompt: [prompts.messagePrompt({ id: 1, message: 1, from: { agent: 'fake-author', role: 'author', task: 'demo.1', participant: 'demo.1.author' }, text: 'x', edited: false, by: null, toTask: 'demo.2' })],
  messageOutcomePrompt: (['delivered', 'declined', 'undelivered'] as const).map((outcome) => prompts.messageOutcomePrompt({ id: 1, message: 1, to: 'demo.2.author', agent: 'fake-author', outcome, reason: null, edited: null, by: null })),
  convergedPrompt: [
    prompts.convergedPrompt(t, { ...at, reviewer: 'fake-reviewer', stage: 'pr-body', drafting: true, advisor: true }),
    prompts.convergedPrompt(t, { ...at, reviewer: 'fake-reviewer', stage: 'pr-body', renew: { question: 1, words: 'was written for commit a1', copy: null } }),
    prompts.convergedPrompt(t, { ...at, reviewer: 'fake-reviewer', stage: 'journal', entries: ['docs/journal/x.md'], pr }),
    prompts.convergedPrompt(t, { ...at, reviewer: 'fake-reviewer', stage: 'private', places: ['a commit message'] }),
  ],
  prMergedPrompt: [prompts.prMergedPrompt(t, { id: 1, ...pr, sha: 'a1' })],
  checksPrompt: [prompts.checksPrompt(t, failed), prompts.checksPrompt(t, { ...failed, base: { ref: 'main', commit: 'b2' } })],
  conflictPrompt: [null, 'a rule'].map((linear) => prompts.conflictPrompt(t, { id: 1, ...pr, old: 'a1', linear })),
  parkNotePrompt: [prompts.parkNotePrompt(t, { id: 1, reason: null, until: '14:05' })],
  advisorBriefing: [k, null].map((c) => advisor.advisorBriefing({ ...adv, case: c })).concat(advisor.advisorBriefing({ ...adv, case: null, conversation: talk })),
  takePrompt: [advisor.takePrompt({ id: 1, ...adv, memoryNow: null, case: k, conversation: null }), advisor.takePrompt({ id: 1, ...adv, memoryNow: null, case: null, conversation: talk })],
  advisorQuestionPrompt: asked.map((f) => advisor.advisorQuestionPrompt({ ...question, advisor: 'fake-advisor', for: f })),
  advisorAnswerPrompt: asked.map((f) => advisor.advisorAnswerPrompt({ ...question, author: 'fake-author', answer: 'So.', for: f })),
  consultPrompt: items.map((item) => advisor.consultPrompt({ id: 1, cid: 1, item, task: 'demo.1', question: 'Why?', answerFile: '/a', canAsk: null })),
  checkPrompt: [advisor.checkPrompt({ ...text, canAsk: true })],
  lookPrompt: [true, false].map((alone) => advisor.lookPrompt({ ...text, alone })),
  secondLookPrompt: [advisor.secondLookPrompt({ ...text, fixed: [{ name: 'B1.1', text: 'x', words: 'fixed' }], from: 'a1', to: 'b2', moved: true })],
  overviewPrompt: [0, 1].map((version) => advisor.overviewPrompt({ ...overview, version })),
  pointsPrompt: [advisor.pointsPrompt({ id: 1, taskId: 'demo.1', question: 1, points: [{ name: 'B1.1', text: 'x' }] })],
  memoryMakerStart: [advisor.memoryMakerStart(adv)],
  proposalsPrompt: [advisor.proposalsPrompt({ id: 1, client: 'acme', memory: [], batch: [] })],
  writerBriefing: [wrote(null), ...writer.INPUT_KINDS.map((kind) => wrote(input(kind)))],
  docsReturnText: (['behavior-change', 'skills'] as const).map((kind) => docs.docsReturnText({ kind, detail: 'x', note: null }, 'author', t, 'fake-author')),
};

interface Rule {
  file: string;
  line: number;
  /** The rule's pattern; null when it is no plain string, which this test cannot read. */
  match: string | null;
}

/** Every `match` of a fake agent's script in the end-to-end tests and the helpers they share. */
function rules(): Rule[] {
  const files = [...testFiles(ROOT).filter((f) => basename(f).startsWith('e2e-')), 'test/helpers.ts', 'test/briefing-fixtures.ts'];
  return files.flatMap((f) => {
    const src = ts.createSourceFile(f, readFileSync(join(ROOT, f), 'utf8'), ts.ScriptTarget.Latest);
    const out: Rule[] = [];
    const visit = (n: ts.Node) => {
      if ((ts.isPropertyAssignment(n) || ts.isShorthandPropertyAssignment(n)) && ts.isIdentifier(n.name) && n.name.text === 'match') {
        const v = ts.isPropertyAssignment(n) ? n.initializer : null;
        out.push({ file: f, line: src.getLineAndCharacterOfPosition(n.getStart(src)).line + 1, match: v && ts.isStringLiteralLike(v) ? v.text : null });
      }
      ts.forEachChild(n, visit);
    };
    visit(src);
    return out;
  });
}

/** A pattern with the numbers of what a test names (demo\.2, C3) left open: a prompt here has others. */
const anyNumber = (p: string) => p.replace(/\bdemo\\\.\d+/g, 'demo\\.\\d+').replace(/\b([A-Z])\d+\b/g, '$1\\d+');

/** What is wrong with a rule, or null: each of its alternatives has to match a prompt, as one that no longer does leaves its agent with no rule for what it was written for. */
function outdated(match: string, all: readonly string[]): string | null {
  const left = match.split('|').filter((p) => !all.some((x) => new RegExp(anyNumber(p)).test(x)));
  return left.length ? left.map((p) => `'${p}'`).join(' and ') : null;
}

test('every function that makes a prompt is rendered here', () => {
  const made = [prompts, advisor, docs, writer].flatMap((m) => Object.entries(m)).filter(([n, v]) => typeof v === 'function' && /(?:Prompt|^briefing|Briefing|Start|ReturnText)$/.test(n)).map(([n]) => n);
  assert.deepEqual(Object.keys(PROMPTS).sort(), made.sort(), 'add a new one to PROMPTS, in each of its forms');
});

test('every rule of an end-to-end test\'s fake agent matches a prompt Callboard makes, or words the tests type', () => {
  const all = [...Object.values(PROMPTS).flat(), ...TYPED];
  const found = rules();
  assert.ok(found.length > 150, `the rules are read: ${found.length}`);
  const wrong = found.flatMap(({ file, line, match }) => {
    if (match === null) return [`${file}:${line}: the rule is no plain string, so this test cannot hold it against the prompts: write it out`];
    const o = outdated(match, all);
    return o ? [`${file}:${line}: no prompt matches ${o} any more: match the prompt's present words (or, for words a test types, add them to TYPED here)`] : [];
  });
  assert.deepEqual(wrong, []);
});

test('a rule is outdated once one of its alternatives matches nothing, whatever the others match', () => {
  const all = ['fake-author submitted a revision of feat/x', 'fake-author replied in round 3'];
  assert.equal(outdated('submitted a revision of', all), null);
  assert.equal(outdated('answered in round|submitted a revision of', all), "'answered in round'");
  assert.equal(outdated('Review request for task demo\\.2', ['Review request for task demo.1: branch']), null, 'whatever the task\'s number');
  assert.equal(outdated('question C3\\)', ['(question C1)']), null);
});
