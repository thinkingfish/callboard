// What Callboard does next with a task's PR (nextPublish, src/core/publish.ts)
// in every case, against rules written apart from it.
//
// A fact is given each of its values the first time anything asks for it, the
// decision or a rule, and every branch is followed. So a rule holds for each
// value of a fact the decision never read: take out the check for private
// names, and the same push stands for a clean commit and for one that holds a
// name. What the decision read is kept apart, before any rule asks, and has
// rules of its own.
//
// That the rules are enough is checked too: each condition of the decision is
// taken out in turn, and made to hold always, and a rule must break each time.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { nextPublish, type Act, type Ask, type Facts } from '../../src/core/publish.ts';
import { ROOT, tempDir } from '../base.ts';

type Decide = (f: Ask) => Act;
type Read = Partial<Facts>;

const either = [false, true] as const;
const attempt = ['none', 'failed', 'retry'] as const;
const VALUES: { [K in keyof Facts]: readonly Facts[K][] } = {
  writeUnderWay: either,
  approval: ['none', 'before-publishing', 'yes'],
  delivery: either,
  converged: either,
  parked: either,
  draftAllowedThen: either,
  draftAllowedNow: either,
  pr: ['none', 'unread', 'draft', 'ready', 'closed', 'merged'],
  hasApprovedText: either,
  hasCommits: either,
  privateCommit: either,
  pushed: either,
  pushAttempt: attempt,
  destination: ['ok', 'wait', 'problem'],
  descends: either,
  draftAttempt: attempt,
  openAttempt: attempt,
  privateText: either,
  textSet: either,
  bodyAttempt: attempt,
  readyWanted: either,
  readSince: either,
  headConverged: either,
  readyAttempt: attempt,
  textEdited: either,
  base: ['ok', 'retarget', 'changed'],
  retargetAttempt: attempt,
  rebaseOwed: either,
  belowThere: either,
  scanHolds: either,
  movePending: either,
  forceable: either,
  ours: either,
  atBottom: either,
};
const NAMES = Object.keys(VALUES) as (keyof Facts)[];

/** Calls visit once for each way the facts it asks for can stand; returns how many. */
function everyCase(visit: (f: Ask, asked: () => Read) => void): number {
  const path: { of: readonly unknown[]; i: number }[] = [];
  for (let n = 1; ; n++) {
    const seen = new Map<keyof Facts, unknown>();
    const ask = (k: keyof Facts) => () => {
      if (!seen.has(k)) {
        if (seen.size === path.length) path.push({ of: VALUES[k], i: 0 });
        const at = path[seen.size]!;
        seen.set(k, at.of[at.i]);
      }
      return seen.get(k);
    };
    visit(Object.fromEntries(NAMES.map((k) => [k, ask(k)])) as unknown as Ask, () => Object.fromEntries(seen) as Read);
    while (path.length && path.at(-1)!.i === path.at(-1)!.of.length - 1) path.pop();
    if (!path.length) return n;
    path.at(-1)!.i++;
  }
}

const WRITES = ['push', 'force-push', 'draft', 'open', 'set-text', 'ready', 'retarget'];
const writes = (a: Act) => WRITES.includes(a.do);
const opens = (a: Act) => a.do === 'draft' || a.do === 'open';
/** What an act is an attempt at: a write, or its refusal, which is recorded as a failed attempt. */
const step = (a: Act) => (a.do === 'refuse' ? a.step : a.do === 'set-text' ? 'body' : a.do === 'force-push' ? 'push' : a.do);

/** Whether an approval, or else the setting, lets the task be published. */
const allowed = (f: Ask) => f.approval() !== 'none' || (f.delivery() && !f.parked() && f.converged() && f.draftAllowedThen() && f.draftAllowedNow());
/** Whether the PR, if there is one, may still change. */
const live = (f: Ask) => f.pr() !== 'merged' && f.pr() !== 'closed';
/** Whether nothing keeps the converged commit in, and all before it is done. */
const clear = (f: Ask) => !f.writeUnderWay() && allowed(f) && live(f) && !(f.pr() !== 'none' && f.hasApprovedText()) && (!f.converged() || (f.hasCommits() && !f.privateCommit())) && based(f);
/** Whether the PR, if there is one, merges into the branch it should. */
const based = (f: Ask) => f.pr() === 'none' || f.base() === 'ok';
/** Whether what a stacked commit builds on lets it go to GitHub. */
const grounded = (f: Ask) => !f.rebaseOwed() && f.belowThere();
const out = (f: Ask) => f.converged() && f.pushed();

