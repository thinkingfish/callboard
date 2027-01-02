// The advisor's briefing on the PR Callboard opened: each written briefing is
// posted once, as a comment, whole (one written before the PR body was the
// author's own leaves out its input for the body, postedText), once the PR's head has the briefing's commit (from the
// pass that opens the PR, and on a PR that merged already)
// (docs/journal/2026-12-15-briefing-digest.md). Only the briefing that the
// developer's approval of the PR's text named is posted (callboard answer
// --briefing B<n>, which the console sends for the one it shows), so one that
// came while they read, or later, stays here, and so does one with nothing to
// add (docs/journal/2026-12-30-short-briefing.md). An approval from before
// they named one keeps its rule: the task's latest briefing by then. A
// briefing written for the developer alone, before briefings were posted
// (audience NULL), or on a PR whose body they approved before then, stays
// here too. The comment
// passes the PR body's private-name check. Its first line is a marker, by
// which a comment GitHub took though gh lost the answer is found and
// recorded, never posted twice. A failed post is tried again by itself
// (src/core/again.ts): for as long as GitHub cannot be reached, and after any
// other failure three times, then held until callboard pr retry.
import { join } from 'node:path';
import { type DB, getSetting, logEvent, now } from '../db.ts';
import { nowIso } from '../clock.ts';
import { isAncestor } from '../followup.ts';
import { letPending, settleWrites, startWrite, writeError, writeOf } from '../github.ts';
import { gh } from '../privacy.ts';
import { privateInBody, prRemote, remoteHead } from './publish.ts';
import { unapproved } from '../prwatch.ts';
import { unreachable } from '../core/ghwrites.ts';
import { againAt, publishesForward } from '../outage.ts';
import { postedText, postMarker } from '../core/advisor.ts';
import { withoutStackPoints } from '../core/overview.ts';
import { all, one, q, run, type PrRow, type QuestionRow, type TaskRow } from '../store.ts';
import type { BriefingRow } from '../advisor.ts';
import { textLeft } from '../points.ts';

type Out = { db: DB; out: (s: string) => void };

/** Whether a written briefing has nothing to add, so there is nothing to post or to put before the developer. One from before briefings were short always says something. */
export const saysNothing = (b: Pick<BriefingRow, 'disagrees' | 'bigger'>): boolean => b.disagrees === 0 && b.bigger === 0;

/** What of a briefing's text may go on the PR: all but its points about the stack, which name work that is not public yet; null for none. */
export const publicText = (text: string | null): string | null => (text && withoutStackPoints(text).trim()) || null;

/** Why a written briefing stays off its PR, or null when it may be posted, or may still be: no approval has named one or left it out yet. */
export function keptHere(db: DB, b: BriefingRow): string | null {
  if (b.audience !== 'pr') return 'it was written for you alone, before Callboard posted briefings on PRs';
  if (saysNothing(b)) return 'it has nothing to add';
  if (!publicText(b.text)) return 'it is about the stack alone, which is never posted';
  // When the developer approved each body: for an edited one whose approval the advisor's clean check sent, when they
  // asked for that check, not when it went (answered_at). What came while the check ran was never shown to them.
  const approvals = all<{ at: string; briefing_id: number | null }>(db,
    `SELECT COALESCE((SELECT MAX(k.requested_at) FROM advisor_checks k WHERE k.question_id = x.id AND k.decision = 'sent'), x.answered_at) AS at, x.briefing_id
     FROM questions x WHERE x.task_id = ? AND x.kind = 'pr-body' AND x.approved_doc IS NOT NULL ORDER BY at, x.id`, b.task_id);
  const last = approvals.at(-1);
  if (!last) {
    const left = textLeft(db, b);
    return left === null ? 'the author fixed every point in it, so nothing is left to post' : publicText(left) ? null : 'what the author did not fix in it is about the stack, which is never posted';
  }
  const named = approvals.map((x) => x.briefing_id).filter((x) => x !== null).at(-1);
  if (named !== undefined) return named === b.id ? null : `you approved the PR's text with another briefing, B${named}`;
  if (last.at >= getSetting(db, 'approvals_name_briefings_since', '')) return "you approved the PR's text without it";
  // The rule those approvals were made under: the latest briefing at the time is posted.
  if (b.created_at > last.at) return 'it came after you approved the PR body, and only the briefing that approval showed is posted';
  const shown = one<{ id: number }>(db, 'SELECT id FROM briefings WHERE task_id = ? AND created_at <= ? ORDER BY round DESC, id DESC LIMIT 1', b.task_id, last.at);
  if (shown && shown.id !== b.id) return "a later round's briefing took its place, and only the latest is posted";
  // The first approval is the one the PR opened on: an approval from before Callboard posted briefings did not say it would.
  if (approvals[0]!.at < getSetting(db, 'briefings_posted_since', '')) return 'you approved the PR body before Callboard posted briefings on PRs';
  return null;
}

