// Silence: runs in which tmux and GitHub stop answering, come back, answer
// late, or lose their answers (test/sim/tmuxserver.ts, test/sim/github.ts),
// and the rules Callboard keeps through it, which come to one: no answer is
// not an answer. The world judges each by its own record of sessions, of what
// reached them, and of what GitHub held, never by what Callboard believes.
import { sameBody, sameTitle } from '../../src/core/ghwrites.ts';
import type { Ctx } from '../../src/engine.ts';
import { tmuxStuckSince } from '../../src/gate.ts';
import { all, one, q, sessionsStarted, type PrRow, type PublishRow } from '../../src/store.ts';
import { attention, type AttentionItem } from '../../src/view.ts';
import { type GhTrouble, type Side, SIDES, SimGithub } from './github.ts';
import type { Violation } from './invariants.ts';
import { Rng } from './rng.ts';
import type { Ev, RunConfig, World } from './scheduler.ts';
import { SimTmuxServers, SUDDEN, type TmuxTrouble } from './tmuxserver.ts';
import type { CliResult } from './world.ts';

export interface SilenceConfig {
  /** Chance that a trouble of tmux begins at a command Callboard gives it, and which. */
  tmux: number;
  tmuxKinds: TmuxTrouble[];
  /** Chance that a trouble of GitHub begins at a call, on its side or on both, and which. */
  github: number;
  githubKinds: GhTrouble[];
  /** How soon a trouble ends: its weight among the run's events. */
  end: number;
  /** GitHub out of reach for this long, from this call on (npm run sim -- --outages). */
  outage?: { call: number; ms: number };
}

export type SilenceEv =
  /** A trouble of tmux begins, or, with null, ends: what a stopped server was asked happens then. */
  | { k: 'tmux'; t: TmuxTrouble | null }
  | { k: 'github'; side: Side; t: GhTrouble | null }
  /** GitHub does what a call that stays open asked; and its answer reaches the call. */
  | { k: 'gh-act'; n: number }
  | { k: 'gh-answer'; n: number };

export function describeSilence(e: SilenceEv): string {
  switch (e.k) {
    case 'tmux': return e.t === null ? 'tmux answers again, from the right server' : { stopped: 'tmux stops answering', unlinked: "tmux's socket file is removed, and its server runs on", nowhere: 'the watcher looks for tmux where no server is', elsewhere: 'the watcher looks for tmux where another server is', replaced: "another tmux server takes the path, and the first runs on" }[e.t];
    case 'github': return `GitHub, ${e.side}: ${e.t === null ? 'answers again' : { out: 'out of reach', slow: 'answers later', broken: 'connections break before the answer', gone: 'calls die once GitHub acted', killed: 'calls die before GitHub hears of them' }[e.t]}`;
    case 'gh-act': return `GitHub acts on call ${e.n}`;
    case 'gh-answer': return `GitHub answers call ${e.n}`;
  }
}

/**
 * Any run, with the PR flow and silence. Drawn from a stream of its own, and not by configFor,
 * as for withDrafts in scheduler.ts.
 */
export function withSilence(cfg: RunConfig): RunConfig {
  const r = new Rng(cfg.seed).fork('silence');
  const some = <T>(xs: T[]): T[] => {
    const got = xs.filter(() => r.chance(0.6));
    return got.length ? got : [r.pick(xs)];
  };
  return {
    ...cfg,
    prFlow: true,
    silence: {
      tmux: r.pick([0, 0.01, 0.03]), tmuxKinds: some(['stopped', 'unlinked', 'replaced', 'nowhere', 'elsewhere']),
      github: r.pick([0.05, 0.15, 0.3]), githubKinds: some(['out', 'slow', 'broken', 'gone', 'killed']),
      end: r.pick([0.3, 1, 3]),
    },
  };
}

/** A seed's run with GitHub out of reach for 12 minutes, as seen on 2027-01-02, from its nth call on. */
export function withOutage(cfg: RunConfig, call: number): RunConfig {
  return { ...cfg, prFlow: true, silence: { tmux: 0, tmuxKinds: [], github: 0, githubKinds: [], end: 1, outage: { call, ms: 12 * 60_000 } } };
}

