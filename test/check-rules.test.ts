// Which check a round needs: AGENTS.md holds the rule (what the change's
// scope gives, src/core/scope.ts), and Callboard's prompts
// point authors and reviewers at the repository's rule without naming a
// command, since they serve every repository.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from './helpers.ts';
import { resolvePrefs } from '../src/core/prefs.ts';
import { briefing, catchUpPrompt, findingsPrompt, firstReviewPrompt, reReviewPrompt, type PartCtx, type TaskCtx } from '../src/core/prompts.ts';

const t: TaskCtx = { taskId: 'demo.1', title: 'T', initiative: 'I', goal: '', branch: 'feat/x', base: 'main', brief: 'Do it.', prefs: resolvePrefs([]), journal: false };
const part = (role: PartCtx['role']): PartCtx => ({ role, agentName: `claude-${role}`, worktree: '/w', context: [] });

test("the author's briefing and findings prompt ask for the repository's author-round check", () => {
  assert.match(briefing(t, part('author')), /Before you submit a revision or sign a round, run the check the repository's agent instructions \(AGENTS\.md or CLAUDE\.md\) ask of an author round, and say which tests ran\. The reviewer runs no tests: /);
  assert.match(findingsPrompt(t, part('author'), { id: 1, round: 2, commit: 'c0ffee', reviewer: 'r' }), /3\. Commit your fixes, run the check your repository asks of an author round, then sign one round:\n/);
});

test('every review request says the reviewer runs no tests and judges the evidence, whatever the repository\'s instructions say', () => {
  const p = part('reviewer');
  const line = /Run no test suite, no quick check, and none of the author's tests again, whatever the repository's agent instructions \(AGENTS\.md or CLAUDE\.md\) ask of a reviewer\. [^\n]*\nWrite exactly one round:/;
  const prompts = {
    first: firstReviewPrompt(t, p, { id: 1, revision: 'c0ffee', commit: 'c0ffee', inputs: [], note: '' }),
    again: reReviewPrompt(t, p, { id: 2, round: 3, repliesTo: 2, commit: 'c0ffee', priorRounds: [2], author: 'a' }),
    'catch-up': catchUpPrompt(t, p, { id: 3, round: 4, reviewed: 'c0ffee', tip: 'decade' }),
  };
  for (const [name, text] of Object.entries(prompts)) assert.match(text, line, name);
  for (const [name, text] of Object.entries(prompts)) assert.doesNotMatch(text, /npm run|before --verdict converged/, name);
});

test("AGENTS.md: every round runs what the change's scope gives, the docs and console-page rules are cases of it, and check:quick is a script", () => {
  const agents = readFileSync(join(ROOT, 'AGENTS.md'), 'utf8').replace(/\s+/g, ' ');
  assert.match(agents, /Which check a round needs: what the change's scope gives\./);
  assert.match(agents, /docs \(`docs\/`, `\*\.md` outside `src\/` and `test\/`, and the license files at the top\), the console page \(`src\/console\.html` and `src\/board\.ts`, the board only it reads\), and unit and CLI tests need the quick check with no end-to-end file/);
  assert.match(agents, /An author round needs `npm run check:quick` to pass; with no files named it runs the files the scope gives\./);
  assert.match(agents, /The reviewer runs no test suite, no quick check, and none of the author's tests again/);
  assert.match(agents, /Where `check\.full` is `ci`/);
  assert.doesNotMatch(agents, /The reviewer runs it before converging|Before signing `--verdict converged`, it runs/);
  assert.match(agents, /Before merging, the lead runs what the `Check` line says the PR's change needs, measured from the PR's base as last polled, on the PR merged with current main/);
  assert.match(agents, /against its merge base with the task's base branch, main unless the task names another/);
  assert.doesNotMatch(agents, /A docs-only commit .* needs only `npm run check:quick`/, 'the docs rule is a case of the scope, not prose of its own');
  assert.doesNotMatch(agents, /must pass before you sign an author round/);
  const scripts = (JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as { scripts: Record<string, string> }).scripts;
  assert.equal(scripts['check:quick'], 'node --disable-warning=ExperimentalWarning test/run.ts --quick');
});

// Every session loads AGENTS.md whole, so what only some sessions need is in
// docs/agents/, and AGENTS.md says when to read each file.
const AGENTS_LIMIT = 15_000;

test('AGENTS.md, which every session loads, stays under its limit', () => {
  assert.equal(readFileSync(join(ROOT, 'CLAUDE.md'), 'utf8').trim(), '@AGENTS.md', 'CLAUDE.md only imports AGENTS.md: text there is loaded too, and Codex never reads it');
  const size = readFileSync(join(ROOT, 'AGENTS.md'), 'utf8').length;
  assert.ok(size <= AGENTS_LIMIT, `AGENTS.md has ${size} characters, over its limit of ${AGENTS_LIMIT}: put what only some sessions need in a file of docs/agents/`);
});

test('AGENTS.md names each file of docs/agents/, and none that is not there', () => {
  const named = readFileSync(join(ROOT, 'AGENTS.md'), 'utf8').match(/docs\/agents\/[\w-]+\.md/g) ?? [];
  assert.deepEqual([...new Set(named)].sort(), readdirSync(join(ROOT, 'docs/agents')).map((f) => `docs/agents/${f}`).sort());
});

test('the author is told that a plan goes to the reviewer with submit --plan, never the harness\'s plan view, and waits for no approval of it', () => {
  const text = briefing(t, part('author'));
  assert.match(text, /plan before any code[^\n]*callboard submit --task demo\.1 --revision <commit> --plan/);
  assert.match(text, /never in your harness's own plan view/);
  assert.match(text, /Do not wait for the developer to approve the plan/);
});

test('every kind of review request says when the revision is a plan', () => {
  const p = part('reviewer');
  const requests = (plan: boolean) => [
    firstReviewPrompt(t, p, { id: 1, revision: 'c0ffee', commit: 'c0ffee', inputs: [], note: '', plan }),
    reReviewPrompt(t, p, { id: 2, round: 3, repliesTo: 2, commit: 'c0ffee', priorRounds: [2], author: 'a', plan }),
    catchUpPrompt(t, p, { id: 3, round: 4, reviewed: 'c0ffee', tip: 'decade', plan }),
  ];
  for (const text of requests(true)) assert.match(text, /This revision is a plan: [^\n]*--verdict converged sends the author on to implement it/);
  for (const text of requests(false)) assert.doesNotMatch(text, /is a plan/);
});
