// What test/leftovers.check.ts reports of a test directory a run left
// behind. Its own module, so a test can import it without the check's test.
import { closeSync, constants, lstatSync, openSync, readdirSync, readSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';

/** The most a spool entry's text the check shows: one is a few hundred bytes. */
const ENTRY_BYTES = 2048;

/**
 * The first 40 paths under a left directory, by name, with a spool entry's
 * text beside its name: it names the event, launch, and harness that wrote
 * it. A link, the left entry itself included, is listed by its name and
 * never followed, so nothing outside the directory is listed or read.
 */
export function leftIn(dir: string, max = 40): string[] {
  // The left entry itself may be a link: it is reported as one, and not walked.
  try {
    const st = lstatSync(dir);
    if (st.isSymbolicLink()) return ['(a link, not followed)'];
    if (!st.isDirectory()) return [];
  } catch {
    return [];
  }
  const out: string[] = [];
  const walk = (rel: string) => {
    let names: string[];
    try {
      names = readdirSync(join(dir, rel)).sort();
    } catch {
      return;
    }
    for (const n of names) {
      if (out.length >= max) return;
      const p = rel ? `${rel}/${n}` : n;
      let st;
      try {
        st = lstatSync(join(dir, p));
      } catch {
        continue;
      }
      if (st.isDirectory()) {
        out.push(p);
        walk(p);
      } else if (st.isFile() && basename(dirname(p)) === 'spool' && n.endsWith('.json')) {
        out.push(`${p} ${JSON.stringify(entryText(join(dir, p)))}`);
      } else {
        out.push(p);
      }
    }
  };
  walk('');
  return out;
}

/** Up to ENTRY_BYTES of a file, opened without following a link. */
function entryText(path: string): string {
  let fd: number;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  } catch {
    return '';
  }
  try {
    const buf = Buffer.alloc(ENTRY_BYTES);
    const n = readSync(fd, buf, 0, ENTRY_BYTES, 0);
    return buf.subarray(0, n).toString('utf8');
  } finally {
    closeSync(fd);
  }
}
