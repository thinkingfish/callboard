// The advisor's points go to the author before the developer is asked, with
// no session: the task converges seeded, and the advisor's signals come from
// a seat written into the database, as its session would send them. The
// question waits for the read, then for the author's answers, then for one
// check of the fixes, and for nothing after that. Which changes are read at
// all is in test/cli-routing.test.ts.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { adviceWorld, SEAT, type AdviceWorld } from './advice.ts';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from '../src/spawn.ts';
import { shortBriefing } from './briefing-fixtures.ts';
import { advance, clockNow, rows, savedHome } from './helpers.ts';

const MIN = 60_000;
const TWO = shortBriefing({ disagree: '- Three tries is too few. `draft.md:1`\n- The name misleads. `draft.md:1`' });
const ONE = shortBriefing({ disagree: '- Three tries is too few. `draft.md:1`', bigger: 'Two open tasks need the same budget.' });
const FINDING = '- [overstated] "fully tested": one test covers it.';
const NEW_TEXT = '## TL;DR\nRetries stop after five tries.\n\n## Changes\n- Two.\n';

const tests: { name: string; fn: (w: AdviceWorld, t: TestContext) => void | Promise<void> }[] = [];
const it = (name: string, fn: (w: AdviceWorld, t: TestContext) => void | Promise<void>) => void tests.push({ name, fn });

it('the question waits while the advisor reads, and opens in the pass that takes in a clean read', (w) => {
  assert.equal(w.question().status, 'waiting');
  assert.doesNotMatch(w.e.cb('attention'), new RegExp(`Q${w.qn}`), 'nothing is asked of the developer yet');
  assert.match(w.e.cbRaw({}, 'answer', `Q${w.qn}`, '--approve').out, /waits: the advisor is reading the change.*callboard briefing skip demo\.1/);
  w.brief(null);
  assert.equal(w.question().status, 'waiting', 'its look at the text is still to come');
  w.look(null);
  assert.equal(w.question().status, 'open');
  assert.equal(w.points().length, 0);
});

it('the points of the briefing and of the look go to the author in one prompt, and the question waits for the answers', (w) => {
  w.brief(TWO);
  assert.equal(w.toAuthor().length, 0, 'not before the look ended too');
  const k = w.look(FINDING);
  const b = w.briefing()!.id;
  assert.equal(w.question().status, 'waiting');
  const [h, ...more] = w.toAuthor();
  assert.ok(h && !more.length, 'one prompt');
  for (const s of [`B${b}.1`, `B${b}.2`, `K${k}.1`, 'Three tries is too few', 'The name misleads', 'fully tested']) assert.ok(h.prompt.includes(s), s);
  assert.match(h.prompt, new RegExp(`callboard advisor settle --task demo\\.1 --file`));
  assert.match(h.prompt, /check each .*in the code/i);
  assert.match(h.prompt, /callboard idea propose/);
  assert.match(w.e.cbRaw({}, 'answer', `Q${w.qn}`, '--approve').out, /waits: .*the author.*callboard briefing skip demo\.1/);
});

it('all kept: the question opens with both sides of each point, and no second read', (w) => {
  const b = w.brief(TWO);
  w.look(null);
  w.settle(`B${b}.1 kept: three is what the brief asks`, `B${b}.2 kept: it is the name in the API`);
  assert.equal(w.question().status, 'open');
  const shown = w.e.cb('briefing', 'show', w.task);
  assert.match(shown, new RegExp(`B${b}\\.1[^\\n]*Three tries is too few[\\s\\S]*kept: three is what the brief asks`));
  assert.match(shown, /kept: it is the name in the API/);
  assert.match(w.e.cb('attention'), /2 points[^.]*2 kept/);
  assert.equal(w.looks().filter((k) => k.second).length, 0);
});

for (const [order, first] of [['settle, then the new text', true], ['the new text, then settle', false]] as const) {
  it(`fixed in the text (${order}): the new question waits for one check of the fixes, then opens`, (w) => {
    const b = w.brief(null);
    const k = w.look(FINDING);
    const answer = `K${k}.1 fixed in text: it says one test now`;
    if (first) {
      w.settle(answer);
      assert.equal(w.question().status, 'waiting', 'the text it promises has not come');
      assert.equal(w.looks().filter((x) => x.second).length, 0, 'nothing to check yet');
    }
    const q2 = w.ask(NEW_TEXT);
    if (!first) {
      assert.equal(w.question(q2).status, 'waiting', 'the points are not answered');
      w.settle(answer);
    }
    assert.equal(w.question(q2).status, 'waiting');
    const second = w.looks().filter((x) => x.second);
    assert.equal(second.length, 1);
    assert.equal(second[0]!.question_id, q2);
    w.look(null);
    assert.equal(w.question(q2).status, 'open');
    assert.match(w.e.cb('briefing', 'show', w.task), new RegExp(`K${k}\\.1[\\s\\S]*fixed in the text: it says one test now`));
    assert.equal(w.briefings().length, 1, `only B${b}`);
  });
}

it('fixed in code: the question waits for the review, then the author is asked to renew its text, and the new one is checked', (w) => {
  const b = w.brief(ONE);
  w.look(null);
  const fix = w.s.commit('draft.md', 'draft v2: five tries\n', 'Try five times');
  w.settle(`B${b}.1 fixed in ${fix.slice(0, 12)}: five tries`);
  assert.equal(w.question().status, 'waiting');
  w.s.submit();
  w.e.cb('tick');
  w.s.review('converged');
  const prompts = rows<{ prompt: string }>(w.e, "SELECT prompt FROM handoffs WHERE task_id = ? AND kind = 'pr-body' ORDER BY id", w.task);
  assert.equal(prompts.length, 2, 'asked once more');
  assert.match(prompts[1]!.prompt, new RegExp(`Your PR body \\(Q${w.qn}\\) was written for commit`));
  assert.equal(w.looks().filter((x) => x.second).length, 0, 'the outdated text is not checked');
  assert.equal(w.briefings().length, 1, 'no second briefing');
  const q2 = w.ask(NEW_TEXT);
  assert.equal(w.question().status, 'withdrawn', 'replaced');
  assert.equal(w.question(q2).status, 'waiting');
  w.look('- [wrong] The fifth try never sleeps. `draft.md:1`');
  assert.equal(w.question(q2).status, 'open', 'what the check finds goes along');
  assert.equal(w.toAuthor().length, 1, 'and never back by itself');
  assert.match(w.e.cb('briefing', 'show', w.task), /The fifth try never sleeps/);
  // Nor is there a third read, whatever comes after.
  w.e.cb('answer', `Q${q2}`, '--comment', 'Say why five.');
  w.s.commit('draft.md', 'draft v3\n', 'More');
  w.s.submit();
  w.s.review('converged');
  const q3 = w.ask(NEW_TEXT.replace('Two', 'Three'));
  assert.equal(w.question(q3).status, 'open');
  assert.equal(w.briefings().length + w.looks().filter((k) => k.second).length, 2);
  assert.match(w.e.cb('attention'), /read round 2.*1 file.* changed since/s);
});