/** An approval of a PR's text the developer gave, and when GitHub first held all of it. */
interface Approval {
  q: number;
  title: string;
  body: string;
  commit: string;
  seq: number;
  carried: boolean;
}

/** One pass waits for GitHub this long in all, at most (GITHUB_WAIT_MS in src/github.ts, which this judges), with room for the last look. */
const PASS_WAIT_MS = 3100;
/** Past the longest pause between two tries (src/core/again.ts). */
const LONGEST_PAUSE_MS = 31 * 60_000;
/** The rules, in the order of their numbers. */
const RULES: Violation['inv'][] = ['silent-session', 'one-session', 'one-arrival', 'perhaps-typed', 'silent-pass', 'one-pr', 'recorded', 'github-wait', 'outage'];
const HELD = ['offline', 'ended', 'failed', 'planned'];

export class Silence {
  readonly cfg: SilenceConfig;
  readonly tmux: SimTmuxServers;
  readonly github: SimGithub;
  /** What the developer sees: the same database, and sessions as they are. */
  readonly look: Ctx;
  readonly approvals: Approval[] = [];
  /** The times the developer ran callboard pr retry. */
  retries = 0;
  /** While a run that would end waits for an approval to be carried out: nobody merges or closes. */
  draining = false;
  private readonly w: World;
  private readonly rng: Rng;
  private found: Violation[] = [];
  private judged = { arrivals: 0, publishes: 0, creates: 0, launches: new Set<string>() };
  private reopened = -1;
  private outUntil: number | null = null;
  private pr: PrRow | undefined;

  constructor(w: World, cfg: SilenceConfig) {
    this.w = w;
    this.cfg = cfg;
    this.rng = w.rng('silence-events');
    // Passes wait for GitHub as they do outside tests; the waits are on the world's clock.
    delete process.env['CALLBOARD_GITHUB_WAIT_MS'];
    this.tmux = new SimTmuxServers(w, () => sessionsStarted(w.db), w.paths.dir);
    this.github = new SimGithub(w);
    this.github.onChange = () => this.carried();
    this.look = { db: w.db, adapter: this.tmux.observer, out: () => {} };
    if (cfg.outage) {
      const { call, ms } = cfg.outage;
      this.github.meet = (x) => {
        if (x.n === call) this.outUntil = w.clock.t + ms;
        return this.outUntil !== null && w.clock.t < this.outUntil ? 'out' : undefined;
      };
    }
  }

  close(): void {
    this.github.close();
  }

  // ------------------------------------------------------------ events

  private ending(): SilenceEv[] {
    return [
      ...(this.tmux.trouble ? [{ k: 'tmux' as const, t: null }] : []),
      ...SIDES.filter((side) => this.github.trouble[side]).map((side) => ({ k: 'github' as const, side, t: null })),
    ];
  }

  private going(): SilenceEv[] {
    return [...this.github.toAct.map((x) => ({ k: 'gh-act' as const, n: x.n })), ...this.github.toAnswer.map((x) => ({ k: 'gh-answer' as const, n: x.n }))];
  }

  choices(): { w: number; x: Ev }[] {
    const moved = this.tmux.trouble || !this.cfg.tmux ? [] : this.cfg.tmuxKinds.filter((t) => !SUDDEN.includes(t));
    return [...this.ending().map((x) => ({ w: this.cfg.end, x })), ...this.going().map((x) => ({ w: 1.5, x })), ...moved.map((t) => ({ w: this.cfg.tmux * 10, x: { k: 'tmux' as const, t } }))];
  }

  /** What a fair run does first: everything answers again. */
  fairNext(): Ev | undefined {
    return this.ending()[0] ?? this.going()[0];
  }

  enabled(e: SilenceEv): boolean {
    switch (e.k) {
      case 'tmux': return (this.tmux.trouble === null) !== (e.t === null);
      case 'github': return (this.github.trouble[e.side] === null) !== (e.t === null);
      case 'gh-act': return this.github.toAct.some((x) => x.n === e.n);
      case 'gh-answer': return this.github.toAnswer.some((x) => x.n === e.n);
    }
  }

