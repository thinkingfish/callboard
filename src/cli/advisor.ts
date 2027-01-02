// The advisor: advisor, briefing, and stack, with the signals its sessions
// send.
import { readFileSync } from 'node:fs';
import { type DB, now, openDbReadOnly } from '../db.ts';
import { dbPath } from '../paths.ts';
import { writeSpool } from '../spool.ts';
import { all, q } from '../store.ts';
import { type Ctx, taskSnapshot } from '../engine.ts';
import {
  advisorSignalProblem, askBriefing, checkText, consult, consultsText, docsNoteProblem, evidenceText, freeAdvisor, isMemoryMaker, itemText, memoryText, readBriefing,
  restartAdvisor, showBriefing, skipBriefing, statusLines,
} from '../advisor.ts';
import { answerProblem, askStack, readStack, showStack, skipStack, stackProblem } from '../overview.ts';
import { svgProblems } from '../core/overview.ts';
import {
  ANSWER_LIMIT, BRIEFING_FORM, BRIEFING_LIMIT, FINDING_KINDS, MEMORY_KINDS, NOTE_LIMIT, QUESTION_LIMIT, briefingProblems, isMemoryKind, parseFindings,
} from '../core/advisor.ts';
import { settleRead } from '../points.ts';
import { SETTLE_FORM } from '../core/points.ts';
import { args, die, idNum, resolveCaller, say, stdinText, underTickLock } from './common.ts';
import { refuseAgent } from './access.ts';

/** What a check of the database says, or null where a lane hides it: ingest makes the check again. */
export function unlessUnread<T>(check: (db: DB) => T): T | null {
  try {
    const db = openDbReadOnly(dbPath());
    try {
      return check(db);
    } finally {
      db.close();
    }
  } catch {
    return null;
  }
}

/** stack submit and stack same: the overview of a stack, from the advisor session that has it. Checked here where the database can be read, so it hears at once, and again in the pass. */
export function stackSignal(argv: string[]): void {
  const [, sub, ...rest] = argv as [string, string, ...string[]];
  const a = args(rest, { from: { type: 'string' }, why: { type: 'string' }, file: { type: 'string' }, svg: { type: 'string' } });
  const v = a.values;
  const same = sub === 'same';
  if (!v.from || !/^V\d+$/i.test(v.from) || a.positionals.length || (same ? v.file !== undefined || v.svg !== undefined || v.why !== undefined : !v.file || !v.why)) {
    die('usage: stack submit --from V<n> --why "<what changed, and why>" --file F [--svg F] | stack same --from V<n>');
  }
  const participant = process.env['CALLBOARD_PARTICIPANT'] || null;
  if (!participant) die(`stack ${sub}: only a workspace's advisor runs this. To have an update: callboard stack ask <task>`);
  const read = (f: string): string => {
    try {
      return readFileSync(f, 'utf8').trim();
    } catch (e) {
      die(`cannot read ${f}: ${(e as Error).message}`);
    }
  };
  const handed = same ? null : { text: read(v.file!), svg: v.svg === undefined ? null : read(v.svg), why: v.why! };
  const problem = unlessUnread((db) => answerProblem(db, participant, v.from!, handed)) ?? (handed?.svg ? svgProblems(handed.svg).join(' ') || null : null);
  if (problem) die(`stack ${sub}: nothing is recorded. ${problem}`);
  writeSpool('stack-overview', { participant, launch: process.env['CALLBOARD_LAUNCH'] || null, at: now(), from: v.from, ...(handed ?? { same: true }) });
  process.stdout.write(`${same ? 'your word that the overview still holds' : 'the overview'} queued; Callboard stores it on its next pass. End your turn.\n`);
}

/**
 * advisor ask, answer, propose, reply, checked, and briefing submit and docs (the
 * advisor's), and remember, forget, and decline (the memory-maker's):
 * checked here first (a session that is not its workspace's advisor, or not its
 * memory-maker, is refused at once), then written to the spool, where ingest
 * checks them again.
 */
