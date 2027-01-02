// The pieces behind post-convergence prompts and the PR watcher, without
// tmux: finding private names, reading a gh poll, the privacy.names
// preference, journal entry status, and the prompt texts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { placesSummary, redact, scanDiff, logRecords, scanMessages, scanPaths, scanText } from '../src/core/privacy.ts';
import { scanBranch } from '../src/privacy.ts';
import { execFileSync } from '../src/spawn.ts';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tempDir } from './helpers.ts';
import { parsePrUrl, prSummary, readHumanAt, readPoll, unsureAuthors } from '../src/prwatch.ts';
import { maskedValue, prefKey, privateNames, renderPrefs, resolvePrefs } from '../src/core/prefs.ts';
import { changedSince, entryPrs, entryStatus } from '../src/followup.ts';
import { briefing, checksPrompt, convergedPrompt, conflictPrompt, prBodyAnswerPrompt, prBodyQuestion, type TaskCtx } from '../src/core/prompts.ts';
import { openDb } from '../src/db.ts';
import { setPref } from '../src/prefs.ts';
import { all } from '../src/store.ts';
import type { PrRow } from '../src/store.ts';

test('a private name is found in added lines, new paths, commit messages, and files, case-insensitively, and places never repeat it', () => {
  const diff = [
    'diff --git a/a.md b/a.md', '--- a/a.md', '+++ b/a.md', '@@ -3,0 +4,2 @@', '+fine', '+For ZANZIBAR only',
    '@@ -10 +12 @@', '-removed zanzibar', '+kept',
    'diff --git a/x b/zanzibar-notes.md', 'similarity index 90%', 'rename from x', 'rename to zanzibar-notes.md',
    '--- a/x', '+++ b/zanzibar-notes.md',
    'diff --git a/gone.md b/gone.md', '--- a/gone.md', '+++ /dev/null', '@@ -1 +0,0 @@', '-zanzibar',
  ].join('\n');
  const hits = scanDiff(diff, ['Zanzibar']);
  // A name in a path is redacted, so the place can be shown where the name may not.
  assert.deepEqual(hits.map((h) => h.place), ['a.md:5']);
  assert.deepEqual(scanDiff('diff --git a/Z b/Z\n--- /dev/null\n+++ b/docs/Zanzibar/plan.md\n@@ -0,0 +1 @@\n+zanzibar\n', ['Zanzibar']).map((h) => h.place),
    ['docs/<private>/plan.md:1']);
  assert.deepEqual(scanPaths('a.md\0docs/Zanzibar/plan.md\0zanzibar.png\0', ['Zanzibar']).map((h) => h.place), ['the path docs/<private>/plan.md', 'the path <private>.png']);
  assert.equal(redact('github.com/acme/ZANZIBAR-site', ['Zanzibar']), 'github.com/acme/<private>-site');
  assert.ok(hits.every((h) => h.name === 'Zanzibar'));
  assert.deepEqual(scanMessages([['aaaaaaaaaa', 'Fix it\n'], ['bbbbbbbbbb', 'Ship for zanzibar\n']], ['Zanzibar']).map((h) => h.place), ['the message of commit bbbbbbb']);
  assert.deepEqual(scanText('body.md', 'one\nzanzibarian two\n', ['Zanzibar']).map((h) => h.place), ['body.md:2']);
  assert.deepEqual(scanText('/w/pr-bodies/zanzibar.md', 'Zanzibar\n', ['Zanzibar']).map((h) => h.place), ['/w/pr-bodies/<private>.md:1']);
  assert.equal(placesSummary([{ place: 'a:1', name: 'x' }, { place: 'a:1', name: 'y' }, { place: 'b:2', name: 'x' }, { place: 'c:3', name: 'x' }, { place: 'd:4', name: 'x' }]), 'a:1, b:2, c:3, and 1 more place');
});

