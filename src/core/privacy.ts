// Finds names the developer marked private (privacy.names) in what a branch
// would publish: its diff, its commit messages, its name, and files such as a
// PR body. Pure: callers read git and files and pass the text in. A place
// says where a name is without repeating it, so it can be shown to anyone.

export interface Hit {
  /** Where, without the name: "draft.md:3", "the message of commit abc1234", "the branch name". */
  place: string;
  name: string;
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
    for (const name of namesIn(line, names)) hits.push({ place: `${label}:${i + 1}`, name });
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
      for (const name of namesIn(file, names)) hits.push({ place: `the path ${file}`, name });
      continue;
    }
    if (l.startsWith('rename to ')) {
      const to = l.slice('rename to '.length);
      for (const name of namesIn(to, names)) hits.push({ place: `the path ${to}`, name });
      continue;
    }
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(l);
    if (hunk) {
      line = Number(hunk[1]);
      continue;
    }
    if (!file) continue;
    if (l.startsWith('+')) {
      for (const name of namesIn(l.slice(1), names)) hits.push({ place: `${file}:${line}`, name });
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
