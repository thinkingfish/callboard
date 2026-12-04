// A process for test/coverage.test.ts: it runs used() and never unused(),
// then exits, or with "hang" says it is ready and waits to be signalled.
function used(): number {
  return 1;
}
function unused(): number {
  return 2;
}
used();
if (process.argv[2] === 'hang') {
  setInterval(() => {}, 1000);
  process.stdout.write('ready\n');
}
export { unused };
