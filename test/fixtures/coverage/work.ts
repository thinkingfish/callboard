// A process for test/coverage.test.ts: it runs used() and never unused(),
// then exits. With "idle" it says it is ready from a timer, then waits, idle,
// to be signalled; with "busy" it says it is ready from a timer and stays in
// that callback, working, until a signal ends it; with "late <file>" it says
// it is ready, looks for the file every 50 ms, and once it is there says so
// and works until a signal ends it; with "after <file> [<step>]" it says it
// is ready, looks for the file every 50 ms, saying "tick" each time it looks
// and does not find it, and once it is there runs late() and has nothing
// left to do, so it exits by itself (the first time it finds step there, it
// runs onStep() and says "stepped" before that tick); with "hold <gate> <go>" it says it is
// ready, looks for the gate every 50 ms, and once it is there says
// "working" and works until go exists, then runs late(), says "done" from
// the next turn of the event loop, and waits, idle, to be signalled.
//
// Whatever file it waits for, it exits with status 3 once that file's
// directory is gone: its test's temp directory was removed, so nobody will
// make the file, and a fixture left waiting would hold its test file's
// process open forever (seen 2026-12-08).
import { existsSync } from 'node:fs';
import { dirname } from 'node:path';

function used(): number {
  return 1;
}
function unused(): number {
  return 2;
}
function late(): number {
  return 3;
}
function onStep(): number {
  return 4;
}
used();
const mode = process.argv[2];
/** Whether the file is there; exits, status 3, once its directory is gone. */
function there(file: string): boolean {
  if (existsSync(file)) return true;
  if (!existsSync(dirname(file))) process.exit(3);
  return false;
}
if (mode === 'idle' || mode === 'busy') {
  // Keeps the process alive without a callback in the test's time.
  setInterval(() => {}, 1e9);
  setTimeout(() => {
    process.stdout.write('ready\n');
    if (mode === 'busy') for (;;) used();
  }, 50);
}
if (mode === 'late') {
  process.stdout.write('ready\n');
  setInterval(() => {
    if (!there(process.argv[3]!)) return;
    process.stdout.write('working\n');
    for (;;) used();
  }, 50);
}
if (mode === 'after') {
  process.stdout.write('ready\n');
  const step = process.argv[4];
  let stepped = false;
  const look = () => {
    if (there(process.argv[3]!)) return void late();
    if (step && !stepped && existsSync(step)) {
      stepped = true;
      onStep();
      process.stdout.write('stepped\n');
    }
    process.stdout.write('tick\n');
    setTimeout(look, 50);
  };
  setTimeout(look, 50);
}
if (mode === 'hold') {
  setInterval(() => {}, 1e9);
  process.stdout.write('ready\n');
  const look = setInterval(() => {
    if (!there(process.argv[3]!)) return;
    clearInterval(look);
    process.stdout.write('working\n');
    while (!there(process.argv[4]!)) used();
    late();
    // A timer due in the next turn, after the write this work schedules (an immediate).
    setTimeout(() => process.stdout.write('done\n'), 0);
  }, 50);
}
export { unused };