/** A briefing's one point, answered as fixed by a commit, which a rebase onto a main that moved on then replaces before its review ends: `then` does the rebase. */
function rebasedFix(w: AdviceWorld, then: (git: (...a: string[]) => string) => void): { b: number; fix: string; q2: number } {
  const b = w.brief(ONE);
  w.look(null);
  const git = (...a: string[]) => w.e.git('-C', w.s.worktree, ...a);
  const fix = w.s.commit('tries.md', 'five tries\n', 'Try five times');
  w.settle(`B${b}.1 fixed in ${fix}: five tries`);
  w.s.submit();
  w.e.cb('tick');
  writeFileSync(join(w.e.repo, 'other.md'), 'more\n');
  w.e.git('add', 'other.md');
  w.e.git('commit', '-qm', 'Main moves on');
  then(git);
  w.s.submit({ rebaseOf: fix });
  w.s.review('converged');
  w.s.review('converged');
  return { b, fix, q2: w.ask(NEW_TEXT) };
}

it('a fix whose commit a rebase replaced before it counted still counts (I574)', (w) => {
  const { b, fix, q2 } = rebasedFix(w, (git) => git('rebase', '-q', 'main'));
  assert.equal(w.question(q2).advice, 'check', 'on to the check of the fixes');
  assert.ok(w.points()[0]!.fixed_at);
  w.look(null);
  assert.equal(w.question(q2).status, 'open');
  assert.match(w.e.cb('briefing', 'show', w.task), new RegExp(`B${b}\\.1[\\s\\S]*fixed in ${fix.slice(0, 10)}: five tries`));
});

for (const [advisor, off] of [['with the advisor at work', false], ['with no advisor to check', true]] as const) {
  it(`a fix that a rewrite of the branch dropped counts for nothing, and holds the question no longer, ${advisor}`, (w) => {
    const { b, q2 } = rebasedFix(w, (git) => {
      git('reset', '-q', '--hard', 'HEAD~1');
      git('rebase', '-q', 'main');
      w.s.commit('draft.md', 'draft v2\n', 'Something else');
      if (off) atLimit(w);
    });
    assert.equal(w.question(q2).status, 'open', 'the developer has it');
    assert.equal(w.points()[0]!.fixed_at, null);
    assert.match(w.e.cb('briefing', 'show', w.task), new RegExp(`B${b}\\.1[\\s\\S]*the author says it is fixed, but not in this commit`));
    assert.match(w.offer(q2)!, /Three tries is too few/, 'and the comment still has the point');
  });
}

it('a fix still on the branch, and not yet in the question, is waited for', (w) => {
  const b = w.brief(ONE);
  w.look(null);
  const fix = w.s.commit('tries.md', 'five tries\n', 'Try five times');
  w.settle(`B${b}.1 fixed in ${fix}: five tries`);
  w.e.cb('tick');
  const { status, advice } = w.question();
  assert.deepEqual({ status, advice }, { status: 'waiting', advice: 'author' });
});

it('one point needs code and one needs wording: the new text alone does not do, nor the new commit alone', (w) => {
  const b = w.brief(ONE);
  const k = w.look(FINDING);
  const fix = w.s.commit('draft.md', 'draft v2: five tries\n', 'Try five times');
  w.settle(`B${b}.1 fixed in ${fix}: five tries`, `K${k}.1 fixed in text: says one test`);
  const q2 = w.ask(NEW_TEXT);
  assert.equal(w.question(q2).status, 'waiting', 'the commit is not in it');
  assert.equal(w.looks().filter((x) => x.second).length, 0);
  w.gone();
  assert.equal(w.question(q2).status, 'open', 'its author can bring nothing more');
  const shown = w.e.cb('briefing', 'show', w.task);
  assert.match(shown, new RegExp(`B${b}\\.1[\\s\\S]*the author says it is fixed, but not in this commit`));
  assert.match(shown, new RegExp(`B${b}\\.1 \\(on the change at commit \\w{10}; no commit came after it\\) Three tries`), 'a point on the change names no text');
  assert.match(shown, new RegExp(`K${k}\\.1[\\s\\S]*fixed in the text`));
  // Open for the comment too.
  assert.match(w.offer(q2)!, /Three tries is too few/);
});

it('the same points, with the new commit and the old text', (w) => {
  const b = w.brief(ONE);
  const k = w.look(FINDING);
  const fix = w.s.commit('draft.md', 'draft v2: five tries\n', 'Try five times');
  w.settle(`B${b}.1 fixed in ${fix}: five tries`, `K${k}.1 fixed in text: says one test`);
  w.s.submit();
  w.s.review('converged');
  const q2 = w.ask(w.body);
  assert.equal(w.question(q2).status, 'waiting', 'the wording is as it was');
  w.gone();
  assert.equal(w.question(q2).status, 'open');
  assert.doesNotMatch(w.offer(q2)!, /Three tries is too few/, 'the fixed point is not posted');
  assert.match(w.offer(q2)!, /same budget/);
  w.e.cb('answer', `Q${q2}`, '--approve');
  assert.match(w.e.cb('attention'), /\[advisor\][\s\S]*fully tested/, 'the open one is an item once approved');
  assert.doesNotMatch(w.e.cb('attention'), /Three tries is too few/, 'the fixed one is not');
  const shown = w.e.cb('briefing', 'show', w.task);
  assert.match(shown, new RegExp(`B${b}\\.1[\\s\\S]*fixed in ${fix.slice(0, 10)}`));
  assert.match(shown, new RegExp(`K${k}\\.1[\\s\\S]*but not in this text`));
  assert.doesNotMatch(w.e.cb('attention'), /\[advisor\]/, 'read with the points, it is gone');
});

