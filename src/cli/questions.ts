// Questions to the developer and their answers: ask, answer, answered, and
// ack.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { type DB, logEvent, now, tx } from '../db.ts';
import { writeSpool } from '../spool.ts';
import { type QuestionRow, one, q, questionTask, run } from '../store.ts';
import { type Ctx, type TaskSnapshot, bodyWait, describePrediction, isSolo, noPrStale, taskSnapshot } from '../engine.ts';
import { answeredClose, answeredCloseReason, beginClose, closeTask } from '../close.ts';
import { type Ending, ackVia, blockedByQuestion, clock, endedTasks, endingAck, endingOf, pendingRoundChange, plural, staleReport } from '../view.ts';
import { DOC_LIMIT, QUESTION_KINDS, approves, closesWithNoPr, isQuestionKind } from '../core/document.ts';
import { answerWithDocument, QuestionMoved, stillAsked, storeVersion } from '../documents.ts';
import { draftRefusal, prRemote, prTitle, privateInBody, requestReady } from '../publishing/publish.ts';
import { namedBriefing, offeredBriefing } from '../publishing/briefingpost.ts';
import { logDelegated } from '../delegate.ts';
import { QUESTION_FILES, delegateWorkspace } from '../standing.ts';
import { handoffCommand } from '../core/standing.ts';
import { approvedAnyway, checksBody, requestCheck } from '../advisor.ts';
import { prTextProblems } from '../core/prtext.ts';
import { TERMINAL_PLACEHOLDER, acting, args, die, failLine, filterOf, freshenSessions, idNum, namedTasks, openOwn, reportRef, resolveCaller, say, stdinText } from './common.ts';

/** The --approve, --comment, and --body form of answer, for a question that carries a document. */
export function docReply(db: DB, qn: QuestionRow, argv: string[]): { approve: boolean; comment: string; body: string | null; anyway: boolean; ready?: boolean; briefing?: number | null } {
  const a = args(argv, { commit: { type: 'string' }, briefing: { type: 'string' }, approve: { type: 'boolean' }, comment: { type: 'string' }, body: { type: 'string' }, anyway: { type: 'boolean' }, ready: { type: 'boolean' }, draft: { type: 'boolean' } });
  if (a.positionals.length) die(`answer with --approve or --comment takes no other text: put it in --comment`);
  // A plain question takes a comment, which is its answer text; only a document can be approved or edited.
  if (qn.kind !== 'pr-body' && (a.values.approve || a.values.body !== undefined)) die(`Q${qn.id} carries no document to approve or edit: answer it with your text, or --comment TEXT`);
  const comment = (a.values.comment ?? '').trim();
  if (!a.values.approve && !comment) die('answer needs --approve, or --comment with your comment');
  if (Buffer.byteLength(comment) > DOC_LIMIT) die(`the comment is larger than ${DOC_LIMIT} bytes`);
  let body: string | null = null;
  if (a.values.body !== undefined) {
    try {
      body = a.values.body === '-' ? stdinText() : readFileSync(a.values.body, 'utf8');
    } catch (e) {
      die(`cannot read the body from ${a.values.body === '-' ? 'stdin' : a.values.body}: ${(e as Error).message}`);
    }
    if (!body.trim()) die('the body is empty: approve without --body to use the copy you reviewed');
    if (Buffer.byteLength(body) > DOC_LIMIT) die(`the body is larger than ${DOC_LIMIT} bytes`);
  }
  if (a.values.anyway && !a.values.approve) die('--anyway goes with --approve: it approves without the advisor\'s check, or despite it');
  if (a.values.ready && a.values.draft) die('choose one of --ready and --draft');
  for (const f of ['ready', 'draft'] as const) if (a.values[f] && (!a.values.approve || qn.kind !== 'pr-body')) die(`--${f} goes with --approve of a PR body`);
  // The commit the question was for when its form was opened: the approval is for that one.
  const seen = a.values.commit;
  if (seen !== undefined) {
    if (!a.values.approve || qn.kind !== 'pr-body') die('--commit goes with --approve of a PR body: it names the commit you saw it for');
    if (!/^[0-9a-f]{7,64}$/.test(seen)) die(`--commit takes a commit, not "${seen}"`);
    if (qn.status === 'open' && qn.commit_sha && !qn.commit_sha.startsWith(seen)) {
      die(`Q${qn.id} is for ${qn.commit_sha.slice(0, 10)} now, and you saw it for ${seen.slice(0, 10)}: nothing was recorded. Open it again, and approve it for the newer revision`);
    }
  }
  let briefing: number | null = null;
  if (a.values.briefing !== undefined) {
    if (!a.values.approve || qn.kind !== 'pr-body') die('--briefing goes with --approve of a PR body: it names the briefing to post on the PR');
    try {
      briefing = namedBriefing(db, questionTask(qn), a.values.briefing);
    } catch (e) {
      die((e as Error).message);
    }
  }
  return { approve: !!a.values.approve, comment, briefing, body, anyway: !!a.values.anyway, ...(a.values.ready || a.values.draft ? { ready: !!a.values.ready } : {}) };
}

