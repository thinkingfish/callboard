// Shared setup for end-to-end tests: an isolated Callboard home, a git repo
// with the bridge, fake-harness profiles, and a CLI runner. Everything a test
// creates lives in one temp directory, which its cleanup removes with the
// tmux sessions the test started, whether the test passed or failed.
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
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
  /** The test clock file every Callboard process of this test reads; null outside a run of npm test. */
  clock: string | null;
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
  // Callboard's clock, which the test advances instead of waiting (see
  // advance). Callboard reads it only for a home inside a run's cb-run-*
  // root, so outside npm test the variable is not set at all.
  delete env['CALLBOARD_TEST_CLOCK'];
  let clock: string | null = null;
  if (resolve(dir).split('/').some((part) => part.startsWith('cb-run-'))) {
    clock = join(dir, 'clock');
    writeFileSync(clock, '0');
    env['CALLBOARD_TEST_CLOCK'] = clock;
  }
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
    dir, env, home, repo, tag, cb, cbRaw, cbIn, cbAt, git, sessions, cleanup, memory, clock,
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

function clockFile(e: Env): string {
  if (!e.clock) throw new Error('this test advances Callboard\'s clock, which Callboard reads only in a run of npm test (test/run.ts); run it as: npm test -- <file>');
  return e.clock;
}

function offsetOf(e: Env): number {
  return Number(readFileSync(clockFile(e), 'utf8').trim()) || 0;
}

/**
 * Moves Callboard's clock forward by ms for every process of this test: the
 * CLI, the watcher, the console, and the hooks of the sessions it launched.
 * A wait on that clock (close-grace, the lock wait) ends at once.
 */
export function advance(e: Env, ms: number): void {
  const path = clockFile(e);
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, String(offsetOf(e) + ms));
  renameSync(tmp, path);
}

/** The time now on Callboard's clock in this test, in milliseconds. */
export function clockNow(e: Env): number {
  return Date.now() + (e.clock ? offsetOf(e) : 0);
}

/** Runs the CLI without blocking, so the test can act while the command waits. */
export function cbAsync(e: Env, ...args: string[]): Promise<{ status: number | null; out: string }> {
  const child = spawn(BIN, args, { cwd: e.repo, env: e.env });
  let out = '';
  child.stdout.on('data', (d) => (out += d));
  child.stderr.on('data', (d) => (out += d));
  return new Promise((r) => child.on('close', (status) => r({ status, out })));
}

/** Waits, without blocking the event loop, until pred holds. */
export async function until(pred: () => boolean, what: string, ms = 20000): Promise<void> {
  const end = Date.now() + ms;
  while (!pred()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 100));
  }
}

/** How many times a fake agent with <role>.ignore-exit has ignored /exit. */
export function exitsIgnored(profile: string, role: string): number {
  try {
    return readFileSync(join(profile, `${role}.exits-ignored`), 'utf8').split('\n').filter(Boolean).length;
  } catch {
    return 0;
  }
}

/**
 * Runs a CLI command (a close) that types /exit into a fake agent that
 * ignores it, then waits out close-grace. Once the agent has ignored that
 * /exit, advances Callboard's clock past graceS instead of waiting for it.
 * `meanwhile` runs after the /exit and before the advance.
 */