export function advisorSignal(argv: string[]): void {
  const [cmd, sub, ...rest] = argv as [string, string, ...string[]];
  const participant = process.env['CALLBOARD_PARTICIPANT'] || null;
  const words = `${cmd} ${sub}`;
  const a = args(rest, {
    task: { type: 'string' }, section: { type: 'string' }, question: { type: 'string' }, file: { type: 'string' }, as: { type: 'string' },
    kind: { type: 'string' }, topic: { type: 'string' }, because: { type: 'string' }, replaces: { type: 'string' }, forget: { type: 'string' },
    developer: { type: 'string' }, for: { type: 'string' }, consult: { type: 'string' }, check: { type: 'string' }, none: { type: 'boolean' },
    nothing: { type: 'boolean' },
    // What a prompt from before the briefing was short gives: read so that its refusal names the form now.
    depth: { type: 'string' }, docs: { type: 'string' }, 'no-docs': { type: 'string' },
  });
  const v = a.values;
  const text = (): string => {
    if (v.file === undefined) return a.positionals.join(' ').trim();
    try {
      return readFileSync(v.file, 'utf8').trim();
    } catch (e) {
      die(`cannot read ${v.file}: ${(e as Error).message}`);
    }
  };
  const advisorOnly = (task: string | null, also?: (rdb: DB) => string | null) => {
    if (!participant) die(`${words}: only a workspace's advisor runs this. To change what the advisor remembers, tell an advisor session; it proposes the change, and the workspace's memory-maker writes it`);
    let rdb: DB;
    try {
      rdb = openDbReadOnly(dbPath());
    } catch {
      return; // Ingest checks it.
    }
    let more: string | null;
    // Closed however the check ends, a refusal included: a process that runs many commands (a test's) would keep it open.
    try {
      const problem = advisorSignalProblem(rdb, participant, task);
      const caller = resolveCaller();
      if (problem && caller.kind === 'agent') refuseAgent(caller, argv, 'signal', `${words}: ${problem}`);
      // A check that needs the database, made here so the advisor hears at once; ingest makes it again.
      more = also ? also(rdb) : null;
    } finally {
      rdb.close();
    }
    if (more) die(`${words}: ${more}`);
  };
  const base = { participant, launch: process.env['CALLBOARD_LAUNCH'] || null, as: v.as ?? null, at: now() };
  if (cmd === 'briefing') {
    if (sub === 'docs') {
      if (!v.task || v.file === undefined) die('usage: briefing docs --task T --file F');
      advisorOnly(v.task);
      const note = text();
      const problem = docsNoteProblem(note);
      if (problem) die(problem);
      writeSpool('briefing-docs', { ...base, task: v.task, text: note });
      process.stdout.write(`your note for the docs of ${v.task} queued; Callboard proposes it to the developer when the task closes\n`);
      return;
    }
    const usage = 'usage: briefing submit --task T (--file F | --nothing)';
    if ([v.depth, v.kind, v.docs, v['no-docs']].some((x) => x !== undefined)) {
      die(`${usage}. A briefing has no --depth, --kind, --docs, or --no-docs now, and is short. ${BRIEFING_FORM}. A note for the docs goes after it: callboard briefing docs --task T --file F`);
    }
    if (!v.task || (v.file === undefined) !== !!v.nothing) die(usage);
    advisorOnly(v.task);
    if (v.nothing) {
      writeSpool('briefing', { ...base, task: v.task, nothing: true });
    } else {
      const body = text();
      const problems = briefingProblems(body);
      const stack = problems.length ? null : unlessUnread((db) => stackProblem(db, v.task!, body));
      if (stack) problems.push(stack);
      if (problems.length) die(`${problems.join(' ')} Then submit it again.`);
      if (Buffer.byteLength(body) > BRIEFING_LIMIT) die(`the briefing is ${Buffer.byteLength(body)} bytes; the limit is ${BRIEFING_LIMIT}. Shorten it.`);
      writeSpool('briefing', { ...base, task: v.task, text: body });
    }
    process.stdout.write(`briefing on ${v.task} queued; Callboard stores it on its next pass${v.nothing ? ', and tells the developer you have nothing to add' : ', for the developer to read'}. Then a note for the docs and what it taught you, if anything, and end your turn.\n`);
    return;
  }
  if (sub === 'ask') {
    const q0 = text();
    const usage = 'usage: advisor ask --task T [--consult C<n> | --check K<n>] "<question>"';
    const forDev = v.consult ?? v.check;
    if (!v.task || !q0 || (v.consult !== undefined && v.check !== undefined)) die(usage);
    if (forDev !== undefined && !/^[CK]?\d+$/i.test(forDev)) die(usage);
    if (q0.length > QUESTION_LIMIT) die(`the question is ${q0.length} characters; the limit is ${QUESTION_LIMIT}. Ask one thing at a time.`);
    advisorOnly(v.task);
    writeSpool('advisor-ask', { ...base, task: v.task, consult: v.consult ?? null, check: v.check ?? null, text: q0 });
    process.stdout.write(`question for ${v.task}'s author queued; Callboard delivers it, and the answer arrives here. End your turn now.\n`);
    return;
  }
  if (sub === 'reply') {
    const id = a.positionals[0];
    if (!id || !/^C?\d+$/i.test(id)) die('usage: advisor reply C<n> --file F');
    const ans = v.file !== undefined ? text() : a.positionals.slice(1).join(' ').trim();
    if (!ans) die('usage: advisor reply C<n> --file F (or the answer after C<n>)');
    if (Buffer.byteLength(ans) > ANSWER_LIMIT) die(`the answer is ${Buffer.byteLength(ans)} bytes; the limit is ${ANSWER_LIMIT}. Shorten it: the developer asked one thing.`);
    advisorOnly(null);
    writeSpool('advisor-reply', { ...base, consult: id, text: ans });
    process.stdout.write(`your answer to ${id} queued; the developer reads it in the console. End your turn.\n`);
    return;
  }
  if (sub === 'checked') {
    const id = a.positionals[0];
    if (!id || !/^K?\d+$/i.test(id) || (v.none ? v.file !== undefined : v.file === undefined)) die('usage: advisor checked K<n> --file F | advisor checked K<n> --none');
    advisorOnly(null);
    if (v.none) {
      writeSpool('advisor-checked', { ...base, check: id, none: true });
      process.stdout.write(`${id}: nothing found; recorded. End your turn.\n`);
      return;
    }
    const body = text();
    const parsed = parseFindings(body);
    if (parsed.problems.length) die(`the findings: ${parsed.problems.join('; ')}. Each finding is a list item that starts with one of ${FINDING_KINDS.map((k) => `[${k}]`).join(', ')}, with its evidence`);
    if (Buffer.byteLength(body) > ANSWER_LIMIT) die(`the findings are ${Buffer.byteLength(body)} bytes; the limit is ${ANSWER_LIMIT}`);
    writeSpool('advisor-checked', { ...base, check: id, text: body });
    process.stdout.write(`${id}: ${parsed.findings.length} finding${parsed.findings.length === 1 ? '' : 's'} queued for the developer. End your turn.\n`);
    return;
  }
  if (sub === 'answer') {
    const ans = text();
    if (!v.task || !v.question || !ans) die('usage: advisor answer --task T --question A<n> ("<answer>" | --file F)');
    if (ans.length > ANSWER_LIMIT) die(`the answer is ${ans.length} characters; the limit is ${ANSWER_LIMIT}. Shorten it.`);
    writeSpool('advisor-answer', { ...base, task: v.task, question: v.question, text: ans });
    process.stdout.write(`answer to ${v.question} queued; Callboard delivers it to the advisor. End your turn: answering changes nothing in the task.\n`);
    return;
  }
  if (sub === 'settle') {
    const said = text();
    if (!v.task || v.file === undefined || !said) die(`usage: advisor settle --task T --file F, with one line for each point:\n${SETTLE_FORM.map((f) => `  ${f}`).join('\n')}`);
    if (Buffer.byteLength(said) > ANSWER_LIMIT) die(`the answers are ${Buffer.byteLength(said)} bytes; the limit is ${ANSWER_LIMIT}. Say each reason briefly.`);
    // Checked here where the database can be read, so the author hears at once; ingest checks it again.
    let problems: string[] = [];
    try {
      const rdb = openDbReadOnly(dbPath());
      try {
        problems = settleRead(rdb, v.task, said).problems;
      } finally {
        rdb.close();
      }
    } catch { /* ingest checks it */ }
    if (problems.length) die(`advisor settle: nothing is recorded. ${problems.join('; ')}. One line for each point:\n${SETTLE_FORM.map((f) => `  ${f}`).join('\n')}`);
    writeSpool('advisor-settle', { ...base, task: v.task, text: said });
    process.stdout.write(`your answers to the advisor's points on ${v.task} queued. What you said is fixed counts once Callboard has it: submit a commit, and ask again with a new text. With every point kept, the question goes to the developer.\n`);
    return;
  }
  // The memory: advisors propose; the memory-maker alone writes, citing the proposals.
  const maker = (want: boolean) => (rdb: DB): string | null => {
    const p = participant ? q.participant(rdb, participant) : undefined;
    if (!p || isMemoryMaker(rdb, p) === want) return null;
    return want ? 'only the memory-maker writes the memory; propose the change instead: callboard advisor propose' : 'you are the memory-maker: change the memory with advisor remember or forget, citing the proposals with --for';
  };
  const noteText = (n: string) => {
    if (n.length > NOTE_LIMIT) die(`the note is ${n.length} characters; the limit is ${NOTE_LIMIT}: one distilled fact about the developer or the project, never a change's details`);
  };
  if (sub === 'propose') {
    const usage = `usage: advisor propose --kind ${MEMORY_KINDS.join('|')} --topic "<topic>" --because "<why>" [--replaces N<n>] [--developer "<their words>"] [--task T] "<note>"\n` +
      '   or: advisor propose --forget N<n> --because "<why>" [--developer "<their words>"] [--task T]';
    if (!v.because?.trim()) die(`${words} needs --because "<what prompted it>": the briefing on a task, or a question the developer asked. ${usage}`);
    if (v.developer !== undefined && !v.developer.trim()) die('--developer quotes what the developer said to you');
    if (v.forget !== undefined) {
      if (!/^N?\d+$/i.test(v.forget) || v.replaces !== undefined || v.kind !== undefined || a.positionals.length) die(usage);
      advisorOnly(v.task ?? null, maker(false));
      writeSpool('advisor-propose', { ...base, forget: v.forget, because: v.because, developer: v.developer ?? null, task: v.task ?? null });
      process.stdout.write(`proposed: remove ${v.forget}. The workspace's memory-maker settles it with the other proposals, in order\n`);
      return;
    }
    const note = text();
    if (!v.kind || !v.topic || !note) die(usage);
    if (!isMemoryKind(v.kind)) die(`--kind is one of ${MEMORY_KINDS.join(', ')}`);
    if (v.replaces !== undefined && !/^N?\d+$/i.test(v.replaces)) die(usage);
    noteText(note);
    advisorOnly(v.task ?? null, maker(false));
    // note_kind: the spool's own kind field names the signal.
    writeSpool('advisor-propose', { ...base, note_kind: v.kind, topic: v.topic, text: note, because: v.because, replaces: v.replaces ?? null, developer: v.developer ?? null, task: v.task ?? null });
    process.stdout.write(`proposed: ${v.replaces ? `change ${v.replaces}` : 'a new note'}. The workspace's memory-maker settles it with the other proposals, in order\n`);
    return;
  }
  if (sub === 'decline') {
    const id = a.positionals[0];
    if (!id || !/^P?\d+$/i.test(id) || !v.because?.trim()) die('usage: advisor decline P<n> --because "<why>"');
    advisorOnly(null, maker(true));
    writeSpool('advisor-decline', { ...base, proposal: id, because: v.because });
    process.stdout.write(`declining ${id}; Callboard logs it with why\n`);
    return;
  }
  if (!v.for || !/^P?\d+(,\s*P?\d+)*$/i.test(v.for)) die(`${words} needs --for P<n>[,P<n>...]: the proposals the change settles`);
  if (sub === 'forget') {
    const note = a.positionals[0];
    if (!note || !/^N?\d+$/i.test(note)) die('usage: advisor forget N<n> --for P<n>[,P<n>...] [--because "<why>"]');
    advisorOnly(null, maker(true));
    writeSpool('advisor-memory', { ...base, action: 'forget', replaces: note, for: v.for, because: v.because ?? null });
    process.stdout.write(`removing ${note} for ${v.for}; Callboard logs it with the proposals behind it\n`);
    return;
  }
  const note = text();
  if (!v.kind || !v.topic || !note) die(`usage: advisor remember --for P<n>[,P<n>...] --kind ${MEMORY_KINDS.join('|')} --topic "<topic>" [--replaces N<n>] [--because "<why>"] "<note>"`);
  if (!isMemoryKind(v.kind)) die(`--kind is one of ${MEMORY_KINDS.join(', ')}`);
  noteText(note);
  advisorOnly(null, maker(true));
  writeSpool('advisor-memory', { ...base, action: 'remember', note_kind: v.kind, topic: v.topic, text: note, for: v.for, because: v.because ?? null, replaces: v.replaces ?? null });
  process.stdout.write(`${v.replaces ? `changing ${v.replaces}` : 'adding a note'} for ${v.for}; Callboard logs it with the proposals behind it\n`);
}

