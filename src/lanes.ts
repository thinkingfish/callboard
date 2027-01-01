// Namespaced lanes (see "Namespaced lanes" in docs/design-m1.md): each
// workspace's sessions run in a bubblewrap lane that binds only that workspace's
// repositories, worktrees, profiles, and spool, plus the system, the tools,
// and the developer's shared paths. This module gathers a workspace's binds
// from the database and the filesystem; src/core/lanes.ts turns them into
// the bwrap command.
import { spawnSync } from './spawn.ts';
import { accessSync, chmodSync, constants, existsSync, lstatSync, mkdirSync, readFileSync, readlinkSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, relative, resolve } from 'node:path';
import type { DB } from './db.ts';
import type { LaunchCommand } from './adapters/types.ts';
import { TMUX_SERVER_ENV } from './adapters/tmux.ts';
import { AGY_HOOKS_AT, agyProfile, type HarnessName } from './adapters/harness.ts';
import { all, q } from './store.ts';
import { prefsFor } from './prefs.ts';
import { CHECKS_DIR } from './check.ts';
import { valueOf } from './core/prefs.ts';
import { callboardBin, callboardHome, expandHome } from './paths.ts';
import { copiesOn, fillLaneCopies, laneCopiesDir, ownDir as copiesDir, testCodeDir } from './copies.ts';
import { insideTestRoot, testClock } from './clock.ts';
import {
  type Bind, type BindMode, type BindSource, busAddresses, bwrapArgs, bwrapOptions, credentialsNote, KEYRING_SOCKET, type KeyringProxy, LANE_ARGS_FILE, LANE_ENV, laneArgsText, laneArgv, laneDirName, laneRefusal,
  normalizeBinds, parseLaneEnv, parseLanePaths, SCRATCH_DIRS, within,
} from './core/lanes.ts';

export { LANE_ENV } from './core/lanes.ts';

/** Where a workspace's lane keeps what it writes outside its repositories: the spool, the status line's figures, and toolchain caches. */
export function laneSpoolDir(client: string, home = callboardHome()): string {
  return join(home, 'spool', laneDirName(client));
}

export function laneStatusDir(client: string, home = callboardHome()): string {
  return join(home, 'status', laneDirName(client));
}

export function laneCacheDir(client: string, home = callboardHome()): string {
  return join(home, 'lanes', laneDirName(client), 'cache');
}

/** True when the workspace's sessions start in a lane. */
export function laneOn(db: DB, client: string): boolean {
  return valueOf(prefsFor(db, { client }), 'lanes.enabled') === 'on';
}

/** Whether a session on this harness starts in a lane: agy always does, as its permission checks are off; the others when the workspace's lane is on. */
export function harnessLaned(db: DB, client: string, harness: HarnessName): boolean {
  return harness === 'agy' || laneOn(db, client);
}

// ---------------------------------------------------------------- scratch

/**
 * The directory under which each laned session gets its scratch: its /tmp
 * and its home directory, on disk, so what a session writes there is disk
 * Callboard can see and remove, not memory a tmpfs holds unseen.
 * /var/tmp, not /tmp, which is itself a tmpfs on some distributions.
 */
export function scratchRoot(db: DB): string {
  const named = valueOf(prefsFor(db, {}), 'lanes.scratch');
  return named ? resolve(expandHome(named)) : join('/var/tmp', `callboard-${process.getuid?.() ?? 0}`);
}

/** Where the lanes' scratch lies, by workspace and session, under the root as it really is. */
export function scratchLanesDir(root: string): string {
  return join(realPath(root), 'lanes');
}

/** A session's scratch directory: <root>/lanes/<workspace>/<session>, where the session is its tmux session's name. */
export function scratchDir(db: DB, client: string, session: string): string {
  return join(scratchLanesDir(scratchRoot(db)), laneDirName(client), session);
}

/**
 * Checks that a directory of the scratch is the developer's own: a
 * directory, not a link, that no other user owns. Under /var/tmp, which
 * every user writes, another user could have made it first, to read a
 * lane's files or to point Callboard's removal elsewhere. Callboard's own
 * directories are made, or put back, at mode 0700.
 */
function ownDir(p: string, o: { make: boolean; private: boolean }): void {
  if (o.make) mkdirSync(p, { recursive: true, mode: 0o700 });
  const st = lstatSync(p);
  if (st.isSymbolicLink() || !st.isDirectory()) throw new Error(`${p} is ${st.isSymbolicLink() ? 'a symbolic link' : 'not a directory'}, so a lane's scratch cannot go under it; remove it, or name another directory: callboard pref set lanes.scratch <dir>`);
  const uid = process.getuid?.();
  if (uid !== undefined && st.uid !== uid) throw new Error(`${p} belongs to another user (uid ${st.uid}), so a lane's scratch cannot go under it; remove it, or name another directory: callboard pref set lanes.scratch <dir>`);
  if (o.private && (st.mode & 0o077) !== 0) chmodSync(p, 0o700);
}

/** Why no session of the workspace can have scratch under the root now, or null; makes the root and the workspace's directory. */
export function scratchProblem(db: DB, client: string): string | null {
  const root = scratchRoot(db);
  try {
    // The default root is Callboard's own, so private; a root the developer named keeps its mode, and lanes/ under it is private.
    ownDir(root, { make: true, private: !valueOf(prefsFor(db, {}), 'lanes.scratch') });
    const lanes = scratchLanesDir(root);
    ownDir(lanes, { make: true, private: true });
    ownDir(join(lanes, laneDirName(client)), { make: true, private: true });
  } catch (e) {
    return `lane scratch: ${(e as Error).message.split('\n')[0]}`;
  }
  return scratchExposure(db, root);
}

/**
 * Makes a session's scratch, empty, mode 0700: its directory, in it the
 * lane's /tmp and home, and the arguments file bwrap reads its options from
 * (mode 0600: it holds the lane's variables, lanes.env's among them).
 */
export function makeScratch(lane: LaneCommand): void {
  const dir = dirname(lane.argsFile);
  ownDir(dirname(dir), { make: false, private: true });
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { mode: 0o700 });
  for (const d of Object.values(SCRATCH_DIRS)) mkdirSync(join(dir, d), { mode: 0o700 });
  writeFileSync(lane.argsFile, lane.argsText, { mode: 0o600, flag: 'wx' });
  if (lane.provided) {
    for (const [name, text] of Object.entries(lane.provided.files)) {
      const f = join(lane.provided.dir, name);
      if (!within(f, lane.provided.dir)) throw new Error(`a file the lane provides, ${name}, lies outside its directory`);
      mkdirSync(dirname(f), { recursive: true, mode: 0o700 });
      writeFileSync(f, text, { mode: 0o600, flag: 'wx' });
    }
  }
}

/** The directory of a session's scratch that holds what its lane provides (LaunchCommand.provides). */
export const PROVIDED_DIR = 'provided';

/**
 * True when the path has the shape of a session's scratch under some root
 * (<root>/lanes/<workspace dir>/<session>), the session's name being given:
 * the only paths Callboard removes as scratch, so a wrong record removes
 * nothing else.
 */
export function isScratchPath(path: string, client: string, session: string): boolean {
  return basename(path) === session && basename(dirname(path)) === laneDirName(client) && basename(dirname(dirname(path))) === 'lanes';
}