export async function closePastGrace(
  e: Env, ignoring: { profile: string; role: string; graceS: number }, args: string[], meanwhile?: () => void | Promise<void>,
): Promise<{ status: number | null; out: string }> {
  const before = exitsIgnored(ignoring.profile, ignoring.role);
  const running = cbAsync(e, ...args);
  await until(() => exitsIgnored(ignoring.profile, ignoring.role) > before, `/exit to reach the ${ignoring.role}`);
  await meanwhile?.();
  advance(e, (ignoring.graceS + 1) * 1000);
  return running;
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

export interface FakeGh {
  /** What gh pr view answers for PR #n from now on. */
  pr: (n: number, state: PrState) => void;
  /** Make every gh call fail with this message, or work again with null. */
  fail: (msg: string | null) => void;
  visibility: (v: 'PUBLIC' | 'PRIVATE' | 'INTERNAL') => void;
  calls: () => string[];
}

export interface PrState {
  state?: 'OPEN' | 'MERGED' | 'CLOSED';
  /** A commit, or @<ref> resolved in the test's repository when gh is called. */
  head: string;
  checks?: 'passing' | 'failing' | 'pending';
  /** With checks failing: they fail on this head only, as when a fix pushed after it passes. */
  failingOn?: string;
  mergeable?: 'MERGEABLE' | 'CONFLICTING' | 'UNKNOWN';
  review?: 'CHANGES_REQUESTED' | 'APPROVED';
  mergeCommit?: string;
}

/**
 * A fake gh first on Callboard's PATH, and an origin on github.com for the
 * test's repository, so Callboard treats it as a GitHub repository.
 */
export function fakeGh(e: Env, origin = 'https://github.com/acme/demo.git'): FakeGh {
  const dir = join(e.dir, 'gh');
  const bin = join(e.dir, 'gh-bin');
  mkdirSync(dir, { recursive: true });
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, 'gh'), `#!/bin/sh\nexec node ${JSON.stringify(join(ROOT, 'test', 'fake-gh.ts'))} "$@"\n`, { mode: 0o755 });
  writeFileSync(join(dir, 'calls.log'), '');
  e.env['PATH'] = `${bin}:${e.env['PATH'] ?? ''}`;
  e.env['FAKE_GH_DIR'] = dir;
  e.env['FAKE_GH_REPO'] = e.repo;
  e.git('remote', 'add', 'origin', origin);
  return {
    pr(n, s) {
      const failing = s.checks === 'failing';
      writeFileSync(join(dir, `pr-${n}.json`), JSON.stringify({
        state: s.state ?? 'OPEN',
        mergedAt: s.state === 'MERGED' ? '2026-11-29T12:00:00Z' : null,
        mergeCommit: s.mergeCommit ? { oid: s.mergeCommit } : null,
        headRefOid: s.head,
        mergeable: s.mergeable ?? 'MERGEABLE',
        reviewDecision: s.review ?? '',
        statusCheckRollup: [
          { __typename: 'CheckRun', name: 'lint', status: 'COMPLETED', conclusion: 'SUCCESS', detailsUrl: 'https://github.com/acme/demo/actions/runs/4241/job/1' },
          s.checks === 'pending'
            ? { __typename: 'CheckRun', name: 'test', status: 'IN_PROGRESS', conclusion: '', detailsUrl: 'https://github.com/acme/demo/actions/runs/4242/job/2' }
            : { __typename: 'CheckRun', name: 'test', status: 'COMPLETED', conclusion: failing ? 'FAILURE' : 'SUCCESS', detailsUrl: 'https://github.com/acme/demo/actions/runs/4242/job/2' },
        ],
        latestReviews: s.review ? [{ author: { login: 'maintainer' }, state: s.review, submittedAt: '2026-11-29T11:00:00Z' }] : [],
        ...(s.failingOn ? { _failingOn: s.failingOn } : {}),
        comments: [{ author: { login: 'dev' }, body: 'my own note', createdAt: '2026-11-29T10:00:00Z' }, { author: { login: 'ci-bot[bot]' }, body: 'coverage', createdAt: '2026-11-29T10:30:00Z' }],
      }));
    },
    fail(msg) {
      if (msg === null) rmSync(join(dir, 'fail'), { force: true });
      else writeFileSync(join(dir, 'fail'), `${msg}\n`);
    },
    visibility(v) {
      writeFileSync(join(dir, 'visibility'), v);
    },
    calls: () => readFileSync(join(dir, 'calls.log'), 'utf8').split('\n').filter(Boolean),
  };
}
