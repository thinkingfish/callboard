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
// A process writes its file twice: at start, marked unfinished, and at exit
// with what ran. A file still unfinished when the tier ends is a process
// that ended without exiting (SIGKILL, a worker of a killed process): its
// test file's coverage is incomplete, and the map runs that file whenever a
// change touches mapped code. SIGTERM, SIGINT, and SIGHUP write the coverage
// first, then end the process as the signal would have (when no other
// listener takes it).
//
// The test file a process ran for is the one its test-file process names in
// the environment, which the processes it starts inherit; a process with
// none (node --test's own) records nothing.
import { Session } from 'node:inspector';
import { renameSync, writeFileSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isMainThread, threadId } from 'node:worker_threads';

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
  write({ file, argv: process.argv.slice(1, 3), done: false });
  let written = false;
  const dump = () => {
    if (written) return;
    written = true;
    let result: { url: string; functions: { ranges: { startOffset: number; endOffset: number; count: number }[] }[] }[] = [];
    session.post('Profiler.takePreciseCoverage', (e, r) => {
      if (!e) result = r.result;
    });
    const scripts: Record<string, [number, number, number][]> = {};
    for (const s of result) {
      if (!s.url.startsWith('file:')) continue;
      const path = fileURLToPath(s.url);
      if (!path.startsWith(ROOT + sep) || path.includes(`${sep}node_modules${sep}`)) continue;
      scripts[relative(ROOT, path)] = s.functions.map((f) => [f.ranges[0]!.startOffset, f.ranges[0]!.endOffset, f.ranges[0]!.count > 0 ? 1 : 0]);
    }
    try {
      write({ file, argv: process.argv.slice(1, 3), done: true, scripts });
    } catch {
      /* the run's directory is gone */
    }
  };
  process.on('exit', dump);
  for (const sig of isMainThread ? (['SIGTERM', 'SIGINT', 'SIGHUP'] as const) : []) {
    const on = () => {
      dump();
      process.removeListener(sig, on);
      if (process.listenerCount(sig) === 0) process.kill(process.pid, sig);
    };
    process.on(sig, on);
  }
}
