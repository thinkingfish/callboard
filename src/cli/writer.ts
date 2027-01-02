// The docs writer: writer, and docs, with the signals its session sends.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { type DB, logEvent, now, openDbReadOnly } from '../db.ts';
import { dbPath, expandHome } from '../paths.ts';
import { writeSpool } from '../spool.ts';
import { all, q } from '../store.ts';
import type { Ctx } from '../engine.ts';
import { GithubUnanswered } from '../github.ts';
import { docsShow, isDocsTask, lastChecked, recordRead, setReaders } from '../docs.ts';
import { parseTrack } from '../core/docs.ts';
import {
  type TaskAsk, checkTaskAsk, dismissInput, launchOf, requestDocs, restartWriter, retryInput, trackRepo, untrackRepo, writerMemoryText, writerSignalProblem, writerStatusLines,
} from '../writer.ts';
import { REASON_LIMIT, WRITER_KINDS, closingReason, isWriterKind } from '../core/writer.ts';
import { NOTE_LIMIT } from '../core/advisor.ts';
import { args, die, resolveCaller, say, stdinText } from './common.ts';
import { refuseAgent } from './access.ts';

/**
 * writer task, close, remember, and forget: the writer's signals. Checked
 * here first (a session that is not its workspace's writer is refused at once,
 * and a docs task outside its workspace's lane is refused with what to do),
 * then written to the spool, where ingest checks them again.
 */
