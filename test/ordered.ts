// The unit phase's test process, for test/run.ts: runs the test files named,
// starting them in the order named, as node --test would with the same
// files. node --test sorts the files it is given by path, whatever their
// order, so the run's longest files would start last; node:test's run(),
// given the files, starts them in the order given.
//
//   node [node options] test/ordered.ts --concurrency=<n> --reporter=spec|tap --times=<file> <file>...
//
// What it reports goes where node --test's would: node's reporter (spec or
// tap) to stdout, and test/tier-times.ts to the times file. Each file runs in
// a process of its own, which takes this process's node options, as under
// node --test: the CPU gate's preload among them. It exits 1 when a test
// failed, as node --test does. test/run.ts runs files this way only when the
// run passes no option of its own to node --test (npm test -- --test-...),
// whose options this process does not read; such a run keeps node --test.
// Its name does not end in .test.ts, so the suite does not run it.
import { run } from 'node:test';
import { spec, tap } from 'node:test/reporters';
import { createWriteStream } from 'node:fs';
import { parseArgs } from 'node:util';
import tierTimes from './tier-times.ts';

const { values, positionals } = parseArgs({
  options: { concurrency: { type: 'string' }, reporter: { type: 'string' }, times: { type: 'string' } },
  allowPositionals: true,
});
const concurrency = Number(values.concurrency);
if (!Number.isInteger(concurrency) || concurrency < 1 || (values.reporter !== 'spec' && values.reporter !== 'tap') || !values.times) {
  process.stderr.write('usage: node test/ordered.ts --concurrency=<n> --reporter=spec|tap --times=<file> <file>...\n');
  process.exit(2);
}

const stream = run({ files: positionals, concurrency });
stream.on('test:summary', (data) => {
  if (!data.success) process.exitCode = 1;
});
stream.compose(values.reporter === 'spec' ? new spec() : tap).pipe(process.stdout);
stream.compose(tierTimes).pipe(createWriteStream(values.times));
