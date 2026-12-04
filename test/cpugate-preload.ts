// Loaded first (node --import) into each test file's process that test/run.ts
// starts: it waits for the run's CPU gate (test/cpugate.ts) to say go before
// the file's own code runs, and keeps the connection open while the file
// runs, so its exit tells the gate the file ended. Only the test file's own
// process asks: the gate's address is taken out of the environment, so a
// process the file starts does not, and node --test's own process, which
// runs no file, has no NODE_TEST_CONTEXT. A gate that cannot be reached holds
// nothing.
import { connect } from 'node:net';

const address = process.env['CALLBOARD_TEST_GATE'];
if (address && process.env['NODE_TEST_CONTEXT']) {
  delete process.env['CALLBOARD_TEST_GATE'];
  await new Promise<void>((go) => {
    const s = connect(address);
    s.on('error', () => go());
    s.on('close', () => go());
    s.once('data', () => {
      // Open until this process exits, without keeping it alive.
      s.unref();
      go();
    });
  });
}
