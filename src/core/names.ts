// A task's short name: two to four words, such as "lanes" or "advisor
// console", shown beside its ID wherever the developer sees the task. The
// name is set with task add --name or task name; a task without one shows the
// first few words of its title (the one-sentence tagline), and a task without
// a title shows its branch, so a task is never shown with nothing beside its ID.

/** The longest name task add --name and task name take, in characters. */
export const NAME_MAX = 32;

/** How many of the title's words a task without a name shows. */
const FALLBACK_WORDS = 4;

/** What a name is made of: the text on one line, its runs of spaces made one. */
export function nameText(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

/** Why the name cannot be a task's name, or null when it can. */
export function nameProblem(text: string): string | null {
  const name = nameText(text);
  if (!name) return 'the name is empty: give two to four words, such as "lanes" or "advisor console"';
  if (name.length > NAME_MAX) return `the name is ${name.length} characters; keep it to two to four words, at most ${NAME_MAX} characters. The title holds the longer sentence`;
  return null;
}

/**
 * The first few words of a title, at most NAME_MAX characters, ending with
 * "…" when words were left out: "Runs each workspace's sessions in a bubblewrap
 * namespace." gives "Runs each workspace's sessions…". A single word too long
 * for the limit is cut.
 */
export function titleWords(title: string): string {
  const words = nameText(title).split(' ').filter(Boolean);
  if (!words.length) return '';
  const kept: string[] = [];
  for (const w of words.slice(0, FALLBACK_WORDS)) {
    if ([...kept, w].join(' ').length > NAME_MAX - 1) break;
    kept.push(w);
  }
  if (!kept.length) return `${words[0]!.slice(0, NAME_MAX - 1)}…`;
  const text = kept.join(' ').replace(/[.,;:!?]+$/, '');
  return kept.length < words.length ? `${text}…` : text;
}

export interface Nameable {
  name?: string | null;
  title?: string | null;
  branch?: string | null;
}

/** The name shown beside a task's ID: its own name, else its title's first words, else its branch. */
export function taskName(t: Nameable): string {
  return nameText(t.name ?? '') || titleWords(t.title ?? '') || (t.branch ?? '');
}

/** The task's title when it says more than the name shown beside its ID; '' when it is the same text, or there is none. */
export function titleBeyond(t: Nameable): string {
  const title = nameText(t.title ?? '');
  return title && title !== taskName(t) ? title : '';
}

/**
 * A task's or an item's numbers as its heading shows them, one after
 * another: "callboard.229 · Q306 · #198 draft". A piece of work with a
 * second number the developer uses elsewhere (in a command, on GitHub) has
 * both here. '' for an item of no task and no number.
 */
export function numbersText(task: string, ...more: (string | null | undefined)[]): string {
  return [task === '-' ? null : task, ...more].filter(Boolean).join(' · ');
}

/** "callboard.48 lanes": the task's ID with its name, as the CLI's headers and a push show it. */
export function taskLabel(t: Nameable & { id: string }): string {
  const name = taskName(t);
  return name ? `${t.id} ${name}` : t.id;
}