/** The question about the task's PR text before the developer. */
const pending = (db: DB, taskId: string) => one<QuestionRow>(db, "SELECT * FROM questions WHERE task_id = ? AND kind = 'pr-body' AND status = 'open' ORDER BY id DESC LIMIT 1", taskId);

/** The comment that naming the offered briefing posts, as the developer is shown it. */
export const offeredText = (db: DB, b: BriefingRow): string => pending(db, b.task_id)?.offer_text ?? commentText(db, b);

/** What goes on the PR of a briefing: the comment as the approval that named it showed it, or, for one from before that was kept, the briefing. */
function approvedText(db: DB, b: BriefingRow): string {
  return one<{ offer_text: string }>(db, 'SELECT offer_text FROM questions WHERE task_id = ? AND briefing_id = ? AND offer_briefing = briefing_id AND approved_doc IS NOT NULL AND offer_text IS NOT NULL ORDER BY answered_at DESC, id DESC LIMIT 1', b.task_id, b.id)?.offer_text ?? commentText(db, b);
}

/** The briefing an approval of the task's PR text may name now, to go on the PR as a comment: its latest, written and with something to say, and not posted yet. */
export function offeredBriefing(db: DB, taskId: string): BriefingRow | null {
  const qn = pending(db, taskId);
  if (qn && qn.advice !== null) {
    const b = qn.offer_briefing === null ? undefined : one<BriefingRow>(db, 'SELECT * FROM briefings WHERE id = ?', qn.offer_briefing);
    return b && b.text && !b.deleted_at && !b.posted_url ? b : null;
  }
  const b = one<BriefingRow>(db, 'SELECT * FROM briefings WHERE task_id = ? ORDER BY round DESC, id DESC LIMIT 1', taskId);
  return b && b.status === 'written' && b.text && !b.deleted_at && !b.posted_url && b.audience === 'pr' && !saysNothing(b) && publicText(b.text) ? b : null;
}

/** The briefing an approval names (--briefing B<n>), checked: its ID. Throws, saying why, when it cannot go on this task's PR. */
export function namedBriefing(db: DB, taskId: string, ref: string): number {
  const id = /^B(\d+)$/i.exec(ref)?.[1];
  const b = id ? one<BriefingRow>(db, 'SELECT * FROM briefings WHERE id = ? AND task_id = ?', Number(id), taskId) : undefined;
  if (!b) throw new Error(`--briefing ${ref} names no briefing on ${taskId}`);
  if (b.status !== 'written' || !b.text) throw new Error(`--briefing ${ref}: that briefing is not written, so there is nothing to post; leave the flag out`);
  if (b.audience !== 'pr' || saysNothing(b)) throw new Error(`--briefing ${ref}: ${b.audience !== 'pr' ? 'it was written for you alone' : 'it has nothing to add'}, so it is not posted; leave the flag out`);
  const qn = pending(db, taskId);
  const offers = !qn || qn.advice === null || qn.offer_briefing === b.id;
  if (!offers && b.id !== latestOf(db, taskId)) throw new Error(`--briefing ${ref}: a later briefing took its place; leave the flag out`);
  const left = offers ? b.text : textLeft(db, b);
  if (left && !publicText(left)) throw new Error(`--briefing ${ref}: what is left of it is about the stack, which is never posted; leave the flag out`);
  if (!offers) throw new Error(`--briefing ${ref}: the author fixed every point in it, so there is nothing left to post; leave the flag out`);
  return b.id;
}

