// Standard output and error that reach a pipe inside an agent's sandbox.
// Node's pipes to a child are socket pairs. Codex's Linux sandbox forbids
// getsockname(2), so a Node process there cannot tell what its fd 1 or 2 is
// (handle type UNKNOWN), and Node gives it a stream that drops every write:
// a sandboxed `callboard` whose output a pipe reads prints nothing. Importing
// this module first puts a stream that writes to the fd in each such place.
// Anywhere Node knows the fd (a terminal, a file, a pipe outside the
// sandbox), it changes nothing. A Node process Callboard starts and reads
// through a pipe loads it first through NODE_OPTIONS (withStdio).
import { fstatSync, writeSync } from 'node:fs';
import { Writable } from 'node:stream';

/** env with NODE_OPTIONS loading this module first, after whatever NODE_OPTIONS env has. */
export function withStdio(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const own = `--import=${import.meta.url}`;
  const prior = env['NODE_OPTIONS'] ?? '';
  if (prior.split(/\s+/).includes(own)) return env;
  return { ...env, NODE_OPTIONS: prior ? `${prior} ${own}` : own };
}

/** A stream that writes each chunk to fd at once, as Node's stream for a file does. */
function fdStream(fd: number): Writable {
  const w = new Writable({
    write(chunk: Buffer, _enc, cb) {
      try {
        for (let off = 0; off < chunk.length;) {
          try {
            off += writeSync(fd, chunk, off);
          } catch (e) {
            if ((e as NodeJS.ErrnoException).code !== 'EAGAIN') throw e;
          }
        }
        cb();
      } catch (e) {
        // A reader that went away drops the rest, as it does for a closed pipe.
        cb((e as NodeJS.ErrnoException).code === 'EPIPE' ? null : (e as Error));
      }
    },
  });
  return Object.assign(w, { fd, isTTY: false });
}

/** True when fd is a socket that Node gave its stream for an fd of unknown type: a plain Writable. */
function unknownSocket(stream: NodeJS.WriteStream, fd: number): boolean {
  if (Object.getPrototypeOf(stream) !== Writable.prototype) return false;
  try {
    return fstatSync(fd).isSocket();
  } catch {
    return false;
  }
}

for (const [name, fd] of [['stdout', 1], ['stderr', 2]] as const) {
  if (!unknownSocket(process[name], fd)) continue;
  const stream = fdStream(fd);
  Object.defineProperty(process, name, { configurable: true, enumerable: true, get: () => stream });
}
