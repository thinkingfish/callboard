// What a run does where no socket can be opened. An agent's sandbox (Codex's
// workspace-write) refuses listen, connect, and bind, so a test that serves
// the console, starts a tmux server, or speaks to the CPU gate fails there
// whatever the code under test does, beside the failures that mean something.
//
// test/run.ts probes once whether it may listen, on a Unix socket and on
// 127.0.0.1. Where that is refused, it leaves out every end-to-end file (the
// tier whose files run sessions in tmux) and tells the test files so
// (NO_SOCKETS_VAR), and a test that needs a socket leaves itself out:
//
//   if (noSockets(t)) return;
//
// So does a test that starts a runner of its own on end-to-end files, which
// that runner would leave out in turn.
//
// The run names each in its summary, says it passed only in part, and tells
// callboard check (CALLBOARD_CHECK_PARTIAL), whose record then covers
// nothing. Only a refusal (EPERM, EACCES) counts: when either probe
// fails any other way, and whatever they say in CI, every test runs. A file run without
// the runner leaves nothing out. Its name does not end in .test.ts, so the
// suite does not run it.
import { appendFileSync } from 'node:fs';
import { createServer, type ListenOptions } from 'node:net';
import type { TestContext } from 'node:test';

/** Set by the runner, for its test files, where sockets are refused: the file each test left out is recorded in. */
export const NO_SOCKETS_VAR = 'CALLBOARD_TEST_NO_SOCKETS';

/**
 * Whether this test, which needs a socket, must leave itself out: its run
 * found that sockets are refused here. It is then recorded and marked
 * skipped, and the test returns at once.
 */
export function noSockets(t: TestContext): boolean {
  const record = process.env[NO_SOCKETS_VAR];
  if (!record) return false;
  // Recorded before it is skipped: a test that cannot say it was left out fails.
  appendFileSync(record, `${JSON.stringify({ file: process.argv[1], name: t.fullName })}\n`);
  t.skip('needs a socket, which is refused here');
  return true;
}

function listenError(at: ListenOptions): Promise<NodeJS.ErrnoException | null> {
  return new Promise((done) => {
    const s = createServer();
    s.once('error', done);
    s.listen(at, () => s.close(() => done(null)));
  });
}

/** Why no socket can be opened here, and whether that is a refusal, as a sandbox's is; null where both kinds open. */
export async function socketProblem(): Promise<{ error: string; refused: boolean } | null> {
  // In Linux's abstract namespace, so no path is too long for it and no file is left.
  const path = `\0callboard-test-probe-${process.pid}-${Date.now()}`;
  const problems = [await listenError({ path }), await listenError({ port: 0, host: '127.0.0.1' })].filter((e) => e !== null);
  const refusal = (e: NodeJS.ErrnoException) => e.code === 'EPERM' || e.code === 'EACCES';
  // Any other failure goes first: beside one, a refusal may not be a sandbox's, and the run must say what else is wrong.
  const e = problems.find((p) => !refusal(p)) ?? problems[0];
  return e ? { error: e.message.replace(path, '').trim(), refused: refusal(e) } : null;
}
