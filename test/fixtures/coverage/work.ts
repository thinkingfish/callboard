// A process for test/coverage.test.ts: it runs used() and never unused(),
// then exits; with "hang" it waits to be signalled, and says it is ready
// once the coverage preload has written at least once (it writes every
// quarter second).
function used(): number {
  return 1;
}
function unused(): number {
  return 2;
}
used();
if (process.argv[2] === 'hang') {
  setInterval(() => {}, 1000);
  setTimeout(() => process.stdout.write('ready\n'), 600);
}
export { unused };
