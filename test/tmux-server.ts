// The tmux server of a test environment. Each Callboard home a test makes
// runs its sessions on a server of its own (tmux -L cb-test-<tag>), so
// nothing a test does reaches the developer's sessions, and tests do not
// queue behind each other's tmux commands. test/helpers.ts starts and kills
// them; test/run.ts and test/leftovers.check.ts sweep and check them.
import { spawnSync } from 'node:child_process';
import { rmSync } from 'node:fs';
import { join } from 'node:path';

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
