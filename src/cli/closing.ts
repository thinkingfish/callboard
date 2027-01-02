// The commands that end a task or set it aside: close, reopen, park, and
// resume.
import { q } from '../store.ts';
import type { Ctx } from '../engine.ts';
import { type CloseOpts, closePreview, closeRefusals, closeTask, reopenTask } from '../close.ts';
import { clock, endedTasks, endingText, plural, staleReport } from '../view.ts';
import { notesText, parkPass, parkState, parkTask, resumeTask } from '../park.ts';
import { stdinLines } from '../stdin.ts';
import { holderText } from '../gate.ts';
import { logDelegated } from '../delegate.ts';
import { LOCK_WAIT_S, acting, args, attempt, die, failLine, filterOf, freshenSessions, namedTasks, reportRef, requester, say, stdinIsTerminal, tickLock } from './common.ts';

/** Runs one close and prints what it did; false when it was refused. */
export function runClose(c: Ctx, taskId: string, o: CloseOpts, say: (s: string) => void): boolean {
  const t = q.task(c.db, taskId)!;
  const r = closeTask(c, t, o);
  if (r.refused.length) {
    for (const x of r.refused) say(`refused: ${x}`);
    return false;
  }
  for (const l of r.lines) say(l);
  return true;
}

/** callboard close. */
export function closeCmd(c: Ctx, rest: string[]): void {
  const { db } = c;
  const a = args(rest, {
    abandon: { type: 'boolean' }, reason: { type: 'string' }, force: { type: 'boolean' },
    all: { type: 'boolean' }, workspace: { type: 'string' }, initiative: { type: 'string' }, yes: { type: 'boolean' }, report: { type: 'string' },
  });
  const ids = namedTasks('close', a.positionals, a.values, 'close <task>... [--force] | close <task> --report R<n> [--force] | close --all [--workspace W] [--initiative I] [--yes] [--force] | close <task> --abandon --reason TEXT [--force]');
  // Bound to the report the developer read: refused if another one is the task's news now.
  if (a.values.report !== undefined) {
    if (ids.length !== 1 || a.values.abandon) die('--report goes with one finished task: close <task> --report R<n>');
    const stale = staleReport(db, ids[0]!, reportRef(a.values.report));
    if (stale) die(`${stale}; nothing closed`);
  }
  if (a.values.reason !== undefined && !a.values.abandon) die('--reason goes with --abandon');
  if (a.values.abandon && a.values.all) die('close --all closes only converged or finished tasks; close any other task by itself with --abandon --reason');
  if (a.values.abandon && ids.length > 1) die('--abandon closes one task at a time; name one task');
  if (a.values.yes && !a.values.all) die('--yes goes with --all');
  const o: CloseOpts = { abandon: a.values.abandon, reason: a.values.reason, force: a.values.force };
  freshenSessions(c, c.out, ids);
  let targets = ids;
  if (a.values.all) {
    const { f, where } = filterOf(db, a.values);
    const todo = endedTasks(c, f);
    if (!todo.length) {
      say(`nothing to close: no open task${where} has converged or finished`);
      return;
    }
    // Never silent: what it would close, then a confirmation.
    say(`close --all would close ${plural(todo.length, 'task')}${where}:`);
    for (const { task: t, end } of todo) {
      say(`  ${t.id}  ${t.title || t.branch}: ${endingText(end)}`);
      for (const l of closePreview(c, t, o)) say(`    ${l}`);
      for (const r of closeRefusals(c, t, { force: o.force })) say(`    refused if closed now: ${r}`);
    }
    if (!a.values.yes) {
      if (!stdinIsTerminal()) die('close --all needs --yes when no terminal is attached; nothing was closed');
      process.stdout.write(`Close ${todo.length === 1 ? 'this task' : `these ${todo.length} tasks`}? [y/N] `);
      const answer = stdinLines()();
      if (!/^\s*y(es)?\s*$/i.test(answer ?? '')) die('not confirmed; nothing was closed');
    }
    targets = todo.map((x) => x.task.id);
    freshenSessions(c, c.out, targets);
  }
  let closed = 0;
  const failed: string[] = [];
  for (const id of targets) {
    // Each close is judged on the task as it is now, after earlier ones shut down.
    if (!q.task(db, id)) {
      failLine(`no task ${id}`);
      failed.push(id);
    } else if (runClose(c, id, o, say)) {
      closed++;
      if (acting) logDelegated(db, acting, `close of ${id}`, id);
    } else {
      failLine(`${id} not closed; nothing was changed`);
      failed.push(id);
    }
  }
  if (targets.length > 1 || a.values.all) say(`closed ${plural(closed, 'task')}${failed.length ? `; ${failed.length} failed (${failed.join(', ')})` : ''}`);
  return;
}

/** callboard park. */
export function parkCmd(c: Ctx, rest: string[]): void {
  const { db } = c;
  if (rest[0] === 'show') {
    const t = q.task(db, rest[1] ?? '');
    if (!t) die(`usage: park show <task>; no task ${rest[1] ?? ''}`);
    say(notesText(c, t, clock));
    return;
  }
  const a = args(rest, { reason: { type: 'string' }, now: { type: 'boolean' } });
  const t = q.task(db, a.positionals[0] ?? '');
  if (!t || a.positionals.length !== 1) die(`usage: park <task> [--reason TEXT] [--now]${a.positionals[0] && !t ? `; no task ${a.positionals[0]}` : ''}`);
  freshenSessions(c);
  for (const l of attempt(() => parkTask(c, t, { reason: a.values.reason, now: a.values.now, by: acting?.agent }))) say(l);
  if (acting) logDelegated(db, acting, `park of ${t.id}`, t.id);
  // Typed in now when the session is free, rather than on the watcher's next pass.
  const lock = tickLock(db, 'park', say);
  if ('heldBy' in lock) {
    say(`the park requests go in on the watcher's next pass: ${holderText(lock.heldBy)} held the tick lock for ${LOCK_WAIT_S}s`);
    return;
  }
  try {
    const now = q.task(db, t.id)!;
    if (parkState(now)?.kind === 'parking') parkPass(c, now);
  } finally {
    lock.release();
  }
  return;
}

/** callboard resume. */
export function resumeCmd(c: Ctx, rest: string[]): void {
  const { db } = c;
  const a = args(rest, { force: { type: 'boolean' } });
  const t = q.task(db, a.positionals[0] ?? '');
  if (!t || a.positionals.length !== 1) die(`usage: resume <task> [--force]${a.positionals[0] && !t ? `; no task ${a.positionals[0]}` : ''}`);
  freshenSessions(c);
  const r = attempt(() => resumeTask(c, q.task(db, t.id)!, { force: a.values.force, by: requester() }));
  for (const l of r.lines) say(l);
  for (const x of r.results) say(`${x.participant}: ${x.outcome}`);
  if (acting) logDelegated(db, acting, `resume of ${t.id}${r.results.length ? ` (${r.results.map((x) => `${x.participant}: ${x.outcome}`).join('; ')})` : ''}`, t.id);
  return;
}

/** callboard reopen. */
export function reopenCmd(c: Ctx, rest: string[]): void {
  const { db } = c;
  const t = q.task(db, rest[0] ?? '');
  if (!t) die(`usage: reopen <task>; no task ${rest[0] ?? ''}`);
  if (!t.closed_at) die(`${t.id} is not closed`);
  for (const l of reopenTask(db, t)) say(l);
  return;
}
