// Namespaced lanes: what a workspace's bubblewrap lane binds, how the lanes.*
// preferences read, and the bwrap command that makes the lane. Pure:
// src/lanes.ts gathers the paths from the database and the filesystem.
//
// A lane denies by default. Its home directory and /tmp start empty, each a
// directory of the session's own scratch on disk (not a tmpfs, which would
// hold what a session writes in memory, unseen), /proc is new, and only the
// binds below are visible, each at the same location it has outside, so
// worktree paths, git metadata, and transcript paths mean the same thing on
// both sides.

export type BindMode = 'ro' | 'rw';

/** Why a path is in the lane, as callboard lanes show names it. */
export type BindSource =
  | 'system' | 'tool' | 'callboard' | 'repository' | 'worktree' | 'tracked' | 'profile'
  | 'shared' | 'client' | 'spool' | 'status' | 'cache' | 'briefing' | 'clock' | 'coverage' | 'git' | 'hooks' | 'copies';

export interface Bind {
  /** The path outside. */
  path: string;
  /** Where it appears inside; path when omitted. */
  at?: string;
  mode: BindMode;
  source: BindSource;
  /** Make a symlink to this target instead of binding (merged-/usr systems' /bin and /lib). */
  link?: string;
  /** Bind it only if it exists (bwrap's -try forms); the lane's own directories must exist. */
  optional?: boolean;
  /** Create it, empty, before the lane starts, so it can be bound. */
  make?: 'dir' | 'file';
}

/** The variable that marks a process as running in a lane, naming its workspace. */
export const LANE_ENV = 'CALLBOARD_LANE';

/**
 * The shell that starts bwrap in a session's pane: it keeps the terminal type
 * tmux gave the pane and starts bwrap with no other variable. bwrap's
 * --clearenv would not do: a process's starting environment stays readable
 * in /proc/<pid>/environ, and with --unshare-pid the lane's process 1 is a
 * copy of bwrap, so the pane's environment (the tmux server's, from
 * whichever shell started it) would show inside the lane.
 *
 * bwrap reads its options from the lane's arguments file on fd 3 (--args),
 * not from the command line: they name every path the lane binds, and the
 * pane's command must fit in what tmux takes. $0 is bwrap, $1 the file, and
 * the rest the command the lane runs.
 */
export const LANE_SHELL = 'f=$1; shift; exec env -i TERM="${TERM:-xterm-256color}" "$0" --args 3 -- "$@" 3<"$f"';

/**
 * The shell for a lane whose harness reads its login from the keyring (agy):
 * as LANE_SHELL, but it first starts a D-Bus proxy that passes the secret
 * service and nothing else, with its socket in the lane's own /tmp, and waits
 * for it. The whole session bus would let a session ask systemd to start a
 * process outside the lane; through the proxy, systemd is unknown (measured).
 * The shell stays, outside the lane, and ends the proxy when the harness
 * exits, with the harness's status; when tmux ends the session, the hangup
 * ends both. $0 is bwrap, $1 the arguments file, $2 the proxy, $3 its socket
 * outside the lane, $4 the session bus, and the rest the command. The proxy
 * runs in its socket's directory and is given the socket's bare name: a
 * socket's address holds at most 107 bytes, which a scratch's path can pass.
 */
export const LANE_KEYRING_SHELL = 'f=$1; p=$2; s=$3; b=$4; shift 4; rm -f "$s"; (cd "${s%/*}" && exec "$p" "$b" "${s##*/}" --filter --talk=org.freedesktop.secrets) & k=$!; i=0; '
  + 'while [ ! -S "$s" ] && [ $i -lt 200 ] && kill -0 $k 2>/dev/null; do sleep 0.05; i=$((i+1)); done; '
  + 'if [ ! -S "$s" ]; then kill $k 2>/dev/null; echo "callboard: the keyring proxy ($p) did not start (it exited, or made no socket within 10s), so the harness cannot read its login; the lane did not start" >&2; exit 1; fi; '
  + 'env -i TERM="${TERM:-xterm-256color}" "$0" --args 3 -- "$@" 3<"$f"; r=$?; kill $k 2>/dev/null; exit $r';

