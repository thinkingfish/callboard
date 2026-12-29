// A process that holds the tick lock and dies, or holds only the kernel lock
// behind it, for test/ticklock.test.ts.
// Usage: node test/lock-holder.ts crash <marker> <violations>
//   takes the tick lock (trying until it has it), records a violation if a
//   contender's marker is there, and kills itself with SIGKILL, holding it.
// Usage: node test/lock-holder.ts kernel
//   takes the kernel lock alone, as a holder does before writing its pid,
//   says "ready", and keeps it until it is killed.
// Usage: node test/lock-holder.ts hold <lock> <what> [<step> <about>]
//   takes the lock for what, as any command does, reports the step if one is given, says "ready", and keeps
//   it until it is killed.
// Usage: node test/lock-holder.ts db <path>
//   holds Callboard's database at path as a connection does while it
//   checkpoints at its close: the file's exclusive lock, which keeps any
//   other connection from even reading it. Says "ready", and keeps it until
//   it is killed.
import { appendFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { TICK_LOCK, acquire, progress } from '../src/ticklock.ts';
import { callboardHome } from '../src/paths.ts';

/** Keeps the process, and the connection its lock lives in, until it is killed: a connection nothing refers to is closed when it is collected, and its lock goes with it. */
const keep = (db: DatabaseSync) => setInterval(() => db.isOpen, 60_000);

const [mode, marker, violations, step, about] = process.argv.slice(2) as [string, string, string, string?, string?];
if (mode === 'crash') {
  while ('heldBy' in acquire(TICK_LOCK, 'a crasher'));
  if (existsSync(marker)) appendFileSync(violations, `${process.pid} (a crasher) found a contender's marker\n`);
  process.kill(process.pid, 'SIGKILL');
} else if (mode === 'hold') {
  if ('heldBy' in acquire(marker, violations)) process.exit(3);
  if (step) progress(step, about);
  process.stdout.write('ready\n');
  setInterval(() => {}, 60_000);
} else if (mode === 'db') {
  const db = new DatabaseSync(marker, { timeout: 0 });
  db.exec('PRAGMA locking_mode = EXCLUSIVE');
  db.exec('BEGIN EXCLUSIVE');
  db.exec("INSERT OR REPLACE INTO settings (key, value) VALUES ('lock-holder', 'held')");
  process.stdout.write('ready\n');
  keep(db);
} else if (mode === 'kernel') {
  const db = new DatabaseSync(join(callboardHome(), `${TICK_LOCK}.db`), { timeout: 0 });
  db.exec('BEGIN EXCLUSIVE');
  process.stdout.write('ready\n');
  keep(db);
}