test('a private name is hidden wherever it is found, whatever its letters do in lower case, and nothing else is', () => {
  const long = '\u0130stanbul'.toLowerCase();
  for (const [text, names, want] of [
    [`\u0130x ${long}.`, ['\u0130stanbul'], '\u0130x <private>.'],
    ['\u0130x \u0130STANBUL.', [long], '\u0130x <private>.'],
    ['for \u{10428}cme', ['\u{10400}cme'], 'for <private>'],
    ['\u039f\u0394\u039f\u03a3 \u03bf\u03b4\u03bf\u03c3 \u03bf\u03b4\u03bf\u03c2', ['\u03bf\u03b4\u03bf\u03c2'], '<private> <private> <private>'],
    ['Acme Corp, acmeACME', ['acme', 'Acme Corp'], '<private>, <private><private>'],
    ['x abcd y', ['abc', 'bcd'], 'x <private> y'],
    ['For Anna K and AnnaAnnaAnna.', ['AnnaAnna'], 'For Anna K and <private>.'],
    ['Partner AsterAsterA.', ['AsterA'], 'Partner <private>.'],
    ['my private acme', ['private', 'acme'], 'my <private> <private>'],
    ['none here', ['acme', ''], 'none here'],
  ] as const) {
    assert.equal(redact(text, names), want);
  }
});

test('a git log that is not whole records is never taken for one with nothing in it', () => {
  const [a, b] = ['a'.repeat(40), 'b'.repeat(40)];
  assert.deepEqual(logRecords(`${a}\0one\x01two\0${b}\0\0`, 2, 2), [[a, 'one\x01two'], [b, '']]);
  assert.deepEqual(logRecords('', 2, 0), []);
  for (const [log, n] of [['', 1], [`${a}\0one`, 1], [`${a}\0one\0${b}\0`, 2], [`${a}\0one\0`, 2], [`one\0${a}\0`, 1]] as const) assert.equal(logRecords(log, 2, n), null, JSON.stringify(log));
});

test('privacy.names takes a comma or line separated list, belongs to the global or workspace layer, and is shown only unscoped', () => {
  const check = (v: string) => prefKey('privacy.names').check(v);
  assert.equal(check(' Zanzibar, Atlantis ,\nZanzibar'), 'Zanzibar\nAtlantis');
  assert.throws(() => check(' , '), /at least one name/);
  assert.throws(() => check('Z'), /at least two characters/);
  assert.equal(maskedValue('privacy.names', 'Zanzibar\nAtlantis'), '2 names (shown only in callboard pref show with no scope)');
  assert.equal(maskedValue('notes', 'hi'), 'hi');
  const db = openDb(':memory:');
  assert.throws(() => setPref(db, { layer: 'repo', scope: '/r' }, 'privacy.names', 'Zanzibar'), /set only on a global or workspace layer/);
  db.exec("INSERT INTO clients (name) VALUES ('iop')");
  setPref(db, { layer: 'client', scope: 'iop' }, 'privacy.names', 'Zanzibar');
  const events = all<{ detail: string }>(db, "SELECT detail FROM events WHERE kind = 'pref-set'");
  assert.doesNotMatch(events.map((e) => e.detail).join('\n'), /Zanzibar/);
  const eff = resolvePrefs([{ layer: 'client', scope: 'iop', key: 'privacy.names', value: 'Zanzibar' }]);
  assert.deepEqual(privateNames(eff), ['Zanzibar']);
  const section = renderPrefs(eff, { journal: true });
  assert.match(section, /Before every push, run callboard private-check --task <this task>/);
  assert.doesNotMatch(section, /Zanzibar/);
});

