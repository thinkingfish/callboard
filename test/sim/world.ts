// The simulated world one run happens in: a temp directory with a real git
// repository (the bridge installed), a Callboard home, harness profiles, a
// scripted gh, the virtual clock, the simulated runtime, its sessions'
// actors, and the developer. Callboard itself is the real code, called in
// this process: the engine's tick, and the CLI's commands through main().
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { type ClockSource, useClockSource } from '../../src/clock.ts';
import { type DB, openDb } from '../../src/db.ts';
import { dbPath } from '../../src/paths.ts';
import { main } from '../../src/cli.ts';
import type { Ctx } from '../../src/engine.ts';
import type { TmuxAdapter } from '../../src/adapters/tmux.ts';
import { meminfo, pressureFile } from '../helpers.ts';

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

class Exit extends Error {
  code: number;
  constructor(code: number) {
    super(`exit ${code}`);
    this.code = code;
  }
}

const IDENTITY = ['CALLBOARD_PARTICIPANT', 'CALLBOARD_TASK', 'CALLBOARD_LAUNCH'] as const;

/**
 * Runs one callboard command in this process, through the CLI's own main():
 * its lane checks, argument parsing, and handlers. A caller runs it as that
 * session (its environment carries the session's identity); without one it
 * is the developer's. process.exit becomes a thrown Exit, and output is
 * captured instead of printed.
 */
export function runCli(argv: string[], o: { cwd: string; caller?: Caller | null; stdin?: string; adapter: TmuxAdapter; db?: DB }): CliResult {
  const saved = Object.fromEntries(IDENTITY.map((k) => [k, process.env[k]]));
  if (o.caller) {
    process.env['CALLBOARD_PARTICIPANT'] = o.caller.participant;
    process.env['CALLBOARD_TASK'] = o.caller.task;
    process.env['CALLBOARD_LAUNCH'] = o.caller.launch;
  } else {
    for (const k of IDENTITY) delete process.env[k];
  }
  const cwd = process.cwd();
  process.chdir(o.cwd);
  let out = '';
  const write = (s: string | Uint8Array) => {
    out += typeof s === 'string' ? s : Buffer.from(s).toString('utf8');
    return true;
  };
  const stdout = process.stdout.write;
  const stderr = process.stderr.write;
  const exit = process.exit;
  process.stdout.write = write as typeof process.stdout.write;
  process.stderr.write = write as typeof process.stderr.write;
  process.exit = ((code?: number | string | null) => {
    throw new Exit(Number(code ?? 0));
  }) as typeof process.exit;
  process.exitCode = undefined;
  let code = 0;
  try {
    // An agent's command opens no database of its own here: what it may open is the CLI's to decide.
    main(argv, { adapter: o.adapter, stdin: o.stdin, db: o.caller ? undefined : o.db });
    code = Number(process.exitCode ?? 0);
  } catch (e) {
    if (e instanceof Exit) code = e.code;
    else {
      code = 1;
      out += `\n(uncaught) ${(e as Error).stack ?? String(e)}`;
    }
  } finally {
    process.stdout.write = stdout;
    process.stderr.write = stderr;
    process.exit = exit;
    process.exitCode = undefined;
    process.chdir(cwd);
    for (const k of IDENTITY) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  }
  return { code, out };
}

/** Where a run's files go: CALLBOARD_TEST_TMP under npm test, else the system temp directory. */
export function simTempRoot(): string {
  return process.env['CALLBOARD_TEST_TMP'] || tmpdir();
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

const ENV_KEYS = ['CALLBOARD_HOME', 'TMPDIR', 'CALLBOARD_MEMINFO', 'CALLBOARD_PRESSURE', 'CALLBOARD_MOUNTS', 'PATH', 'SIM_GH_DIR',
  'CALLBOARD_TEST_CLOCK', 'CALLBOARD_CRASH_AT', 'CALLBOARD_CRASH_ROLE', 'GIT_AUTHOR_DATE', 'GIT_COMMITTER_DATE', ...IDENTITY] as const;

/**
 * The scripted gh: it answers only what Callboard asks, from files the
 * simulator writes in SIM_GH_DIR, in sh so a call costs a few milliseconds.
 *   gh repo view <slug> --json visibility   visibility (PRIVATE unless told)
 *   gh api user                             {"login":"dev"}
 *   gh pr view <url>/pull/<n> --json ...    pr-<n>.json, its head (@ORIGIN@) read from origin/feat/demo
 *   gh pr create ...                        opens PR #<next> (1 unless told) from pr-template.json,
 *                                           and says so in created, which the simulator's GitHub adopts
 *   gh pr edit ...                          succeeds; the simulator keeps no body
 *   gh api repos/.../git/ref/heads/<b>      the head of <b> in the bare origin Callboard pushes to
 */
const GH = `#!/bin/sh
d="$SIM_GH_DIR"
printf '%s\\n' "$*" >> "$d/calls.log"
case "$1 $2" in
  "repo view") printf '{"visibility":"%s"}\\n' "$(cat "$d/visibility" 2>/dev/null || echo PRIVATE)" ;;
  "api user") echo '{"login":"dev"}' ;;
  "pr view")
    n=$(printf '%s' "$3" | sed -n 's|.*/pull/\\([0-9]*\\).*|\\1|p')
    head=$(git -C "$d/../repo" rev-parse refs/remotes/origin/feat/demo 2>/dev/null)
    if [ -n "$n" ] && [ -f "$d/pr-$n.json" ]; then sed "s|@ORIGIN@|$head|" "$d/pr-$n.json"; else echo "no pull requests found for $3" >&2; exit 1; fi ;;
  "pr create")
    n=$(cat "$d/next" 2>/dev/null || echo 1)
    cp "$d/pr-template.json" "$d/pr-$n.json"
    echo "$n" > "$d/created"
    echo "https://github.com/acme/demo/pull/$n" ;;
  "pr edit") echo "$3" ;;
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
  return p;
}

/** Points this process at a run's world: its home, temp directory, memory files, gh, and clock. Returns what puts it back. */
export function enterWorld(p: Paths, clock: SimClock): () => void {
  const saved = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
  for (const k of ['CALLBOARD_TEST_CLOCK', 'CALLBOARD_CRASH_AT', 'CALLBOARD_CRASH_ROLE', ...IDENTITY]) delete process.env[k];
  process.env['CALLBOARD_HOME'] = p.home;
  process.env['TMPDIR'] = p.tmp;
  process.env['CALLBOARD_MEMINFO'] = join(p.dir, 'proc-meminfo');
  process.env['CALLBOARD_PRESSURE'] = join(p.dir, 'proc-pressure');
  process.env['CALLBOARD_MOUNTS'] = join(p.dir, 'proc-mounts');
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
