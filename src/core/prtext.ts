// The PR's text the author asks the developer to approve: it opens with a
// TL;DR short enough to read in one look, then says what the developer must
// decide or check, if anything. Pure: no I/O.
import { sentences, words } from './prose.ts';
import { bodyUnder, headingList, norm, outline } from './sections.ts';

export const PR_TLDR_SENTENCES = 3;
export const PR_TLDR_WORDS = 75;
const TITLE = 'TL;DR';
export const DECIDE_TITLE = 'To decide or check';

/** The rule, as the prompts that ask for the text give it. */
export const PR_TEXT_RULE =
  `Whatever else the skill says, the body opens with "## ${TITLE}": at most ${PR_TLDR_SENTENCES} sentences and ${PR_TLDR_WORDS} words, in plain words, on what changes for the person reading. ` +
  `When the developer must decide or check something before they approve, "## ${DECIDE_TITLE}" comes next, one line per item: a choice you or the reviewer made that they might have made differently, or what only they can check. With nothing, leave that section out. ` +
  `The developer may read no more than this. Callboard refuses a body whose TL;DR is missing or over its limit.`;

/** What a PR text breaks of the rule Callboard checks, each as a sentence; none when the developer may be asked. */
export function prTextProblems(text: string): string[] {
  const lines = text.split('\n');
  const first = lines.findIndex((l) => l.trim());
  const h = first < 0 ? null : outline(lines)[first]!.h;
  if (h === null || norm(h) !== norm(TITLE)) {
    return [`the body must open with "## ${TITLE}", at most ${PR_TLDR_SENTENCES} sentences and ${PR_TLDR_WORDS} words on what changes for the person reading; put nothing before it.`];
  }
  const out: string[] = [];
  if (headingList(text).filter((x) => norm(x) === norm(TITLE)).length > 1) out.push(`the body has more than one "## ${TITLE}": keep the first.`);
  const body = prTldr(text);
  if (!body) return [...out, `the ${TITLE} is empty: say what changes for the person reading.`];
  const cut = `Cut it to what changes for the person reading; what they must decide goes under "## ${DECIDE_TITLE}", and the rest below that.`;
  const s = sentences(body);
  const w = words(body);
  if (s > PR_TLDR_SENTENCES) out.push(`the ${TITLE} has ${s} sentences; the limit is ${PR_TLDR_SENTENCES}. ${cut}`);
  if (w > PR_TLDR_WORDS) out.push(`the ${TITLE} has ${w} words; the limit is ${PR_TLDR_WORDS}. ${cut}`);
  return out;
}

/** A PR text's TL;DR, or null when it has none. */
export function prTldr(text: string): string | null {
  return bodyUnder(text, TITLE);
}
