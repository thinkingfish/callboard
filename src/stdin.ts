// Reading answers from stdin one line at a time, for a command that asks
// before it acts (close --all). Works for a terminal and for a pipe.
import { readSync } from 'node:fs';
import { StringDecoder } from 'node:string_decoder';

/** Blocking line reader on fd 0; works for a terminal and for a pipe. */
export function stdinLines(): () => string | null {
  const dec = new StringDecoder('utf8');
  const chunk = Buffer.alloc(4096);
  let buf = '';
  let eof = false;
  return () => {
    for (;;) {
      const i = buf.indexOf('\n');
      if (i >= 0) {
        const line = buf.slice(0, i);
        buf = buf.slice(i + 1);
        return line.replace(/\r$/, '');
      }
      if (eof) {
        const rest = buf;
        buf = '';
        return rest ? rest : null;
      }
      let n: number;
      try {
        n = readSync(0, chunk, 0, chunk.length, null);
      } catch (e) {
        const code = (e as NodeJS.ErrnoException).code;
        if (code === 'EAGAIN') {
          Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
          continue;
        }
        if (code === 'EOF') n = 0;
        else throw e;
      }
      if (n === 0) {
        eof = true;
        buf += dec.end();
      } else {
        buf += dec.write(chunk.subarray(0, n));
      }
    }
  };
}

