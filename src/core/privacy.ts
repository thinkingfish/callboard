// Finds names the developer marked private (privacy.names) in what a branch
// would publish: its diff, its commit messages, its name, and files such as a
// PR body. Pure: callers read git and files and pass the text in. A place
// says where a name is without repeating it, so it can be shown to anyone.

export interface Hit {
  /** Where, without the name: "draft.md:3", "the message of commit abc1234", "the branch name". A name in a path is redacted. */
  place: string;
  name: string;
}

/** What stands in for a private name inside a path or label that is shown. */
export const REDACTED = '<private>';

/** Text as names are compared in: lower case, where a Greek sigma is the same letter at a word's end. Each character of it by itself folds to its own part of this. */
const fold = (s: string): string => s.toLowerCase().replaceAll('ς', 'σ');

/**
 * The text with every listed name, as namesIn finds it, replaced by
 * <private>: for paths and labels that are shown. Lower case may be longer
 * than the text, so what is found there is taken back to the characters it
 * came from. Names that overlap, one with itself too, are replaced together.
 */
export function redact(text: string, names: readonly string[]): string {
  const low = fold(text);
  const spans: [from: number, to: number][] = [];
  for (const n of names.map(fold)) {
    for (let i = n ? low.indexOf(n) : -1; i >= 0; i = low.indexOf(n, i + 1)) spans.push([i, i + n.length]);
  }
  if (!spans.length) return text;
  // Where the character behind each place of the folded text starts and ends in the text.
  const starts: number[] = [];
  const ends: number[] = [];
  let at = 0;
  for (const ch of text) {
    for (let i = fold(ch).length; i > 0; i--) {
      starts.push(at);
      ends.push(at + ch.length);
    }
    at += ch.length;
  }
  let out = '';
  let done = 0;
  let last = -1;
  for (const [a, b] of spans.sort((x, y) => x[0] - y[0] || y[1] - x[1])) {
    const [from, to] = [starts[a]!, ends[b - 1]!];
    if (from >= last) out += text.slice(done, from) + REDACTED;
    last = Math.max(last, to);
    done = last;
  }
  return out + text.slice(done);
}

/** Case-insensitive, anywhere in the text: a name inside a longer word still counts. */
export function namesIn(text: string, names: readonly string[]): string[] {
  const low = fold(text);
  return names.filter((n) => low.includes(fold(n)));
}

/** Each line of a text that holds a name, numbered from 1, as "<label>:<line>". */
export function scanText(label: string, text: string, names: readonly string[]): Hit[] {
  const hits: Hit[] = [];
  text.split('\n').forEach((line, i) => {
    for (const name of namesIn(line, names)) hits.push({ place: `${redact(label, names)}:${i + 1}`, name });
  });
  return hits;
}

/** The lines of one file that are each given as a place of a name; the rest are counted, since a binary file may hold it any number of times. */
const LINES_GIVEN = 20;

/**
 * Names in the added lines of a unified diff (git diff --no-color --unified=0
 * --text -M), numbered as in the new file. Removed lines are not published by the
 * branch, so they do not count. Paths are scanPaths's: a diff gives an empty
 * file's in no line of its own. Past LINES_GIVEN lines of a file for a name,
 * one more place says how many more there are.
 */