/** callboard ask --withdraw: the asker's own question, taken back; Callboard finds it, and checks whose it is, when it reads the signal. */
export function withdrawAsked(v: { task?: string; as?: string; note?: string; kind?: string; file?: string[]; title?: string; workspace?: string }, named: string): void {
  if (!v.task) die('--withdraw needs --task: a session takes back its own question on its task');
  if (v.kind !== undefined || v.file !== undefined || v.title !== undefined || v.workspace !== undefined) die('--withdraw takes only the question (Q<n>), --note, and --as');
  if (named && !/^Q?\d+$/i.test(named)) die(`--withdraw takes back the question you name by its number, Q<n>, or your only open one; "${named}" is no number`);
  const note = v.note?.trim();
  if (!note) die('--withdraw needs --note "<why>": the developer reads why the question no longer needs an answer');
  writeSpool('ask-withdraw', { task: v.task, question: named ? Number(named.replace(/^Q/i, '')) : null, note, participant: process.env['CALLBOARD_PARTICIPANT'] ?? null, launch: process.env['CALLBOARD_LAUNCH'] || null, as: v.as ?? null });
  process.stdout.write(`withdrawal of ${named || 'your open question'} on ${v.task} queued: go on with your work. If Callboard refuses it, as when the developer has answered meanwhile, it tells you here.\n`);
}

/** A file a question carries, read as it is now: readable, not empty, and within DOC_LIMIT. */
export function readAsked(file: string): { path: string; text: string } {
  const path = resolve(file);
  let body: string;
  try {
    body = readFileSync(path, 'utf8');
  } catch (e) {
    die(`cannot read ${file}: ${(e as Error).message}`);
  }
  if (!body.trim()) die(`${file} is empty`);
  if (Buffer.byteLength(body) > DOC_LIMIT) die(`${file} is ${Buffer.byteLength(body)} bytes; the limit is ${DOC_LIMIT}`);
  return { path, text: body };
}

/** What a question rests on, given apart from it so the question stands out: the text, or the file's as it is now; null for none. */
export function askedWith(text: string | undefined, file: string | undefined): string | null {
  if (text !== undefined && file !== undefined) die('--context and --context-file say the same thing: give one');
  if (file !== undefined) return readAsked(file).text.trim();
  if (text === undefined) return null;
  if (!text.trim()) die('the context is empty: leave --context out, or say what the question rests on');
  if (Buffer.byteLength(text) > DOC_LIMIT) die(`the context is ${Buffer.byteLength(text)} bytes; the limit is ${DOC_LIMIT}`);
  return text.trim();
}

/**
 * callboard ask --as A without --task: a delegate's question to the
 * developer that names no task, such as a draft brief to add or a choice
 * between designs. From the developer's shell only: a session Callboard
 * launched asks on its own task. Checked here, read now, and recorded by
 * the next pass, like every question.
 */
