// A run of the CI check Callboard asked GitHub for (callboard ci run), to
// test a PR's branch against its base as it is now, or after another PR,
// without a push: the pure rules. src/cirun.ts asks, finds, and reads.
//
// GitHub shows such a run in none of the PR's checks, so nothing here comes
// from the PR's poll. The run is told from every other by the request's ID,
// which the workflow puts in its title, and what it tested by the notice each
// of its jobs writes (.github/merge-checked.sh):
//
//   head <sha> merged with base <sha>
//   head <sha> merged with base <sha> after <sha> giving tree <sha>
//
// The second is a stacked run's: another commit was merged first. The rules
// for a PR's own runs (src/core/ci.ts) do not read it, so it is never taken
// for a pass on that base.
import { type Attempt, CHECKED_TITLE, type CiTarget, eachJob, type EndedRun, type ActionsJob, type OwnRun, partsProblem, standsInIf } from './ci.ts';

/** The workflow file a request names: the one place its name matters, since GitHub takes no workflow by its display name. */
export const ASKED_WORKFLOW_FILE = 'check.yml';

/** The commits a request asked about. */
export interface Asked {
  head: string;
  base: string;
  /** The commit merged into the base first; null for none. */
  after: string | null;
}

/** What a job of such a run says it checked. */
export interface AskedNotice extends Asked {
  /** The tree the base has once `after` is merged into it. */
  tree: string | null;
}

const SHA = '[0-9a-f]{40}|[0-9a-f]{64}';
const NOTICE = new RegExp(`^head (${SHA}) merged with base (${SHA})(?: after (${SHA}) giving tree (${SHA}))?$`);

/** The commits a job's annotations say it checked, or null when no notice says. */
export function readAskedNotice(annotations: unknown): AskedNotice | null {
  if (!Array.isArray(annotations)) return null;
  for (const a of annotations as (Record<string, unknown> | null)[]) {
    if (a?.['annotation_level'] !== 'notice' || a['title'] !== CHECKED_TITLE) continue;
    const m = NOTICE.exec(String(a['message'] ?? '').trim());
    if (m) return { head: m[1]!, base: m[2]!, after: m[3] ?? null, tree: m[4] ?? null };
  }
  return null;
}

/** How a call to GitHub ended (Ended in src/github.ts). */
interface CallEnd {
  how: 'exited' | 'limit' | 'gone';
  code: number | null;
  out: string;
  err: string;
}

/** gh's exit statuses, and a shell's, for a command that sent nothing: not logged in, not executable, not found. */
const SENT_NOTHING = [4, 126, 127];

/**
 * What GitHub's answer to a request says: the run it started; that it will
 * start none (a client error, or gh sent nothing); or neither, so that a run
 * may exist, and is looked for by the request's ID (runTitled).
 */
export function dispatchAnswer(end: CallEnd): { kind: 'run'; run: string } | { kind: 'refused'; why: string } | { kind: 'lost' } {
  if (end.how !== 'exited') return { kind: 'lost' };
  if (end.code === 0) {
    try {
      const run = String((JSON.parse(end.out) as { workflow_run_id?: unknown } | null)?.workflow_run_id ?? '');
      if (/^\d+$/.test(run)) return { kind: 'run', run };
    } catch { /* an answer from a version of the API that names no run */ }
    return { kind: 'lost' };
  }
  const said = end.err.split('\n').map((l) => l.trim()).filter(Boolean);
  const http = said.find((l) => /\(HTTP \d{3}\)/.test(l));
  const status = Number(/\(HTTP (\d{3})\)/.exec(http ?? '')?.[1] ?? 0);
  // 408: GitHub gave up waiting for the request, which it may have taken.
  if (status >= 400 && status < 500 && status !== 408) return { kind: 'refused', why: http! };
  if (SENT_NOTHING.includes(end.code!)) return { kind: 'refused', why: said[0] ?? `gh exited with status ${end.code}` };
  return { kind: 'lost' };
}