it("the author's session ends between settle and the new text: the old question shows the point as open", (w) => {
  w.brief(null);
  const k = w.look(FINDING);
  w.settle(`K${k}.1 fixed in text: says one test`);
  w.gone();
  assert.equal(w.question().status, 'open');
  assert.match(w.e.cb('briefing', 'show', w.task), /the author says it is fixed, but not in this text/);
});

it('briefing skip opens the question at once, whether it waits for the advisor or for the author', (w, t) => {
  const back = savedHome(t, w.e);
  assert.match(w.e.cb('briefing', 'skip', w.task), /Q\d+ is before you/);
  w.e.cb('tick');
  assert.equal(w.question().status, 'open');
  back();
  const b = w.brief(ONE);
  w.look(null);
  assert.equal(w.question().status, 'waiting');
  w.e.cb('briefing', 'skip', w.task);
  w.e.cb('tick');
  assert.equal(w.question().status, 'open');
  assert.match(w.e.cb('briefing', 'show', w.task), new RegExp(`B${b}\\.1[\\s\\S]*open: the author has not answered it`));
  assert.equal(w.toAuthor().filter((h) => h.status === 'pending').length, 0, 'the prompt is called off');
});

it("the briefing's point goes to the author at 15 minutes though the look has not ended, and a later one goes along", (w) => {
  const b = w.brief(ONE);
  advance(w.e, 14 * MIN);
  w.e.cb('tick');
  assert.equal(w.toAuthor().length, 0);
  advance(w.e, 2 * MIN);
  w.e.cb('tick');
  assert.equal(w.toAuthor().length, 1);
  w.look(FINDING);
  assert.equal(w.toAuthor().length, 1, 'a closed batch does not open again');
  w.settle(`B${b}.1 kept: it is enough`);
  assert.equal(w.question().status, 'open');
  assert.match(w.e.cb('briefing', 'show', w.task), /fully tested/);
});

for (const point of ['advice-closed', 'advice-saved']) {
  it(`a watcher that exits at ${point}, as it takes the points in, sends the author one prompt after it starts again`, (w) => {
    w.brief(TWO);
    w.sql("UPDATE advisor_checks SET status = 'failed', reason = 'it ended' WHERE purpose = 'look'");
    assert.equal(w.e.cbRaw({ CALLBOARD_CRASH_AT: point }, 'tick').status, 70);
    w.e.cb('tick');
    w.e.cb('tick');
    assert.deepEqual([w.toAuthor().length, w.points().length], [1, 2]);
    assert.deepEqual([w.question().status, w.question().advice], ['waiting', 'author']);
  });
}

it('a read that comes after the 15 minutes, before a pass notices, holds nothing: the question opens with it', (w) => {
  advance(w.e, 16 * MIN);
  w.brief(ONE);
  assert.equal(w.question().status, 'open');
  assert.equal(w.toAuthor().length, 0);
  assert.match(w.offer(w.qn)!, /Three tries is too few/);
});

it('a look that comes after the 15 minutes is not among the points of a briefing that came in time', (w) => {
  const b = w.brief(ONE);
  advance(w.e, 16 * MIN);
  w.look(FINDING);
  assert.equal(w.toAuthor().length, 1);
  assert.doesNotMatch(w.toAuthor()[0]!.prompt, /fully tested/);
  w.settle(`B${b}.1 kept: it is enough`);
  assert.equal(w.question().status, 'open');
  assert.match(w.e.cb('briefing', 'show', w.task), /fully tested/);
});

it('a look that came in time counts, though a pass takes it in later', (w) => {
  w.brief(ONE);
  advance(w.e, 14 * MIN);
  w.sql("UPDATE advisor_checks SET status = 'findings', findings = ?, count = 1, done_at = ? WHERE purpose = 'look'", FINDING, new Date(clockNow(w.e)).toISOString());
  advance(w.e, 2 * MIN);
  w.e.cb('tick');
  assert.match(w.toAuthor()[0]!.prompt, /fully tested/);
});

it('with nothing received in 15 minutes the question opens, and what comes later goes along', (w) => {
  advance(w.e, 16 * MIN);
  w.e.cb('tick');
  assert.equal(w.question().status, 'open');
  assert.match(w.e.cb('attention'), /The advisor is still reading the change; approving does not wait for it\./);
  w.brief(ONE);
  assert.equal(w.question().status, 'open');
  assert.equal(w.toAuthor().length, 0);
  assert.match(w.offer(w.qn)!, /Three tries is too few/, 'the late briefing is offered');
});

it('a look that fails keeps no point back, and a briefing that fails opens the question', (w, t) => {
  const back = savedHome(t, w.e);
  w.brief(ONE);
  w.sql("UPDATE advisor_checks SET status = 'failed', reason = 'it ended' WHERE purpose = 'look'");
  w.e.cb('tick');
  assert.equal(w.toAuthor().length, 1);
  back();
  w.sql("UPDATE briefings SET status = 'failed', reason = 'its session ended'");
  w.e.cb('tick');
  assert.equal(w.question().status, 'open');
  assert.match(w.e.cb('attention'), /No briefing: its session ended/);
});

it('a settle that leaves a point out, or names a commit that fixes nothing, is refused and records nothing', (w) => {
  const b = w.brief(TWO);
  w.look(null);
  assert.match(w.settle(`B${b}.1 kept: a`), /B\d+\.2 has no answer/);
  const old = w.e.git('rev-parse', w.s.branch);
  assert.match(w.settle(`B${b}.1 fixed in ${old}: it was there`, `B${b}.2 kept: b`), /was made on/);
  assert.match(w.settle(`B${b}.1 fixed in 0123456789ab: gone`, `B${b}.2 kept: b`), /is no commit of feat\/demo/);
  assert.ok(w.points().every((p) => p.kept === null));
  assert.equal(w.question().status, 'waiting');
});

