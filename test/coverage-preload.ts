// Loaded first (NODE_OPTIONS=--import) into every Node process and worker
// thread of an end-to-end tier whose coverage test/run.ts records (a full
// run with CALLBOARD_COVERAGE_MAP set, as callboard check sets it): the test
// file's own process, the Callboard commands it spawns, the fake agents and
// signals in its tmux panes, and the console's workers. Each records which of
// the repository's functions ran (V8's binary function coverage, through the
// inspector, which answers synchronously in-process) and writes them to
// CALLBOARD_TEST_COVERAGE/<pid>-<thread>-<token>.json, with the test file it ran for
// (test/coverage.ts merges them into the map src/scope.ts reads).
//
// It installs no signal handler: a handler would put off the process's death
// to the event loop's next turn, and a fake agent that must die the moment
// tmux hangs up would act once more first (it answered a question its restart
// was meant to take away). So a process a signal ends writes nothing as it
// dies, and what it wrote before has to say whether it was all it ran. That
// is what <pid>-<thread>-<token>.dirty says: it exists from the process's start until
// its first write, and again from the moment any callback starts after a write
// (async_hooks' before, which every callback the event loop runs passes
// through, timers, I/O, immediates, ticks, and promise reactions alike) until
// the next write, which comes once that work is done (an immediate, after the
// callbacks and the microtasks they queued). So a process killed while idle
// left no marker, and its last dump holds all it ran; one killed mid-work, or
// in its start-up, left the marker, and test/coverage.ts counts its test file
// incomplete, unless the marker says the work began after its test's body
// had ended (markTeardown in test/coverage.ts). At exit, after every exit
// listener, it writes its last dump, marked done.
//
// The test file a process ran for is the one its test-file process names in
// the environment, which the processes it starts inherit; a process with
// none (node --test's own) records nothing. The test-file process marks its
// dumps root, so test/coverage.ts can tell a test file whose own process
// wrote nothing.
import { createHook } from 'node:async_hooks';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { Session } from 'node:inspector';
import { join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { threadId } from 'node:worker_threads';

const DIR = process.env['CALLBOARD_TEST_COVERAGE'];
const ROOT = resolve(import.meta.dirname, '..');
const FILE_VAR = 'CALLBOARD_TEST_COVERAGE_FILE';

let root = false;
if (DIR && !process.env[FILE_VAR] && process.env['NODE_TEST_CONTEXT'] && process.argv[1]?.endsWith('.test.ts')) {
  process.env[FILE_VAR] = relative(ROOT, resolve(process.argv[1]));
  root = threadId === 0;
}
const file = process.env[FILE_VAR];

if (DIR && file) {
  // The token keeps names apart across pid namespaces: in a lane, process.pid is the lane's own, and a process of
  // another lane may have the same one; with the pid alone, each overwrote the other's dump and removed its marker.
  const name = `${process.pid}-${threadId}-${randomBytes(4).toString('hex')}`;
  const out = join(DIR, `${name}.json`);
  const marker = join(DIR, `${name}.dirty`);
  const argv = process.argv.slice(1, 3);
  // A process of a Callboard home: once its test is tearing down (markTeardown), unwritten work it starts is marked so.
  // The name is teardownName's in test/coverage.ts, which a lane does not bind, so it is spelled here too.
  const home = process.env['CALLBOARD_HOME'];
  const teardown = home ? join(DIR, `teardown-${createHash('sha256').update(home).digest('hex').slice(0, 24)}`) : null;
  // Whether the work began after the teardown mark, and the home, which markTeardown waits on. Through a temp file,
  // as the dump is: written in place, a process killed as it wrote left an empty marker, which reads as work begun in
  // the body whenever it began. Killed before the rename, it leaves no marker, and rightly: the callback this marks
  // has not started, so nothing it ran is unwritten (a process killed in its start-up still left its start-only dump).
  const mark = () => {
    writeFileSync(`${marker}.tmp`, `${teardown && existsSync(teardown) ? 'teardown' : 'body'}\n${home ?? ''}\n`);
    renameSync(`${marker}.tmp`, marker);
  };
  // Through a temp file, so a process killed as it writes leaves its last whole dump.
  const write = (done: boolean, scripts?: Record<string, [number, number, number][]>) => {
    writeFileSync(`${out}.tmp`, JSON.stringify({ file, argv, root, done, ...(scripts ? { scripts } : {}) }));
    renameSync(`${out}.tmp`, out);
  };
  // A dump with no functions, until the first write: a process that ends before it is incomplete, marker or not.
  write(false);
  // Dirty from the start: what start-up runs is unknown until the first write.
  mark();
  const session = new Session();
  session.connect();
  session.post('Profiler.enable');
  session.post('Profiler.startPreciseCoverage', { callCount: false, detailed: false });
  // Each take resets V8's counters, so what ran is kept here, by file and function span, across takes.
  const seen = new Map<string, Map<string, [number, number, number]>>();
  /** Takes what ran since the last take into seen; true when that adds a function, or one ran for the first time. */
  const take = (): boolean => {
    let result: { url: string; functions: { ranges: { startOffset: number; endOffset: number; count: number }[] }[] }[] = [];
    session.post('Profiler.takePreciseCoverage', (e, r) => {
      if (!e) result = r.result;
    });
    let fresh = false;
    for (const s of result) {
      if (!s.url.startsWith('file:')) continue;
      const path = fileURLToPath(s.url);
      if (!path.startsWith(ROOT + sep) || path.includes(`${sep}node_modules${sep}`)) continue;
      const rel = relative(ROOT, path);
      let fns = seen.get(rel);
      if (!fns) seen.set(rel, (fns = new Map()));
      for (const f of s.functions) {
        const r = f.ranges[0]!;
        const key = `${r.startOffset}:${r.endOffset}`;
        const had = fns.get(key);
        const hit = had?.[2] || r.count > 0 ? 1 : 0;
        if (!had || hit !== had[2]) {
          fresh = true;
          fns.set(key, [r.startOffset, r.endOffset, hit]);
        }
      }
    }
    return fresh;
  };
  const scripts = () => Object.fromEntries([...seen].map(([p, fns]) => [p, [...fns.values()]]));
  let dirty = true;
  let pending = false;
  let wrote = false;
  let ended = false;
  let failed = false;
  /** Writes what ran, if anything new did, then clears the marker: everything that ran is in the dump. */
  const flush = () => {
    pending = false;
    if (ended || failed) return;
    try {
      if (take() || !wrote) {
        write(false, scripts());
        wrote = true;
      }
      unlinkSync(marker);
      dirty = false;
    } catch {
      // A write failed (the run's directory is gone, or could not be written for a while): write no more until exit.
      // Retried, it scheduled itself after each callback, and the immediates spun, keeping the process alive. Dirty
      // stays set, and the marker with it (made again, in case it went), so a signal from here on leaves the file
      // incomplete: what ran since the last write that worked is not on disk. The write at exit is still tried, and
      // with all that ran, as seen keeps every take.
      failed = true;
      hook.disable();
      try {
        mark();
      } catch {
        /* the run's directory is gone */
      }
    }
  };
  const hook = createHook({
    before() {
      if (dirty || ended) return;
      dirty = true;
      try {
        mark();
      } catch {
        /* the run's directory is gone */
      }
    },
    after() {
      if (!dirty || pending || ended || failed) return;
      pending = true;
      // Kept referenced: an unreferenced immediate does not wake the event loop, so the write would wait for the next
      // timer or input, and a process idle all that while (a fake agent, up to its next second's tick) read as mid-work.
      // Referenced, it runs in the loop's next turn and keeps no process alive past it.
      setImmediate(flush);
    },
  });
  hook.enable();
  pending = true;
  setImmediate(flush);
  // The last write comes after every exit listener, whichever registered first, so what they run is in it.
  const emit = process.emit;
  process.emit = function (this: NodeJS.Process, event: string | symbol, ...args: unknown[]) {
    const r = (emit as (this: NodeJS.Process, e: string | symbol, ...a: unknown[]) => boolean).call(this, event, ...args);
    if (event === 'exit' && !ended) {
      ended = true;
      hook.disable();
      try {
        take();
        write(true, scripts());
        unlinkSync(marker);
      } catch {
        /* the run's directory is gone */
      }
    }
    return r;
  } as typeof process.emit;
}