/** Removes a session's scratch; false when it was not there. */
export function removeScratch(dir: string): boolean {
  if (!existsSync(dir)) return false;
  rmSync(dir, { recursive: true, force: true });
  return true;
}

/**
 * Why a scratch root would let a lane see another session's scratch, or
 * null: it may not be or lie inside what lanes bind (the system and tool
 * directories, the shared paths, a workspace's repositories, worktrees,
 * profiles, or own paths), nor be or hold the home directory or
 * Callboard's home.
 */
export function scratchExposure(db: DB, rootGiven: string): string | null {
  const given = resolve(expandHome(rootGiven));
  const real = realPath(given);
  for (const p of [given, real]) if (isSystem(p)) return `lanes.scratch: ${p} lies in a system directory every lane sees`;
  const forbidden = forbiddenFor(db, null);
  for (const c of all<{ name: string }>(db, 'SELECT name FROM clients ORDER BY name')) {
    for (const w of workspacePaths(db, c.name).worktrees) forbidden.push({ path: w, what: `workspace ${c.name}'s worktree` });
    for (const p of parseLanePaths(valueOf(prefsFor(db, { client: c.name }), 'lanes.paths') ?? '')) forbidden.push({ path: realPath(resolve(expandHome(p.path))), what: `a path workspace ${c.name}'s lane sees (lanes.paths)` });
  }
  for (const p of parseLanePaths(valueOf(prefsFor(db, {}), 'lanes.shared') ?? '')) forbidden.push({ path: realPath(resolve(expandHome(p.path))), what: 'a path every lane sees (lanes.shared)' });
  const home = homedir();
  for (const t of ['.local/bin', '.cargo/bin', '.config/git']) forbidden.push({ path: join(home, t), what: 'a tool directory every lane sees' });
  // Holding a forbidden path is fine for the scratch (the lane binds only the session's own directory); lying inside one is not.
  for (const f of forbidden) if (within(real, f.path) || within(given, f.path)) return `lanes.scratch: ${rootGiven} is inside ${f.what} (${f.path}), so lanes would see one another's scratch`;
  if (within(home, given) || within(realPath(home), real)) return `lanes.scratch: ${rootGiven} is your home directory or holds it; name a directory of its own`;
  return null;
}

// ---------------------------------------------------------------- bubblewrap

let probed: { key: string; r: { path: string } | { problem: string } } | null = null;

/** An executable on PATH, or null. */
function onPath(name: string, path = process.env['PATH'] ?? ''): string | null {
  for (const dir of path.split(':').filter(Boolean)) {
    const p = join(dir, name);
    try {
      accessSync(p, constants.X_OK);
      return p;
    } catch {
      /* not here */
    }
  }
  return null;
}

/**
 * bwrap, found at run time (CALLBOARD_BWRAP names another), and whether it
 * can make a namespace here: AppArmor or a container can forbid it. Probed
 * once per process.
 */
export function bwrapStatus(): { path: string } | { problem: string } {
  const named = process.env['CALLBOARD_BWRAP'];
  const key = `${named ?? ''}\0${process.env['PATH'] ?? ''}`;
  if (probed?.key === key) return probed.r;
  const path = named || onPath('bwrap');
  let r: { path: string } | { problem: string };
  if (!path || !existsSync(path)) {
    r = { problem: `bubblewrap is not installed${named ? ` (CALLBOARD_BWRAP names ${named}, which does not exist)` : ' (no bwrap on PATH)'}; install it (on Ubuntu: sudo apt install bubblewrap)` };
  } else {
    const t = spawnSync(path, ['--ro-bind', '/', '/', '--unshare-pid', '--dev', '/dev', '--proc', '/proc', 'true'], { encoding: 'utf8', timeout: 10_000 });
    r = t.status === 0 ? { path } : { problem: `${path} cannot make a namespace on this machine: ${(t.stderr || t.error?.message || `exit ${t.status}`).trim().split('\n')[0]}` };
  }
  probed = { key, r };
  return r;
}

/** How each socket answers a connection: ok, or the error (ENOENT, ECONNREFUSED, timeout), tried in a child, as a connection cannot be made synchronously. */
function probeSockets(sockets: string[]): string[] {
  const script = `const net = require('net');
(async () => { for (const p of JSON.parse(process.argv[1])) console.log(await new Promise((done) => {
  const s = net.connect(p); const t = setTimeout(() => { s.destroy(); done('timeout'); }, 2000);
  s.on('connect', () => { clearTimeout(t); s.destroy(); done('ok'); }); s.on('error', (e) => { clearTimeout(t); done(e.code || 'error'); });
})); })();`;
  const r = spawnSync(process.execPath, ['-e', script, JSON.stringify(sockets)], { encoding: 'utf8', timeout: 5000 + 2500 * sockets.length });
  const lines = (r.stdout ?? '').split('\n');
  return sockets.map((_, i) => lines[i] || 'error');
}

/**
 * What a lane needs to reach the keyring (a harness whose login is there,
 * agy): xdg-dbus-proxy, found at run time (CALLBOARD_DBUS_PROXY names
 * another), and the session bus, from DBUS_SESSION_BUS_ADDRESS or
 * $XDG_RUNTIME_DIR/bus. The proxy makes its own socket before it reaches
 * the bus, which it does only when the harness first asks, so a bus that
 * does not answer would show only inside the session, as a login agy
 * cannot find. So the address is read as D-Bus reads it (a list, its
 * values %-escaped), and the launch is refused only when every address is
 * a socket that does not answer. Otherwise the proxy gets the address as
 * given, and falls back through the list itself; an address of another
 * transport, which Callboard cannot try, is the proxy's to reach.
 */
export function keyringStatus(): { proxy: string; bus: string } | { problem: string } {
  const named = process.env['CALLBOARD_DBUS_PROXY'];
  const proxy = named || onPath('xdg-dbus-proxy');
  if (!proxy || !existsSync(proxy)) {
    return { problem: `xdg-dbus-proxy is not installed${named ? ` (CALLBOARD_DBUS_PROXY names ${named}, which does not exist)` : ' (none on PATH)'}, and agy reaches its login in your keyring only through it; install it (on Ubuntu: sudo apt install xdg-dbus-proxy)` };
  }
  // Empty is unset, as D-Bus's clients read it.
  const given = process.env['DBUS_SESSION_BUS_ADDRESS'] || undefined;
  const runtime = process.env['XDG_RUNTIME_DIR'] || `/run/user/${process.getuid?.() ?? 0}`;
  // A value in an address escapes every byte but a few, as D-Bus's own clients do.
  const escape = (v: string) => [...Buffer.from(v)].map((b) => (/[-0-9A-Za-z_/.*]/.test(String.fromCharCode(b)) ? String.fromCharCode(b) : `%${b.toString(16).padStart(2, '0')}`)).join('');
  const candidates = given ? busAddresses(given) : [{ address: `unix:path=${escape(join(runtime, 'bus'))}`, socket: join(runtime, 'bus') }];
  const sockets = candidates.flatMap((c) => (c.socket === null ? [] : [c.socket]));
  const probed = sockets.length ? probeSockets(sockets) : [];
  const answers = new Map(sockets.map((p, i) => [p, probed[i]!]));
  // Any address that answers, or that Callboard cannot try, and the proxy gets the whole list, as given: D-Bus, the proxy included, falls back through it.
  const bus = given ?? candidates[0]!.address;
  if (candidates.some((c) => c.socket === null || answers.get(c.socket) === 'ok')) return { proxy, bus };
  const why: string[] = [];
  for (const c of candidates) {
    const socket = c.socket!;
    const a = answers.get(socket)!;
    const shown = socket.startsWith('\0') ? `abstract ${socket.slice(1)}` : socket;
    why.push(a === 'ENOENT' || a === 'ENOTSOCK' ? `no socket at ${shown}` : a === 'ECONNREFUSED' ? `nothing listens at ${shown}` : `${shown} did not answer (${a})`);
  }
  if (!given) return { problem: `no D-Bus session bus was found (DBUS_SESSION_BUS_ADDRESS is unset, and ${why.join('; ')}), and agy reads its login from your keyring over it; run Callboard's watcher from your desktop session, or set DBUS_SESSION_BUS_ADDRESS for it` };
  return { problem: `the D-Bus session bus that DBUS_SESSION_BUS_ADDRESS names is not there (${why.join('; ') || 'it names no address'}), and agy reads its login from your keyring over it; run Callboard's watcher from your desktop session, or set DBUS_SESSION_BUS_ADDRESS for it` };
}

