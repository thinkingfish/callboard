// Deleting the logs of the sessions Callboard launched, some days after their
// task closed (sessions.keep-days): a Claude launch's transcripts, their
// subagents' transcripts and meta files, and a Codex launch's rollout. Only
// paths a launch row names, only inside the profile's own session folder,
// never through a link, and only once the usage reader has read each
// transcript, from its start, to its end. The record of each collection is
// session_logs, and an event in the task's log.
// docs/journal/2026-12-18-session-log-gc.md.
import { lstatSync, openSync, readdirSync, readSync, closeSync, realpathSync, rmdirSync, unlinkSync, type BigIntStats } from 'node:fs';
import { basename, dirname, isAbsolute, join, normalize, relative, resolve, sep } from 'node:path';
import { readOne } from './agents.ts';
import { getSetting, logEvent, now, setSetting, type DB } from './db.ts';
import { nowMs } from './clock.ts';
import { crashPoint } from './faults.ts';
import { prefsForTask } from './prefs.ts';
import { all, one, q, run, type LaunchRow, type ParticipantRow, type TaskRow } from './store.ts';
import { formatBytes } from './core/prefs.ts';
import { BYTES_PER_PASS, DAY_MS, deletionOrder, dirsUpTo, LAUNCHES_PER_PASS, logsDueAt, parseKeepDays, readToEnd, sweepDue, type LogRole } from './core/sessionlogs.ts';
import type { Ctx } from './engine.ts';

export interface LogFile {
  path: string;
  role: LogRole;
  bytes: number;
}

/** One launch's logs: deleted, or, in a dry run, those that would be. */
export interface LaunchLogs {
  launch: number;
  task: string;
  /** When its task closed. */
  closedAt: string;
  participant: string;
  harness: string;
  files: LogFile[];
  kept: { path: string; why: string }[];
  bytes: number;
}

export interface Waiting {
  launch: number;
  task: string;
  participant: string;
  why: string;
}

export interface SweepReport {
  collected: LaunchLogs[];
  /** Eligible, but not collected this time: why each waits. */
  waiting: Waiting[];
  /** Closed tasks still inside their keep time, with when each becomes eligible. */
  notYet: { task: string; dueAt: string }[];
  /** A bounded pass that left eligible launches for the next. */
  more: boolean;
  /** The last launch the pass reached: the next pass of the sweep starts after it. */
  last: number;
}

export interface SweepOpts {
  /** List what would go; delete nothing. Usage is still read. */
  dryRun?: boolean;
  /** No per-pass bound: callboard gc. */
  unbounded?: boolean;
  /** Only this workspace's tasks, or these workspaces'; null or left out, every workspace's. */
  client?: string | string[] | null;
  /** Start after this launch ID: a sweep's later pass. */
  after?: number;
  /** The pass's budget; LAUNCHES_PER_PASS and BYTES_PER_PASS by default. */
  limits?: PassLimits;
}

/** Whether a launch's logs were collected: an attempt that stopped part way is not. */
export function isCollected(db: DB, launchId: number): boolean {
  return !!one(db, 'SELECT 1 FROM session_logs WHERE launch_id = ? AND collected_at IS NOT NULL', launchId);
}

// ---------------------------------------------------------------- the inventory

/** What a file is, compared before each step: a rewrite in place changes ctime, which no call sets back. */
interface Identity {
  dev: string;
  ino: string;
  size: number;
  mtime: string;
  ctime: string;
}

function identityOf(st: BigIntStats): Identity {
  return { dev: String(st.dev), ino: String(st.ino), size: Number(st.size), mtime: String(st.mtimeNs), ctime: String(st.ctimeNs) };
}

const sameIdentity = (a: Identity, b: Identity) => a.dev === b.dev && a.ino === b.ino && a.size === b.size && a.mtime === b.mtime && a.ctime === b.ctime;

type Entry =
  | { state: 'file'; path: string; role: LogRole; id: Identity }
  | { state: 'missing'; path: string; role: LogRole }
  | { state: 'kept'; path: string; role: LogRole; why: string }
  | { state: 'error'; path: string; role: LogRole; why: string };