/**
 * Whether a refusal is about the PR's branch alone, which GitHub does not
 * have, as once the PR merged and its branch was deleted: it says nothing of
 * the workflow or the repository.
 */
export const noBranch = (why: string | null): boolean => /\bNo ref found for: /.test(why ?? '');

/** The run whose title holds the request's ID, in the pages of GitHub's list of runs; null when none does. Throws for an answer that is no such list, or not all of it, which cannot say there is none. */
export function runTitled(pages: unknown, request: string): string | null {
  const list = (Array.isArray(pages) ? pages : []) as ({ total_count?: unknown; workflow_runs?: unknown } | null)[];
  if (!list.length || !list.every((p) => Array.isArray(p?.workflow_runs))) throw new Error('GitHub gave no list of runs');
  const runs = list.flatMap((p) => p!.workflow_runs as Record<string, unknown>[]);
  const hit = runs.find((r) => r['event'] === 'workflow_dispatch' && String(r['display_title'] ?? '').split(/[^\w-]+/).includes(request));
  if (hit) return String(hit['id']);
  const [listed, total] = [new Set(runs.map((r) => String(r['id']))).size, Math.max(...list.map((p) => Number(p!.total_count)))];
  if (listed !== total) throw new Error(`GitHub listed ${listed} of ${total} runs`);
  return null;
}

/**
 * How a request ended.
 * - passed, failed, cancelled: its run did.
 * - unreadable: its run ended, and does not say it tested what was asked for.
 * - lost: whether GitHub started a run is not known.
 * - refused: GitHub started none.
 */
export type AskedOutcome = 'passed' | 'failed' | 'cancelled' | 'unreadable' | 'lost' | 'refused';

/**
 * The outcome of a run that ended, from its jobs, what each one's notice says
 * (by job id), and what was asked for. why follows the run in a sentence. A
 * failure needs no notice, since a merge that conflicts leaves none; a pass
 * needs every job's.
 */
export function askedOutcome(ended: EndedRun, notices: Map<string, AskedNotice | null>, asked: Asked): { outcome: AskedOutcome; why: string | null; tree: string | null } {
  const as = (outcome: AskedOutcome, why: string | null, tree: string | null = null) => ({ outcome, why, tree });
  const { jobs, conclusion } = ended;
  const named = (j: ActionsJob) => notices.get(j.id) ?? null;
  const trees = new Set(jobs.map((j) => named(j)?.tree ?? null));
  const other = jobs.find((j) => {
    const n = named(j);
    return n && (n.head !== asked.head || n.base !== asked.base || n.after !== asked.after);
  });
  if (other) return as('unreadable', `checked other commits than those asked for (${other.name})`);
  if (conclusion === 'cancelled') return as('cancelled', 'was cancelled');
  if (ended.ambiguous !== undefined) return as('unreadable', `was run again in part, and which of its jobs named ${ended.ambiguous} count is unclear`);
  // A stacked run's failure counts on the base's new tip as its pass does, once every job names the tree.
  if (jobs.some((j) => j.result === 'failed')) return as('failed', null, trees.size === 1 ? [...trees][0]! : null);
  if (conclusion !== 'success') return as('unreadable', conclusion === 'failure' ? 'ended in failure, but no failed job of it is named' : `ended ${conclusion}`);
  const not = jobs.find((j) => j.result !== 'passed');
  if (not) return as('unreadable', `ended in success, but ${not.name} ended ${not.result}`);
  const silent = jobs.find((j) => !named(j));
  if (silent) return as('unreadable', `passed, but ${silent.name} names no commits it checked`);
  const parts = partsProblem(jobs);
  if (parts) return as('unreadable', `passed, but ${parts}`);
  if (trees.size !== 1) return as('unreadable', 'passed, but its jobs name different trees');
  return as('passed', null, [...trees][0]!);
}

