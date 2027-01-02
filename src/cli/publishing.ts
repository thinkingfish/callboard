// What goes on GitHub: pr, private-check, and private-name.
import { resolve } from 'node:path';
import { type DB, logEvent, now, openDbReadOnly } from '../db.ts';
import { dbPath } from '../paths.ts';
import { writeSpool } from '../spool.ts';
import { pollAgain } from '../prwatch.ts';
import { q, run } from '../store.ts';
import type { Ctx } from '../engine.ts';
import { plural } from '../view.ts';
import { dismissShown, privateCheck } from '../privacy.ts';
import { allowOver, askReady, keepBody, restoreBody, retryPublish } from '../publishing/publish.ts';
import { retryPosts } from '../publishing/briefingpost.ts';
import { sayGone } from '../github.ts';
import { byWhom, logDelegated } from '../delegate.ts';
import { acting, args, die, io, resolveCaller, say } from './common.ts';
import { PR_SUBS, refuseAgent } from './access.ts';

/** callboard private-check. */
export function privateCheckCmd(rest: string[], argv: string[]): void {
  const a = args(rest, { task: { type: 'string' }, file: { type: 'string', multiple: true } });
  if (!a.values.task) die('usage: private-check --task T [--file PATH]...');
  const caller = resolveCaller();
  if (caller.kind === 'agent' && a.values.task !== caller.task) {
    refuseAgent(caller, argv, 'read', `private-check: a session checks only its own task, ${caller.task}; run it again with --task ${caller.task}`);
  }
  let rdb: DB;
  try {
    rdb = openDbReadOnly(dbPath());
  } catch (e) {
    die(`cannot read Callboard's database to check for private names: ${(e as Error).message}`);
  }
  io.opened?.push(rdb);
  const t = q.task(rdb, a.values.task);
  if (!t) die(`no task ${a.values.task}`);
  const r = privateCheck(rdb, t, process.cwd(), (a.values.file ?? []).map((f) => resolve(f)));
  process.stdout.write(`${r.text}\n`);
  process.exitCode = r.code;
  return;
}

/** callboard pr, as a session sends it. */
export function prSignal(rest: string[]): void {
  const a = args(rest, { task: { type: 'string' }, url: { type: 'string' }, as: { type: 'string' } });
  if (!a.values.task || !a.values.url) die('pr needs --task and --url <the pull request URL>');
  const name = writeSpool('pr', { task: a.values.task, url: a.values.url, participant: process.env['CALLBOARD_PARTICIPANT'] ?? null, as: a.values.as ?? null });
  process.stdout.write(`PR ${a.values.url} queued for ${a.values.task} (${name}); Callboard records it on its next pass and watches it from then on\n`);
  return;
}

/** callboard pr. */
export function prCmd(c: Ctx, rest: string[]): void {
  const { db } = c;
  // pr seen|retry|ready|restore|keep <task>, developer actions (LANES); the agent signal pr --task is handled above.
  const t = q.task(db, rest[1] ?? '');
  if (!PR_SUBS.includes(rest[0] ?? '') || !rest[1]) die('usage: pr seen|retry|ready|restore|keep <task>');
  if (!t) die(`no task ${rest[1]}`);
  if (rest[0] === 'retry') {
    const { positionals: more, values } = args(rest.slice(2), { over: { type: 'string' } });
    if (more.length) die('usage: pr retry <task> [--over <commit>]');
    if (values.over !== undefined) {
      if (acting) die('only the developer lets a push replace a commit on GitHub (pr retry --over)');
      try {
        allowOver(db, t.id, values.over);
      } catch (e) {
        die((e as Error).message);
      }
    }
    const n = retryPublish(db, t.id) + retryPosts(db, t.id) + (sayGone(db, t.id) ? 1 : 0);
    if (!n) {
      say(`${t.id}: Callboard has nothing it could not publish; nothing changed`);
      return;
    }
    logEvent(db, 'publish-retry', `${byWhom(acting)} asked Callboard to try again what it could not publish`, { task: t.id });
    if (acting) logDelegated(db, acting, `pr retry of ${t.id}`, t.id);
    say(`${t.id}: Callboard tries again on its next pass`);
    return;
  }
  if (rest[0] === 'ready' || rest[0] === 'restore' || rest[0] === 'keep') {
    try {
      say(rest[0] === 'ready' ? askReady(db, t) : rest[0] === 'restore' ? restoreBody(db, t) : keepBody(db, t));
    } catch (e) {
      die((e as Error).message);
    }
    return;
  }
  const pr = q.pr(db, t.id);
  if (!pr) die(`${t.id} has no PR recorded; its author records one with callboard pr --task ${t.id} --url <url>`);
  run(db, 'UPDATE prs SET seen_at = ? WHERE task_id = ?', now(), t.id);
  // A closed PR is read seldom, and this often follows its being reopened.
  pollAgain(db, 'task_id = ?', t.id);
  logEvent(db, 'pr-seen', `the developer saw PR #${pr.number}'s activity`, { task: t.id });
  say(`PR #${pr.number} of ${t.id} seen; [pr-review] and [pr-closed] come back only for newer activity`);
  return;
}

/** callboard private-name. */
export function privateNameCmd(c: Ctx, rest: string[]): void {
  const { db } = c;
  const a = args(rest, { pr: { type: 'boolean' } });
  const [sub, id, ...extra] = a.positionals;
  if (sub !== 'dismiss' || !id || extra.length) die('usage: private-name dismiss <task> [--pr]');
  const t = q.task(db, id);
  if (!t) die(`no task ${id}`);
  // Apart from the commits: saying that what the PR shows may stay must not let another name be pushed.
  if (a.values.pr) {
    if (!dismissShown(db, t.id)) {
      say(`${t.id}'s PR shows no private name waiting on you; nothing changed`);
      return;
    }
    logEvent(db, 'private-name-dismissed', 'the developer said the private name its PR shows on GitHub may stay there', { task: t.id });
    say(`${t.id}: the private name may stay in its PR's text on GitHub. A name that holds its push still does.`);
    return;
  }
  const r = run(db, "UPDATE private_checks SET dismissed_at = ? WHERE task_id = ? AND dismissed_at IS NULL AND hits_json != '[]'", now(), t.id);
  if (!r.changes) {
    say(`${t.id} has no private name in its commits waiting on you; nothing changed. For one its PR shows: callboard private-name dismiss ${t.id} --pr`);
    return;
  }
  logEvent(db, 'private-name-dismissed', `the developer said the private name found in ${plural(r.changes, 'checked commit')} may be published`, { task: t.id });
  say(`${t.id}: the private name may be published. If its review has converged, the author's next step goes out on the next pass.`);
  return;
}
