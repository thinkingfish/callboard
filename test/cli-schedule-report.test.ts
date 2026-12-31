// A scheduled run's last report, when it is longer than {{previous}} shows:
// the brief names a file with the whole of it, each launch of the run writes
// that file, the report is the one the brief was filled with whatever became
// of its task since, and closing the run removes it. A stand-in tmux takes
// the launches, so no session starts; a session that reads the file in a
// lane is in test/e2e-schedule.test.ts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { advance, rows, setup, type Env } from './helpers.ts';
import { openDb } from '../src/db.ts';
import { scheduledCtx } from '../src/schedule.ts';

const DAY = 24 * 3600_000;
/** Its first line is indented code, it has Windows line endings, and it does not end with one. */
const LONG = `    npm test\r\n\r\n${'A finding worth keeping. '.repeat(400)}\r\nTHE END OF THE REPORT`;

function begin(e: Env): void {
  e.cb('workspace', 'set', 'acme', '--fake', e.profile('acme'));
  e.cb('initiative', 'add', 'ops', '--workspace', 'acme', '--name', 'Maintenance', '--goal', 'Routine upkeep', '--repo', e.repo, '--delivery', 'on');
  e.cb('template', 'set', 'fakesolo', '--worker', 'fake');
  const brief = join(e.dir, 'brief.md');
  writeFileSync(brief, 'Last time: {{previous}}\n');
  e.cb('schedule', 'add', 'notes', '--initiative', 'ops', '--every', 'day', '--after', '06:00', '--brief-file', brief, '--template', 'fakesolo');
}

/** A tmux that makes a session and then fails to start the harness in it: a launch gets as far as writing its files. */
function stubTmux(e: Env): void {
  const bin = join(e.dir, 'tmux-bin');
  mkdirSync(bin);
  writeFileSync(join(bin, 'tmux'), '#!/bin/sh\ncase "$*" in\n  *new-session*) exit 0 ;;\n  *) echo "error connecting to /tmp/cb-no-such/stub (No such file or directory)" >&2; exit 1 ;;\nesac\n', { mode: 0o755 });
  e.env['PATH'] = `${bin}:${e.env['PATH'] ?? ''}`;
}

function nextRun(e: Env): string {
  advance(e, DAY);
  e.cb('tick');
  return rows<{ task_id: string }>(e, 'SELECT task_id FROM schedule_runs ORDER BY due_at DESC LIMIT 1')[0]!.task_id;
}
function report(e: Env, id: string, text: string): void {
  const f = join(e.dir, 'report.md');
  writeFileSync(f, text);
  e.cb('done', '--task', id, '--as', 'fake-worker', '--note-file', f);
  e.cb('tick');
}
const briefOf = (e: Env, id: string) => rows<{ brief: string }>(e, 'SELECT brief FROM tasks WHERE id = ?', id)[0]!.brief;
function sectionOf(e: Env, id: string): string | null {
  const db = openDb(join(e.home, 'callboard.db'));
  try {
    return scheduledCtx(db, id)!.window.previous;
  } finally {
    db.close();
  }
}

test('a report too long for {{previous}} is whole in a file the brief names, the same one after its task was reopened, and gone once the run closes', (t) => {
  const e = setup(t);
  begin(e);
  stubTmux(e);
  const a = nextRun(e);
  assert.equal(sectionOf(e, a), null, 'the first run has no run before it');
  report(e, a, LONG);
  e.cb('close', a);
  const b = nextRun(e);
  const file = join(e.home, 'previous-reports', `${b}.md`);
  const brief = briefOf(e, b);
  assert.ok(brief.includes(`[… the first 4096 of ${LONG.length} characters. The whole report is in ${file}. Read that whole file before you start.]`), brief.slice(-300));
  assert.ok(!brief.includes('THE END OF THE REPORT'));
  assert.ok(!existsSync(file), 'written when a session is to read it');

  // Before the run starts, the last one is reopened, and reports something else.
  e.cb('reopen', a);
  assert.equal(brief, `Last time: ${sectionOf(e, b)}\n`, 'the section says what the brief says');
  report(e, a, `Another report. ${'y'.repeat(6000)}`);
  assert.equal(brief, `Last time: ${sectionOf(e, b)}\n`);
  assert.match(e.cbRaw({}, 'start', b, '--force').out, /ops\.2\.worker: failed/, 'the stand-in starts no session');
  assert.equal(readFileSync(file, 'utf8'), LONG);

  // Another launch while a session has the file open leaves that one whole: the file is replaced, not written over.
  const open = openSync(file, 'r');
  const was = statSync(file).ino;
  e.cbRaw({}, 'retry', `${b}.worker`, '--force');
  assert.notEqual(statSync(file).ino, was);
  assert.equal(readFileSync(open, 'utf8'), LONG);
  closeSync(open);
  assert.equal(readFileSync(file, 'utf8'), LONG);
  assert.deepEqual(readdirSync(join(e.home, 'previous-reports')), [`${b}.md`], 'and nothing beside it');

  // Closed, it goes; reopened and started again, it is back, the same.
  e.cb('close', b, '--abandon', '--reason', 'try again');
  assert.ok(!existsSync(file));
  e.cb('reopen', b);
  e.cbRaw({}, 'start', b, '--force');
  e.cbRaw({}, 'retry', `${b}.worker`, '--force');
  assert.equal(readFileSync(file, 'utf8'), LONG);
});

test('white space counts: a report over the limit only with its indentation has a file, and one that fits keeps it', (t) => {
  const e = setup(t);
  begin(e);
  stubTmux(e);
  const a = nextRun(e);
  const over = `    ${'q'.repeat(4096)}`;
  report(e, a, over);
  e.cb('close', a);
  const b = nextRun(e);
  e.cbRaw({}, 'start', b, '--force');
  assert.equal(readFileSync(join(e.home, 'previous-reports', `${b}.md`), 'utf8'), over);
  report(e, b, '    npm test\nfine\n');
  e.cb('close', b);
  assert.ok(briefOf(e, nextRun(e)).includes('its report:\n    npm test\nfine'));
});

test('a report that fits is in the brief whole, with no file', (t) => {
  const e = setup(t);
  begin(e);
  stubTmux(e);
  const a = nextRun(e);
  report(e, a, `${'z'.repeat(4095)}!`);
  e.cb('close', a);
  const b = nextRun(e);
  assert.ok(briefOf(e, b).endsWith(`${'z'.repeat(4095)}!\n`));
  e.cbRaw({}, 'start', b, '--force');
  assert.ok(!existsSync(join(e.home, 'previous-reports')));
});
