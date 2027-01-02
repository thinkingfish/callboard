// The simulated world one run happens in: a temp directory with a real git
// repository (the bridge installed), a Callboard home, harness profiles, a
// scripted gh, the virtual clock, the simulated runtime, its sessions'
// actors, and the developer. Callboard itself is the real code, called in
// this process: the engine's tick, and the CLI's commands through main().
import { execFileSync } from '../../src/spawn.ts';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { type ClockSource, useClockSource } from '../../src/clock.ts';
import { type DB, openDb } from '../../src/db.ts';
import { dbPath } from '../../src/paths.ts';
import { runInProcess } from '../inprocess.ts';
import type { Ctx } from '../../src/engine.ts';
import type { TmuxAdapter } from '../../src/adapters/tmux.ts';
import { meminfo, pressureFile } from '../helpers.ts';
import { ownRoot } from '../place.ts';

export const ROOT = resolve(import.meta.dirname, '..', '..');

/** When every run starts, on the virtual clock: 2026-12-01 09:00 in the developer's time zone (UTC−8). */
export const START_MS = Date.parse('2026-12-01T17:00:00.000Z');

/**
 * The virtual clock. Time moves only when the simulator moves it, and every
 * reading moves it on by a millisecond, so no two things Callboard records
 * share a time: Callboard orders hook events and spool entries by time, and
 * in a real run two of them never land in the same millisecond by accident
 * often enough to matter. A wait (sleepSync) hands control to the
 * scheduler, which may let the rest of the world act while Callboard waits.
 */
export class SimClock implements ClockSource {
  t = START_MS;
  onSleep: ((ms: number) => void) | null = null;

  nowMs(): number {
    return this.t++;
  }

  sleep(ms: number): void {
    this.t += ms;
    this.onSleep?.(ms);
  }

  advance(ms: number): void {
    this.t += ms;
  }

  iso(): string {
    return new Date(this.t).toISOString();
  }
}

/** The identity a session Callboard launched carries in its environment. */
export interface Caller {
  participant: string;
  task: string;
  launch: string;
}

export interface CliResult {
  code: number;
  out: string;
}

const IDENTITY = ['CALLBOARD_PARTICIPANT', 'CALLBOARD_TASK', 'CALLBOARD_LAUNCH'] as const;

/**
 * Runs one callboard command in this process, through the CLI's own main()
 * (test/inprocess.ts), in the world's environment. A caller runs it as that
 * session (its environment carries the session's identity); without one it
 * is the developer's.
 */
export function runCli(argv: string[], o: { cwd: string; caller?: Caller | null; stdin?: string; adapter: TmuxAdapter; db?: DB }): CliResult {
  const env = { ...process.env };
  for (const k of IDENTITY) delete env[k];
  if (o.caller) {
    env['CALLBOARD_PARTICIPANT'] = o.caller.participant;
    env['CALLBOARD_TASK'] = o.caller.task;
    env['CALLBOARD_LAUNCH'] = o.caller.launch;
  }
  // An agent's command opens no database of its own here: what it may open is the CLI's to decide.
  const r = runInProcess(argv, { cwd: o.cwd, env, ...(o.stdin !== undefined ? { stdin: o.stdin } : {}), adapter: o.adapter, ...(o.caller || !o.db ? {} : { db: o.db }) });
  // The simulator runs commands only where they can run; as on main, a missing directory is its own bug.
  if (r.status === null) throw new Error(`callboard ${argv.join(' ')}: ${o.cwd} cannot be entered`);
  return { code: r.status, out: r.out };
}

/** Where a run's files go: npm test's root, or one of this process's own, which its workers share (test/place.ts). */
export function simTempRoot(): string {
  return ownRoot();
}

export interface Paths {
  dir: string;
  home: string;
  repo: string;
  tmp: string;
  profiles: { claude: string; codex: string };
  ghDir: string;
  ghBin: string;
}

const ENV_KEYS = ['CALLBOARD_HOME', 'TMPDIR', 'CALLBOARD_MEMINFO', 'CALLBOARD_PRESSURE', 'CALLBOARD_MOUNTS', 'CALLBOARD_SHM', 'PATH', 'SIM_GH_DIR',
  'CALLBOARD_PROC_NET_UNIX', 'CALLBOARD_TEST_CLOCK', 'CALLBOARD_GITHUB_WAIT_MS', 'GIT_ALLOW_PROTOCOL', 'CALLBOARD_CRASH_AT', 'CALLBOARD_CRASH_ROLE', 'GIT_AUTHOR_DATE', 'GIT_COMMITTER_DATE', ...IDENTITY] as const;

