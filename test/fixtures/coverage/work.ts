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
import { existsSync } from 'node:fs';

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
    if (!existsSync(process.argv[3]!)) return;
    process.stdout.write('working\n');
    for (;;) used();
  }, 50);
}
if (mode === 'after') {
  process.stdout.write('ready\n');
  const step = process.argv[4];
  let stepped = false;
  const look = () => {
    if (existsSync(process.argv[3]!)) return void late();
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
    if (!existsSync(process.argv[3]!)) return;
    clearInterval(look);
    process.stdout.write('working\n');
    while (!existsSync(process.argv[4]!)) used();
    late();
    // A timer due in the next turn, after the write this work schedules (an immediate).
    setTimeout(() => process.stdout.write('done\n'), 0);
  }, 50);
}
export { unused };
