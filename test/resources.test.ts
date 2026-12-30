// Reading memory from /proc-shaped files, and the launch gate's thresholds.
// Everything is read from files the test writes; no memory is consumed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseDiskstats, parseMeminfo, parseMounts, parsePressure, parseStat, processTable, procPaths, readCpu, readDisks, readMemory, treeRss } from '../src/resources.ts';
import { formatBytes, parseBytes, resolvePrefs } from '../src/core/prefs.ts';
import { launchGate, sessionCount, thresholds } from '../src/gate.ts';
import { openDb, now } from '../src/db.ts';
import { run, q } from '../src/store.ts';
import { setPref } from '../src/prefs.ts';
import { meminfo, pressureFile, tempDir } from './helpers.ts';

const GiB = 1024 ** 3;

test('meminfo, PSI, and mounts parse to the figures Callboard uses', () => {
  const m = parseMeminfo(meminfo({ available: 2.5, total: 32, swapTotal: 4, swapFree: 0.25 }));
  assert.equal(m.available, 2.5 * GiB);
  assert.equal(m.total, 32 * GiB);
  assert.equal(m.swapTotal! - m.swapFree!, 3.75 * GiB);
  assert.equal(parsePressure(pressureFile(23.5)), 23.5);
  assert.equal(parsePressure('full avg10=9.00 avg60=0 avg300=0 total=0\n'), null, 'only "some" counts');
  assert.deepEqual(parseMounts('tmpfs /tmp tmpfs rw 0 0\n/dev/sda1 / ext4 rw 0 0\ntmpfs /run/user/1000 tmpfs rw 0 0\ntmpfs /a\\040b tmpfs rw 0 0\n'),
    ['/tmp', '/run/user/1000', '/a b']);
});

test('injected files are read; a missing one makes the figure unknown, never zero', (t) => {
  const dir = tempDir(t);
  const paths = { ...procPaths({}), meminfo: join(dir, 'meminfo'), pressure: join(dir, 'pressure'), mounts: join(dir, 'mounts') };
  writeFileSync(paths.meminfo, meminfo({ available: 3 }));
  writeFileSync(paths.pressure, pressureFile(5));
  const mem = readMemory(paths);
  assert.equal(mem.available, 3 * GiB);
  assert.equal(mem.pressure, 5);
  assert.equal(mem.unknown, null);
  const none = readMemory({ ...paths, meminfo: join(dir, 'missing'), pressure: join(dir, 'missing') });
  assert.equal(none.available, null);
  assert.equal(none.pressure, null);
  assert.match(none.unknown!, /cannot read MemAvailable/);
  assert.equal(procPaths({ CALLBOARD_MEMINFO: '/x' }).meminfo, '/x');
  assert.equal(procPaths({}).meminfo, '/proc/meminfo');
});

test('CPU and disk counters read from injected files, whole disks only', (t) => {
  const dir = tempDir(t);
  const stat = 'cpu  100 5 20 800 50 0 5 0 0 0\ncpu0 50 2 10 400 25 0 2 0 0 0\ncpu1 50 3 10 400 25 0 3 0 0 0\nintr 1 2 3\n';
  assert.deepEqual(parseStat(stat), { busy: 130, total: 980, cpus: 2 }, 'idle and iowait are not busy');
  assert.equal(parseStat('intr 1 2\n'), null);
  const disks = parseDiskstats([
    ' 259       0 nvme0n1 100 0 0 0 0 0 0 0 0 897326 0',
    ' 259       1 nvme0n1p1 1 0 0 0 0 0 0 0 0 5 0',
    '   8       0 sda 1 0 0 0 0 0 0 0 0 42 0',
    '   7       0 loop0 1 0 0 0 0 0 0 0 0 9 0',
    ' 253       0 dm-0 1 0 0 0 0 0 0 0 0 9 0',
  ].join('\n'));
  assert.deepEqual([...disks], [['nvme0n1', 897326], ['sda', 42]]);
  const paths = { ...procPaths({}), stat: join(dir, 'stat'), diskstats: join(dir, 'diskstats') };
  writeFileSync(paths.stat, stat);
  writeFileSync(paths.diskstats, ' 8 0 sda 1 0 0 0 0 0 0 0 0 42 0\n');
  assert.equal(readCpu(paths)!.busy, 130);
  assert.equal(readDisks(paths)!.get('sda'), 42);
  assert.equal(readCpu({ ...paths, stat: join(dir, 'missing') }), null, 'unknown, never zero');
  assert.equal(readDisks({ ...paths, diskstats: join(dir, 'missing') }), null);
  assert.equal(procPaths({ CALLBOARD_STAT: '/x' }).stat, '/x');
  assert.equal(procPaths({}).diskstats, '/proc/diskstats');
});