/**
 * The addresses a D-Bus address names, in the order a client tries them
 * (a list is separated by ;), each with the socket it reaches: a unix:
 * path= or abstract= value, its %-escapes decoded (an abstract name with
 * the NUL Linux gives it), or null for a transport Callboard cannot try.
 */
export function busAddresses(address: string): { address: string; socket: string | null }[] {
  const out: { address: string; socket: string | null }[] = [];
  for (const one of address.split(';')) {
    if (!one) continue;
    const colon = one.indexOf(':');
    const transport = colon < 0 ? '' : one.slice(0, colon);
    const keys = new Map(one.slice(colon + 1).split(',').map((kv) => [kv.slice(0, kv.indexOf('=')), kv.slice(kv.indexOf('=') + 1)] as const));
    const decode = (v: string) => Buffer.from(v.replace(/%([0-9a-fA-F]{2})/g, (_, h: string) => String.fromCharCode(parseInt(h, 16))), 'latin1').toString('utf8');
    const path = keys.get('path');
    const abstract = keys.get('abstract');
    out.push({ address: one, socket: transport !== 'unix' ? null : path !== undefined ? decode(path) : abstract !== undefined ? `\0${decode(abstract)}` : null });
  }
  return out;
}

/** Where a lane's keyring proxy socket is inside it: in its own /tmp, so it needs no bind of its own. */
export const KEYRING_SOCKET = '/tmp/callboard-keyring.bus';

/** The keyring proxy a lane starts: the program, its socket outside the lane, and the session bus it passes to. */
export interface KeyringProxy {
  proxy: string;
  socket: string;
  bus: string;
}

/** The lane's arguments file, in the session's scratch directory, which no lane binds. */
export const LANE_ARGS_FILE = 'bwrap.args';

/** The flags every lane starts with, before its mounts. */
export const LANE_FLAGS = ['--unshare-pid', '--unshare-ipc', '--die-with-parent'];

/** The directories of a session's scratch: its /tmp and its home directory. */
export const SCRATCH_DIRS = { tmp: 'tmp', home: 'home' } as const;

/**
 * bwrap's options for a lane, up to the command: what its arguments file
 * holds. `scratch` is the session's scratch directory, whose tmp and home
 * become the lane's /tmp and home directory.
 */
export function bwrapOptions(binds: readonly Bind[], home: string, scratch: string, env: Record<string, string>, cwd: string): string[] {
  const out = [...LANE_FLAGS];
  const system = binds.filter((b) => b.source === 'system');
  for (const b of system) {
    if (b.link !== undefined) out.push('--symlink', b.link, b.path);
    else out.push(b.optional ? '--ro-bind-try' : '--ro-bind', b.path, b.path);
  }
  out.push('--dev', '/dev', '--proc', '/proc', '--bind', `${scratch}/${SCRATCH_DIRS.tmp}`, '/tmp', '--bind', `${scratch}/${SCRATCH_DIRS.home}`, home);
  for (const b of normalizeBinds(binds.filter((x) => x.source !== 'system'))) {
    if (b.link !== undefined) {
      out.push('--symlink', b.link, b.at ?? b.path);
      continue;
    }
    const flag = b.mode === 'rw' ? '--bind' : '--ro-bind';
    out.push(b.optional ? `${flag}-try` : flag, b.path, b.at ?? b.path);
  }
  for (const k of Object.keys(env).sort()) out.push('--setenv', k, env[k]!);
  out.push('--chdir', cwd);
  return out;
}

/** The bwrap command as if its options were on the command line, without the shell that keeps TERM: what plan prints. */
export function bwrapArgs(binds: readonly Bind[], home: string, scratch: string, env: Record<string, string>, cwd: string, argv: readonly string[]): string[] {
  return [...bwrapOptions(binds, home, scratch, env, cwd), '--', ...argv];
}

