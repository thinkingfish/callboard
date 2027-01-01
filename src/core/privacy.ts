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

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** The text with every listed name, in any case, replaced by <private>: for paths and labels that are shown. */
export function redact(text: string, names: readonly string[]): string {
  let out = text;
  for (const n of [...names].sort((a, b) => b.length - a.length)) out = out.replace(new RegExp(escapeRe(n), 'gi'), REDACTED);
  return out;
}

/** Case-insensitive, anywhere in the text: a name inside a longer word still counts. */
export function namesIn(text: string, names: readonly string[]): string[] {
  const low = text.toLowerCase();
  return names.filter((n) => low.includes(n.toLowerCase()));
}

/** Each line of a text that holds a name, numbered from 1, as "<label>:<line>". */
export function scanText(label: string, text: string, names: readonly string[]): Hit[] {
  const hits: Hit[] = [];
  text.split('\n').forEach((line, i) => {
    for (const name of namesIn(line, names)) hits.push({ place: `${redact(label, names)}:${i + 1}`, name });
  });
  return hits;
}

/**
 * Names in a unified diff (git diff --no-color --unified=0 -M): in an added
 * line, numbered as in the new file, or in a path the diff adds or renames
 * to. Removed lines are not published by the branch, so they do not count.
 */
export function scanDiff(diff: string, names: readonly string[]): Hit[] {
  const hits: Hit[] = [];
  let file = '';
  let line = 0;
  for (const l of diff.split('\n')) {
    if (l.startsWith('diff --git ')) {
      file = '';
      continue;
    }
    if (l.startsWith('+++ ')) {
      file = l === '+++ /dev/null' ? '' : l.slice(4).replace(/^b\//, '');
      for (const name of namesIn(file, names)) hits.push({ place: `the path ${redact(file, names)}`, name });
      continue;
    }
    if (l.startsWith('rename to ')) {
      const to = l.slice('rename to '.length);
      for (const name of namesIn(to, names)) hits.push({ place: `the path ${redact(to, names)}`, name });
      continue;
    }
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(l);
    if (hunk) {
      line = Number(hunk[1]);
      continue;
    }
    if (!file) continue;
    if (l.startsWith('+')) {
      for (const name of namesIn(l.slice(1), names)) hits.push({ place: `${redact(file, names)}:${line}`, name });
      line++;
    } else if (l.startsWith(' ')) {
      line++;
    }
  }
  return hits;
}

/** Commit messages from git log --format=%H%x00%B%x01. */
export function scanMessages(log: string, names: readonly string[]): Hit[] {
  const hits: Hit[] = [];
  for (const entry of log.split('\x01')) {
    const [sha, body] = entry.replace(/^\n/, '').split('\x00');
    if (!sha || body === undefined) continue;
    for (const name of namesIn(body, names)) hits.push({ place: `the message of commit ${sha.slice(0, 7)}`, name });
  }
  return hits;
}

/** Who made each commit, from git log --format=%H%x00%an%x00%ae%x00%cn%x00%ce%x01: a push publishes their names and addresses too. */
export function scanPeople(log: string, names: readonly string[]): Hit[] {
  const hits: Hit[] = [];
  for (const entry of log.split('\x01')) {
    const [sha, an, ae, cn, ce] = entry.replace(/^\n/, '').split('\x00');
    if (!sha || ce === undefined) continue;
    for (const [who, text] of [['author', `${an}\n${ae}`], ['committer', `${cn}\n${ce}`]] as const) {
      for (const name of namesIn(text, names)) hits.push({ place: `the ${who} of commit ${sha.slice(0, 7)}`, name });
    }
  }
  return hits;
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