// ---------------------------------------------------------------- what a lane binds

export interface Lane {
  client: string;
  enabled: boolean;
  home: string;
  /** The session's scratch directory, whose tmp and home are the lane's /tmp and home ("<session>" when there is no session yet). */
  scratch: string;
  binds: Bind[];
  /** Variables the lane sets, besides a launch's own (its identity and profile). */
  env: Record<string, string>;
  /** The names lanes.env sets. */
  workspaceEnv: string[];
  /** Paths named in lanes.shared or lanes.paths that the lane leaves out, and why. */
  skipped: { path: string; why: string }[];
  /** What the developer should know: a repository or profile another workspace shares, or that holds one of another's, or lies inside it. */
  warnings: string[];
}

/** System directories every lane sees read-only; on a merged-/usr system, /bin and /lib are symlinks and stay so. */
const SYSTEM = ['/usr', '/bin', '/sbin', '/lib', '/lib32', '/lib64', '/libx32', '/etc', '/opt', '/run/systemd/resolve'];

function systemBinds(): Bind[] {
  const out: Bind[] = [];
  for (const p of SYSTEM) {
    try {
      const st = lstatSync(p);
      out.push(st.isSymbolicLink() ? { path: p, link: readlinkSync(p), mode: 'ro', source: 'system' } : { path: p, mode: 'ro', source: 'system', optional: true });
    } catch {
      /* not on this system */
    }
  }
  return out;
}

const isSystem = (p: string) => SYSTEM.some((s) => within(p, s));

/** The bin directories under the home directory every lane binds read-only. */
const HOME_BINS = ['.local/bin', '.cargo/bin'];

/**
 * Where a tool on PATH is installed, when that is outside the system
 * directories: Claude Code's ~/.local/bin/claude is a symlink into
 * ~/.local/share/claude/versions, Codex's into its release directory. The
 * directory holding the real file, or that directory's parent when it is a
 * bin directory, so a package's other files come along.
 */
function toolDirs(name: string): string[] {
  const found = onPath(name);
  if (!found) return [];
  const out = isSystem(found) ? [] : [dirname(found)];
  try {
    const real = realpathSync(found);
    // A program that is a file of its own in a bin directory every lane binds (agy in ~/.local/bin) needs nothing more: that
    // directory's parent would be all of ~/.local, whose share/ holds other programs' data, the keyring's files among it.
    if (HOME_BINS.some((b) => dirname(real) === join(homedir(), b))) return out;
    if (!isSystem(real)) out.push(basename(dirname(real)) === 'bin' ? dirname(dirname(real)) : dirname(real));
  } catch {
    /* a dangling link: nothing more to bind */
  }
  return out;
}

/** A workspace's repositories, profiles, and each kind of path another lane must not see. */
interface WorkspacePaths {
  repos: string[];
  worktrees: string[];
  tracked: string[];
  profiles: { path: string; harness: string }[];
}

function workspacePaths(db: DB, client: string): WorkspacePaths {
  const inis = all<{ id: string }>(db, "SELECT id FROM initiatives WHERE client = ? AND lifecycle = 'active'", client).map((i) => i.id);
  const repos = new Set<string>();
  const worktrees = new Set<string>();
  const tracked = new Set<string>();
  for (const id of inis) {
    for (const r of all<{ path: string }>(db, 'SELECT path FROM repos WHERE initiative_id = ?', id)) repos.add(resolve(expandHome(r.path)));
    for (const t of all<{ id: string; repo: string }>(db, 'SELECT id, repo FROM tasks WHERE initiative_id = ? AND closed_at IS NULL', id)) {
      repos.add(resolve(expandHome(t.repo)));
      for (const p of q.participantsOf(db, t.id)) if (p.worktree && p.status !== 'external') worktrees.add(resolve(p.worktree));
      for (const x of all<{ repo: string }>(db, 'SELECT repo FROM tracked WHERE task_id = ?', t.id)) tracked.add(resolve(x.repo));
    }
  }
  const c = q.client(db, client);
  const profiles: WorkspacePaths['profiles'] = [];
  for (const [harness, raw] of [['claude', c?.claude_profile], ['codex', c?.codex_profile], ['fake', c?.fake_profile]] as const) {
    if (raw) profiles.push({ path: resolve(expandHome(raw)), harness });
  }
  return { repos: [...repos], worktrees: [...worktrees], tracked: [...tracked], profiles };
}

/** A folder of a workspace's own: as configured, where it really is, and what it is. */
interface Folder {
  path: string;
  real: string;
  what: string;
}

/** What a lane may do with a folder, by where it really is; null when it cannot see it. */
type Access = (real: string) => BindMode | null;

function foldersOf(p: WorkspacePaths): Folder[] {
  const as = (what: string) => (path: string): Folder => ({ path, real: realPath(path), what });
  return [
    ...p.repos.map(as('repository')),
    ...p.tracked.map(as('tracked repository')),
    ...p.profiles.map((x) => as(`${x.harness} profile`)(x.path)),
    ...p.worktrees.map(as('worktree')),
  ];
}

/**
 * The access a lane's binds give, as bwrap mounts them: of the binds over one
 * place in the lane, the most specific wins, so a read-only repository stays
 * so inside a profile the lane writes. Read-write where any place in the lane
 * that shows the folder is.
 */
function accessIn(binds: readonly Bind[]): Access {
  const mounts = normalizeBinds(binds.filter((b) => b.link === undefined)).map((b) => ({ at: b.at!, from: realPath(b.path), mode: b.mode }));
  return (real) => {
    // In mount order, so the last that covers a place is the one seen there.
    const seen = mounts.filter((m) => {
      if (!within(real, m.from)) return false;
      const place = join(m.at, relative(m.from, real));
      return mounts.findLast((x) => within(place, x.at)) === m;
    });
    return seen.find((m) => m.mode === 'rw')?.mode ?? seen[0]?.mode ?? null;
  };
}

/**
 * Each of `inner` that one of `outer` holds or is, with the closest such one,
 * where the lane of `outer` can see it. A worktree of `inner` is left out
 * where its own repository, held with as much access, speaks for it.
 */