/**
 * Whether the PR's own run is later than one asked for on the same head. Run
 * ids grow, so they give the order, and never when a job started, since one
 * may wait long for a runner. A run started again keeps its id: once either
 * was, the latest attempts count, by when each began. Those times count too
 * beside a request whose run is not known, with when it was sent for its own.
 */
export function ownIsLater(own: OwnRun, asked: { run: string | null; at: string; attempt: Attempt | null }): boolean {
  const newer = asked.run !== null && Number(own.run) > Number(asked.run);
  const again = own.again || (own.attempt?.n ?? 1) > 1 || (asked.attempt?.n ?? 1) > 1;
  if (asked.run !== null && !again) return newer;
  // Of an attempt under way only its first job's start is known. It decides nothing yet, and is judged by its own start once it ended.
  const began = own.attempt?.at ?? own.going;
  return began === null ? newer : Date.parse(began) > Date.parse(asked.attempt?.at ?? asked.at);
}

/** A request about the PR's head and base as polled, for the Check line. */
export interface AskedRun {
  task: string;
  /** The Actions run; null until it is known, and for one GitHub did not start. */
  run: string | null;
  /** Null while it is under way. */
  outcome: AskedOutcome | null;
  why: string | null;
  after: string | null;
  /** The task whose PR's head `after` was, and that PR's number. */
  afterTask: string | null;
  afterPr: number | null;
  /** The branch builds on that task's, so nothing was merged first: the base it ran on, which is not the PR's. */
  within?: { baseRef: string; base: string };
  /** A stacked run whose first merge is what the base's tip now is (stackedOn): its result is one on that tip. */
  matches?: boolean;
  askedAt: string;
  sentAt: string | null;
  /** gh's error while the run could not be read as last tried. */
  error: string | null;
  jobs: ActionsJob[];
}

/** What the Check line says of a request: only a pass that is not stacked, or whose first merge is what the base now is, stands in for the check before merging. */
export function askedSentence(r: AskedRun, t: CiTarget): string {
  const { baseRef, base } = r.within ?? t;
  const first = r.after ? `${r.afterPr === null ? 'another PR' : `PR #${r.afterPr}`}'s ${r.after.slice(0, 12)}` : '';
  const after = first ? ` after ${first}` : '';
  const on = `it merged with ${baseRef} at ${base.slice(0, 12)}${r.within ? ` with ${first} in it` : r.matches ? '' : after}`;
  const asked = `asked for at ${r.askedAt}`;
  const what = r.run === null ? '' : ` (run ${r.run}, ${asked}${r.matches ? `, which tested it${after} before that merged` : ''}${r.jobs.length ? `: ${eachJob(r.jobs)}` : ''})`;
  switch (r.outcome) {
    case 'passed':
      return r.after && !r.matches ? `CI passed on ${on}${what}, which does not stand in for the check before merging.` : `CI passed on ${on}${what}, ${standsInIf(t)}`;
    case 'failed':
      return `CI failed on ${on}${what}; gh run view ${r.run} --repo ${t.repo} --log-failed shows why.`;
    case 'refused':
      return `GitHub refused to start the run of CI ${asked}: ${r.why?.replace(/\.$/, '')}.`;
    case null: {
      if (r.run === null) return `CI is to run on ${on}, as ${asked}; ${r.sentAt ? 'Callboard is finding out which run GitHub gave it' : 'Callboard has not sent the request yet'}${r.error ? `. gh cannot say: ${r.error}` : ''}.`;
      return `CI is running on ${on}${what}${r.error ? `, but gh cannot read it: ${r.error}` : ''}.`;
    }
    default:
      return `The run of CI ${asked} on ${on}${what} ${r.why}, so it does not stand in for the check before merging; to ask again: callboard ci run ${r.task}${r.afterTask ? ` --after ${r.afterTask}` : ''}.`;
  }
}