export function askAsDelegateCli(v: { as?: string; kind?: string; file?: string[]; title?: string; workspace?: string }, text: string, context: () => string | null): void {
  if (!v.as) die('ask needs --task, or --as <agent> for a delegate\'s question that names no task');
  if (resolveCaller().kind === 'agent') die('ask needs --task: a session Callboard launched asks on its own task');
  if (v.kind !== undefined) die(`--kind ${v.kind} needs --task: a PR body is a task's`);
  if (v.title !== undefined) die('--title goes with --kind pr-body, which needs --task');
  if (!text) die(`usage: ask --as ${v.as} [--workspace W] [--file <path>]... "<question>" [--context "<what it rests on>" | --context-file <path>]`);
  const db = openOwn();
  const r = delegateWorkspace(db, v.as, v.workspace);
  db.close();
  if ('refuse' in r) die(`ask: ${r.refuse}`);
  const files = v.file ?? [];
  if (files.length > QUESTION_FILES) die(`a question carries at most ${QUESTION_FILES} files`);
  const docs = files.map(readAsked);
  writeSpool('ask', { task: null, workspace: r.client, text, context: context(), as: v.as, files: docs });
  process.stdout.write(`question queued for the developer in workspace ${r.client}. ${docs.length ? `Callboard keeps a copy of ${docs.map((d) => d.path).join(', ')} as ${docs.length === 1 ? 'it is' : 'they are'} now. ` : ''}` +
    `Attention lists it for the developer, who answers it there or in this conversation. Read the answer in: ${handoffCommand(v.as, r.client)}\n`);
}

/** callboard ask. */
export function askCmd(rest: string[]): void {
  const a = args(rest, { task: { type: 'string' }, as: { type: 'string' }, kind: { type: 'string' }, file: { type: 'string', multiple: true }, title: { type: 'string' }, workspace: { type: 'string' }, withdraw: { type: 'boolean' }, note: { type: 'string' }, context: { type: 'string' }, 'context-file': { type: 'string' } });
  const text = a.positionals.join(' ').trim();
  if (a.values.note !== undefined && !a.values.withdraw) die('--note goes with --withdraw: why the question no longer needs an answer');
  if (a.values.withdraw && (a.values.context ?? a.values['context-file']) !== undefined) die('--context goes with a question: why you take one back goes in --note');
  if (a.values.withdraw) return withdrawAsked(a.values, text);
  const context = () => askedWith(a.values.context, a.values['context-file']);
  if (!a.values.task) return askAsDelegateCli(a.values, text, context);
  if (a.values.workspace !== undefined) die('--workspace goes with a delegate\'s question that names no task: a task names its own workspace');
  if (!text) die('ask needs --task and the question text');
  if ((a.values.file ?? []).length > 1) die('--file names one file: the PR body');
  const file = a.values.file?.[0];
  const kind = a.values.kind;
  if (kind !== undefined && !isQuestionKind(kind)) die(`--kind is ${QUESTION_KINDS.join(' or ')}, not "${kind}"; leave it out for a plain question`);
  if (kind && !file) die(`--kind ${kind} needs --file <path>: the file the developer reviews`);
  if (file && !kind) die('--file goes with --kind pr-body; a delegate\'s question that names no task (ask --as A, without --task) carries files too');
  const title = a.values.title?.replace(/\s+/g, ' ').trim();
  if (a.values.title !== undefined && !kind) die('--title goes with --kind pr-body: the title of the PR the body is for');
  if (kind === 'pr-body' && !title) die('--kind pr-body needs --title "<the PR title>": the developer approves the title with the body, and Callboard opens the PR with both');
  if (title && title.length > 256) die(`the title is ${title.length} characters; GitHub takes at most 256`);
  let doc: { path: string; text: string } | null = null;
  // Read now: the developer reviews the file as it is when the question is raised.
  if (file) doc = readAsked(file);
  // The developer reads the text's opening first, and may read no more: the author fixes it now, not they.
  const problems = kind === 'pr-body' && doc ? prTextProblems(doc.text) : [];
  if (problems.length) die(`${problems.join(' ')} Then ask again.`);
  writeSpool('ask', { task: a.values.task, text, context: context(), participant: process.env['CALLBOARD_PARTICIPANT'] ?? null, launch: process.env['CALLBOARD_LAUNCH'] || null, as: a.values.as ?? null, ...(kind ? { question_kind: kind, doc, title } : {}) });
  process.stdout.write(`question queued for the developer on ${a.values.task}. ${doc ? `Callboard keeps a copy of ${doc.path} as it is now; later edits to the file do not reach the developer. ` : ''}Stop and wait for the answer: Callboard delivers it to a session it launched; in any other session, the developer replies there.\n`);
  return;
}