export function writerSignal(argv: string[]): void {
  const [cmd, sub, ...rest] = argv as [string, string, ...string[]];
  const participant = process.env['CALLBOARD_PARTICIPANT'] || null;
  const words = `${cmd} ${sub}`;
  const a = args(rest, {
    'brief-file': { type: 'string' }, repo: { type: 'string' }, track: { type: 'string', multiple: true }, reader: { type: 'string', multiple: true },
    initiative: { type: 'string' }, title: { type: 'string' }, name: { type: 'string' }, branch: { type: 'string' },
    because: { type: 'string' }, kind: { type: 'string' }, topic: { type: 'string' }, replaces: { type: 'string' },
  });
  const v = a.values;
  const problem = (rdb: DB) => writerSignalProblem(rdb, participant ?? undefined);
  const writerOnly = (also?: (rdb: DB) => string | null) => {
    if (!participant) die(`${words}: only a workspace's writer runs this. To change what the writer does, tell it in its session, or: callboard writer ask "<request>"`);
    let rdb: DB;
    try {
      rdb = openDbReadOnly(dbPath());
    } catch {
      return; // Ingest checks it.
    }
    let more: string | null = null;
    // Closed however the check ends, a refusal included: a process that runs many commands (a test's) would keep it open.
    try {
      const caller = resolveCaller();
      const p0 = problem(rdb);
      if (p0 && caller.kind === 'agent') refuseAgent(caller, argv, 'signal', `${words}: ${p0}`);
      try {
        more = also ? also(rdb) : null;
      } catch (e) {
        more = (e as Error).message.replace(/^writer (task|close|memory): /, '');
      }
    } finally {
      rdb.close();
    }
    if (more) die(`${words}: ${more}`);
  };
  // The session it came from: a decision from a session that has since ended decides nothing.
  const launch = process.env['CALLBOARD_LAUNCH'] || null;
  const base = { participant, launch, at: now() };
  if (sub === 'task') {
    const usage = 'usage: writer task W<n> --brief-file F --repo R --reader "<reader and goal>" [--reader ...] [--track <repo>[@rev][:paths] ...] [--initiative I] [--title T] [--name N] [--branch B]';
    const [input] = a.positionals;
    if (!input || v['brief-file'] === undefined || !v.repo) die(usage);
    let brief: string;
    try {
      brief = readFileSync(v['brief-file'], 'utf8');
    } catch (e) {
      die(`cannot read ${v['brief-file']}: ${(e as Error).message}`);
    }
    const abs = (x: string) => resolve(expandHome(x));
    const ask: TaskAsk = {
      input, brief, repo: abs(v.repo), tracks: (v.track ?? []).map((t) => {
        try {
          const x = parseTrack(t);
          return `${abs(x.repo)}${x.rev ? `@${x.rev}` : ''}${x.paths.length ? `:${x.paths.join(',')}` : ''}`;
        } catch (e) {
          die((e as Error).message);
        }
      }), readers: v.reader ?? [], initiative: v.initiative ?? null, title: v.title ?? null, name: v.name ?? null, branch: v.branch ?? null,
    };
    // An origin that cannot be reached is no fault of the request: ingest waits for its answer.
    let unanswered = false;
    writerOnly((rdb) => {
      try {
        checkTaskAsk(rdb, q.participant(rdb, participant!), ask, launchOf(base));
      } catch (e) {
        if (!(e instanceof GithubUnanswered)) throw e;
        unanswered = true;
      }
      return null;
    });
    writeSpool('writer-task', { ...base, ...ask });
    process.stdout.write(`${input}: Callboard adds the docs task on its next pass, plans it from the docs template, and starts it when it is ready; writer status shows it. ` +
      (unanswered ? `origin has not said whether it has the branch ${ask.branch}, so the request waits for its answer, 10 minutes at most. ` : '') +
      'Now update your notes with what this input taught you about the docs, then end your turn.\n');
    return;
  }
  if (sub === 'close') {
    const [input] = a.positionals;
    const because = closingReason(v.because ?? '');
    if (!input || !because) die('usage: writer close W<n> --because "<why nothing needs to change>"');
    if (because.length > REASON_LIMIT) die(`the reason is ${because.length} characters; the limit is ${REASON_LIMIT}. Shorten it: the developer reads it in one line.`);
    writerOnly();
    writeSpool('writer-close', { ...base, input, because });
    process.stdout.write(`${input}: closed on Callboard's next pass, with your reason for the developer. Now update your notes, then end your turn.\n`);
    return;
  }
  if (!v.because?.trim()) die(`${words} needs --because "<what prompted it>": the input, or the developer's own words`);
  if (sub === 'forget') {
    const [note] = a.positionals;
    if (!note || !/^N?\d+$/.test(note)) die('usage: writer forget N<n> --because "<why>"');
    writerOnly();
    writeSpool('writer-memory', { ...base, action: 'forget', replaces: note, because: v.because });
    process.stdout.write(`${note}: removed on Callboard's next pass.\n`);
    return;
  }
  const note = a.positionals.join(' ').trim();
  if (!v.kind || !v.topic || !note) die(`usage: writer remember --kind ${WRITER_KINDS.join('|')} --topic "<topic>" --because "<why>" [--replaces N<n>] "<note>"`);
  if (!isWriterKind(v.kind)) die(`--kind is one of ${WRITER_KINDS.join(', ')}`);
  if (note.length > NOTE_LIMIT) die(`a note is at most ${NOTE_LIMIT} characters: one distilled fact about the docs, not a change's details`);
  writerOnly();
  writeSpool('writer-memory', { ...base, action: 'remember', note_kind: v.kind, topic: v.topic, text: note, because: v.because, replaces: v.replaces ?? null });
  process.stdout.write(`note ${v.replaces ? `${v.replaces} changed` : 'added'} on Callboard's next pass.\n`);
}

