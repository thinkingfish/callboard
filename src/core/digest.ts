// The daily digest's pure rules (docs/journal/2026-12-15-briefing-digest.md):
// digest.at, the briefing in brief, what a briefing left for the developer,
// the digest's contents, and how it reads in the terminal. src/digest.ts
// settles each day's cut and keeps the digests.
import { SAMPLE_EVERY } from './routing.ts';
import { parseDailyTime, type Cadence } from './schedule.ts';
import { sectionText, type BriefingKind } from './advisor.ts';
import { prTldr } from './prtext.ts';

/** How long a cut waits for the writer to finish the inputs it had by then. */
export const WRITER_WAIT_MS = 6 * 60 * 60_000;
/** The briefing in brief is cut, on a word, at this many characters: its TL;DR; a docs task's Summary (150 words fit); or an old briefing's first paragraph of what changed. */
export const TLDR_CHARS = 800;
export const SUMMARY_CHARS = 1500;
export const BRIEF_CHARS = 400;

export interface DigestAt {
  minutes: number;
  tz: string;
}

/** digest.at: a time of day, HH:MM, with an IANA zone or the machine's (machineTz), or off. Throws, saying what is wrong. */
export function parseDigestAt(v: string, machineTz: string): DigestAt | 'off' {
  return v.trim() === 'off' ? 'off' : parseDailyTime(v, machineTz, 'digest.at');
}

/** The cuts as a schedule's cadence: every day at the time. */
export function cadenceOf(at: DigestAt): Cadence {
  return { every: 'day', on: null, at: at.minutes, tz: at.tz };
}

/** Text on one line, cut on a word at chars. */
function cutOnWord(text: string, chars: number): string | null {
  const p = text.replace(/\s+/g, ' ').trim();
  if (!p) return null;
  if (p.length <= chars) return p;
  const cut = p.slice(0, chars);
  return `${cut.slice(0, cut.lastIndexOf(' ') > 0 ? cut.lastIndexOf(' ') : chars)}…`;
}

/** The change in brief: the TL;DR of the PR's text as the developer approved it, or null when it has none, as a text from before every one had it. */
export function changeInBrief(text: string): string | null {
  return cutOnWord(prTldr(text) ?? '', TLDR_CHARS);
}

/** The change in brief, by a stored briefing that summed it up: its TL;DR, or a docs task's Summary, whole up to its limit; a docs briefing stored before Summary, its TL;DR; a briefing stored before it had one, the first paragraph of what changed (a code change) or of what the docs now say (a docs task). */
export function briefOf(text: string, kind: BriefingKind): string | null {
  const summary = kind === 'docs' ? sectionText(text, 'summary') : null;
  if (summary) return cutOnWord(summary, SUMMARY_CHARS);
  const tldr = sectionText(text, 'tldr');
  if (tldr) return cutOnWord(tldr, TLDR_CHARS);
  return cutOnWord((sectionText(text, kind === 'docs' ? 'says' : 'behavior') ?? '').split(/\n\s*\n/)[0]!, BRIEF_CHARS);
}

/** What a briefing says to the developer: where it disagrees and the bigger picture; of one stored while it had other sections, its Action Items (before those, its questions the advisor could not settle), unless it says there are none. */
export function flagOf(text: string): string | null {
  const [disagree, bigger] = [sectionText(text, 'disagree'), sectionText(text, 'bigger')];
  if (disagree || bigger) return [disagree && `**Where the advisor disagrees**\n${disagree}`, bigger && `**The bigger picture**\n${bigger}`].filter(Boolean).join('\n');
  const body = sectionText(text, 'actions') ?? sectionText(text, 'open');
  if (!body) return null;
  if (/^(none|nothing|no (open )?questions?)\b/i.test(body.trim())) return null;
  return body.trim();
}

/** One task in a digest: what became of it, its PR, the change in brief, what its briefing says, and, for a docs task, its readers and the developer's read. */
export interface DigestTask {
  id: string;
  title: string;
  outcome: string | null;
  merged: boolean;
  closed: boolean;
  pr: { number: number; url: string } | null;
  docs: { readers: string[] } | null;
  /** The change in brief, from the approved PR text; left out of a digest from before it was read there, whose briefing has it. */
  brief?: string | null;
  briefing: { id: number; brief: string | null; flagged: string | null; url: string | null } | null;
  /** Why the advisor did not read the change; and, for a skipped one it read anyway as a sample, what came of that. Left out of a digest from before. */
  skipped?: string | null;
  sampled?: string | null;
}

