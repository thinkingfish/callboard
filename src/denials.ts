// A command a harness's approval review rejected, so that what Callboard says
// of a session that then stops can name it. Codex's alone: its rollout is the
// only record, in a format nobody documents (docs/agent-harnesses.md, part 4,
// has it with the versions). The watcher reads the lines (readOne in
// src/agents.ts) and keeps the last turn's with the session's usage.
import { createHash } from 'node:crypto';
import { type DB } from './db.ts';
import { one } from './store.ts';

/** A command a script ran. */
interface Ran {
  /** The command, or the script when its command cannot be told, shortened to show. */
  command: string;
  /** Tells it from every other, also from one that is shown alike. */
  id: string;
}

/** The last command of a turn that was rejected. */
export interface Denied extends Ran {
  /** The review's reason in its own words; null when it gave none. */
  reason: string | null;
  /** The review did not finish in time, so nobody judged the command. */
  late: boolean;
}

export interface Denials {
  /** The command of each call that has not answered yet, by call ID: a script's, or a wait's on the cell of one. */
  calls: Record<string, Ran & { cell?: string }>;
  /** The command of each script that runs on, by the cell ID a later wait names. */
  cells: Record<string, Ran>;
  denied: Denied | null;
}

export const newDenials = (): Denials => ({ calls: {}, cells: {}, denied: null });

const MAX = 200;
const brief = (s: string): string => {
  const flat = s.replace(/\s+/g, ' ').trim();
  return flat.length > MAX ? `${flat.slice(0, MAX - 1)}…` : flat;
};

/** The start of a script's output when a command it ran was rejected. Its start alone: a file a session reads may quote one. */
const REJECTED = /^Script error:\nexec_command failed: CreateProcess \{ message: "Rejected\(/;

/**
 * The command a script runs, when the script names one and as one whole
 * string; else the script itself. A string put together from parts, by + or
 * ${...}, is told only by its script: two such may begin alike.
 */
function commandOf(script: string): Ran {
  const named = [...script.matchAll(/\bcmd["']?\s*:/g)];
  const whole = /\bcmd["']?\s*:\s*(?:"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'|`((?:[^`\\$]|\\.|\$(?!\{))*)`)\s*[,}]/s.exec(script);
  const quoted = named.length === 1 && whole ? (whole[1] ?? whole[2] ?? whole[3]!) : null;
  const text = quoted === null ? script : quoted.replace(/\\n/g, '\n').replace(/\\(.)/gs, '$1');
  return { command: brief(text), id: createHash('sha256').update(text).digest('hex').slice(0, 16) };
}

function deniedBy(said: string, { command, id }: Ran): Denied {
  // The error's text is printed twice as a quoted string, one inside the other.
  const text = said.replace(REJECTED, '').replace(/\\+n/g, '\n').replace(/\\+"/g, '"').replace(/^"/, '').replace(/"\)" \}\s*$/, '');
  const late = /^The automatic permission approval review did not finish/.test(text);
  const reason = /^Reason: (.+)$/m.exec(text)?.[1] ?? (late ? null : text.split('\n')[0]!);
  return { command, id, reason: reason ? brief(reason) : null, late };
}

/** One line of a Codex session's rollout: a turn that starts has no rejection yet, and a command that runs after all leaves none. */
export function codexDenialLine(s: Denials, line: string): void {
  if (!/"type":\s*"(?:task_started|(?:custom_tool|function)_call(?:_output)?)"/.test(line)) return;
  let p: Record<string, unknown> | undefined;
  try {
    p = (JSON.parse(line) as { payload?: Record<string, unknown> }).payload;
  } catch {
    return;
  }
  const id = p?.['call_id'];
  if (p?.['type'] === 'task_started') {
    s.calls = {};
    s.denied = null;
    return;
  }
  if (!p || typeof id !== 'string') return;
  if (p['type'] === 'custom_tool_call') {
    if (p['name'] === 'exec' && typeof p['input'] === 'string') s.calls[id] = commandOf(p['input']);
  } else if (p['type'] === 'function_call') {
    const cell = p['name'] === 'wait' ? cellOf(p['arguments']) : null;
    if (cell !== null && Object.hasOwn(s.cells, cell)) s.calls[id] = { ...s.cells[cell]!, cell };
  } else if (Object.hasOwn(s.calls, id)) {
    const { cell, ...ran } = s.calls[id]!;
    delete s.calls[id];
    // Only the cell this call waited on has answered: another script may run the same command.
    if (cell !== undefined) delete s.cells[cell];
    answered(s, ran, p['output']);
  }
}

function cellOf(args: unknown): string | null {
  try {
    const cell = (JSON.parse(String(args)) as { cell_id?: unknown } | null)?.cell_id;
    return cell === undefined || cell === null ? null : String(cell);
  } catch {
    return null;
  }
}

/** What a script's output says of the command it ran: it runs on, was rejected, or ended. */
function answered(s: Denials, ran: Ran, output: unknown): void {
  const texts = Array.isArray(output) ? output.map((o) => String((o as { text?: unknown } | null)?.text ?? '')) : [];
  const runs = /^Script running with cell ID (\S+)/.exec(texts[0] ?? '');
  if (runs) {
    s.cells[runs[1]!] = ran;
    return;
  }
  const said = /^Script failed\n/.test(texts[0] ?? '') ? texts.find((t) => REJECTED.test(t)) : undefined;
  if (said !== undefined) s.denied = deniedBy(said, ran);
  else if (s.denied?.id === ran.id) s.denied = null;
}

/** The command rejected in a launch's last turn, as far as the watcher has read; null when none was. */
export function deniedIn(db: DB, launchId: number): Denied | null {
  const row = one<{ denied: string | null }>(db, `SELECT json_extract(state, '$.denials.denied') AS denied FROM session_usage
    WHERE launch_id = ? AND json_extract(state, '$.denials') IS NOT NULL ORDER BY read_at DESC LIMIT 1`, launchId);
  return row?.denied ? (JSON.parse(row.denied) as Denied) : null;
}

/** What an item says of it, in whole sentences. */
export function deniedText(d: Denied): string {
  const end = (s: string) => (/[.!?…]$/.test(s) ? s : `${s}.`);
  return `Codex's approval review ${d.late ? 'did not finish in time for' : 'rejected'} a command in that turn, so it did not run: ${end(d.command)}${d.reason ? ` The reason it gave: ${end(d.reason)}` : ''}`;
}
