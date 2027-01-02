// The PRs whose text no poll reads any more, merged or of a closed task,
// against names marked private since: read once when names are added (pref
// add, pref set), many in one question, and only so many, so that a long
// history does not use up GitHub's rate limit. An open task's PR that is not
// merged is checked on its next poll (src/prwatch.ts).
import { type DB } from './db.ts';
import { insideTestRoot } from './clock.ts';
import { callboardHome } from './paths.ts';
import { scanText, placesSummary, redact } from './core/privacy.ts';
import { checkShown, gh, knownVisibility, mayBePublic, privateNamesFor, type Visibility, visibilityOf } from './privacy.ts';
import { shownTexts } from './prwatch.ts';
import { shellWord } from './prefs.ts';
import { all, q, type PrRow } from './store.ts';
import { plural } from './view.ts';

/** How many PRs one question asks for. */
const AT_ONCE = 20;
/** How many comments of each: more are not read. */
const COMMENTS = 100;
/** How many PRs are read when names are added, the newest first; a test home may set fewer. */
const MOST = 1000;
/** How many questions in all, whether a repository is public among them: one that fails is asked again in halves, to leave out only the PR it failed for. */
const QUESTIONS = 100;

function most(): number {
  const set = process.env['CALLBOARD_PAST_PRS'];
  return set && insideTestRoot(callboardHome()) ? Number(set) : MOST;
}

interface Text { title: string; body: string; comments: { totalCount: number; nodes: { body: string }[] } }

/** The title, body, and first comments of some PRs of one repository, by number. */
function read(repo: string, numbers: readonly number[]): Map<number, Text> {
  const fields = `{title body comments(first: ${COMMENTS}) {totalCount nodes {body}}}`;
  const query = `query($owner: String!, $name: String!) {repository(owner: $owner, name: $name) {${numbers.map((n) => `p${n}: pullRequest(number: ${n}) ${fields}`).join(' ')}}}`;
  const [owner, name] = repo.split('/');
  const found = (JSON.parse(gh(['api', 'graphql', '-f', `query=${query}`, '-f', `owner=${owner}`, '-f', `name=${name}`])) as { data: { repository: Record<string, Text> } }).data.repository;
  return new Map(numbers.map((n) => [n, found[`p${n}`]!]));
}

/**
 * Looks for names just marked private, for one workspace or (null) every one,
 * in what those PRs show on GitHub. Returns what to tell the developer, a
 * line each: where a name shows, and which PRs were not checked, and why;
 * nothing where there is no such PR in a repository that may be public.
 */
export function checkPastPrs(db: DB, client: string | null, names: readonly string[]): string[] {
  const rows = all<PrRow>(db, `SELECT p.* FROM prs p JOIN tasks t ON t.id = p.task_id JOIN initiatives i ON i.id = t.initiative_id
    WHERE (p.state = 'MERGED' OR t.closed_at IS NOT NULL OR i.lifecycle != 'active') AND (? IS NULL OR i.client = ?)
    ORDER BY COALESCE(p.merged_at, p.state_at, p.recorded_at) DESC, p.number DESC`, client, client);
  let questions = 0;
  // Past the limit it is not known, and the PRs are then named as not checked.
  const visibility = new Map<string, Visibility>();
  for (const { repo } of rows) {
    if (visibility.has(repo)) continue;
    visibility.set(repo, knownVisibility(db, repo.toLowerCase()) ?? (questions++ < QUESTIONS ? visibilityOf(`github.com/${repo}`.toLowerCase(), db).visibility : 'unknown'));
  }
  const due = rows.filter((r) => mayBePublic(visibility.get(r.repo)!));
  if (!due.length) return [];
  const newest = due.slice(0, most());
  const shows: string[] = [];
  const unread: string[] = [];
  const label = (r: PrRow) => `PR #${r.number} of ${r.task_id} (${r.url})`;
  const say = (r: PrRow, text: string) => redact(`  ${label(r)}${text}`, privateNamesFor(db, q.task(db, r.task_id)!));
  /** Reads some PRs of one repository. Returns why nothing more of it is to be asked, with each of these PRs not read noted, or null. */
  const check = (repo: string, some: readonly PrRow[]): string | null => {
    const failed = (why: string, which = some) => {
      for (const r of which) unread.push(say(r, `: ${why}`));
      return why;
    };
    if (questions++ >= QUESTIONS) return failed(`the limit of ${QUESTIONS} questions to GitHub was reached`);
    let texts: Map<number, Text>;
    try {
      texts = read(repo, [...new Set(some.map((r) => r.number))]);
    } catch (e) {
      const why = (e as Error).message;
      // One PR that is not there fails the whole answer.
      if (!/PullRequest/.test(why)) return failed(why);
      if (some.length === 1) {
        failed(why);
        return null;
      }
      const half = some.length >> 1;
      const stop = check(repo, some.slice(0, half));
      return stop ? failed(stop, some.slice(half)) : check(repo, some.slice(half));
    }
    for (const r of some) {
      const { title, body, comments } = texts.get(r.number)!;
      const shown = shownTexts({ title, body, comments: comments.nodes });
      // For attention, where the task is open, and the task's log.
      checkShown(db, r.task_id, r, shown, visibility.get(repo));
      const hits = shown.flatMap(([where, text]) => scanText(where, text, names));
      if (hits.length) shows.push(say(r, `, in ${placesSummary(hits)}`));
      if (comments.totalCount > COMMENTS) unread.push(say(r, `: it has more than ${COMMENTS} comments, and only the first ${COMMENTS} were read`));
    }
    return null;
  };
  for (const repo of visibility.keys()) {
    const its = newest.filter((r) => r.repo === repo);
    let stop: string | null = null;
    for (let i = 0; i < its.length; i += AT_ONCE) {
      const some = its.slice(i, i + AT_ONCE);
      // What failed for the repository as a whole fails for the rest of it.
      if (stop) unread.push(...some.map((r) => say(r, `: ${stop}`)));
      else stop = check(repo, some);
    }
  }
  const older = due.length - newest.length;
  return [
    `Looked in ${plural(newest.length, 'PR')} that Callboard no longer reads (merged, or of closed tasks): ${shows.length ? `${shows.length} ${shows.length === 1 ? 'shows' : 'show'} a name given:` : `none${unread.length ? ' of those it could read' : ''} shows a name given.`}`,
    ...shows,
    ...(shows.length ? ['Callboard changes nothing there. Edit the text on GitHub, and delete the earlier version from its edit history.'] : []),
    ...(unread.length ? [`Not checked, or not in full; to try again: callboard pref add ${client === null ? '' : `--workspace ${shellWord(client)} `}privacy.names <name>`, ...unread] : []),
    ...(older ? [`${plural(older, 'older PR')} ${older === 1 ? 'was' : 'were'} not checked: Callboard reads only the newest ${newest.length}. Look at ${older === 1 ? 'it' : 'them'} on GitHub.`] : []),
  ];
}