/** A drift input of the writer's, as the digest reports it: new by the cut, or changed since it was last reported. */
export interface DigestDrift {
  input: number;
  repo: string;
  from: string | null;
  to: string | null;
  status: string;
  task: string | null;
  reason: string | null;
}

export interface DigestIdea {
  id: number;
  title: string;
  by: string | null;
}

export interface DigestBody {
  tasks: DigestTask[];
  drift: DigestDrift[];
  ideas: DigestIdea[];
  /** The writer's inputs still open when the digest was written anyway, after WRITER_WAIT_MS. */
  writerWait: string[];
  /** What the sample of the changes the advisor's rules skip showed, in the first digest after it ended; left out of every other. */
  sample?: SampleResult;
}

/** A workspace's whole sample of skipped changes: how many were read, on which the advisor held something, with what became of it, on how many the author changed code for that, and on how many more they still may (open). */
export interface SampleResult {
  read: number;
  held: { task: string; what: string }[];
  /** Those where only its check of the PR's text found something, which counts for nothing. */
  inText: string[];
  code: number;
  open: number;
}

/** Nothing to report: the cut is settled with no digest. */
export function quiet(b: DigestBody): boolean {
  return !b.tasks.length && !b.drift.length && !b.ideas.length && !b.sample;
}

const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;

/** The digest in one line, for attention and the list: "2 tasks merged or closed, 1 question a briefing left for you, ...". */
export function digestSummary(b: DigestBody): string {
  const flags = b.tasks.filter((t) => t.briefing?.flagged).length;
  return [
    `${plural(b.tasks.length, 'task')} merged or closed`,
    flags ? `${plural(flags, 'briefing')} with something for your judgment` : '',
    b.ideas.length ? `${plural(b.ideas.length, 'docs proposal')}` : '',
    b.drift.length ? `${plural(b.drift.length, 'drift change')}` : '',
    b.sample ? "the advisor's sample ended: yours to decide what next" : '',
  ].filter(Boolean).join(', ');
}

/** What became of a task, in words. */
function fate(t: DigestTask): string {
  if (t.merged) return t.closed ? 'merged and closed' : 'merged';
  return t.outcome ? `closed (${t.outcome})` : 'closed';
}

/** What became of a drift input, in words. */
function driftFate(d: DigestDrift): string {
  if (d.status === 'tasked') return `the writer started ${d.task ?? 'a docs task'}`;
  if (d.status === 'closed') return `the writer closed it${d.reason ? `: ${d.reason}` : ''}`;
  if (d.status === 'failed') return `the writer could not decide it${d.reason ? `: ${d.reason}` : ''}`;
  return `${d.status}`;
}

/**
 * What a briefing left for the developer, under its task: one line on the
 * task's line, or Action Items below it, each kind's bold line an item of
 * its own ("- Kind:") with that kind's lines nested under it, so the
 * console's Markdown nests them the same way.
 */
function flagLines(task: string, flagged: string): string[] {
  const lines = flagged.split('\n').filter((l) => l.trim());
  if (lines.length === 1) return [`  ${task}: ${lines[0]!.trim()}`];
  let inKind = false;
  return [`  ${task}:`, ...lines.map((l) => {
    const kind = /^\s*\*\*(.+?)\*\*:?\s*$/.exec(l)?.[1];
    if (kind) {
      inKind = true;
      return `    - ${kind}:`;
    }
    return `    ${inKind ? '  ' : ''}${l.trimEnd()}`;
  })];
}

/** What the sample showed, with a verdict on the rules once no open outcome can change it. later: where to read how it stands, in a digest, which is written once. */
export function sampleTally(x: SampleResult, client: string, later: boolean): string[] {
  const many = Math.floor(x.read / 5);
  const verdict = x.code > many ? `More than ${many}, 1 in 5, means that the rules miss something.`
    : x.code + x.open <= many ? `Up to ${many}, 1 in 5, the rules hold.`
    : `${x.open} more ${x.open === 1 ? 'is' : 'are'} not settled, so it is too early to say whether the rules hold.${later ? ` How it stands now: callboard advisor briefings --workspace ${client}` : ''}`;
  return [`  It held something against ${x.held.length} of the ${x.read}, and the author changed code for it in ${x.code}. ${verdict}`, ...x.held.map((h) => `  ${h.task}: ${h.what}`),
    ...(x.inText.length ? [`  Its check of the PR's text alone found something in ${x.inText.length} more, which the count leaves out: ${x.inText.join(', ')}`] : [])];
}