/** callboard answered. */
export function answeredCmd(c: Ctx, rest: string[], cmd: string): void {
  const { db } = c;
  const id = idNum(rest[0], 'Q');
  const qn = one<QuestionRow>(db, 'SELECT * FROM questions WHERE id = ?', id);
  if (!qn) die(`no question Q${id}`);
  // --approve, --comment, and --body answer a question that carries a document;
  // anything else is the answer text, as always.
  const flags = cmd === 'answer' && rest.slice(1).some((x) => /^--(approve|comment|body|anyway|ready|draft|briefing|commit)(=|$)/.test(x)) ? docReply(db, qn, rest.slice(1)) : null;
  const doc = flags && qn.kind === 'pr-body' ? flags : null;
  const text = cmd === 'answer' ? (flags ? (flags.approve ? 'open it' : flags.comment) : rest.slice(1).join(' ').trim()) : '';
  if (cmd === 'answer' && !text) die('answer needs the answer text');
  const note = cmd === 'answered' ? args(rest.slice(1), { note: { type: 'string' } }).values.note : undefined;
  if (qn.status === 'waiting') die(`Q${id} waits: ${bodyWait(c, q.task(db, qn.task_id!)!, qn)}.`);
  if (qn.status === 'withdrawn') {
    const why = one<{ detail: string }>(db, "SELECT detail FROM events WHERE kind = 'question-withdrawn' AND detail LIKE ? ORDER BY id DESC LIMIT 1", `Q${id} withdrawn:%`)?.detail;
    die(`${why ?? `Q${id} was withdrawn`}. Nothing was recorded; see callboard attention for what is before you now.`);
  }
  if (qn.status !== 'open') {
    // Say what already happened. Repeating it is harmless; a different answer is not recorded.
    const how = qn.answered_via === 'callboard' ? 'through Callboard' : qn.answered_via === 'terminal' ? 'in the terminal' : 'by you';
    const was = `Q${id} was already ${qn.status}${qn.answered_at ? ` at ${clock(qn.answered_at)}` : ''} ${how}${qn.answer && qn.answer !== TERMINAL_PLACEHOLDER ? `: '${qn.answer}'` : ''}`;
    const differs = cmd === 'answer' ? text !== qn.answer : note !== undefined && note !== qn.answer;
    if (differs) die(`${was}. Your new ${cmd === 'answer' ? 'answer' : 'note'} was not recorded.`);
    say(was);
    return;
  }
  if (cmd === 'answer' && qn.kind === 'no-pr') {
    // The decision stands for one converged round with no commits and no PR: anything since retires it, unanswered.
    const t = q.task(db, questionTask(qn))!;
    let converged: TaskSnapshot['converged'] = null;
    try {
      converged = taskSnapshot(c, t).converged;
    } catch { /* an unreadable thread: nothing converged */ }
    const why = noPrStale(db, t, qn, converged);
    if (why) {
      tx(db, () => {
        run(db, "UPDATE questions SET status = 'withdrawn' WHERE id = ? AND status = 'open'", id);
        logEvent(db, 'question-withdrawn', `Q${id} withdrawn: ${why}`, { task: t.id });
      });
      die(`Q${id} no longer fits ${t.id}: ${why}. It is withdrawn, and nothing was closed or sent.`);
    }
  }
  if (cmd === 'answer' && qn.kind === 'pr-body' && (doc?.approve || (!doc && approves(text)))) {
    // What would be published: the title and the body approved, checked for private names before the approval is recorded.
    const t = q.task(db, questionTask(qn))!;
    const mine = doc?.body ?? null;
    // A PR already open gets the body where it is; otherwise the PR opens in origin's repository.
    const open = q.pr(db, t.id);
    const no = doc?.ready === false ? draftRefusal(open) : null;
    if (no) die(`Q${id} not approved: ${no}`);
    const places = privateInBody(db, t, prTitle(t, qn), mine ?? q.documents(db, id)[0]?.text ?? '', mine !== null ? 'your version of the body' : 'the body', open ? prRemote(open) : undefined);
    if (places.length) die(`Q${id} not approved: a name marked private (not shown here) is in ${places.join(', ')}. Callboard would publish it as approved. Remove it and approve again, or answer with a comment for the author.`);
  }
  // Each write below checks first that the question is still the one read above.
  const unlessMoved = <T>(write: () => T): T => {
    try {
      return write();
    } catch (e) {
      if (e instanceof QuestionMoved) die(e.message);
      throw e;
    }
  };
  const answering = <T>(write: () => T): T => unlessMoved(() => tx(db, () => {
    stillAsked(db, qn);
    return write();
  }));
  if (cmd === 'answer') {
    // An approved body you edited: the advisor checks it before the approval goes, unless you approve --anyway.
    const asked = doc ? q.documents(db, id)[0] : undefined;
    if (doc && doc.approve && !doc.anyway && doc.body !== null && asked && doc.body !== asked.text && checksBody(db, qn)) {
      const k = answering(() => {
        const mine = q.documents(db, id).filter((v) => v.by === 'developer').at(-1);
        const saved = mine && mine.text === doc.body ? mine : storeVersion(db, id, 'developer', doc.body!, null);
        return { check: requestCheck(db, qn, saved.version, doc.comment, doc.ready, doc.briefing), saved };
      });
      say(`your version of the body is saved as ${k.saved.path}`);
      say(`Q${id}: the advisor checks your body before it goes to the author (K${k.check.id}). If it finds nothing, your approval goes at once; ` +
        `otherwise its findings show in the console's approval dialog and in: callboard advisor check Q${id}. To approve without the check: add --anyway`);
      return;
    }
    // A check this answer leaves behind: overridden (--anyway), or made moot by a comment or another body.
    const leftBehind = () => {
      const k = approvedAnyway(db, qn, doc!.anyway ? 'anyway' : 'revised');
      if (k && doc!.anyway) say(`approved without the advisor's check K${k.id}${k.status === 'findings' ? ` and its ${k.count === 1 ? 'finding' : `${k.count} findings`}` : ''}; that is recorded`);
    };
    // Marked under way with the answer, so no pass closes the task at the same time.
    let closing: (() => void) | null = null;
    // A briefing the approval could have named and did not: said, since it stays off the PR.
    const offered = qn.kind === 'pr-body' && (doc ? doc.approve && !doc.briefing : approves(text)) ? offeredBriefing(db, questionTask(qn)) : null;
    const unnamed = offered && `the advisor's briefing B${offered.id} stays here, off the PR: this approval did not name it (--briefing B${offered.id})`;
    if (doc) {
      const reply = unlessMoved(() => answerWithDocument(db, qn, doc, '', leftBehind));
      if (reply.saved) say(`your version of the body is saved as ${reply.saved.path}`);
      if (unnamed) say(unnamed);
    } else {
      // 'open it' typed as the answer to a PR body approves the copy the developer read.
      const approved = qn.kind === 'pr-body' && approves(text) ? (q.documents(db, id)[0]?.id ?? null) : null;
      answering(() => {
        run(db, "UPDATE questions SET status = 'answered', answer = ?, answered_via = 'callboard', answered_at = ?, approved_doc = ? WHERE id = ?", text, now(), approved, id);
        logEvent(db, 'answer', `Q${id} answered through Callboard${approved ? ' (approved)' : ''}: ${text}`, { task: qn.task_id });
        if (approved !== null) requestReady(db, qn);
        if (approved !== null && unnamed) say(unnamed);
        if (qn.kind === 'no-pr' && closesWithNoPr(text)) closing = beginClose(db, questionTask(qn));
      });
    }
    // A branch with no commits: 'close it' closes the task with no PR, now, or as soon as nothing blocks it (closeAnswered); anything else sends it back to its author.
    if (closing) {
      const t = q.task(db, questionTask(qn))!;
      try {
        freshenSessions(c);
        const fits = answeredClose(c, t);
        if (fits && 'overtaken' in fits) {
          say(`Q${id} answered. ${t.id} is not closed: ${fits.overtaken}. callboard attention says what you can do.`);
          return;
        }
        const r = closeTask(c, t, { reason: answeredCloseReason(t) });
        for (const l of r.lines) say(l);
        if (!r.refused.length) return;
        const a = answeredClose(c, t);
        const waits = a && 'waits' in a ? a.waits.map((w) => `${w.what}${w.command ? ` (${w.command})` : ''}`) : null;
        // Not one the watcher closes (its initiative is paused, say): the refusals say what to do.
        say(`Q${id} answered. ${t.id} is not closed yet: ${waits ? `it waits on ${waits.join('; ') || "the watcher's next pass"}. Callboard closes it once nothing blocks it.` : `${r.refused.join('; ')}. Close it when it can be: callboard close ${t.id}`}`);
      } finally {
        closing();
      }
      return;
    }
    const pr = qn.kind === 'pr-body' && (doc?.approve || (!doc && approves(text))) ? q.pr(db, questionTask(qn)) : undefined;
    if (pr?.state === 'CLOSED') say(`PR #${pr.number} is closed on GitHub, so Callboard publishes nothing until it is reopened: gh pr reopen ${pr.url}`);
    // A delegate's question that names no task reaches no session: the delegate reads the answer in its handoff.
    say(qn.task_id === null && qn.raised_by
      ? `Q${id} answered; ${qn.raised_by} reads it in ${handoffCommand(qn.raised_by, qn.client ?? '')}`
      : `Q${id} answered; Callboard delivers it to the asker when that session is idle`);
  } else {
    answering(() => {
      run(db, "UPDATE questions SET status = 'answered', answer = ?, answered_via = 'terminal', answered_at = ? WHERE id = ?", note ?? TERMINAL_PLACEHOLDER, now(), id);
      logEvent(db, 'answer', `Q${id} marked answered in the terminal`, { task: qn.task_id });
    });
    say(qn.task_id === null ? `Q${id} marked answered` : `Q${id} marked answered; the exchange resumes`);
  }
  return;
}

