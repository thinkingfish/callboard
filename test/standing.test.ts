// The pure rules of a delegate's standing instructions and working notes:
// when an instruction is in force, the limits on what one records, the IDs
// it is shown by, and the handoff a fresh session resumes from.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  type HandoffData, type StandingRow, endLabel, parseRef, renderHandoff, standingProblem, standingState, usesLabel,
} from '../src/core/standing.ts';

const NOW = Date.parse('2026-12-14T12:00:00.000Z');

function row(o: Partial<StandingRow> = {}): StandingRow {
  return {
    id: 1, client: 'demo', agent: 'claude-lead', kind: 'grant', topic: 'Merging', text: 'Merge a PR once CI passes.',
    source: 'you may merge once CI is green', source_on: '2026-12-04', ends_at: null, tasks_json: '[]',
    created_at: '2026-12-04T10:00:00.000Z', updated_at: '2026-12-04T10:00:00.000Z', ended_at: null, ended_by: null, ...o,
  };
}

test('an instruction is in force until it ends, expires, or every task it names is done', () => {
  const open = (id: string) => id === 'demo.2';
  assert.equal(standingState(row(), NOW, open), 'in force');
  assert.equal(standingState(row({ ended_at: '2026-12-10T00:00:00.000Z', ended_by: 'developer' }), NOW, open), 'ended');
  assert.equal(standingState(row({ ends_at: '2026-12-14T11:59:59.000Z' }), NOW, open), 'expired');
  assert.equal(standingState(row({ ends_at: '2026-12-14T12:00:01.000Z' }), NOW, open), 'in force');
  assert.equal(standingState(row({ tasks_json: '["demo.2","demo.3"]' }), NOW, open), 'in force', 'one task it names is still open');
  assert.equal(standingState(row({ tasks_json: '["demo.3"]' }), NOW, open), 'tasks done');
  // Ended by hand wins over any other reason.
  assert.equal(standingState(row({ tasks_json: '["demo.3"]', ended_at: '2026-12-10T00:00:00.000Z' }), NOW, open), 'ended');
});

test('an instruction needs a topic, text, and the developer\'s words, each within its limit', () => {
  assert.equal(standingProblem({ topic: 'Merging', text: 'Merge once CI passes.', source: 'go ahead' }), null);
  assert.match(standingProblem({ topic: ' ', text: 'x', source: 'y' }) ?? '', /topic is empty/);
  assert.match(standingProblem({ topic: 'T', text: '', source: 'y' }) ?? '', /text is empty/);
  assert.match(standingProblem({ topic: 'T', text: 'x', source: '' }) ?? '', /--because is empty/);
  assert.match(standingProblem({ topic: 'x'.repeat(61), text: 'x', source: 'y' }) ?? '', /topic is 61 characters; the limit is 60/);
  assert.match(standingProblem({ topic: 'T', text: 'x'.repeat(601), source: 'y' }) ?? '', /text is 601 characters; the limit is 600/);
  assert.match(standingProblem({ topic: 'T\nU', text: 'x', source: 'y' }) ?? '', /topic is one line/);
  // A change names only what it changes.
  assert.equal(standingProblem({ text: 'New text.' }), null);
});

test('an instruction is named G<n> and a working note F<n>, with or without the letter', () => {
  assert.equal(parseRef('G12', 'G'), 12);
  assert.equal(parseRef('g12', 'G'), 12);
  assert.equal(parseRef('12', 'G'), 12);
  assert.equal(parseRef('F3', 'F'), 3);
  assert.equal(parseRef('F3', 'G'), null, 'a working note is not an instruction');
  assert.equal(parseRef('G', 'G'), null);
  assert.equal(parseRef('G1x', 'G'), null);
});

test('an instruction\'s end and its uses read as the developer sees them', () => {
  assert.equal(endLabel(row()), null);
  assert.equal(endLabel(row({ ends_at: '2026-12-20T09:00:00.000Z' })), 'until 2026-12-20T09:00:00.000Z');
  assert.equal(endLabel(row({ tasks_json: '["demo.2","demo.3"]' })), 'for demo.2, demo.3 only');
  assert.equal(usesLabel(0, null), 'never used');
  assert.equal(usesLabel(1, { at: '2026-12-12T08:00:00.000Z', task: 'demo.2' }), 'used once, last 2026-12-12 on demo.2');
  assert.equal(usesLabel(7, { at: '2026-12-13T08:00:00.000Z', task: null }), 'used 7 times, last 2026-12-13');
});

