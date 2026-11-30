// tmux runtime adapter. Each participant runs in its own tmux session, so
// harness processes survive a Callboard restart and the developer can attach
// and answer in the native TUI.
import { execFileSync, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import type { DeliveryResult, LaunchCommand, RuntimeAdapter, SessionInfo } from './types.ts';

function tmux(args: string[], input?: string): string {
  try {
    return execFileSync('tmux', args, {
      encoding: 'utf8',
      input,
      stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'],
    });
  } catch (e) {
    const err = e as { stderr?: string };
    throw new Error(`tmux ${args[0]}: ${(err.stderr ?? '').trim() || (e as Error).message.split('\n')[0]}`);
  }
}

function sleepMs(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

// Markers observed in Claude Code 2.1.332 and Codex 0.164.0 (see
// docs/adapter-evaluation.md). A screen with any of these is not idle.
const BUSY = [/esc to interrupt/i];
const DIALOG = [
  /^\s*[❯›>]\s*1\.\s/m, // numbered selection menu: permission, trust, theme
  /Do you want to proceed\?/,
  /Would you like to run the following command\?/,
  /Trust this folder\?/,
  /Do you trust the files in this folder\?/,
  /Press enter to confirm or esc to cancel/,
  /Esc to cancel/,
];

// eslint-disable-next-line no-control-regex
const SGR = /\x1b\[[0-9;:]*m/g;

export function stripSgr(s: string): string {
  return s.replace(SGR, '');
}

/**
 * Text in the harness's input box, or null when no input box is visible.
 * The input box is the last line that starts with ❯ (Claude Code) or ›
 * (Codex); earlier such lines are submitted messages. Dim text is a
 * placeholder, not a draft (observed in Codex 0.164.0).
 */
export function composerDraft(raw: string): string | null {
  const lines = raw.split('\n');
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i]!;
    const plain = stripSgr(line);
    const m = /^\s*[❯›]/.exec(plain);
    if (!m) continue;
    // Drop dim spans (SGR 2 ... reset), then the marker, then remaining codes.
    const undimmed = line.replace(/\x1b\[(?:[0-9;]*;)?2m[\s\S]*?(?=\x1b\[(?:0|22)?m|$)/g, '');
    const text = stripSgr(undimmed).replace(/^\s*[❯›]/, '').replace(/[\s\u00a0]+/g, ' ').trim();
    return text;
  }
  return null;
}

/** The width Callboard starts a session's tmux window at; attaching a terminal may change it. */
export const SESSION_COLS = 200;

export class TmuxAdapter implements RuntimeAdapter {
  readonly name = 'tmux';

  launch(ref: string, launchId: number, cmd: LaunchCommand): string {
    const argv = [
      'env',
      ...cmd.unset.flatMap((k) => ['-u', k]),
      ...Object.entries(cmd.env).map(([k, v]) => `${k}=${v}`),
      ...cmd.argv,
    ];
    // Create the session with a placeholder, keep dead panes so a failed
    // harness leaves its exit status and output, stamp the launch ID, then
    // start the harness.
    // If anything after creation fails, remove the half-made session.
    const cleanup = () => spawnSync('tmux', ['kill-session', '-t', `=${ref}`]);
    try {
      this.create(ref, launchId, cmd, argv);
    } catch (e) {
      if (!/duplicate session/.test((e as Error).message)) cleanup();
      throw e;
    }
    const info = this.inspect(ref);
    if (!info) throw new Error(`tmux session ${ref} vanished right after launch`);
    return info.tag;
  }

  private create(ref: string, launchId: number, cmd: LaunchCommand, argv: string[]): void {
    tmux([
      'new-session', '-d', '-s', ref, '-x', String(SESSION_COLS), '-y', '50', '-c', cmd.cwd, 'sleep', '86400',
      // The session was just created under this exact name, so a bare target is safe here.
      ';', 'set-option', '-t', ref, 'remain-on-exit', 'on',
      ';', 'set-option', '-t', ref, '@callboard_launch', String(launchId),
    ]);
    tmux(['respawn-pane', '-k', '-t', `=${ref}:`, '-c', cmd.cwd, '--', ...argv]);
  }

  inspect(ref: string): SessionInfo | null {
    let line: string;
    try {
      line = tmux([
        'display-message', '-p', '-t', `=${ref}:`,
        '#{session_created}\t#{@callboard_launch}\t#{pane_dead}\t#{pane_dead_status}\t#{pane_width}',
      ]).trim();
    } catch {
      return null;
    }
    const [created, launch, dead, status, width] = line.split('\t');
    let raw = '';
    try {
      // -e keeps colours, which tell a dim placeholder from typed text.
      // A dead pane's last output may already be in history; include it.
      raw = tmux(['capture-pane', '-p', '-e', ...(dead === '1' ? ['-S', '-200'] : []), '-t', `=${ref}:`]);
    } catch {
      raw = '';
    }
    const screen = stripSgr(raw);
    return {
      tag: created ?? '',
      launchId: launch ? Number(launch) : null,
      alive: dead !== '1',
      exitStatus: dead === '1' && status ? Number(status) : null,
      screen,
      rawScreen: raw,
      ...(width && Number(width) > 0 ? { width: Number(width) } : {}),
    };
  }

  screenLooksIdle(info: SessionInfo): { idle: boolean; why: string } {
    if (!info.alive) return { idle: false, why: 'session exited' };
    for (const re of BUSY) if (re.test(info.screen)) return { idle: false, why: 'harness shows it is working' };
    for (const re of DIALOG) if (re.test(info.screen)) return { idle: false, why: 'harness shows a dialog or permission prompt' };
    const draft = composerDraft(info.rawScreen);
    if (draft === null) return { idle: false, why: 'no input prompt visible' };
    if (draft) return { idle: false, why: `input box holds unsent text ("${draft.slice(0, 40)}")` };
    return { idle: true, why: 'empty input prompt with no dialog' };
  }

  /** Screen must be unchanged across a short interval as well as idle. */
  settledIdle(ref: string): { idle: boolean; why: string; info: SessionInfo | null } {
    const a = this.inspect(ref);
    if (!a) return { idle: false, why: 'session not found', info: null };
    const first = this.screenLooksIdle(a);
    if (!first.idle) return { ...first, info: a };
    sleepMs(800);
    const b = this.inspect(ref);
    if (!b || b.tag !== a.tag) return { idle: false, why: 'session changed', info: b };
    if (b.screen !== a.screen) return { idle: false, why: 'screen still changing', info: b };
    return { ...this.screenLooksIdle(b), info: b };
  }

  deliver(ref: string, text: string): DeliveryResult {
    const buf = `callboard-${process.pid}-${randomBytes(4).toString('hex')}`;
    try {
      tmux(['load-buffer', '-b', buf, '-'], text);
      // -p: bracketed paste, so newlines do not submit early.
      tmux(['paste-buffer', '-p', '-d', '-b', buf, '-t', `=${ref}:`]);
      sleepMs(400);
      tmux(['send-keys', '-t', `=${ref}:`, 'Enter']);
      return { accepted: true, detail: 'pasted and submitted' };
    } catch (e) {
      spawnSync('tmux', ['delete-buffer', '-b', buf]);
      return { accepted: false, detail: (e as Error).message.split('\n')[0] ?? 'tmux error' };
    }
  }

  /** Types keys as keystrokes: no bracketed paste and no Enter, as a person picks a menu option. */
  press(ref: string, keys: string): DeliveryResult {
    try {
      tmux(['send-keys', '-t', `=${ref}:`, '-l', keys]);
      return { accepted: true, detail: 'typed' };
    } catch (e) {
      return { accepted: false, detail: (e as Error).message.split('\n')[0] ?? 'tmux error' };
    }
  }

  attachCommand(ref: string): string {
    return `tmux attach -t '=${ref}'`;
  }

  kill(ref: string): void {
    spawnSync('tmux', ['kill-session', '-t', `=${ref}`]);
  }

  /**
   * Every tmux session on the server: the process ID of its first pane, and
   * its working directory. Empty when no server runs.
   */
  sessions(): Map<string, { pid: number | null; path: string }> {
    const out = new Map<string, { pid: number | null; path: string }>();
    const r = spawnSync('tmux', ['list-panes', '-a', '-F', '#{session_name}\t#{pane_pid}\t#{session_path}'], { encoding: 'utf8' });
    for (const line of (r.stdout ?? '').split('\n')) {
      const [name, pid, path] = line.split('\t');
      if (name && !out.has(name)) out.set(name, { pid: pid ? Number(pid) : null, path: path ?? '' });
    }
    return out;
  }
}
