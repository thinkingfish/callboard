// Output that reaches a pipe inside an agent's sandbox: src/stdio.cjs gives
// a Node process there the standard output and error Node cannot give it
// (see that file). Importing this module loads it into this process; a Node
// process this one starts and reads through a pipe gets it through
// NODE_OPTIONS (withStdio), only where a Node child would drop its output.
import './stdio.cjs';
import { fileURLToPath } from 'node:url';
import { spawnSync } from './spawn.ts';

/** The preload's path, for --require. */
export const STDIO_PRELOAD = fileURLToPath(new URL('./stdio.cjs', import.meta.url));

/** The option withStdio adds to NODE_OPTIONS, exactly: test/file-times.ts knows it as no test option. */
export const STDIO_OPTION = `--require=${JSON.stringify(STDIO_PRELOAD)}`;

// The child asks whether Node gave it its dropping stream for a socket: a plain Writable that src/stdio.cjs did not put there.
const PROBE = `const s = process.stdout, { Writable } = require('node:stream');
process.exit(require('node:fs').fstatSync(1).isSocket() && Object.getPrototypeOf(s) === Writable.prototype && !s.callboardStdio ? 3 : 0);`;

let drops: boolean | null = null;

/**
 * Whether a Node process this one starts drops what it writes to a pipe, as
 * one does inside Codex's sandbox. Asked once per process, of a child that
 * loads nothing first.
 */
export function pipesDropOutput(): boolean {
  if (drops === null) {
    const env = { ...process.env };
    delete env['NODE_OPTIONS'];
    drops = spawnSync(process.execPath, ['-e', PROBE], { env, stdio: ['ignore', 'pipe', 'ignore'], timeout: 30_000 }).status === 3;
  }
  return drops;
}

/**
 * env with NODE_OPTIONS loading src/stdio.cjs first, after whatever it has,
 * where it is needed: by default, only where a Node child drops its output
 * to a pipe. Elsewhere env is returned as it is.
 */
export function withStdio(env: NodeJS.ProcessEnv, needed: boolean = pipesDropOutput()): NodeJS.ProcessEnv {
  if (!needed) return env;
  const own = STDIO_OPTION;
  const prior = env['NODE_OPTIONS'] ?? '';
  if (prior.includes(own)) return env;
  return { ...env, NODE_OPTIONS: prior ? `${prior} ${own}` : own };
}
