// Interactive review of shadow predictions: one card per prediction, a
// [y/n/s/q] question, and the mark saved as soon as it is answered. Answers
// come from stdin, so the loop also runs with piped input; with no input it
// prints the card and the commands that answer it, for an agent session to
// relay.
import { readSync } from 'node:fs';
import { basename } from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { type DB, now } from './db.ts';
import { type PredictionRow, one, q, run } from './store.ts';
import { ago } from './view.ts';

export const WRONG_REASONS = ['wrong-role', 'wrong-account', 'missed-pause', 'other'] as const;
const REASON_HELP: Record<(typeof WRONG_REASONS)[number], string> = {
  'wrong-role': 'named the author when it was the reviewer, or the reverse, or an agent when it was your call',
  'wrong-account': 'right party, wrong profile',
  'missed-pause': 'named an agent while the exchange was really waiting on you',
  other: 'anything else, such as the right party for the wrong reason (needs a note)',
};

export interface ReviewIO {
  /** The next line of input without its newline, or null at end of input. */
  read: () => string | null;
  write: (s: string) => void;
}

/** Blocking line reader on fd 0; works for a terminal and for a pipe. */
export function stdinLines(): () => string | null {
  const dec = new StringDecoder('utf8');
  const chunk = Buffer.alloc(4096);
  let buf = '';
  let eof = false;
  return () => {
    for (;;) {
      const i = buf.indexOf('\n');
      if (i >= 0) {
        const line = buf.slice(0, i);
        buf = buf.slice(i + 1);
        return line.replace(/\r$/, '');
      }
      if (eof) {
        const rest = buf;
        buf = '';
        return rest ? rest : null;
      }
      let n: number;
      try {
        n = readSync(0, chunk, 0, chunk.length, null);
      } catch (e) {
        const code = (e as NodeJS.ErrnoException).code;
        if (code === 'EAGAIN') {
          Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
          continue;
        }
        if (code === 'EOF') n = 0;
        else throw e;
      }
      if (n === 0) {
        eof = true;
        buf += dec.end();
      } else {
        buf += dec.write(chunk.subarray(0, n));
      }
    }
  };
}

function predicted(p: PredictionRow): string {
  if (p.next === 'waiting-on-yao') return 'waiting on you';
  if (p.next === 'converged') return 'converged: nobody has a turn';
  if (p.next === 'finished') return 'finished: the worker signalled done';
  return `${p.next} ${p.agent ?? '?'} under ${p.profile ?? '?'}`;
}

/** The card for one prediction: what was predicted and what came after it. */
export function card(db: DB, p: PredictionRow, pos: string): string {
  const t = q.task(db, p.task_id);
  const nextP = one<PredictionRow>(db, 'SELECT * FROM predictions WHERE task_id = ? AND id > ? ORDER BY id LIMIT 1', p.task_id, p.id);
  const lines = [
    '',
    `P${p.id}  ${p.task_id}${t?.title ? `  "${t.title}"` : ''}${t ? `  (${basename(t.repo)}, branch ${t.branch})` : ''}   [${pos}]`,
    `  recorded   ${p.at} (${ago(p.at)}), with ${p.rounds} round(s) in the thread`,
    `  predicted  ${predicted(p)}`,
    `  because    ${p.reason}`,
  ];
  if (nextP) {
    const secs = Math.round((Date.parse(nextP.at) - Date.parse(p.at)) / 1000);
    lines.push(`  then       P${nextP.id} after ${secs < 120 ? `${secs}s` : secs < 7200 ? `${Math.round(secs / 60)}m` : `${Math.round(secs / 3600)}h`}: ${predicted(nextP)} (${nextP.reason})`);
  } else {
    lines.push('  then       nothing yet: this is the current prediction for the task');
  }
  if (p.mark) lines.push(`  marked     ${p.mark}${p.mark_reason ? ` (${p.mark_reason})` : ''}${p.mark_note ? `: ${p.mark_note}` : ''}`);
  return lines.join('\n');
}

export function mark(db: DB, id: number, verdict: 'right' | 'wrong', reason: string | null, note: string | null): void {
  run(db, 'UPDATE predictions SET mark = ?, mark_reason = ?, mark_note = ?, marked_at = ? WHERE id = ?', verdict, reason, note, now(), id);
}

export function answerHelp(id: number): string {
  return [
    'Answer with:',
    `  callboard shadow mark P${id} right`,
    `  callboard shadow mark P${id} wrong --reason ${WRONG_REASONS.join('|')} [--note "..."]`,
  ].join('\n');
}

/**
 * Walks the given predictions. Returns the counts; stops at q or at end of
 * input, leaving the rest unmarked.
 */
export function reviewLoop(db: DB, preds: PredictionRow[], io: ReviewIO): { right: number; wrong: number; skipped: number; stopped: boolean } {
  const res = { right: 0, wrong: 0, skipped: 0, stopped: false };
  const ask = (prompt: string): string | null => {
    io.write(prompt);
    const a = io.read();
    if (a === null) io.write('\n');
    return a === null ? null : a.trim();
  };
  const stop = (p: PredictionRow) => {
    io.write(`\nNo answer for P${p.id}; stopping. ${answerHelp(p.id)}\n`);
    res.stopped = true;
  };
  for (const [i, p] of preds.entries()) {
    io.write(`${card(db, p, `${i + 1} of ${preds.length}`)}\n`);
    let a: string | null;
    for (;;) {
      a = ask('Was that who had to act next, under that account? [y]es [n]o [s]kip [q]uit (Enter skips): ');
      if (a === null || ['y', 'yes', 'n', 'no', 's', 'skip', '', 'q', 'quit'].includes(a.toLowerCase())) break;
      io.write('  Please answer y, n, s, or q.\n');
    }
    if (a === null) { stop(p); return res; }
    const v = a.toLowerCase();
    if (v === 'q' || v === 'quit') { res.stopped = true; return res; }
    if (v === '' || v === 's' || v === 'skip') { res.skipped++; continue; }
    if (v === 'y' || v === 'yes') {
      mark(db, p.id, 'right', null, null);
      io.write(`  P${p.id} marked right\n`);
      res.right++;
      continue;
    }
    io.write(`  What was wrong?\n${WRONG_REASONS.map((r, k) => `    ${k + 1}) ${r}: ${REASON_HELP[r]}`).join('\n')}\n`);
    let reason: (typeof WRONG_REASONS)[number] | undefined;
    while (!reason) {
      const r = ask('  [1-4]: ');
      if (r === null) { stop(p); return res; }
      reason = WRONG_REASONS[Number(r) - 1] ?? WRONG_REASONS.find((w) => w === r);
      if (!reason) io.write('  Please answer 1, 2, 3, or 4.\n');
    }
    let note: string | null;
    for (;;) {
      note = ask(reason === 'other' ? '  Note (what was wrong): ' : '  Note (optional, Enter for none): ');
      if (note === null) { stop(p); return res; }
      if (note || reason !== 'other') break;
    }
    mark(db, p.id, 'wrong', reason, note || null);
    io.write(`  P${p.id} marked wrong (${reason})\n`);
    res.wrong++;
  }
  return res;
}