const latestOf = (db: DB, taskId: string) => one<{ id: number }>(db, 'SELECT id FROM briefings WHERE task_id = ? ORDER BY round DESC, id DESC LIMIT 1', taskId)?.id;

/** The comment's own first lines: the marker, and a line saying what it is. */
function commentHeader(db: DB, b: BriefingRow): string {
  const by = (b.advisor ? q.participant(db, b.advisor)?.agent_name : undefined) ?? 'the advisor';
  return [
    postMarker(b.id),
    `**Briefing** on round ${b.round} (commit ${b.commit_sha.slice(0, 10)}), written for the developer by ${by}${b.depth ? ` at ${b.depth} depth` : ''}, and posted by Callboard.`,
  ].join('\n');
}

/** The comment's text: its header, then the briefing as posted (postedText), without its points about the stack. */
export function commentText(db: DB, b: BriefingRow): string {
  return [commentHeader(db, b), '', postedText(withoutStackPoints(b.text ?? '')), ''].join('\n');
}

/** Where the briefing stands on the PR, in a few words for briefing show, status, and attention; null when no PR is in the picture. */
export function postState(db: DB, b: BriefingRow): string | null {
  if (b.status !== 'written') return null;
  const pr = q.pr(db, b.task_id);
  if (b.posted_url) return `posted on PR #${pr?.number ?? '?'}: ${b.posted_url}`;
  if (saysNothing(b)) return null;
  const kept = keptHere(db, b);
  if (kept) return `kept here: ${kept}`;
  if (!one(db, "SELECT 1 FROM questions WHERE task_id = ? AND kind = 'pr-body' AND approved_doc IS NOT NULL", b.task_id)) {
    return pr?.state === 'MERGED' || pr?.state === 'CLOSED' ? null : `goes on ${pr ? `PR #${pr.number}` : 'the PR'} only if your approval of its text names it`;
  }
  if (!pr) return 'Callboard posts it on the PR when it opens it';
  if (pr.recorded_by !== 'callboard') return null;
  if (unapproved(db, pr)) return pr.state === 'MERGED' || pr.state === 'CLOSED' ? null : `posts on PR #${pr.number} once you approve its title and body`;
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

function posted(c: Out, b: BriefingRow, pr: Pick<PrRow, 'number'>, url: string, how: string): void {
  // It could not reach GitHub before, and now it did.
  if (b.post_error && unreachable(b.post_error)) publishesForward(c.db);
  run(c.db, 'UPDATE briefings SET posted_at = ?, posted_url = ?, post_error = NULL, post_retry_at = NULL WHERE id = ?', now(), url, b.id);
  logEvent(c.db, 'briefing-posted', `briefing B${b.id} ${how} on PR #${pr.number}: ${url}`, { task: b.task_id });
  c.out(`${b.task_id}: briefing B${b.id} on PR #${pr.number}`);
}

function failed(c: Out, b: BriefingRow, pr: Pick<PrRow, 'number'>, error: string): void {
  const lost = unreachable(error) !== null;
  // Failures of the same kind in a row: what an outage took leaves the tries after a refusal whole.
  const again = b.post_attempts > 0 && b.post_error !== null && (unreachable(b.post_error) !== null) === lost;
  const attempts = again ? b.post_attempts + 1 : 1;
  const retry = againAt(lost ? 'unreachable' : 'other', attempts);
  run(c.db, 'UPDATE briefings SET post_error = ?, post_attempts = ?, post_retry_at = ? WHERE id = ?', error, attempts, retry, b.id);
  if (lost && again) return;
  logEvent(c.db, 'briefing-post-failed', `briefing B${b.id} not posted on PR #${pr.number} (attempt ${attempts}): ${error}${lost ? '; Callboard tries again by itself, less often each time' : retry ? '' : '; held until callboard pr retry'}`, { task: b.task_id });
  c.out(`${b.task_id}: briefing B${b.id} not posted on PR #${pr.number}: ${error}`);
}

/**
 * Posts each written briefing of the task that may be posted and is due, on
 * the PR Callboard opened, oldest round first, once the PR's head has its
 * commit. Run by the watcher on each pass, after the task's publish pass.
 */
export function postBriefings(c: Out, task: TaskRow): void {
  if (writeOf(c.db, task.id)) return;
  const pr = q.pr(c.db, task.id);
  // Open, or merged already: a PR that merges before the watcher first polls it still gets its briefing. Until that
  // first poll (the pass that opened it), its head is the commit Callboard pushed to it.
  if (!pr || pr.recorded_by !== 'callboard' || !(pr.state === null || pr.state === 'OPEN' || pr.state === 'MERGED')) return;
  // With no approved text on the PR, nothing the developer was shown goes there.
  if (unapproved(c.db, pr)) return;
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
    const comment = approvedText(c.db, b);
    const header = commentHeader(c.db, b);
    const places = [
      ...privateInBody(c.db, task, '', header, "the comment's header", prRemote(pr)),
      ...privateInBody(c.db, task, '', comment.startsWith(header) ? comment.slice(header.length).replace(/^\n\n/, '') : comment, 'the briefing', prRemote(pr)),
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
      letPending(e);
      failed(c, b, pr, `gh could not list the PR's comments: ${(e as Error).message}`);
      continue;
    }
    startWrite(c.db, {
      task: task.id, step: 'comment', what: `posting briefing B${b.id} on PR #${pr.number} of ${task.id}`, ctx: { briefing: b.id, url: pr.url, number: pr.number } satisfies CommentCtx,
      files: { 'comment.md': comment },
      command: (dir) => ({ file: 'gh', args: ['pr', 'comment', pr.url, '--body-file', join(dir, 'comment.md')], cwd: task.repo }),
    });
    settlePosts(c, task.id);
    if (writeOf(c.db, task.id)) return;
  }
}

