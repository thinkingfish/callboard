// The simulated tmux, below the adapter: it answers the commands Callboard
// runs, as tmux 3.6 does, from the simulated sessions, so all that the real
// adapter does about a tmux that gives no answer runs in the simulator.
//
// What can go wrong with it. Between any two commands:
//   stopped    its server answers nothing. Each command takes the adapter's
//              whole limit. What it asked for is kept, and happens in order
//              once the server goes on; only load-buffer leaves nothing
//              (measured in docs/journal/2026-12-27-tmux-timeouts.md).
//   unlinked   its socket file is gone, as a cleanup of /tmp leaves it, and
//              it runs on. A new session starts a new server, as next.
//   replaced   another server took the path, and the first runs on.
// Between two passes, as when the watcher was started again:
//   nowhere    the watcher looks at another socket path, with no server.
//   elsewhere  the watcher looks at another path, where another server is.
//
// The watcher and the developer's commands are two processes, so each has an
// adapter of its own, with its own pause after a timeout, and only the
// watcher's looks elsewhere. A third, for the simulator's own questions,
// always sees the sessions as they are, and no trouble begins at its calls.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type spawnSync } from '../../src/spawn.ts';
import { TmuxAdapter } from '../../src/adapters/tmux.ts';
import type { DeliveryResult, LaunchCommand, StartedSession } from '../../src/adapters/types.ts';
import type { Actor } from './harness.ts';
import type { RuntimeHost } from './runtime.ts';

export type TmuxTrouble = 'stopped' | 'unlinked' | 'replaced' | 'nowhere' | 'elsewhere';
/** Those that can begin inside a pass: one process looks at one place. */
export const SUDDEN: readonly TmuxTrouble[] = ['stopped', 'unlinked', 'replaced'];
export type Who = 'watcher' | 'developer' | 'observer';

interface Session {
  ref: string;
  tag: string;
  launchId: number;
  /** Null while the pane runs the placeholder a launch makes the session with. */
  actor: Actor | null;
}

interface Server {
  path: string;
  pid: number;
  inode: number;
  sessions: Map<string, Session>;
}

/** A prompt or /exit Callboard asked tmux to paste into a session. */
export interface Asked {
  ref: string;
  launchId: number;
  text: string;
  by: Who;
  /** In the world's order. */
  seq: number;
  /** Whether tmux answered, from the paste to the Enter; null while it is under way. */
  answered: boolean | null;
  /** Tells the checks made as Callboard types whether it was typed. */
  done: (accepted: boolean) => void;
}

/** A text that reached a session, which may be long after it was asked for. */
export interface Arrival {
  ref: string;
  launchId: number;
  text: string;
  by: Who;
  seq: number;
}

type Result = ReturnType<typeof spawnSync>;
const result = (status: number, stdout: string, stderr: string): Result => ({ status, stdout, stderr, pid: 1, output: [], signal: null });
const ok = (stdout = '') => result(0, stdout, '');
const no = (stderr: string) => result(1, '', stderr);
const timeout = (): Result => ({ ...result(1, '', ''), status: null, error: Object.assign(new Error('spawnSync tmux ETIMEDOUT'), { code: 'ETIMEDOUT' }) });

export const PLACE = '/sim/tmux-1000/default';
const OTHER = '/sim/other/tmux-1000/default';
/** What the adapter asks for a session's pace, between a paste and its Enter. */
const PACE = '#{@callboard_paste_ms}';
/** A session of someone else's, which keeps another server running. */
const STRANGER = 'notes';

export interface TmuxHost extends RuntimeHost {
  seq(): number;
  count(what: string): void;
  note(s: string): void;
}

export class SimTmuxServers {
  readonly host: TmuxHost;
  readonly watcher: SimTmux;
  readonly observer: SimTmux;
  private readonly started: () => StartedSession[];
  trouble: TmuxTrouble | null = null;
  readonly asked: Asked[] = [];
  readonly arrivals: Arrival[] = [];
  /** The watcher's commands, in the world's order: one that got no answer, one a server without the sessions answered, or one answered. */
  readonly looks: { seq: number; got: 'nothing' | 'wrong' | 'answer' }[] = [];
  /** Launches whose session Callboard asked tmux to kill. */
  readonly killed = new Set<number>();
  readonly ours: Server = { path: PLACE, pid: 4_190_001, inode: 900_001, sessions: new Map() };
  private readonly stranger: Server = { path: OTHER, pid: 4_190_002, inode: 900_002, sessions: new Map() };
  private readonly list: string;
  private readonly kept: { server: Server; args: string[]; asked: Asked | null; result?: Result }[] = [];
  private readonly buffers = new Map<string, string>();
  private readonly commands = new Map<string, LaunchCommand>();
  private made = 0;

  constructor(host: TmuxHost, started: () => StartedSession[], dir: string) {
    this.host = host;
    this.list = join(dir, 'proc-net-unix');
    process.env['CALLBOARD_PROC_NET_UNIX'] = this.list;
    this.stranger.sessions.set(STRANGER, { ref: STRANGER, tag: '1700000000', launchId: 0, actor: null });
    this.started = started;
    this.watcher = new SimTmux(this, 'watcher', started);
    this.observer = new SimTmux(this, 'observer', started);
    this.sockets();
  }

