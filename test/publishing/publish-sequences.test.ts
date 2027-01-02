// No sequence of lost answers, retries, and other people's PRs makes
// Callboard open a second PR for a task. One decision cannot show it, so this
// follows every sequence of steps until no new state comes, with the real
// decision (nextPublish), the real child that reads, checks, and writes
// (guardedWrite), and the real rules for a lost answer (newestBefore,
// openedSince, lostOpen), against a small model of GitHub. What joins them,
// the rows src/publishing/publish.ts keeps, is modeled here; that it keeps them so is
// for the CLI tests of lost answers (test/cli-slow-github.test.ts,
// test/publishing/cli-draft-pr.test.ts) and the simulator.
//
// The model's GitHub takes a second PR from the same branch, which the real
// one refuses while the first is open: here only Callboard keeps from it.
//
// The developer may approve a second text at any time. A PR that an open lost
// under the first text made is still known for Callboard's own, by that text.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as rules from '../../src/core/ghwrites.ts';
import { draftText, listArgs, type ListedPr, type WriteRead, type WriteSpec } from '../../src/core/ghwrites.ts';
import { nextPublish, type Act, type Ask, type Attempt } from '../../src/core/publish.ts';
import { guardedWrite, type RunCommand } from '../../src/publishing/guardedwrite.ts';
import { tempDir } from '../base.ts';

const SLUG = 'acme/demo';
const BRANCH = 'feat/demo';
const APPROVED = [{ title: 'The change', body: 'What it does.\n' }, { title: 'The change', body: 'What it does, said better.\n' }] as const;
type Step = 'draft' | 'open';

/** A failed attempt, as its row in publishes keeps it. */
interface Failed {
  newest: number | null;
  retry: boolean;
}

interface State {
  /** How many texts the developer approved; the latest counts. */
  approved: 0 | 1 | 2;
  /** The converged commit: a second round may converge on another. */
  commit: 'c1' | 'c2';
  /** The number of the PR on record. */
  recorded: number | null;
  /** The latest attempt at each step, if it failed: at the open, for the latest approval. */
  failed: { [K in Step]: Failed | null };
  /** What the latest failed attempt at each step that read GitHub's PRs found, whichever approval it was for (newestFound). */
  newest: { [K in Step]: number | null };
  /** The write whose outcome is not recorded yet. */
  flight: { step: Step; approval: 0 | 1 | 2; commit: string; after: number | null; drafted: boolean; read: WriteRead | null; url: string | null } | null;
  github: { head: string | null; prs: { number: number; by: 'callboard' | 'someone'; title: string; body: string }[] };
}

const START: State = { approved: 0, commit: 'c1', recorded: null, failed: { draft: null, open: null }, newest: { draft: null, open: null }, flight: null, github: { head: null, prs: [] } };

const STEPS = [
  // A pass, and what becomes of the create if it starts one.
  'pass: answered', 'pass: refused', 'pass: lost before it read', 'pass: lost before GitHub took it', 'pass: lost after GitHub took it',
  // The next look at a write that ended: GitHub lists its PRs, or the list fails.
  'settle', 'settle: the list fails',
  'approve', 'retry', 'a second round converges', 'someone opens a PR', 'the developer records the newest PR',
] as const;
type Name = (typeof STEPS)[number];

/** The parts under test, one of which a test may break. */
interface Parts {
  decide: (f: Ask) => Act;
  write: typeof guardedWrite;
  newestBefore: typeof rules.newestBefore;
  lostOpen: typeof rules.lostOpen;
  /** The number an open is guarded by, of those kept (openingOf in src/publishing/publish.ts). */
  guard: (s: State) => number | null;
}
const REAL: Parts = { decide: nextPublish, write: guardedWrite, newestBefore: rules.newestBefore, lostOpen: rules.lostOpen, guard: (s) => s.newest.open ?? s.newest.draft };

const urlOf = (n: number) => `https://github.com/${SLUG}/pull/${n}`;
const textOf = (step: Step, approval: number) => (step === 'draft' ? draftText(BRANCH) : APPROVED[approval - 1]!);

/** GitHub's list of the PRs from the branch, the newest first. Each follows the branch's head. */
const listed = (s: State): ListedPr[] => s.github.prs.map((p) => ({
  number: p.number, url: urlOf(p.number), title: p.title, body: p.body, headRefOid: s.github.head!,
  author: { login: p.by }, headRepository: { name: 'demo' }, headRepositoryOwner: { login: 'acme' },
})).reverse();

class Lost extends Error {}