/** What a comment was for. */
interface CommentCtx {
  briefing: number;
  url: string;
  number: number;
}

/** Records the outcome of each briefing's comment that ended, of one task or of all. One whose answer was lost counts as a failed attempt: the next looks for its marker first. */
export function settlePosts(c: Out, taskId: string | null = null): void {
  settleWrites(c.db, ['comment'], taskId, (r, end, finish) => {
    const x = JSON.parse(r.ctx_json!) as CommentCtx;
    const b = one<BriefingRow>(c.db, 'SELECT * FROM briefings WHERE id = ?', x.briefing);
    finish(() => {
      if (!b) return;
      if (end.code === 0) posted(c, b, x, end.out.split('\n').map((l) => l.trim()).reverse().find((l) => /^https:\/\/\S+$/.test(l)) ?? x.url, 'posted');
      else failed(c, b, x, writeError('gh pr comment', end));
    });
  });
}

/** callboard pr retry: each briefing whose post failed is tried again on the next pass; how many. */
export function retryPosts(db: DB, taskId: string): number {
  return run(db, 'UPDATE briefings SET post_retry_at = ? WHERE task_id = ? AND posted_at IS NULL AND post_attempts > 0 AND (post_retry_at IS NULL OR post_retry_at > ?)', now(), taskId, now()).changes;
}