  /** The adapter of one command, which is a process of its own. */
  command(): SimTmux {
    return new SimTmux(this, 'developer', this.started);
  }

  /** The actor in a session of Callboard's own server, whatever can reach it now. */
  actor(ref: string): Actor | undefined {
    return this.ours.sessions.get(ref)?.actor ?? undefined;
  }

  /** Whether the developer can see and type into the sessions. */
  get reachable(): boolean {
    return this.trouble === null || !SUDDEN.includes(this.trouble);
  }

  begin(t: TmuxTrouble): void {
    this.trouble = t;
    this.stranger.path = t === 'replaced' ? PLACE : OTHER;
    this.sockets();
    this.host.count(`tmux-${t}`);
  }

  /** As before the trouble. What a stopped server was asked happens now, in order. */
  end(): void {
    const was = this.trouble;
    this.trouble = null;
    // Another server that took the path is ended, with what was started on it meanwhile.
    for (const [ref, s] of [...this.stranger.sessions]) {
      if (ref === STRANGER) continue;
      s.actor?.kill();
      this.stranger.sessions.delete(ref);
    }
    this.stranger.path = OTHER;
    this.sockets();
    if (was !== 'stopped') return;
    for (const k of this.kept.splice(0)) {
      k.result = this.run(k.server, k.args, k.asked);
      this.host.count('tmux-late');
      this.host.note(`  tmux does what it was asked: ${k.args[0]}`);
    }
  }

  /** The sockets that listen, as /proc/net/unix lists them. A tmux server with no session left exits. */
  private sockets(): void {
    const line = (s: Server) => `0000000000000000: 00000002 00000000 00010000 0001 01 ${s.inode} ${s.path}\n`;
    writeFileSync(this.list, `Num       RefCount Protocol Flags    Type St Inode Path\n${this.ours.sessions.size ? line(this.ours) : ''}${this.trouble === 'elsewhere' || this.trouble === 'replaced' ? line(this.stranger) : ''}`);
  }

  launching(ref: string, cmd: LaunchCommand): void {
    this.commands.set(ref, cmd);
  }

  /** One tmux command: its server, as the process asking finds it, and its answer. */
  ask(who: Who, command: string[], input: string | undefined, typing: Asked | null): Result {
    // -u, then -S <path> for a look where a session was started.
    const at = command[1] === '-S' ? command[2]! : null;
    const args = command.slice(at ? 3 : 1);
    if (who !== 'observer') this.host.pause(`tmux:${args.at(-1) === PACE ? 'pace' : args[0]}`);
    const t = who === 'observer' ? null : this.trouble;
    if (t === 'stopped') return this.unanswered(who, args, typing);
    const path = at ?? (who === 'watcher' && (t === 'nowhere' || t === 'elsewhere') ? OTHER : PLACE);
    // tmux starts a server for a new session where its path leads to none.
    if (t === 'unlinked' && path === PLACE && args[0] === 'new-session') this.begin('replaced');
    const server = this.trouble === 'replaced' && who !== 'observer' ? (path === PLACE ? this.stranger : null)
      : path === PLACE ? (t === 'unlinked' || (!this.ours.sessions.size && args[0] !== 'new-session') ? null : this.ours) : t === 'elsewhere' || this.stranger.sessions.size > 1 ? this.stranger : null;
    if (args[0] === 'kill-session' && server === this.ours) this.killing(args);
    if (who === 'watcher') this.looks.push({ seq: this.host.seq(), got: server !== this.ours && this.ours.sessions.size ? 'wrong' : 'answer' });
    if (server) return this.run(server, args, typing, input);
    if (args[0] === 'new-session') return this.run(this.stranger, args, typing, input);
    return no(path === PLACE && t !== 'unlinked' ? `no server running on ${path}` : `error connecting to ${path} (No such file or directory)`);
  }

  private unanswered(who: Who, args: string[], typing: Asked | null): Result {
    if (args[0] === 'kill-session') this.killing(args);
    const kept = { server: this.ours, args, asked: typing } as (typeof this.kept)[number];
    if (args[0] !== 'load-buffer') this.kept.push(kept);
    this.host.clock.sleep(10_000);
    // It went on while the command still waited.
    if (who === 'watcher') this.looks.push({ seq: this.host.seq(), got: kept.result ? 'answer' : 'nothing' });
    return kept.result ?? timeout();
  }

  private killing(args: string[]): void {
    const s = this.ours.sessions.get(args[args.indexOf('-t') + 1]!.replace(/^=/, '').replace(/:$/, ''));
    if (s) this.killed.add(s.launchId);
  }

