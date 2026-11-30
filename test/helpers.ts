// Shared setup for end-to-end tests: an isolated Callboard home, a git repo
// with the bridge, fake-harness profiles, and a CLI runner. Everything a test
// creates lives in one temp directory, which its cleanup removes with the
// tmux sessions the test started, whether the test passed or failed.
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

export const ROOT = resolve(import.meta.dirname, '..');

/**
 * The identity of a session Callboard launched (an agent running these
 * tests). Code under test that runs in the test process reads it too, and an
 * agent's views are scoped to its own client, so it goes: the suite behaves
 * the same from an agent session as from the developer's shell.
 */
export const IDENTITY = ['CALLBOARD_PARTICIPANT', 'CALLBOARD_TASK', 'CALLBOARD_LAUNCH'] as const;
for (const k of IDENTITY) delete process.env[k];
const BIN = join(ROOT, 'bin', 'callboard');

export interface Env {
  dir: string;
  /** The environment Callboard runs with in this test. */
  env: NodeJS.ProcessEnv;
  home: string;
  repo: string;
  tag: string;
  cb: (...args: string[]) => string;
  cbRaw: (env: Record<string, string>, ...args: string[]) => { status: number | null; out: string };
  cbIn: (input: string | undefined, env: Record<string, string>, ...args: string[]) => { status: number | null; out: string };
  cbAt: (cwd: string, ...args: string[]) => { status: number | null; out: string };
  profile: (name: string, scripts?: { author?: unknown[]; reviewer?: unknown[]; worker?: unknown[] }) => string;
  git: (...args: string[]) => string;
  tickUntil: (pred: () => boolean, ms?: number) => void;
  sessions: () => string[];
  cleanup: () => void;
  /** Rewrites the fake /proc files Callboard reads memory from (sizes in GiB, pressure in percent). */
  memory: (m: { available: number; total?: number; swapTotal?: number; swapFree?: number; pressure?: number }) => void;
}

/** A /proc/meminfo with the fields Callboard reads, sizes in GiB. */
export function meminfo(m: { available: number; total?: number; swapTotal?: number; swapFree?: number }): string {
  const kb = (g: number) => `${Math.round(g * 1024 * 1024)} kB`;
  return [
    `MemTotal:       ${kb(m.total ?? 32)}`, `MemFree:        ${kb(1)}`, `MemAvailable:   ${kb(m.available)}`,
    `SwapTotal:      ${kb(m.swapTotal ?? 4)}`, `SwapFree:       ${kb(m.swapFree ?? m.swapTotal ?? 4)}`, '',
  ].join('\n');
}

export function pressureFile(some: number): string {
  return `some avg10=${some.toFixed(2)} avg60=0.00 avg300=0.00 total=1\nfull avg10=0.00 avg60=0.00 avg300=0.00 total=0\n`;
}

