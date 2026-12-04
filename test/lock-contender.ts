// A process that takes and lets go of the tick lock over and over, for
// test/ticklock.test.ts: while it holds the lock it creates a marker file
// exclusively, and records a violation if another holder's marker is there.
// Usage: node test/lock-contender.ts <rounds> <marker> <violations> <taken>
import { appendFileSync, closeSync, openSync, rmSync } from 'node:fs';
import { TICK_LOCK, acquire } from '../src/ticklock.ts';

const [rounds, marker, violations, taken] = process.argv.slice(2) as [string, string, string, string];
let got = 0;
for (let i = 0; i < Number(rounds); i++) {
  const lock = acquire(TICK_LOCK, 'a contender');
  if ('heldBy' in lock) continue;
  got++;
  let mine = false;
  try {
    closeSync(openSync(marker, 'wx'));
    mine = true;
  } catch {
    appendFileSync(violations, `${process.pid} found another holder's marker\n`);
  }
  if (mine) rmSync(marker);
  lock.release();
}
appendFileSync(taken, `${got}\n`);
