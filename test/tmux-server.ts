// The tmux server of a test environment, and what a test run may kill.
// Each Callboard home a test makes runs its sessions on a server of its own
// (tmux -L cb-test-<tag>), so nothing a test does reaches the developer's
// sessions, and tests do not queue behind each other's tmux commands.
// test/helpers.ts starts and kills them; test/run.ts and
// test/leftovers.check.ts sweep and check them.
//
// A home's tag has only 65,536 values, and a run makes over a hundred homes,
// so a test home's tag sometimes equals a real home's. Twice a cleanup that
// killed every default-server session starting with a test's tag ended every
// real session on the machine. So a test home never takes a tag in use (see
// takenTags), cleanup touches the default server only for a home that ran
// its sessions there (CALLBOARD_TEST_SHARED_TMUX=1), and there it kills only
// sessions it can name as the test's own (ownSharedSessions).
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { defaultHome } from '../src/paths.ts';

/** The tmux server (-L) of the test environment whose sessions are named with this tag (cb1a2b-). */
export function testServer(tag: string): string {
  return `cb-test-${tag.replace(/-$/, '')}`;
}

/** The socket file of a tmux server named with -L. */
export function serverSocket(server: string): string {
  return join(process.env['TMUX_TMPDIR'] || '/tmp', `tmux-${process.getuid?.() ?? 0}`, server);
}

/** Whether a tmux server named with -L is running. */
export function serverRunning(server: string): boolean {
  return spawnSync('tmux', ['-L', server, 'list-sessions'], { stdio: 'ignore' }).status === 0;
}

/** Kills a test's tmux server, with every session on it, and removes its socket file, which tmux leaves behind. */
export function killServer(server: string): void {
  spawnSync('tmux', ['-L', server, 'kill-server'], { stdio: 'ignore' });
  rmSync(serverSocket(server), { force: true });
}

/** A Callboard home's session-name tag, as homeTagOf in src/gate.ts makes it (test/cleanup.test.ts checks they agree). */
export function tagOf(home: string): string {
  return `cb${createHash('sha256').update(resolve(home)).digest('hex').slice(0, 4)}-`;
}

/** The developer's CALLBOARD_HOME as this process started with it, before any test sets its own. */
const startedHome = process.env['CALLBOARD_HOME'];

/** The tags of the real Callboard homes this process knows: the developer's CALLBOARD_HOME and the default home. */
export function realHomeTags(): Set<string> {
  return new Set([defaultHome(), ...(startedHome ? [startedHome] : [])].map(tagOf));
}

/** The sessions on the default tmux server (the one tmux picks without -L), with the directory each works in. */
export function defaultSessions(): { name: string; path: string }[] {
  const out = spawnSync('tmux', ['list-sessions', '-F', '#{session_name}\t#{session_path}'], { encoding: 'utf8' }).stdout ?? '';
  return out.split('\n').filter(Boolean).map((l) => {
    const [name = '', path = ''] = l.split('\t');
    return { name, path };
  });
}

/**
 * The tags a new test home must not take: the real homes' tags and the tag
 * of every Callboard-named session on the default server now.
 */
export function takenTags(): Set<string> {
  const taken = realHomeTags();
  for (const { name } of defaultSessions()) {
    const m = /^cb[0-9a-f]{4}-/.exec(name);
    if (m) taken.add(m[0]);
  }
  return taken;
}

/** Whether a test home may take this tag: no real home has it, and no other test's server is named for it. */
export function tagFree(tag: string, taken: Set<string>): boolean {
  return !taken.has(tag) && !existsSync(serverSocket(testServer(tag)));
}

function inside(path: string, dir: string): boolean {
  const p = resolve(path);
  const d = resolve(dir);
  return p === d || p.startsWith(d + sep);
}

/** The session names a home's database launched, while the home is there to read. */
function launchedBy(home: string): Set<string> {
  const db = join(home, 'callboard.db');
  if (!existsSync(db)) return new Set();
  try {
    const conn = new DatabaseSync(db, { readOnly: true });
    try {
      const rows = conn.prepare('SELECT adapter_ref FROM launches WHERE adapter_ref IS NOT NULL').all() as { adapter_ref: string }[];
      return new Set(rows.map((r) => r.adapter_ref));
    } finally {
      conn.close();
    }
  } catch {
    return new Set();
  }
}

/**
 * The sessions on the default server that are a shared-server test's own:
 * named with its tag, and either launched by its home's database or working
 * inside its directory. None when the tag is a real home's: a real
 * session's name can equal a test's launch name exactly.
 */
export function ownSharedSessions(tag: string, dir: string, home: string): string[] {
  if (realHomeTags().has(tag)) return [];
  const launched = launchedBy(home);
  return defaultSessions()
    .filter(({ name, path }) => name.startsWith(tag) && (launched.has(name) || inside(path, dir)))
    .map(({ name }) => name);
}

/** Kills sessions on the default server by exact name. */
export function killDefaultSessions(names: string[]): void {
  for (const n of names) spawnSync('tmux', ['kill-session', '-t', `=${n}`], { stdio: 'ignore' });
}

function lines(path: string): string[] {
  try {
    return readFileSync(path, 'utf8').split('\n').filter(Boolean);
  } catch {
    return [];
  }
}

/**
 * Kills the tmux servers of the Callboard homes a run's tests made (its
 * tags.txt), and, for the homes that ran on the default server (its
 * shared.txt), those homes' own sessions there; then removes the run's root.
 * A run that shared no home never touches the default server.
 */
export function sweepRun(root: string): void {
  const tags = new Set(lines(join(root, 'tags.txt')));
  for (const t of tags) killServer(testServer(t));
  for (const l of lines(join(root, 'shared.txt'))) {
    const [tag = '', dir = ''] = l.split('\t');
    if (tags.has(tag) && dir) killDefaultSessions(ownSharedSessions(tag, dir, join(dir, 'home')));
  }
  rmSync(root, { recursive: true, force: true });
}