/** callboard advisor. */
export function advisorCmd(c: Ctx, rest: string[]): void {
  const { db } = c;
  const [sub] = rest;
  // consult, consults, item, and check take their own arguments, below.
  const own = ['consult', 'consults', 'item', 'check'].includes(sub ?? '');
  const a = args(own ? [] : rest.slice(1), { workspace: { type: 'string' }, log: { type: 'boolean' } });
  const clients = all<{ name: string }>(db, 'SELECT name FROM clients ORDER BY name').map((r) => r.name);
  if (a.values.workspace !== undefined && !clients.includes(a.values.workspace)) die(`no workspace ${a.values.workspace}`);
  const pick = (what: string) => a.values.workspace ?? (clients.length === 1 ? clients[0]! : die(`${what} needs --workspace: ${clients.length ? `one of ${clients.join(', ')}` : 'no workspace is set up'}`));
  if (sub === 'status') {
    const shown = a.values.workspace ? [a.values.workspace] : clients;
    if (!shown.length) die('no workspace is set up: callboard workspace set <name> ...');
    say(shown.map((cl) => statusLines(c, cl).join('\n')).join('\n\n'));
    return;
  }
  if (sub === 'memory') {
    say(memoryText(db, pick('advisor memory'), !!a.values.log));
    return;
  }
  if (sub === 'briefings') {
    const shown = a.values.workspace ? [a.values.workspace] : clients;
    if (!shown.length) die('no workspace is set up: callboard workspace set <name> ...');
    say(shown.map((cl) => evidenceText(db, cl)).join('\n\n'));
    return;
  }
  if (sub === 'free') {
    const [ref] = a.positionals;
    if (!ref || a.positionals.length !== 1) die('usage: advisor free <session>, its participant ID, as callboard advisor status lists it');
    try {
      say(underTickLock(c, 'callboard advisor free', 'nothing was freed', () => freeAdvisor(c, ref)));
    } catch (e) {
      die((e as Error).message);
    }
    return;
  }
  if (sub === 'restart') {
    const client = pick('advisor restart');
    try {
      say(underTickLock(c, 'callboard advisor restart', 'nothing was restarted', () => restartAdvisor(c, client)));
    } catch (e) {
      die((e as Error).message);
    }
    return;
  }
  if (sub === 'consult' || sub === 'consults' || sub === 'item') {
    const b = args(rest.slice(1), { file: { type: 'string' } });
    const [ref, ...words] = b.positionals;
    if (!ref) die(`usage: advisor ${sub} <kind:id>${sub === 'consult' ? ' ("<question>" | --file F|-)' : ''}; kind:id is briefing:<task>, brief:<task>, report:R<n>, pr-body:Q<n>, overview:O<n>, or idea:I<n>`);
    try {
      if (sub === 'item' || sub === 'consults') {
        say(sub === 'item' ? itemText(db, ref) : consultsText(db, ref));
        return;
      }
      let question = words.join(' ');
      if (b.values.file !== undefined) {
        question = b.values.file === '-' ? stdinText() : readFileSync(b.values.file, 'utf8');
      }
      say(consult(db, ref, question));
    } catch (e) {
      die((e as Error).message);
    }
    return;
  }
  if (sub === 'check') {
    const id = idNum(rest[1], 'Q');
    say(checkText(db, id));
    return;
  }
  die('usage: advisor status|memory|briefings|restart [--workspace W] (memory: [--log]) | advisor consult|consults|item <kind:id> | advisor check Q<n>; the advisor runs advisor ask, reply, checked, remember, and forget, and an author advisor answer and settle');
}

