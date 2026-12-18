// The advisor's briefing on the PR Callboard opened: each written briefing is
// posted once, as a comment, whole (one written before the PR body was the
// author's own leaves out its input for the body, postedText), once the PR's head has the briefing's commit (from the
// pass that opens the PR, and on a PR that merged already)
// (docs/journal/2026-12-15-briefing-digest.md). A briefing written for the
// developer alone, before briefings were posted (audience NULL), or on a PR
// whose body the developer approved before then, stays here. So does every
// briefing but the one the PR-body approval announced and showed, which is
// the task's latest when the developer approved: an earlier round's, and the
// later ones of the rounds that converge once the PR is open, such as the
// journal's close or a merge of main
// (docs/journal/2026-12-16-briefing-reposts.md). The comment
// passes the PR body's private-name check. Its first line is a marker, by
// which a comment GitHub took though gh lost the answer is found and
// recorded, never posted twice. A failed post is tried again after 5
// minutes, 30 minutes, and 2 hours, then held until callboard pr retry.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type DB, getSetting, logEvent, now } from './db.ts';
import { nowIso, nowMs } from './clock.ts';
import { isAncestor } from './followup.ts';
import { gh } from './privacy.ts';
import { privateInBody, prRemote, remoteHead } from './publish.ts';
import { postedText, postMarker } from './core/advisor.ts';
import { all, one, q, run, type PrRow, type TaskRow } from './store.ts';
import type { BriefingRow } from './advisor.ts';

type Out = { db: DB; out: (s: string) => void };

/** The wait after each failed post: after the first, second, and third. The fourth failure holds it until callboard pr retry. */
export const POST_BACKOFF_MS = [5 * 60_000, 30 * 60_000, 2 * 60 * 60_000];

/**
 * Why a written briefing stays off its PR, or null when it may be posted.
 * With approving, as if the developer approved the PR body now: what the
 * question that asks them says the approval posts.
 */
export function keptHere(db: DB, b: BriefingRow, approving = false): string | null {
  if (b.audience !== 'pr') return 'it was written for you alone, before Callboard posted briefings on PRs';
  // When the developer approved each body: for an edited one whose approval the advisor's clean check sent, when they
  // asked for that check, not when it went (answered_at). What came while the check ran was never shown to them.
  const { first, last } = one<{ first: string | null; last: string | null }>(db,
    `SELECT MIN(at) AS first, MAX(at) AS last FROM (
       SELECT COALESCE((SELECT MAX(k.requested_at) FROM advisor_checks k WHERE k.question_id = x.id AND k.decision = 'sent'), x.answered_at) AS at
       FROM questions x WHERE x.task_id = ? AND x.kind = 'pr-body' AND x.approved_doc IS NOT NULL)`, b.task_id)!;
  // Only the briefing the latest approval announced and showed is posted: the task's latest at that time, or now while none is approved.
  const asOf = approving ? null : last;
  if (asOf && b.created_at > asOf) return 'it came after you approved the PR body, and only the briefing that approval showed is posted';
  const shown = one<{ id: number }>(db, 'SELECT id FROM briefings WHERE task_id = ? AND (? IS NULL OR created_at <= ?) ORDER BY round DESC, id DESC LIMIT 1', b.task_id, asOf, asOf);
  if (shown && shown.id !== b.id) return "a later round's briefing took its place, and only the latest is posted";
  // The first approval is the one the PR opened on: an approval from before Callboard posted briefings did not say it would.
  if (first && first < getSetting(db, 'briefings_posted_since', '')) return 'you approved the PR body before Callboard posted briefings on PRs';
  return null;
}

/** The comment's own first lines: the marker, and a line saying what it is. */
function commentHeader(db: DB, b: BriefingRow): string {
  const by = (b.advisor ? q.participant(db, b.advisor)?.agent_name : undefined) ?? 'the advisor';
  return [
    postMarker(b.id),
    `**Briefing** on round ${b.round} (commit ${b.commit_sha.slice(0, 10)}), written for the developer by ${by}${b.depth ? ` at ${b.depth} depth` : ''}, and posted by Callboard.`,
  ].join('\n');
}

/** The comment's text: its header, then the briefing as posted (postedText). */
export function commentText(db: DB, b: BriefingRow): string {
  return [commentHeader(db, b), '', postedText(b.text ?? ''), ''].join('\n');
}

/** Where the briefing stands on the PR, in a few words for briefing show, status, and attention; null when no PR is in the picture. */
export function postState(db: DB, b: BriefingRow): string | null {
  if (b.status !== 'written') return null;
  const pr = q.pr(db, b.task_id);
  if (b.posted_url) return `posted on PR #${pr?.number ?? '?'}: ${b.posted_url}`;
  const kept = keptHere(db, b);
  if (kept) return `kept here: ${kept}`;
  if (!pr) return 'Callboard posts it on the PR when it opens it';
  if (pr.recorded_by !== 'callboard') return null;
  if (!b.post_error) return pr.state === 'CLOSED' ? null : `posts on PR #${pr.number} once its head has commit ${b.commit_sha.slice(0, 10)}`;
  if (!b.post_attempts) return `not posted on PR #${pr.number}: ${b.post_error}`;
  if (!b.post_retry_at) return `not posted on PR #${pr.number} after ${b.post_attempts} attempts: ${b.post_error}. To try again: callboard pr retry ${b.task_id}`;
  return `not posted on PR #${pr.number} yet: ${b.post_error}; Callboard tries again at ${b.post_retry_at}`;
}

