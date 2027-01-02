// The child that opens a PR, edits one's title and body, or marks one ready for a pass
// (src/github.ts starts it): it reads what the write depends on, writes down
// what it read, checks it, and only then writes (src/publishing/guardedwrite.ts), in one
// process, so no pass interval falls between the check and the write however
// slow GitHub is.
// Usage: node src/publishing/ghwrite.ts <dir>
//   reads <dir>/spec.json (WriteSpec), writes <dir>/read.json (WriteRead),
//   and exits as gh did, with its output; or with STOPPED, having written
//   nothing.
import { guardedWrite } from './guardedwrite.ts';
import { spawnSync } from '../spawn.ts';

const r = guardedWrite(process.argv[2]!, (file, args) => {
  const p = spawnSync(file, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024 });
  const missing = (p.error as NodeJS.ErrnoException | undefined)?.code === 'ENOENT';
  return { ok: p.status === 0, out: p.stdout ?? '', err: missing ? `${file} is not installed or not on PATH` : p.stderr || p.error?.message || '' };
});
process.stdout.write(r.out);
process.stderr.write(r.err);
process.exitCode = r.status;
