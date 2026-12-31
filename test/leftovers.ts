// What test/leftovers.check.ts reports of a test directory a run left
// behind, and of a tmux server. Its own module, so a test can import it
// without the check's test.
import { closeSync, constants, existsSync, lstatSync, openSync, readdirSync, readSync, realpathSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { holdingTag, type Listener, onThisSocket, serverRunning, serverSocket, testServer, tmuxListeners } from './tmux-server.ts';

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

/**
 * The tmux servers a run left: those listening in its root, where a test
 * ran one in a socket directory of its own, and at each of its homes' tags,
 * the server or its socket file; and the tags its homes still claim, which
 * their cleanup lets go of. Each tag is looked at while the run holds it:
 * once its home let go, another run's home may have claimed it and run a
 * server under its name. A lane's run claims in a /tmp of its own, which is
 * not seen here, so a server at a tag counts only on this run's own socket
 * (onThisSocket). In the root any server counts, its process seen or not:
 * no other run has that path. A server that was just ended listens for a moment
 * more, so what is found is looked at again until it has gone. Only a look
 * begun ms after the first one ended says that it is left: a look at many
 * tags can itself take longer than ms. `looked` is for a test that ends a
 * server after the first look.
 */
export async function leftServers(root: string, tags: string[], ms: number, looked?: () => void): Promise<{ servers: string[]; claims: string[] }> {
  const named = (l: Listener) => `${l.path} (pid ${l.pid ?? 'unknown'})`;
  const under = `${realpathSync(root)}/`;
  const claims: string[] = [];
  /** What is left at a tag. */
  const at = (tag: string): string[] => {
    const left: string[] = [];
    holdingTag(tag, root, () => {
      const s = testServer(tag);
      // One whose socket file is gone answers no tmux command, but the kernel lists what it listens on.
      const lost = tmuxListeners((path) => path === serverSocket(s)).filter(onThisSocket);
      if (lost.length) left.push(...lost.map(named));
      else if (serverRunning(s) || existsSync(serverSocket(s))) left.push(s);
    });
    return left;
  };
  for (const t of tags) holdingTag(t, root, (home) => void (home && claims.push(`${t} (${home})`)));
  let until: number | null = null;
  for (let pending = tags; ; ) {
    const began = Date.now();
    const tagged = pending.map((t) => ({ t, left: at(t) })).filter((x) => x.left.length);
    const servers = [...tmuxListeners((path) => path.startsWith(under)).map(named), ...tagged.flatMap((x) => x.left)];
    looked?.();
    if (!servers.length || (until !== null && began >= until)) return { servers, claims };
    until ??= Date.now() + ms;
    pending = tagged.map((x) => x.t);
    await new Promise((r) => setTimeout(r, 50));
  }
}
