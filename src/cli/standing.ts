// What the developer hands to a delegate, and its own record: delegate,
// instruction, worknote, and note.
import { resolve } from 'node:path';
import type { DB } from '../db.ts';
import { nowMs } from '../clock.ts';
import { expandHome } from '../paths.ts';
import { all, q } from '../store.ts';
import type { Ctx } from '../engine.ts';
import { repoRoot } from '../launch.ts';
import { clock } from '../view.ts';
import {
  DELEGATION_KINDS, type DelegationKind, KIND_HELP, UNTIL_USAGE, addDelegation, addNote, delegationsText, isDelegationKind, parseUntil, removeDelegation,
  scopeOf as delegationScope,
} from '../delegate.ts';
import {
  addStanding, addWorknote, answersText, changeStanding, changeWorknote, delegateWorkspace, delegateWorkspaces, doneWorknote, endStanding, handoffText as delegateHandoffText, inForceCount,
  standingOf, standingText, stateOf, taskIn, useStanding, worknoteOf, worknoteText,
} from '../standing.ts';
import { LIMITS, isStandingKind, isWorknoteKind, parseRef, standingProblem, tasksOf } from '../core/standing.ts';
import { acting, args, die, knownWorkspace, say } from './common.ts';
import { self } from './access.ts';

// ---------------------------------------------------------------- a delegate's own record
//
// Standing instructions, working notes, and the handoff (src/standing.ts).
// The developer runs these for any delegate; a delegate, for itself, once
// delegateSelf has set self.

export const BECAUSE = "--because is required: quote the developer's words that gave you this instruction";