/** The sample's end, in the first digest after it: the tally, and what the developer may do about the rules. */
function sampleLines(x: SampleResult, client: string): string[] {
  return [
    "The advisor's sample of skipped changes has ended:",
    `  It read ${x.read} changes that its rules skip, one in ${SAMPLE_EVERY}. From now on it reads none of them.`,
    ...sampleTally(x, client, true),
    '  To leave the rules as they are, do nothing.',
    '  To have more kinds of change read, change the advisor part of the repository\'s check-scope.json.',
    `  To have every change read: callboard pref set --workspace ${client} advisor every`,
  ];
}

/**
 * The digest as the terminal shows it. reads: each docs task's read already
 * recorded, by task. The docs line ends with the one command that records
 * every docs task's read.
 */
export function renderDigest(d: { id: number; client: string; day: string; since: string; until: string }, b: DigestBody, reads: Record<string, string>): string[] {
  const out = [`Digest D${d.id} for workspace ${d.client}, ${d.day}: ${digestSummary(b)}.`, `It covers ${d.since} to ${d.until}.`];
  if (b.tasks.length) out.push('', 'Merged or closed:');
  for (const t of b.tasks) {
    out.push(`  ${t.id} "${t.title}" ${fate(t)}${t.pr ? `: PR #${t.pr.number} ${t.pr.url}` : ''}`);
    const brief = t.brief ?? t.briefing?.brief;
    if (brief) out.push(`    ${brief}`);
    if (t.briefing && (t.briefing.flagged || t.briefing.brief || t.briefing.url)) out.push(`    The briefing: ${t.briefing.url ?? `callboard briefing show ${t.id}, while the task is open`}`);
    if (t.docs) out.push(`    Docs for ${t.docs.readers.length ? t.docs.readers.join('; ') : 'its readers'}${reads[t.id] ? `; you said the docs helped: ${reads[t.id]}` : ''}`);
  }
  const [skipped, sampled] = [b.tasks.filter((t) => t.skipped), b.tasks.filter((t) => t.sampled)];
  if (skipped.length || sampled.length) out.push('', `The advisor did not read ${plural(skipped.length, 'change')}, by its rules${sampled.length ? `, and read ${sampled.length} more that they skip, as a sample` : ''}:`,
    ...skipped.map((t) => `  ${t.id}: ${t.skipped}`), ...sampled.map((t) => `  ${t.id}, read anyway: ${t.sampled}`));
  if (b.sample) out.push('', ...sampleLines(b.sample, d.client));
  const flagged = b.tasks.filter((t) => t.briefing?.flagged);
  if (flagged.length) out.push('', 'Left for your judgment:');
  for (const t of flagged) out.push(...flagLines(t.id, t.briefing!.flagged!));
  if (b.ideas.length) out.push('', 'Docs proposals:');
  for (const i of b.ideas) out.push(`  I${i.id} "${i.title}"${i.by ? `, ${i.by}` : ''}: callboard idea show I${i.id}`);
  if (b.drift.length) out.push('', "The writer's drift:");
  for (const x of b.drift) out.push(`  W${x.input} ${x.repo} ${x.from ? x.from.slice(0, 10) : '?'}..${x.to ? x.to.slice(0, 10) : '?'}: ${driftFate(x)}`);
  if (b.writerWait.length) out.push('', 'Written without waiting longer for the writer, which still had:', ...b.writerWait.map((w) => `  ${w}`));
  const docs = b.tasks.filter((t) => t.docs);
  if (docs.length) {
    out.push('', `Did the docs help? callboard digest helped D${d.id} ${docs.map((t) => `${t.id}=yes|partly|no`).join(' ')}`, 'Nothing waits on it; leave it if you like.');
  }
  return out;
}

/**
 * The digest as the console page reads it: renderDigest's lines as
 * Markdown, a heading per section and a list item per task, so the page
 * and the terminal say the same. The command for the docs answers is left
 * out: the page asks with buttons.
 */
export function digestMarkdown(d: { id: number; client: string; day: string; since: string; until: string }, b: DigestBody, reads: Record<string, string>): string {
  const out: string[] = [];
  for (const line of renderDigest(d, b, reads)) {
    if (line.startsWith('Did the docs help? ') || line === 'Nothing waits on it; leave it if you like.') continue;
    if (line.startsWith('    ')) out.push(`  ${line.slice(4)}`);
    else if (line.startsWith('  ')) out.push(`- ${line.slice(2)}`);
    else if (line === '') out.push('');
    else if (out.length && line.endsWith(':')) out.push(`## ${line.slice(0, -1)}`, '');
    else out.push(line, '');
  }
  while (out.at(-1) === '') out.pop();
  return out.join('\n').replace(/\n{3,}/g, '\n\n');
}