test('a process tree\'s resident memory is the sum over its descendants', (t) => {
  const proc = tempDir(t);
  const add = (pid: number, ppid: number, comm: string, rssKb: number | null) => {
    mkdirSync(join(proc, String(pid)));
    writeFileSync(join(proc, String(pid), 'stat'), `${pid} (${comm}) S ${ppid} 1 1 0 -1`);
    writeFileSync(join(proc, String(pid), 'status'), `Name:\t${comm}\n${rssKb === null ? '' : `VmRSS:\t ${rssKb} kB\n`}`);
  };
  add(10, 1, 'tmux: server', 1000);
  add(20, 10, 'node', 2048);
  add(21, 20, 'claude (main) x', 4096); // a comm with spaces and parentheses
  add(22, 21, 'bash', 1024);
  add(30, 10, 'other', 999999);
  add(23, 20, 'kworker', null);
  const table = processTable(proc)!;
  assert.equal(treeRss(table, 20), (2048 + 4096 + 1024) * 1024);
  assert.equal(treeRss(table, 99), null, 'a process that is gone has no size');
});

test('sizes read and print in binary units', () => {
  assert.equal(parseBytes('k', '4GiB'), 4 * GiB);
  assert.equal(parseBytes('k', '4 g'), 4 * GiB);
  assert.equal(parseBytes('k', '512MiB'), 512 * 1024 ** 2);
  assert.equal(formatBytes(4 * GiB), '4 GiB');
  assert.equal(formatBytes(1.25 * GiB), '1.3 GiB');
  assert.equal(formatBytes(705 * 1024 ** 2), '705 MiB');
  assert.equal(formatBytes(0), '0 B');
});

