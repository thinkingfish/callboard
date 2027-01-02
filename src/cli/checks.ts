// Checks of a commit: check, and ci.
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { logEvent } from '../db.ts';
import { type CheckRun, type CiTasks, commonGitDir, readCiTasks, readCoverageMap, runCheck } from '../check.ts';
import { type CheckRecord, RUN_WHOLE, describeRun } from '../core/check.ts';
import { classOf, isUnit, needWords, reasonLines } from '../core/scope.ts';
import { checkBase } from '../cut.ts';
import { fingerprint, scopeDeclAt, scopeFor } from '../scope.ts';
import type { Ctx } from '../engine.ts';
import { CI_RUN_USAGE, askRun, ciRunArgs } from '../cirun.ts';
import { type Acting, byWhom, logDelegated } from '../delegate.ts';
import { acting, args, die, say } from './common.ts';

/** callboard check. */
export function checkCmd(rest: string[]): void {
  const a = args(rest, { task: { type: 'string' }, as: { type: 'string' }, quick: { type: 'boolean' }, base: { type: 'string' } });
  if (!a.values.task) die('check needs --task');
  if (a.positionals.length && !a.values.quick) die('end-to-end files go with --quick: the full check runs every one');
  if (a.values.base !== undefined && !a.values.quick) die('--base goes with --quick: the full check runs everything, whatever the base');
  const by = process.env['CALLBOARD_PARTICIPANT'] || a.values.as || null;
  const cwd = process.cwd();
  const plan = checkPlan(cwd, a.values.task, a.values.quick === true, a.values.base ?? checkBase(cwd, a.values.task), a.positionals);
  let running: Promise<CheckRecord>;
  try {
    running = runCheck({ cwd, task: a.values.task, by, echo: (chunk) => process.stdout.write(chunk), ...plan }, (s) => {
      const what = s.scope.kind === 'quick' ? `, ${needWords(s.scope).replace(/^the /, '')}${s.scope.ci ? '' : ", which this commit's change needs"}` : plan.map ? ', recording a coverage map of the end-to-end files' : '';
      process.stdout.write(`callboard check: running \`${s.command}\` on ${s.commit.slice(0, 12)}${what}; its output also goes to ${s.log}\n`);
    });
  } catch (e) {
    die((e as Error).message);
  }
  void running.then((r) => {
    process.stdout.write(`\ncallboard check: recorded for ${r.commit.slice(0, 12)}: ${describeRun(r)}\n`);
    if (r.result === 'stopped') process.stdout.write('callboard check: a stopped run is neither a pass nor a failure: an earlier result of this commit stands\n');
    if (r.map) process.stdout.write('callboard check: kept the coverage map of the end-to-end files for this commit\'s code; a quick check of a change from it runs only the end-to-end files that ran the changed code\n');
    else if (r.partial) process.stdout.write(`callboard check: this run does not cover the commit: it left out what its log names; ${RUN_WHOLE.replace('run it', 'run it again')}\n`);
    else if (plan.map && r.result === 'pass' && r.clean) process.stdout.write('callboard check: the run wrote no coverage map, so changes from this code still need the full check wherever they touch mapped code\n');
    if (!r.clean) process.stdout.write('callboard check: a run on a tree that was not clean does not count for the commit; commit or remove the changes and run it again\n');
    process.exitCode = r.result === 'pass' ? 0 : (r.exit || 1);
  }, (e: Error) => {
    process.stderr.write(`callboard check: ${e.message}\n`);
    process.exitCode = 1;
  });
  return;
}

/** callboard ci. */
export function ciCmd(c: Ctx, rest: string[]): void {
  const { db } = c;
  const named = ciRunArgs(rest);
  if (!named) die(`usage: ${CI_RUN_USAGE}`);
  const { task: id, after } = named;
  const by = acting as Acting | null;
  let done = '';
  try {
    done = askRun(db, id, after, by?.agent ?? 'developer');
  } catch (e) {
    die(`ci run: ${(e as Error).message}`);
  }
  logEvent(db, 'ci-run', `a run of CI asked for${after ? ` after ${after}` : ''} ${byWhom(by)}`, { task: id });
  if (by) logDelegated(db, by, `ci run ${id}${after ? ` --after ${after}` : ''}`, id);
  say(done);
  return;
}

