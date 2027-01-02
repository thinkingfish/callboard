// callboard idea.
import { readFileSync } from 'node:fs';
import type { DB } from '../db.ts';
import { writeSpool } from '../spool.ts';
import { all, q } from '../store.ts';
import { discardTask } from '../tasks.ts';
import {
  IDEA_NOTE_LIMIT, type IdeaFields, type IdeaRow, acceptIdea, addIdea, answerIdea, checkedAnswer, dropIdea, editIdea, ideaListText, ideaOf, ideaShowText, ideaView, ideaViews,
  labelIdea, markDone, reopenIdea, splitIdea, staleQuestion, unanswerable,
} from '../ideas.ts';
import { BLOCKER_KINDS, IDEA_STATUSES, type IdeaStatus, ideaId, isBlockerKind, isIdeaStatus, parseIdeaId } from '../core/ideas.ts';
import { args, attempt, die, flagValues, knownWorkspace, noInitiative, readBrief, viewArgs, withoutFlag } from './common.ts';
import { taskAdd } from './tasks.ts';

/** The options idea add and idea edit take. */
export const IDEA_FIELDS = {
  workspace: { type: 'string' }, initiative: { type: 'string' }, 'brief-file': { type: 'string' }, 'brief-path': { type: 'string' },
  'blocker-kind': { type: 'string' }, blocker: { type: 'string' }, 'blocker-ref': { type: 'string' }, 'first-discussed': { type: 'string' },
  source: { type: 'string' }, parent: { type: 'string' },
} as const;

export const IDEA_USAGE = 'usage: idea add|edit|label|done|drop|reopen|accept|answer|list|show|split|queue|propose ... (see callboard help)';

/** The fields idea add and idea edit were given, as stored. */
export function ideaFields(v: { [K in keyof typeof IDEA_FIELDS]?: string }): IdeaFields {
  const f: IdeaFields = {};
  if (v.initiative !== undefined) f.initiative = v.initiative || null;
  if (v['brief-file'] !== undefined && v['brief-path'] !== undefined) die('pass --brief-file (the brief as text) or --brief-path (a design document that is the brief), not both');
  if (v['brief-file'] !== undefined) f.brief = readBrief(v['brief-file']);
  if (v['brief-path'] !== undefined) f.briefPath = v['brief-path'];
  if (v['blocker-kind'] !== undefined) {
    if (!isBlockerKind(v['blocker-kind'])) die(`--blocker-kind is one of ${BLOCKER_KINDS.join(', ')}, not ${v['blocker-kind']}`);
    f.blockerKind = v['blocker-kind'];
  }
  if (v['blocker-ref'] !== undefined) f.blockerRef = v['blocker-ref'];
  if (v.blocker !== undefined) f.blocker = v.blocker;
  if (v['first-discussed'] !== undefined) f.firstDiscussed = v['first-discussed'];
  if (v.source !== undefined) f.source = v.source;
  if (v.parent !== undefined) {
    const n = parseIdeaId(v.parent);
    if (n === null) die(`--parent names an idea like I3, not ${v.parent}`);
    f.parent = n;
  }
  return f;
}

/** The workspace a new idea belongs to: --workspace, or the workspace of its initiative or parent, or the only workspace there is. */
export function ideaWorkspace(db: DB, v: { workspace?: string; initiative?: string; parent?: string }): string {
  if (v.workspace !== undefined) {
    if (!q.client(db, v.workspace)) die(`no workspace ${v.workspace}; callboard workspace list shows them`);
    return v.workspace;
  }
  if (v.initiative) {
    const i = q.initiative(db, v.initiative);
    if (!i) noInitiative(db, v.initiative);
    return i.client;
  }
  const parent = parseIdeaId(v.parent);
  if (parent !== null) return attempt(() => ideaOf(db, v.parent)).client;
  const clients = all<{ name: string }>(db, 'SELECT name FROM clients ORDER BY name').map((r) => r.name);
  if (clients.length === 1) return clients[0]!;
  die(clients.length ? `name the workspace the idea is for: --workspace W (one of ${clients.join(', ')}), or --initiative I` : 'no workspace yet: add one with callboard workspace set <name> first');
}