test('the gate holds a launch below each threshold, names the preference, and never holds on unknown figures', () => {
  const db = openDb(':memory:');
  run(db, "INSERT INTO clients (name) VALUES ('acme')");
  run(db, "INSERT INTO initiatives (id, name, client, created_at) VALUES ('i', 'I', 'acme', ?)", now());
  run(db, "INSERT INTO tasks (id, initiative_id, repo, branch, created_at) VALUES ('i.1', 'i', '/r', 'b', ?)", now());
  const task = q.task(db, 'i.1')!;
  const mem = (available: number | null, pressure: number | null) => ({ total: 32 * GiB, available, swapTotal: 0, swapFree: 0, pressure, unknown: null });

  assert.deepEqual(thresholds(resolvePrefs([])), { minAvailable: 4 * GiB, maxSessions: null, maxPressure: 20 });
  assert.equal(launchGate(db, task, mem(8 * GiB, 1)).ok, true);
  const low = launchGate(db, task, mem(3 * GiB, 1));
  assert.equal(low.ok, false);
  assert.deepEqual(low.reasons, [{ kind: 'shortage', cause: 'memory', key: 'resources.min-available', text: '3 GiB of memory is available, below the 4 GiB threshold (resources.min-available)' }]);
  const hot = launchGate(db, task, mem(8 * GiB, 35));
  assert.deepEqual(hot.reasons.map((r) => [r.kind, r.cause, r.key]), [['shortage', 'pressure', 'resources.max-pressure']]);
  assert.match(hot.reasons[0]!.text, /memory pressure is 35% \(some avg10\), above the 20% threshold/);
  assert.equal(launchGate(db, task, mem(null, null)).ok, true, 'unknown memory never holds a launch');

  // A preference on the task's repository applies to it; max-sessions counts Callboard's live sessions.
  setPref(db, { layer: 'repo', scope: '/r', client: q.initiative(db, task.initiative_id)!.client }, 'resources.min-available', '2GiB');
  assert.equal(launchGate(db, task, mem(3 * GiB, 1)).ok, true);
  setPref(db, { layer: 'global', scope: '' }, 'resources.max-sessions', '1');
  assert.equal(launchGate(db, task, mem(8 * GiB, 1)).ok, true, 'no session runs yet');
  // Another workspace's session does not count toward this workspace's limit.
  run(db, "INSERT INTO clients (name) VALUES ('other')");
  run(db, "INSERT INTO initiatives (id, name, client, created_at) VALUES ('o', 'O', 'other', ?)", now());
  run(db, "INSERT INTO tasks (id, initiative_id, repo, branch, created_at) VALUES ('o.1', 'o', '/o', 'b', ?)", now());
  run(db, "INSERT INTO participants (id, task_id, role, harness, worktree, agent_name, status, adapter_ref) VALUES ('o.1.author', 'o.1', 'author', 'fake', '/w2', 'a', 'running', 'ref2')");
  assert.equal(launchGate(db, task, mem(8 * GiB, 1)).ok, true);
  run(db, "INSERT INTO participants (id, task_id, role, harness, worktree, agent_name, status, adapter_ref) VALUES ('i.1.author', 'i.1', 'author', 'fake', '/w', 'a', 'running', 'ref')");
  const limit = { kind: 'policy', cause: 'session limit', key: 'resources.max-sessions', text: 'session limit: 1 of 1 sessions (resources.max-sessions)' };
  const full = launchGate(db, task, mem(8 * GiB, 1));
  assert.deepEqual(full.reasons, [limit]);
  // The workspace's advisor sessions are counted apart: they do not fill the limit, and the limit does not hold their launch; memory still does.
  run(db, "INSERT INTO initiatives (id, name, client, lifecycle, created_at) VALUES ('advisor-acme', 'Advisor for acme', 'acme', 'advisor', ?)", now());
  run(db, "INSERT INTO tasks (id, initiative_id, repo, branch, created_at) VALUES ('advisor-acme', 'advisor-acme', '/h', 'advisor', ?)", now());
  run(db, "INSERT INTO participants (id, task_id, role, harness, worktree, agent_name, status, adapter_ref) VALUES ('advisor-acme.advisor', 'advisor-acme', 'advisor', 'fake', '/h', 'v', 'running', 'ref3')");
  assert.equal(sessionCount(db, 'acme'), 1);
  assert.equal(sessionCount(db, 'acme', { advisors: 'only' }), 1);
  assert.equal(sessionCount(db, 'acme', { advisors: 'too' }), 2);
  assert.deepEqual(launchGate(db, task, mem(8 * GiB, 1)).reasons, [limit]);
  const advisorTask = q.task(db, 'advisor-acme')!;
  assert.equal(launchGate(db, advisorTask, mem(8 * GiB, 1)).ok, true, "resources.max-sessions does not hold an advisor's launch");
  assert.deepEqual(launchGate(db, advisorTask, mem(1 * GiB, 1)).reasons.map((r) => r.key), ['resources.min-available'], 'memory still does');

  // Memory another workspace reserved is left free; the reason names no workspace.
  setPref(db, { layer: 'global', scope: '' }, 'resources.max-sessions', '9');
  setPref(db, { layer: 'client', scope: 'other' }, 'resources.reserve', '6GiB');
  const reserved = launchGate(db, task, mem(7 * GiB, 1));
  assert.deepEqual(reserved.reasons.map((r) => [r.kind, r.cause, r.key]), [['shortage', 'memory', 'resources.reserve']]);
  assert.equal(reserved.reasons[0]!.text, '7 GiB of memory is available, and a launch here must leave 8 GiB free: the 2 GiB threshold (resources.min-available) and memory reserved for other work');
  assert.equal(launchGate(db, q.task(db, 'o.1')!, mem(7 * GiB, 1)).ok, true, "a workspace's own reserve never holds its own launch");
  assert.throws(() => setPref(db, { layer: 'global', scope: '' }, 'resources.reserve', '1GiB'), /set only on a workspace layer/);
});