/** callboard stack. */
export function stackCmd(c: Ctx, rest: string[]): void {
  const { db } = c;
  const a = args(rest, { since: { type: 'string' } });
  const [sub, task, ...extra] = a.positionals;
  const version = a.values.since === undefined ? undefined : Number(/^v?(\d+)$/i.exec(a.values.since)?.[1] ?? NaN);
  const seen = sub === 'read' ? /^O\d+$/i.exec(extra.shift() ?? '')?.[0] ?? '' : 'none';
  const read = sub === 'read' ? Number(extra.shift() ?? NaN) : 0;
  if (!task || extra.length || !['show', 'ask', 'skip', 'read'].includes(sub ?? '') || !seen || Number.isNaN(read) || (version !== undefined && (sub !== 'show' || Number.isNaN(version)))) {
    die('usage: stack show <task> [--since <version>] | stack ask <task> | stack read <task> O<n> <version> | stack skip <task>');
  }
  try {
    if (sub === 'show') {
      showStack(db, task, { developer: !process.env['CALLBOARD_PARTICIPANT'], ...(version === undefined ? {} : { since: version }), terminal: !!process.stdout.isTTY || process.env['CALLBOARD_TEST_TTY'] === '1', say });
    } else say(sub === 'ask' ? askStack(db, task) : sub === 'read' ? readStack(db, task, seen, read) : skipStack(db, task));
  } catch (e) {
    die((e as Error).message);
  }
  return;
}