/** Each says what an act must keep to: false breaks it. */
const RULES: Record<string, (f: Ask, a: Act) => boolean> = {
  'before an approval, only a push and the placeholder draft, and only where delivery, the task, and the setting then and now allow it': (f, a) =>
    !(writes(a) || a.do === 'refuse') || f.approval() !== 'none' || (allowed(f) && ['push', 'draft', 'retarget'].includes(step(a))),
  'after an approval, the PR opens with the approved text, never the placeholder': (f, a) => step(a) !== 'draft' || f.approval() === 'none',
  'a push is of a converged commit with changes beyond the base, not there yet': (f, a) => step(a) !== 'push' || (f.converged() && f.hasCommits() && !f.pushed()),
  'one write at a time': (f, a) => a.do === 'wait' || !f.writeUnderWay(),
  'nothing on a merged or closed PR': (f, a) => !(writes(a) || a.do === 'refuse') || live(f),
  'a PR is opened only where none is on record': (f, a) => !(opens(a) || step(a) === 'open' || step(a) === 'draft') || f.pr() === 'none',
  'a PR is opened only on a converged commit that is pushed': (f, a) => !opens(a) || (f.converged() && f.hasCommits() && f.pushed()),
  'no commit with a private name leaves': (f, a) => !writes(a) || a.do === 'retarget' || !f.converged() || !f.privateCommit(),
  'no text with a private name leaves': (f, a) => !(opens(a) || a.do === 'set-text') || !f.privateText(),
  'never a push that needs force': (f, a) => a.do !== 'push' || f.descends(),
  'a forced push is only of a commit that needs one, while a move is pending, over a commit Callboard put there, on a branch that may be rewritten': (f, a) =>
    a.do !== 'force-push' || (!f.descends() && f.movePending() && f.forceable() && f.ours()),
  'nothing goes to GitHub before what it builds on is there': (f, a) => !(['push', 'force-push'].includes(a.do) || opens(a)) || f.belowThere(),
  'no push while what the check for private names left out may not be on GitHub': (f, a) => !['push', 'force-push'].includes(a.do) || f.scanHolds(),
  'nothing goes to GitHub while a rebase is owed': (f, a) => !(['push', 'force-push'].includes(a.do) || opens(a)) || !f.rebaseOwed(),
  'a PR moves only from a base it is to leave': (f, a) => a.do !== 'retarget' || (f.pr() !== 'none' && f.base() === 'retarget'),
  'a failed retarget is not repeated by itself': (f, a) => step(a) !== 'retarget' || f.retargetAttempt() !== 'failed',
  'a PR on the wrong base takes no other write': (f, a) => !writes(a) || a.do === 'retarget' || based(f),
  'ready only at the bottom of its stack': (f, a) => a.do !== 'ready' || f.atBottom(),
  'a push and an open go only where the destination was checked': (f, a) => !(step(a) === 'push' && writes(a) || opens(a)) || f.destination() === 'ok',
  'a failed push is not repeated by itself': (f, a) => step(a) !== 'push' || f.pushAttempt() !== 'failed',
  'a failed draft is not repeated by itself': (f, a) => step(a) !== 'draft' || f.draftAttempt() !== 'failed',
  'a failed open is not repeated by itself': (f, a) => step(a) !== 'open' || f.openAttempt() !== 'failed',
  'a failed edit is not repeated by itself': (f, a) => step(a) !== 'body' || f.bodyAttempt() !== 'failed',
  'a failed ready is not repeated by itself': (f, a) => step(a) !== 'ready' || f.readyAttempt() !== 'failed',
  'the text set is an approved one, on a PR that lacks it': (f, a) => step(a) !== 'body' || (f.approval() !== 'none' && f.pr() !== 'none' && !f.textSet()),
  'ready only when asked for, on a draft': (f, a) => a.do !== 'ready' || (f.approval() !== 'none' && f.readyWanted() && f.pr() === 'draft'),
  'ready only with the approved text on it, unedited': (f, a) => a.do !== 'ready' || (f.textSet() && !f.textEdited()),
  'ready only on the converged commit, as read since': (f, a) => a.do !== 'ready' || (f.converged() && f.headConverged() && f.readSince()),
  'a text GitHub has is noted, not set again': (f, a) => step(a) !== 'body' || !f.hasApprovedText(),
  'a text is noted only where GitHub has it': (f, a) => a.do !== 'note-text' || (allowed(f) && f.pr() !== 'none' && f.hasApprovedText()),
  'a body approved before Callboard published opens no PR': (f, a) => step(a) !== 'open' || f.approval() === 'yes',
  'a refusal is for what is so': (f, a) => a.do !== 'refuse' || (a.why === 'force' ? !f.descends() && !(f.movePending() && f.ours()) : a.why === 'protected' ? !f.descends() && f.movePending() && !f.forceable() : a.why === 'base' ? f.base() === 'changed' : a.why === 'destination' ? f.destination() === 'problem' : f.privateText()),

  // A function that always waits would keep all of the above. What nothing stands in the way of is done, or refused where the developer must see why.
  'a text GitHub has is noted, whatever else waits': (f, a) =>
    a.do === 'note-text' || f.writeUnderWay() || !allowed(f) || f.pr() === 'none' || !f.hasApprovedText(),
  'a converged commit is pushed': (f, a) => step(a) === 'push' || !(clear(f) && f.converged() && !f.pushed() && f.pushAttempt() !== 'failed' && f.destination() !== 'wait' && grounded(f) && (f.destination() === 'problem' || f.scanHolds())),
  'a converged, pushed change is opened as a draft before the approval': (f, a) =>
    step(a) === 'draft' || !(clear(f) && out(f) && f.approval() === 'none' && f.pr() === 'none' && f.draftAttempt() !== 'failed' && f.destination() !== 'wait' && grounded(f)),
  'an approved, converged, pushed change is opened': (f, a) =>
    step(a) === 'open' || !(clear(f) && out(f) && f.approval() === 'yes' && f.pr() === 'none' && f.openAttempt() !== 'failed' && f.destination() !== 'wait' && grounded(f)),
  'an approved text goes on the PR, under review or not': (f, a) =>
    step(a) === 'body' || !(clear(f) && (!f.converged() || f.pushed()) && f.approval() !== 'none' && f.pr() !== 'none' && !f.textSet() && f.bodyAttempt() !== 'failed'),
  'a draft that was asked to be ready is marked ready': (f, a) =>
    a.do === 'ready' || !(clear(f) && out(f) && f.approval() !== 'none' && f.pr() === 'draft' && f.textSet() && f.readyWanted() && f.readSince() && f.headConverged() && f.readyAttempt() !== 'failed' && !f.textEdited() && f.atBottom()),
  'a PR on a base it is to leave is moved, under review or not': (f, a) =>
    step(a) === 'retarget' || f.writeUnderWay() || !allowed(f) || !live(f) || based(f) || f.hasApprovedText() || f.retargetAttempt() === 'failed',
};

