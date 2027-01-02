// Loaded first (node --import) into each test file's process that
// test/run.ts starts, and with test/base.ts into one run on its own: it keeps
// tests away from the locks (src/ticklock.ts) of the developer's Callboard
// home. A view looks at them in the home its environment names, whatever
// database it was given, so a test that made only a database looked at, and
// briefly took, the real watcher's. Such an open is refused, and the file
// fails as it exits, as the code under test may swallow the refusal.
//
// The real homes are the one the process started with and the default one, by
// the HOME it started with. What it does not see: a process the test starts.
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { homedir } from 'node:os';
import { join, resolve, sep } from 'node:path';

if (process.argv[1]?.endsWith('.test.ts')) {
  const started = process.env['CALLBOARD_HOME'];
  // As defaultHome in src/paths.ts, which is not loaded here: every test's process would record that it reads it.
  const homes = [join(homedir(), '.local', 'share', 'callboard'), ...(started ? [resolve(started)] : [])];
  const isLock = (p: unknown): p is string => typeof p === 'string' && /(?:^|\/)(?:tick|watch)\.lock(?:\.[^/]*)?$/.test(p) && homes.some((h) => resolve(p).startsWith(h + sep));
  const opened = new Set<string>();
  const refuse = (p: unknown) => {
    if (!isLock(p)) return;
    opened.add(p);
    throw new Error(`a test opened a lock of the real Callboard home, ${p}: give the test a home of its own (CALLBOARD_HOME, or setup in test/helpers.ts)`);
  };
  const { openSync, existsSync } = fs;
  // The calls that come first in every look at a lock, and in every take.
  fs.openSync = (...a) => (refuse(a[0]), openSync(...a));
  fs.existsSync = (p) => (refuse(p), existsSync(p));
  syncBuiltinESMExports();
  process.on('exit', () => {
    if (!opened.size) return;
    process.exitCode = 1;
    process.stderr.write([...opened].map((p) => `# ${process.argv[1]} opened a lock of the real Callboard home, ${p}: give the test a home of its own (CALLBOARD_HOME, or setup in test/helpers.ts)\n`).join(''));
  });
}
