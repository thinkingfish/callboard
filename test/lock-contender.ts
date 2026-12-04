// A process that takes and lets go of the tick lock over and over, for
// test/ticklock.test.ts: while it holds the lock it creates a marker file
// exclusively, and records a violation if another holder's marker is there.
// With "abandon", it leaves an exited process's pid on file each time it lets
// go, as a holder that died would, so the next take must clear it.
// Usage: node test/lock-contender.ts <rounds> <marker> <violations> <taken> [abandon]
import { appendFileSync, closeSync, openSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { TICK_LOCK, acquire } from '../src/ticklock.ts';
import { callboardHome } from '../src/paths.ts';

const [rounds, marker, violations, taken, abandon] = process.argv.slice(2) as [string, string, string, string, string?];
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
  if (abandon) writeFileSync(join(callboardHome(), TICK_LOCK), '999999999');
  lock.release();
}
appendFileSync(taken, `${got}\n`);