test("a GitHub App's comment is a bot's by its type, which gh pr view leaves out and GraphQL gives", () => {
  // As gh 2.98 gave them for a PR whose only comment was Cloudflare's deploy App: its login has no [bot].
  const poll = JSON.stringify({
    state: 'OPEN', statusCheckRollup: [],
    latestReviews: [{ author: { login: 'maint' }, submittedAt: '2026-12-07T08:00:00Z' }],
    comments: [
      { author: { login: 'cloudflare-workers-and-pages' }, authorAssociation: 'NONE', createdAt: '2026-12-07T09:06:18Z' },
      { author: { login: 'renovate[bot]' }, createdAt: '2026-12-07T09:10:00Z' },
      { author: { login: 'me' }, createdAt: '2026-12-07T09:20:00Z' },
    ],
  });
  assert.deepEqual(unsureAuthors(poll, 'me'), ['maint', 'cloudflare-workers-and-pages'], "neither the developer's own nor spelled [bot]: only their type tells");
  assert.equal(readPoll(poll, 'me').humanAt, '2026-12-07T09:06:18Z', 'without the types, the App reads as a person');
  // gh api graphql --paginate --slurp: one answer per page of comments, as gh gave it for PR #7.
  const page = (comments: unknown[], reviews: unknown[] = []) => ({ data: { repository: { pullRequest: { comments: { nodes: comments }, latestReviews: { nodes: reviews } } } } });
  const typed = (pages: unknown[]) => readHumanAt(JSON.stringify(pages), 'me');
  const app = { createdAt: '2026-12-07T09:06:18Z', author: { __typename: 'Bot', login: 'cloudflare-workers-and-pages' } };
  const maint = { submittedAt: '2026-12-07T08:00:00Z', author: { __typename: 'User', login: 'maint' } };
  assert.equal(typed([page([app, { createdAt: '2026-12-07T09:07:00Z', author: null }], [maint])]), '2026-12-07T08:00:00Z',
    "the person's review, not the App's later comment, nor a deleted account's (author null)");
  assert.equal(typed([page([app]), page([{ createdAt: '2026-12-07T09:30:00Z', author: { __typename: 'User', login: 'cloudflare-workers-and-pages' } }])]), '2026-12-07T09:30:00Z',
    'every page; a User whose login an App also has is a person');
  assert.equal(typed([page([app, { createdAt: app.createdAt, author: { __typename: 'User', login: app.author.login } }])]), app.createdAt,
    'a User and a Bot sharing a login and a second: the User is still a person');
  assert.equal(typed([page([app, { createdAt: '2026-12-07T10:00:00Z', author: { __typename: 'User', login: 'me' } }])]), null, "neither the App nor the developer's own");
  assert.deepEqual(unsureAuthors(JSON.stringify({ comments: [{ author: { login: 'me' } }, { author: { login: 'ci[bot]' } }] }), 'me'), [], 'nothing to look up');
  assert.throws(() => readHumanAt('[{"data":{"repository":null}}]', 'me'), /no pull request/);
});

test('a gh poll reads as state, head and the branch and repository it is in, failing checks with their runs, conflicts, and human review activity', () => {
  const p = readPoll(JSON.stringify({
    state: 'OPEN', mergedAt: null, mergeCommit: null, headRefOid: 'abc', mergeable: 'CONFLICTING', reviewDecision: 'CHANGES_REQUESTED',
    headRefName: 'fix/x', headRepository: { name: 'demo' }, headRepositoryOwner: { login: 'someone' },
    statusCheckRollup: [
      { __typename: 'CheckRun', name: 'lint', status: 'COMPLETED', conclusion: 'SUCCESS' },
      { __typename: 'CheckRun', name: 'test', status: 'COMPLETED', conclusion: 'FAILURE', detailsUrl: 'https://github.com/o/r/actions/runs/77/job/1' },
      { __typename: 'StatusContext', context: 'ci/legacy', state: 'ERROR', targetUrl: 'https://ci.example/1' },
    ],
    latestReviews: [{ author: { login: 'renovate[bot]' }, submittedAt: '2026-11-29T12:00:00Z' }, { author: { login: 'maint' }, submittedAt: '2026-11-29T09:00:00Z' }],
    comments: [{ author: { login: 'me' }, createdAt: '2026-11-29T13:00:00Z' }],
  }), 'me');
  assert.equal(p.checks, 'failing');
  assert.deepEqual(p.failing, [{ name: 'test', run: '77' }, { name: 'ci/legacy', run: null }]);
  assert.equal(p.humanAt, '2026-11-29T09:00:00Z', 'bots and the developer themself are not news');
  assert.equal(p.mergeable, 'CONFLICTING');
  assert.deepEqual([p.head, p.headRepo, p.headRef], ['abc', 'someone/demo', 'fix/x'], "a fork's head");
  const merged = readPoll(JSON.stringify({ state: 'MERGED', mergedAt: '2026-11-29T14:00:00Z', mergeCommit: { oid: 'def' }, statusCheckRollup: [] }), null);
  assert.equal(merged.mergeCommit, 'def');
  assert.equal(merged.checks, 'none');
  assert.deepEqual([merged.headRepo, merged.headRef], [null, null], 'not reported: unknown');
  assert.equal(readPoll(JSON.stringify({ state: 'OPEN', statusCheckRollup: [{ name: 't', status: 'IN_PROGRESS' }] }), null).checks, 'pending');
  assert.deepEqual(parsePrUrl('https://github.com/Acme/demo/pull/98'), { repo: 'acme/demo', number: 98 });
  assert.deepEqual(parsePrUrl('https://github.com/acme/demo/pull/98/files'), null);
  assert.equal(parsePrUrl('https://gitlab.com/acme/demo/-/merge_requests/1'), null);
  const db = openDb(':memory:');
  const row = { task_id: 'demo.1', url: 'https://github.com/acme/demo/pull/98', recorded_at: '2026-01-01T00:00:00.000Z', repo: 'acme/demo', number: 98, state: 'OPEN', checks: 'failing', mergeable: 'CONFLICTING', review_decision: 'CHANGES_REQUESTED', error: null } as PrRow;
  assert.equal(prSummary(db, row), 'PR #98 open · checks failing · conflicts with its base · changes requested');
  assert.equal(prSummary(db, { ...row, state: 'MERGED', merge_commit: '0123456789abcdef' }), 'PR #98 merged as 0123456789');
});