  act(e: SilenceEv): void {
    switch (e.k) {
      case 'tmux':
        if (e.t) this.tmux.begin(e.t);
        else this.tmux.end();
        return;
      case 'github':
        this.github.trouble[e.side] = e.t;
        return;
      case 'gh-act':
        this.github.act(e.n);
        return;
      case 'gh-answer':
        this.github.reply(e.n);
    }
  }

  /** What begins or ends where Callboard gives tmux a command, calls GitHub, or waits; null where the run's other events may happen. */
  at(point: string): Ev[] | null {
    if (point.startsWith('tmux:')) {
      const kinds = this.cfg.tmuxKinds.filter((t) => SUDDEN.includes(t));
      if (this.tmux.trouble || !kinds.length || !this.rng.chance(this.cfg.tmux)) return [];
      return [{ k: 'tmux', t: this.rng.pick(kinds) }];
    }
    if (point === 'github-wait') {
      const going = this.going();
      return going.length && this.rng.chance(0.3) ? [this.rng.pick(going)] : [];
    }
    if (point.startsWith('github:')) {
      const free = SIDES.filter((s) => !this.github.trouble[s]);
      if (!free.length || !this.cfg.githubKinds.length || !this.rng.chance(this.cfg.github)) return [];
      const t = this.rng.pick(this.cfg.githubKinds);
      const sides = this.rng.chance(0.5) ? free : [this.rng.pick(free)];
      return sides.map((side) => ({ k: 'github', side, t }));
    }
    // tmux may go on while a command still waits for it.
    if (point === 'sleep' && this.tmux.trouble === 'stopped' && this.rng.chance(0.2)) return [{ k: 'tmux', t: null }];
    return null;
  }

  // ------------------------------------------------------------ the developer

  /** What attention lists now. */
  items(): AttentionItem[] {
    return this.w.still(() => attention(this.look, 'acme'));
  }

  /** Whether attention asks the developer to have a publish tried again. */
  asks(): AttentionItem | undefined {
    const last = one<PublishRow>(this.w.db, 'SELECT * FROM publishes WHERE task_id = ? ORDER BY id DESC LIMIT 1', this.w.taskId);
    if (last?.status !== 'failed' || last.retry_at) return undefined;
    return this.items().find((i) => i.kind === 'publish' && i.task === this.w.taskId);
  }

  /** Before a command of the developer's: a retry is right only for what the last attempt left. */
  commanding(argv: string[]): void {
    const asks = argv[0] === 'pr' && argv[1] === 'retry' && this.asks();
    if (asks) this.judgeAsk(asks);
  }

  /** After a command of the developer's. */
  command(argv: string[], r: CliResult): void {
    const seq = this.w.seq();
    if (argv[0] === 'reopen') this.reopened = seq;
    if (argv[0] === 'pr' && argv[1] === 'retry') this.retries++;
    if (argv[0] !== 'answer' || argv[2] !== '--approve' || r.code !== 0) return;
    const id = Number(argv[1]!.slice(1));
    const x = one<{ title: string | null; text: string; commit_sha: string | null }>(this.w.db, 'SELECT x.title, d.text, x.commit_sha FROM questions x JOIN documents d ON d.id = x.approved_doc WHERE x.id = ?', id);
    if (x?.commit_sha) this.approvals.push({ q: id, title: x.title ?? '', body: x.text, commit: x.commit_sha, seq, carried: false });
    this.carried();
  }

  // ------------------------------------------------------------ an approval, until GitHub holds it

  /** Notes that GitHub holds the PR open and ready, on the commit approved, with the text approved. */
  private carried(): void {
    const a = this.approvals.at(-1);
    const p = this.github.open();
    if (a && !a.carried && p && !p.draft && this.github.head() === a.commit && sameTitle(p.title, a.title) && sameBody(p.body, a.body)) a.carried = true;
  }

  /** The approval GitHub does not hold yet and should, or null. */
  outstanding(): Approval | null {
    const a = this.approvals.at(-1);
    const t = q.task(this.w.db, this.w.taskId);
    if (!a || a.carried || !t || t.closed_at || t.parked_at || t.park_requested_at || this.github.pr?.state === 'MERGED') return null;
    return this.w.submits.some((s) => s.seq > a.seq) ? null : a;
  }

