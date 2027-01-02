// The rules for a write to GitHub whose answer was lost: what the PR's text
// says of an edit, and whether a PR is the one Callboard opened. Pure: the
// child that writes (src/publishing/ghwrite.ts) and the pass that settles it
// (src/publishing/publish.ts) both read them.

/** A PR body as GitHub may return it: line ends and trailing white space do not count as an edit. */
export function sameBody(a: string, b: string): boolean {
  const norm = (s: string) => s.replace(/\r\n?/g, '\n').trimEnd();
  return norm(a) === norm(b);
}

/** A PR's title and body. */
export interface PrText {
  title: string;
  body: string;
}

/**
 * What a draft PR opened before the developer approved its text says: nothing
 * of the task, its brief, or the text proposed, only the branch, whose name
 * the push publishes in any case.
 */
export function draftText(branch: string): PrText {
  return {
    title: `Draft: ${branch}`,
    body: 'Callboard opened this draft when the review of its commits converged, so that CI can run. ' +
      'The title and description are placeholders until the maintainer approves them. Please do not merge it yet.',
  };
}

/** A PR title as GitHub may return it. */
export const sameTitle = (a: string, b: string) => a.trim() === b.trim();

/** Whether both the title and the body are among the texts given, each on its own: an edit may have arrived in part. */
export function textAmong(now: PrText, known: readonly PrText[]): boolean {
  return known.some((k) => sameTitle(k.title, now.title)) && known.some((k) => sameBody(k.body, now.body));
}

/**
 * What the PR's text says of an edit whose answer was lost: `done`, it
 * carries the approved text; `missing`, some of it is still the earlier
 * text, so the edit did not arrive whole; `changed`, some of it is neither,
 * so someone edited the PR meanwhile. With no earlier text on record, only
 * the approved text is known.
 */
export function editOutcome(now: PrText, approved: PrText, earlier: PrText | null): 'done' | 'missing' | 'changed' {
  if (textAmong(now, [approved])) return 'done';
  return earlier && textAmong(now, [approved, earlier]) ? 'missing' : 'changed';
}

/** A PR as gh pr list gives it, in the fields its owner is told by (LISTED_FIELDS). */
export interface ListedPr extends PrText {
  number: number;
  url: string;
  headRefOid: string;
  isDraft?: boolean;
  author: { login?: string } | null;
  headRepository: { name?: string } | null;
  headRepositoryOwner: { login?: string } | null;
}

export const LISTED_FIELDS = 'number,url,title,body,headRefOid,isDraft,author,headRepository,headRepositoryOwner';

/** Whether a PR is the one a create of Callboard's asked for: the same repository, commit, account, title, and body. */
export function ownPr(p: ListedPr, o: { slug: string; commit: string; login: string | null } & PrText): boolean {
  const repo = `${p.headRepositoryOwner?.login ?? ''}/${p.headRepository?.name ?? ''}`.toLowerCase();
  return repo === o.slug.toLowerCase() && p.headRefOid === o.commit && !!o.login && p.author?.login === o.login && textAmong(p, [o]);
}

/**
 * The newest PR number found before the first attempt to open the PR: a PR
 * any attempt opened is above it. after is what an earlier attempt kept, and
 * stands; else what this one read. Null when none came that far, so none
 * wrote anything.
 */
export const newestBefore = (after: number | null, read: WriteRead | null): number | null => after ?? read?.newest ?? null;

/** The PRs opened since the first attempt, of those from the branch into the base. */
export const openedSince = (listed: readonly ListedPr[], newest: number): ListedPr[] => listed.filter((p) => p.number > newest);

/**
 * The PR that an open whose answer was lost, or an attempt before it, made,
 * among those opened since; null when none is, or when more than one was
 * opened, since Callboard cannot tell then. draft: it carries the placeholder
 * text, from an attempt before the approval (drafted: there was one), so the
 * approved text is still to go on it. earlier: the texts approved for the task
 * before this one, any of which an attempt then may have opened it with; the
 * one it has is given back as text.
 */
export function lostOpen<T extends PrText>(since: readonly ListedPr[], o: { slug: string; branch: string; commit: string; login: string | null; step: 'draft' | 'open'; drafted: boolean; earlier: readonly T[] } & PrText): { pr: ListedPr; draft: boolean; text?: T } | null {
  const [pr, ...others] = since;
  if (!pr || others.length) return null;
  const { slug, commit, login, title, body } = o;
  if (ownPr(pr, { slug, commit, login, title, body })) return { pr, draft: o.step === 'draft' };
  // The latest first: the same text may have been approved twice.
  const text = o.earlier.findLast((t) => ownPr(pr, { slug, commit, login, title: t.title, body: t.body }));
  if (text) return { pr, draft: false, text };
  return o.drafted && ownPr(pr, { slug, commit, login, ...draftText(o.branch) }) ? { pr, draft: true } : null;
}

/** The arguments that list the PRs from a branch into a base, in every state, the newest first. */
export function listArgs(slug: string, branch: string, base: string, fields: string): string[] {
  return ['pr', 'list', '--repo', slug, '--head', branch, '--base', base, '--state', 'all', '--limit', '100', '--json', fields];
}