/**
 * The scripted gh: it answers only what Callboard asks, from files the
 * simulator writes in SIM_GH_DIR, in sh so a call costs a few milliseconds.
 *   gh repo view <slug> --json visibility   visibility (PRIVATE unless told)
 *   gh api user                             {"login":"dev"}
 *   gh pr view <url>/pull/<n> --json ...    pr-<n>.json, its head (@ORIGIN@) read from origin/feat/demo, with the
 *                                           title, body, and isDraft the commands below left (text-<n>.json)
 *   gh pr create ...                        opens PR #<next> (1 unless told) from pr-template.json,
 *                                           and says so in created, which the simulator's GitHub adopts
 *   gh pr list ...                          [], as before Callboard's first PR
 *   gh pr edit ...                          sets its title and body
 *   gh pr ready <url>                       clears isDraft
 *   gh api repos/.../git/ref/heads/<b>      the head of <b> in the bare origin Callboard pushes to
 */
const GH = `#!/bin/sh
# What a create, an edit, or a ready leaves of the PR's text: JSON members, which pr view adds to its answer.
text() {
  node -e 'const fs = require("fs"); const [f, cmd, ...a] = process.argv.slice(1);
    const o = (n) => (a.includes(n) ? a[a.indexOf(n) + 1] : undefined);
    const t = cmd === "create" ? { isDraft: a.includes("--draft") } : JSON.parse("{" + fs.readFileSync(f, "utf8") + "}");
    if (o("--title") !== undefined) t.title = o("--title");
    if (o("--body") !== undefined) t.body = o("--body");
    if (o("--body-file") !== undefined) t.body = fs.readFileSync(o("--body-file"), "utf8");
    if (cmd === "ready") t.isDraft = false;
    fs.writeFileSync(f + ".tmp", JSON.stringify(t).slice(1, -1)); fs.renameSync(f + ".tmp", f);' "$@"
}
d="$SIM_GH_DIR"
printf '%s\\n' "$*" >> "$d/calls.log"
case "$1 $2" in
  "repo view") printf '{"visibility":"%s"}\\n' "$(cat "$d/visibility" 2>/dev/null || echo PRIVATE)" ;;
  "api user") echo '{"login":"dev"}' ;;
  "pr view")
    n=$(printf '%s' "$3" | sed -n 's|.*/pull/\\([0-9]*\\).*|\\1|p')
    head=$(git -C "$d/../repo" rev-parse refs/remotes/origin/feat/demo 2>/dev/null)
    if [ -n "$n" ] && [ -f "$d/pr-$n.json" ]; then
      s=$(sed "s|@ORIGIN@|$head|" "$d/pr-$n.json")
      if [ -f "$d/text-$n.json" ]; then printf '%s,' "\${s%?}"; cat "$d/text-$n.json"; echo '}'; else printf '%s\\n' "$s"; fi
    else echo "no pull requests found for $3" >&2; exit 1; fi ;;
  "pr create")
    n=$(cat "$d/next" 2>/dev/null || echo 1)
    cp "$d/pr-template.json" "$d/pr-$n.json"
    text "$d/text-$n.json" create "$@"
    echo "$n" > "$d/created"
    echo "https://github.com/acme/demo/pull/$n" ;;
  "pr edit"|"pr ready")
    text "$d/text-\${3##*/}.json" "$2" "$@"
    echo "$3" ;;
  "pr list") echo '[]' ;;
  "api repos/"*)
    b=$(printf '%s' "$2" | sed -n 's|^repos/[^/]*/[^/]*/git/ref/heads/||p')
    git -C "$d/../origin.git" rev-parse --verify --quiet "refs/heads/$b" || { echo "gh: Not Found (HTTP 404)" >&2; exit 1; } ;;
  *) echo "sim gh: unsupported: $*" >&2; exit 1 ;;
esac
`;

function git(cwd: string, args: string[], env?: NodeJS.ProcessEnv): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: env ?? process.env }).trim();
}

