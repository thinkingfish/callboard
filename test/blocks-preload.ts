// Loaded through NODE_OPTIONS into every Node process of a run of the tests
// that records (test/run.ts): as the process exits, it writes which blocks of
// the project's src/ and test/ V8 ran in it, for the test file it ran for
// (test/blocks.ts reads it). Each file's spans are written once, under their
// hash: most processes run most files alike.
//
// Unlike test/coverage-preload.ts, whose map must vouch for what no test ran,
// this only finds tests that ran a block. So it writes at exit alone, and a
// process a signal ends says nothing.
//
// The test file's process names it in CALLBOARD_TEST_BLOCKS_FILE, which the
// processes it starts inherit. What cannot be written is left out: nothing a
// test sees may change.
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, renameSync, writeFileSync } from 'node:fs';
import { Session } from 'node:inspector';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const DIR = process.env['CALLBOARD_TEST_BLOCKS'];
const ROOT = process.env['CALLBOARD_TEST_BLOCKS_ROOT'];
const FILE_VAR = 'CALLBOARD_TEST_BLOCKS_FILE';
if (DIR && ROOT && !process.env[FILE_VAR] && process.env['NODE_TEST_CONTEXT'] && process.argv[1]?.endsWith('.test.ts')) process.env[FILE_VAR] = relative(ROOT, resolve(process.argv[1]));
const file = process.env[FILE_VAR];
/** A program of a package (tsc, npm): it runs none of the project's files, and recording it would take most of its time. */
const foreign = /\/node_modules\//.test(process.argv[1] ?? '');
/** The files run without it: what they time by the clock, it slows. */
const skipped = (process.env['CALLBOARD_TEST_BLOCKS_SKIP'] ?? '').split(',');

if (DIR && ROOT && file && !foreign && !skipped.includes(file)) {
  const session = new Session();
  session.connect();
  session.post('Profiler.enable');
  session.post('Profiler.startPreciseCoverage', { callCount: false, detailed: true });
  const top = `${pathToFileURL(ROOT).href}/`;
  const name = `${process.pid}-${randomBytes(6).toString('hex')}`;
  const put = (at: string, text: string) => {
    writeFileSync(join(DIR, `${name}.tmp`), text);
    renameSync(join(DIR, `${name}.tmp`), join(DIR, at));
  };
  const write = () => session.post('Profiler.takePreciseCoverage', (e, r) => {
    if (e) return;
    const scripts: Record<string, string> = {};
    for (const s of r.result) {
      if (!s.url.startsWith(`${top}src/`) && !s.url.startsWith(`${top}test/`)) continue;
      const spans = JSON.stringify(s.functions.map((f) => f.ranges.flatMap((x) => [x.startOffset, x.endOffset, x.count ? 1 : 0])));
      const path = relative(ROOT, fileURLToPath(s.url));
      const hash = createHash('sha256').update(`${path}\n${spans}`).digest('hex').slice(0, 32);
      if (!existsSync(join(DIR, `${hash}.spans`))) put(`${hash}.spans`, spans);
      scripts[path] = hash;
    }
    put(`${name}.json`, JSON.stringify({ file, scripts }));
  });
  // After every exit listener, whichever registered first, so what they run is in it.
  const emit = process.emit;
  process.emit = function (this: NodeJS.Process, event: string | symbol, ...args: unknown[]) {
    const r = (emit as (this: NodeJS.Process, e: string | symbol, ...a: unknown[]) => boolean).call(this, event, ...args);
    if (event === 'exit') {
      try {
        write();
      } catch {
        /* the run's directory is gone, or refused the write */
      }
    }
    return r;
  } as typeof process.emit;
}