/** The lane's arguments file's content: bwrap's options, each ended by a NUL. */
export function laneArgsText(options: readonly string[]): string {
  for (const o of options) if (o.includes('\0')) throw new Error(`a lane's bwrap option contains a NUL: ${JSON.stringify(o)}`);
  return options.map((o) => `${o}\0`).join('');
}

/**
 * The argv a session's pane runs: the shell that keeps TERM, then bwrap with
 * its options from the arguments file. Its length does not grow with what
 * the lane binds.
 */
export function laneArgv(bwrap: string, argsFile: string, argv: readonly string[], keyring?: KeyringProxy): string[] {
  if (keyring) return ['sh', '-c', LANE_KEYRING_SHELL, bwrap, argsFile, keyring.proxy, keyring.socket, keyring.bus, ...argv];
  return ['sh', '-c', LANE_SHELL, bwrap, argsFile, ...argv];
}

const strip = (p: string) => (p.length > 1 ? p.replace(/\/+$/, '') : p);

/** True when b is a or lies under it. */
export function within(b: string, a: string): boolean {
  const x = strip(a);
  const y = strip(b);
  return y === x || y.startsWith(x === '/' ? '/' : `${x}/`);
}

/**
 * The binds in mount order: parents before children, so a more specific
 * bind wins. A path named twice is bound once, read-write if either asks
 * for it. A read-only bind inside a read-write one stays: that is how a
 * worktree's .git file and git's pointers in its git directory stay
 * read-only inside a worktree the lane writes.
 */
export function normalizeBinds(binds: readonly Bind[]): Bind[] {
  const by = new Map<string, Bind>();
  for (const b of binds) {
    const at = strip(b.at ?? b.path);
    const prev = by.get(at);
    if (!prev) by.set(at, { ...b, at });
    else if (b.mode === 'rw' && prev.mode === 'ro') by.set(at, { ...b, at, optional: prev.optional && b.optional });
  }
  return [...by.values()].sort((a, b) => (a.at! < b.at! ? -1 : a.at! > b.at! ? 1 : 0));
}

/**
 * A workspace's directory under the spool, status, and lanes directories. A
 * name made of letters, digits, '.', '_', and '-' (not starting with '_' or
 * '.') is its own directory; any other is '_' and its UTF-8 bytes in hex,
 * which no plain name can be.
 */
export function laneDirName(client: string): string {
  if (/^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(client)) return client;
  return `_${Buffer.from(client, 'utf8').toString('hex')}`;
}

// ---------------------------------------------------------------- preferences

export interface LanePath {
  path: string;
  mode: BindMode;
}

/** Entries of lanes.shared or lanes.paths: one per line or comma, each a path with an optional :ro or :rw. */
export function parseLanePaths(value: string): LanePath[] {
  return value.split(/[,\n]/).map((s) => s.trim()).filter(Boolean).map((s) => {
    const m = /^(.*?):(ro|rw)$/.exec(s);
    return m ? { path: m[1]!, mode: m[2] as BindMode } : { path: s, mode: 'ro' };
  });
}

export function formatLanePaths(paths: readonly LanePath[]): string {
  return paths.map((p) => (p.mode === 'rw' ? `${p.path}:rw` : p.path)).join('\n');
}

/** lanes.scratch's form: one absolute path, or one under ~; where it lies is checked against the database when it is set. */
export function checkScratchRoot(value: string): string {
  const v = value.trim();
  if (!v) throw new Error('lanes.scratch is one directory, such as /var/tmp/callboard-scratch; to go back to the default, use callboard pref unset lanes.scratch');
  if (!/^(~(\/|$)|\/)/.test(v)) throw new Error(`lanes.scratch: ${v} is not an absolute path or one under ~`);
  if (/[\u0000-\u001f\u007f,]/.test(v)) throw new Error(`lanes.scratch: ${JSON.stringify(v)} names more than one directory or contains control characters; it is one directory`);
  return v;
}