/** callboard idea: the developer's ideas, and an agent's read of its own workspace's. */
export function ideaCommand(db: DB, rest: string[], say: (s: string) => void): void {
  const [sub, ...more] = rest;
  switch (sub) {
    case 'add': {
      const a = args(more, IDEA_FIELDS);
      const title = a.positionals.join(' ').trim();
      if (!title) die('usage: idea add "<title>" [--workspace W] [--initiative I] [--brief-file F | --brief-path P] [--blocker-kind K --blocker "<text>" [--blocker-ref ID]] [--first-discussed YYYY-MM-DD] [--source "<text>"] [--parent I<n>]');
      const client = ideaWorkspace(db, a.values);
      const n = attempt(() => addIdea(db, client, { ...ideaFields(a.values), title }));
      say(`idea ${ideaId(n)} added for workspace ${client}: ${title}`);
      return;
    }
    case 'edit': {
      const a = args(more, IDEA_FIELDS);
      const [ref, ...words] = a.positionals;
      if (!ref) die('usage: idea edit I<n> ["<new title>"] [--initiative I] [--brief-file F | --brief-path P] [--blocker-kind K ...] [--first-discussed D] [--source S] [--parent I<n>]');
      const idea = attempt(() => ideaOf(db, ref));
      const f = ideaFields(a.values);
      if (words.length) f.title = words.join(' ');
      if (a.values.workspace !== undefined) f.client = a.values.workspace;
      say(attempt(() => editIdea(db, idea.id, f)));
      return;
    }
    case 'label': {
      const a = args(more, { remove: { type: 'boolean' } });
      const [ref, ...labels] = a.positionals;
      if (!ref || !labels.length) die('usage: idea label I<n> <label>... [--remove]');
      const idea = attempt(() => ideaOf(db, ref));
      say(attempt(() => labelIdea(db, idea.id, labels, !!a.values.remove)));
      return;
    }
    case 'done': case 'reopen': case 'accept': {
      const [ref, ...extra] = more;
      if (!ref || extra.length) die(`usage: idea ${sub} I<n>`);
      const idea = attempt(() => ideaOf(db, ref));
      say(attempt(() => (sub === 'done' ? markDone : sub === 'reopen' ? reopenIdea : acceptIdea)(db, idea.id)));
      return;
    }
    case 'drop': {
      const a = args(more, { reason: { type: 'string' }, question: { type: 'string' } });
      const [ref, ...extra] = a.positionals;
      if (!ref || extra.length || a.values.reason === undefined) die('usage: idea drop I<n> --reason "<why>" [--question "<text>"]: the reason is kept, so the idea is not proposed again');
      const idea = attempt(() => ideaOf(db, ref));
      say(attempt(() => dropIdea(db, idea.id, a.values.reason!, a.values.question)));
      return;
    }
    case 'list': {
      const a = viewArgs('idea list', more, { workspace: { type: 'string' }, status: { type: 'string' }, all: { type: 'boolean' }, label: { type: 'string' } },
        'One idea: callboard idea show I<n>. Some of them: callboard idea list [--workspace W] [--status S[,S...]] [--label L] [--all]');
      if (a.values.all && a.values.status !== undefined) die('idea list --status lists the ideas of the statuses you name, done and dropped ones too: leave out --all');
      let status: IdeaStatus[] | undefined;
      if (a.values.status !== undefined) {
        const ss = a.values.status.split(',').map((x) => x.trim()).filter(Boolean);
        const bad = ss.filter((x) => !isIdeaStatus(x));
        if (bad.length || !ss.length) die(`--status is one or more of ${IDEA_STATUSES.join(', ')}, not ${bad.join(', ') || '(none)'}`);
        status = ss as IdeaStatus[];
      }
      const f = { client: knownWorkspace(db, a.values.workspace), status, all: !!a.values.all, label: a.values.label };
      say(ideaListText(ideaViews(db, f), f));
      return;
    }
    case 'show': {
      const a = args(more, { workspace: { type: 'string' } });
      const [ref, ...extra] = a.positionals;
      if (!ref || extra.length) die('usage: idea show I<n>');
      const ws = knownWorkspace(db, a.values.workspace);
      const idea = attempt(() => ideaOf(db, ref, ws));
      say(ideaShowText(ideaView(db, idea.id)!));
      return;
    }
    case 'split': {
      const [ref, ...titles] = more;
      if (!ref || !titles.length) die('usage: idea split I<n> "<stage title>"...: each title becomes an idea under I<n>');
      const idea = attempt(() => ideaOf(db, ref));
      const made = attempt(() => splitIdea(db, idea.id, titles));
      say(`${ideaId(idea.id)} split into ${made.map(ideaId).join(', ')}; callboard idea show ${ideaId(idea.id)} shows its stages`);
      return;
    }
    case 'queue': {
      const [ref, ...opts] = more;
      if (!ref) die('usage: idea queue I<n> [--initiative I] [task add options]: adds a task from the idea, linked to it');
      const idea = attempt(() => ideaOf(db, ref));
      queueFromIdea(db, idea, opts, `idea queue ${ideaId(idea.id)}`, say);
      return;
    }
    case 'answer': {
      // idea answer I<n> <text>... | --answer-file F [--question Q] [--queue [task add options]]; after a bare --, every word is the answer's.
      const dash = more.indexOf('--');
      const head = dash < 0 ? more : more.slice(0, dash);
      const qi = head.indexOf('--queue');
      const [ref, ...given] = qi < 0 ? head : head.slice(0, qi);
      const opts = qi < 0 ? null : head.slice(qi + 1);
      const usage = 'usage: idea answer I<n> "<text>" | --answer-file F [--question "<text>"] [--queue [task add options]]: answers an idea that needs you, and with --queue adds a task from it';
      if (!ref) die(usage);
      const files = flagValues(given, 'answer-file');
      const asked = flagValues(given, 'question');
      if (asked.length > 1) die('--question names one question');
      const question = asked[0];
      const words = withoutFlag(withoutFlag(given, 'answer-file'), 'question');
      const odd = words.find((w) => w.startsWith('--'));
      if (odd) die(`${odd}: idea answer takes --answer-file and --question, and --queue after the answer; an answer that starts with a dash goes after --`);
      const typed = [...words, ...(dash < 0 ? [] : more.slice(dash + 1))].join(' ');
      if (files.length > 1 || (files.length && typed.trim())) die('give the answer once: as words, or with --answer-file F (- reads stdin)');
      const text = files.length ? readBrief(files[0]!, 'the answer') : typed;
      if (!text.trim()) die(usage);
      const idea = attempt(() => ideaOf(db, ref));
      // Everything about the answer is checked before the task is added: a refused task add, which
      // exits, leaves the idea as it was, so the same command can run again.
      const refused = staleQuestion(idea, question) ?? unanswerable(idea);
      if (refused) die(refused);
      attempt(() => checkedAnswer(idea.id, text));
      const queued = opts ? queueFromIdea(db, idea, opts, `idea answer ${ideaId(idea.id)} "<text>" --queue`, say) : null;
      try {
        say(answerIdea(db, idea.id, text, question));
      } catch (e) {
        // Changed since the checks above: the task goes too, so nothing is left half done.
        if (queued) attempt(() => discardTask(db, queued));
        die(`${(e as Error).message}${queued ? `; ${queued}, added for it, was discarded` : ''}`);
      }
      return;
    }
    default:
      die(IDEA_USAGE);
  }
}