export function scanDiff(diff: string, names: readonly string[]): Hit[] {
  const hits: Hit[] = [];
  let file = '';
  let line = 0;
  // Past a file's first hunk header every line is its text: an added "++ x" reads +++ x there.
  let header = true;
  /** How many lines of this file hold each name. */
  const lines = new Map<string, number>();
  const endFile = () => {
    for (const [name, n] of lines) if (n > LINES_GIVEN) hits.push({ place: `${redact(file, names)}, ${n - LINES_GIVEN} more line${n === LINES_GIVEN + 1 ? '' : 's'}`, name });
    lines.clear();
  };
  for (const l of diff.split('\n')) {
    if (l.startsWith('diff --git ')) {
      endFile();
      file = '';
      header = true;
      continue;
    }
    if (header && l.startsWith('+++ ')) {
      file = l === '+++ /dev/null' ? '' : l.slice(4).replace(/^b\//, '');
      continue;
    }
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(l);
    if (hunk) {
      header = false;
      line = Number(hunk[1]);
      continue;
    }
    if (!file) continue;
    if (l.startsWith('+')) {
      // Text in UTF-16 has a NUL beside each ASCII letter.
      for (const name of namesIn(l.slice(1).replaceAll('\0', ''), names)) {
        const n = (lines.get(name) ?? 0) + 1;
        lines.set(name, n);
        if (n <= LINES_GIVEN) hits.push({ place: `${redact(file, names)}:${line}`, name });
      }
      line++;
    } else if (l.startsWith(' ')) {
      line++;
    }
  }
  endFile();
  return hits;
}

/**
 * Whether a place that counts a file's further lines (scanDiff) says no more
 * than these hits did: an earlier Callboard gave each line by itself.
 */
export function countedIn(h: Hit, before: readonly Hit[]): boolean {
  const m = /^(.*), (\d+) more lines?( in commit [0-9a-f]+)$/s.exec(h.place);
  if (!m) return false;
  const [, file, more, commit] = m;
  const lines = before.filter((b) => b.name === h.name && b.place.startsWith(`${file}:`) && b.place.endsWith(commit!) && /^\d+$/.test(b.place.slice(file!.length + 1, -commit!.length)));
  return lines.length >= LINES_GIVEN + Number(more);
}

/** Names in the paths a commit changes, adds, or renames to, from git's --name-only -z. */
export function scanPaths(paths: string, names: readonly string[]): Hit[] {
  return paths.split('\0').flatMap((path) => namesIn(path, names).map((name) => ({ place: `the path ${redact(path, names)}`, name })));
}

/**
 * The records of git log -z with a format of `width` fields, the commit's ID
 * first, each two parted by %x00: no field can hold a NUL, and may hold any
 * other character. Null when what git gave is not `commits` whole records,
 * which must never pass for nothing found.
 */
export function logRecords(log: string, width: number, commits: number): string[][] | null {
  const fields = log.split('\0');
  if (fields.pop() !== '' || fields.length !== commits * width) return null;
  const records = Array.from({ length: commits }, (_, i) => fields.slice(i * width, (i + 1) * width));
  return records.every((r) => /^[0-9a-f]{40,64}$/.test(r[0]!)) ? records : null;
}

/** Commit messages, as logRecords gives them for %H%x00%B. */
export function scanMessages(records: readonly (readonly string[])[], names: readonly string[]): Hit[] {
  return records.flatMap(([sha, body]) => namesIn(body!, names).map((name) => ({ place: `the message of commit ${sha!.slice(0, 7)}`, name })));
}

/** Who made each commit, as logRecords gives it for %H%x00%an%x00%ae%x00%cn%x00%ce: a push publishes their names and addresses too. */
export function scanPeople(records: readonly (readonly string[])[], names: readonly string[]): Hit[] {
  return records.flatMap(([sha, an, ae, cn, ce]) => ([['author', `${an}\n${ae}`], ['committer', `${cn}\n${ce}`]] as const)
    .flatMap(([who, text]) => namesIn(text, names).map((name) => ({ place: `the ${who} of commit ${sha!.slice(0, 7)}`, name }))));
}

/** Whether any of these places is a commit's author or committer: the git identity it was made with, which no change to its files or message removes. */
export const inIdentity = (places: readonly string[]): boolean => places.some((p) => /^the (author|committer) of commit [0-9a-f]+$/.test(p));

/** One line per place, each place once, in the order found. */
export function placesOf(hits: readonly Hit[]): string[] {
  return [...new Set(hits.map((h) => h.place))];
}

/** "a, b, and 3 more places": for one-line texts. */
export function placesSummary(hits: readonly Hit[], max = 3): string {
  const places = placesOf(hits);
  const shown = places.slice(0, max);
  const more = places.length - shown.length;
  return more > 0 ? `${shown.join(', ')}, and ${more} more place${more === 1 ? '' : 's'}` : shown.join(', ');
}