interface Inventory {
  /** The profile's session folder: nothing at or above it is touched. */
  root: string;
  entries: Entry[];
}

const code = (e: unknown) => (e as NodeJS.ErrnoException).code ?? (e as Error).message;

/** Where a path stands under the root: below it through real folders only, or why not. */
type Placed = { ok: true } | { ok: false; state: 'missing' | 'kept' | 'error'; why: string };

/**
 * Whether dir is reached from root through real folders only: each step
 * below the root is a folder, not a link, and the folder resolves where its
 * path says. The root itself may be reached through links.
 */
function placeDir(root: string, realRoot: string | null, dir: string): Placed {
  const rel = relative(root, dir);
  if (rel === '') return { ok: true };
  if (rel.startsWith('..') || isAbsolute(rel)) return { ok: false, state: 'kept', why: `outside ${root}` };
  let cur = root;
  for (const part of rel.split(sep)) {
    cur = join(cur, part);
    let st;
    try {
      st = lstatSync(cur);
    } catch (e) {
      return code(e) === 'ENOENT' ? { ok: false, state: 'missing', why: `${cur} is not there` } : { ok: false, state: 'error', why: `cannot read ${cur}: ${code(e)}` };
    }
    if (st.isSymbolicLink()) return { ok: false, state: 'kept', why: `${cur} is a link` };
    if (!st.isDirectory()) return { ok: false, state: 'kept', why: `${cur} is not a folder` };
  }
  let real: string;
  try {
    real = realpathSync(dir);
  } catch (e) {
    return code(e) === 'ENOENT' ? { ok: false, state: 'missing', why: `${dir} is not there` } : { ok: false, state: 'error', why: `cannot read ${dir}: ${code(e)}` };
  }
  if (realRoot === null || real !== join(realRoot, rel)) return { ok: false, state: 'kept', why: `${dir} resolves to ${real}` };
  return { ok: true };
}

/** A file named by a launch, as the collector finds it: a regular file reached through real folders under the root, or why not. */
function classify(root: string, realRoot: string | null, path: string, role: LogRole): Entry {
  // Before any path arithmetic: relative() and join() collapse "..", which the filesystem would take through a link.
  if (!isAbsolute(path) || normalize(path) !== path || (path.length > 1 && path.endsWith(sep))) return { state: 'kept', path, role, why: `${path} is not a canonical path` };
  const rel = relative(root, path);
  if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) return { state: 'kept', path, role, why: `outside ${root}` };
  const d = placeDir(root, realRoot, dirname(path));
  if (!d.ok) return d.state === 'missing' ? { state: 'missing', path, role } : { state: d.state, path, role, why: d.why };
  let st: BigIntStats;
  try {
    st = lstatSync(path, { bigint: true });
  } catch (e) {
    return code(e) === 'ENOENT' ? { state: 'missing', path, role } : { state: 'error', path, role, why: `cannot read ${path}: ${code(e)}` };
  }
  if (st.isSymbolicLink()) return { state: 'kept', path, role, why: `${path} is a link` };
  if (!st.isFile()) return { state: 'kept', path, role, why: `${path} is not a regular file` };
  return { state: 'file', path, role, id: identityOf(st) };
}

/** The session folder of a profile, for a harness: the root no deletion reaches. */
export function sessionRoot(p: ParticipantRow): string {
  return join(resolve(p.profile), p.harness === 'codex' ? 'sessions' : 'projects');
}

/**
 * The session folder as the collector trusts it: a real folder in the
 * profile, not a link to one elsewhere, resolving to the same name in the
 * profile as the filesystem resolves it. ENOENT: nothing there to delete.
 */