/** What a pass reads of the model for the decision. No fact is asked for that this does not say: another would throw. */
function facts(s: State): Ask {
  const pr = s.github.prs.find((p) => p.number === s.recorded);
  const of = (step: Step): Attempt => (!s.failed[step] ? 'none' : s.failed[step].retry ? 'retry' : 'failed');
  return {
    writeUnderWay: () => s.flight !== null, approval: () => (s.approved ? 'yes' : 'none'), delivery: () => true, converged: () => true, parked: () => false,
    draftAllowedThen: () => true, draftAllowedNow: () => true, pr: () => (pr ? 'draft' : 'none'), hasApprovedText: () => false, hasCommits: () => true,
    privateCommit: () => false, pushed: () => s.github.head === s.commit, pushAttempt: () => 'none', destination: () => 'ok', descends: () => true,
    draftAttempt: () => of('draft'), openAttempt: () => of('open'), privateText: () => false, textSet: () => pr?.body === APPROVED[s.approved - 1]?.body, bodyAttempt: () => 'none',
    readyWanted: () => false, readSince: () => true, headConverged: () => true, readyAttempt: () => 'none', textEdited: () => false,
    base: () => 'ok', retargetAttempt: () => 'none', rebaseOwed: () => false, belowThere: () => true, scanHolds: () => true, movePending: () => false, forceable: () => true, ours: () => false, atBottom: () => true,
  };
}

/** The state after a step, or null when it changes nothing. */
function after(from: State, name: Name, parts: Parts, dir: string): State | null {
  const s = structuredClone(from);
  const top = () => Math.max(0, ...s.github.prs.map((p) => p.number));
  switch (name) {
    case 'approve':
      if (s.approved === 2) return null;
      s.approved++;
      s.failed.open = null;
      return s;
    case 'retry':
      if (![s.failed.draft, s.failed.open].some((x) => x && !x.retry)) return null;
      for (const x of [s.failed.draft, s.failed.open]) if (x) x.retry = true;
      return s;
    case 'a second round converges':
      if (s.commit === 'c2') return null;
      s.commit = 'c2';
      return s;
    case 'someone opens a PR':
      if (!s.github.head || s.github.prs.some((p) => p.by === 'someone')) return null;
      s.github.prs.push({ number: top() + 1, by: 'someone', title: 'By hand', body: '' });
      return s;
    case 'the developer records the newest PR':
      if (s.recorded !== null || !top()) return null;
      s.recorded = top();
      return s;
    case 'settle':
    case 'settle: the list fails':
      return s.flight && settle(s, name === 'settle', parts);
  }
  const act = parts.decide(facts(s));
  if (act.do === 'push') {
    s.github.head = s.commit;
    return s;
  }
  if (act.do === 'set-text') {
    Object.assign(s.github.prs.find((p) => p.number === s.recorded)!, textOf('open', s.approved));
    return s;
  }
  if (act.do !== 'draft' && act.do !== 'open') {
    assert.ok(act.do === 'nothing' || act.do === 'wait', `the model has no ${act.do}`);
    return null;
  }

  // As openDraft, open, and create in src/publishing/publish.ts.
  const step = act.do;
  const flight: NonNullable<State['flight']> = {
    step, approval: s.approved, commit: s.commit, after: step === 'open' ? parts.guard(s) : s.newest.draft, drafted: s.newest.draft !== null, read: null, url: null,
  };
  s.flight = flight;
  if (name === 'pass: lost before it read') return s;
  const spec: WriteSpec = {
    kind: 'open', push: ['push'], head: ['api'], list: listArgs(SLUG, BRANCH, 'main', 'number'), commit: s.commit, after: flight.after, create: ['pr', 'create'],
  };
  const call: RunCommand = (file, args) => {
    const ok = (out: string) => ({ ok: true, out, err: '' });
    if (file === 'git') return s.github.head === s.commit ? ok('') : { ok: false, out: '', err: 'rejected' };
    if (args[0] === 'api') return ok(`${s.github.head}\n`);
    if (args[1] === 'list') return ok(JSON.stringify(listed(s).map((p) => ({ number: p.number }))));
    assert.deepEqual(args, spec.create);
    if (name === 'pass: refused') return { ok: false, out: '', err: 'refused' };
    if (name === 'pass: lost before GitHub took it') throw new Lost();
    s.github.prs.push({ number: top() + 1, by: 'callboard', ...textOf(step, s.approved) });
    if (name === 'pass: lost after GitHub took it') throw new Lost();
    return ok(urlOf(top()));
  };
  rmSync(join(dir, 'read.json'), { force: true });
  writeFileSync(join(dir, 'spec.json'), JSON.stringify(spec));
  try {
    const end = parts.write(dir, call);
    if (end.status === 0) flight.url = end.out;
  } catch (e) {
    if (!(e instanceof Lost)) throw e;
  }
  flight.read = JSON.parse(readFileSync(join(dir, 'read.json'), 'utf8')) as WriteRead;
  return s;
}