/** The comment on the PR that carries this briefing's marker, by its URL; null when there is none. Throws when gh cannot list them. */
function markedComment(pr: PrRow, task: TaskRow, b: BriefingRow): string | null {
  const pages = JSON.parse(gh(['api', `repos/${pr.repo}/issues/${pr.number}/comments`, '--paginate', '--slurp'], task.repo)) as { html_url?: string; body?: string }[][];
  const marker = postMarker(b.id);
  const found = pages.flat().find((x) => (x.body ?? '').split('\n', 1)[0]!.trim() === marker);
  return found ? found.html_url ?? pr.url : null;
}

function posted(c: Out, b: BriefingRow, pr: PrRow, url: string, how: string): void {
  run(c.db, 'UPDATE briefings SET posted_at = ?, posted_url = ?, post_error = NULL, post_retry_at = NULL WHERE id = ?', now(), url, b.id);
  logEvent(c.db, 'briefing-posted', `briefing B${b.id} ${how} on PR #${pr.number}: ${url}`, { task: b.task_id });
  c.out(`${b.task_id}: briefing B${b.id} on PR #${pr.number}`);
}

function failed(c: Out, b: BriefingRow, pr: PrRow, error: string): void {
  const attempts = b.post_attempts + 1;
  const wait = POST_BACKOFF_MS[attempts - 1];
  const retry = wait === undefined ? null : new Date(nowMs() + wait).toISOString();
  run(c.db, 'UPDATE briefings SET post_error = ?, post_attempts = ?, post_retry_at = ? WHERE id = ?', error, attempts, retry, b.id);
  logEvent(c.db, 'briefing-post-failed', `briefing B${b.id} not posted on PR #${pr.number} (attempt ${attempts}): ${error}${retry ? '' : '; held until callboard pr retry'}`, { task: b.task_id });
  c.out(`${b.task_id}: briefing B${b.id} not posted on PR #${pr.number}: ${error}`);
}

/**
 * Posts each written briefing of the task that may be posted and is due, on
 * the PR Callboard opened, oldest round first, once the PR's head has its
 * commit. Run by the watcher on each pass, after the task's publish pass.
 */
export function postBriefings(c: Out, task: TaskRow): void {
  const pr = q.pr(c.db, task.id);
  // Open, or merged already: a PR that merges before the watcher first polls it still gets its briefing. Until that
  // first poll (the pass that opened it), its head is the commit Callboard pushed to it.
  if (!pr || pr.recorded_by !== 'callboard' || !(pr.state === null || pr.state === 'OPEN' || pr.state === 'MERGED')) return;
  const head = pr.head_oid ?? (pr.state === null ? remoteHead(task.repo, pr.head_ref ?? task.branch) : null);
  if (!head) return;
  const due = all<BriefingRow>(c.db,
    "SELECT * FROM briefings WHERE task_id = ? AND status = 'written' AND text IS NOT NULL AND deleted_at IS NULL AND posted_at IS NULL ORDER BY round, id", task.id);
  for (const b of due) {
    if (keptHere(c.db, b)) continue;
    // Held after its last attempt, or waiting out its back-off.
    if (b.post_attempts && (!b.post_retry_at || b.post_retry_at > nowIso())) continue;
    if (!isAncestor(task.repo, b.commit_sha, head)) continue;
    // Everything the comment sends: its header, then the text the advisor wrote, each with places of its own, so a
    // place in the briefing names the briefing's own line. A name unmarked since is posted on the next pass.
    const places = [
      ...privateInBody(c.db, task, '', commentHeader(c.db, b), "the comment's header", prRemote(pr)),
      ...privateInBody(c.db, task, '', postedText(b.text!), 'the briefing', prRemote(pr)),
    ];
    if (places.length) {
      const error = `it holds a name marked private (not shown here), at ${places.join(', ')}`;
      if (b.post_error !== error) {
        run(c.db, 'UPDATE briefings SET post_error = ? WHERE id = ?', error, b.id);
        logEvent(c.db, 'briefing-post-failed', `briefing B${b.id} not posted on PR #${pr.number}: it holds a private name, at ${places.join(', ')}`, { task: task.id });
      }
      continue;
    }
    try {
      const url = markedComment(pr, task, b);
      if (url) {
        posted(c, b, pr, url, 'found posted');
        continue;
      }
    } catch (e) {
      failed(c, b, pr, `gh could not list the PR's comments: ${(e as Error).message}`);
      continue;
    }
    const dir = mkdtempSync(join(tmpdir(), 'cb-briefing-'));
    try {
      const file = join(dir, `B${b.id}.md`);
      writeFileSync(file, commentText(c.db, b));
      const out = gh(['pr', 'comment', pr.url, '--body-file', file], task.repo);
      const url = out.split('\n').map((l) => l.trim()).reverse().find((l) => /^https:\/\/\S+$/.test(l)) ?? pr.url;
      posted(c, b, pr, url, 'posted');
    } catch (e) {
      failed(c, b, pr, (e as Error).message);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
}

/** callboard pr retry: each briefing held after its last failed post is tried again on the next pass; how many. */
export function retryPosts(db: DB, taskId: string): number {
  return run(db, 'UPDATE briefings SET post_retry_at = ? WHERE task_id = ? AND posted_at IS NULL AND post_attempts > 0 AND post_retry_at IS NULL', now(), taskId).changes;
}