export function sleep(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/** Where tests put their temp files: CALLBOARD_TEST_TMP when set (test/run.ts sets it per run), else the system temp directory. */
export function testRoot(): string {
  return process.env['CALLBOARD_TEST_TMP'] || tmpdir();
}

/** The part of a test context the helpers use: node:test's TestContext has it. */
export interface Cleanup {
  after: (fn: () => void) => void;
}

/** Cleanups not yet run, so a process that exits early still runs them. */
const pending = new Set<() => void>();
let hooked = false;
function track(fn: () => void): () => void {
  let done = false;
  const once = () => {
    if (done) return;
    done = true;
    pending.delete(once);
    try {
      fn();
    } catch {
      /* best effort: the exit hook and the run's leftover check catch the rest */
    }
  };
  pending.add(once);
  if (!hooked) {
    hooked = true;
    process.once('exit', () => [...pending].forEach((f) => f()));
    for (const sig of ['SIGINT', 'SIGTERM'] as const) {
      process.once(sig, () => {
        [...pending].forEach((f) => f());
        process.exit(130);
      });
    }
  }
  return once;
}

/**
 * A temp directory under the test root, removed when the test ends (pass or
 * fail) and, failing that, when the process exits.
 */
export function tempDir(t: Cleanup, prefix = 'cb-test-'): string {
  const dir = mkdtempSync(join(testRoot(), prefix));
  const clean = track(() => rmSync(dir, { recursive: true, force: true }));
  t.after(clean);
  return dir;
}

/** Records a Callboard home's session-name tag for the run's leftover check (test/leftovers.check.ts). */
function recordTag(tag: string): void {
  const run = process.env['CALLBOARD_TEST_TMP'];
  if (!run) return;
  try {
    appendFileSync(join(run, 'tags.txt'), `${tag}\n`);
  } catch {
    /* not a run made by test/run.ts */
  }
}

export function setup(t: Cleanup): Env {
  const dir = mkdtempSync(join(testRoot(), 'cb-e2e-'));
  const home = join(dir, 'home');
  const repo = join(dir, 'repo');
  mkdirSync(repo);
  // Sessions and Callboard keep their temp files here too, so the cleanup takes them.
  mkdirSync(join(dir, 'tmp'));
  const git = (...a: string[]) => execFileSync('git', a, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 't@example.invalid');
  git('config', 'user.name', 'T');
  writeFileSync(join(repo, 'spec.md'), 'milestone spec\n');
  git('add', '.');
  git('commit', '-qm', 'init');
  execFileSync('bash', [join(ROOT, 'bridge', 'install.sh')], { cwd: repo, stdio: 'pipe' });
  // Memory as Callboard sees it comes from files the test controls, so no
  // test depends on, or waits for, the machine's real memory.
  const proc = { meminfo: join(dir, 'proc-meminfo'), pressure: join(dir, 'proc-pressure'), mounts: join(dir, 'proc-mounts') };
  const memory: Env['memory'] = (m) => {
    writeFileSync(proc.meminfo, meminfo(m));
    writeFileSync(proc.pressure, pressureFile(m.pressure ?? 0));
  };
  memory({ available: 64, total: 96 });
  writeFileSync(proc.mounts, '');
  const env: NodeJS.ProcessEnv = {
    ...process.env, CALLBOARD_HOME: home, TMPDIR: join(dir, 'tmp'),
    CALLBOARD_MEMINFO: proc.meminfo, CALLBOARD_PRESSURE: proc.pressure, CALLBOARD_MOUNTS: proc.mounts,
  };
  // Callboard under test sweeps its own temp directory, not the whole run's.
  delete env['CALLBOARD_TEST_TMP'];
  // A session Callboard launched (an author running these tests) exports its
  // own identity; the sessions under test must not inherit it.
  for (const k of ['CALLBOARD_CRASH_AT', 'CALLBOARD_CRASH_ROLE', ...IDENTITY]) delete env[k];
  const cbRaw = (extra: Record<string, string>, ...args: string[]) => cbIn(undefined, extra, ...args);
  // Run from the primary checkout, as the developer would, unless told
  // otherwise; a signal resolves its revision in the directory it is run from.
  const run = (cwd: string, input: string | undefined, extra: Record<string, string>, args: string[]) => {
    const r = spawnSync(BIN, args, { cwd, env: { ...env, ...extra }, encoding: 'utf8', input: input ?? '' });
    return { status: r.status, out: (r.stdout ?? '') + (r.stderr ?? '') };
  };
  const cbIn = (input: string | undefined, extra: Record<string, string>, ...args: string[]) => run(repo, input, extra, args);
  const cbAt = (cwd: string, ...args: string[]) => run(cwd, undefined, {}, args);
  const cb = (...args: string[]) => {
    const r = cbRaw({}, ...args);
    if (r.status !== 0) throw new Error(`callboard ${args.join(' ')} exited ${r.status}: ${r.out}`);
    return r.out;
  };
  const tag = `cb${createHash('sha256').update(resolve(home)).digest('hex').slice(0, 4)}-`;
  recordTag(tag);
  const sessions = () => {
    const r = spawnSync('tmux', ['list-sessions', '-F', '#{session_name}'], { encoding: 'utf8' });
    return (r.stdout ?? '').split('\n').filter((s) => s.startsWith(tag));
  };
  const killSessions = () => {
    for (const s of sessions()) spawnSync('tmux', ['kill-session', '-t', `=${s}`]);
  };
  const cleanup = track(() => {
    killSessions();
    rmSync(dir, { recursive: true, force: true });
    // A session started while the directory was going: end it too.
    killSessions();
  });
  t.after(cleanup);
  return {
    dir, env, home, repo, tag, cb, cbRaw, cbIn, cbAt, git, sessions, cleanup, memory,
    profile(name, scripts = {}) {
      const p = join(dir, `profile-${name}`);
      mkdirSync(p, { recursive: true });
      if (scripts.author) writeFileSync(join(p, 'author.script.json'), JSON.stringify(scripts.author));
      if (scripts.reviewer) writeFileSync(join(p, 'reviewer.script.json'), JSON.stringify(scripts.reviewer));
      if (scripts.worker) writeFileSync(join(p, 'worker.script.json'), JSON.stringify(scripts.worker));
      return p;
    },
    tickUntil(pred, ms = 30000) {
      const end = Date.now() + ms;
      for (;;) {
        cb('tick');
        if (pred()) return;
        if (Date.now() > end) throw new Error(`condition not met within ${ms}ms\n${cb('status')}\n${cb('attention')}`);
        sleep(500);
      }
    },
  };
}

/** Standard scripts: author drafts and submits, fixes findings; reviewer finds, then converges. */
export const AUTHOR_STD = [
  { match: 'You are the author', do: [{ commit: { file: 'draft.md', text: 'draft v1\n', message: 'draft' } }, { submit: { inputs: ['spec.md'], note: 'first draft' } }] },
  { match: 'with verdict findings', do: [{ commit: { file: 'draft.md', text: 'draft v2\n', message: 'fix finding 1' } }, { note: { role: 'author', body: '1. fixed\n2. disputed: the spec allows it' } }] },
];
export const REVIEWER_STD = [
  { match: 'Review request', do: [{ checkout: '' }, { note: { role: 'reviewer', verdict: 'findings', body: 'Findings\n1. draft.md:1 wrong\n2. draft.md:1 also wrong' } }] },
  { match: 'answered in round', do: [{ checkout: '' }, { note: { role: 'reviewer', verdict: 'converged', body: 'Finding 1 resolved; dispute of 2 accepted. Nothing actionable.' } }] },
];

export function basicInitiative(e: Env, opts: { id?: string; profileDir: string; client?: string; brief?: string }): string {
  const id = opts.id ?? 'demo';
  const client = opts.client ?? 'acme';
  e.cb('client', 'set', client, '--fake', opts.profileDir);
  e.cb('initiative', 'add', id, '--client', client, '--name', `Initiative ${id}`, '--goal', `Goal of ${id}`, '--repo', e.repo);
  e.cb('task', 'add', id, '--repo', e.repo, '--branch', `feat/${id}`, '--title', `Task of ${id}`, '--brief', opts.brief ?? 'Write the draft.');
  e.cb('template', 'set', 'fakepair', '--author', 'fake', '--reviewer', 'fake');
  return `${id}.1`;
}

export function rows<T>(e: Env, sql: string, ...params: (string | number)[]): T[] {
  const db = new DatabaseSync(join(e.home, 'callboard.db'), { readOnly: true });
  try {
    return db.prepare(sql).all(...params) as unknown as T[];
  } finally {
    db.close();
  }
}

/** The visible text of a tmux session, without colours. */
export function screen(ref: string): string {
  return spawnSync('tmux', ['capture-pane', '-p', '-t', `=${ref}:`], { encoding: 'utf8' }).stdout ?? '';
}

export function waitForScreen(ref: string, pred: (s: string) => boolean, ms = 20000): string {
  const end = Date.now() + ms;
  for (;;) {
    const s = screen(ref);
    if (pred(s)) return s;
    if (Date.now() > end) throw new Error(`screen of ${ref} did not match within ${ms}ms:\n${s}`);
    sleep(200);
  }
}

/** The developer typing a prompt into a session: keystrokes, not a paste. */
export function typeInto(ref: string, text: string): void {
  execFileSync('tmux', ['send-keys', '-t', `=${ref}:`, '-l', text]);
  sleep(200);
  execFileSync('tmux', ['send-keys', '-t', `=${ref}:`, 'Enter']);
}
