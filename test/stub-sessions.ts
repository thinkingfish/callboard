// A Callboard home in this process with a stub for tmux: sessions that are
// only records, whose harness exits at startup while the network is down.
// For what a pass does about sessions, with no tmux and no agent.
import { execFileSync } from '../src/spawn.ts';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { openDb, type DB } from '../src/db.ts';
import { run } from '../src/store.ts';
import type { Ctx } from '../src/engine.ts';
import type { TmuxAdapter } from '../src/adapters/tmux.ts';
import type { LaunchCommand } from '../src/adapters/types.ts';
import { frozenClock, meminfo, pressureFile, tempDir, type Cleanup } from './helpers.ts';

/** What Codex 0.179 says as it exits when it cannot reach its service. */
export const NO_SERVICE = 'Error: account/read failed: account/read failed: workspace routing discovery timed out (code -32603)';

export interface Pane { launchId: number; alive: boolean; screen: string; argv: string[] }

export interface StubWorld {
  c: Ctx; db: DB; home: string; repo: string; profile: string;
  /** Whether a harness that starts exits at once, as Codex does with no network. */
  net: { down: boolean; /** Whether tmux refuses to make a session at all. */ refuses?: boolean };
  /** The sessions there are, by name. */
  panes: Map<string, Pane>;
  /** What Callboard typed, and into which session. */
  typed: { ref: string; text: string }[];
  advance: (ms: number) => void;
  memory: (available: number) => void;
}

/** Workspace acme, its fake harness bound to a profile, with initiative demo, delivery on, and a repository with one commit. */
export function stubWorld(t: Cleanup): StubWorld {
  const home = tempDir(t);
  const { advance } = frozenClock(t, home);
  const set = { CALLBOARD_HOME: home, TMPDIR: home, CALLBOARD_MEMINFO: join(home, 'meminfo'), CALLBOARD_PRESSURE: join(home, 'pressure'), CALLBOARD_MOUNTS: join(home, 'mounts'), CALLBOARD_PARTICIPANT: undefined };
  const before = Object.fromEntries(Object.keys(set).map((k) => [k, process.env[k]]));
  const apply = (env: Record<string, string | undefined>) => Object.entries(env).forEach(([k, v]) => (v === undefined ? delete process.env[k] : (process.env[k] = v)));
  apply(set);
  t.after(() => apply(before));
  writeFileSync(join(home, 'mounts'), '');
  writeFileSync(join(home, 'pressure'), pressureFile(0));
  const memory = (available: number) => writeFileSync(join(home, 'meminfo'), meminfo({ available, total: 96 }));
  memory(64);
  const repo = join(home, 'repo');
  execFileSync('git', ['init', '-q', '-b', 'main', repo]);
  execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.invalid', 'commit', '-q', '--allow-empty', '-m', 'init'], { cwd: repo });
  const profile = join(home, 'profile');
  mkdirSync(profile);
  const db = openDb(join(home, 'callboard.db'));
  t.after(() => db.close());
  const at = new Date(0).toISOString();
  run(db, "INSERT INTO clients (name, fake_profile) VALUES ('acme', ?)", profile);
  run(db, "INSERT INTO initiatives (id, name, client, delivery, created_at) VALUES ('demo', 'Demo', 'acme', 1, ?)", at);
  const net: StubWorld['net'] = { down: false };
  const panes = new Map<string, Pane>();
  const typed: StubWorld['typed'] = [];
  const info = (ref: string) => {
    const s = panes.get(ref);
    return s ? { tag: 'tag', launchId: s.launchId, alive: s.alive, exitStatus: s.alive ? null : 1, screen: s.screen, rawScreen: s.screen } : null;
  };
  const adapter = {
    name: 'tmux', server: 'cb-test-stub', timeouts: 0, inspect: info, status: info,
    sessions: () => new Map([...panes].map(([ref, s]) => [ref, { ...s, pid: undefined }])),
    absent: (ref: string) => !panes.has(ref), kill: (ref: string) => void panes.delete(ref),
    launch: (ref: string, launchId: number, cmd: LaunchCommand) => {
      if (net.refuses) throw new Error('fork failed: Resource temporarily unavailable');
      panes.set(ref, { launchId, alive: !net.down, screen: net.down ? NO_SERVICE : '❯', argv: cmd.argv });
      return 'tag';
    },
    deliver: (ref: string, text: string) => (typed.push({ ref, text }), { accepted: true, detail: 'pasted and submitted' }),
    commandProblem: () => null, screenLooksIdle: () => ({ idle: true, why: 'idle' }), settledIdle: (ref: string) => ({ idle: true, why: 'idle', info: info(ref) }),
    attachCommand: (ref: string) => `tmux attach -t '=${ref}'`, readCommand: (ref: string) => `tmux capture-pane -t '=${ref}'`,
  } as unknown as TmuxAdapter;
  return { c: { db, adapter, out: () => {} }, db, home, repo, profile, net, panes, typed, advance, memory };
}