it('a commit that was rebased away is answered again while the question waits', (w) => {
  const b = w.brief(ONE);
  w.look(null);
  const one = w.s.commit('draft.md', 'v2\n', 'Fix');
  w.settle(`B${b}.1 fixed in ${one}: a`);
  const two = w.s.commit('draft.md', 'v3\n', 'Fix again');
  w.settle(`B${b}.1 fixed in ${two}: b`);
  assert.equal(w.points()[0]!.fix_commit, two);
});

it('the answers stand once the check of the fixes began: one that names another fix is refused', (w) => {
  const b = w.brief(ONE);
  w.look(null);
  w.settle(`B${b}.1 fixed in text: it says five now`);
  const q2 = w.ask(NEW_TEXT);
  assert.equal(w.question(q2).advice, 'check');
  const later = w.s.commit('draft.md', 'v2\n', 'Fix');
  assert.match(w.settle(`B${b}.1 fixed in ${later}: five`), /the advisor is checking the fixes you named/);
  assert.equal(w.points()[0]!.fix_commit, null);
  w.look(null);
  assert.equal(w.question(q2).status, 'open');
  assert.match(w.e.cb('briefing', 'show', w.task), /it says five now/);
});

for (const both of [false, true]) {
  it(`a text that goes back to the wording the point was made on opens it again${both ? ', though the commit that was named with it stays' : ''}`, (w) => {
    const b = w.brief(ONE);
    w.look(null);
    const fix = both ? w.s.commit('draft.md', 'v2\n', 'Fix') : null;
    w.settle(`B${b}.1 fixed in ${fix ? `${fix} and text` : 'text'}: it says five now`);
    if (both) {
      w.s.submit();
      w.s.review('converged');
    }
    const q2 = w.ask(NEW_TEXT);
    assert.equal(w.question(q2).advice, 'check');
    const q3 = w.ask(w.body);
    assert.equal(w.question(q3).advice, 'check', 'it waits for no answer: the author has none left to give');
    assert.equal(w.toAuthor().length, 1);
    advance(w.e, 16 * MIN);
    w.e.cb('tick');
    assert.equal(w.question(q3).status, 'open');
    assert.match(w.e.cb('attention'), /0 fixed, 0 kept, 1 open/);
    assert.match(w.offer(q3)!, /Three tries is too few/);
    w.e.cb('answer', `Q${q3}`, '--approve');
    assert.match(w.e.cb('attention'), new RegExp(`\\[advisor\\][\\s\\S]*briefing show demo\\.1 B${b}`));
    assert.match(w.e.cb('briefing', 'show', w.task), /open: the author says it is fixed, but not in this text: it says five now/);
  });
}

it('a finding that came too late for the author stays before the developer when another text replaces the one it was made on', (w) => {
  const b = w.brief(ONE);
  advance(w.e, 16 * MIN);
  const k = w.look(FINDING);
  const fix = w.s.commit('draft.md', 'v2\n', 'Fix');
  w.settle(`B${b}.1 fixed in ${fix}: five`);
  w.s.submit();
  w.s.review('converged');
  const q2 = w.ask(w.body);
  advance(w.e, 16 * MIN);
  w.e.cb('tick');
  assert.equal(w.question(q2).advice, 'unchecked');
  assert.match(w.e.cb('attention').replace(/\s+/g, ' '), new RegExp(`On the text of Q${w.qn} at commit \\w+, which this one replaced, it also found 1 thing; 1 commit came after it, and the author has not answered it: callboard briefing show demo\\.1 K${k}\\.`));
  assert.equal(w.toAuthor().length, 1);
  assert.doesNotMatch(w.toAuthor()[0]!.prompt, /fully tested/);
  const back = w.e.cb('briefing', 'show', w.task);
  assert.match(back, new RegExp(`Also waiting for you, what it found on the text of Q${w.qn} at commit \\w+, which Q${q2} replaced; 1 commit came after it, and the author has not answered it \\(K${k}\\)`));
  w.e.cb('answer', `Q${q2}`, '--approve');
  assert.match(w.e.cb('attention').replace(/\s+/g, ' '), new RegExp(`\\[advisor\\].*On the text of Q${w.qn} at commit \\w+, which a later one replaced, the advisor found 1 thing.*1 commit came after it.*briefing show demo\\.1 K${k}`));
  w.e.cb('briefing', 'show', w.task, `K${k}`);
  assert.doesNotMatch(w.e.cb('attention'), /\[advisor\]/);
});

it('no look is taken while a review holds the question, and its 15 minutes start again after it', (w) => {
  w.brief(null);
  w.s.commit('draft.md', 'draft v2\n', 'More');
  w.s.submit();
  w.e.cb('tick');
  assert.equal(w.question().status, 'waiting');
  advance(w.e, 20 * MIN);
  w.e.cb('tick');
  w.s.review('converged');
  // Nor of a text its author is asked to renew: one that waited for the advisor when Callboard accepted a commit with no review waits for it no more.
  w.sql("UPDATE questions SET advice = 'advisor', advice_from = created_at WHERE id = ?", w.qn);
  w.e.cb('tick');
  assert.deepEqual([w.question().status, w.question().advice], ['waiting', null]);
  const q2 = w.ask(NEW_TEXT);
  assert.equal(w.question(q2).status, 'waiting', 'it waits for the look anew');
  w.look(null);
  assert.equal(w.question(q2).status, 'open');
  assert.equal(w.briefings().length, 1, 'the change is not read twice for a review nobody asked it about');
});

it('answered points take no question away: with only the journal changed since, the same one comes back with its comment', (w) => {
  const b = w.brief(ONE);
  w.look(null);
  w.settle(`B${b}.1 kept: three is enough`);
  assert.equal(w.question().status, 'open');
  const offer = w.offer(w.qn);
  assert.ok(offer);
  w.s.commit('docs/journal/2026-12-30-demo.md', '---\nstatus: open\n---\n\nResults.\n', 'Journal');
  w.s.submit();
  w.e.cb('tick');
  assert.equal(w.question().status, 'waiting');
  w.s.review('converged');
  assert.equal(w.question().status, 'open');
  assert.equal(w.offer(w.qn), offer);
  assert.match(w.e.cb('attention'), /Its text was written for commit \w+\. It would now describe \w+, where only the journal or the base changed/);
  assert.equal(w.toAuthor().length, 1);
});