function heldBy(outer: Folder[], access: Access, inner: Folder[]): Map<Folder, Folder> {
  const closest = (i: Folder) => outer.filter((o) => within(i.real, o.real)).sort((a, b) => b.real.length - a.real.length)[0];
  const out = new Map<Folder, Folder>();
  for (const i of inner) {
    const o = closest(i);
    if (!o || !access(i.real)) continue;
    const spokenFor = i.what === 'worktree'
      && inner.some((r) => r.what === 'repository' && within(i.real, r.real) && closest(r) && ['rw', access(i.real)].includes(access(r.real)));
    if (!spokenFor) out.set(i, o);
  }
  return out;
}

/**
 * Warnings for a lane's folders that hold workspace `name`'s, or lie inside
 * them, by where each really is: a lane sees all a folder holds. Each
 * workspace's lanes show says the same of a pair, from its side. laneFor says
 * three cases itself: repositories that overlap and are only read, one
 * profile bound to both, and a tracked repository that is the other's.
 */
function nestedWith(name: string, mine: Folder[], iCan: Access, theirs: Folder[], theyCan: Access): string[] {
  const can = (access: BindMode | null) => `can ${access === 'rw' ? 'read and write' : 'read'} it`;
  const said = (m: Folder, o: Folder, access: BindMode | null) => (o.what === 'repository' && access === 'ro' && (m.what === 'repository' || (m.what === 'tracked repository' && within(m.real, o.real))))
    || (m.path === o.path && m.what.endsWith('profile') && o.what.endsWith('profile'));
  const out: string[] = [];
  const holding = heldBy(mine, iCan, theirs);
  for (const [o, m] of holding) {
    const access = iCan(o.real);
    if (said(m, o, access)) continue;
    out.push(m.real === o.real
      ? `${m.what} ${m.path} is also workspace ${name}'s ${o.what}: this lane ${can(access)}, and workspace ${name}'s lane ${can(theyCan(o.real))}`
      : `${m.what} ${m.path} holds workspace ${name}'s ${o.what} ${o.path}: this lane ${can(access)}`);
  }
  for (const [m, o] of heldBy(theirs, theyCan, mine)) {
    const access = theyCan(m.real);
    if (said(m, o, access) || (m.real === o.real && holding.get(o) === m)) continue;
    out.push(`${m.what} ${m.path} lies inside workspace ${name}'s ${o.what} ${o.path}: workspace ${name}'s lane ${can(access)}`);
  }
  return out;
}

/** The path with every symlink resolved, as bwrap will follow them; the path itself when it does not exist. */
export function realPath(p: string): string {
  try {
    return realpathSync(p);
  } catch {
    return resolve(p);
  }
}

/**
 * What no lane of `workspace` may bind: Callboard's home, and every other
 * workspace's repositories and profiles, each by its name and, when that is a
 * link or lies under one, by where it really is.
 */
function forbiddenFor(db: DB, client: string | null): { path: string; what: string }[] {
  const out: { path: string; what: string }[] = [];
  const push = (path: string, what: string) => {
    out.push({ path, what });
    const real = realPath(path);
    if (real !== path) out.push({ path: real, what });
  };
  push(resolve(callboardHome()), "Callboard's home, which holds the database");
  for (const c of all<{ name: string }>(db, 'SELECT name FROM clients ORDER BY name')) {
    if (c.name === client) continue;
    const p = workspacePaths(db, c.name);
    for (const r of p.repos) push(r, `workspace ${c.name}'s repository`);
    for (const pr of p.profiles) push(pr.path, `workspace ${c.name}'s ${pr.harness} profile`);
  }
  return out;
}

/**
 * Why a path named in lanes.shared or lanes.paths is refused, or null. It is
 * judged where it really is: bwrap follows links when it binds, so a link to
 * Callboard's home is Callboard's home.
 */
function pathRefusal(given: string, real: string, forbidden: { path: string; what: string }[]): string | null {
  const home = homedir();
  const opts = { home, forbidden };
  const why = laneRefusal(given, opts) ?? laneRefusal(real, { ...opts, home: realPath(home) });
  return why && real !== given ? `${given} is a link to ${real}; ${why}` : why;
}

/**
 * Why a lanes.shared (workspace null) or lanes.paths (for one workspace) value is
 * refused, or null. A shared path may not be or hold the home directory,
 * Callboard's home, or any workspace's repository or profile; a workspace's path
 * may not be or hold the home directory, Callboard's home, or another
 * workspace's.
 */
export function lanePathsRefusal(db: DB, key: 'lanes.shared' | 'lanes.paths', value: string, client: string | null): string | null {
  const forbidden = forbiddenFor(db, key === 'lanes.shared' ? null : client);
  for (const p of parseLanePaths(value)) {
    const given = resolve(expandHome(p.path));
    const why = pathRefusal(given, realPath(given), forbidden);
    if (why) return `${key}: ${why}${key === 'lanes.shared' ? '; a path for one workspace goes in its lanes.paths' : ''}`;
  }
  return null;
}

/**
 * How `repo` overlaps another workspace's repository ("R is workspace X's
 * repository", "R lies inside ...", "R holds ..."), or null. A derive from
 * a lane into one waits for the developer.
 */
export function otherWorkspacesRepo(db: DB, client: string, repo: string): string | null {
  const real = realPath(repo);
  for (const f of forbiddenFor(db, client)) {
    if (!f.what.endsWith('repository')) continue;
    const at = `${f.what} (${f.path})`;
    if (real === f.path || repo === f.path) return `${repo} is ${f.what}`;
    if (within(real, f.path) || within(repo, f.path)) return `${repo} lies inside ${at}`;
    if (within(f.path, real) || within(f.path, repo)) return `${repo} holds ${at}`;
  }
  return null;
}

/** True when `repo` is one of the workspace's repositories, the ones its lane binds. */
export function isWorkspaceRepo(db: DB, client: string, repo: string): boolean {
  const real = realPath(repo);
  return workspacePaths(db, client).repos.some((r) => r === repo || realPath(r) === real);
}

/**
 * A test run's coverage recording (test/coverage-preload.ts, which test/run.ts
 * loads into every process of an end-to-end tier whose coverage it maps),
 * passed into a lane's launch: its directory bound read-write, the preload
 * read-only, and the variables that load it. lanes show and status leave it
 * out, as a run without coverage has none. Only for a home and
 * a directory inside a test run's temp directory, so no NODE_OPTIONS of a
 * developer's ever reaches a lane. Without it, the processes in a lane would
 * be missing from the map src/scope.ts reads.
 */
function testCoverage(cbHome: string): { dir: string; preload: string; env: Record<string, string> } | null {
  const dir = process.env['CALLBOARD_TEST_COVERAGE'];
  const file = process.env['CALLBOARD_TEST_COVERAGE_FILE'];
  if (!dir || !file || !insideTestRoot(cbHome) || !insideTestRoot(dir)) return null;
  const preload = join(resolve(callboardBin(), '..', '..'), 'test', 'coverage-preload.ts');
  if (!existsSync(preload)) return null;
  return { dir: resolve(dir), preload, env: { NODE_OPTIONS: `--import=${preload}`, CALLBOARD_TEST_COVERAGE: resolve(dir), CALLBOARD_TEST_COVERAGE_FILE: file } };
}