  /** Whether the task goes on, and [github] says that something waits for it. */
  private waits(): AttentionItem | undefined {
    const t = q.task(this.w.db, this.w.taskId);
    return !t || t.closed_at || t.parked_at || t.park_requested_at ? undefined : this.items().find((i) => i.kind === 'github');
  }

  /** Whether a run may not end yet: an approval is not carried out, or something waits for GitHub. */
  owed(): boolean {
    return !!(this.outstanding() || this.waits());
  }

  /**
   * The events of the drain: everything answers, the clock passes the longest pause three times, and passes and sessions
   * go on, until GitHub holds the approval and nothing waits for it. What is wrong then is for check(), after the last event.
   */
  *drain(): Generator<Ev> {
    this.draining = true;
    try {
      for (let i = 0; i < 3 && this.outstanding(); i++) {
        yield { k: 'jump', ms: LONGEST_PAUSE_MS };
        // Three events in a row that change nothing: what is left waits for the clock.
        for (let j = 0, quiet = 0, last = ''; j < 12 && quiet < 3 && this.outstanding(); j++) {
          yield this.w.fairNext(j);
          const now = `${this.w.fingerprint()} ${this.github.calls.length}`;
          quiet = now === last ? quiet + 1 : 0;
          last = now;
        }
      }
      const a = this.outstanding();
      if (a) this.fail('outage', `GitHub answers again, and after ${3 * 31} minutes of passes it still does not hold what Q${a.q} approved: ${this.holds()}`);
      else {
        for (let e = this.fairNext(); e; e = this.fairNext()) yield e;
        // One more pass reads what waited, or finds that the call for it was lost, which the next makes again.
        for (let i = 0; i < 3 && (i === 0 || this.waits()); i++) {
          yield { k: 'jump', ms: LONGEST_PAUSE_MS };
          yield { k: 'tick' };
        }
        const left = this.waits();
        if (left) this.fail('outage', `GitHub answers again, and attention still lists: ${left.text}`);
      }
    } finally {
      this.draining = false;
    }
  }

  private holds(): string {
    const p = this.github.pr;
    const last = one<PublishRow>(this.w.db, 'SELECT * FROM publishes WHERE task_id = ? ORDER BY id DESC LIMIT 1', this.w.taskId);
    return `${p ? `PR #${p.n} is ${p.draft ? 'a draft' : p.state}, titled "${p.title}", at ${this.github.headOf(p)?.slice(0, 10)}` : 'there is no PR'}; Callboard's last publish was ${last ? `${last.step} ${last.status}${last.error ? ` (${last.error})` : ''}, next try ${last.retry_at ?? 'none'}` : 'none'}`;
  }

  // ------------------------------------------------------------ the rules

  private fail(inv: Violation['inv'], text: string): void {
    this.found.push({ inv, text });
  }

  /** Whether tmux answered every command of the last pass, from the right server. */
  heard = true;

  /** Launches whose session a pass recorded as over while it stood in tmux, on a server that pass did not reach. */
  readonly lostSight = new Set<number>();

  /** The sessions tmux holds whose participant Callboard ended. */
  private endedInPlace(): number[] {
    return [...this.tmux.ours.sessions.values()].map((s) => s.launchId)
      .filter((id) => one(this.w.db, "SELECT 1 FROM launches l JOIN participants p ON p.id = l.participant_id WHERE l.id = ? AND p.status = 'ended'", id));
  }

  /** Whether a session of the task's stands in tmux without its harness: tmux stopped answering part way through the launch. It runs, as far as tmux says. */
  halfStarted(): boolean {
    return [...this.tmux.ours.sessions.values()].some((s) => !s.actor && one(this.w.db, 'SELECT 1 FROM launches l JOIN participants p ON p.id = l.participant_id WHERE l.id = ? AND p.task_id = ?', s.launchId, this.w.taskId));
  }

