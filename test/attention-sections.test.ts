// Attention's sections (src/core/attention.ts): which heading each kind of
// item goes under, and their order.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { ATTENTION_SECTIONS, actionSteps, attentionSection, bySection, stepsText } from '../src/core/attention.ts';
import { ROOT } from './helpers.ts';

test('the sections, in order, named for what they ask of you', () => {
  assert.deepEqual(ATTENTION_SECTIONS.map((s) => s.heading), ['PR bodies to approve', 'Questions for you', 'Finished work to read', 'Something looks wrong', 'Housekeeping', 'Waiting on work they started']);
});

test('each kind of item goes under the section for what it asks of you', () => {
  const want: Record<string, string[]> = {
    'pr-body': ['pr-body-edited'],
    question: ['decision', 'derive', 'hold-no-verdict', 'hold-round-cap', 'hold-missing-role', 'behavior-change', 'skills', 'docs-scope', 'permission', 'private-name', 'pr-review', 'pr-closed', 'message', 'advisor'],
    finished: ['converged', 'finished', 'no-go', 'merged', 'digest'],
    wrong: ['watcher', 'lock', 'tmux', 'stopped', 'idle', 'signal-rejected', 'launch-failed', 'launch-unconfirmed', 'launch-ambiguous', 'profile',
      'handoff-unconfirmed', 'handoff-uncertain', 'handoff-blocked', 'advisor-waiting', 'advisor-full', 'session-ended', 'submission-warning',
      'round-changed', 'close-left', 'close-waits', 'memory', 'waiting: memory', 'waiting: pressure', 'waiting: memory and session limit', 'pr-watch', 'github', 'writer-failed', 'writer-repo', 'writer-waiting', 'publish', 'stack', 'price', 'rename'],
    housekeeping: ['cleanup', 'typed', 'relay', 'ready', 'parked', 'waiting: session limit', 'waiting: you', 'policy'],
  };
  for (const [section, kinds] of Object.entries(want)) {
    for (const k of kinds) assert.equal(attentionSection(k), section, `[${k}]`);
  }
  assert.equal(attentionSection('decision', true), 'pr-body', 'a question that asks you to approve a PR body');
  // Every kind an attention item is made with is one this test places, so a new kind is placed on purpose.
  const placed = new Set(Object.values(want).flat());
  const src = join(ROOT, 'src');
  const made = new Set<string>();
  // An attention item names its initiative right after its kind, or takes it from its task's base (a PR's items).
  for (const f of readdirSync(src, { recursive: true, encoding: 'utf8' }).filter((x) => x.endsWith('.ts'))) {
    const text = readFileSync(join(src, f), 'utf8');
    for (const m of text.matchAll(/key: `[^`]*`, kind: '([^']+)', initiative:|\.\.\.base, key: `[^`]*`, kind: '([^']+)'/g)) made.add((m[1] ?? m[2])!);
    if (/kind: `hold-\$\{/.test(text)) made.add('hold-no-verdict');
  }
  assert.ok(made.size > 20, `found the kinds attention makes (${[...made].join(', ')})`);
  for (const k of made) assert.ok(placed.has(k), `[${k}] is placed in a section by this test`);
});

test('bySection keeps attention\'s own order within each section', () => {
  const items = [
    { key: 'a', section: 'finished' as const },
    { key: 'b', section: 'question' as const },
    { key: 'c', section: 'wrong' as const },
    { key: 'd', section: 'question' as const },
    { key: 'e', section: 'pr-body' as const },
    { key: 'f', section: 'finished' as const },
  ];
  assert.deepEqual(bySection(items).map((i) => i.key), ['e', 'b', 'd', 'a', 'f', 'c']);
});

test('an action reads as one step a line: what follows says then, an alternative says or, and a command stays whole', () => {
  const cases: [string, string[]][] = [
    ['callboard ack demo.1', ['callboard ack demo.1']],
    ['record your read: callboard docs helped T yes|partly|no [--note TEXT]; then callboard ack T', ['record your read: callboard docs helped T yes|partly|no [--note TEXT]', 'then callboard ack T']],
    ["inspect: tmux attach -t '=x'; Callboard keeps reconciling. To give up: callboard launch abandon L4, then callboard retry demo.1.author",
      ["inspect: tmux attach -t '=x'", 'Callboard keeps reconciling', 'To give up: callboard launch abandon L4', 'then callboard retry demo.1.author']],
    ['read it in the console; or in a terminal: callboard report show T, then callboard ack T or callboard close T', ['read it in the console', 'or in a terminal: callboard report show T', 'then callboard ack T or callboard close T']],
    ['fix the cause, then: callboard pr retry T, or turn drafts off: callboard pref set --repo /r pr.draft-at-convergence off', ['fix the cause', 'then callboard pr retry T', 'or turn drafts off: callboard pref set --repo /r pr.draft-at-convergence off']],
    ['callboard answer Q1 "<answer>", or reply in tmux attach -t \'=a\' then: callboard answered Q1', ['callboard answer Q1 "<answer>"', "or reply in tmux attach -t '=a'", 'then callboard answered Q1']],
    ["callboard ack demo.2, or all 3 at once: callboard ack --all", ['callboard ack demo.2', 'or all 3 at once: callboard ack --all']],
    ['exit it in tmux; Callboard then finishes the close. Or: callboard close T --force', ['exit it in tmux', 'Callboard then finishes the close', 'or callboard close T --force']],
    ["see what runs there: ps -g 42; once none of them is Callboard's git, gh, or ghwrite.ts: callboard pr retry T", ['see what runs there: ps -g 42', "once none of them is Callboard's git, gh, or ghwrite.ts: callboard pr retry T"]],
    // A quote in a quoted path, as the shell takes it ('\\''), and one in double quotes.
    ["approve your edited text: callboard answer Q1 --approve --draft --body '/home/yao'\\''s; or, then/v2.md' --anyway; or read the body in callboard console and press a, or: callboard answer Q1 --approve",
      ["approve your edited text: callboard answer Q1 --approve --draft --body '/home/yao'\\''s; or, then/v2.md' --anyway", 'or read the body in callboard console and press a', 'or callboard answer Q1 --approve']],
    ['callboard say demo.1 "say \\"wait; or go\\", then stop"; then callboard ack demo.1', ['callboard say demo.1 "say \\"wait; or go\\", then stop"', 'then callboard ack demo.1']],
    // What stands inside a command, quotes, or parentheses never breaks it.
    ['callboard answer Q1 "close it; or not, then. What"', ['callboard answer Q1 "close it; or not, then. What"']],
    ["run it by hand: gh pr create --title 'Fix it; then ship, or not' --body-file /x.md, then record it: callboard pr --task T --url <the URL; gh printed it>",
      ["run it by hand: gh pr create --title 'Fix it; then ship, or not' --body-file /x.md", 'then record it: callboard pr --task T --url <the URL; gh printed it>']],
    ['callboard config set price m input=… (dollars per million tokens; also cache-read=…); or leave it with no price: callboard price dismiss m', ['callboard config set price m input=… (dollars per million tokens; also cache-read=…)', 'or leave it with no price: callboard price dismiss m']],
    ["see whether tmux answers you: tmux ls. If that hangs, its server is stuck; if it fails, or does not list your sessions, the author's server may still run",
      ['see whether tmux answers you: tmux ls', 'If that hangs, its server is stuck', "if it fails, or does not list your sessions, the author's server may still run"]],
  ];
  for (const [action, lines] of cases) {
    assert.deepEqual(actionSteps(action).map((x) => (x.how ? `${x.how} ${x.text}` : x.text)), lines);
    // Nothing is lost but the marks between the steps.
    const words = (x: string) => x.replace(/\b(then|or)\b/gi, ' ').replace(/[\s;:,.]+/g, '');
    assert.equal(words(lines.join(' ')), words(action));
  }
  assert.equal(stepsText('fix it, then: callboard pr retry T; or leave it'), '→ fix it\n     then callboard pr retry T\n     or leave it');
});
