// The simulated runtime: an in-memory TmuxAdapter. Sessions hold an actor
// (test/sim/harness.ts) instead of a process; a delivery is a bracketed
// paste into the actor's input box, a wait, and an Enter, as tmux does it.
// Idle detection is the real adapter's (screenLooksIdle, composerDraft) on
// the screen the actor draws. Every wait the real adapter makes is a wait on
// the virtual clock, where the scheduler may let the world act.
import { stripSgr, TmuxAdapter } from '../../src/adapters/tmux.ts';
import type { DeliveryResult, LaunchCommand, SessionInfo } from '../../src/adapters/types.ts';
import type { Actor } from './harness.ts';
import type { SimClock } from './world.ts';

export interface RuntimeHost {
  clock: SimClock;
  spawn(ref: string, launchId: number, cmd: LaunchCommand): Actor;
  /** A point where Callboard's process may be descheduled while the world goes on. */
  pause(point: string): void;
  /** Called with the screen as it is before a paste lands, and after the Enter. */
  delivering(ref: string, actor: Actor, text: string): { done: (accepted: boolean) => void };
  /** Callboard ends the session, by the means named. */
  ending(actor: Actor, how: string): void;
}

interface Session {
  ref: string;
  tag: string;
  launchId: number;
  actor: Actor;
}

export class SimRuntime extends TmuxAdapter {
  override readonly name = 'tmux';
  private readonly host: RuntimeHost;
  readonly live = new Map<string, Session>();
  private created = 0;

  constructor(host: RuntimeHost) {
    super();
    this.host = host;
  }

  override launch(ref: string, launchId: number, cmd: LaunchCommand): string {
    if (this.live.has(ref)) throw new Error(`tmux new-session: duplicate session: ${ref}`);
    const tag = String(1_800_000_000 + ++this.created);
    const actor = this.host.spawn(ref, launchId, cmd);
    this.live.set(ref, { ref, tag, launchId, actor });
    return tag;
  }

  override inspect(ref: string): SessionInfo | null {
    const s = this.live.get(ref);
    if (!s) return null;
    const raw = s.actor.render();
    return {
      tag: s.tag,
      launchId: s.launchId,
      alive: s.actor.alive,
      exitStatus: s.actor.alive ? null : s.actor.exitStatus,
      screen: stripSgr(raw),
      rawScreen: raw,
      width: 200,
    };
  }

  override status(ref: string): Omit<SessionInfo, 'screen' | 'rawScreen' | 'width'> | null {
    const s = this.live.get(ref);
    if (!s) return null;
    return { tag: s.tag, launchId: s.launchId, alive: s.actor.alive, exitStatus: s.actor.alive ? null : s.actor.exitStatus };
  }

  /** The real check, with its wait on the virtual clock. */
  override settledIdle(ref: string): { idle: boolean; why: string; info: SessionInfo | null } {
    const a = this.inspect(ref);
    if (!a) return { idle: false, why: 'session not found', info: null };
    const first = this.screenLooksIdle(a);
    if (!first.idle) return { ...first, info: a };
    this.host.clock.sleep(800);
    const b = this.inspect(ref);
    if (!b || b.tag !== a.tag) return { idle: false, why: 'session changed', info: b };
    if (b.screen !== a.screen) return { idle: false, why: 'screen still changing', info: b };
    return { ...this.screenLooksIdle(b), info: b };
  }

  override deliver(ref: string, text: string): DeliveryResult {
    const s = this.live.get(ref);
    if (!s) return { accepted: false, detail: `tmux load-buffer: can't find session: ${ref}` };
    if (!s.actor.alive) return { accepted: false, detail: `tmux paste-buffer: pane is dead: ${ref}` };
    const d = this.host.delivering(ref, s.actor, text);
    s.actor.paste(text);
    this.host.clock.sleep(400);
    // The session may have gone while Callboard waited: send-keys then fails, as tmux's would.
    if (this.live.get(ref) !== s) {
      d.done(false);
      return { accepted: false, detail: `tmux send-keys: can't find session: ${ref}` };
    }
    s.actor.key('Enter');
    d.done(true);
    // Callboard's process may be descheduled before it reads the clock again.
    this.host.pause('after-enter');
    return { accepted: true, detail: 'pasted and submitted' };
  }

  override press(ref: string, keys: string): DeliveryResult {
    const s = this.live.get(ref);
    if (!s) return { accepted: false, detail: `tmux send-keys: can't find session: ${ref}` };
    if (s.actor.dialog) this.host.ending(s.actor, 'the exit dialog was answered in');
    s.actor.key(keys);
    return { accepted: true, detail: 'typed' };
  }

  override kill(ref: string): void {
    const s = this.live.get(ref);
    if (!s) return;
    this.host.ending(s.actor, 'killed');
    s.actor.kill();
    this.live.delete(ref);
  }

  /** The simulated server always answers: a session not listed is absent. */
  override absent(ref: string): boolean {
    return !this.live.has(ref);
  }

  override sessions(): Map<string, { pid: number | null; path: string }> {
    return new Map([...this.live.values()].map((s) => [s.ref, { pid: null, path: s.actor.cwd }]));
  }

  actor(ref: string): Actor | undefined {
    return this.live.get(ref)?.actor;
  }
}
