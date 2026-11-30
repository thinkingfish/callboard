// The documents questions carry (callboard ask --kind pr-body --file): each
// version is a read-only file under Callboard's home, which the asker reads,
// and a row with the same text, which the console shows. Version 1 is the
// asker's file as it was when the question was raised, so later edits to
// that file change nothing the developer reviews.
import { chmodSync, mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type DB, now } from './db.ts';
import { callboardHome } from './paths.ts';
import { type DocumentRow, type QuestionRow, q, run } from './store.ts';
import { diffSummary, docAnswer } from './core/document.ts';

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

export interface DocReply {
  approve: boolean;
  comment: string;
  /** The body as the developer left it in the editor; null when they sent none. */
  body: string | null;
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
  const saved = changed ? storeVersion(db, qn.id, 'developer', r.body!, null) : null;
  const answer = docAnswer({
    approve: r.approve,
    comment: r.comment,
    edited: saved ? { path: saved.path, base: asked.path, summary: diffSummary(asked.text, saved.text) } : null,
  });
  return { answer, saved };
}