  /** Runs a pass, and judges what it did about the silence it met. */
  pass(run: () => void): void {
    const from = this.w.seq();
    const began = this.w.clock.t;
    this.github.waited = 0;
    const over = this.endedInPlace();
    run();
    if (this.tmux.trouble) for (const id of this.endedInPlace()) if (!over.includes(id)) this.lostSight.add(id);
    if (this.github.waited > PASS_WAIT_MS) this.fail('github-wait', `one pass waited ${Math.round(this.github.waited)} ms for GitHub, and delivered nothing meanwhile`);
    const looks = this.tmux.looks.filter((x) => x.seq > from);
    const silent = looks.find((x) => x.got === 'nothing');
    // None at all: the adapter's pause after a timeout was not over.
    this.heard = looks.length > 0 && looks.every((x) => x.got === 'answer');
    for (const a of this.tmux.asked) {
      if (a.seq < from || a.by !== 'watcher') continue;
      if (silent && a.seq > silent.seq) this.fail('silent-pass', `after a command tmux did not answer, the same pass typed into ${a.ref}: ${a.text.split('\n')[0]}`);
      const h = Number(/\[callboard handoff H(\d+)\]/.exec(a.text)?.[1]);
      if (a.answered !== false || !h) continue;
      const now = one<{ status: string }>(this.w.db, 'SELECT status FROM handoffs WHERE id = ?', h)!.status;
      if (['pending', 'sending', 'sent'].includes(now)) this.fail('perhaps-typed', `tmux was asked to type H${h} into ${a.ref} and did not answer to the end, so it may arrive; Callboard holds it as ${now}, not uncertain`);
    }
    const listed = tmuxStuckSince(this.w.db) !== null && this.items().some((i) => i.kind === 'tmux');
    if (silent && !listed) this.fail('silent-pass', 'tmux did not answer a command of the pass, and attention does not list [tmux]');
    if (listed && this.heard) this.fail('silent-pass', 'tmux answered every command of the pass, and attention still lists [tmux]');
    this.readPr(began);
    const asks = this.asks();
    if (asks) this.judgeAsk(asks);
  }