test('a journal entry is closed when its frontmatter says shipped or no-go', () => {
  assert.equal(entryStatus('---\nstatus: shipped\nopened: 2026-11-29\n---\n# X\n'), 'shipped');
  assert.equal(entryStatus('---\nopened: 2026-11-29\nstatus: "no-go"\n---\n'), 'no-go');
  assert.equal(entryStatus('# No frontmatter\nstatus: shipped\n'), null);
});

const t: TaskCtx = { taskId: 'cb.27', title: 'Prompts', initiative: 'M1', goal: '', branch: 'feat/x', base: 'main', brief: '', prefs: resolvePrefs([]), journal: true };

test('each prompt names the next command, and none asks the author to push or open the PR', () => {
  const base = { id: 9, round: 4, commit: 'c0ffee', reviewer: 'codex-reviewer' };
  const body = convergedPrompt(t, { ...base, stage: 'pr-body', journal: 'none', bodyFile: '/w/pr-bodies/feat-x.md' });
  assert.match(body, /^\[callboard handoff H9\]\nYour review converged: codex-reviewer signed round 4 on feat\/x \(commit c0ffee\) with verdict converged\. No PR is open yet\.\n/);
  assert.match(body, /callboard ask --task cb\.27 --kind pr-body --title "<the PR title>" --file \/w\/pr-bodies\/feat-x\.md "PR body for feat\/x is ready for your approval\. Approving it lets Callboard push feat\/x, open the PR with this title and body exactly/);
  assert.match(body, /Do not push, and do not open the PR: once the developer approves, Callboard does both/);
  assert.match(body, /name no workspace the work is for that you saw in your brief, your task, or the review thread/);
  // The check covers the listed names; the author is not sent looking for a list it cannot read (callboard workspace list is the developer's).
  assert.match(body, /That check already covers every name the developer marked private\./);
  assert.match(body, /You cannot list workspaces, and you need no list: do not look for one, only remove names you saw\./);
  const approved = prBodyAnswerPrompt(t, { id: 2, qid: 5, question: 'q', answer: 'open it', body: '/h/documents/Q5/v1-agent.md', approved: true });
  const comment = prBodyAnswerPrompt(t, { id: 2, qid: 5, question: 'q', answer: 'shorter, please', body: '/h/documents/Q5/v1-agent.md' });
  for (const prompt of [body, approved, comment]) {
    assert.doesNotMatch(prompt, /callboard workspace|workspace list|list of workspaces|which names count/);
    assert.doesNotMatch(prompt, /git push|gh pr create|gh pr edit|callboard pr --task/, 'Callboard pushes and opens the PR');
  }
  const allowed = { ...t, prefs: resolvePrefs([{ layer: 'global', scope: '', key: 'push.policy', value: 'allowed' }, { layer: 'global', scope: '', key: 'skills.pr-body', value: 'my-pr' }]) };
  assert.match(prBodyQuestion(allowed), /Approving it lets Callboard push feat\/x/, 'whatever the policy, Callboard pushes only once the body is approved');
  assert.match(convergedPrompt(allowed, { ...base, stage: 'pr-body', journal: 'closed' }), /with the my-pr skill/);
  assert.match(approved, /The developer approved it\. Callboard pushes feat\/x once its latest review has converged, and opens the PR with the approved title and body exactly \(\/h\/documents\/Q5\/v1-agent\.md\); you do nothing for it\./);
  assert.match(prBodyAnswerPrompt(t, { id: 2, qid: 6, question: 'q', answer: 'open it', approved: true, pr: { number: 3, url: 'u' } }), /Callboard sets the approved title and body on PR #3 \(u\)/);
  assert.match(comment, /The developer did not approve it: the answer is a comment\. Revise the body as it says, starting from \/h\/documents\/Q5\/v1-agent\.md/);
  assert.match(comment, /ask again the same way: callboard ask --task cb\.27 --kind pr-body --title "<the PR title>" --file <path>/);
  assert.match(checksPrompt(t, { id: 3, number: 3, url: 'u', repo: 'o/r', head: 'h', failing: [{ name: 'test', run: null }] }), /gh pr checks 3 --repo o\/r, then gh run view <run id> --repo o\/r --log-failed/);
  assert.match(checksPrompt(t, { id: 3, number: 3, url: 'u', repo: 'o/r', head: 'h', failing: [] }), /When the review converges, Callboard pushes it to the PR\./);
});

test('with drafts on, the author is told that Callboard publishes at convergence, before the approval', () => {
  const on = { ...t, pair: true, prefs: resolvePrefs([{ layer: 'client', scope: 'acme', key: 'pr.draft-at-convergence', value: 'on' }]) };
  assert.match(renderPrefs(on.prefs, on), /- Callboard pushes this task's branch and opens a draft PR once its review converges, before the developer approves the PR's title and body: never push it yourself\. Before any other push, ask/);
  const b = briefing(on, { role: 'author', agentName: 'a', worktree: '/w', context: [] });
  assert.match(b, /Callboard itself pushes feat\/x and opens a draft PR with placeholder text once the review converges, pushes each later revision whose review converges, and sets the title and body once the developer approves them: never push this branch or open its PR yourself\./);
  assert.match(b, /The branch is public from then on: add commits to it, and do not amend or rebase the ones pushed, since Callboard never force-pushes\./);
});

test('the private-name prompt rewrites from the commit where the branch forked, never from a base ref that may have moved on (review round 3, finding 1)', () => {
  const fork = 'f'.repeat(40);
  const text = convergedPrompt({ ...t, baseRef: 'origin/main' }, { id: 9, round: 4, commit: 'c0ffee', reviewer: 'r', stage: 'private', places: ['a commit message'], fork });
  assert.match(text, new RegExp(`for older ones, git reset --soft ${fork} \\(where the branch left what origin has of main\\) and commit again`));
  assert.doesNotMatch(text, /reset --soft (origin\/)?main/);
  // Not known here: the local base may hold the name too, so origin's is fetched first.
  const unknown = convergedPrompt(t, { id: 9, round: 4, commit: 'c0ffee', reviewer: 'r', stage: 'private', places: ['a commit message'] });
  assert.ok(unknown.includes('for older ones, git fetch origin main, then git reset --soft $(git merge-base origin/main HEAD) (where the branch left what origin has of main) and commit again'), unknown);
});

test('the approved PR body\'s answer says a conflict with the PR\'s base is reported, whatever base it is retargeted to, not that a rebase is needed (I106; review round 7)', () => {
  const approved = prBodyAnswerPrompt(t, { id: 2, qid: 5, question: 'q', answer: 'open it', body: '/h/documents/Q5/v1-agent.md', approved: true, pr: { number: 3, url: 'u' } });
  assert.match(approved, /tells you if the PR's checks fail, if it conflicts with its base, or when it merges/);
  assert.doesNotMatch(approved, /needs a rebase|conflicts with main/);
});

test('a conflicting PR is fixed by merging its base, pushed by Callboard as any revision; only a repository that keeps its history linear is rebased (I106)', () => {
  const merge = conflictPrompt(t, { id: 4, number: 3, url: 'u', old: 'abc', linear: null });
  assert.match(merge, /^\[callboard handoff H4\]\nPR #3 \(u\) now conflicts with main: changes merged into main after your last push\. The PR's head is abc\.\n/);
  assert.match(merge, /1\. git fetch origin, then git merge origin\/main, and resolve the conflicts in that one merge commit\. Do not rebase: the branch is pushed, and Callboard never force-pushes\.\n/);
  assert.match(merge, /3\. Submit the merged branch for review: callboard submit --task cb\.27 --revision HEAD --note "Merges origin\/main to resolve PR #3's conflicts; the resolution: git show --remerge-diff HEAD"\n/);
  assert.match(merge, /When the review converges, Callboard pushes it to the PR, as it does every converged revision\. Do not push it yourself\./);
  assert.doesNotMatch(merge, /rebase-of|force push/);
  // A PR retargeted to another branch than the task's base: the instructions name the PR's base as polled.
  const retargeted = conflictPrompt(t, { id: 4, number: 3, url: 'u', old: 'abc', linear: null, base: 'release' });
  assert.match(retargeted, /now conflicts with release: changes merged into release after your last push/);
  assert.match(retargeted, /git merge origin\/release/);
  assert.doesNotMatch(retargeted, /origin\/main/);
  const rebase = conflictPrompt(t, { id: 4, number: 3, url: 'u', old: 'abc', linear: 'its rules for main require linear history' });
  assert.match(rebase, /Rebase rather than merge: the repository keeps main's history linear \(its rules for main require linear history\), so a merge commit could not land\./);
  assert.match(rebase, /git rebase origin\/main/);
  assert.match(rebase, /--rebase-of abc/);
  assert.match(rebase, /needs a force push, which Callboard never makes: it asks the developer to push it\. Do not push it yourself\./);
});

test('the journal prompt comes once the PR is open, names the entry and the PR number for its prs:, never an index row', () => {
  const close = convergedPrompt(t, { id: 9, round: 4, commit: 'c0ffee', reviewer: 'r', stage: 'journal', entries: ['docs/journal/2026-11-29-x.md'], pr: { number: 12, url: 'https://github.com/o/r/pull/12' } });
  assert.match(close, /PR #12 \(https:\/\/github\.com\/o\/r\/pull\/12\) is open: Callboard pushed the reviewed commits to it\./);
  assert.match(close, /1\. In the frontmatter of docs\/journal\/2026-11-29-x\.md, set status to shipped \(or no-go\) and updated to today's date, and add 12 to prs, on one line: prs: \[12\] when it was empty\. Change nothing else/);
  assert.match(close, /2\. Commit only that, in one commit\.\n3\. Submit it, with no --note: callboard submit --task cb\.27 --revision HEAD\n/);
  assert.match(close, /Callboard checks the commit itself and pushes it to the PR, with no review\. Any other change, or a note, sends it to the reviewer first\. Do not push it yourself\./);
  assert.doesNotMatch(close, /record the result|catch-up|--quick/);
  const quick = convergedPrompt(t, { id: 9, round: 4, commit: 'c0ffee', reviewer: 'r', stage: 'journal', entries: ['a.md'], quick: true, pr: { number: 12, url: 'u' } });
  assert.match(quick, /3\. Run callboard check --task cb\.27 --quick on it: once that passes, the merge may not have to wait for CI to run again\.\n4\. Submit it/);
  const approved = prBodyAnswerPrompt(t, { id: 2, qid: 5, question: 'q', answer: 'open it', approved: true });
  for (const p of [close, approved]) assert.doesNotMatch(p, /README|index|row/i);
});

test("an entry's prs: lists the PR numbers its frontmatter names", () => {
  assert.deepEqual(entryPrs('---\nstatus: shipped\nprs: [61, 63]\n---\n'), [61, 63]);
  assert.deepEqual(entryPrs('---\nstatus: open\nprs: []  # once open\n---\n'), []);
  assert.deepEqual(entryPrs('# none\n'), []);
});

test('a merge commit is scanned for what its resolution added, not for what its parents already had', (t) => {
  const repo = tempDir(t);
  const git = (...a: string[]) => execFileSync('git', a, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const write = (f: string, text: string) => writeFileSync(join(repo, f), text);
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 't@example.invalid');
  git('config', 'user.name', 'T');
  write('a', 'a\n');
  git('add', '.');
  git('commit', '-qm', 'init');
  git('checkout', '-q', '-b', 'feat');
  write('b', 'b\n');
  git('add', '.');
  git('commit', '-qm', 'b');
  git('checkout', '-q', 'main');
  // The base already names it: published there, not this branch's doing.
  write('c', 'from Zanzibar\n');
  git('add', '.');
  git('commit', '-qm', 'c');
  git('checkout', '-q', 'feat');
  execFileSync('git', ['merge', '-q', '--no-ff', '--no-commit', 'main'], { cwd: repo, stdio: 'ignore' });
  write('resolution', 'for Zanzibar\n');
  git('add', '.');
  git('commit', '-qm', 'Merge main');
  const merge = git('rev-parse', '--short=7', 'HEAD');
  assert.deepEqual(scanBranch(repo, 'main', git('rev-parse', 'HEAD'), 'feat', ['Zanzibar']).map((h) => h.place), [`resolution:1 in commit ${merge}`]);

  // An octopus merge, which --remerge-diff skips while exiting 0: its first-parent diff is scanned instead.
  for (const side of ['side1', 'side2']) {
    git('checkout', '-q', '-b', side, 'main');
    write(side, `${side}\n`);
    git('add', '.');
    git('commit', '-qm', side);
  }
  git('checkout', '-q', 'feat');
  execFileSync('git', ['merge', '-q', '--no-ff', '--no-commit', 'side1', 'side2'], { cwd: repo, stdio: 'ignore' });
  write('octopus', 'also Zanzibar\n');
  git('add', '.');
  git('commit', '-qm', 'Merge the sides');
  assert.equal(git('rev-list', '--parents', '-n', '1', 'HEAD').split(' ').length, 4, 'three parents');
  const octopus = git('rev-parse', '--short=7', 'HEAD');
  assert.deepEqual(scanBranch(repo, 'main', git('rev-parse', 'HEAD'), 'feat', ['Zanzibar']).map((h) => h.place).filter((p) => p.endsWith(octopus)), [`octopus:1 in commit ${octopus}`]);
});

test('changedSince: the same lines changed in another function are another change; a base merged in, or a clean rebase past lines it moved, is none (I402)', (t) => {
  const repo = tempDir(t);
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.invalid', ...args], { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  const access = (guests: boolean, staff: boolean, head = '') => `${head}function guests() {\n  return ${guests};\n}\n\n// apart\n\n// apart\n\nfunction staff() {\n  return ${staff};\n}\n`;
  const commit = (file: string, text: string) => {
    writeFileSync(join(repo, file), text);
    git('add', '.');
    git('commit', '-qm', file);
    return git('rev-parse', 'HEAD');
  };
  const at = (c: string) => ({ base: 'main', commit: c });
  git('init', '-q', '-b', 'main');
  commit('access.ts', access(false, false));
  git('checkout', '-q', '-b', 'work');
  const staff = commit('access.ts', access(false, true));
  const guests = commit('access.ts', access(true, false));
  assert.deepEqual(changedSince(repo, at(staff), at(guests)), ['access.ts']);

  // Main moves the functions down in that file, and the branch takes it in, by a merge and by a rebase.
  git('checkout', '-q', 'main');
  commit('access.ts', access(false, false, '// one\n// two\n// three\n'));
  git('checkout', '-q', '-b', 'merged', staff);
  git('merge', '-q', '--no-edit', 'main');
  assert.deepEqual(changedSince(repo, at(staff), at(git('rev-parse', 'HEAD'))), []);
  git('checkout', '-q', '-b', 'rebased', staff);
  git('rebase', '-q', 'main');
  assert.deepEqual(changedSince(repo, at(staff), at(git('rev-parse', 'HEAD'))), []);
  // Moved to the other function in the same step, which only where it applies tells.
  const other = commit('access.ts', access(true, false, '// one\n// two\n// three\n'));
  assert.deepEqual(changedSince(repo, at(staff), at(other)), ['access.ts']);
  // A conflict settled by hand is looked at again.
  git('checkout', '-q', 'main');
  commit('access.ts', '// gone\n');
  git('checkout', '-q', '-b', 'settled', staff);
  assert.throws(() => git('merge', '-q', '--no-edit', 'main'));
  const settled = commit('access.ts', access(false, true));
  assert.deepEqual(changedSince(repo, at(staff), at(settled)), ['access.ts']);
  // Main took the file away and the branch keeps it: git leaves it whole, with no marks, and the change now brings it back. The journal's own conflict is none of it.
  git('checkout', '-q', 'main');
  mkdirSync(join(repo, 'docs', 'journal'), { recursive: true });
  commit('docs/journal/entry.md', 'one\n');
  commit('legacy.ts', 'old\n');
  git('checkout', '-q', '-b', 'keeps');
  commit('docs/journal/entry.md', 'two\n');
  const edited = commit('legacy.ts', 'edited\n');
  git('checkout', '-q', 'main');
  git('rm', '-q', 'legacy.ts', 'docs/journal/entry.md');
  git('commit', '-qm', 'Remove both');
  git('checkout', '-q', 'keeps');
  assert.throws(() => git('merge', '-q', '--no-edit', 'main'));
  git('add', '.');
  git('commit', '-qm', 'Keep both');
  assert.deepEqual(changedSince(repo, at(edited), at(git('rev-parse', 'HEAD'))), ['legacy.ts']);
});
