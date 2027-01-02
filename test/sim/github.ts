// The simulated GitHub of a run with silence (test/sim/silence.ts): it
// answers gh, git push, and the child that writes (src/publishing/guardedwrite.ts) in
// this process, as test/gh-here.ts does, and can fail to. It keeps what
// GitHub held and when, which the rules judge Callboard's record by.
//
// It has two sides, which fail apart: publishing (the push, the PR, its text,
// ready, and what they read first) and polling (the PR as the watcher reads
// it, and its CI run). On each side, one of these at a time:
//   out     GitHub cannot be reached: each call fails at once
//   slow    each call stays open; GitHub acts on it, and answers it, later
//   broken  GitHub acts, and the connection breaks before its answer
//   gone    GitHub acts, and the call's process dies before its answer
//   killed  the call's process dies before GitHub hears of it
//
// The process of a call that stays open is real, and does nothing: src/github.ts
// recognizes it, and ends it at the call's limit, as it would gh.
import { type ChildProcess, spawn } from 'node:child_process';
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { useAnswers, type Answer, type Command } from '../../src/github.ts';
import { CI_WORKFLOW } from '../../src/core/ci.ts';
import type { PrText, WriteSpec } from '../../src/core/ghwrites.ts';
import { guardedWrite } from '../../src/publishing/guardedwrite.ts';
import { spawnSync } from '../../src/spawn.ts';
import { one } from '../../src/store.ts';
import type { World } from './scheduler.ts';
import { gitEnvAt, gitIn } from './world.ts';

export type Side = 'publishing' | 'polling';
export const SIDES: readonly Side[] = ['publishing', 'polling'];
export type GhTrouble = 'out' | 'slow' | 'broken' | 'gone' | 'killed';

export interface SimPr extends PrText {
  n: number;
  /** Opened by Callboard, as every PR here is. */
  state: 'OPEN' | 'MERGED';
  draft: boolean;
  /** Its head once merged; while open, its branch's. */
  head: string | null;
  merge: string | null;
  mergedAt: string | null;
}

/** One call to GitHub, in the order made. */
export interface Call {
  n: number;
  side: Side;
  kind: string;
  /** A write, or a push. */
  writes: boolean;
  /** In the world's order. */
  seq: number;
  /** The last publish recorded when it was made: the calls of one attempt at a step have the same. */
  after: number;
  /** What went wrong with it, if anything did. */
  trouble: GhTrouble | null;
  dir: string | null;
  /** While it stays open: what it asked, its process, and GitHub's answer once GitHub acted. */
  open: { c: Command; env: NodeJS.ProcessEnv; child: ChildProcess; answer: Answer | null } | null;
}

const BRANCH = 'feat/demo';
const SLUG = 'acme/demo';
const GHWRITE = resolve(import.meta.dirname, '..', '..', 'src', 'publishing', 'ghwrite.ts');
/** Above any process id Linux gives (pid_max is at most 4194304): a process that has ended. */
const DEAD_PID = 4_194_400;
/** A pass that waits longer than this waits without a limit: the call is answered, so that the run can end and say so. */
const WAITS_FOREVER_MS = 20_000;

