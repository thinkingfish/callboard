// Loaded first (NODE_OPTIONS=--import) into every Node process and worker
// thread of an end-to-end tier whose coverage test/run.ts records (a full
// run with CALLBOARD_COVERAGE_MAP set, as callboard check sets it): the test
// file's own process, the Callboard commands it spawns, the fake agents and
// signals in its tmux panes, and the console's workers. Each records which of
// the repository's functions ran (V8's binary function coverage, through the
// inspector, which answers synchronously in-process) and writes them, at
// exit, to CALLBOARD_TEST_COVERAGE/<pid>-<thread>.json, with the test file it
// ran for (test/coverage.ts merges them into the map src/scope.ts reads).
//
// A process writes its file at start, marked unfinished; again once its
// synchronous start-up work is done (setImmediate), then every FLUSH_MS, each
// time with all that ran so far, still unfinished; and at exit, finished. It
// installs no signal handler: a handler would put off the process's death to
// the event loop's next turn, and a fake agent that must die the moment tmux
// hangs up would act once more first (it answered a question its restart was
// meant to take away). So a process a signal ends keeps what it ran up to
// its last write, and test/coverage.ts says which files had such processes;
// one that ended before its first write is taken to run what a process of
// its test file that ran the same command to its end ran, and without one
// leaves its test file incomplete: the map runs that file whenever a change
// touches mapped code.
//
// The test file a process ran for is the one its test-file process names in
// the environment, which the processes it starts inherit; a process with
// none (node --test's own) records nothing.
import { Session } from 'node:inspector';
import { renameSync, writeFileSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { threadId } from 'node:worker_threads';

/** How often a running process writes what ran so far. */
const FLUSH_MS = 250;

const DIR = process.env['CALLBOARD_TEST_COVERAGE'];
const ROOT = resolve(import.meta.dirname, '..');
const FILE_VAR = 'CALLBOARD_TEST_COVERAGE_FILE';

if (DIR && !process.env[FILE_VAR] && process.env['NODE_TEST_CONTEXT'] && process.argv[1]?.endsWith('.test.ts')) {
  process.env[FILE_VAR] = relative(ROOT, resolve(process.argv[1]));
}
const file = process.env[FILE_VAR];

if (DIR && file) {
  const out = join(DIR, `${process.pid}-${threadId}.json`);
  const session = new Session();
  session.connect();
  session.post('Profiler.enable');
  session.post('Profiler.startPreciseCoverage', { callCount: false, detailed: false });
  // Through a temp file, so a process killed as it writes leaves its last whole dump.
  const write = (dump: object) => {
    writeFileSync(`${out}.tmp`, JSON.stringify(dump));
    renameSync(`${out}.tmp`, out);
  };
  const argv = process.argv.slice(1, 3);
  write({ file, argv, done: false });
  // Each take resets V8's counters, so what ran is kept here, by file and function span, across takes.
  const seen = new Map<string, Map<string, [number, number, number]>>();
  const take = (): Record<string, [number, number, number][]> => {
    let result: { url: string; functions: { ranges: { startOffset: number; endOffset: number; count: number }[] }[] }[] = [];
    session.post('Profiler.takePreciseCoverage', (e, r) => {
      if (!e) result = r.result;
    });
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
        fns.set(key, [r.startOffset, r.endOffset, fns.get(key)?.[2] || r.count > 0 ? 1 : 0]);
      }
    }
    return Object.fromEntries([...seen].map(([p, fns]) => [p, [...fns.values()]]));
  };
  let ended = false;
  const dump = (done: boolean) => {
    if (ended) return;
    ended = done;
    try {
      write({ file, argv, done, scripts: take() });
    } catch {
      /* the run's directory is gone */
    }
  };
  process.on('exit', () => dump(true));
  setImmediate(() => dump(false)).unref();
  setInterval(() => dump(false), FLUSH_MS).unref();
}
