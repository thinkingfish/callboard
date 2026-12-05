// Standard output and error that reach a pipe inside an agent's sandbox.
// Node's pipes to a child are socket pairs. Codex's Linux sandbox forbids
// getsockname(2), so a Node process there cannot tell what its fd 1 or 2 is
// (handle type UNKNOWN), and Node gives it a stream that drops every write.
// Loaded first, this puts a stream that writes to the fd in each such place.
// Anywhere Node knows the fd (a terminal, a file, a pipe outside the
// sandbox), it changes nothing.
//
// Plain CommonJS, so any Node process can load it with --require, whatever
// its version or flags: src/stdio.ts loads it into Callboard's own process,
// and adds it to NODE_OPTIONS for the Node processes Callboard and the test
// runner start, where they need it.
'use strict';
const { fstatSync, writeSync } = require('node:fs');
const { Writable } = require('node:stream');

/** A stream that writes each chunk to fd at once, as Node's stream for a file does. */
function fdStream(fd) {
  const w = new Writable({
    write(chunk, _enc, cb) {
      try {
        for (let off = 0; off < chunk.length;) {
          try {
            off += writeSync(fd, chunk, off);
          } catch (e) {
            if (e.code !== 'EAGAIN') throw e;
          }
        }
        cb();
      } catch (e) {
        // A reader that went away drops the rest, as it does for a closed pipe.
        cb(e.code === 'EPIPE' ? null : e);
      }
    },
  });
  return Object.assign(w, { fd, isTTY: false, callboardStdio: true });
}

/** True when fd is a socket that Node gave its stream for an fd of unknown type: a plain Writable. */
function unknownSocket(stream, fd) {
  if (Object.getPrototypeOf(stream) !== Writable.prototype || stream.callboardStdio) return false;
  try {
    return fstatSync(fd).isSocket();
  } catch {
    return false;
  }
}

for (const [name, fd] of [['stdout', 1], ['stderr', 2]]) {
  if (!unknownSocket(process[name], fd)) continue;
  const stream = fdStream(fd);
  Object.defineProperty(process, name, { configurable: true, enumerable: true, get: () => stream });
}