/** The Callboard checkout's files a lane needs to run callboard: never the whole checkout, whose .callboard-worktrees hold other tasks. */
function callboardBinds(fake: boolean): Bind[] {
  const root = resolve(callboardBin(), '..', '..');
  const files = ['bin', 'src', 'package.json', ...(fake ? [join('test', 'fake-agent.ts')] : [])];
  return files.map((f) => ({ path: join(root, f), mode: 'ro' as BindMode, source: 'callboard' as BindSource, optional: true }));
}

/** The checkout whose callboard a lane runs. */
const laneCheckout = () => resolve(callboardBin(), '..', '..');

/**
 * The stripped copies of that checkout's sources (src/copies.ts), where the
 * lane's callboard looks for them: its own directory of them, never the store,
 * which holds the text of checkouts the lane does not see.
 */
function copiesBind(): Bind {
  return { path: laneCopiesDir(laneCheckout()), at: copiesDir(process.env), mode: 'ro', source: 'copies', optional: true };
}

/** Brings the lane's copies up to date. False when that fails: the lane must then see none, as one may be of a source as it no longer is. */
function copiesReady(): boolean {
  if (!copiesOn()) return false;
  try {
    fillLaneCopies(laneCheckout());
    return true;
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------- git metadata

/**
 * A checkout's git directory and the common directory it shares with its
 * worktrees, read from .git and commondir as git reads them; null when it
 * is not a checkout (yet).
 */
function gitDirs(checkout: string): { gitDir: string; common: string } | null {
  const dotgit = join(checkout, '.git');
  let gitDir: string;
  try {
    const st = lstatSync(dotgit);
    if (st.isDirectory()) gitDir = dotgit;
    else {
      const m = /^gitdir: (.+)$/m.exec(readFileSync(dotgit, 'utf8'));
      if (!m) return null;
      gitDir = resolve(checkout, m[1]!.trim());
    }
  } catch {
    return null;
  }
  let common = gitDir;
  try {
    common = resolve(gitDir, readFileSync(join(gitDir, 'commondir'), 'utf8').trim());
  } catch {
    /* a main checkout's git directory is its own common directory */
  }
  return { gitDir, common };
}

/** What git writes in the common directory when a worktree commits, fetches, or records a review; everything else there stays read-only. */
const GIT_WRITES = ['objects', 'refs', 'logs', 'reftable', 'rr-cache', 'lfs', 'review-feedback'];

/**
 * A repository's common git directory in a lane: read-only, so no session
 * can write a hook, its config (core.fsmonitor, a filter, an alias), or a
 * commondir file that points git elsewhere, all of which git would run
 * outside the lane, for Callboard or in the developer's shell. The
 * directories git writes are read-write, and so is callboard check's; the
 * review bridge's script stays read-only, since the developer's git
 * review-note runs it.
 */
function gitCommonBinds(common: string): Bind[] {
  return [
    { path: common, mode: 'ro', source: 'git', optional: true },
    ...GIT_WRITES.map((d): Bind => ({ path: join(common, d), mode: 'rw', source: 'git', optional: true })),
    { path: join(common, 'review-feedback', 'bin'), mode: 'ro', source: 'git', optional: true },
    // callboard check's records and logs (src/check.ts): data that nothing runs, made if missing so the first check can write it.
    { path: join(common, CHECKS_DIR), mode: 'rw', source: 'git', make: 'dir' },
  ];
}

/** True when the common directory's config turns on per-worktree config files. */
function worktreeConfigOn(common: string): boolean {
  try {
    return /^\s*worktreeconfig\s*=\s*true\s*$/im.test(readFileSync(join(common, 'config'), 'utf8'));
  } catch {
    return false;
  }
}

/**
 * A linked worktree's git metadata in a lane: its own git directory under
 * the common directory's worktrees/ is read-write, so the session can
 * commit, but the pointers git follows (the worktree's .git file and the
 * git directory's commondir) and its config.worktree are read-only.
 * A worktree that is a main checkout keeps its whole .git read-only.
 */
function worktreeGitBinds(worktree: string, warnings: string[]): Bind[] {
  const d = gitDirs(worktree);
  if (!d) return [];
  const out = gitCommonBinds(d.common);
  if (d.gitDir === d.common) {
    warnings.push(`worktree ${worktree} is a repository's main checkout: its .git stays read-only in the lane, so its sessions cannot commit there`);
    return out;
  }
  if (!within(d.gitDir, join(d.common, 'worktrees'))) {
    warnings.push(`worktree ${worktree}'s git directory ${d.gitDir} is not under ${join(d.common, 'worktrees')}: it stays read-only in the lane, so its sessions cannot commit there`);
    return out;
  }
  out.push({ path: d.gitDir, mode: 'rw', source: 'git', optional: true });
  out.push({ path: join(d.gitDir, 'commondir'), mode: 'ro', source: 'git', optional: true });
  out.push({ path: join(worktree, '.git'), mode: 'ro', source: 'git', optional: true });
  const wc = join(d.gitDir, 'config.worktree');
  if (existsSync(wc)) out.push({ path: wc, mode: 'ro', source: 'git', optional: true });
  else if (worktreeConfigOn(d.common)) out.push({ path: wc, mode: 'ro', source: 'git', make: 'file' });
  return out;
}

/** A checkout's git metadata for a session that only reads it: its git directory, its common directory, and the pointer to them, all read-only. */
function readOnlyGitBinds(worktree: string): Bind[] {
  const d = gitDirs(worktree);
  if (!d) return [];
  const out: Bind[] = [{ path: d.common, mode: 'ro', source: 'git', optional: true }];
  if (!within(d.gitDir, d.common)) out.push({ path: d.gitDir, mode: 'ro', source: 'git', optional: true });
  out.push({ path: join(worktree, '.git'), mode: 'ro', source: 'git', optional: true });
  return out;
}

/** The profiles the developer's own sessions use outside any lane: each harness's default. */
function defaultProfiles(home: string): { path: string; harness: string }[] {
  return [
    { path: join(home, '.claude'), harness: 'claude' },
    { path: process.env['CODEX_HOME'] ? resolve(process.env['CODEX_HOME']) : join(home, '.codex'), harness: 'codex' },
    { path: join(home, '.gemini'), harness: 'agy' },
  ];
}

export interface LaneExtra {
  /** A launch's briefing file, which its session reads. */
  briefingFile?: string | null;
  /** Other single files its session reads: the whole report of a scheduled run's last run. */
  readableFiles?: string[];
  /** Repositories to bind besides the workspace's recorded ones: the one being launched, resolved to its root. */
  repos?: string[];
  /** Worktrees to bind besides the workspace's recorded ones: the advisor's directory or checkout. */
  worktrees?: string[];
  /** Other directories the session writes: the advisor's case. */
  writable?: string[];
  /**
   * The session writes only its own directories (worktrees): every
   * repository and the workspace's worktrees are bound read-only, with no git
   * metadata it could write. The writer reads; it never commits.
   */
  readOnly?: boolean;
  /** The session, by its tmux session's name, whose scratch the lane's /tmp and home are. */
  session?: string;
  /**
   * The harness, when the lane is for one alone: agy's lane binds agy's
   * profile, its tools, and no other harness's profile or tools.
   */
  harness?: HarnessName;
  /** Only the binds are wanted: no comparison with other workspaces, which asks for theirs. */
  bindsOnly?: boolean;
}

/** Everything workspace C's lane binds and sets, whether or not lanes.enabled is on. */
export function laneFor(db: DB, client: string, extra: LaneExtra = {}): Lane {
  const home = homedir();
  const cbHome = resolve(callboardHome());
  const eff = prefsFor(db, { client });
  const mine = workspacePaths(db, client);
  const binds: Bind[] = systemBinds();
  const add = (path: string, mode: BindMode, source: BindSource, o: Partial<Bind> = {}) => binds.push({ path, mode, source, optional: true, ...o });

  // A lane for agy binds its profile alone: the workspace's bindings are for its other harnesses' sessions.
  const profiles = extra.harness === 'agy' ? [{ path: agyProfile(), harness: 'agy' }] : mine.profiles;
  // Tools: the developer's bin directories and git configuration, and where the harnesses and node really live.
  for (const p of [...HOME_BINS, '.gitconfig', '.config/git']) add(join(home, p), 'ro', 'tool');
  const harnesses = profiles.map((p) => p.harness).filter((h) => h !== 'fake');
  for (const name of ['node', 'git', ...harnesses]) for (const d of toolDirs(name)) add(d, 'ro', 'tool');
  binds.push(...callboardBinds(mine.profiles.some((p) => p.harness === 'fake')), copiesBind());

  // A repository is read-only: its sessions write in their worktrees, and git writes where gitCommonBinds allows.
  const warnings: string[] = [];
  const repos = [...new Set([...mine.repos, ...(extra.repos ?? []).map((r) => resolve(r))])];
  for (const r of repos) {
    add(r, 'ro', 'repository');
    const d = gitDirs(r);
    if (d && !extra.readOnly) binds.push(...gitCommonBinds(d.common));
  }
  const ownDirs = new Set((extra.worktrees ?? []).map((w) => resolve(w)));
  // A read-only session sees the workspace's worktrees, and writes none of them or their git metadata.
  if (extra.readOnly) for (const w of mine.worktrees) if (!ownDirs.has(w)) add(w, 'ro', 'worktree');
  for (const w of new Set([...(extra.readOnly ? [] : mine.worktrees), ...ownDirs])) {
    add(w, 'rw', 'worktree');
    // A read-only session reads its checkout's history and commits nothing: its git metadata, wherever it lives, is read-only, and it writes no PR body.
    if (extra.readOnly) {
      binds.push(...readOnlyGitBinds(w));
      continue;
    }
    binds.push(...worktreeGitBinds(w, warnings));
    // An author writes its PR body beside its worktree, in pr-bodies/ (followup.ts's prBodyPath).
    const bodies = join(dirname(w), 'pr-bodies');
    if (repos.some((r) => within(bodies, r))) binds.push({ path: bodies, mode: 'rw', source: 'worktree', make: 'dir' });
  }
  for (const d of extra.writable ?? []) add(resolve(d), 'rw', 'worktree');
  for (const t of mine.tracked) add(t, 'ro', 'tracked');
  const outside = defaultProfiles(home);
  for (const p of profiles) {
    add(p.path, 'rw', 'profile');
    // Claude Code's default profile keeps its settings beside the directory, in ~/.claude.json.
    if (p.harness === 'claude' && p.path === join(home, '.claude')) add(join(home, '.claude.json'), 'rw', 'profile');
    if (outside.some((o) => o.harness === p.harness && realPath(o.path) === realPath(p.path))) {
      warnings.push(`profile ${p.path} is the default ${p.harness} profile, which your own sessions outside lanes use too: this lane can read the transcripts and memory of every project in it, other workspaces' included, `
        + `and can write its settings, hooks, and MCP servers${p.harness === 'claude' ? ' (and ~/.claude.json)' : p.harness === 'agy' ? ' (under config/)' : ' (config.toml, its notify command among them)'}, which your sessions outside the lane then run. `
        + (p.harness === 'agy' ? 'agy has no other profile: it always reads ~/.gemini' : `Bind this workspace a profile of its own instead: callboard workspace set ${client} --${p.harness} <dir>`));
    }
  }

  const skipped: Lane['skipped'] = [];
  // A named path is judged and bound where it really is, so a link cannot change what the lane sees after the check;
  // where the link itself would be hidden (under the lane's empty home, or nowhere bound), the lane gets the same link.
  const addNamed = (given: string, mode: BindMode, source: BindSource, forbidden: { path: string; what: string }[]) => {
    const real = realPath(given);
    const why = pathRefusal(given, real, forbidden);
    if (why) return skipped.push({ path: given, why });
    add(real, mode, source);
    if (real !== given && !isSystem(given)) binds.push({ path: given, link: real, mode, source });
  };
  const shared = valueOf(eff, 'lanes.shared');
  if (shared) {
    const forbidden = forbiddenFor(db, null);
    for (const p of parseLanePaths(shared)) addNamed(resolve(expandHome(p.path)), 'ro', 'shared', forbidden);
  }
  const own = valueOf(eff, 'lanes.paths');
  if (own) {
    const forbidden = forbiddenFor(db, client);
    for (const p of parseLanePaths(own)) addNamed(resolve(expandHome(p.path)), p.mode, 'client', forbidden);
  }

  // The lane's own directories under Callboard's home, each bound where a session outside a lane would write.
  binds.push({ path: laneSpoolDir(client, cbHome), at: join(cbHome, 'spool'), mode: 'rw', source: 'spool' });
  binds.push({ path: laneStatusDir(client, cbHome), at: join(cbHome, 'status'), mode: 'rw', source: 'status' });
  const cache = laneCacheDir(client, cbHome);
  binds.push({ path: cache, mode: 'rw', source: 'cache' });
  for (const f of [...(extra.briefingFile ? [extra.briefingFile] : []), ...(extra.readableFiles ?? [])]) binds.push({ path: resolve(f), mode: 'ro', source: 'briefing' });
  const clock = testClock();
  if (clock) binds.push({ path: clock, mode: 'ro', source: 'clock' });

  const env: Record<string, string> = {
    HOME: home,
    PATH: `${resolve(callboardBin(), '..')}:${process.env['PATH'] ?? '/usr/bin:/bin'}`,
    TMPDIR: '/tmp',
    CALLBOARD_HOME: cbHome,
    [LANE_ENV]: client,
    // Toolchains write their caches here: shared read-only, ~/.cargo and ~/.npm cannot take them.
    CARGO_HOME: join(cache, 'cargo'),
    npm_config_cache: join(cache, 'npm'),
    XDG_CACHE_HOME: join(cache, 'xdg'),
  };
  for (const k of ['LANG', 'LC_ALL', 'LC_CTYPE', 'USER', 'LOGNAME', 'SHELL', 'COLORTERM']) {
    const v = process.env[k];
    if (v) env[k] = v;
  }
  const workspaceEnv: string[] = [];
  for (const [k, v] of parseLaneEnv(valueOf(eff, 'lanes.env') ?? '')) {
    env[k] = v.startsWith('~/') || v === '~' ? expandHome(v) : v;
    workspaceEnv.push(k);
  }
  if (clock) env['CALLBOARD_TEST_CLOCK'] = clock;
  const testCode = testCodeDir(process.env);
  if (testCode) env['CALLBOARD_CODE_DIR'] = testCode;

  // A read-only session writes nothing in a repository, tracked source repository, or worktree of the workspace, whatever else asked for it there (lanes.paths :rw).
  if (extra.readOnly) {
    const roots = [...repos, ...mine.tracked, ...mine.worktrees].flatMap((r) => [r, realPath(r)]);
    const mine2 = [...ownDirs].flatMap((d) => [d, realPath(d)]);
    const guarded = (p: string) => roots.some((r) => within(p, r)) && !mine2.some((d) => within(p, d));
    for (let k = 0; k < binds.length; k++) {
      const b = binds[k]!;
      if (b.mode === 'rw' && (guarded(b.path) || (b.at !== undefined && guarded(b.at)))) binds[k] = { ...b, mode: 'ro' };
    }
  }
  const folders = foldersOf({ ...mine, profiles });
  const iCan = accessIn(binds);
  for (const c of extra.bindsOnly ? [] : all<{ name: string }>(db, 'SELECT name FROM clients WHERE name != ? ORDER BY name', client)) {
    const other = workspacePaths(db, c.name);
    // The other lane's binds are gathered only where some folders overlap.
    let theirs: Access | null = null;
    const theyCan: Access = (real) => (theirs ??= accessIn(laneFor(db, c.name, { bindsOnly: true }).binds))(real);
    warnings.push(...nestedWith(c.name, folders, iCan, foldersOf(other), theyCan));
    for (const r of mine.repos) if (other.repos.some((o) => within(r, o) || within(o, r))) warnings.push(`repository ${r} also holds workspace ${c.name}'s work: this lane sees its worktrees there`);
    for (const p of profiles) {
      if (!other.profiles.some((o) => o.path === p.path)) continue;
      warnings.push(`profile ${p.path} is also workspace ${c.name}'s: this lane sees its transcripts and logins`
        + `${laneOn(db, c.name) ? '' : `, and can write its settings and hooks, which workspace ${c.name}'s sessions, outside any lane, then run`}`);
    }
    for (const t of mine.tracked) if (other.repos.some((o) => within(t, o))) warnings.push(`tracked repository ${t} is workspace ${c.name}'s: this lane reads it`);
  }
  const scratch = scratchDir(db, client, extra.session ?? '<session>');
  return { client, enabled: valueOf(eff, 'lanes.enabled') === 'on', home, scratch, binds, env, workspaceEnv, skipped, warnings };
}

/** Makes the lane's own directories, which bwrap binds and so must exist. */
function prepareLane(lane: Lane): void {
  for (const b of lane.binds) {
    if (b.source === 'spool' || b.source === 'status' || b.source === 'cache' || b.make === 'dir') mkdirSync(b.path, { recursive: true });
    else if (b.make === 'file' && !existsSync(b.path)) writeFileSync(b.path, '', { flag: 'wx' });
  }
}

/** A launch command run in a lane, with the arguments file makeScratch writes for it, and the files its lane provides. */
export interface LaneCommand extends LaunchCommand {
  argsFile: string;
  argsText: string;
  provided?: { dir: string; files: Record<string, string> };
}

/**
 * The binds and variables a launch command asks of its lane beyond the
 * workspace's: the directory it provides (agy's hooks), read-only where the
 * harness looks for it, from the session's scratch; and the keyring proxy's
 * socket, in the lane's own /tmp, named as the session bus.
 */
function commandNeeds(lane: Lane, cmd: LaunchCommand): { binds: Bind[]; env: Record<string, string> } {
  const binds: Bind[] = cmd.provides ? [{ path: join(lane.scratch, PROVIDED_DIR), at: cmd.provides.at, mode: 'ro', source: 'hooks' }] : [];
  return { binds, env: cmd.keyring ? { DBUS_SESSION_BUS_ADDRESS: `unix:path=${KEYRING_SOCKET}` } : {} };
}

/**
 * The launch command run inside workspace C's lane. The lane's variables come
 * first, then the launch's own (its identity, profile, and test clock);
 * TMPDIR is the lane's private /tmp, and the tmux server is not named,
 * since its socket is not there. bwrap's options go in the arguments file
 * in the session's scratch, so the pane's command stays as short as the
 * harness's own however many paths the lane binds.
 */
export function inLane(lane: Lane, cmd: LaunchCommand, bwrap: string, keyring?: { proxy: string; bus: string }): LaneCommand {
  if (cmd.keyring && !keyring) throw new Error('the harness reads its login from the keyring, and its lane was given no proxy to reach it');
  prepareLane(lane);
  const needs = commandNeeds(lane, cmd);
  const env: Record<string, string> = { ...lane.env, ...needs.env };
  for (const [k, v] of Object.entries(cmd.env)) if (k !== 'TMPDIR' && k !== TMUX_SERVER_ENV && k !== 'PATH') env[k] = v;
  const coverage = testCoverage(env['CALLBOARD_HOME'] ?? '');
  const ready = copiesReady();
  const binds = [...lane.binds.filter((b) => b.source !== 'copies' || ready), ...needs.binds,
    ...(coverage ? [{ path: coverage.dir, mode: 'rw' as BindMode, source: 'coverage' as BindSource }, { path: coverage.preload, mode: 'ro' as BindMode, source: 'coverage' as BindSource }] : [])];
  if (coverage) Object.assign(env, coverage.env);
  const argsFile = join(lane.scratch, LANE_ARGS_FILE);
  const argsText = laneArgsText(bwrapOptions(binds, lane.home, lane.scratch, env, cmd.cwd));
  const proxy: KeyringProxy | undefined = cmd.keyring && keyring ? { ...keyring, socket: join(lane.scratch, SCRATCH_DIRS.tmp, basename(KEYRING_SOCKET)) } : undefined;
  return {
    argv: laneArgv(bwrap, argsFile, cmd.argv, proxy), env: {}, unset: [], cwd: cmd.cwd, ...(cmd.pace ? { pace: cmd.pace } : {}), argsFile, argsText,
    ...(cmd.provides ? { provided: { dir: join(lane.scratch, PROVIDED_DIR), files: cmd.provides.files } } : {}),
  };
}

/**
 * The bwrap command as plan prints it: one line, quoted where a shell would
 * need it. lanes.env values may be tokens, so they show as a placeholder,
 * as in every view but the developer's own pref show --workspace.
 */
export function shownCommand(lane: Lane, cmd: LaunchCommand, bwrap: string): string {
  const needs = commandNeeds(lane, cmd);
  const env: Record<string, string> = { ...lane.env, ...needs.env };
  for (const k of lane.workspaceEnv) env[k] = '<from lanes.env>';
  for (const [k, v] of Object.entries(cmd.env)) if (k !== 'TMPDIR' && k !== TMUX_SERVER_ENV && k !== 'PATH') env[k] = v;
  const args = bwrapArgs([...lane.binds, ...needs.binds], lane.home, lane.scratch, env, cmd.cwd, cmd.argv);
  return [bwrap, ...args].map(shq).join(' ');
}

function shq(s: string): string {
  return /^[\w@%+=:,./-]+$/.test(s) ? s : `'${s.replaceAll("'", `'\\''`)}'`;
}

// ---------------------------------------------------------------- views

const SOURCE_WORDS: Record<BindSource, string> = {
  system: 'system', tool: 'tool', callboard: 'Callboard', repository: 'repository', worktree: 'worktree', tracked: 'tracked repository',
  profile: 'profile', shared: 'shared', client: 'workspace path', spool: 'spool', status: 'status line', cache: 'toolchain cache',
  briefing: 'briefing', clock: 'test clock', coverage: 'test coverage', git: 'git metadata', copies: "Callboard's stripped sources", hooks: "agy's hooks for the session",
};

/** The paths a lane binds that are its workspace's own or shared, as counted in status. */
function counts(lane: Lane): { paths: number; shared: number } {
  const binds = normalizeBinds(lane.binds.filter((b) => b.source !== 'system' && b.source !== 'git' && b.link === undefined));
  return { paths: binds.filter((b) => b.source !== 'shared').length, shared: binds.filter((b) => b.source === 'shared').length };
}

/** status's line for one workspace: whether its sessions run in a lane, and how to see it. */
export function laneStatusLine(db: DB, client: string): string {
  const see = `callboard lanes show ${client}`;
  if (!laneOn(db, client)) return `off: sessions run as you and can read all your files (${see})`;
  const bw = bwrapStatus();
  if ('problem' in bw) return `on, but no session can start: ${bw.problem} (${see})`;
  const n = counts(laneFor(db, client));
  return `namespaced: ${n.paths} path${n.paths === 1 ? '' : 's'}, ${n.shared} shared (${see})`;
}

/** callboard lanes show: every path a workspace's lane binds, with its mode and source, and the names of the variables it sets. */
export function lanesShowText(db: DB, client?: string): string {
  const clients = client ? [client] : all<{ name: string }>(db, 'SELECT name FROM clients ORDER BY name').map((c) => c.name);
  if (!clients.length) return 'No workspaces configured.';
  const bw = bwrapStatus();
  const out: string[] = [];
  for (const c of clients) {
    const lane = laneFor(db, c);
    if (out.length) out.push('');
    out.push(lane.enabled
      ? `Workspace ${c}: lane on. Its sessions start in a bubblewrap namespace that sees only what is listed here.`
      : `Workspace ${c}: lane off. Its sessions run as you and can read every file you can. To start them in this lane: callboard pref set --workspace ${c} lanes.enabled on`);
    if (lane.enabled && 'problem' in bw) out.push(`  BLOCKED: ${bw.problem}. No session of ${c} can start until it is fixed, or the lane is turned off: callboard pref unset --workspace ${c} lanes.enabled`);
    out.push('  Binds (mode, source):');
    out.push(...bindLines(lane, lane.binds));
    out.push(`  Scratch: each session's /tmp and home are a directory of its own on disk, mode 0700, under ${dirname(dirname(lane.scratch))}; no other lane sees it, and Callboard removes it when the session ends. To put it elsewhere: callboard pref set lanes.scratch <dir>`);
    out.push('  Read-only: each repository outside the workspace\'s worktrees, and git\'s hooks, config, and the pointers it follows, so nothing a session writes runs outside the lane.');
    out.push('  Absent: Callboard\'s database and the rest of its home, the rest of your home directory, other workspaces\' repositories, worktrees, and profiles, and the tmux socket.');
    out.push(`  Environment: ${[...Object.keys(lane.env).filter((k) => !lane.workspaceEnv.includes(k)), 'TERM', 'CALLBOARD_PARTICIPANT', 'CALLBOARD_TASK', 'CALLBOARD_LAUNCH', 'CALLBOARD_HOME_ID', 'CALLBOARD_CHECK_BASE', 'the profile variable'].join(', ')}`
      + `${lane.workspaceEnv.length ? `; from lanes.env: ${lane.workspaceEnv.join(', ')}` : ''}. Nothing else from your shell.`);
    if (!lane.binds.some((b) => b.source === 'client')) out.push(`  Cannot: ${credentialsNote(c)}.`);
    else out.push('  Credentials: only those in its lanes.paths, above. Without ~/.ssh, ~/.config/gh, or a credential helper among them, its sessions cannot push or open PRs.');
    out.push('  Inside: callboard submit, ask, done, derive, pr, handoff-note, idea propose, and the harness hooks work; status and the other views do not, nor private-check, nor a delegated action.');
    for (const s of lane.skipped) out.push(`  Skipped ${s.path}: ${s.why}`);
    for (const w of lane.warnings) out.push(`  Warning: ${w}`);
    if (valueOf(prefsFor(db, { client: c }), 'advisor.harness') === 'agy') out.push(...agyLaneText(db, c, bw));
  }
  return out.join('\n');
}

/** Each bind of a lane on a line of its own, at the path the lane sees, then its /tmp and home. */
function bindLines(lane: Lane, given: readonly Bind[]): string[] {
  const out: string[] = [];
  const binds = [...given.filter((b) => b.source === 'system'), ...normalizeBinds(given.filter((b) => b.source !== 'system'))];
  const width = Math.max(...binds.map((b) => (b.at ?? b.path).length));
  for (const b of binds) {
    const at = b.at ?? b.path;
    const what = b.link !== undefined ? `link -> ${b.link}` : `${b.mode}  ${SOURCE_WORDS[b.source]}`;
    const from = b.at && b.at !== b.path ? ` (from ${b.path})` : '';
    const missing = b.link === undefined && b.optional && !existsSync(b.path) ? ' (missing: not bound)' : '';
    out.push(`    ${at.padEnd(width)}  ${what}${from}${missing}`);
  }
  out.push(`    ${'/tmp'.padEnd(width)}  rw  the session's own, empty at start (from ${join(lane.scratch, 'tmp')})`);
  out.push(`    ${lane.home.padEnd(width)}  rw  the session's own, empty at start except for the binds above (from ${join(lane.scratch, 'home')})`);
  return out;
}

/**
 * The lane an advisor on agy starts in, whatever lanes.enabled says: the
 * workspace's lane read-only, as the writer's is, with agy's profile and no
 * other, agy's hooks, and the keyring through the proxy (src/launch.ts).
 */
export function agyLaneFor(db: DB, client: string, extra: LaneExtra = {}): Lane {
  return laneFor(db, client, { ...extra, harness: 'agy', readOnly: true });
}

function agyLaneText(db: DB, client: string, bw: { path: string } | { problem: string }): string[] {
  const lane = agyLaneFor(db, client);
  const hooks: Bind = { path: join(lane.scratch, PROVIDED_DIR), at: AGY_HOOKS_AT, mode: 'ro', source: 'hooks' };
  const out = ['  Its advisor runs on agy (advisor.harness agy), which always starts in a lane of its own, whether or not lanes.enabled is on, with its permission checks off: the lane is its only boundary. That lane binds (mode, source):'];
  if ('problem' in bw) out.push(`  BLOCKED: ${bw.problem}. No advisor of ${client} on agy can start until it is fixed, or the advisor runs on another harness: callboard pref set --workspace ${client} advisor.harness codex`);
  const kr = keyringStatus();
  if ('problem' in kr) out.push(`  BLOCKED: ${kr.problem}.`);
  out.push(...bindLines(lane, [...lane.binds, hooks]));
  out.push('  Besides: the checkout or directory each advisor session works in, and its cases, read-write.');
  out.push('  Read-only: the workspace\'s repositories and worktrees, and their git metadata; it writes only its own checkout or directory and its cases.');
  out.push(`  Keyring: agy reads its login from your keyring over D-Bus. The lane reaches it through xdg-dbus-proxy, which passes the secret service (org.freedesktop.secrets) and nothing else; through it, agy can read every secret in your unlocked keyring.`);
  for (const w of lane.warnings) out.push(`  Warning: ${w}`);
  return out;
}
