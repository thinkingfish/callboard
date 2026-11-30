// Interactive review of shadow predictions: one card per prediction, a
// [y/n/s/q] question, and the mark saved as soon as it is answered. Answers
// come from stdin, so the loop also runs with piped input; with no input it
// prints the card and the commands that answer it, for an agent session to
// relay.
import { readSync } from 'node:fs';
import { basename } from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { type DB, now } from './db.ts';
import { type PredictionRow, all, one, q, run } from './store.ts';
import { ago } from './view.ts';
import { type Actor, type Carried, type Evidence, type Observed, REASON_HELP, WRONG_REASONS, judge } from './core/shadow.ts';

export { WRONG_REASONS };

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

// ---------------------------------------------------------------- evidence

const AGENT_ROLES = new Set(['author', 'reviewer', 'worker']);

/** A participant ID or an agent's name on this task, as its role and agent name; unknown when it is neither. */
function whoIs(db: DB, taskId: string, ref: string | null): { actor: Actor; agent: string | null } {
  if (!ref) return { actor: 'unknown', agent: null };
  const p = q.participant(db, ref) ?? one<{ role: string; agent_name: string }>(db, 'SELECT role, agent_name FROM participants WHERE task_id = ? AND agent_name = ?', taskId, ref);
  if (!p) return { actor: 'unknown', agent: ref };
  return { actor: AGENT_ROLES.has(p.role) ? (p.role as Actor) : 'unknown', agent: p.agent_name };
}

const short = (s: string, n = 60) => {
  const flat = s.replace(/\s+/g, ' ').trim();
  return flat.length > n ? `${flat.slice(0, n - 1)}…` : flat;
};

/**
 * Everything that happened in a task's exchange that can say who acted next:
 * rounds, submissions, questions and their answers, reports, and the
 * developer's own actions on the task. Callboard's handoffs and the
 * developer's relays are not here: they carry a turn (carriedTurns).
 */
export function observedEvents(db: DB, taskId: string): Observed[] {
  const out: Observed[] = [];
  for (const r of all<{ n: number; agent: string; role: string; verdict: string | null; written: string | null; seen_at: string }>(db,
    'SELECT n, agent, role, verdict, written, seen_at FROM rounds WHERE task_id = ? ORDER BY n', taskId)) {
    const at = r.written && !Number.isNaN(Date.parse(r.written)) ? r.written : r.seen_at;
    out.push({
      at, actor: AGENT_ROLES.has(r.role) ? (r.role as Actor) : 'unknown', agent: r.agent, label: `r${r.n}`, round: r.n,
      text: `round ${r.n} by ${r.agent}${r.role === 'reviewer' ? ` (${r.verdict ?? 'no verdict'})` : ''}`,
    });
  }
  for (const s of all<{ id: number; by_participant: string | null; created_at: string }>(db,
    'SELECT id, by_participant, created_at FROM submissions WHERE task_id = ? ORDER BY id', taskId)) {
    const w = s.by_participant ? whoIs(db, taskId, s.by_participant) : { actor: 'author' as Actor, agent: null };
    out.push({ at: s.created_at, ...w, label: `S${s.id}`, text: `submission S${s.id}${w.agent ? ` by ${w.agent}` : ''}` });
  }
  for (const x of all<{ id: number; raised_by: string | null; text: string; answered_via: string | null; created_at: string; answered_at: string | null }>(db,
    'SELECT id, raised_by, text, answered_via, created_at, answered_at FROM questions WHERE task_id = ? ORDER BY id', taskId)) {
    const w = whoIs(db, taskId, x.raised_by);
    out.push({ at: x.created_at, ...w, label: `Q${x.id}`, text: `Q${x.id} from ${w.agent ?? 'an unnamed session'} ("${short(x.text)}")` });
    if (x.answered_at) {
      out.push({ at: x.answered_at, actor: 'you', agent: null, label: `Q${x.id}`, decides: true, text: `your answer to Q${x.id}${x.answered_via === 'terminal' ? ' (in the terminal)' : ''}` });
    }
  }
  for (const r of all<{ id: number; by_participant: string; at: string; outcome: string }>(db,
    'SELECT id, by_participant, at, outcome FROM reports WHERE task_id = ? ORDER BY id', taskId)) {
    const w = whoIs(db, taskId, r.by_participant);
    out.push({ at: r.at, ...w, label: `R${r.id}`, text: `${r.outcome === 'no-go' ? 'no-go report' : 'report'} R${r.id} from ${w.agent ?? r.by_participant}` });
  }
  for (const e of all<{ at: string; kind: string; detail: string; participant_id: string | null }>(db,
    "SELECT at, kind, detail, participant_id FROM events WHERE task_id = ? AND kind IN ('verdict', 'cap', 'docs-verdict', 'typed', 'released', 'ack', 'close', 'reopen') ORDER BY id", taskId)) {
    const agent = e.participant_id ? (q.participant(db, e.participant_id)?.agent_name ?? e.participant_id) : 'the session';
    const you = (text: string, decides: boolean): Observed => ({ at: e.at, actor: 'you', agent: null, label: e.kind, text, decides });
    if (e.kind === 'verdict') {
      const m = /verdict (\w+) for round (\d+)/.exec(e.detail);
      out.push(you(m ? `your verdict ${m[1]} on round ${m[2]}` : 'your verdict on a round', true));
    } else if (e.kind === 'cap') {
      const m = /cap to (\d+)/.exec(e.detail);
      out.push(you(m ? `your cap of ${m[1]} reviewer rounds` : 'your new reviewer-round cap', true));
    } else if (e.kind === 'docs-verdict') out.push(you(`your docs decision (${e.detail.replace(/^developer /, 'you ')})`, true));
    else if (e.kind === 'typed') out.push(you(`your message typed into ${agent}'s session`, false));
    else if (e.kind === 'released') out.push(you(`the release of ${agent}'s session`, false));
    else if (e.kind === 'ack') out.push(you(`the acknowledgment (${e.detail})`, false));
    else if (e.kind === 'close') out.push(you(`your close of the task (${e.detail})`, false));
    else out.push(you('your reopening of the task', false));
  }
  return out;
}