/** What the child of a guarded write is asked to do (its spec.json). */
export type WriteSpec =
  | { kind: 'open'; push: string[]; head: string[]; list: string[]; commit: string; after: number | null; create: string[] }
  | { kind: 'body'; view: string[]; allow: PrText[] | null; edit: string[] }
  /** draft: only a PR that is one may go there. */
  | { kind: 'base'; view: string[]; to: string; from: string[]; draft: boolean; edit: string[] }
  | { kind: 'ready'; view: string[]; commit: string; text: PrText; ready: string[] };

/** What the child read before its write, and why it stopped short of it, if it did (its read.json). */
export interface WriteRead {
  /** The branch's head on GitHub; null when it has no such branch. */
  head?: string | null;
  /** The highest number of a PR from the branch into the base, in any state; 0 for none. */
  newest?: number;
  text?: PrText;
  /** The branch the PR merged into. */
  base?: string;
  /** On a failed open's record only: the PR it opened, while another was recorded for the task. */
  opened?: string;
  /** On a failed attempt's record only: GitHub could not be reached, on how many tries in a row, and since when. */
  unreachable?: { tries: number; since: string };
  /** On a failed attempt's record only: what GitHub has, which is read first, could not be read, so nothing was sent. */
  unread?: true;
  /** The step that kept it from writing, and gh's or git's error there. */
  stop?: { at: 'push' | 'head' | 'moved' | 'list' | 'newer' | 'view' | 'changed' | 'closed' | 'ready' | 'not a draft'; error: string };
}

/**
 * What gh, git, ssh, and Callboard's own time limits say when GitHub was not
 * reached, or the connection broke off before its answer came, or a gateway
 * answered in its place: never what GitHub itself answered. Of a write that broke off, GitHub may have done it,
 * so whatever tries again reads what GitHub has first. The wordings are those
 * in gh 2.98 (Go's net/http), curl 8, git 2.53, and OpenSSH.
 */
const UNREACHABLE = [
  /\berror connecting to /i, /\bdial (tcp|udp)\b/i, /\bi\/o timeout\b/i, /\bTLS handshake timeout\b/i, /\bcould not resolve (host|proxy)/i, /\bno such host\b/i,
  /\btemporary failure in name resolution\b/i, /\b(connection|operation|resolving) timed out\b/i, /\bconnection (refused|reset)\b/i, /\bnetwork is (unreachable|down)\b/i,
  /\bno route to host\b/i, /\bfailed to connect to\b/i, /\bcouldn't connect to server\b/i, /\bClient\.Timeout exceeded\b/, /\bdid not answer in \d+ seconds\b/,
  // Broken off: gh.
  /\bunexpected EOF$/i, /": EOF$/, /\bbroken pipe\b/i, /\bhttp2: (server sent GOAWAY|client connection |timeout awaiting)/, /\btimeout awaiting response headers\b/, /\bserver closed idle connection\b/,
  /\btransport connection broken\b/, /\buse of closed network connection\b/, /\bstream error: stream ID \d+/,
  // git, through curl.
  /\bin the HTTP\/?2 framing layer\b/i, /\bHTTP\/2 stream \d+ was not closed cleanly\b/, /\bEmpty reply from server\b/, /\bSSL_ERROR_SYSCALL\b/, /\bconnection timeout\b/i, /\bconnection was non-properly terminated\b/,
  /\bFailure when receiving data from the peer\b/, /\btransfer closed with\b/,
  // Answered on the way there, and not by GitHub: 408, the request took too long to arrive, as on a slow upload; 499, it was closed before its answer came; or a gateway's own error; with no message of GitHub's.
  // gh's GraphQL writes print the body; its other calls the status line in place of a message, or nothing; git no body.
  /\bnon-200 OK status code: (408|499|50[234])\b[^"]*body: "(?!.*\\"message\\"\s*:)/, /\bHTTP (408|499|50[234])(: \1\b[^()]*)? \(https?:/, /^gh: HTTP (408|499|50[234])$/, /\breturned error: (408|499|50[234])\b/,
  // ssh.
  /\bconnection (to \S+ )?closed by\b/i, /\bTimeout, server \S+ not responding\b/,
];

/** What git says when the other end stopped answering, which it also says after GitHub refused: it counts only where nothing else says that GitHub answered. */
const HUNG_UP = /\bthe remote end hung up unexpectedly\b/i;
/** GitHub's own words in what git prints: an HTTP status, or a line it sent. */
const ANSWERED = /\bHTTP [45]\d\d\b|\breturned error: \d|\bPermission denied\b|(^|\s)(remote|ERROR): /;

/** The line of a command's error that says GitHub could not be reached or broke off, or null: a refusal by GitHub is not one. */
export function unreachable(error: string): string | null {
  const lines = error.split('\n').map((l) => l.trim()).filter((l) => !l.startsWith('remote: '));
  return lines.find((l) => UNREACHABLE.some((x) => x.test(l))) ?? (ANSWERED.test(error) ? null : lines.find((l) => HUNG_UP.test(l)) ?? null);
}

/** The child's exit status when it wrote nothing (read.json says why). */
export const STOPPED = 90;