/** callboard writer. */
export function writerCmd(c: Ctx, rest: string[]): void {
  const { db } = c;
  const [sub] = rest;
  const a = args(rest.slice(1), { workspace: { type: 'string' }, log: { type: 'boolean' }, file: { type: 'string' } });
  const clients = all<{ name: string }>(db, 'SELECT name FROM clients ORDER BY name').map((r) => r.name);
  if (a.values.workspace !== undefined && !clients.includes(a.values.workspace)) die(`no workspace ${a.values.workspace}`);
  const pick = (what: string) => a.values.workspace ?? (clients.length === 1 ? clients[0]! : die(`${what} needs --workspace: ${clients.length ? `one of ${clients.join(', ')}` : 'no workspace is set up'}`));
  // What the writer's functions throw is the developer's to read. Checks that exit run outside it.
  const attempt = <T>(f: () => T): T => {
    try {
      return f();
    } catch (e) {
      die((e as Error).message);
    }
  };
  if (sub === 'status') {
    const shown = a.values.workspace ? [a.values.workspace] : clients;
    if (!shown.length) die('no workspace is set up: callboard workspace set <name> ...');
    say(attempt(() => shown.map((cl) => writerStatusLines(c, cl).join('\n')).join('\n\n')));
    return;
  }
  if (sub === 'memory') {
    const client = pick('writer memory');
    say(attempt(() => writerMemoryText(db, client, !!a.values.log)));
    return;
  }
  if (sub === 'ask') {
    const file = a.values.file;
    const text = attempt(() => (file === undefined ? a.positionals.join(' ') : file === '-' ? stdinText() : readFileSync(file, 'utf8')));
    const client = pick('writer ask');
    say(attempt(() => requestDocs(db, client, text)));
    return;
  }
  if (sub === 'track' || sub === 'untrack') {
    const [repo] = a.positionals;
    if (!repo || a.positionals.length !== 1) die(`usage: writer ${sub} <repo> [--workspace W]`);
    const client = pick(`writer ${sub}`);
    say(attempt(() => (sub === 'track' ? trackRepo(db, client, repo) : untrackRepo(db, client, repo))));
    return;
  }
  if (sub === 'restart') {
    const client = pick('writer restart');
    say(attempt(() => restartWriter(c, client)));
    return;
  }
  if (sub === 'retry') {
    const [ref] = a.positionals;
    if (!ref) die('usage: writer retry W<n>');
    say(attempt(() => retryInput(db, ref)));
    return;
  }
  if (sub === 'dismiss') {
    const [ref] = a.positionals;
    if (!ref || a.positionals.length !== 1) die('usage: writer dismiss W<n>');
    say(attempt(() => dismissInput(db, ref)));
    return;
  }
  die('usage: writer status|memory|restart [--workspace W] (memory: [--log]) | writer ask [--workspace W] "<request>" | --file F|- | writer track|untrack <repo> [--workspace W] | writer retry|dismiss W<n>; the writer runs writer task, close, remember, and forget');
}

/** callboard docs. */
export function docsCmd(c: Ctx, rest: string[]): void {
  const { db } = c;
  const [sub, id] = rest;
  const t = q.task(db, id ?? '');
  if (!sub || !['readers', 'show', 'helped'].includes(sub) || !id) die('usage: docs readers <task> --reader TEXT... | docs show <task> [--full] | docs helped <task> yes|partly|no [--note TEXT]');
  if (!t) die(`no task ${id}`);
  if (sub === 'readers') {
    if (process.env['CALLBOARD_PARTICIPANT']) die("a docs task's readers are the developer's call; a session Callboard launched cannot change them");
    const a = args(rest.slice(2), { reader: { type: 'string', multiple: true } });
    const readers = (a.values.reader ?? []).map((r) => r.trim()).filter(Boolean);
    if (!readers.length || a.positionals.length) die('usage: docs readers <task> --reader "<reader and goal>"... (each --reader is one reader and what they want to do)');
    setReaders(db, t.id, readers);
    logEvent(db, 'readers', `readers set: ${readers.join('; ')}`, { task: t.id });
    say(`${t.id} is written for ${readers.length} reader${readers.length === 1 ? '' : 's'}:`);
    for (const r of readers) say(`  - ${r}`);
    say(isDocsTask(db, t) ? 'A session started from now on gets them in its briefing.' : `${t.id} is not planned from a docs template, so its sessions do not use them; plan it with --template docs`);
    return;
  }
  if (sub === 'show') {
    const a = args(rest.slice(2), { full: { type: 'boolean' } });
    for (const l of docsShow(db, t, !!a.values.full)) say(l);
    return;
  }
  const a = args(rest.slice(2), { note: { type: 'string' } });
  const helped = a.positionals[0];
  if ((helped !== 'yes' && helped !== 'partly' && helped !== 'no') || a.positionals.length > 1) die('usage: docs helped <task> yes|partly|no [--note TEXT]');
  if (!isDocsTask(db, t)) die(`${t.id} is not a docs task`);
  const round = lastChecked(db, t.id);
  if (round === null) die(`${t.id} has not converged yet; read it once the editor converges`);
  say(recordRead(db, t, round, helped, a.values.note?.trim() || null));
  return;
}