/** The handoffs Callboard sent on a task, and the prompts the developer relayed for it in shadow mode. */
export function carriedTurns(db: DB, taskId: string): Carried[] {
  const out: Carried[] = [];
  for (const h of all<{ id: number; kind: string; to_participant: string; sent_at: string }>(db,
    "SELECT id, kind, to_participant, sent_at FROM handoffs WHERE task_id = ? AND status = 'sent' AND sent_at IS NOT NULL ORDER BY id", taskId)) {
    const to = q.participant(db, h.to_participant);
    out.push({ at: h.sent_at, label: `H${h.id}`, text: `Callboard sent H${h.id} (${h.kind}) to ${to?.agent_name ?? h.to_participant}${to ? ` (${to.role})` : ''}` });
  }
  for (const e of all<{ at: string; participant_id: string | null }>(db, "SELECT at, participant_id FROM events WHERE task_id = ? AND kind = 'relayed' ORDER BY id", taskId)) {
    const to = e.participant_id ? q.participant(db, e.participant_id) : undefined;
    out.push({ at: e.at, label: 'relay', text: `you relayed the prompt to ${to?.agent_name ?? 'the session'}${to ? ` (${to.role})` : ''}` });
  }
  return out;
}

/** The evidence for one prediction, from its task's events and the prediction after it. */
export function evidenceFor(db: DB, p: PredictionRow, events = observedEvents(db, p.task_id), carried = carriedTurns(db, p.task_id)): Evidence {
  const later = one<PredictionRow>(db, 'SELECT * FROM predictions WHERE task_id = ? AND id > ? ORDER BY id LIMIT 1', p.task_id, p.id) ?? null;
  return judge(p, later, events, carried);
}

/** The card for one prediction: what was predicted, what came after it, and the suggestion. */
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
  const ev = evidenceFor(db, p);
  if (ev.judgeable) {
    lines.push(`  happened   ${ev.next ? `${ev.next.text}, ${ev.after}` : 'nothing yet in the exchange'}`);
    if (ev.carried) lines.push(`  carried    ${ev.carried.text}`);
    lines.push(`  suggests   ${ev.suggestion ? ev.suggestion.text : ev.none}`);
  }
  if (p.mark) lines.push(`  marked     ${p.mark}${p.mark_reason ? ` (${p.mark_reason})` : ''}${p.mark_note ? `: ${p.mark_note}` : ''}`);
  return lines.join('\n');
}

export function mark(db: DB, id: number, verdict: 'right' | 'wrong', reason: string | null, note: string | null): void {
  run(db, 'UPDATE predictions SET mark = ?, mark_reason = ?, mark_note = ?, marked_at = ? WHERE id = ?', verdict, reason, note, now(), id);
}

/** Takes a mark back: the prediction is unmarked again. */
export function unmark(db: DB, id: number): void {
  run(db, 'UPDATE predictions SET mark = NULL, mark_reason = NULL, mark_note = NULL, marked_at = NULL WHERE id = ?', id);
}

/** The line that opens a task's group of cards: one exchange, judged in order. */
export function taskHeading(db: DB, taskId: string, preds: PredictionRow[]): string {
  const t = q.task(db, taskId);
  const ini = t ? q.initiative(db, t.initiative_id) : undefined;
  const n = preds.length;
  // The delivery now, and when it differs, the delivery each card was made under.
  const madeOn = preds.filter((p) => p.delivery === 1).length;
  let mode = ini ? (ini.delivery === 1 ? 'delivery on' : 'shadow mode, delivery off') : '';
  if (ini?.delivery === 1 && madeOn < n) mode = madeOn ? `delivery on now; ${n - madeOn} made while it was off` : 'made while delivery was off; it is on now';
  else if (ini && ini.delivery !== 1 && madeOn) mode += `; ${madeOn} made while it was on`;
  return `=== ${taskId}${t?.title ? ` "${t.title}"` : ''}: ${n} prediction${n === 1 ? '' : 's'} to judge, in order${mode ? ` (${mode})` : ''} ===`;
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
  let task = '';
  for (const [i, p] of preds.entries()) {
    if (p.task_id !== task) {
      task = p.task_id;
      io.write(`\n${taskHeading(db, task, preds.filter((x) => x.task_id === task))}\n`);
    }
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