  private run(server: Server, a: string[], typing: Asked | null, input?: string): Result {
    const option = (name: string) => a[a.indexOf(name) + 1] ?? '';
    const target = option('-t').replace(/^=/, '').replace(/:$/, '');
    const s = server.sessions.get(target);
    const head = `${server.path}\t${server.pid}`;
    const gone = () => no(`can't find session: ${target}`);
    switch (a[0]) {
      case 'display-message': {
        if (a.at(-1) === PACE) return ok('\n');
        if (!s) return ok(`${head}\t\t\t\t\t\t\t\n`);
        const dead = s.actor && !s.actor.alive;
        return ok(`${head}\t${s.tag}\t${s.launchId}\t${dead ? 1 : 0}\t${dead ? s.actor!.exitStatus ?? '' : ''}\t200\t\t\n`);
      }
      case 'capture-pane':
        return s ? ok(s.actor?.render() ?? '') : no(`can't find pane: ${target}`);
      case 'list-panes':
        return ok([...server.sessions.values()].map((x) => `${head}\t${x.ref}\t\t${x.actor?.cwd ?? '/'}\n`).join(''));
      case 'list-sessions':
        return ok([...server.sessions.keys()].map((ref) => `${head}\t${ref}\n`).join(''));
      case 'new-session': {
        const ref = option('-s');
        if (server.sessions.has(ref)) return no(`duplicate session: ${ref}`);
        server.sessions.set(ref, { ref, tag: String(1_800_000_000 + ++this.made), launchId: Number(option('@callboard_launch')), actor: null });
        this.sockets();
        return ok();
      }
      case 'respawn-pane':
        if (!s) return no(`can't find pane: ${target}`);
        s.actor = this.host.spawn(target, s.launchId, this.commands.get(target)!);
        return ok();
      case 'load-buffer':
        this.buffers.set(option('-b'), input!);
        return ok();
      case 'delete-buffer':
        this.buffers.delete(option('-b'));
        return ok();
      case 'paste-buffer':
        if (!s) return no(`can't find pane: ${target}`);
        if (!s.actor?.alive) return ok();
        {
          const text = this.buffers.get(option('-b'))!;
          this.arrivals.push({ ref: target, launchId: s.launchId, text, by: typing?.by ?? 'developer', seq: this.host.seq() });
          s.actor.paste(text);
        }
        return ok();
      case 'send-keys':
        if (!s) return no(`can't find pane: ${target}`);
        s.actor?.key(a.at(-1)!);
        // Callboard's process may be descheduled before it reads the clock again.
        if (typing && typing.answered === null && this.trouble !== 'stopped') this.host.pause('after-enter');
        return ok();
      case 'kill-session':
        if (!s) return gone();
        s.actor?.kill();
        server.sessions.delete(target);
        this.sockets();
        return ok();
    }
    throw new Error(`the simulated tmux knows no ${a.join(' ')}`);
  }

  /** What is about to be pasted, for the checks made when Callboard types. */
  pasting(who: Who, ref: string, text: string): Asked | null {
    const s = this.ours.sessions.get(ref) ?? this.stranger.sessions.get(ref);
    if (!s?.actor?.alive) return null;
    const d = this.host.delivering(ref, s.actor, text);
    // Once asked for, it may arrive whatever tmux says, unless it says that the session has gone.
    d.done(true);
    const asked: Asked = { ref, launchId: s.launchId, text, by: who, seq: this.host.seq(), answered: null, done: d.done };
    this.asked.push(asked);
    return asked;
  }
}

/** The real adapter, for one of the processes that use it, on the simulated servers. */
export class SimTmux extends TmuxAdapter {
  private readonly servers: SimTmuxServers;
  private readonly who: Who;
  private text: string | null = null;
  private typing: Asked | null = null;

  constructor(servers: SimTmuxServers, who: Who, started: () => StartedSession[]) {
    super('', undefined, who === 'observer' ? undefined : started);
    this.servers = servers;
    this.who = who;
  }

  actor(ref: string): Actor | undefined {
    return this.servers.actor(ref);
  }

  protected override wait(ms: number): void {
    this.servers.host.clock.sleep(ms);
  }

  protected override client(command: string[], input?: string): Result {
    if (this.text !== null && command.includes('paste-buffer')) this.typing = this.servers.pasting(this.who, this.ref, this.text);
    const r = this.servers.ask(this.who, command, input, this.typing);
    const t = this.typing;
    if (t && t.answered === null) {
      if (r.error) t.answered = false;
      else if (command.at(-1) !== PACE && r.status !== 0) {
        // Refused, so not typed: unless the text landed, and the Enter's refusal came from a server, or a path, without the session.
        t.answered = command.includes('paste-buffer') || this.servers.actor(t.ref)?.alive !== true;
        if (t.answered) t.done(false);
      } else if (command.includes('send-keys') && command.at(-1) === 'Enter') t.answered = true;
    }
    return r;
  }

  private ref = '';

  override launch(ref: string, launchId: number, cmd: LaunchCommand): string {
    this.servers.launching(ref, cmd);
    return super.launch(ref, launchId, cmd);
  }

  override deliver(ref: string, text: string): DeliveryResult {
    this.ref = ref;
    this.text = text;
    this.typing = null;
    try {
      return super.deliver(ref, text);
    } finally {
      // An Enter the adapter's pause kept from being sent.
      if (this.typing) (this.typing as Asked).answered ??= false;
      this.text = null;
      this.typing = null;
    }
  }
}
