// A process for test/coverage.test.ts: it runs used() and never unused(),
// then exits. With "idle" it says it is ready from a timer, then waits, idle,
// to be signalled; with "busy" it says it is ready from a timer and stays in
// that callback, working, until a signal ends it.
function used(): number {
  return 1;
}
function unused(): number {
  return 2;
}
used();
const mode = process.argv[2];
if (mode === 'idle' || mode === 'busy') {
  // Keeps the process alive without a callback in the test's time.
  setInterval(() => {}, 1e9);
  setTimeout(() => {
    process.stdout.write('ready\n');
    if (mode === 'busy') for (;;) used();
  }, 50);
}
export { unused };
