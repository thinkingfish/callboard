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
// the test's own sessions (ownSharedSessions), by id.
//
// Two test homes can draw the same tag too, in one run or in two at once.
// They would then share one server and the same session names: the later
// home's launches fail with `duplicate session`, and either one's cleanup
// ends the other's sessions. So a home claims its tag when it is made, by
// creating a file no other home can create while it exists (claimTag), and
// lets go of it only after its server is gone (releaseTag).
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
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

/** The default tmux server's socket, which tmux picks without -L or -S: $TMUX's inside tmux, else <TMUX_TMPDIR>/tmux-<uid>/default. */
export function defaultSocket(): string {
  return process.env['TMUX']?.split(',')[0] || serverSocket('default');
}

/**
 * A tmux session: the pid of the server it runs on, its id ($3), which that
 * server never gives another session, its name, and the directory it works in.
 */
export interface Session {
  server: string;
  id: string;
  name: string;
  path: string;
}

/** The sessions on the tmux server at a socket; none when no server runs there. */
export function sessionsOn(socket: string): Session[] {
  const out = spawnSync('tmux', ['-S', socket, 'list-sessions', '-F', '#{pid}\t#{session_id}\t#{session_name}\t#{session_path}'], { encoding: 'utf8' }).stdout ?? '';
  return out.split('\n').filter(Boolean).map((l) => {
    const [server = '', id = '', name = '', path = ''] = l.split('\t');
    return { server, id, name, path };
  });
}

/** The sessions on the default tmux server. */
export function defaultSessions(): Session[] {
  return sessionsOn(defaultSocket());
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

/**
 * Where test homes claim their tags: beside tmux's directory of sockets, so
 * the homes that would share a server (they use the same TMUX_TMPDIR) share
 * one directory of claims, whichever run made them.
 */
export function claimsDir(): string {
  return join(process.env['TMUX_TMPDIR'] || '/tmp', `callboard-test-tags-${process.getuid?.() ?? 0}`);
}

/** The file that claims a tag (cb1a2b-) for one test home. */
export function claimFile(tag: string): string {
  return join(claimsDir(), testServer(tag));
}

/**
 * The test directory that holds a tag's claim: null when none does, '' when
 * a claim is being made and does not name its directory yet.
 */
export function claimHolder(tag: string): string | null {
  try {
    return readFileSync(claimFile(tag), 'utf8').trim();
  } catch {
    return null;
  }
}

/**
 * Claims a tag for a test directory: true when it now holds it, false when
 * another directory does. The claim is a file created only if it does not
 * exist yet, so of any number of homes, in any processes, that try the same
 * tag at once, exactly one holds it.
 */
export function claimTag(tag: string, dir: string): boolean {
  mkdirSync(claimsDir(), { recursive: true, mode: 0o700 });
  try {
    writeFileSync(claimFile(tag), `${resolve(dir)}\n`, { flag: 'wx' });
    return true;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'EEXIST') return false;
    throw e;
  }
}

/**
 * Lets go of a tag's claim, when the directory holding it is `within` or
 * inside it (a test's directory, or its run's root): never another home's.
 * Only a home's cleanup and its run's sweep remove its claim, and the sweep
 * runs once the run's tests have ended, so the holder read here is the
 * holder removed.
 */
export function releaseTag(tag: string, within: string): void {
  const holder = claimHolder(tag);
  if (holder && inside(holder, within)) rmSync(claimFile(tag), { force: true });
}

/**
 * Whether a tag a run's tests used is still the run's: no home claims it,
 * or one of the run's own does. Once a test lets go of its tag, another
 * run's home may claim it, and that home's server is not this run's to end.
 */
export function runHolds(tag: string, root: string): boolean {
  const holder = claimHolder(tag);
  return holder === null || (holder !== '' && inside(holder, root));
}

function inside(path: string, dir: string): boolean {
  const p = resolve(path);
  const d = resolve(dir);
  return p === d || p.startsWith(d + sep);
}

/**
 * A shared-server test's own sessions on the server at a socket: named with
 * its tag and working inside `where` (the test's directory, or its run's
 * root), where no real session works. A session's name is no proof: a real
 * home with the same tag names its sessions the same way. None when the tag
 * is a real home's.
 */
export function ownSharedSessions(socket: string, tag: string, where: string): Session[] {
  if (realHomeTags().has(tag)) return [];
  return sessionsOn(socket).filter(({ name, path }) => name.startsWith(tag) && inside(path, where));
}

/**
 * Kills sessions as they were listed, and no other. A session's id is unique
 * only within one server: when the last session goes, the server exits, and
 * the next session on that socket starts a new server that numbers its
 * sessions from $0 again. So each kill is one tmux command, which the server
 * runs on the live target, and kills it only while that server's pid and
 * the session's name are the listed ones. A session started under the same
 * name since, on the same server or a new one, is not killed.
 */
export function killSessions(socket: string, sessions: Session[]): void {
  for (const { server, id, name } of sessions) {
    // Only names a format can quote as they are: Callboard's are letters, digits, '-', '_' and '.'.
    if (!/^[0-9]+$/.test(server) || !/^\$[0-9]+$/.test(id) || !/^[A-Za-z0-9_.-]+$/.test(name)) continue;
    const same = `#{&&:#{==:#{pid},${server}},#{==:#{session_name},${name}}}`;
    spawnSync('tmux', ['-S', socket, 'if-shell', '-F', '-t', id, same, `kill-session -t '${id}'`], { stdio: 'ignore' });
  }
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
 * tags.txt), but not one whose tag a home outside the run has claimed
 * since (runHolds), and, for the homes that ran on a default server (its
 * shared.txt: the tag and that server's socket), their sessions there that
 * work inside the run's root; then lets go of the claims its homes still
 * hold and removes the root. A run that shared no home never touches a
 * default server.
 */
export function sweepRun(root: string): void {
  const tags = new Set(lines(join(root, 'tags.txt')));
  for (const t of tags) if (runHolds(t, root)) killServer(testServer(t));
  for (const l of lines(join(root, 'shared.txt'))) {
    const [tag = '', socket = ''] = l.split('\t');
    if (tags.has(tag) && socket) killSessions(socket, ownSharedSessions(socket, tag, root));
  }
  for (const t of tags) releaseTag(t, root);
  rmSync(root, { recursive: true, force: true });
}
