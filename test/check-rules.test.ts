// Which check a round needs: AGENTS.md holds the rule (a quick check each
// round, the full check before a converged verdict), and Callboard's prompts
// point authors and reviewers at the repository's rule without naming a
// command, since they serve every repository.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from './helpers.ts';
import { resolvePrefs } from '../src/core/prefs.ts';
import { briefing, catchUpPrompt, findingsPrompt, firstReviewPrompt, reReviewPrompt, type PartCtx, type TaskCtx } from '../src/core/prompts.ts';

const t: TaskCtx = { taskId: 'demo.1', title: 'T', initiative: 'I', goal: '', branch: 'feat/x', base: 'main', brief: 'Do it.', prefs: resolvePrefs([]), journal: false };
const part = (role: PartCtx['role']): PartCtx => ({ role, agentName: `claude-${role}`, worktree: '/w', context: [] });

test("the author's briefing and findings prompt ask for the repository's author-round check", () => {
  assert.match(briefing(t, part('author')), /Before you submit a revision or sign a round, run the check the repository's agent instructions \(AGENTS\.md or CLAUDE\.md\) ask of an author round, and say which tests ran\.\n/);
  assert.match(findingsPrompt(t, part('author'), { id: 1, round: 2, commit: 'c0ffee', reviewer: 'r' }), /3\. Commit your fixes, run the check your repository asks of an author round, then sign one round:\n/);
});

test('every review request says the full check comes before a converged verdict, and a failure is a finding', () => {
  const p = part('reviewer');
  const line = /Check the commit as the repository's agent instructions \(AGENTS\.md or CLAUDE\.md\) say\. Where they keep a full check for convergence, run it on this exact commit before --verdict converged, unless this request shows a passing recorded check of it; a failure there is a finding\.\nWrite exactly one round:/;
  const prompts = {
    first: firstReviewPrompt(t, p, { id: 1, revision: 'c0ffee', commit: 'c0ffee', inputs: [], note: '' }),
    again: reReviewPrompt(t, p, { id: 2, round: 3, repliesTo: 2, commit: 'c0ffee', priorRounds: [2], author: 'a', inputs: [] }),
    'catch-up': catchUpPrompt(t, p, { id: 3, round: 4, reviewed: 'c0ffee', tip: 'decade' }),
  };
  for (const [name, text] of Object.entries(prompts)) assert.match(text, line, name);
  for (const [name, text] of Object.entries(prompts)) assert.doesNotMatch(text, /npm run/, `${name}: no repository's command`);
});

test("AGENTS.md: an author round passes the quick check, the reviewer runs the full check before converging (not on a docs-only or console-page-only change), and check:quick is a script", () => {
  const agents = readFileSync(join(ROOT, 'AGENTS.md'), 'utf8').replace(/\s+/g, ' ');
  assert.match(agents, /An author round needs `npm run check:quick` to pass, naming the end-to-end files that cover the change/);
  assert.match(agents, /Before signing `--verdict converged`, it runs the full `npm run check` on that exact commit\. A failure there is a finding, not a convergence\./);
  assert.match(agents, /A docs-only commit .* needs only `npm run check:quick`, from either side\./);
  assert.match(agents, /A change to the console page only .* needs only `npm run check:quick`, from either side, with no end-to-end files named\. The reviewer converges on it without the full check, and the lead merges it on a quick check of the PR merged with current main/);
  assert.match(agents, /Before merging, the lead runs the full check of the PR merged with current main/);
  assert.doesNotMatch(agents, /must pass before you sign an author round/);
  const scripts = (JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as { scripts: Record<string, string> }).scripts;
  assert.equal(scripts['check:quick'], 'node --disable-warning=ExperimentalWarning test/run.ts --quick');
});