it('a text the developer edited, which the advisor still checks, stays theirs when the author submits after the points', (w) => {
  const b = w.brief(ONE);
  w.look(null);
  w.settle(`B${b}.1 kept: three is enough`);
  w.sql("INSERT INTO advisor_checks (client, question_id, task_id, version, status, requested_at, purpose, findings, count) VALUES ('acme', ?, ?, 1, 'findings', '2026-01-01', 'edit', '- [wrong] x', 1)", w.qn, w.task);
  w.s.commit('draft.md', 'draft v2\n', 'More');
  w.s.submit();
  w.s.review('converged');
  assert.equal(w.question().status, 'open');
});

it('the comment leaves out what is fixed, names no reason, and goes only when the approval names the briefing', async (w, t) => {
  const b = w.brief(TWO);
  const k = w.look(FINDING);
  const fix = w.s.commit('draft.md', 'draft v2: five tries\n', 'Try five times');
  w.settle(`B${b}.1 fixed in ${fix}: five tries`, `B${b}.2 kept: SECRET-REASON`, `K${k}.1 kept: SECRET-TOO`);
  w.s.submit();
  w.s.review('converged');
  const q2 = w.ask(NEW_TEXT);
  w.look(null);
  const offer = w.offer(q2)!;
  assert.match(offer, /The name misleads/);
  assert.doesNotMatch(offer, /Three tries|SECRET|fully tested/);
  assert.match(w.e.cb('briefing', 'show', w.task), /As --briefing B\d+ would post it/);
  const back = savedHome(t, w.e);
  w.e.cb('answer', `Q${q2}`, '--approve');
  for (let i = 0; i < 4; i++) w.e.cb('tick');
  assert.equal(w.gh.comments(7).length, 0, 'not named, not posted');
  back();
  w.e.cb('answer', `Q${q2}`, '--approve', '--briefing', `B${b}`);
  await w.e.tickUntil('the comment', () => w.gh.comments(7).length === 1);
  assert.equal(w.gh.comments(7)[0]!.body.trim(), offer.trim());
});

it('with every point fixed and nothing more to say, no comment is offered', (w) => {
  const b = w.brief(shortBriefing({ disagree: '- Three tries is too few. `draft.md:1`' }));
  w.look(null);
  const fix = w.s.commit('draft.md', 'v2\n', 'Fix');
  w.settle(`B${b}.1 fixed in ${fix}: five`);
  w.s.submit();
  w.s.review('converged');
  const q2 = w.ask(NEW_TEXT);
  w.look(null);
  assert.equal(w.offer(q2), null);
  assert.doesNotMatch(w.e.cb('attention'), /--briefing/);
  assert.match(w.e.cbRaw({}, 'answer', `Q${q2}`, '--approve', '--briefing', `B${b}`).out, /nothing left to post/);
  w.e.cb('answer', `Q${q2}`, '--approve');
  assert.doesNotMatch(w.e.cb('attention'), /\[advisor\]/, 'a fixed point raises no item');
});

it('a close deletes the points with the briefing they quote, and keeps those of a briefing the developer has not read', (w) => {
  const b = w.brief(TWO);
  w.look('- [overstated] "fully tested": one test covers it.');
  w.settle(`B${b}.1 kept: no`, `B${b}.2 kept: no`, 'K1.1 kept: no');
  // The second read's prompt, which a session would have been given, quotes them too.
  w.sql("INSERT INTO advisor_checks (client, question_id, task_id, version, status, requested_at, purpose, second) VALUES ('acme', ?, ?, 1, 'clean', '2026-12-01T09:00:00.000Z', 'look', 1)", w.qn, w.task);
  w.sql("INSERT INTO handoffs (task_id, trigger_key, kind, to_participant, branch, base_round, prompt, status, created_at) VALUES ('advisor-acme', ?, 'advisor-check', ?, '', 0, 'Three tries is too few', 'acted', '2026-12-01T09:00:00.000Z')", `check:K${w.looks().at(-1)!.id}#2`, SEAT);
  const copies = () => rows<{ n: number }>(w.e, `SELECT (SELECT COUNT(*) FROM questions WHERE offer_text LIKE '%Three tries%') + (SELECT COUNT(*) FROM handoffs WHERE prompt LIKE '%Three tries%') AS n`)[0]!.n;
  assert.equal(copies(), 3, 'the offered comment, the prompt to the author, and the one to the advisor');
  const texts = () => rows<{ name: string; text: string | null; answer: string | null }>(w.e, 'SELECT name, text, answer FROM advisor_points ORDER BY id').map((p) => [p.name, !!p.text, !!p.answer]);
  w.e.cb('briefing', 'read', w.task, 'K1');
  w.e.cb('close', w.task, '--force');
  assert.deepEqual(texts(), [[`B${b}.1`, true, true], [`B${b}.2`, true, true], ['K1.1', false, false]], 'the briefing is unread');
  assert.equal(copies(), 3);
  w.e.cb('briefing', 'read', w.task, `B${b}`);
  advance(w.e, 25 * 60 * 60_000);
  w.e.cb('tick');
  assert.deepEqual(texts(), [[`B${b}.1`, false, false], [`B${b}.2`, false, false], ['K1.1', false, false]]);
  assert.equal(copies(), 0);
});

it('with every point fixed, a close leaves the digest nothing for your judgment', (w) => {
  w.e.cb('pref', 'set', '--workspace', 'acme', 'digest.at', '18:00 UTC');
  const b = w.brief(shortBriefing({ disagree: '- Three tries is too few. `draft.md:1`' }));
  w.look(null);
  w.settle(`B${b}.1 fixed in text: five`);
  const q2 = w.ask(NEW_TEXT);
  w.look(null);
  w.e.cb('answer', `Q${q2}`, '--approve');
  w.e.cb('close', w.task, '--force');
  for (let i = 0; i < 3; i++) {
    advance(w.e, 12 * 60 * MIN);
    w.e.cb('tick');
  }
  const shown = w.e.cb('digest', 'show', 'D1');
  assert.match(shown, /demo\.1/);
  assert.doesNotMatch(shown, /Three tries is too few/);
});