/** The task among those whose full check CI runs, as a pass listed it where a session can read it; undefined for any other. */
export function ciTask(cwd: string, task: string): CiTasks[string] | undefined {
  const common = commonGitDir(cwd);
  return common ? readCiTasks(common)[task] : undefined;
}

/**
 * What callboard check runs in cwd: with --quick, the quick command and the
 * end-to-end files the change's scope against baseRef gives, refused when the scope needs
 * the full check, since nobody runs less than it gives, unless CI runs the
 * task's full check (readCiTasks), and then only the end-to-end files named,
 * or, where the declaration says so (picks), what the command picks itself;
 * without, the full
 * check, which also records a coverage map when the commit's code maps
 * coverage and has none recorded yet.
 */
export function checkPlan(cwd: string, task: string, quick: boolean, baseRef: string, named: string[] = []): { quick?: CheckRun['quick']; map?: { fingerprint: string } } {
  if (quick) {
    const ci = ciTask(cwd, task);
    const sc = scopeFor(cwd, 'HEAD', baseRef, false, ci?.passed);
    if (ci && sc.kind !== 'scoped') die(`${sc.kind === 'unknown' ? `cannot tell what this commit's change needs (${sc.why})` : 'this repository declares no quick check (check-scope.json at its merge base)'}, so there is no quick check to record: run the tests your change affects, and give the command, the test files, and the result in --note or your round. CI runs the full check once the review converges`);
    if (sc.kind === 'undeclared') die(`this repository declares no quick check (check-scope.json at its merge base); run callboard check --task ${task}, the full check`);
    if (sc.kind === 'unknown') die(`cannot tell what this commit's change needs (${sc.why}), so it needs the full check: run callboard check --task ${task}`);
    const picks = ci && sc.decl.picks;
    const isE2e = (f: string) => classOf(f, sc.decl)?.check === 'self';
    const notE2e = named.find((f) => !(isE2e(f) || (picks && isUnit(f, sc.decl))) || !existsSync(join(cwd, f)));
    if (notE2e !== undefined && picks) die(`${notE2e} is not a test file here: --quick picks the files itself, and takes more by their paths from the top of the repository`);
    if (notE2e !== undefined) die(`${notE2e} is not an end-to-end file here: --quick takes those by their paths from the top of the repository, and runs the unit and CLI files by itself`);
    if (picks) return { quick: { command: sc.decl.quick, e2e: [...new Set(named.filter(isE2e))], named: [...new Set(named)], ci: true, picks: sc.scope.need, base: sc.base, baseRef } };
    if (sc.scope.need.kind === 'full' && ci) {
      return { quick: { command: sc.decl.quick, e2e: [...new Set(named)], left: sc.scope.left.flatMap((l) => l.files).sort(), ci: true, base: sc.base, baseRef } };
    }
    if (sc.scope.need.kind === 'full') {
      die(`this commit's change against ${sc.baseRef} needs the full check, which --quick does not cover: run callboard check --task ${task}. Why:\n${reasonLines(sc.scope.reasons).map((l) => `  ${l}`).join('\n')}`);
    }
    return { quick: { command: sc.decl.quick, e2e: [...new Set([...sc.scope.need.e2e, ...named])], left: sc.scope.need.left, base: sc.base, baseRef } };
  }
  const decl = scopeDeclAt(cwd, 'HEAD');
  if (!decl || 'error' in decl || !decl.classes.some((c) => c.check === 'map')) return {};
  const fp = fingerprint(cwd, 'HEAD', decl);
  const common = commonGitDir(cwd);
  return fp && common && !readCoverageMap(common, fp) ? { map: { fingerprint: fp } } : {};
}