  /** The PR's row after a pass: its state is one GitHub had since the read of it began, and a read that failed changed nothing. */
  private readPr(passBegan: number): void {
    const was = this.pr;
    const row = one<PrRow>(this.w.db, 'SELECT * FROM prs WHERE task_id = ?', this.w.taskId);
    this.pr = row;
    if (was && !row) this.fail('recorded', `PR #${was.number} is on GitHub, and Callboard has no record of it any more`);
    if (!row) return;
    const same = was?.number === row.number;
    if (same && was.state === row.state && was.polled_at === row.polled_at) return;
    if (same && was.state && !row.state) this.fail('recorded', `PR #${row.number} was known to be ${was.state}, and Callboard has no state for it any more${row.error ? `: a read of PR #${row.number} failed (${row.error})` : ''}`);
    else if (row.error && same) this.fail('recorded', `a read of PR #${row.number} failed (${row.error}), and its state went from ${was.state} to ${row.state}, as read at ${was.polled_at} and at ${row.polled_at}`);
    if (!row.state) return;
    const from = Math.min(passBegan, Date.parse(was?.poll_started_at ?? '') || Infinity);
    const had = this.github.states.filter((s) => s.n === row.number);
    const since = had.filter((s, i) => s.at >= from || i === had.length - 1 || had[i + 1]!.at >= from);
    if (!since.some((s) => s.state === row.state)) this.fail('recorded', `PR #${row.number} is recorded as ${row.state}, and on GitHub it was ${since.map((s) => s.state).join(', then ') || 'not there'} since the read began`);
  }

  /** [publish] asks the developer: right only where the attempt that failed lost a call's own process, since no outage needs their help. */
  private judgeAsk(x: AttentionItem): void {
    if (/private name|does not descend/.test(x.text)) return;
    const before = one<{ id: number | null }>(this.w.db, 'SELECT MAX(id) AS id FROM publishes WHERE task_id = ? AND id < (SELECT MAX(id) FROM publishes WHERE task_id = ?)', this.w.taskId, this.w.taskId)!.id ?? 0;
    const met = this.github.calls.filter((c) => c.side === 'publishing' && c.trouble && c.after === before);
    if (!met.length || met.some((c) => c.trouble === 'gone' || c.trouble === 'killed')) return;
    this.fail('outage', `after nothing but an outage, attention asks the developer: ${x.text}`);
  }

  /** What holds after every event. */
  check(): Violation[] {
    this.carried();
    const w = this.w;
    const alive = w.actors.filter((a) => a.alive);
    for (const a of alive) {
      const l = one<{ status: string; participant_id: string }>(w.db, 'SELECT status, participant_id FROM launches WHERE id = ?', a.launchId);
      const p = l && q.participant(w.db, l.participant_id);
      const latest = p && q.latestLaunch(w.db, p.id)?.id === a.launchId;
      const said = l?.status === 'failed' ? `launch L${a.launchId} failed` : latest && HELD.includes(p!.status) ? `${p!.id} is ${p!.status}` : null;
      // One Callboard asked tmux to end is over for it, whenever tmux does it.
      if (said && !this.tmux.killed.has(a.launchId)) this.once(`1:${a.launchId}`, 'silent-session', `${a.ref} runs, and Callboard recorded that ${said}`);
      const other = alive.find((b) => b !== a && b.caller.participant === a.caller.participant);
      if (other) this.once(`2:${a.caller.participant}`, 'one-session', `${a.caller.participant} has two sessions running at once: ${a.ref} and ${other.ref}`);
    }
    for (; this.judged.arrivals < this.tmux.arrivals.length; this.judged.arrivals++) this.arrived(this.judged.arrivals);
    if (this.github.secondCreates > this.judged.creates) {
      this.judged.creates = this.github.secondCreates;
      this.fail('one-pr', `Callboard asked GitHub to open a second PR while #${this.github.pr!.n}, which it had opened, was open`);
    }
    for (const r of all<PublishRow>(w.db, "SELECT * FROM publishes WHERE task_id = ? AND id > ? ORDER BY id", w.taskId, this.judged.publishes)) {
      this.judged.publishes = r.id;
      if (r.status === 'done') this.happened(r);
    }
    // By number: what one rule is for may break a later one too.
    return this.found.splice(0).sort((x, y) => RULES.indexOf(x.inv) - RULES.indexOf(y.inv));
  }

  private once(key: string, inv: Violation['inv'], text: string): void {
    if (this.judged.launches.has(key)) return;
    this.judged.launches.add(key);
    this.fail(inv, text);
  }

  /** Each text reaches a session once, whenever it does. */
  private arrived(i: number): void {
    const a = this.tmux.arrivals[i]!;
    const before = this.tmux.arrivals.slice(0, i).filter((b) => b.launchId === a.launchId);
    const h = /\[callboard handoff H(\d+)\]/.exec(a.text);
    if (h) {
      const same = before.filter((b) => b.text.includes(h[0]));
      const resent = this.w.resends.filter((r) => r.h === Number(h[1])).length;
      if (same.length > resent) this.fail('one-arrival', `H${h[1]} reached ${a.ref} ${same.length + 1} times, and the developer sent it again ${resent} times`);
    } else if (a.text === '/exit' && a.by === 'watcher') {
      const last = before.findLast((b) => b.text === '/exit' && b.seq > this.reopened);
      if (last && !this.w.typed.some((t) => t.launchId === a.launchId && t.seq > last.seq)) this.fail('one-arrival', `the watcher's /exit reached ${a.ref}, which had taken one`);
    }
  }

  /** What a publish recorded as done says is what GitHub did. */
  private happened(r: PublishRow): void {
    const gh = this.github;
    const a = this.approvals.find((x) => x.q === r.question_id);
    const texts = gh.texts.some((t) => !a || (sameTitle(t.title, a.title) && sameBody(t.body, a.body)));
    const did = r.step === 'push' ? gh.heads.some((h) => h.sha === r.commit_sha)
      : r.step === 'draft' ? gh.prs.length > 0
      : r.step === 'open' || r.step === 'body' ? gh.prs.length > 0 && texts
      : r.step === 'ready' ? gh.ready.size > 0 : true;
    if (!did) this.fail('recorded', `Callboard recorded ${r.step}${r.commit_sha ? ` of ${r.commit_sha.slice(0, 10)}` : ''}${r.question_id ? ` for Q${r.question_id}` : ''} as done, and GitHub never did it`);
  }
}