function rootOf(p: ParticipantRow): { root: string; real: string } | { root: string; state: 'missing' | 'error'; why: string } {
  const root = sessionRoot(p);
  let realProfile: string;
  let st;
  try {
    realProfile = realpathSync(resolve(p.profile));
    st = lstatSync(root);
  } catch (e) {
    return code(e) === 'ENOENT' ? { root, state: 'missing', why: `${root} is not there` } : { root, state: 'error', why: `cannot read ${root}: ${code(e)}` };
  }
  // A link, or a folder that resolves elsewhere, waits: Callboard deletes nothing through it, and says so each day.
  if (st.isSymbolicLink()) return { root, state: 'error', why: `${root} is a link: Callboard deletes no log through it` };
  if (!st.isDirectory()) return { root, state: 'error', why: `${root} is not a folder` };
  let real: string;
  try {
    real = realpathSync(root);
  } catch (e) {
    return { root, state: 'error', why: `cannot read ${root}: ${code(e)}` };
  }
  if (real !== join(realProfile, basename(root))) return { root, state: 'error', why: `${root} resolves to ${real}, outside its profile` };
  return { root, real };
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Codex's own name for a thread's rollout: rollout-<YYYY-MM-DDTHH-MM-SS>-<thread>.jsonl. */
const rolloutName = (thread: string) => new RegExp(`^rollout-\\d{4}-\\d{2}-\\d{2}T\\d{2}-\\d{2}-\\d{2}-${escapeRe(thread)}\\.jsonl$`);

/** The rollouts under root/YYYY/MM/DD named for the thread; a folder that cannot be read is an error, not an absence. */
function findRollouts(root: string, thread: string): { found: string[]; error: string | null } {
  const found: string[] = [];
  const named = rolloutName(thread);
  const walk = (dir: string, depth: number): string | null => {
    let names;
    try {
      names = readdirSync(dir, { withFileTypes: true });
    } catch (e) {
      return code(e) === 'ENOENT' ? null : `cannot read ${dir}: ${code(e)}`;
    }
    for (const n of names) {
      const full = join(dir, n.name);
      if (depth < 3) {
        if (!n.isDirectory() || n.isSymbolicLink()) continue;
        const err = walk(full, depth + 1);
        if (err) return err;
      } else if (named.test(n.name)) found.push(full);
    }
    return null;
  };
  const error = walk(root, 0);
  return { found, error };
}

/** The most of a rollout's first line read to find its thread: Codex's session_meta carries the instructions, which can be long. */
const META_LINE_MAX = 8 * 1024 * 1024;

/** The thread a rollout's first line, its session_meta, names; null when it names none. Throws when the file cannot be read. */
function rolloutThread(path: string): string | null {
  const fd = openSync(path, 'r');
  try {
    const chunks: Buffer[] = [];
    let total = 0;
    const buf = Buffer.alloc(64 * 1024);
    for (;;) {
      const n = readSync(fd, buf, 0, buf.length, total);
      if (n <= 0) break;
      const piece = buf.subarray(0, n);
      const nl = piece.indexOf(0x0a);
      chunks.push(Buffer.from(nl < 0 ? piece : piece.subarray(0, nl)));
      total += n;
      if (nl >= 0 || total >= META_LINE_MAX) break;
    }
    const d = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { type?: unknown; payload?: { id?: unknown } };
    return d.type === 'session_meta' && typeof d.payload?.id === 'string' ? d.payload.id : null;
  } catch (e) {
    if (e instanceof SyntaxError) return null;
    throw e;
  } finally {
    closeSync(fd);
  }
}

/**
 * Every file a launch's logs hold, found strictly: a folder that cannot be
 * read is an error, never an empty one. A subagent is found from the
 * transcript path its launch's hook named, whether or not that transcript
 * is still there. A Codex rollout counts only when its name and its
 * session_meta both name the launch's thread, and only when one does.
 */
function inventory(db: DB, l: LaunchRow, p: ParticipantRow): Inventory {
  const r = rootOf(p);
  const root = r.root;
  if ('state' in r && r.state === 'error') return { root, entries: [{ state: 'error', path: root, role: 'main', why: r.why }] };
  const realRoot = 'real' in r ? r.real : null;
  const entries: Entry[] = [];
  if (p.harness === 'codex') {
    const thread = l.harness_session;
    const known = all<{ path: string }>(db, 'SELECT path FROM session_usage WHERE launch_id = ? ORDER BY path', l.id).map((x) => x.path);
    let paths = known;
    if (thread && realRoot) {
      const found = findRollouts(root, thread);
      if (found.error) return { root, entries: [{ state: 'error', path: root, role: 'main', why: found.error }] };
      paths = [...new Set([...known, ...found.found])].sort();
    }
    const mine: Entry[] = [];
    for (const path of paths) {
      const e = classify(root, realRoot, path, 'main');
      if (e.state !== 'file') {
        entries.push(e);
        continue;
      }
      let named: string | null;
      try {
        named = thread && rolloutName(thread).test(basename(path)) ? rolloutThread(path) : null;
      } catch (err) {
        entries.push({ state: 'error', path, role: 'main', why: `cannot read ${path}: ${code(err)}` });
        continue;
      }
      if (thread && named === thread) mine.push(e);
      else entries.push({ state: 'kept', path, role: 'main', why: `${path} is not the rollout of ${thread ?? 'a thread Callboard knows'}` });
    }
    if (mine.length > 1) return { root, entries: [{ state: 'error', path: root, role: 'main', why: `${mine.length} rollouts name ${thread}: ${mine.map((m) => m.path).join(', ')}; Callboard deletes neither` }] };
    entries.push(...mine);
    return { root, entries };
  }
  const named = all<{ path: string }>(db,
    "SELECT DISTINCT json_extract(payload, '$.transcript_path') AS path FROM hook_events WHERE launch_id = ? AND json_extract(payload, '$.transcript_path') IS NOT NULL ORDER BY path", l.id)
    .map((x) => x.path);
  for (const path of named) {
    if (!path.endsWith('.jsonl')) {
      entries.push({ state: 'kept', path, role: 'main', why: `${path} is not a .jsonl transcript` });
      continue;
    }
    const main = classify(root, realRoot, path, 'main');
    entries.push(main);
    if (main.state === 'kept' || main.state === 'error') continue;
    // <dir>/<session>/subagents/agent-<id>.jsonl, beside agent-<id>.meta.json.
    const subs = join(path.slice(0, -'.jsonl'.length), 'subagents');
    const placed = placeDir(root, realRoot, subs);
    if (!placed.ok) {
      if (placed.state !== 'missing') entries.push({ state: placed.state, path: subs, role: 'subagent', why: placed.why });
      continue;
    }
    let names: string[];
    try {
      names = readdirSync(subs).sort();
    } catch (e) {
      if (code(e) !== 'ENOENT') entries.push({ state: 'error', path: subs, role: 'subagent', why: `cannot read ${subs}: ${code(e)}` });
      continue;
    }
    for (const n of names.filter((x) => x.startsWith('agent-') && x.endsWith('.jsonl'))) {
      const sub = classify(root, realRoot, join(subs, n), 'subagent');
      entries.push(sub);
      if (sub.state !== 'file') continue;
      const meta = classify(root, realRoot, join(subs, `${n.slice(0, -'.jsonl'.length)}.meta.json`), 'sidecar');
      if (meta.state !== 'missing') entries.push(meta);
    }
  }
  return { root, entries };
}

// ---------------------------------------------------------------- reading to the end

/** Whether a file holds a newline after offset: a complete line no read has taken. */
function newlineAfter(path: string, offset: number, size: number): boolean {
  if (offset >= size) return false;
  const fd = openSync(path, 'r');
  try {
    const buf = Buffer.alloc(Math.min(1 << 20, size - offset));
    for (let pos = offset; pos < size;) {
      const n = readSync(fd, buf, 0, Math.min(buf.length, size - pos), pos);
      if (n <= 0) break;
      if (buf.subarray(0, n).includes(0x0a)) return true;
      pos += n;
    }
    return false;
  } finally {
    closeSync(fd);
  }
}

/**
 * Reads a transcript from its start to its end, as the usage reader does,
 * and returns the identity it read, or why it could not: a cursor kept from
 * before cannot tell a file rewritten in place from the one it read.
 */
function readFully(db: DB, l: LaunchRow, p: ParticipantRow, e: Extract<Entry, { state: 'file' }>, meta: string | null): { id: Identity } | { why: string } {
  const notRead = (detail: string) => ({ why: `usage not read to the end of ${e.path}: ${detail}` });
  let offset: number | null;
  try {
    // A subagent's meta file only as the inventory found it: a regular file, reached through real folders.
    offset = readOne(db, l, p, { path: e.path, main: e.role === 'main' }, { now: true, fromStart: true, meta: e.role === 'subagent' ? meta : undefined });
  } catch (err) {
    return notRead(code(err));
  }
  if (offset === null) return notRead('not there');
  let after: BigIntStats;
  try {
    after = lstatSync(e.path, { bigint: true });
  } catch (err) {
    return notRead(code(err));
  }
  const id = identityOf(after);
  if (!sameIdentity(id, e.id)) return notRead('it changed while it was read');
  let tail: boolean;
  try {
    tail = newlineAfter(e.path, offset, id.size);
  } catch (err) {
    return notRead(code(err));
  }
  if (!readToEnd(offset, id.size, tail)) return notRead(`read to ${offset} of ${id.size} bytes`);
  return { id };
}

// ---------------------------------------------------------------- collecting one launch

interface FileRecord extends Identity {
  path: string;
  role: LogRole;
  deleted: boolean;
}

type Outcome = { done: LaunchLogs } | { wait: string };

/** The transcript bytes a launch's collection reads: what the pass's budget is checked against before it starts. */
function toRead(inv: Inventory): number {
  return inv.entries.reduce((s, e) => s + (e.state === 'file' && e.role !== 'sidecar' ? e.id.size : 0), 0);
}

/** One launch, from the inventory the sweep took: read, checked again, then deleted, children first. */
function collectLaunch(c: Ctx, l: LaunchRow, p: ParticipantRow, task: TaskRow, dryRun: boolean, first: Inventory): Outcome {
  const db = c.db;
  const bad = first.entries.find((e) => e.state === 'error');
  if (bad) return { wait: (bad as { why: string }).why };
  const files = first.entries.filter((e): e is Extract<Entry, { state: 'file' }> => e.state === 'file');
  const verified = new Map<string, Identity>();
  for (const f of files) {
    if (f.role === 'sidecar') {
      verified.set(f.path, f.id);
      continue;
    }
    const sidecar = f.role === 'subagent' ? `${f.path.slice(0, -'.jsonl'.length)}.meta.json` : null;
    const meta = sidecar && files.some((x) => x.path === sidecar && x.role === 'sidecar') ? sidecar : null;
    const r = readFully(db, l, p, f, meta);
    if ('why' in r) return { wait: r.why };
    verified.set(f.path, r.id);
  }
  // Nothing may have changed since: the same paths, each as it was read.
  const second = inventory(db, l, p);
  const changed = second.entries.find((e) => e.state === 'error' || (e.state === 'file' && !(verified.has(e.path) && sameIdentity(verified.get(e.path)!, e.id))));
  if (changed || second.entries.filter((e) => e.state === 'file').length !== verified.size) {
    return { wait: `its logs changed during the sweep${changed ? ` (${changed.path})` : ''}` };
  }
  const kept = first.entries.filter((e): e is Extract<Entry, { state: 'kept' }> => e.state === 'kept').map((e) => ({ path: e.path, why: e.why }));
  const order = deletionOrder(files);
  const out: LaunchLogs = {
    launch: l.id, task: task.id, closedAt: task.closed_at!, participant: p.id, harness: p.harness,
    files: order.map((f) => ({ path: f.path, role: f.role, bytes: verified.get(f.path)!.size })), kept, bytes: 0,
  };
  out.bytes = out.files.reduce((s, f) => s + f.bytes, 0);
  if (dryRun) return { done: out };

  // An earlier attempt's deletions stay on record; what it listed and did not delete is this attempt's to find again.
  const prev = one<{ files: string; bytes: number }>(db, 'SELECT files, bytes FROM session_logs WHERE launch_id = ?', l.id);
  const before = prev ? (JSON.parse(prev.files) as FileRecord[]).filter((f) => f.deleted && !verified.has(f.path)) : [];
  const records: FileRecord[] = [...before, ...order.map((f) => ({ path: f.path, role: f.role, ...verified.get(f.path)!, deleted: false }))];
  const save = (collected: string | null, dirs: string[] = []) => run(db,
    `INSERT INTO session_logs (launch_id, task_id, started_at, collected_at, files, kept, dirs, bytes) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (launch_id) DO UPDATE SET started_at = excluded.started_at, collected_at = excluded.collected_at, files = excluded.files,
       kept = excluded.kept, dirs = excluded.dirs, bytes = excluded.bytes`,
    l.id, task.id, started, collected, JSON.stringify(records), JSON.stringify(kept), JSON.stringify(dirs), records.filter((f) => f.deleted).reduce((s, f) => s + f.size, 0));
  const started = now();
  save(null);
  const rootReal = (() => {
    try {
      return realpathSync(first.root);
    } catch {
      return null;
    }
  })();
  for (const r of records) {
    if (r.deleted) continue;
    // As it was read, where it was found: otherwise it is left, and the launch starts over at the next sweep.
    const now2 = classify(first.root, rootReal, r.path, r.role);
    if (now2.state !== 'file' || !sameIdentity(now2.id, r)) return { wait: `${r.path} changed before it could be deleted` };
    try {
      unlinkSync(r.path);
    } catch (e) {
      // The record stays unfinished, so the readers go on reading what is left; the next sweep starts the launch over.
      return { wait: `cannot delete ${r.path}: ${code(e)}` };
    }
    r.deleted = true;
    save(null);
    crashPoint('after-log-unlink');
  }
  // The folders the files leave empty, nearest first, up to the root and never it.
  const dirs: string[] = [];
  const tried = new Set<string>();
  for (const r of records) {
    for (const d of dirsUpTo(r.path, first.root, sep)) {
      if (tried.has(d)) continue;
      tried.add(d);
      if (!placeDir(first.root, rootReal, d).ok) break;
      try {
        rmdirSync(d);
        dirs.push(d);
      } catch (e) {
        if (code(e) !== 'ENOENT') break;
      }
    }
  }
  save(now(), dirs);
  const deleted = records.filter((f) => f.deleted);
  const total = deleted.reduce((s, f) => s + f.size, 0);
  out.files = deleted.map((f) => ({ path: f.path, role: f.role, bytes: f.size }));
  out.bytes = total;
  const days = Math.floor((nowMs() - Date.parse(task.closed_at!)) / DAY_MS);
  const what = deleted.length ? `${deleted.length} ${deleted.length === 1 ? 'file' : 'files'}, ${formatBytes(total)} deleted` : 'nothing left to delete';
  const keptText = kept.length ? `; ${kept.length} kept: ${kept.map((k) => k.why).join('; ')}` : '';
  logEvent(db, 'logs-collected', `L${l.id} (${p.id}, ${p.harness}): ${what} (task closed ${days}d ago)${keptText}`, { task: task.id, participant: p.id });
  return { done: out };
}

// ---------------------------------------------------------------- the sweep

/** The task's sessions.keep-days, as its workspace or you set it. */
function keepDaysOf(db: DB, t: TaskRow) {
  const v = prefsForTask(db, t).find((x) => x.key === 'sessions.keep-days')?.value ?? '30';
  return parseKeepDays(v);
}

const CANDIDATES = `
  SELECT l.*, t.id AS task FROM launches l
  JOIN participants p ON p.id = l.participant_id
  JOIN tasks t ON t.id = p.task_id
  JOIN initiatives i ON i.id = t.initiative_id
  WHERE t.closed_at IS NOT NULL
    AND i.lifecycle NOT IN ('advisor', 'writer')
    AND p.status <> 'external' AND p.harness <> 'agy'
    AND NOT EXISTS (SELECT 1 FROM session_logs s WHERE s.launch_id = l.id AND s.collected_at IS NOT NULL)
    AND (? IS NULL OR i.client IN (SELECT value FROM json_each(?)))
    AND l.id > ?
  ORDER BY l.id`;

/** A pass's budget: the most launches it tries, and the most transcript bytes it reads. */
export interface PassLimits {
  launches: number;
  bytes: number;
}

/**
 * One sweep: every launch of a closed task whose keep time is over, its
 * close finished and no session of it running, collected. A bounded pass
 * takes launches in ID order after `after`, and stops before a launch that
 * would take it past its limits, unless it has taken none yet: a launch
 * larger than the byte budget goes alone. `last` is the last launch it
 * reached, for the next pass to start after.
 */
export function sweepSessionLogs(c: Ctx, o: SweepOpts = {}): SweepReport {
  const db = c.db;
  const limits = o.limits ?? { launches: LAUNCHES_PER_PASS, bytes: BYTES_PER_PASS };
  const report: SweepReport = { collected: [], waiting: [], notYet: [], more: false, last: o.after ?? 0 };
  const clients = o.client == null ? null : JSON.stringify([o.client].flat());
  const rows = all<LaunchRow & { task: string }>(db, CANDIDATES, clients, clients, o.after ?? 0);
  if (!rows.length) return report;
  const live = new Set(c.adapter.sessions().keys());
  const tasks = new Map<string, { t: TaskRow; due: boolean; block: string | null }>();
  const judge = (id: string) => {
    let x = tasks.get(id);
    if (x) return x;
    const t = q.task(db, id)!;
    const at = logsDueAt(t.closed_at!, keepDaysOf(db, t));
    let block: string | null = null;
    // A close that started and has not finished may still be ending sessions. A task closed before a close's progress was recorded has neither time.
    if (t.close_started_at && (!t.close_finished_at || t.close_finished_at < t.close_started_at)) block = 'its close has not finished';
    const runs = all<{ id: string; status: string }>(db, "SELECT id, status FROM participants WHERE task_id = ? AND status NOT IN ('ended', 'failed', 'offline', 'planned', 'external')", id);
    if (!block && runs.length) block = `${runs[0]!.id} is ${runs[0]!.status}`;
    const refs = all<{ adapter_ref: string }>(db, 'SELECT l.adapter_ref FROM launches l JOIN participants p ON p.id = l.participant_id WHERE p.task_id = ?', id);
    const alive = refs.find((r) => live.has(r.adapter_ref));
    if (!block && alive) block = `its session ${alive.adapter_ref} still runs`;
    x = { t, due: at !== null && at <= nowMs(), block };
    tasks.set(id, x);
    if (at !== null && !x.due) report.notYet.push({ task: id, dueAt: new Date(at).toISOString() });
    return x;
  };
  let taken = 0;
  let read = 0;
  for (const l of rows) {
    const x = judge(l.task);
    const p = q.participant(db, l.participant_id)!;
    if (!x.due) {
      report.last = l.id;
      continue;
    }
    if (x.block) {
      report.waiting.push({ launch: l.id, task: l.task, participant: p.id, why: x.block });
      report.last = l.id;
      continue;
    }
    let inv: Inventory;
    try {
      inv = inventory(db, l, p);
    } catch (e) {
      report.waiting.push({ launch: l.id, task: l.task, participant: p.id, why: `its logs could not be listed: ${code(e)}` });
      report.last = l.id;
      continue;
    }
    const need = toRead(inv);
    if (!o.unbounded && taken > 0 && (taken >= limits.launches || read + need > limits.bytes)) {
      report.more = true;
      break;
    }
    taken++;
    read += need;
    report.last = l.id;
    let r: Outcome;
    try {
      r = collectLaunch(c, l, p, x.t, !!o.dryRun, inv);
    } catch (e) {
      // One launch's failure is its own: the sweep goes on with the rest.
      r = { wait: `its collection failed: ${(e as Error).message.split('\n')[0]}` };
    }
    if ('done' in r) report.collected.push(r.done);
    else report.waiting.push({ launch: l.id, task: l.task, participant: p.id, why: r.wait });
  }
  return report;
}

const SWEPT_AT = 'session_logs_swept_at';
/** While a sweep is under way: the last launch its passes reached. Each launch is tried once a sweep. */
const SWEEP_AFTER = 'session_logs_sweep_after';

/**
 * The watcher's step: a sweep starts when sweepDue says, then continues a
 * bounded pass at a time, each after the last launch the one before
 * reached, until it reaches the end; only then is it done, and what waited
 * is tried again in the next. The pass's report, or null when no sweep is
 * under way or due.
 */
export function sessionLogsStep(c: Ctx, limits?: PassLimits): SweepReport | null {
  const after = Number(getSetting(c.db, SWEEP_AFTER, '0')) || 0;
  if (!after && !sweepDue(getSetting(c.db, SWEPT_AT, '') || null, nowMs())) return null;
  const r = sweepSessionLogs(c, { after, limits });
  if (r.more) setSetting(c.db, SWEEP_AFTER, String(r.last));
  else {
    setSetting(c.db, SWEPT_AT, now());
    setSetting(c.db, SWEEP_AFTER, '0');
  }
  return r;
}

// ---------------------------------------------------------------- callboard gc

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** callboard gc's report: per task, each launch's files and their size; those with nothing to delete; what waits and why; what is not yet due. */
export function sweepText(r: SweepReport, dryRun: boolean): string {
  const out: string[] = [];
  const some = r.collected.filter((x) => x.files.length);
  const none = r.collected.filter((x) => !x.files.length);
  const files = some.reduce((s, x) => s + x.files.length, 0);
  const bytes = some.reduce((s, x) => s + x.bytes, 0);
  const byTask = (ls: LaunchLogs[]) => {
    const m = new Map<string, LaunchLogs[]>();
    for (const x of ls) m.set(x.task, [...(m.get(x.task) ?? []), x]);
    return m;
  };
  const kept = (x: LaunchLogs) => x.kept.map((k) => `    kept: ${k.why}`);
  if (!some.length) out.push(dryRun ? 'Nothing to delete.' : 'Nothing deleted.');
  else out.push(`${dryRun ? 'Would delete' : 'Deleted'} the logs of ${plural(some.length, 'session')} (${plural(files, 'file')}, ${formatBytes(bytes)}):`);
  for (const [task, ls] of byTask(some)) {
    const days = Math.floor((nowMs() - Date.parse(ls[0]!.closedAt)) / DAY_MS);
    out.push(`${task} (closed ${days}d ago): ${formatBytes(ls.reduce((s, x) => s + x.bytes, 0))}`);
    for (const x of ls) {
      out.push(`  L${x.launch} ${x.participant} (${x.harness}): ${plural(x.files.length, 'file')}, ${formatBytes(x.bytes)}`);
      for (const f of x.files) out.push(`    ${f.path}`);
      out.push(...kept(x));
    }
  }
  if (none.length) {
    out.push('', `Nothing to delete for ${plural(none.length, 'session')}, ${dryRun ? 'which a sweep records' : 'recorded'} so ${none.length === 1 ? 'it is' : 'they are'} not checked again:`);
    for (const x of none) out.push(`  L${x.launch} ${x.participant} (${x.harness})`, ...kept(x));
  }
  if (r.waiting.length) {
    out.push('', 'Waiting:');
    for (const w of r.waiting) out.push(`  L${w.launch} ${w.participant}: ${w.why}`);
  }
  if (r.notYet.length) {
    out.push('', 'Not yet due (sessions.keep-days):');
    for (const n of r.notYet) out.push(`  ${n.task}: from ${n.dueAt.slice(0, 16).replace('T', ' ')}Z`);
  }
  out.push('', 'The usage of a deleted log stays as Callboard read it: a later upgrade of the usage reader cannot read it again.');
  return out.join('\n');
}