const plain = (c: Command): Answer => {
  const r = spawnSync(c.file, c.args, { cwd: c.cwd, env: c.env ?? process.env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  return { status: r.status ?? 127, out: r.stdout ?? '', err: r.stderr ?? '' };
};
const ok = (out: string): Answer => ({ status: 0, out, err: '' });
const fail = (err: string): Answer => ({ status: 1, out: '', err: `${err}\n` });
const unreachable = (file: string): Answer => file === 'git'
  ? { status: 128, out: '', err: "fatal: unable to access 'https://github.com/acme/demo.git/': Could not resolve host: github.com\n" }
  : fail('error connecting to api.github.com\ncheck your internet connection or https://githubstatus.com');
const brokenOff = (file: string): Answer => file === 'git'
  ? { status: 128, out: '', err: 'error: RPC failed; curl 56 Recv failure: Connection reset by peer\nfatal: the remote end hung up unexpectedly\n' }
  : fail('Post "https://api.github.com/graphql": unexpected EOF');

export class SimGithub {
  private readonly w: World;
  readonly trouble: Record<Side, GhTrouble | null> = { publishing: null, polling: null };
  readonly calls: Call[] = [];
  readonly prs: SimPr[] = [];
  /** Each commit the branch's head was at on GitHub, in order, with when. */
  readonly heads: { sha: string; at: number }[] = [];
  /** Each state a PR was in, with since when, on the world's clock. */
  readonly states: { n: number; state: SimPr['state']; at: number }[] = [];
  /** Each title and body a PR had. */
  readonly texts: { n: number; title: string; body: string }[] = [];
  /** Called each time GitHub changed something of a PR or the branch. */
  onChange: () => void = () => {};
  /** A trouble for this call alone, of a test's or an option's choosing: undefined for what its side has. */
  meet: (call: Call) => GhTrouble | null | undefined = () => undefined;
  /** How long the pass or command under way has waited for GitHub, in ms. */
  waited = 0;
  private sincePause = 0;
  private part = 0;
  /** Times a create reached GitHub while a PR of Callboard's was open there, which GitHub refuses. */
  secondCreates = 0;
  /** The PRs that were ever ready. */
  readonly ready = new Set<number>();

  constructor(w: World) {
    this.w = w;
    useAnswers((c, dir) => this.answer(c, dir), (ms) => this.wait(ms));
  }

  // ------------------------------------------------------------ what the world sees

  /** As the scripted gh's world asks (SimGh in scheduler.ts). */
  template(): void {}

  get pr(): SimPr | undefined {
    return this.prs.at(-1);
  }

  open(): SimPr | null {
    return this.pr?.state === 'OPEN' ? this.pr : null;
  }

  draft(): boolean {
    return this.pr?.draft === true;
  }

  text(): { title: string; body: string } | null {
    return this.pr ?? null;
  }

  mergeUnseen(): boolean {
    return this.pr?.state === 'MERGED' && !one(this.w.db, "SELECT 1 FROM prs WHERE task_id = ? AND state = 'MERGED'", this.w.taskId);
  }

  /** The branch's head on GitHub. */
  head(): string | null {
    const ref = join(this.w.paths.dir, 'origin.git', 'refs', 'heads', BRANCH);
    return existsSync(ref) ? readFileSync(ref, 'utf8').trim() : null;
  }

  headOf(p: SimPr): string | null {
    return p.state === 'OPEN' ? this.head() : p.head;
  }

  /** Merges the PR's head into main, as GitHub's merge button does. */
  merge(): void {
    const p = this.open();
    if (!p) return;
    const repo = this.w.paths.repo;
    p.head = this.head()!;
    gitIn(repo, ['merge', '--no-ff', '-q', '-X', 'theirs', '-m', `Merge pull request #${p.n}`, p.head], gitEnvAt(this.w.clock));
    p.merge = gitIn(repo, ['rev-parse', 'HEAD']);
    p.state = 'MERGED';
    p.mergedAt = this.w.clock.iso();
    this.states.push({ n: p.n, state: 'MERGED', at: this.w.clock.t });
  }

  // ------------------------------------------------------------ calls that stay open

  /** Whether the call still waits, its process not ended by Callboard. */
  private waits(x: Call): boolean {
    return !!x.open && existsSync(x.dir!) && !existsSync(join(x.dir!, 'limit'));
  }

  /** The calls GitHub has not acted on yet, and those it has and not answered. */
  get toAct(): Call[] {
    return this.calls.filter((x) => this.waits(x) && !x.open!.answer);
  }

  get toAnswer(): Call[] {
    return this.calls.filter((x) => this.waits(x) && x.open!.answer);
  }

  act(n: number): void {
    const x = this.calls[n]!;
    x.open!.answer = this.perform(x.open!.c, x.open!.env);
  }

  reply(n: number): void {
    const x = this.calls[n]!;
    const a = x.open!.answer!;
    writeFileSync(join(x.dir!, 'out'), a.out);
    writeFileSync(join(x.dir!, 'err'), a.err);
    writeFileSync(join(x.dir!, 'status'), `${a.status}\n`);
    this.end(x);
  }

  private end(x: Call): void {
    x.open?.child.kill('SIGKILL');
    x.open = null;
  }

  close(): void {
    useAnswers(null);
    for (const x of this.calls) this.end(x);
  }

  /** A wait for a call that stays open: it passes on the world's clock, where the world may act, now and then. */
  private wait(ms: number): void {
    this.waited += ms;
    this.sincePause += ms;
    // Whole milliseconds, as the clock's are.
    this.part += ms;
    this.w.clock.advance(Math.floor(this.part));
    this.part %= 1;
    if (this.waited > WAITS_FOREVER_MS && this.w.inPass) {
      for (const x of this.toAct) this.act(x.n);
      for (const x of this.toAnswer) this.reply(x.n);
      return;
    }
    if (this.sincePause < 1000) return;
    this.sincePause = 0;
    this.w.pause('github-wait');
  }

  // ------------------------------------------------------------ answering

  private answer(c: Command, dir: string | null): Answer | 'later' {
    const as = this.classify(c, dir);
    // No call to GitHub: done here all the same, since a process of its own would take real time, and a pass waits on the world's clock.
    if (!as) return plain(c);
    this.w.pause(`github:${as.kind}`);
    const x: Call = { n: this.calls.length, ...as, seq: this.w.seq(), after: one<{ id: number | null }>(this.w.db, 'SELECT MAX(id) AS id FROM publishes WHERE task_id = ?', this.w.taskId)!.id ?? 0, trouble: null, dir, open: null };
    this.calls.push(x);
    this.w.count('github-call');
    const met = this.meet(x);
    x.trouble = met === undefined ? this.trouble[x.side] : met;
    const env = { ...(c.env ?? process.env) };
    if (x.trouble) this.w.count(`github-${x.trouble}`);
    if (x.trouble) this.w.note(`  GitHub (${x.side}), ${x.kind}: ${x.trouble}`);
    switch (x.trouble) {
      case null:
        return this.perform(c, env);
      case 'out':
        return this.perform(c, env, 'out');
      case 'broken':
        return this.perform(c, env, 'broken');
      case 'gone':
      case 'killed':
        if (!dir) return this.perform(c, env, x.trouble === 'gone' ? 'broken' : 'out');
        if (x.trouble === 'gone') this.perform(c, env);
        writeFileSync(join(dir, 'pid'), `${DEAD_PID}\n`);
        return 'later';
      case 'slow': {
        // No budget and no directory: whoever asked waits it out, and GitHub may have acted.
        if (!dir) return 'later';
        // Named for its call as the wrapper's command line and environment are; it ends with this process, whose pipe it reads.
        const child = spawn('/bin/sh', ['-c', 'read -r x', dir], { env: { PATH: process.env['PATH'], CALLBOARD_GITHUB_CALL: dir }, stdio: ['pipe', 'ignore', 'ignore'] });
        child.on('error', () => {});
        child.stdin!.on('error', () => {});
        child.unref();
        (child.stdin as unknown as { unref(): void }).unref();
        writeFileSync(join(dir, 'pid'), `${child.pid}\n`);
        x.open = { c, env, child, answer: null };
        return 'later';
      }
    }
  }

  /** What a call is, or null for one that is not to GitHub: a read of origin by git, which fails in every run. */
  private classify(c: Command, dir: string | null): Pick<Call, 'side' | 'kind' | 'writes'> | null {
    if (c.file === 'git') return c.args.includes('push') ? { side: 'publishing', kind: 'push', writes: true } : null;
    if (c.file === process.execPath && c.args.at(-2) === GHWRITE) {
      const spec = JSON.parse(readFileSync(join(dir!, 'spec.json'), 'utf8')) as WriteSpec;
      // Asked now, and perhaps done later: the publish rules look at both.
      this.log(spec.kind === 'open' ? spec.create : spec.kind === 'ready' ? spec.ready : spec.edit);
      return { side: 'publishing', kind: spec.kind, writes: true };
    }
    if (c.file !== 'gh') return null;
    const a = c.args.join(' ');
    if (/actions\/runs\/\d+\/jobs/.test(a)) return { side: 'polling', kind: 'jobs', writes: false };
    if (/actions\/runs\/\d+$/.test(a)) return { side: 'polling', kind: 'run', writes: false };
    if (/check-runs\//.test(a)) return { side: 'polling', kind: 'annotations', writes: false };
    if (/statusCheckRollup/.test(a)) return { side: 'polling', kind: 'poll', writes: false };
    if (/ref\/heads\/main$/.test(c.args[1] ?? '')) return { side: 'polling', kind: 'base', writes: false };
    return { side: 'publishing', kind: c.args[0] === 'api' && c.args[1] !== 'user' ? 'head' : c.args.slice(0, 2).join(' '), writes: /^pr (create|edit|ready|comment)$/.test(c.args.slice(0, 2).join(' ')) };
  }

  /** Does what a command asks. out: GitHub cannot be reached by any part of it. broken: its last part is done, and its answer lost. */
  private perform(c: Command, env: NodeJS.ProcessEnv, how: 'out' | 'broken' | null = null): Answer {
    if (c.file !== process.execPath) {
      if (how === 'out') return unreachable(c.file);
      const a = this.command(c, c.file, c.args, env, how === 'broken');
      return how === 'broken' ? brokenOff(c.file) : a;
    }
    return guardedWrite(c.args.at(-1)!, (file, args) => {
      const write = file === 'gh' && /^pr (create|edit|ready)$/.test(args.slice(0, 2).join(' '));
      let a = how === 'out' ? unreachable(file) : this.command(c, file, args, env);
      if (how === 'broken' && write) a = brokenOff(file);
      return { ok: a.status === 0, out: a.out, err: a.err };
    });
  }

  private command(c: Command, file: string, args: string[], env: NodeJS.ProcessEnv, lost = false): Answer {
    return file === 'git' ? this.push({ ...c, args }, env, lost) : this.gh(args);
  }

  /** The real git push, to the local origin. lost: git hears nothing of it, so the clone's own record of origin stays as it was. */
  private push(c: Command, env: NodeJS.ProcessEnv, lost: boolean): Answer {
    const repo = this.w.paths.repo;
    const tracking = `refs/remotes/origin/${BRANCH}`;
    const was = lost ? spawnSync('git', ['rev-parse', '--verify', '-q', tracking], { cwd: repo, encoding: 'utf8' }).stdout.trim() : '';
    const r = plain({ ...c, file: 'git', env });
    if (lost) spawnSync('git', was ? ['update-ref', tracking, was] : ['update-ref', '-d', tracking], { cwd: repo });
    const head = this.head();
    if (head && head !== this.heads.at(-1)?.sha) this.heads.push({ sha: head, at: this.w.clock.t });
    this.onChange();
    return r;
  }

  private log(args: string[]): void {
    appendFileSync(join(this.w.paths.ghDir, 'calls.log'), `${args.join(' ')}\n`);
  }

  private gh(args: string[]): Answer {
    this.log(args);
    const option = (name: string) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
    const two = args.slice(0, 2).join(' ');
    const named = this.prs.find((p) => p.n === Number(/\/pull\/(\d+)/.exec(args[2] ?? '')?.[1]));
    switch (two) {
      case 'repo view': {
        const f = join(this.w.paths.ghDir, 'visibility');
        return ok(`{"visibility":"${existsSync(f) ? readFileSync(f, 'utf8').trim() : 'PRIVATE'}"}\n`);
      }
      case 'api user':
        return ok('{"login":"dev"}\n');
      case 'pr view':
        return named ? ok(`${JSON.stringify(this.json(named))}\n`) : fail(`no pull requests found for ${args[2]}`);
      case 'pr list':
        return ok(`${JSON.stringify([...this.prs].reverse().map((p) => this.json(p)))}\n`);
      case 'pr create': {
        const open = this.open();
        if (open) this.secondCreates++;
        if (open) return fail(`a pull request for branch "${BRANCH}" into branch "main" already exists:\nhttps://github.com/${SLUG}/pull/${open.n}`);
        const p: SimPr = { n: this.prs.length + 1, state: 'OPEN', draft: args.includes('--draft'), head: null, merge: null, mergedAt: null, title: '', body: '' };
        this.prs.push(p);
        this.states.push({ n: p.n, state: 'OPEN', at: this.w.clock.t });
        if (!p.draft) this.ready.add(p.n);
        this.write(p, option('--title'), option('--body'), option('--body-file'));
        return ok(`https://github.com/${SLUG}/pull/${p.n}\n`);
      }
      case 'pr edit':
        if (!named) return fail('no pull requests found');
        this.write(named, option('--title'), option('--body'), option('--body-file'));
        return ok(`${args[2]}\n`);
      case 'pr ready':
        if (!named) return fail('no pull requests found');
        named.draft = false;
        this.ready.add(named.n);
        this.onChange();
        return ok(`${args[2]}\n`);
    }
    if (args[0] === 'api') {
      const path = args[1]!;
      const branch = new RegExp(`^repos/${SLUG}/git/ref/heads/(.+)$`).exec(path)?.[1];
      if (branch) {
        const sha = branch === BRANCH ? this.head() : spawnSync('git', ['-C', join(this.w.paths.dir, 'origin.git'), 'rev-parse', '--verify', '-q', `refs/heads/${branch}`], { encoding: 'utf8' }).stdout.trim();
        return sha ? ok(`${sha}\n`) : fail('gh: Not Found (HTTP 404)');
      }
      const run = /\/actions\/runs\/(\d+)(\/jobs)?/.exec(path);
      const head = run && this.heads[Number(run[1]) - 1];
      if (run && head) {
        const at = new Date(head.at).toISOString();
        const about = { id: Number(run[1]), status: 'completed', conclusion: 'success', run_attempt: 1, run_started_at: at };
        if (!run[2]) return ok(JSON.stringify(about));
        return ok(JSON.stringify([{ total_count: 1, jobs: [{ id: Number(run[1]), run_id: Number(run[1]), run_attempt: 1, name: 'test', workflow_name: CI_WORKFLOW, status: 'completed', conclusion: 'success', started_at: at, completed_at: at }] }]));
      }
      if (/\/check-runs\/\d+\/annotations$/.test(path)) return ok('[]');
      if (/\/issues\/\d+\/comments$/.test(path)) return ok('[[]]');
    }
    // As the scripted gh answers what Callboard asks beyond these, and counted, so that a run shows it.
    this.w.count(`github-unsupported ${two}`);
    return fail('gh: Not Found (HTTP 404)');
  }

  private write(p: SimPr, title: string | undefined, body: string | undefined, file: string | undefined): void {
    if (title !== undefined) p.title = title;
    if (body !== undefined) p.body = body;
    if (file !== undefined) p.body = readFileSync(file, 'utf8');
    this.texts.push({ n: p.n, title: p.title, body: p.body });
    this.onChange();
  }

  private json(p: SimPr): Record<string, unknown> {
    const head = this.headOf(p);
    const run = this.heads.findLastIndex((h) => h.sha === head) + 1;
    const at = run ? new Date(this.heads[run - 1]!.at).toISOString() : null;
    return {
      number: p.n, url: `https://github.com/${SLUG}/pull/${p.n}`, title: p.title, body: p.body, isDraft: p.draft, state: p.state,
      mergedAt: p.mergedAt, mergeCommit: p.merge ? { oid: p.merge } : null, headRefOid: head, headRefName: BRANCH, baseRefName: 'main',
      author: { login: 'dev' }, headRepository: { name: 'demo' }, headRepositoryOwner: { login: 'acme' }, mergeable: 'MERGEABLE', reviewDecision: '',
      statusCheckRollup: run ? [{ __typename: 'CheckRun', name: 'test', workflowName: CI_WORKFLOW, status: 'COMPLETED', conclusion: 'SUCCESS', startedAt: at, completedAt: at, detailsUrl: `https://github.com/${SLUG}/actions/runs/${run}/job/${run}` }] : [],
      latestReviews: [], comments: [],
    };
  }
}
