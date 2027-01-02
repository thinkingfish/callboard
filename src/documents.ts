// The documents questions carry (callboard ask --kind pr-body --file): each
// version is a read-only file under Callboard's home, which the asker reads,
// and a row with the same text, which the console shows. Version 1 is the
// asker's file as it was when the question was raised, so later edits to
// that file change nothing the developer reviews.
import { chmodSync, mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type DB, logEvent, now, tx } from './db.ts';
import { callboardHome } from './paths.ts';
import { one, type DocumentRow, type QuestionRow, type TaskRow, q, run } from './store.ts';
import { diffSummary, docAnswer } from './core/document.ts';
import { requestReady } from './publishing/publish.ts';
import { changedSince } from './followup.ts';
import { measuredFrom } from './stackwork.ts';

export function documentDir(questionId: number): string {
  return join(callboardHome(), 'documents', `Q${questionId}`);
}

/** Writes one version's file and row. Run it inside the transaction that needs it, so a failed write records nothing. */
export function storeVersion(db: DB, questionId: number, by: 'agent' | 'developer', text: string, source: string | null): DocumentRow {
  const version = q.documents(db, questionId).length + 1;
  const dir = documentDir(questionId);
  mkdirSync(dir, { recursive: true });
  const path = join(dir, `v${version}-${by}.md`);
  const tmp = join(dir, `.v${version}-${by}.${process.pid}.tmp`);
  writeFileSync(tmp, text);
  chmodSync(tmp, 0o444);
  renameSync(tmp, path);
  const at = now();
  const r = run(db, 'INSERT INTO documents (question_id, version, by, source, path, text, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    questionId, version, by, source, path, text, at);
  return { id: r.lastId, question_id: questionId, version, by, source, path, text, created_at: at };
}

/** A PR body whose text was written for an earlier commit than the one it would now describe. */
export interface TextAge {
  written: string;
  now: string;
  /** The files, journal entries aside, in which the change differs between the two; null when git cannot say. */
  files: string[] | null;
}

/** How a PR body's text stands to the commit it would now describe: null when it was written for that one, or Callboard did not record which. */
export function textAge(db: DB, task: TaskRow, qn: QuestionRow, commit: string | null = qn.commit_sha): TextAge | null {
  const written = qn.text_commit ?? qn.commit_sha;
  if (qn.kind !== 'pr-body' || !written || !commit || written === commit) return null;
  return { written, now: commit, files: changedSince(task.repo, { base: measuredFrom(db, task, written), commit: written }, { base: measuredFrom(db, task, commit), commit }) };
}

/** Whether the change moved on under the text, so that its author has to look at it again. */
export const outdated = (a: TextAge | null): a is TextAge => a !== null && (a.files === null || a.files.length > 0);

/** What of the change differs since the text was written, in words: "and 2 files of the change differ since (a.ts and b.ts)". */
export function ageWords(a: TextAge): string {
  if (!a.files) return 'and Callboard cannot tell from git what changed since';
  const n = a.files.length;
  if (!n) return 'where only the journal or the base changed';
  return `and ${n} file${n === 1 ? '' : 's'} of the change differ${n === 1 ? 's' : ''} since (${a.files.slice(0, 5).join(', ')}${n > 5 ? `, and ${n - 5} more` : ''})`;
}

/** What the developer is told beside a PR body written for an earlier commit, or null. */
export function ageLine(db: DB, task: TaskRow, qn: QuestionRow): string | null {
  const a = textAge(db, task, qn);
  return a && `Its text was written for commit ${a.written.slice(0, 10)}. It would now describe ${a.now.slice(0, 10)}, ${ageWords(a)}.`;
}

export interface DocReply {
  approve: boolean;
  comment: string;
  /** The body as the developer left it in the editor; null when they sent none. */
  body: string | null;
  /** An approval's choice to mark the PR ready (true) or keep it a draft (false); left out for the default (requestReady). */
  ready?: boolean;
  /** The briefing an approval names, which Callboard then posts on the PR; null or left out: none. */
  briefing?: number | null;
}

/**
 * The answer to a question that carries a document, saving the developer's
 * version first when it differs from the copy they reviewed. Call it in the
 * transaction that records the answer.
 */
export function replyToDocument(db: DB, qn: QuestionRow, r: DocReply): { answer: string; saved: DocumentRow | null } {
  const versions = q.documents(db, qn.id);
  const asked = versions[0];
  if (!asked) throw new Error(`Q${qn.id} has no document`);
  const changed = r.body !== null && r.body !== asked.text;
  // A version already saved with this text (the one the advisor checked) is used again, not copied.
  const same = changed ? versions.filter((v) => v.by === 'developer').at(-1) : undefined;
  const saved = changed ? (same && same.text === r.body ? same : storeVersion(db, qn.id, 'developer', r.body!, null)) : null;
  const answer = docAnswer({
    approve: r.approve,
    comment: r.comment,
    edited: saved ? { path: saved.path, base: asked.path, summary: diffSummary(asked.text, saved.text) } : null,
  });
  return { answer, saved };
}

/** A question that is no longer the one the developer answered: nothing is recorded. */
export class QuestionMoved extends Error {}

/**
 * Throws QuestionMoved unless the question is open still, and for the commit
 * it was for when qn was read. Call it first in the transaction that records
 * an answer: a pass may have moved the question since, as while a body came
 * in on standard input.
 */
export function stillAsked(db: DB, qn: QuestionRow): void {
  const at = one<QuestionRow>(db, 'SELECT * FROM questions WHERE id = ?', qn.id);
  const commit = (c: string | null | undefined) => (c ? c.slice(0, 10) : 'no commit');
  const how = at?.status !== 'open' ? `is ${at?.status ?? 'gone'} now, and was open`
    : at.commit_sha !== qn.commit_sha ? `is for ${commit(at.commit_sha)} now, and was for ${commit(qn.commit_sha)}` : null;
  if (how) throw new QuestionMoved(`Q${qn.id} ${how} when this began: nothing was recorded. Read it again: callboard attention`);
}

/**
 * Answers a question that carries a document, as callboard answer does:
 * the developer's version saved (or the one already saved reused), the
 * question answered through Callboard, and the event logged. how is added
 * to the event, such as "after the advisor's check K3"; first runs in the
 * same transaction, once it is known that the question still asks (stillAsked).
 */
export function answerWithDocument(db: DB, qn: QuestionRow, r: DocReply, how = '', first: () => void = () => {}): { answer: string; saved: DocumentRow | null } {
  return tx(db, () => {
    stillAsked(db, qn);
    first();
    const reply = replyToDocument(db, qn, r);
    // An approval records the version approved: the developer's when they changed it, else the asker's copy. Callboard publishes that one.
    const approved = r.approve ? (reply.saved ?? q.documents(db, qn.id)[0] ?? null)?.id ?? null : null;
    run(db, "UPDATE questions SET status = 'answered', answer = ?, answered_via = 'callboard', answered_at = ?, approved_doc = ?, briefing_id = ?, approval_note = ? WHERE id = ?", reply.answer, now(), approved, approved === null ? null : r.briefing ?? null, approved === null ? null : r.comment || null, qn.id);
    if (approved !== null) requestReady(db, qn, r.ready);
    logEvent(db, 'answer', `Q${qn.id} answered through Callboard (${r.approve ? 'approved' : 'comment'}${reply.saved ? `, your version v${reply.saved.version} at ${reply.saved.path}` : ''}${how ? `, ${how}` : ''}): ${reply.answer}`, { task: qn.task_id });
    return reply;
  });
}
