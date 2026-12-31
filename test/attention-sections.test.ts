// Attention's sections (src/core/attention.ts): which heading each kind of
// item goes under, and their order.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { ATTENTION_SECTIONS, attentionSection, bySection } from '../src/core/attention.ts';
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
  for (const f of readdirSync(src).filter((x) => x.endsWith('.ts'))) {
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