/** Over what the decision read, recorded before any rule asked. */
const BEFORE_ANY = ['writeUnderWay', 'approval', 'delivery', 'converged', 'parked', 'draftAllowedThen', 'draftAllowedNow'];
const READS: Record<string, (r: Read) => boolean> = {
  'nothing else is read while a write is under way': (r) => !r.writeUnderWay || Object.keys(r).length === 1,
  'nothing of the PR, git, or GitHub is read for a task with no approval that nothing allows': (r) =>
    r.approval !== 'none' || (r.delivery && r.converged && !r.parked && r.draftAllowedThen && r.draftAllowedNow) || Object.keys(r).every((k) => BEFORE_ANY.includes(k)),
  'the setting is read only with no approval, for a round that converged, of a task that delivers and is not parked': (r) =>
    (r.draftAllowedThen === undefined && r.draftAllowedNow === undefined) || (r.approval === 'none' && r.delivery === true && r.converged === true && r.parked === false),
  'what is below is read only for a commit that is to go to GitHub': (r) => r.belowThere === undefined || (r.converged === true && (r.pushed === false || r.pr === 'none')),
  'what the check for private names left out is looked for only for a commit that is to be pushed': (r) => r.scanHolds === undefined || (r.converged === true && r.privateCommit === false && r.pushed === false),
  'the setting now is read only where it was on then': (r) => r.draftAllowedNow === undefined || r.draftAllowedThen === true,
};