/** A fresh directory with the repository, home, profiles, and gh a run needs. */
export function makePaths(): Paths {
  const dir = mkdtempSync(join(simTempRoot(), 'cb-sim-'));
  const p: Paths = {
    dir,
    home: join(dir, 'home'),
    repo: join(dir, 'repo'),
    tmp: join(dir, 'tmp'),
    profiles: { claude: join(dir, 'profile-claude'), codex: join(dir, 'profile-codex') },
    ghDir: join(dir, 'gh'),
    ghBin: join(dir, 'gh-bin'),
  };
  for (const d of [p.repo, p.tmp, p.profiles.claude, p.profiles.codex, p.ghDir, p.ghBin]) mkdirSync(d, { recursive: true });
  writeFileSync(join(p.ghBin, 'gh'), GH);
  chmodSync(join(p.ghBin, 'gh'), 0o755);
  writeFileSync(join(p.ghDir, 'calls.log'), '');
  writeFileSync(join(dir, 'proc-meminfo'), meminfo({ available: 64, total: 96 }));
  writeFileSync(join(dir, 'proc-pressure'), pressureFile(0));
  writeFileSync(join(dir, 'proc-mounts'), '');
  // Fixed dates, so the repository's commits are the same in every run.
  const env = { ...process.env, GIT_AUTHOR_DATE: '2026-12-01T09:00:00-0800', GIT_COMMITTER_DATE: '2026-12-01T09:00:00-0800' };
  git(p.repo, ['init', '-q', '-b', 'main']);
  git(p.repo, ['config', 'user.email', 'sim@example.invalid']);
  git(p.repo, ['config', 'user.name', 'Sim']);
  writeFileSync(join(p.repo, 'spec.md'), 'milestone spec\n');
  git(p.repo, ['add', '.']);
  git(p.repo, ['commit', '-qm', 'init'], env);
  execFileSync('bash', [join(ROOT, 'bridge', 'install.sh')], { cwd: p.repo, stdio: 'pipe' });
  git(p.repo, ['remote', 'add', 'origin', 'https://github.com/acme/demo.git']);
  // Callboard's pushes go to a bare repository; origin still reads as GitHub's.
  git(dir, ['init', '-q', '--bare', join(dir, 'origin.git')]);
  git(p.repo, ['config', `url.${join(dir, 'origin.git')}.pushInsteadOf`, 'https://github.com/acme/demo.git']);
  // Published, as a branch's base is where a PR can be opened: main moves here alone from then on.
  git(p.repo, ['push', '-q', 'origin', 'main']);
  return p;
}

/** Points this process at a run's world: its home, temp directory, memory files, gh, and clock. Returns what puts it back. */
export function enterWorld(p: Paths, clock: SimClock): () => void {
  const saved = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
  for (const k of ['CALLBOARD_TEST_CLOCK', 'CALLBOARD_CRASH_AT', 'CALLBOARD_CRASH_ROLE', ...IDENTITY]) delete process.env[k];
  process.env['CALLBOARD_HOME'] = p.home;
  // Real time decides nothing in a run: a pass waits for the scripted gh however long it takes.
  process.env['CALLBOARD_GITHUB_WAIT_MS'] = String(60 * 60_000);
  // origin's URL is GitHub's: a fetch or ls-remote of it fails at once, and never waits on the real network. Pushes go to a file.
  process.env['GIT_ALLOW_PROTOCOL'] = 'file';
  process.env['TMPDIR'] = p.tmp;
  process.env['CALLBOARD_MEMINFO'] = join(p.dir, 'proc-meminfo');
  process.env['CALLBOARD_PRESSURE'] = join(p.dir, 'proc-pressure');
  process.env['CALLBOARD_MOUNTS'] = join(p.dir, 'proc-mounts');
  process.env['CALLBOARD_SHM'] = join(p.dir, 'no-shm');
  process.env['PATH'] = `${p.ghBin}:${saved['PATH'] ?? '/usr/bin:/bin'}`;
  process.env['SIM_GH_DIR'] = p.ghDir;
  useClockSource(clock);
  return () => {
    useClockSource(null);
    for (const k of ENV_KEYS) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  };
}

export function openWorldDb(): DB {
  return openDb(dbPath());
}

export function removePaths(p: Paths): void {
  rmSync(p.dir, { recursive: true, force: true });
}

/** The git environment for a commit made at the virtual time now, so commits are the same in every run of a seed. */
export function gitEnvAt(clock: SimClock): NodeJS.ProcessEnv {
  const at = `@${Math.floor(clock.t / 1000)} -0800`;
  return { ...process.env, GIT_AUTHOR_DATE: at, GIT_COMMITTER_DATE: at };
}

export function gitIn(cwd: string, args: string[], env?: NodeJS.ProcessEnv): string {
  return git(cwd, args, env);
}

export type { Ctx };