/** As settleOpen in src/publishing/publish.ts. */
function settle(s: State, lists: boolean, parts: Parts): State {
  const x = s.flight!;
  s.flight = null;
  const newest = parts.newestBefore(x.after, x.read);
  const fail = () => {
    if (x.step === 'draft' || x.approval === s.approved) s.failed[x.step] = { newest, retry: false };
    if (newest !== null) s.newest[x.step] = newest;
    return s;
  };
  const opened = (number: number, draft: boolean) => {
    // Another was recorded meanwhile: it stays, and the row keeps no number.
    if (s.recorded !== null && s.recorded !== number) s.failed[x.step] = { newest: null, retry: false };
    else {
      s.recorded = number;
      s.failed[draft ? 'draft' : 'open'] = null;
    }
    return s;
  };
  if (x.url) return opened(Number(x.url.split('/').at(-1)), x.step === 'draft');
  if (newest === null || !lists) return fail();
  const since = rules.openedSince(listed(s), newest);
  const own = parts.lostOpen(since, { slug: SLUG, branch: BRANCH, commit: x.commit, login: 'callboard', step: x.step, drafted: x.drafted, earlier: APPROVED.slice(0, Math.max(0, x.approval - 1)), ...textOf(x.step, x.approval) });
  return own ? opened(own.pr.number, own.draft) : fail();
}

const own = (s: State) => s.github.prs.filter((p) => p.by === 'callboard');

/** Every state that some sequence of steps reaches, and the shortest sequence that breaks each rule. */
function explore(t: TestContext, broken: Partial<Parts> = {}): { states: number; taken: number; twice: string | null; missed: string | null; done: Set<Name> } {
  const parts = { ...REAL, ...broken };
  const dir = tempDir(t);
  const seen = new Set([JSON.stringify(START)]);
  const done = new Set<Name>();
  let layer: { s: State; path: Name[] }[] = [{ s: START, path: [] }];
  let taken = 0;
  let twice: string | null = null;
  let missed: string | null = null;
  while (layer.length) {
    const next: typeof layer = [];
    for (const { s, path } of layer) {
      for (const name of STEPS) {
        const to = after(s, name, parts, dir);
        if (!to) continue;
        taken++;
        done.add(name);
        const steps = [...path, name];
        if (own(to).length > 1) {
          // It goes no further: a broken part could open more without end.
          twice ??= steps.join(' → ');
          continue;
        }
        // The only PR there is Callboard's own, and GitHub listed it.
        if (name === 'settle' && to.recorded === null && own(to).length && to.github.prs.length === 1) missed ??= steps.join(' → ');
        const key = JSON.stringify(to);
        if (seen.has(key)) continue;
        seen.add(key);
        next.push({ s: to, path: steps });
      }
    }
    layer = next;
  }
  return { states: seen.size, taken, twice, missed, done };
}

test('no sequence of lost answers opens a second PR, and one that was opened is found', (t) => {
  const r = explore(t);
  assert.equal(r.twice, null);
  assert.equal(r.missed, null);
  assert.deepEqual(STEPS.filter((x) => !r.done.has(x)), [], 'steps no sequence took');
  t.diagnostic(`${r.states} states, all there are; ${r.taken} steps`);
});

test('without the parts that keep from it, a sequence opens a second PR, or loses the one opened', (t) => {
  // The child writes whatever is newer than the first attempt found.
  const unguarded = explore(t, {
    write: (dir, call) => {
      const spec = JSON.parse(readFileSync(join(dir, 'spec.json'), 'utf8')) as WriteSpec & { kind: 'open' };
      writeFileSync(join(dir, 'spec.json'), JSON.stringify({ ...spec, after: null }));
      return guardedWrite(dir, call);
    },
  });
  assert.ok(unguarded.twice, 'the guard');
  t.diagnostic(`without the guard: ${unguarded.twice}`);
  // The latest attempt's number, in place of the first's: a PR of the first is below it.
  const forgets = explore(t, { newestBefore: (a, read) => read?.newest ?? a });
  assert.ok(forgets.twice, "the first attempt's number");
  t.diagnostic(`with the latest attempt's number: ${forgets.twice}`);
  assert.ok(explore(t, { lostOpen: () => null }).missed, 'the rule for a lost open');
  // The number kept for the latest approval only: a second approval's first open has none.
  const perApproval = explore(t, { guard: (s) => s.failed.open?.newest ?? s.newest.draft });
  assert.ok(perApproval.twice, 'the number an earlier approval found');
  t.diagnostic(`with each approval's own number: ${perApproval.twice}`);
  // A draft lost before the approval, looked for with the approved text only.
  assert.ok(explore(t, { lostOpen: (since, o) => rules.lostOpen(since, { ...o, drafted: false }) }).missed, 'the placeholder text');
  // A PR lost under one approval, looked for with a later one's text only.
  assert.ok(explore(t, { lostOpen: (since, o) => rules.lostOpen(since, { ...o, earlier: [] }) }).missed, 'the texts approved before');
});
