// Loaded first (node --import) into each test file's process that test/run.ts
// starts: it waits for the run's CPU gate (test/cpugate.ts) to say go before
// the file's own code runs, and keeps the connection open while the file
// runs, so its exit tells the gate the file ended. It names its file to the
// gate, which says how long it held each file, so the run can leave the hold
// out of the file's time (test/file-times.ts). Only the test file's own
// process asks: the gate's address is taken out of the environment, so a
// process the file starts does not, and node --test's own process, which
// runs no file, has no NODE_TEST_CONTEXT. A gate that cannot be reached holds
// nothing.
import { connect } from 'node:net';

const given = process.env['CALLBOARD_TEST_GATE'];
if (given && process.env['NODE_TEST_CONTEXT']) {
  delete process.env['CALLBOARD_TEST_GATE'];
  // @name is an address in Linux's abstract namespace, which starts with a NUL no environment can hold (gateAddress in
  // test/cpugate.ts; not imported, so a test file's process loads nothing more than node:net before its own code).
  const address = given.startsWith('@') ? `\0${given.slice(1)}` : given;
  await new Promise<void>((go) => {
    const s = connect(address);
    s.write(`${process.argv[1]}\n`);
    s.on('error', () => go());
    s.on('close', () => go());
    s.once('data', () => {
      // Open until this process exits, without keeping it alive.
      s.unref();
      go();
    });
  });
}