/** callboard ack. */
export function ackCmd(c: Ctx, rest: string[]): void {
  const { db } = c;
  // Acknowledges the converged round or the finished report, not the task: a later one is news again.
  const a = args(rest, { all: { type: 'boolean' }, workspace: { type: 'string' }, initiative: { type: 'string' }, report: { type: 'string' } });
  const ids = namedTasks('ack', a.positionals, a.values, 'ack <task>... | ack <task> --report R<n> | ack --all [--workspace W] [--initiative I]');
  // Bound to the report the developer read: refused if another one is the task's news now.
  if (a.values.report !== undefined) {
    if (ids.length !== 1) die('--report goes with one task: ack <task> --report R<n>');
    const stale = staleReport(db, ids[0]!, reportRef(a.values.report));
    if (stale) die(`${stale}; nothing acknowledged`);
  }
  // The reminder that a later convergence is listed again goes with a single ack, not on every line.
  const several = a.values.all || ids.length > 1;
  const ack = (id: string, end: Ending) => {
    if (end.kind === 'converged') {
      run(db, "INSERT INTO acks (task_id, round, commit_sha, at, via, by_agent) VALUES (?, ?, ?, ?, 'ack', ?)", id, end.round.n, end.commit, now(), acting?.agent ?? null);
      logEvent(db, 'ack', `${acting ? `${acting.agent} under delegation` : 'developer'} acknowledged convergence at round ${end.round.n} (${end.commit.slice(0, 10)})`, { task: id });
      if (acting) logDelegated(db, acting, `ack of convergence at round ${end.round.n}`, id);
      say(`${id}: convergence at round ${end.round.n} acknowledged${several ? '' : '; a new submission that converges again is listed again'}`);
    } else {
      run(db, "UPDATE reports SET acked_at = ?, acked_via = 'ack' WHERE id = ?", now(), end.report.id);
      logEvent(db, 'ack', `developer acknowledged report R${end.report.id}`, { task: id });
      say(`${id}: report R${end.report.id} acknowledged${several ? '' : `; the task stays open until: callboard close ${id}`}`);
    }
  };
  if (a.values.all) {
    const { f, where } = filterOf(db, a.values);
    const todo = endedTasks(c, f).filter((x) => !endingAck(db, x.task.id, x.end));
    if (!todo.length) {
      say(`nothing to acknowledge: no converged or finished task${where} is waiting for an ack`);
      return;
    }
    for (const x of todo) ack(x.task.id, x.end);
    say(`acknowledged ${plural(todo.length, 'task')}`);
    return;
  }
  // A change to a round already read ([round-changed]) is the developer's to acknowledge, never a delegate's.
  const ackChange = (id: string, e: { id: number; detail: string }) => {
    const n = /round (\d+)/.exec(e.detail)?.[1] ?? '?';
    run(db, 'INSERT OR IGNORE INTO round_change_acks (event_id, task_id, at) VALUES (?, ?, ?)', e.id, id, now());
    logEvent(db, 'ack', `developer acknowledged that round ${n} changed after Callboard first read it (event ${e.id})`, { task: id });
    say(`${id}: you have read the change to round ${n}${several ? '' : '; a later change to a round is listed again'}`);
  };
  let acked = 0;
  const already: string[] = [];
  const failed: string[] = [];
  for (const id of ids) {
    const t = q.task(db, id);
    if (!t) {
      failLine(`no task ${id}`);
      failed.push(id);
      continue;
    }
    const changed = acting ? null : pendingRoundChange(db, id);
    let snap;
    try {
      snap = taskSnapshot(c, t);
    } catch (e) {
      if (changed) {
        ackChange(id, changed);
        acked++;
        continue;
      }
      failLine(`${id}: cannot read its thread (${(e as Error).message.split('\n')[0]}); nothing to acknowledge`);
      failed.push(id);
      continue;
    }
    const p = snap.prediction;
    const end = endingOf(db, p);
    const was = end ? endingAck(db, id, end) : null;
    if (!end || was) {
      if (changed) {
        ackChange(id, changed);
        acked++;
        continue;
      }
    }
    if (!end) {
      const blocked = blockedByQuestion(db, id, snap);
      failLine(blocked ? `${blocked}; nothing to acknowledge` : `${id} has not ${isSolo(db, id) ? 'finished' : 'converged'} (${describePrediction(p)}); nothing to acknowledge`);
      failed.push(id);
      continue;
    }
    if (was) {
      say(`${id}: ${end.kind === 'converged' ? `round ${end.round.n}` : `report R${end.report.id}`} was already acknowledged at ${clock(was.at)} ${ackVia(was.via)}`);
      already.push(id);
      continue;
    }
    ack(id, end);
    if (changed) ackChange(id, changed);
    acked++;
  }
  if (several) {
    const extra = [already.length && `${already.length} already acknowledged`, failed.length && `${failed.length} failed (${failed.join(', ')})`].filter(Boolean);
    say(`acknowledged ${plural(acked, 'task')}${extra.length ? `; ${extra.join('; ')}` : ''}`);
  }
  return;
}