/** callboard briefing. */
export function briefingCmd(c: Ctx, rest: string[]): void {
  const { db } = c;
  // --full: a stored briefing at short depth too, with the validation addendum the developer's copy leaves out.
  const sub = rest[0];
  const full = sub === 'show' && rest.at(-1) === '--full';
  const [, task, ...which] = full ? rest.slice(0, -1) : rest;
  const usage = 'usage: briefing show <task> [B<n> | K<n>] | briefing ask <task> | briefing read <task> [B<n>] [K<n>] | briefing skip <task>';
  if (!task || !['show', 'ask', 'skip', 'read'].includes(sub ?? '')) die(usage);
  const idOf = (letter: string) => which.find((x) => new RegExp(`^${letter}\\d+$`).test(x))?.slice(1);
  const [b, k] = [idOf('B'), idOf('K')];
  if (which.length !== (sub === 'read' ? Number(b !== undefined) + Number(k !== undefined) : sub === 'show' ? Number(b !== undefined || k !== undefined) : 0)) die(usage);
  try {
    // read is the console's: it counts your read of what it shows (the briefing B<n>, the findings K<n>), as show does, without printing it.
    if (sub === 'read') say(readBriefing(db, task, b === undefined ? undefined : Number(b), k === undefined ? undefined : Number(k)));
    else if (sub === 'ask') {
      const t = q.task(db, task);
      if (!t) die(`no task ${task}`);
      const at = taskSnapshot(c, t).converged;
      say(askBriefing(c, t, at && { n: at.round.n, commit: at.commit }));
    } else say(sub === 'show' ? showBriefing(db, task, { developer: !process.env['CALLBOARD_PARTICIPANT'], full, ref: which[0] }) : skipBriefing(db, task));
  } catch (e) {
    die((e as Error).message);
  }
  return;
}
