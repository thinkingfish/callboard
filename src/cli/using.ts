// What sessions use: usage, agents, price, gc, and the status line.
import { parseArgs } from 'node:util';
import { nowMs } from '../clock.ts';
import { q } from '../store.ts';
import type { Ctx } from '../engine.ts';
import { AGENT_SORTS, AGENT_STATES, type AgentSort, agentsText, statuslineCommand } from '../agents.ts';
import {
  EXPORT_CALL_COLUMNS, EXPORT_TURN_COLUMNS, type UsageQuery, dismissPrice, missingReport, missingText, queryError, toCsv, usageExport, usageReport, usageText,
} from '../usage.ts';
import { DIMENSIONS, type Dimension, MEASURES, type Measure, PERIODS, type Period, type Where, dimensionName, parseWhen, parseWhere } from '../core/usage.ts';
import { sweepSessionLogs, sweepText } from '../sessionlogs.ts';
import { agentWorkspace, viewOf } from '../gate.ts';
import { delegateWorkspaces } from '../standing.ts';
import { die, notTaken, say, stdinText, tickLock, unusedArg, viewArgs } from './common.ts';
import { GC_OPTIONS } from './access.ts';

export const USAGE_INSTEAD = 'One task: callboard usage --where task=T. One workspace: callboard usage --workspace W. Every flag: callboard help';

/** callboard statusline. */
export function statuslineCmd(rest: string[]): void {
  // Must never fail the harness: what the profile's own status line prints, or nothing.
  const a = parseArgs({ args: rest, options: { launch: { type: 'string' } }, allowPositionals: true, strict: false });
  let stdin = '';
  try {
    stdin = stdinText();
  } catch {
    /* no input */
  }
  process.stdout.write(statuslineCommand(typeof a.values.launch === 'string' ? a.values.launch : null, stdin));
  return;
}

/** callboard gc. */
export function gcCmd(c: Ctx, rest: string[]): void {
  const { db } = c;
  const a = viewArgs('gc', rest, GC_OPTIONS,
    'It covers whole workspaces: callboard gc --dry-run --workspace W lists one\'s logs. What it deleted of one task: callboard log <task>');
  const named = a.values.workspace;
  let client: string | string[] | null = named ?? null;
  // From a terminal, a delegate is known only by --as, which the gate lets through with --dry-run alone. A session's --as ends at the gate.
  const as = a.values.as;
  if (as) {
    if (as.length > 1 || !as[0]) die('--as names one agent');
    const held = delegateWorkspaces(db, as[0]);
    if (!held.length) die(`gc: ${as[0]} holds no delegation in any workspace, so there is nothing for it to list`);
    // In the same words whether or not the workspace exists.
    if (named !== undefined && !held.includes(named)) die(`gc: ${as[0]} holds no delegation in a workspace named ${named}`);
    client = named ?? held;
  }
  if (named !== undefined && !q.client(db, named)) die(`no workspace named ${named}`);
  // A sweep reads usage and deletes files a pass would read: never beside one.
  const lock = tickLock(db, 'callboard gc', say);
  if ('heldBy' in lock) die(`nothing swept. ${notTaken(db, lock.heldBy)}`);
  try {
    const dryRun = !!a.values['dry-run'];
    say(sweepText(sweepSessionLogs(c, { dryRun, unbounded: true, client }), dryRun));
  } finally {
    lock.release();
  }
  return;
}

/** callboard price. */
export function priceCmd(c: Ctx, rest: string[]): void {
  const { db } = c;
  const model = rest[1];
  if (rest[0] !== 'dismiss' || !model || rest.length > 2) die('usage: price dismiss <model>');
  if (!dismissPrice(db, model)) die(`${model} has no [price] item: callboard attention lists the models with no price`);
  say(`${model} stays with no price: callboard usage shows its tokens with no cost, and attention does not list it again. To price it later: callboard config set price`);
  return;
}

/** callboard agents. */
export function agentsCmd(c: Ctx, rest: string[]): void {
  const { db } = c;
  const a = viewArgs('agents', rest, { workspace: { type: 'string' }, all: { type: 'boolean' }, task: { type: 'string' }, state: { type: 'string' }, profile: { type: 'string' }, sort: { type: 'string' } },
    'One task\'s sessions: callboard agents --task T. One workspace\'s: callboard agents --workspace W');
  const own = agentWorkspace(db);
  if (own !== undefined && a.values.workspace !== undefined && a.values.workspace !== own) die("a session Callboard launched sees only its own workspace's agents; run callboard agents without --workspace");
  if (a.values.workspace !== undefined && !q.client(db, a.values.workspace)) die(`no workspace ${a.values.workspace}`);
  const sort = a.values.sort ?? 'task';
  if (!(AGENT_SORTS as string[]).includes(sort)) die(`--sort takes ${AGENT_SORTS.join(', ')}`);
  if (a.values.state !== undefined && !(AGENT_STATES as string[]).includes(a.values.state)) die(`--state takes ${AGENT_STATES.join(', ')}`);
  say(agentsText(c, { client: a.values.workspace, all: a.values.all, task: a.values.task, state: a.values.state, profile: a.values.profile, sort: sort as AgentSort }));
  return;
}