it('advisor briefings counts what was fixed and what was kept', (w) => {
  const b = w.brief(TWO);
  w.look(null);
  const fix = w.s.commit('draft.md', 'v2\n', 'Fix');
  w.settle(`B${b}.1 fixed in ${fix}: five`, `B${b}.2 kept: no`);
  w.s.submit();
  w.s.review('converged');
  w.ask(NEW_TEXT);
  const out = w.e.cb('advisor', 'briefings');
  assert.match(out, /1 fixed, 1 kept/);
  assert.match(out, /nothing says it can be skipped/);
});

/** The task's read is the last of the sample's 20; the author of four others changed code. How the sample stands then, as callboard advisor briefings says it. */
function lastOfSample(w: AdviceWorld): () => string {
  w.sql('UPDATE briefings SET sampled = 1');
  for (let n = 0; n < 19; n++) {
    const id = `demo.${1000 + n}`;
    w.sql("INSERT INTO tasks (id, initiative_id, repo, branch, title, created_at, closed_at) VALUES (?, 'demo', ?, ?, '', '2026-12-01', '2026-12-02')", id, w.e.repo, `feat/${n}`);
    w.sql("INSERT INTO briefings (task_id, round, commit_sha, client, status, created_at, written_at, sampled, disagrees) VALUES (?, 1, 'c', 'acme', 'written', '2026-12-01', '2026-12-01', 1, ?)", id, Number(n < 4));
    if (n >= 4) continue;
    w.sql("INSERT INTO questions (task_id, kind, text, status, created_at, advice, advice_closed) VALUES (?, 'pr-body', 'Approve?', 'answered', '2026-12-01', 'checked', '2026-12-01')", id);
    w.sql("INSERT INTO advisor_points (name, task_id, question_id, commit_sha, sent_at, kept, fix_commit, fixed_at) SELECT 'B' || id || '.1', task_id, ?, 'c', '2026-12-01', 0, 'd', '2026-12-01' FROM briefings WHERE task_id = ?", w.qn, id);
  }
  return () => /changed code for it in .*/.exec(w.e.cb('advisor', 'briefings'))![0];
}
const OPEN = /^changed code for it in 4\. 1 more is not settled/;

it('the sample gives no verdict on a fix promised in the text, which the author may still make in code', (w) => {
  const b = w.brief(ONE);
  w.look(null);
  const stands = lastOfSample(w);
  w.settle(`B${b}.1 fixed in text: it says three tries`);
  assert.match(stands(), OPEN);
  const fix = w.s.commit('draft.md', 'draft v2: five tries\n', 'Try five times');
  w.settle(`B${b}.1 fixed in ${fix}: five tries`);
  assert.match(stands(), OPEN, 'the commit is still to come');
  w.s.submit();
  w.s.review('converged');
  w.ask(NEW_TEXT);
  assert.match(stands(), /^changed code for it in 5\. More than 4/);
});