/** Variables a lane sets itself: lanes.env may not name them. */
export const RESERVED_ENV = /^(HOME|TMPDIR|TERM|CALLBOARD_.*|CLAUDE_CONFIG_DIR|CODEX_HOME|FAKE_PROFILE)$/;

/** Entries of lanes.env: NAME=value, one per line. */
export function parseLaneEnv(value: string): [string, string][] {
  return value.split('\n').map((l) => l.trim()).filter(Boolean).map((l) => {
    const i = l.indexOf('=');
    return [i < 0 ? l : l.slice(0, i), i < 0 ? '' : l.slice(i + 1)];
  });
}

/** Checks a lanes.shared or lanes.paths value's form; the paths themselves are checked against the database when it is set. */
export function checkLanePaths(key: string, value: string, o: { rw: boolean }): string {
  const paths = parseLanePaths(value);
  if (!paths.length) throw new Error(`${key} is one or more paths, one per line or comma-separated, such as ~/.cargo/bin; to remove it, use callboard pref unset`);
  if (paths.length > 50) throw new Error(`${key} holds at most 50 paths`);
  for (const p of paths) {
    if (!/^(~(\/|$)|\/)/.test(p.path)) throw new Error(`${key}: ${p.path} is not an absolute path or one under ~`);
    if (/[\u0000-\u001f\u007f]/.test(p.path)) throw new Error(`${key}: ${JSON.stringify(p.path)} contains control characters`);
    if (p.mode === 'rw' && !o.rw) throw new Error(`${key}: every lane sees these paths read-only, so ${p.path}:rw is refused; a path one workspace's sessions write goes in that workspace's lanes.paths`);
  }
  return formatLanePaths(paths);
}

export function checkLaneEnv(value: string): string {
  const vars = parseLaneEnv(value.replace(/\r\n?/g, '\n'));
  if (!vars.length) throw new Error('lanes.env is one or more NAME=value lines; to remove it, use callboard pref unset');
  const seen = new Set<string>();
  for (const [k, v] of vars) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(k)) throw new Error(`lanes.env: "${k}" is not a variable name; each line is NAME=value`);
    if (RESERVED_ENV.test(k)) throw new Error(`lanes.env: ${k} is set by Callboard in every lane, so the lane's own value stands`);
    if (seen.has(k)) throw new Error(`lanes.env names ${k} twice`);
    seen.add(k);
    if (/[\u0000-\u001f\u007f]/.test(v)) throw new Error(`lanes.env: ${k}'s value contains control characters`);
  }
  return vars.map(([k, v]) => `${k}=${v}`).join('\n');
}

/** lanes.env as its readers may see it: the names, never the values, which may be tokens. */
export function maskLaneEnv(value: string): string {
  const names = parseLaneEnv(value).map(([k]) => k);
  return `${names.join(', ')} (values shown only in your own callboard pref show --workspace <workspace>)`;
}

/**
 * Why a path cannot go in a lane, or null. `forbidden` lists the paths the
 * lane must not see (the database's home, and other workspaces' repositories
 * and profiles), with what each is. A path is refused when it is the home
 * directory or one of its parents, or when it holds or lies inside a
 * forbidden path.
 */
export function laneRefusal(path: string, o: { home: string; forbidden: readonly { path: string; what: string }[] }): string | null {
  if (within(o.home, path)) return `${path} is your home directory${strip(path) === strip(o.home) ? '' : ' or holds it'}; name the directories under it the lane needs`;
  for (const f of o.forbidden) {
    if (within(path, f.path)) return `${path} is inside ${f.what} (${f.path})`;
    if (within(f.path, path)) return `${path} holds ${f.what} (${f.path})`;
  }
  return null;
}

/** What a lane cannot do without credentials, as plan, lanes show, and the briefing say it. */
export function credentialsNote(client: string): string {
  return `no credentials: the lane binds no ~/.ssh, ~/.config/gh, or git credential helper, so its sessions cannot push or open PRs. `
    + `To let them, bind a credential of workspace ${client}'s own: callboard pref set --workspace ${client} lanes.paths <path>`;
}
