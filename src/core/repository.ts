// The address that names a repository, read from its origin's URL: the pure
// rules. On github.com every form of a URL gives one address, whatever its
// case. On any other host, only what is certain to be the same is: the path
// keeps its case, a port other than the scheme's own is kept, and so is an
// SSH user other than git, whose paths may start at a home directory.
// normalizeRemote (src/derive.ts) folds more, for an initiative's scope and
// for publishing, which decide by it.

/** A remote's URL in parts. */
export interface Remote {
  scheme: 'ssh' | 'http' | 'https' | 'git';
  /** The SSH user, null when the URL names none; never an http credential, which is dropped here. */
  user: string | null;
  host: string;
  port: number | null;
  path: string;
  /** host:path, whose path starts at the user's home directory unless it is absolute. */
  scp: boolean;
}

/** What ssh makes of a host: an alias's real name, port, and user (ssh -G). */
export interface SshHost {
  host: string;
  port: number | null;
  user: string | null;
}

const PORTS = { ssh: 22, http: 80, https: 443, git: 9418 } as const;
const GITHUB = new Set(['github.com', 'www.github.com', 'ssh.github.com']);

/** A remote URL's parts, or null for a path on this machine or anything else that names no host. */
export function parseRemote(url: string): Remote | null {
  const u = url.trim();
  const full = /^(?:git\+)?(ssh|https?|git)(?:\+git)?:\/\/(?:([^@/]*)@)?([A-Za-z0-9][\w.-]*)(?::(\d+))?\/(.+)$/i.exec(u);
  if (full) {
    const scheme = full[1]!.toLowerCase() as Remote['scheme'];
    return { scheme, user: scheme === 'ssh' && full[2] ? full[2].split(':')[0]! : null, host: full[3]!.toLowerCase(), port: full[4] ? Number(full[4]) : null, path: full[5]!, scp: false };
  }
  if (u.includes('://')) return null;
  const scp = /^(?:([^@/:\s]+)@)?([A-Za-z0-9][\w.-]*):(.+)$/.exec(u);
  return scp ? { scheme: 'ssh', user: scp[1] ?? null, host: scp[2]!, port: null, path: scp[3]!, scp: true } : null;
}

/** Whether ssh must be asked what the host is: any SSH host but GitHub's own names, since a host's settings may name another host, port, or user. */
export const asksSsh = (r: Remote): boolean => r.scheme === 'ssh' && !GITHUB.has(r.host.toLowerCase());

/** The repository's address: github.com/<owner>/<name>, or [user@]host[:port]/<path>; null when the URL names no repository. */
export function addressOf(r: Remote, ssh: SshHost | null = null): string | null {
  const host = (ssh?.host ?? r.host).toLowerCase();
  const path = r.path.replace(/\/+$/, '').replace(/\.git$/, '');
  if (GITHUB.has(host)) {
    const m = /^\/*([^/]+\/[^/]+)$/.exec(path);
    return m ? `github.com/${m[1]}`.toLowerCase() : null;
  }
  const at = r.port ?? ssh?.port ?? null;
  const port = at === null || at === PORTS[r.scheme] ? '' : `:${at}`;
  const user = r.scheme === 'ssh' ? r.user ?? ssh?.user ?? null : null;
  const own = user !== null && user !== 'git';
  const rest = path.replace(/^\/+/, '');
  if (!rest) return null;
  // Another user's relative path is in their home, as ssh://user@host/~/path names it.
  return `${own ? `${user}@` : ''}${host}${port}/${own && r.scp && !/^[/~]/.test(path) ? '~/' : ''}${rest}`;
}

/** What ssh -G printed, as SshHost. */
export function parseSshHost(text: string): SshHost | null {
  const field = (k: string) => new RegExp(`^${k} (\\S+)$`, 'm').exec(text)?.[1] ?? null;
  const host = field('hostname');
  const port = field('port');
  return host ? { host, port: port ? Number(port) : null, user: field('user') } : null;
}