/** idea queue, and idea answer --queue: task add --idea in the idea's initiative, or the one --initiative names; returns the task. how is the command to run again with --initiative. */
export function queueFromIdea(db: DB, idea: IdeaRow, opts: string[], how: string, say: (s: string) => void): string {
  // --initiative names where the task goes; everything else is task add's.
  const named = flagValues(opts, 'initiative');
  if (named.length > 1) die('--initiative names one initiative');
  const ini = named[0] ?? idea.initiative;
  if (!ini) {
    const inis = all<{ id: string }>(db, "SELECT id FROM initiatives WHERE client = ? AND lifecycle = 'active' ORDER BY created_at, id", idea.client).map((r) => r.id);
    die(`${ideaId(idea.id)} names no initiative, so name the one the task goes in: callboard ${how} --initiative I${inis.length ? ` (workspace ${idea.client}'s: ${inis.join(', ')})` : ''}`);
  }
  if (opts.some((o) => o === '--idea' || o.startsWith('--idea='))) die(`the task is linked to ${ideaId(idea.id)} already; leave out --idea`);
  return taskAdd(db, ini, [...withoutFlag(opts, 'initiative'), '--idea', ideaId(idea.id)], say);
}

/** callboard idea. */
export function ideaCmd(rest: string[]): void {
  const a = args(rest.slice(1), { task: { type: 'string' }, 'note-file': { type: 'string' }, as: { type: 'string' } });
  const title = a.positionals.join(' ').replace(/\s+/g, ' ').trim();
  if (!a.values.task || !title) die('usage: idea propose --task T "<title>" [--note-file F]: work you think should be done later, outside this task');
  if (title.length > 200) die(`the title is ${title.length} characters; say in one line of at most 200 what the idea does for the developer, and put the rest in --note-file`);
  let note: string | null = null;
  if (a.values['note-file'] !== undefined) {
    try {
      note = readFileSync(a.values['note-file'], 'utf8');
    } catch (e) {
      die(`cannot read the note: ${(e as Error).message}`);
    }
    if (Buffer.byteLength(note) > IDEA_NOTE_LIMIT) die(`the note is ${Buffer.byteLength(note)} bytes; the limit is ${IDEA_NOTE_LIMIT}. Shorten it.`);
  }
  writeSpool('idea', { task: a.values.task, title, note, participant: process.env['CALLBOARD_PARTICIPANT'] ?? null, as: a.values.as ?? null });
  process.stdout.write(`idea "${title}" proposed from ${a.values.task}; Callboard adds it to the developer's ideas on its next pass, for the developer to accept or drop. Keep working on ${a.values.task}, and leave this out of the PR body.\n`);
  return;
}