/** callboard usage. */
export function usageCmd(c: Ctx, rest: string[]): void {
  const { db } = c;
  // export is a word, not a flag: the lane gate may put --workspace before it.
  const a = viewArgs('usage', rest, {
    rows: { type: 'string', multiple: true }, by: { type: 'string', multiple: true }, cols: { type: 'string' }, where: { type: 'string', multiple: true },
    measure: { type: 'string' }, top: { type: 'string' }, 'list-missing': { type: 'string' }, per: { type: 'string' },
    since: { type: 'string' }, until: { type: 'string' }, workspace: { type: 'string' }, json: { type: 'boolean' }, csv: { type: 'boolean' }, turns: { type: 'boolean' },
  }, USAGE_INSTEAD, Infinity);
  const exporting = a.positionals[0] === 'export';
  const extra = a.positionals[exporting ? 1 : 0];
  if (extra !== undefined) unusedArg(exporting ? 'usage export' : 'usage', `"${extra}"`, USAGE_INSTEAD);
  // The pivot's flags mean nothing to a list of calls or turns.
  const list = exporting ? 'usage export' : a.values['list-missing'] !== undefined ? 'usage --list-missing' : null;
  const unused = list && (['rows', 'by', 'cols', 'per', 'top', ...(exporting ? ['measure', 'list-missing'] as const : [])] as const).find((f) => a.values[f] !== undefined);
  if (unused) unusedArg(list, `--${unused}`, `It lists ${exporting ? 'the calls, or with --turns the turns,' : 'turns'} one by one: --where D=V, --since, and --until choose which`);
  const own = agentWorkspace(db);
  if (own !== undefined && a.values.workspace !== undefined && a.values.workspace !== own) die("a session Callboard launched sees only its own workspace's usage; run callboard usage without --workspace");
  if (a.values.workspace !== undefined && !q.client(db, a.values.workspace)) die(`no workspace ${a.values.workspace}`);
  const dims = (flag: string, vs: string[] | undefined) => {
    const out = (vs ?? []).flatMap((v) => v.split(',')).map((v) => dimensionName(v.trim())).filter(Boolean);
    for (const d of out) if (!(DIMENSIONS as readonly string[]).includes(d)) die(`--${flag} takes ${DIMENSIONS.join(', ')}`);
    return out as Dimension[];
  };
  const rowsNamed = [...dims('rows', a.values.rows), ...dims('by', a.values.by)];
  const cols = a.values.cols === undefined || a.values.cols === 'none' ? null : dims('cols', [a.values.cols]);
  if (cols && cols.length !== 1) die('--cols takes one dimension');
  const per = a.values.per;
  if (per !== undefined && !(PERIODS as readonly string[]).includes(per)) die(`--per takes ${PERIODS.join(' or ')}`);
  const missing = a.values['list-missing'];
  const measure = a.values.measure ?? (missing !== undefined ? 'coverage' : 'cost');
  if (!(MEASURES as readonly string[]).includes(measure)) die(`--measure takes ${MEASURES.join(', ')}`);
  if (missing !== undefined && measure !== 'coverage') die('--list-missing lists the turns that did not invoke a skill: it goes with --measure coverage');
  let top: number | null = null;
  if (a.values.top !== undefined) {
    top = Number(a.values.top);
    if (!Number.isInteger(top) || top < 1) die('--top takes a whole number, 1 or more');
  }
  let where: Where = {};
  let since: number | null = null;
  let until: number | null = null;
  try {
    where = parseWhere(a.values.where ?? []);
    if (a.values.since !== undefined) since = parseWhen(a.values.since, nowMs());
    if (a.values.until !== undefined) until = parseWhen(a.values.until, nowMs());
  } catch (e) {
    die((e as Error).message);
  }
  const query: UsageQuery = {
    rows: rowsNamed.length ? rowsNamed : undefined, per: (per ?? null) as Period | null, cols: cols ? cols[0]! : null, where,
    measure: measure as Measure, top, skill: missing ?? null, since, until, client: viewOf(db, a.values.workspace).client,
  };
  if (exporting) {
    if (a.values.csv === a.values.json) die('usage: usage export --csv|--json [--turns] [--where D=V]… [--since WHEN] [--until WHEN] [--workspace W]');
    const what = a.values.turns ? 'turns' : 'calls';
    let recs: ReturnType<typeof usageExport> = [];
    try {
      recs = usageExport(db, query, what);
    } catch (e) {
      die((e as Error).message);
    }
    say(a.values.csv ? toCsv(what === 'turns' ? EXPORT_TURN_COLUMNS : EXPORT_CALL_COLUMNS, recs) : JSON.stringify(recs, null, 2));
    return;
  }
  if (a.values.csv || a.values.turns) die('--csv and --turns go with usage export');
  const err = queryError(query);
  if (err) die(err);
  if (missing !== undefined) {
    const r = missingReport(db, query, missing);
    say(a.values.json ? JSON.stringify(r, null, 2) : missingText(r));
    return;
  }
  const report = usageReport(db, query);
  say(a.values.json ? JSON.stringify(report, null, 2) : usageText(report));
  return;
}