/** The first case that breaks each rule, and how many cases were tried; with anyOne, no more once a rule broke. */
function broken(decide: Decide, anyOne = false): { cases: number; rules: Map<string, string> } {
  const rules = new Map<string, string>();
  let cases = 0;
  const note = (name: string, a: Act, r: Read) => rules.has(name) || rules.set(name, `${JSON.stringify(a)} with ${JSON.stringify(r)}`);
  for (const [name, rule] of Object.entries(RULES)) {
    if (anyOne && rules.size) return { cases, rules };
    cases += everyCase((f, asked) => {
      const a = decide(f);
      if (!rule(f, a)) note(name, a, asked());
    });
  }
  cases += everyCase((f, asked) => {
    const a = decide(f);
    const read = asked();
    for (const [name, rule] of Object.entries(READS)) if (!rule(read)) note(name, a, read);
  });
  return { cases, rules };
}

test('the decision keeps every rule in every case', (t) => {
  const { cases, rules } = broken(nextPublish);
  assert.deepEqual([...rules], []);
  // Every act there is comes out of some case, so no rule is kept for want of one.
  const acts = new Set<string>();
  const paths = everyCase((f) => {
    const a = nextPublish(f);
    acts.add(a.do === 'refuse' ? `refuse ${a.step}: ${a.why}` : a.do);
  });
  assert.deepEqual([...acts].sort(), [
    'draft', 'force-push', 'note-text', 'nothing', 'open', 'push', 'ready', 'refuse body: private text', 'refuse draft: destination', 'refuse draft: private text',
    'refuse open: destination', 'refuse open: private text', 'refuse push: destination', 'refuse push: force', 'refuse push: protected', 'refuse retarget: base', 'retarget', 'set-text', 'wait',
  ]);
  t.diagnostic(`${paths} paths, ${cases} cases with the rules' own questions`);
});

test('a decision without any one of its conditions, or that takes one to hold always, breaks a rule', async (t) => {
  const dir = tempDir(t);
  const src = readFileSync(join(ROOT, 'src/core/publish.ts'), 'utf8');
  const body = src.indexOf('export function nextPublish');
  assert.ok(body > 0);
  // One condition to an if, so that each is tried by itself.
  const ifs = [...src.matchAll(/\bif \((.+?)\) (?=return |\{)/g)].filter((m) => m.index > body);
  assert.equal(ifs.length, src.slice(body).match(/\bif\b/g)!.length, 'every if of the decision is found');
  assert.ok(!/&&|\|\||\?/.test(src.slice(body).replace(/\/\/.*/g, '')), 'no condition is hidden in an expression');
  const missed: string[] = [];
  for (const [i, m] of ifs.entries()) {
    for (const value of ['false', 'true']) {
      const at = m.index + 'if ('.length;
      const file = join(dir, `${i}-${value}.ts`);
      writeFileSync(file, src.slice(0, at) + value + src.slice(at + m[1]!.length));
      const { nextPublish: changed } = (await import(pathToFileURL(file).href)) as { nextPublish: Decide };
      if (!broken(changed, true).rules.size) missed.push(`if (${m[1]}) taken as ${value}`);
    }
  }
  assert.deepEqual(missed, []);
  t.diagnostic(`${ifs.length} conditions, each taken out and taken as always so`);
});