function handoff(o: Partial<HandoffData> = {}): HandoffData {
  return {
    agent: 'claude-lead', client: 'demo', now: '2026-12-14T12:00:00.000Z', lastHandoff: '2026-12-13T18:00:00.000Z', seen: { stopped: [], answered: [] },
    delegations: [{ kind: 'converged', scope: 'workspace demo' }, { kind: 'ready', scope: 'initiative demo' }],
    instructions: [
      { ref: 'G1', kind: 'grant', topic: 'Merging', text: 'Merge a PR once CI passes.', source: 'you may merge once CI is green', sourceOn: '2026-12-04', end: null, uses: 'used 7 times, last 2026-12-12 on demo.2' },
      { ref: 'G2', kind: 'rule', topic: 'Names', text: 'Write "demo.2 (lanes)", never a bare ID.', source: 'name tasks in messages', sourceOn: '2026-12-05', end: 'for demo.2 only', uses: 'never used' },
    ],
    ended: [{ ref: 'G3', topic: 'Overnight order', why: 'ended by the developer: "stop that now"' }],
    notes: [
      { ref: 'F1', kind: 'waiting', task: 'demo.2', taskState: 'review converged at round 3', text: 'CI on PR #40', at: '2026-12-14T09:00:00.000Z' },
      { ref: 'F2', kind: 'promise', task: null, taskState: null, text: 'Tell the developer when the quota nears 95%', at: '2026-12-14T09:05:00.000Z' },
    ],
    held: [{ kind: 'converged', task: 'demo.2', text: 'Converged at round 3', command: 'callboard ack demo.2 --as claude-lead', state: 'held' }],
    questions: {
      open: [{ ref: 'Q9', text: 'Add the two briefs?', task: null, at: '2026-12-14T10:00:00.000Z', files: ['/home/x/documents/Q9/files/1-brief.md'] }],
      answered: [{ ref: 'Q8', text: 'Design A or B?', task: null, answer: 'B', at: '2026-12-14T08:00:00.000Z' }],
    },
    tasks: [{ id: 'demo.2', title: 'Lanes', state: 'review converged at round 3', why: ['working note F1', 'holds [converged]'] }],
    ...o,
  };
}

test('the handoff says who and when, then every part a fresh session resumes from, in order', () => {
  const text = renderHandoff(handoff());
  const heads = [...text.matchAll(/^## (.+)$/gm)].map((m) => m[1]);
  assert.deepEqual(heads, ['Delegations', 'Standing instructions', 'Working notes', 'Items you hold', 'Questions to the developer', 'Tasks you follow', 'To resume']);
  assert.match(text, /^# Handoff for claude-lead in workspace demo\n/);
  assert.match(text, /Written 2026-12-14T12:00:00\.000Z; the last handoff was 2026-12-13T18:00:00\.000Z\./);
  assert.match(text, /- converged: workspace demo\n- ready: initiative demo/);
  // Grouped by kind; each with its source and date, its end, and its uses.
  assert.match(text, /### Grants\n\n- G1 Merging: Merge a PR once CI passes\.\n {2}From the developer, 2026-12-04: "you may merge once CI is green"\. Used 7 times, last 2026-12-12 on demo\.2\./);
  assert.match(text, /### Rules\n\n- G2 Names: [^\n]+\n {2}From the developer, 2026-12-05: "name tasks in messages"\. For demo\.2 only\. Never used\./);
  assert.match(text, /Ended since the last handoff; stop following them:\n\n- G3 Overnight order: ended by the developer: "stop that now"/);
  assert.match(text, /### Waiting\n\n- F1 on demo\.2 \(review converged at round 3\): CI on PR #40/);
  assert.match(text, /### Promises\n\n- F2: Tell the developer when the quota nears 95%/);
  assert.match(text, /- \[converged\] demo\.2: Converged at round 3\n {2}Run: callboard ack demo\.2 --as claude-lead/);
  assert.match(text, /Open:\n\n- Q9: Add the two briefs\? \(attached: \/home\/x\/documents\/Q9\/files\/1-brief\.md\)/);
  assert.match(text, /Answered since the last handoff:\n\n- Q8: Design A or B\?\n {2}Answer: B/);
  assert.match(text, /- demo\.2 "Lanes": review converged at round 3 \(working note F1; holds \[converged\]\)/);
  assert.match(text, /callboard delegate handoff --as claude-lead/);
  assert.match(text, /callboard instruction use G<n> --task <task> --as claude-lead/);
});

test('an empty handoff says so in each part, and a first one has no last handoff', () => {
  const text = renderHandoff(handoff({ lastHandoff: null, instructions: [], ended: [], notes: [], held: [], questions: { open: [], answered: [] }, tasks: [] }));
  assert.match(text, /This is its first recorded handoff\./);
  assert.match(text, /## Standing instructions\n\nNone in force\./);
  assert.match(text, /## Working notes\n\nNone open\./);
  assert.match(text, /## Items you hold\n\nNone\./);
  assert.match(text, /## Questions to the developer\n\nNone open, and none answered since the last handoff\./);
  assert.match(text, /## Tasks you follow\n\nNone\./);
});

test('an item that went stale or was taken back is listed as the developer\'s now', () => {
  const text = renderHandoff(handoff({ held: [
    { kind: 'ready', task: 'demo.4', text: 'Ready to start', command: 'callboard plan demo.4 --as claude-lead', state: 'stale' },
    { kind: 'parked', task: 'demo.5', text: 'Parked', command: 'callboard resume demo.5 --as claude-lead', state: 'taken back' },
  ] }));
  assert.match(text, /Back with the developer \(gone stale, or taken back\); leave them:\n\n- \[ready\] demo\.4: Ready to start \(gone stale\)\n- \[parked\] demo\.5: Parked \(taken back\)/);
});