/** Today, as the developer's calendar reads it: YYYY-MM-DD. */
export function today(): string {
  const d = new Date(nowMs());
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** An instruction's end from --until or --tasks: an expiry ahead, or tasks of its workspace. */
/** An instruction's end from --until or --tasks; `empty` says what to do instead of a --tasks list that names no task. */
export function endOf(db: DB, client: string, until: string | undefined, tasks: string | undefined, empty: string): { endsAt: string | null; tasks: string[] } {
  if (until !== undefined && tasks !== undefined) die('give --until or --tasks, not both');
  if (until !== undefined) {
    const at = parseUntil(until, nowMs());
    if (!at) die(UNTIL_USAGE);
    return { endsAt: at, tasks: [] };
  }
  const ids = (tasks ?? '').split(',').map((x) => x.trim()).filter(Boolean);
  // An explicit list with no ID (", ", or an empty shell expansion) would take the limit away: refused, never read as no limit.
  if (tasks !== undefined && !ids.length) die(`--tasks names no task; ${empty}`);
  for (const id of ids) if (!taskIn(db, client, id)) die(`no task ${id} in workspace ${client}`);
  return { endsAt: null, tasks: [...new Set(ids)] };
}

/** The instruction a ref names: for a delegate, one of its own in its workspace; for the developer, one of the workspace they named, if any. */
export function ownStanding(db: DB, ref: string | undefined, usage: string, workspace?: string) {
  const id = ref === undefined ? null : parseRef(ref, 'G');
  if (id === null) die(`usage: ${usage}`);
  const s = standingOf(db, id);
  if (self) {
    if (!s || s.client !== self.client) die(`no instruction G${id} of ${self.agent}'s in workspace ${self.client}`);
    if (s.agent !== self.agent) die(`G${id} is ${s.agent}'s instruction, not ${self.agent}'s`);
  } else if (!s) die(`no instruction G${id}`);
  else if (workspace !== undefined && s.client !== workspace) die(`G${id} is an instruction of workspace ${s.client}, not ${workspace}; nothing changed`);
  return s;
}

export function instructionCmd(db: DB, rest: string[], say: (s: string) => void): void {
  const [sub, ...more] = rest;
  const mine = self;
  const by = mine?.agent ?? 'developer';
  if (sub === 'list') {
    const a = args(more, { workspace: { type: 'string' }, agent: { type: 'string' }, all: { type: 'boolean' }, log: { type: 'boolean' } });
    if (!mine && a.values.workspace !== undefined && !q.client(db, a.values.workspace)) die(`no workspace ${a.values.workspace}`);
    const clients = mine ? [mine.client] : a.values.workspace !== undefined ? [a.values.workspace] : null;
    say(standingText(db, { clients, agent: a.values.agent, all: a.values.all, log: a.values.log }));
    return;
  }
  if (sub === 'add') {
    const a = args(more, {
      kind: { type: 'string' }, topic: { type: 'string' }, because: { type: 'string' }, on: { type: 'string' }, until: { type: 'string' }, tasks: { type: 'string' },
      agent: { type: 'string' }, workspace: { type: 'string' },
    });
    const usage = 'instruction add --kind grant|rule|preference|setup --topic "<a line>" "<text>" [--because "<the developer\'s words>"] [--on YYYY-MM-DD] [--until <time> | --tasks a,b]';
    const kind = a.values.kind;
    if (kind === undefined || !isStandingKind(kind)) die(`--kind is grant, rule, preference, or setup${kind === undefined ? '' : `, not "${kind}"`}. ${usage}`);
    let client: string;
    let agent: string;
    if (mine) {
      if (a.values.agent !== undefined && a.values.agent !== mine.agent) die(`--agent: a delegate records instructions only for itself, ${mine.agent}`);
      if (a.values.because === undefined) die(BECAUSE);
      ({ agent, client } = mine);
    } else {
      if (a.values.agent === undefined) die('instruction add needs --agent <delegate>: the delegate the instruction is for');
      agent = a.values.agent;
      const r = delegateWorkspace(db, agent, a.values.workspace);
      if ('refuse' in r) die(r.refuse);
      client = r.client;
    }
    const on = a.values.on ?? today();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(on)) die('--on takes the day the developer said it: YYYY-MM-DD');
    const topic = (a.values.topic ?? '').trim();
    const text = a.positionals.join(' ').trim();
    const source = (a.values.because ?? 'set by the developer').trim();
    const problem = standingProblem({ topic: a.values.topic ?? '', text, source });
    if (problem) die(`instruction add: ${problem}. ${usage}`);
    const end = endOf(db, client, a.values.until, a.values.tasks, 'name one or more (--tasks demo.1,demo.2), or leave --tasks out');
    const s = addStanding(db, client, agent, { kind, topic, text, source, sourceOn: on, endsAt: end.endsAt, tasks: end.tasks }, by);
    say(`G${s.id} recorded for ${agent} in workspace ${client}: [${s.kind}] ${s.topic}. Each change is logged; ${mine ? 'the developer sees it and can end it' : `${agent} reads it in its handoff`}: callboard instruction list --agent ${agent}`);
    return;
  }
  if (sub === 'change') {
    const a = args(more, {
      kind: { type: 'string' }, topic: { type: 'string' }, text: { type: 'string' }, because: { type: 'string' }, on: { type: 'string' },
      until: { type: 'string' }, tasks: { type: 'string' }, 'no-end': { type: 'boolean' }, workspace: { type: 'string' },
    });
    if (!mine) knownWorkspace(db, a.values.workspace);
    const s = ownStanding(db, a.positionals[0], 'instruction change G<n> [--kind K] [--topic T] [--text "<text>"] [--until <time> | --tasks a,b | --no-end] [--because "<the developer\'s words>"]', a.values.workspace);
    if (mine && a.values.because === undefined) die(BECAUSE);
    if (s.ended_at) die(`G${s.id} has ended; add a new instruction instead`);
    const kind = a.values.kind;
    if (kind !== undefined && !isStandingKind(kind)) die(`--kind is grant, rule, preference, or setup, not "${kind}"`);
    const because = (a.values.because ?? 'changed by the developer').trim();
    const problem = standingProblem({ topic: a.values.topic, text: a.values.text, source: a.values.because === undefined ? undefined : because });
    if (problem) die(`instruction change: ${problem}`);
    if (a.values.on !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(a.values.on)) die('--on takes the day the developer said it: YYYY-MM-DD');
    const ending = a.values.until !== undefined || a.values.tasks !== undefined || !!a.values['no-end'];
    if (a.values['no-end'] && (a.values.until !== undefined || a.values.tasks !== undefined)) die('--no-end takes the end away: leave out --until and --tasks');
    const end = ending ? endOf(db, s.client, a.values.until, a.values.tasks, 'to end its limit to tasks, use --no-end') : { endsAt: null, tasks: [] };
    const changed = changeStanding(db, s, {
      kind, topic: a.values.topic?.trim(), text: a.values.text?.trim(), sourceOn: a.values.on ?? today(), end: ending, endsAt: end.endsAt, tasks: end.tasks,
    }, by, because, a.values.because !== undefined);
    say(changed.length ? `G${s.id} changed: ${changed.join(', ')}` : `G${s.id}: nothing changed`);
    return;
  }
  if (sub === 'end') {
    const a = args(more, { because: { type: 'string' }, workspace: { type: 'string' } });
    if (!mine) knownWorkspace(db, a.values.workspace);
    const s = ownStanding(db, a.positionals[0], 'instruction end G<n> [--because "<why>"]', a.values.workspace);
    if (mine && a.values.because === undefined) die(BECAUSE);
    // A blank quote is refused as add and change refuse it, before anything ends or is logged.
    const problem = a.values.because === undefined ? null : standingProblem({ source: a.values.because });
    if (problem) die(`instruction end: ${problem}`);
    if (s.ended_at) die(`G${s.id} has already ended`);
    endStanding(db, s, by, (a.values.because ?? 'ended by the developer').trim());
    say(`G${s.id} ended${mine ? '' : `; ${s.agent}'s next handoff says to stop following it`}`);
    return;
  }
  if (sub === 'use') {
    // delegateGate refused it without --as: a use is the delegate's.
    const a = args(more, { task: { type: 'string' }, note: { type: 'string' }, workspace: { type: 'string' } });
    const s = ownStanding(db, a.positionals[0], 'instruction use G<n> [--task T] [--note "<what you did>"]');
    const state = stateOf(db, s);
    if (state !== 'in force') die(`G${s.id} is not in force (${state}); nothing recorded`);
    const task = a.values.task;
    if (task !== undefined && !taskIn(db, s.client, task)) die(`no task ${task} in workspace ${s.client}`);
    const only = tasksOf(s);
    if (only.length && task === undefined) die(`G${s.id} is for ${only.join(', ')} only: name the task with --task`);
    if (only.length && !only.includes(task!)) die(`G${s.id} is for ${only.join(', ')} only`);
    const note = a.values.note?.trim() || null;
    if (note && note.length > LIMITS.use) die(`the note is ${note.length} characters; the limit is ${LIMITS.use}`);
    const n = useStanding(db, s, mine!.agent, task ?? null, note);
    say(`G${s.id} used${task ? ` on ${task}` : ''} (${n} use${n === 1 ? '' : 's'})`);
    return;
  }
  die('usage: instruction add|change|end|use|list ... (callboard help instruction)');
}

export function worknoteCmd(db: DB, rest: string[], say: (s: string) => void): void {
  const [sub, ...more] = rest;
  const mine = self;
  if (sub === 'list') {
    const a = args(more, { workspace: { type: 'string' }, agent: { type: 'string' }, all: { type: 'boolean' } });
    if (mine) {
      if (a.values.agent !== undefined && a.values.agent !== mine.agent) die(`worknote list: a delegate reads its own notes; the developer reads ${a.values.agent}'s`);
      say(worknoteText(db, { clients: [mine.client], agent: mine.agent, all: a.values.all }));
      return;
    }
    if (a.values.workspace !== undefined && !q.client(db, a.values.workspace)) die(`no workspace ${a.values.workspace}`);
    say(worknoteText(db, { clients: a.values.workspace !== undefined ? [a.values.workspace] : null, agent: a.values.agent, all: a.values.all }));
    return;
  }
  // delegateGate refused the rest without --as: they are the delegate's.
  const me = mine!;
  const own = (ref: string | undefined, usage: string) => {
    const id = ref === undefined ? null : parseRef(ref, 'F');
    if (id === null) die(`usage: ${usage}`);
    const n = worknoteOf(db, id);
    if (!n || n.client !== me.client || n.agent !== me.agent) die(`no working note F${id} of ${me.agent}'s in workspace ${me.client}`);
    return n;
  };
  const checked = (text: string) => {
    if (!text) die('the note is empty');
    if (text.length > LIMITS.worknote) die(`the note is ${text.length} characters; the limit is ${LIMITS.worknote}`);
    return text;
  };
  if (sub === 'add') {
    const a = args(more, { kind: { type: 'string' }, task: { type: 'string' }, workspace: { type: 'string' } });
    const kind = a.values.kind ?? 'note';
    if (!isWorknoteKind(kind)) die(`--kind is waiting, promise, check, or note, not "${kind}"`);
    const task = a.values.task;
    if (task !== undefined && !taskIn(db, me.client, task)) die(`no task ${task} in workspace ${me.client}`);
    const id = addWorknote(db, me, kind, task ?? null, checked(a.positionals.join(' ').trim()));
    say(`F${id} recorded for ${me.agent} in workspace ${me.client}; mark it done with: callboard worknote done F${id} --as ${me.agent}`);
    return;
  }
  if (sub === 'change') {
    const a = args(more, { workspace: { type: 'string' } });
    const n = own(a.positionals[0], 'worknote change F<n> "<text>"');
    changeWorknote(db, n.id, checked(a.positionals.slice(1).join(' ').trim()));
    say(`F${n.id} changed`);
    return;
  }
  if (sub === 'done') {
    const a = args(more, { note: { type: 'string' }, workspace: { type: 'string' } });
    const n = own(a.positionals[0], 'worknote done F<n> [--note "<how it ended>"]');
    if (n.done_at) die(`F${n.id} is done already`);
    doneWorknote(db, n.id, a.values.note?.trim() || null);
    say(`F${n.id} done`);
    return;
  }
  die('usage: worknote add|change|done|list ... (callboard help worknote)');
}

export function delegateHandoff(c: Ctx, argv: string[], say: (s: string) => void): void {
  const a = args(argv, { peek: { type: 'boolean' }, answers: { type: 'boolean' }, workspace: { type: 'string' } });
  const named = a.positionals[0];
  if (self) {
    if (named !== undefined && named !== self.agent) die(`delegate handoff: a delegate reads its own handoff; the developer reads ${named}'s`);
    let text: string;
    try {
      text = a.values.answers ? answersText(c.db, self.client, self.agent) : delegateHandoffText(c, self.client, self.agent, !a.values.peek);
    } catch (e) {
      die((e as Error).message);
    }
    process.stdout.write(text);
    return;
  }
  if (named === undefined) die('delegate handoff names the delegate: callboard delegate handoff <agent> [--workspace W]');
  const r = delegateWorkspace(c.db, named, a.values.workspace);
  if ('refuse' in r) die(r.refuse);
  // The developer's read: what the delegate would resume from, never recorded as its handoff.
  process.stdout.write(a.values.answers ? answersText(c.db, r.client, named) : delegateHandoffText(c, r.client, named, false));
  void say;
}

/** The kinds a --what list names. */
export function kindsOf(what: string | undefined, required: boolean): DelegationKind[] | null {
  if (what === undefined) {
    if (required) die(`name what it covers: --what <kind>[,<kind>...]; the kinds are ${DELEGATION_KINDS.join(', ')}`);
    return null;
  }
  const ks = what.split(',').map((k) => k.trim()).filter(Boolean);
  const bad = ks.filter((k) => !isDelegationKind(k));
  if (bad.length || !ks.length) die(`unknown kind ${bad.join(', ') || '(none)'}; the kinds are ${DELEGATION_KINDS.join(', ')}`);
  return [...new Set(ks)] as DelegationKind[];
}

/** callboard delegate. */
export function delegateCmd(c: Ctx, rest: string[]): void {
  const { db } = c;
  const [sub, agent] = rest;
  if (sub === 'list') {
    const a = args(rest.slice(1), { workspace: { type: 'string' } });
    if (a.values.workspace !== undefined && !q.client(db, a.values.workspace)) die(`no workspace ${a.values.workspace}`);
    say(delegationsText(db, a.values.workspace));
    // Each delegate's standing instructions in force, counted: instruction list shows them.
    const pairs = all<{ client: string; agent: string }>(db, 'SELECT DISTINCT client, agent FROM delegations ORDER BY agent, client')
      .filter((d) => a.values.workspace === undefined || d.client === a.values.workspace);
    for (const d of pairs) {
      const n = inForceCount(db, d.client, d.agent);
      if (!n) continue;
      const several = delegateWorkspaces(db, d.agent).length > 1;
      say(`${d.agent}${several ? ` in workspace ${d.client}` : ''}: ${n} standing instruction${n === 1 ? '' : 's'} in force (callboard instruction list --agent ${d.agent}${several ? ` --workspace ${d.client}` : ''})`);
    }
    return;
  }
  if (sub === 'handoff') return delegateHandoff(c, rest.slice(1), say);
  if (sub !== 'add' && sub !== 'rm') die('usage: delegate add <agent> --what <kind>[,<kind>...] (--workspace W | --initiative I | --repo PATH) | delegate rm <agent> [--what ...] [scope] | delegate list [--workspace W]');
  if (!agent || agent.startsWith('-')) die(`delegate ${sub} needs the agent's name, for example claude-lead`);
  const a = args(rest.slice(2), { what: { type: 'string' }, workspace: { type: 'string' }, initiative: { type: 'string' }, repo: { type: 'string' } });
  const kinds = kindsOf(a.values.what, sub === 'add');
  const named = a.values.workspace !== undefined || a.values.initiative !== undefined || a.values.repo !== undefined;
  let scope = null;
  try {
    scope = sub === 'add' || named ? delegationScope(db, { ...a.values, repo: a.values.repo === undefined ? undefined : repoRoot(resolve(expandHome(a.values.repo))) }) : null;
  } catch (e) {
    die((e as Error).message);
  }
  const changed = (f: () => string): void => {
    try {
      say(f());
    } catch (e) {
      die((e as Error).message);
    }
  };
  if (sub === 'add') {
    // Decisions are recorded by name: a delegate of this one would read as the developer.
    if (agent.trim().toLowerCase() === 'developer') die('delegate add: Callboard records you by the name developer, so no delegate can have it; choose another');
    changed(() => addDelegation(db, agent, kinds!, scope!));
    for (const k of kinds!) say(`  ${k}: ${KIND_HELP[k]}`);
    say(`Never delegated: delivery on|off, workspace and profile settings, preferences, answers to a task's question, verdicts, and another workspace's work. ${agent} acts with --as ${agent}; from a session Callboard launched, under its own agent name.`);
  } else {
    changed(() => removeDelegation(db, agent, kinds, scope));
  }
  return;
}

/** callboard note. */
export function noteCmd(c: Ctx, rest: string[]): void {
  const { db } = c;
  // checkDelegated has confirmed the task and the delegation.
  const task = rest[0]!;
  // --until is taken out by hand: the status's own words are left as written.
  const words = rest.slice(1);
  let until: string | null = null;
  const at = words.findIndex((w) => w === '--until' || w.startsWith('--until='));
  if (at >= 0) {
    const value = words[at]!.startsWith('--until=') ? words[at]!.slice('--until='.length) : words[at + 1];
    words.splice(at, words[at]!.startsWith('--until=') ? 1 : 2);
    until = value === undefined ? null : parseUntil(value, nowMs());
    if (!until) die(UNTIL_USAGE);
  }
  const text = words.join(' ').trim();
  if (!text) die(`usage: note <task> "<status>" [--until <time>] --as ${acting!.agent}`);
  if (text.length > 300) die('a status line is at most 300 characters');
  addNote(db, task, acting!.agent, text, until);
  say(`${task}: status from ${acting!.agent} recorded${until ? `, good until ${clock(until)}` : ''}; attention shows it on the items delegated to ${acting!.agent}`);
  return;
}