it('a fix of what the check of the text found is no evidence against the rules: the sample counts only what its briefing held', (w) => {
  w.brief(null);
  const k = w.look('- [wrong] The third try never sleeps. `draft.md:1`');
  const stands = lastOfSample(w);
  const holds = /^changed code for it in 4\. Up to 4, 1 in 5, the rules hold/;
  const fix = w.s.commit('draft.md', 'draft v2: it sleeps\n', 'Sleep between tries');
  w.settle(`K${k}.1 fixed in ${fix}: it sleeps now`);
  w.s.submit();
  w.s.review('converged');
  w.ask(NEW_TEXT);
  assert.match(stands(), holds);
  const out = w.e.cb('advisor', 'briefings');
  assert.match(out, /It held something against 4 of the 20/);
  assert.match(out, /Its check of the PR's text alone found something in 1 more, which the count leaves out: demo\.1\n/);
});

it('nor does an answer still to come on what the check of the text found hold the verdict back', (w) => {
  w.brief(null);
  w.look('- [wrong] The third try never sleeps. `draft.md:1`');
  const stands = lastOfSample(w);
  assert.equal(w.question().advice, 'author');
  assert.match(stands(), /^changed code for it in 4\. Up to 4, 1 in 5, the rules hold/);
});

it('nor on a fix in code and text whose commit is in while its wording is not, which the author may still take back', (w) => {
  const b = w.brief(ONE);
  w.look(null);
  const stands = lastOfSample(w);
  const fix = w.s.commit('draft.md', 'draft v2: five tries\n', 'Try five times');
  w.settle(`B${b}.1 fixed in ${fix} and text: five tries`);
  w.s.submit();
  w.s.review('converged');
  const q2 = w.ask(w.body);
  assert.equal(w.question(q2).advice, 'author', 'the wording is as it was');
  assert.match(stands(), OPEN);
  w.settle(`B${b}.1 kept: three was right`);
  assert.equal(w.question(q2).status, 'open');
  assert.match(stands(), /^changed code for it in 4\. Up to 4, 1 in 5, the rules hold/);
});

const STILL = '- [not fixed] B1.1 still stands: the text says five, the code tries three. `draft.md:1`\n- [wrong] The TL;DR names the old limit.';

/** The author fixed the briefing's point in the text, the check of that fix found STILL, and its question is before the developer: that question, and the look. */
function checkFound(w: AdviceWorld): { b: number; q2: number; k: number } {
  const b = w.brief(ONE);
  w.look(null);
  w.settle(`B${b}.1 fixed in text: it says five now`);
  const q2 = w.ask(NEW_TEXT);
  const k = w.look(STILL);
  assert.equal(w.question(q2).status, 'open');
  return { b, q2, k };
}

/** The author commits a fix, and its review converges: the commit. */
function fixed(w: AdviceWorld): string {
  const fix = w.s.commit('draft.md', 'draft v2: five tries\n', 'Try five times');
  w.s.submit();
  w.e.cb('tick');
  w.s.review('converged');
  return fix;
}
const flat = (text: string) => text.replace(/\s+/g, ' ');
const showsPage = (w: AdviceWorld) => w.e.cb('briefing', 'show', w.task);

it('a finding on a text that a later one replaced says so first: the commit it was made on, and what came after it', (w) => {
  const { q2, k } = checkFound(w);
  const was = w.e.git('rev-parse', w.s.branch).slice(0, 10);
  fixed(w);
  const q3 = w.ask(NEW_TEXT.replace('Two', 'Three'));
  assert.equal(w.question(q3).status, 'open');
  const says = `on the text of Q${q2} at commit ${was}, which Q${q3} replaced; 1 commit came after it, and the author has not answered them`;
  assert.ok(flat(showsPage(w)).includes(says), showsPage(w));
  const alone = flat(w.e.cb('briefing', 'show', w.task, `K${k}`));
  assert.ok(alone.indexOf(says) >= 0 && alone.indexOf(says) < alone.indexOf('[not fixed]'), alone);
  assert.match(alone, new RegExp(`K${k}\\.1 \\[not fixed\\].*K${k}\\.2 \\[wrong\\]`), 'each has the name the author answers it by');
  assert.match(flat(w.e.cb('attention')), new RegExp(`On the text of Q${q2} at commit ${was}, which this one replaced, it also found 2 things; 1 commit came after it, and the author has not answered them: callboard briefing show demo\\.1 K${k}\\.`));
  // Read, and still not answered: it does not go.
  assert.match(showsPage(w), new RegExp(`briefing show demo\\.1 K${k}`));
});

it('the author answers a finding of the check of the fixes before they ask again, and the page then has nothing open', (w) => {
  const { b, k } = checkFound(w);
  const fix = fixed(w);
  const [, renew] = rows<{ prompt: string }>(w.e, "SELECT prompt FROM handoffs WHERE task_id = ? AND kind = 'pr-body' ORDER BY id", w.task);
  for (const x of [`K${k}.1: [not fixed]`, `K${k}.2: [wrong]`, 'callboard advisor settle --task demo.1 --file']) assert.ok(renew!.prompt.includes(x), x);
  w.settle(`K${k}.1 fixed in ${fix.slice(0, 12)}: it tries five times`, `K${k}.2 kept: the old limit is still the default`);
  const q3 = w.ask(NEW_TEXT.replace('Two', 'Three'));
  assert.equal(w.question(q3).status, 'open');
  const page = showsPage(w);
  assert.match(page, new RegExp(`K${k}\\.1 \\[not fixed\\][^\\n]*\\n  fixed in ${fix.slice(0, 10)}: it tries five times`));
  assert.match(page, new RegExp(`K${k}\\.2 \\[wrong\\][^\\n]*\\n  kept: the old limit is still the default`));
  assert.doesNotMatch(page, /has not answered/);
  assert.match(page, /Nothing the advisor said is still open/);
  assert.match(page, /\n3 settled \(2 fixed, 1 kept\), 0 open:\n/);
  assert.ok(page.indexOf('Nothing the advisor said is still open') < page.indexOf('same budget'), 'said at the top');
  assert.equal(page.split('Three tries is too few').length, 2, 'the settled point is among the settled ones alone');
  assert.ok(page.indexOf('same budget') < page.indexOf(`B${b}.1`), 'and those come last');
  const item = flat(w.e.cb('attention'));
  assert.match(item, /3 points first: 2 fixed, 1 kept, 0 open\. It checked the fixes, but not that of K\d+\.1\./);
  assert.doesNotMatch(item, /it also found|has not answered/);
});

it('a finding on the text before the developer may be answered too, with every finding of that check, and what is open comes first', (w) => {
  const { q2, k } = checkFound(w);
  assert.match(w.settle(`K${k}.1 kept: three is enough`), new RegExp(`K${k}\\.2 has no answer`));
  const old = w.e.git('rev-parse', w.s.branch);
  assert.match(w.settle(`K${k}.1 fixed in ${old}: there`, `K${k}.2 kept: x`), /was made on/);
  assert.match(showsPage(w), /2 open, 1 settled/);
  w.settle(`K${k}.1 kept: three is enough`, `K${k}.2 fixed in text: it names the new one`);
  assert.equal(w.question(q2).status, 'open', 'an answer takes no question away');
  assert.match(flat(w.e.cb('attention')), /It found 1 thing in the PR's text to look at/, 'the open one alone');
  const page = showsPage(w);
  const open = page.indexOf('open: the author says it is fixed, but not in this text: it names the new one');
  assert.ok(open > 0 && open < page.indexOf('2 settled (1 fixed, 1 kept), 1 open'), page);
  // The answer stands beside the text that carries it, and an answer that counts as fixed is not given again.
  const q3 = w.ask(NEW_TEXT.replace('Two', 'Three'));
  assert.equal(w.question(q3).status, 'open');
  assert.match(showsPage(w), /3 settled \(2 fixed, 1 kept\), 0 open/);
  assert.match(w.settle(`K${k}.2 kept: no`), new RegExp(`K${k}\\.2 counts as fixed already`));
  assert.doesNotMatch(w.settle(`K${k}.1 kept: three is what the brief asks`), /nothing is recorded/);
  assert.match(showsPage(w), /kept: three is what the brief asks/);
});

it('the developer who sends a text back has its open findings go to the author with their comment', (w) => {
  const { q2, k } = checkFound(w);
  w.e.cb('answer', `Q${q2}`, '--comment', 'See what the advisor found.');
  w.e.cb('tick');
  const [h] = rows<{ prompt: string }>(w.e, "SELECT prompt FROM handoffs WHERE task_id = ? AND kind = 'answer'", w.task);
  assert.ok(h!.prompt.includes(`K${k}.1: [not fixed]`) && h!.prompt.includes('callboard advisor settle'), h!.prompt);
});

it('with no point in time for the author, an answer to a later finding holds no later question, whether its fix came or not', (w, t) => {
  advance(w.e, 16 * MIN);
  w.e.cb('tick');
  assert.deepEqual([w.question().status, w.question().advice], ['open', 'late']);
  w.brief(null);
  const k = w.look(FINDING);
  w.e.cb('answer', `Q${w.qn}`, '--comment', 'See what the advisor found.');
  w.e.cb('tick');
  w.settle(`K${k}.1 fixed in text: it says one test now`);
  assert.equal(w.points().length, 1);
  const back = savedHome(t, w.e);
  const q2 = w.ask(NEW_TEXT);
  assert.equal(w.question(q2).status, 'open', 'no check of the fix holds it');
  assert.equal(w.looks().filter((x) => x.second).length, 0);
  assert.match(showsPage(w), /1 settled \(1 fixed, 0 kept\), 0 open/);
  assert.match(flat(w.e.cb('attention')), /1 fixed, 0 kept, 0 open\. Nobody checked the fixes\./);
  back();
  const same = w.ask(w.body);
  assert.equal(w.question(same).status, 'open', 'nor the text that is still to come');
  assert.match(showsPage(w), /but not in this text: it says one test now/);
  // Still open, so it still says which text the advisor read, and before what it found.
  const was = w.e.git('rev-parse', w.s.branch).slice(0, 10);
  const on = `on the text of Q${w.qn} at commit ${was}, which Q${same} replaced; no commit came after it`;
  assert.ok(flat(showsPage(w)).includes(`- K${k}.1 (${on}) [overstated]`), showsPage(w));
  assert.ok(flat(w.e.cb('attention')).includes(`1 open. K${k}.1 is ${on}.`), w.e.cb('attention'));
});

it('a later finding answered with the points that were sent holds nothing: only those do', (w) => {
  const b = w.brief(ONE);
  advance(w.e, 16 * MIN);
  const k = w.look(FINDING);
  assert.equal(w.question().advice, 'author');
  w.settle(`B${b}.1 fixed in text: it says five now`, `K${k}.1 fixed in text: it says one test`);
  assert.equal(w.question().status, 'waiting', 'for the text that fixes the point sent');
  const waits = w.e.cbRaw({}, 'answer', `Q${w.qn}`, '--approve').out;
  assert.match(waits, new RegExp(`the author said that they fixed B${b}\\.1, and`), 'the late one is no reason to wait');
  w.settle(`B${b}.1 kept: it is enough`);
  assert.equal(w.question().status, 'open');
  assert.equal(w.looks().filter((x) => x.second).length, 0);
});

it('with the change not read, a look at the text alone says the same: what is open first, and nothing open once it is answered', (w) => {
  w.sql("UPDATE briefings SET status = 'skipped', reason = 'docs alone'");
  const q2 = w.ask('## TL;DR\nRetries take 40% less time.\n');
  const k = w.look(FINDING);
  assert.equal(w.question(q2).status, 'waiting');
  w.settle(`K${k}.1 kept: one is enough`);
  assert.equal(w.question(q2).status, 'open');
  assert.match(showsPage(w), /Nothing the advisor said is still open: 1 settled\./);
});

it('once the text is approved, its findings are answered no more', (w) => {
  const { q2, k } = checkFound(w);
  w.e.cb('answer', `Q${q2}`, '--approve');
  assert.match(w.settle(`K${k}.1 kept: a`, `K${k}.2 kept: b`), /the developer approved the text/);
});

it('the command that sends a waiting approval without its check sends the comment and the briefing it named too', (w) => {
  const b = w.brief(ONE);
  w.look(null);
  w.settle(`B${b}.1 kept: three is enough`);
  const edited = join(w.e.dir, 'my edit.md');
  writeFileSync(edited, NEW_TEXT);
  const comment = `-- it's "five"; not $HOME, or \`three\``;
  w.e.cb('answer', `Q${w.qn}`, '--approve', '--draft', '--body', edited, '--briefing', `B${b}`, `--comment=${comment}`);
  assert.equal(w.question().status, 'open', 'it waits for the check');
  atLimit(w);
  const command = /callboard (answer Q\d+ --approve .*--anyway)/.exec(w.e.cb('attention').split('without the check: ')[1]!)![1]!;
  const args = execFileSync('sh', ['-c', `callboard() { printf '%s\\0' "$@"; }\ncallboard ${command}`], { encoding: 'utf8' }).split('\0').slice(0, -1);
  assert.ok(args.includes(`--comment=${comment}`) && args.includes('--draft'), command);
  w.e.cb(...args);
  const [row] = rows<{ status: string; briefing_id: number | null; answer: string }>(w.e, 'SELECT status, briefing_id, answer FROM questions WHERE id = ?', w.qn);
  assert.equal(row!.status, 'answered');
  assert.equal(row!.briefing_id, b);
  assert.ok(row!.answer.includes(comment), row!.answer);
});

/** The advisor's account is at a usage limit until 2100: its work goes back to the queue. */
function atLimit(w: AdviceWorld): void {
  w.sql("INSERT INTO settings (key, value) VALUES ('advisor_down:acme', ?)", JSON.stringify({ kind: 'limit', why: 'Quota limit reached', n: 1, at: new Date(0).toISOString(), until: '2100-01-01T00:00:00.000Z', harness: 'fake' }));
  w.sql("UPDATE briefings SET status = 'queued', advisor = NULL, launch_id = NULL WHERE status = 'briefing'");
  w.sql("UPDATE advisor_checks SET advisor = NULL, launch_id = NULL WHERE status = 'waiting'");
  w.sql('DELETE FROM launch_waits');
  w.e.cb('tick');
}

it('at a usage limit the question opens at once, with no 15 minutes for a briefing that cannot come', (w) => {
  assert.equal(w.question().status, 'waiting');
  atLimit(w);
  assert.equal(w.question().status, 'open');
  assert.match(w.e.cb('attention'), /The advisor of acme is at a usage limit: "Quota limit reached"\. It resets at 2/);
});

it('at a usage limit a look at the text does not hold the question', (w) => {
  w.brief(null);
  assert.equal(w.question().status, 'waiting', 'for the look');
  atLimit(w);
  assert.equal(w.question().status, 'open');
});

it('at a usage limit the check of the fixes does not hold the question', (w) => {
  w.brief(null);
  const k = w.look(FINDING);
  w.settle(`K${k}.1 fixed in text: it says one test now`);
  const q2 = w.ask(NEW_TEXT);
  assert.equal(w.question(q2).status, 'waiting', 'for the check');
  atLimit(w);
  assert.equal(w.question(q2).status, 'open');
});

test('the advisor\'s points and the author', async (t) => {
  const w = await adviceWorld(t);
  const back = savedHome(t, w.e);
  for (const x of tests) {
    await t.test(x.name, async (st) => {
      back();
      await x.fn(w, st);
    });
  }
});
