// A scripted stand-in for gh, for the end-to-end tests. It answers only what
// Callboard asks, from files the test writes in FAKE_GH_DIR:
//   visibility       PUBLIC (default), PRIVATE, or INTERNAL, for gh repo view;
//                    visibility-<owner>-<repo>, when present, for that repository
//   pr-<n>.json      the answer to gh pr view <url ending in /pull/<n>>; a
//                    comment's or review's author may carry __typename (User, or Bot for a
//                    GitHub App), which gh pr view leaves out, as gh does, and gh api graphql
//                    gives (User when the file says none); a
//                    headRefOid (or baseRefOid) starting with @ is resolved with git rev-parse
//                    in FAKE_GH_REPO, so it can name a branch ("@refs/remotes/origin/feat/x");
//                    _failingOn, if set, makes failing checks fail on that head only;
//                    its head branch (headRefName, headRepository, headRepositoryOwner) is,
//                    unless the file says, the URL's repository and the branch headRefOid
//                    names (@refs/remotes/origin/<branch>), else feat/demo
//   pr-list.json     the open pull requests gh pr list searches: gh's fields,
//                    with _author (a login), _requested and _reviewedBy (logins);
//                    the developer (@me) is dev. --author and --search
//                    (author:, -author:, review-requested:, reviewed-by:)
//                    narrow it; --limit and --json as gh's
//   fail-list        two lines: gh pr list fails, the second line to stderr,
//                    when the call's arguments contain the first
//   slow             if present, the milliseconds every call takes before it answers
//   hold             if present, every call whose arguments start with its text waits,
//                    once logged, until the file is gone
//   fail             if present, its text goes to stderr and gh exits 1
//   fail-view        if present, gh pr view fails with its text
//   fail-create      if present, gh pr create fails with its text, and
//                    fail-edit gh pr edit
//   fail-annotations if present, gh api's read of a check run's annotations fails with its text
//   fail-run         if present, gh api's read of an Actions run fails with its text
//   fail-ref         if present, gh api's read of a branch head fails with its text
//                    (an error other than 404, so not "no such branch")
//   move-after-read  {branch, to}: once gh api's read of that branch's head has answered,
//                    the branch is at the commit to (someone pushed), once
//   fail-graphql     if present, gh api graphql fails with its text
//   fail-ready       if present, gh pr ready fails with its text
//   fail-create-after, fail-edit-after, fail-ready-after  as those, once GitHub took the write
//   lose             create, edit, merge, ready, dispatch, edit-before, or ready-before: the call and its wrapper are
//                    killed there (once GitHub took the write, or before it), once
//   create-prints    if present, gh pr create succeeds but prints its text, and
//                    opens no PR
//   create-number    the number gh pr create gives the PR it opens (default 7).
//                    It writes pr-<n>.json: open, its head <--head> where GitHub
//                    stands in (@github:<branch>, below), its title and body from the call
//                    (--body or --body-file), and isDraft with --draft
// gh pr ready <url> clears isDraft in pr-<n>.json.
// gh pr edit <url> --title T --body-file F sets the title and body in pr-<n>.json,
// and --base B its base branch.
// gh pr comment <url> --body-file F appends a comment by the developer (dev) to
// pr-<n>.json's comments, with its body and URL, and prints the URL; with the
// file fail-comment it fails with its text and comments nothing, and with
// fail-comment-after it comments, then fails with its text, as when GitHub
// took the comment and gh lost the answer.
// gh api repos/<o>/<r>/issues/<n>/comments --paginate --slurp answers the
// PR's comments as GitHub's REST API gives them (html_url, body, user.login),
// one page.
// gh pr merge <url> --squash --match-head-commit <sha> merges it in pr-<n>.json
// (its merge commit is its head), unless the file fail-merge is present (its
// text to stderr), or <sha> is not the PR's head, as GitHub refuses it.
// gh api repos/<o>/<r>/check-runs/<id>/annotations answers annotations-<id>.json,
// or [] when there is none, as for a job that wrote no annotation.
// gh api repos/<o>/<r>/actions/runs/<id> answers run-<id>.json, its id, attempt,
// status (completed or in_progress), and conclusion, or 404 when there is none;
// gh api repos/<o>/<r>/actions/runs/<id>/jobs?... --paginate --slurp answers
// all its jobs, of every attempt, as one page.
// gh api repos/<o>/<r>/actions/workflows/<file>/dispatches -X POST -f ref=<branch>
// -f inputs[<k>]=<v>... starts a run: it writes run-<id>.json, in progress with no
// job yet, adds {id, ref, inputs, headers} to asked.json, and answers the run's id as
// GitHub's API version 2026-03-10 does, or nothing for another version, as
// earlier ones; or 422 for a branch it does not have. With the file fail-dispatch it fails with its text and starts none;
// with fail-dispatch-after it starts one, then fails. gh api
// repos/<o>/<r>/actions/workflows/check.yml/runs?event=...&branch=<b>&per_page=<n>... lists those of
// the branch, the newest first, n a page (all pages with --paginate --slurp), titled as .github/workflows/check.yml titles them (fail-runs: it
// fails with its text). gh api repos/<o>/<r>/actions/runs/<id>/cancel -X POST ends one as
// cancelled, or answers 409 for one that ended.
// gh api graphql -f query=... -f owner=<o> -f name=<r> -F number=<n> answers the
// pull request's comment and review authors with their type and time, from
// pr-<n>.json, in the window the query asks (comments(first: n) or (last: n));
// comments(first: n) comes in pages of n, all of them with --paginate, and
// --slurp gives the pages as one array. A query that names several PRs
// (p7: pullRequest(number: 7) {...}) is answered with the title, body, and
// first comments of each; one with no pr-<n>.json is null, and gh fails.
// Where all are there, it fails with the text outage of a pr-<n>.json that has one.
// gh api repos/<o>/<r>/git/ref/heads/<branch> answers the branch's head in the
// repository standing in for GitHub (a PR's base branch's tip, as the PR poll reads it); as gh
// does, a # or ? ends the path, and the path is percent-decoded: the path in the file github, when present,
// else where FAKE_GH_REPO's origin pushes (its first push URL).
// gh api repos/<o>/<r>/git/commits/<sha> answers that commit's tree and parents, from the
// same repository (fail-commit: it fails with its text).
// gh api repos/<o>/<r> answers repo.json (the merge methods it allows; each
// allowed when there is no file); gh api repos/<o>/<r>/rules/branches/<b>
// answers rules.json, or [] (no ruleset); and gh api
// repos/<o>/<r>/branches/<b>/protection answers protection.json, or 404 as
// for a branch with no protection. With the file linear-branch, those two
// answer so for that branch only; the branch is read from the path as GitHub
// reads a URL: percent-decoded, and cut at a #, which starts a fragment.
// Every call is appended to calls.log.
//
// It is a program, which fakeGh puts on the test's PATH as gh, and a function
// (answerGh), which test/gh-here.ts calls in the test's own process: both give
// the same (test/cli-gh-here.test.ts).
import { execFileSync } from '../src/spawn.ts';
import { appendFileSync, existsSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Ends an answer where gh would exit. */
class Exit extends Error {
  code: number;
  constructor(code: number) {
    super(`exit ${code}`);
    this.code = code;
  }
}

/**
 * gh's answer to these arguments, from the files in env's FAKE_GH_DIR. alone:
 * in a process of its own, which a call can be slowed, held, or killed in.
 */
export function answerGh(args: string[], env: NodeJS.ProcessEnv, o: { alone?: boolean } = {}): { status: number; out: string; err: string } {
  let out = '';
  let err = '';
  try {
    answer(args, env, o.alone ?? false, (s) => (out += s), (s) => (err += s));
    return { status: 0, out, err };
  } catch (e) {
    if (!(e instanceof Exit)) throw e;
    return { status: e.code, out, err };
  }
}

function exit(code: number): never {
  throw new Exit(code);
}

const unfit = (what: string) => new Error(`a call to be ${what} needs a gh of its own (test/gh-here.ts)`);

function answer(args: string[], env: NodeJS.ProcessEnv, alone: boolean, print: (s: string) => void, complain: (s: string) => void): void {
  const dir = env['FAKE_GH_DIR']!;
  appendFileSync(join(dir, 'calls.log'), `${args.join(' ')}\n`);
  const slow = join(dir, 'slow');
  if (existsSync(slow)) {
    if (!alone) throw unfit('slowed');
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Number(readFileSync(slow, 'utf8')));
  }
  const held = (): boolean => {
    try {
      return args.join(' ').startsWith(readFileSync(join(dir, 'hold'), 'utf8').trim());
    } catch {
      return false; // let go, or the test is over
    }
  };
  while (held()) {
    if (!alone) throw unfit('held');
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
  }
  const fail = join(dir, 'fail');
  if (existsSync(fail)) {
    complain(readFileSync(fail, 'utf8'));
    exit(1);
  }
  const [a, b, target] = args;
  /** The head of a branch where GitHub stands in: the repository in the file github, else where FAKE_GH_REPO's origin pushes; null when it has no such branch. */
  function onGithub(branch: string): string | null {
    try {
      const remote = remoteDir();
      return execFileSync('git', ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`], { cwd: remote, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() || null;
    } catch {
      return null;
    }
  }
  if (a === 'repo' && b === 'view') {
    const own = join(dir, `visibility-${(target ?? '').replace('/', '-')}`);
    const file = existsSync(own) ? own : join(dir, 'visibility');
    const v = existsSync(file) ? readFileSync(file, 'utf8').trim() : 'PUBLIC';
    print(`${JSON.stringify({ visibility: v })}\n`);
  } else if (a === 'api' && b === 'user') {
    print('{"login":"dev"}\n');
  } else if (a === 'api' && /^repos\/[^/]+\/[^/]+\/git\/ref\/heads\//.test(b ?? '')) {
    failIf('fail-ref');
    // As gh does, a # or ? ends the path (a fragment or a query), and the rest is percent-decoded.
    const head = onGithub(decodeURIComponent(b!.replace(/^repos\/[^/]+\/[^/]+\/git\/ref\/heads\//, '').replace(/[#?].*$/, '')));
    if (!head) {
      complain('gh: Not Found (HTTP 404)\n');
      exit(1);
    }
    print(`${head}\n`);
    const move = existsSync(join(dir, 'move-after-read')) ? JSON.parse(readFileSync(join(dir, 'move-after-read'), 'utf8')) as { branch: string; to: string } : null;
    if (move && b!.endsWith(`/heads/${move.branch}`)) {
      rmSync(join(dir, 'move-after-read'));
      execFileSync('git', ['update-ref', `refs/heads/${move.branch}`, move.to], { cwd: remoteDir() });
    }
  } else if (a === 'api' && /^repos\/[^/]+\/[^/]+\/git\/commits\/[0-9a-f]+$/.test(b ?? '')) {
    failIf('fail-commit');
    const sha = b!.slice(b!.lastIndexOf('/') + 1);
    let said: string[];
    try {
      said = execFileSync('git', ['show', '-s', '--format=%T %P', sha], { cwd: remoteDir(), encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim().split(' ');
    } catch {
      complain('gh: Not Found (HTTP 404)\n');
      exit(1);
    }
    print(`${JSON.stringify({ sha, tree: { sha: said![0] }, parents: said!.slice(1).filter(Boolean).map((x) => ({ sha: x })) })}\n`);
  } else if (a === 'api' && /^repos\/[^/]+\/[^/]+\/issues\/\d+\/comments$/.test(b ?? '')) {
    const file = join(dir, `pr-${/issues\/(\d+)\//.exec(b!)![1]}.json`);
    if (!existsSync(file)) {
      complain('gh: Not Found (HTTP 404)\n');
      exit(1);
    }
    const pr = JSON.parse(readFileSync(file, 'utf8')) as { comments?: { author?: { login: string }; body?: string; url?: string }[] };
    const page = (pr.comments ?? []).map((x) => ({ html_url: x.url ?? null, body: x.body ?? '', user: x.author ? { login: x.author.login } : null }));
    print(`${JSON.stringify(args.includes('--slurp') ? [page] : page)}\n`);
  } else if (a === 'api' && /^repos\/[^/]+\/[^/]+$/.test(b ?? '')) {
    const file = join(dir, 'repo.json');
    const repo = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown> : { allow_squash_merge: true, allow_merge_commit: true, allow_rebase_merge: true };
    const main = join(dir, 'default-branch');
    print(`${JSON.stringify({ default_branch: existsSync(main) ? JSON.parse(readFileSync(main, 'utf8')) : 'main', ...repo })}\n`);
  } else if (a === 'api' && /^repos\/[^/]+\/[^/]+\/rules\/branches\/./.test(b ?? '')) {
    const file = join(dir, 'rules.json');
    print(existsSync(file) && policyBranch(b!.replace(/^repos\/[^/]+\/[^/]+\/rules\/branches\//, '')) ? readFileSync(file, 'utf8') : '[]\n');
  } else if (a === 'api' && /^repos\/[^/]+\/[^/]+\/branches\/.+\/protection/.test(b ?? '')) {
    const file = join(dir, 'protection.json');
    // A # in the path starts a fragment: the request GitHub gets ends before it.
    const path = b!.split('#')[0]!;
    if (!existsSync(file) || !/\/protection$/.test(path) || !policyBranch(path.replace(/^repos\/[^/]+\/[^/]+\/branches\//, '').replace(/\/protection$/, ''))) {
      complain('gh: Branch not protected (HTTP 404)\n');
      exit(1);
    }
    print(readFileSync(file, 'utf8'));
  } else if (a === 'api' && /^repos\/[^/]+\/[^/]+\/check-runs\/\d+\/annotations$/.test(b ?? '')) {
    failIf('fail-annotations');
    const file = join(dir, `annotations-${/check-runs\/(\d+)\//.exec(b!)![1]}.json`);
    print(existsSync(file) ? readFileSync(file, 'utf8') : '[]\n');
  } else if (a === 'api' && /^repos\/[^/]+\/[^/]+\/actions\/runs\/\d+(\/jobs(\?.*)?)?$/.test(b ?? '')) {
    failIf('fail-run');
    const file = join(dir, `run-${/runs\/(\d+)/.exec(b!)![1]}.json`);
    if (!existsSync(file)) {
      complain('gh: Not Found (HTTP 404)\n');
      exit(1);
    }
    const { jobs, ...run } = JSON.parse(readFileSync(file, 'utf8')) as { jobs: unknown[] };
    const page = { total_count: jobs.length, jobs };
    print(`${JSON.stringify(!b!.includes('/jobs') ? run : args.includes('--slurp') ? [page] : page)}\n`);
  } else if (a === 'api' && /^repos\/[^/]+\/[^/]+\/actions\/workflows\/check\.yml\/dispatches$/.test(b ?? '') && opt('-X') === 'POST') {
    failIf('fail-dispatch');
    const fields = Object.fromEntries(args.flatMap((x, i) => (args[i - 1] === '-f' ? [[x.slice(0, x.indexOf('=')), x.slice(x.indexOf('=') + 1)]] : []))) as Record<string, string>;
    const inputs = Object.fromEntries(Object.entries(fields).flatMap(([k, v]) => (/^inputs\[\w+\]$/.test(k) ? [[k.slice(7, -1), v]] : [])));
    if (!onGithub(fields['ref'] ?? '')) {
      complain(`gh: No ref found for: ${fields['ref']} (HTTP 422)\n`);
      exit(1);
    }
    const had = asked();
    const id = 9501 + had.length;
    writeFileSync(join(dir, `run-${id}.json`), JSON.stringify({ id, run_attempt: 1, status: 'in_progress', conclusion: null, jobs: [] }));
    writeFileSync(join(dir, 'asked.json'), JSON.stringify([...had, { id, ref: fields['ref'], inputs }]));
    failIf('fail-dispatch-after');
    lose('dispatch');
    if (args.includes('X-GitHub-Api-Version: 2026-03-10')) print(`${JSON.stringify({ workflow_run_id: id, run_url: `https://api.github.com/${b}/${id}`, html_url: `https://github.com/acme/demo/actions/runs/${id}` })}\n`);
  } else if (a === 'api' && /^repos\/[^/]+\/[^/]+\/actions\/workflows\/check\.yml\/runs\?/.test(b ?? '')) {
    failIf('fail-runs');
    const query = new URLSearchParams(b!.slice(b!.indexOf('?')));
    const runs = asked().filter((r) => r.ref === query.get('branch') && query.get('event') === 'workflow_dispatch').reverse()
      .map((r) => ({ id: r.id, event: 'workflow_dispatch', head_branch: r.ref, display_title: `check asked for by Callboard (${r.inputs['request']})` }));
    const size = Number(query.get('per_page') ?? 30);
    const pages = Array.from({ length: Math.max(1, Math.ceil(runs.length / size)) }, (_, i) => ({ total_count: runs.length, workflow_runs: runs.slice(i * size, (i + 1) * size) }));
    print(`${JSON.stringify(args.includes('--slurp') ? pages : pages[0])}\n`);
  } else if (a === 'api' && /^repos\/[^/]+\/[^/]+\/actions\/runs\/\d+\/cancel$/.test(b ?? '') && opt('-X') === 'POST') {
    const file = join(dir, `run-${/runs\/(\d+)/.exec(b!)![1]}.json`);
    const r = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
    if (r['status'] === 'completed') {
      complain('gh: Cannot cancel a workflow run that is completed. (HTTP 409)\n');
      exit(1);
    }
    writeFileSync(file, JSON.stringify({ ...r, status: 'completed', conclusion: 'cancelled' }));
  } else if (a === 'api' && b === 'graphql') {
    failIf('fail-graphql');
    const field = (k: string) => args.find((x) => x.startsWith(`${k}=`))?.slice(k.length + 1);
    const query = field('query') ?? '';
    // Several PRs in one question, each under a name of its own.
    const several = [...query.matchAll(/(\w+):\s*pullRequest\(number:\s*(\d+)\)/g)];
    if (several.length) {
      const missing: string[] = [];
      let down: string | undefined;
      const repository = Object.fromEntries(several.map(([, alias, n]) => {
        const path = join(dir, `pr-${n}.json`);
        if (!existsSync(path)) {
          missing.push(n!);
          return [alias, null];
        }
        const { title, body, comments = [], outage } = JSON.parse(readFileSync(path, 'utf8')) as { title?: string; body?: string; comments?: { body?: string }[]; outage?: string };
        down ??= outage;
        const first = Number(/comments\(first:\s*(\d+)/.exec(query)?.[1] ?? 0);
        return [alias, { title: title ?? '', body: body ?? '', comments: { totalCount: comments.length, nodes: comments.slice(0, first).map((c) => ({ body: c.body ?? '' })) } }];
      }));
      if (!missing.length && down) {
        complain(down);
        exit(1);
      }
      print(`${JSON.stringify({ data: { repository } })}\n`);
      if (!missing.length) return;
      complain(`gh: Could not resolve to a PullRequest with the number of ${missing[0]}.\n`);
      exit(1);
    }
    const file = join(dir, `pr-${field('number')}.json`);
    if (!existsSync(file)) {
      complain('gh: Could not resolve to a PullRequest\n');
      exit(1);
    }
    const pr = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
    type Item = { author?: { login: string; __typename?: string }; createdAt?: string; submittedAt?: string };
    const node = (x: Item) => ({ author: x.author ? { __typename: x.author.__typename ?? 'User', login: x.author.login } : null, createdAt: x.createdAt, submittedAt: x.submittedAt });
    /** A connection's window, as the query asks it: its first or last <n>, or all of it when the query names no window. */
    const windowOf = (k: string, items: Item[]): { items: Item[]; first: number | null } => {
      const m = new RegExp(`${k}\\((first|last):\\s*(\\d+)`).exec(query);
      if (!m) return { items, first: null };
      return m[1] === 'last' ? { items: items.slice(-Number(m[2])), first: null } : { items, first: Number(m[2]) };
    };
    const reviews = windowOf('latestReviews', (pr['latestReviews'] ?? []) as Item[]);
    const comments = windowOf('comments', (pr['comments'] ?? []) as Item[]);
    // comments(first: <n>) is paged, n at a time: gh --paginate reads every page, and --slurp gives them as an array.
    const pages: Item[][] = [];
    if (comments.first === null) pages.push(comments.items);
    else for (let i = 0; i === 0 || i < comments.items.length; i += comments.first) pages.push(comments.items.slice(i, i + comments.first));
    const answer = (page: Item[], i: number) => ({ data: { repository: { pullRequest: {
      comments: { nodes: page.map(node), pageInfo: { hasNextPage: i < pages.length - 1, endCursor: `c${i}` } },
      latestReviews: { nodes: reviews.items.slice(0, reviews.first ?? undefined).map(node) },
    } } } });
    const out = args.includes('--paginate') ? pages.map(answer) : [answer(pages[0]!, 0)];
    print(args.includes('--slurp') ? `${JSON.stringify(out)}\n` : out.map((x) => `${JSON.stringify(x)}\n`).join(''));
  } else if (a === 'pr' && b === 'view') {
    failIf('fail-view');
    const n = /\/pull\/(\d+)/.exec(target ?? '')?.[1];
    const file = join(dir, `pr-${n}.json`);
    if (!n || !existsSync(file)) {
      complain(`no pull requests found for ${target}\n`);
      exit(1);
    }
    const pr = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
    const head = pr['headRefOid'];
    const [, owner, name] = /github\.com\/([^/]+)\/([^/]+)\/pull\//.exec(target ?? '') ?? [];
    pr['headRepositoryOwner'] ??= { login: owner };
    pr['headRepository'] ??= { name };
    pr['baseRefName'] ??= 'main';
    pr['headRefName'] ??= typeof head === 'string' && /^@(github:|refs\/remotes\/origin\/)/.test(head) ? head.replace(/^@(github:|refs\/remotes\/origin\/)/, '') : 'feat/demo';
    if (typeof head === 'string' && head.startsWith('@github:')) {
      pr['headRefOid'] = onGithub(head.slice('@github:'.length));
    } else if (typeof head === 'string' && head.startsWith('@')) {
      pr['headRefOid'] = execFileSync('git', ['rev-parse', head.slice(1)], { cwd: env['FAKE_GH_REPO'], encoding: 'utf8' }).trim();
    }
    const base = pr['baseRefOid'];
    if (typeof base === 'string' && base.startsWith('@')) {
      pr['baseRefOid'] = execFileSync('git', ['rev-parse', base.slice(1)], { cwd: env['FAKE_GH_REPO'], encoding: 'utf8' }).trim();
    }
    // _failingOn: the checks fail on that head only; any other head passes them.
    const on = pr['_failingOn'];
    delete pr['_failingOn'];
    if (typeof on === 'string' && on !== pr['headRefOid'] && Array.isArray(pr['statusCheckRollup'])) {
      for (const c of pr['statusCheckRollup'] as Record<string, unknown>[]) if (c['conclusion'] === 'FAILURE') c['conclusion'] = 'SUCCESS';
    }
    // gh gives each comment's and review's author by login only.
    for (const k of ['comments', 'latestReviews']) {
      for (const x of (pr[k] ?? []) as { author?: Record<string, unknown> }[]) if (x.author) delete x.author['__typename'];
    }
    print(`${JSON.stringify(pr)}\n`);
  } else if (a === 'pr' && b === 'list') {
    prList();
  } else if (a === 'pr' && b === 'create') {
    failIf('fail-create');
    if (existsSync(join(dir, 'create-prints'))) {
      print(readFileSync(join(dir, 'create-prints'), 'utf8'));
      exit(0);
    }
    const n = existsSync(join(dir, 'create-number')) ? Number(readFileSync(join(dir, 'create-number'), 'utf8').trim()) : 7;
    writeFileSync(join(dir, `pr-${n}.json`), JSON.stringify({
      state: 'OPEN', mergedAt: null, mergeCommit: null, headRefOid: `@github:${opt('--head')}`, headRefName: opt('--head'), baseRefName: opt('--base'), mergeable: 'MERGEABLE', reviewDecision: '',
      statusCheckRollup: [], latestReviews: [], comments: [], title: opt('--title'), body: opt('--body') ?? readFileSync(opt('--body-file')!, 'utf8'), isDraft: args.includes('--draft'),
    }));
    failIf('fail-create-after');
    lose('create');
    print(`Creating pull request for ${opt('--head')} into ${opt('--base')} in ${opt('--repo')}\n\nhttps://github.com/${opt('--repo')}/pull/${n}\n`);
  } else if (a === 'pr' && b === 'edit') {
    failIf('fail-edit');
    lose('edit-before');
    const file = join(dir, `pr-${/\/pull\/(\d+)/.exec(target ?? '')?.[1]}.json`);
    if (!existsSync(file)) {
      complain(`no pull requests found for ${target}\n`);
      exit(1);
    }
    const pr = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
    if (opt('--base') !== undefined) pr['baseRefName'] = opt('--base');
    if (opt('--title') !== undefined) pr['title'] = opt('--title');
    if (opt('--body-file') !== undefined) pr['body'] = readFileSync(opt('--body-file')!, 'utf8');
    writeFileSync(file, JSON.stringify(pr));
    failIf('fail-edit-after');
    lose('edit');
    print(`${target}\n`);
  } else if (a === 'pr' && b === 'ready') {
    failIf('fail-ready');
    lose('ready-before');
    const file = join(dir, `pr-${/\/pull\/(\d+)/.exec(target ?? '')?.[1]}.json`);
    if (!existsSync(file)) {
      complain(`no pull requests found for ${target}\n`);
      exit(1);
    }
    writeFileSync(file, JSON.stringify({ ...(JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>), isDraft: false }));
    failIf('fail-ready-after');
    lose('ready');
    print(`✓ Pull request ${target} is marked as "ready for review"\n`);
  } else if (a === 'pr' && b === 'comment') {
    failIf('fail-comment');
    const n = /\/pull\/(\d+)/.exec(target ?? '')?.[1];
    const file = join(dir, `pr-${n}.json`);
    if (!existsSync(file)) {
      complain(`no pull requests found for ${target}\n`);
      exit(1);
    }
    const pr = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
    const comments = (pr['comments'] ?? []) as Record<string, unknown>[];
    const url = `${target}#issuecomment-${1000 + comments.length}`;
    comments.push({ author: { login: 'dev' }, createdAt: '2026-12-01T12:00:00Z', body: readFileSync(opt('--body-file')!, 'utf8'), url });
    writeFileSync(file, JSON.stringify({ ...pr, comments }));
    failIf('fail-comment-after');
    print(`${url}\n`);
  } else if (a === 'pr' && b === 'merge') {
    failIf('fail-merge');
    const file = join(dir, `pr-${/\/pull\/(\d+)/.exec(target ?? '')?.[1]}.json`);
    if (!existsSync(file)) {
      complain(`no pull requests found for ${target}\n`);
      exit(1);
    }
    const pr = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
    const raw = String(pr['headRefOid'] ?? '');
    const head = raw.startsWith('@github:') ? onGithub(raw.slice('@github:'.length))
      : raw.startsWith('@') ? execFileSync('git', ['rev-parse', raw.slice(1)], { cwd: env['FAKE_GH_REPO'], encoding: 'utf8' }).trim() : raw;
    if (opt('--match-head-commit') !== head) {
      complain('GraphQL: Head branch was modified. Review and try the merge again. (mergePullRequest)\n');
      exit(1);
    }
    writeFileSync(file, JSON.stringify({ ...pr, state: 'MERGED', mergedAt: '2026-11-29T12:00:00Z', mergeCommit: { oid: head } }));
    lose('merge');
    print(`✓ Squashed and merged pull request ${target}\n`);
  } else {
    complain(`fake gh: unsupported: ${args.join(' ')}\n`);
    exit(1);
  }

  /** The repository standing in for GitHub: the one in the file github, else where FAKE_GH_REPO's origin pushes. */
  function remoteDir(): string {
    return existsSync(join(dir, 'github')) ? readFileSync(join(dir, 'github'), 'utf8').trim()
      : execFileSync('git', ['remote', 'get-url', '--push', 'origin'], { cwd: env['FAKE_GH_REPO'], encoding: 'utf8' }).trim();
  }

  /** The runs asked for so far. */
  function asked(): { id: number; ref: string; inputs: Record<string, string> }[] {
    const f = join(dir, 'asked.json');
    return existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')) as { id: number; ref: string; inputs: Record<string, string> }[] : [];
  }

  /** Whether the branch a policy path names, read as GitHub reads the URL, is the one linear-branch names (any, without that file). */
  function policyBranch(raw: string): boolean {
    const f = join(dir, 'linear-branch');
    if (!existsSync(f)) return true;
    return decodeURIComponent(raw.split('#')[0]!) === readFileSync(f, 'utf8').trim();
  }

  function opt(name: string): string | undefined {
    const i = args.indexOf(name);
    return i >= 0 ? args[i + 1] : undefined;
  }

  /** With the file lose, whose text is this point, kills the whole call, Callboard's wrapper with it, as a reboot would: no answer is left. The file goes, so it does so once. */
  function lose(point: string): void {
    const f = join(dir, 'lose');
    if (!existsSync(f) || readFileSync(f, 'utf8').trim() !== point) return;
    if (!alone) throw unfit('lost');
    rmSync(f);
    process.kill(-Number(execFileSync('ps', ['-o', 'pgid=', '-p', String(process.pid)], { encoding: 'utf8' }).trim()), 'SIGKILL');
  }

  function failIf(name: string): void {
    const f = join(dir, name);
    if (existsSync(f)) {
      complain(readFileSync(f, 'utf8'));
      exit(1);
    }
  }

  /** gh pr list --head <branch>: the PRs in the pr-<n>.json files from that branch into --base, in any state, the newest first; each by dev in the task's repository unless its file says otherwise. */
  function prsFrom(branch: string): void {
    const prs = readdirSync(dir).map((f) => /^pr-(\d+)\.json$/.exec(f)?.[1]).filter((n): n is string => !!n).map(Number).sort((x, y) => y - x).map((n) => {
      const pr = JSON.parse(readFileSync(join(dir, `pr-${n}.json`), 'utf8')) as Record<string, unknown>;
      const head = String(pr['headRefOid'] ?? '');
      const [owner, name] = (opt('--repo') ?? '/').split('/');
      return {
        ...pr, number: n, url: `https://github.com/${opt('--repo')}/pull/${n}`, title: pr['title'] ?? '', body: pr['body'] ?? '', author: pr['author'] ?? { login: 'dev' },
        headRefName: pr['headRefName'] ?? (head.startsWith('@github:') ? head.slice('@github:'.length) : 'feat/demo'), baseRefName: pr['baseRefName'] ?? 'main',
        headRefOid: head.startsWith('@github:') ? onGithub(head.slice('@github:'.length)) : head,
        headRepository: pr['headRepository'] ?? { name }, headRepositoryOwner: pr['headRepositoryOwner'] ?? { login: owner },
      } as Record<string, unknown>;
    }).filter((p) => p['headRefName'] === branch && p['baseRefName'] === opt('--base'));
    const fields = opt('--json')!.split(',');
    print(`${JSON.stringify(prs.map((p) => Object.fromEntries(fields.map((f) => [f, p[f] ?? null]))))}\n`);
  }

  function prList(): void {
    const failList = join(dir, 'fail-list');
    if (existsSync(failList)) {
      const [match, message] = readFileSync(failList, 'utf8').split('\n');
      if (args.join(' ').includes(match!)) {
        complain(`${message}\n`);
        exit(1);
      }
    }
    const from = opt('--head');
    if (from !== undefined) return prsFrom(from);
    const me = (login: string) => (login === '@me' ? 'dev' : login);
    type Pr = Record<string, unknown> & { _author: string; _requested?: string[]; _reviewedBy?: string[] };
    const file = join(dir, 'pr-list.json');
    let prs = (existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : []) as Pr[];
    const author = opt('--author');
    if (author) prs = prs.filter((p) => p._author === me(author));
    for (const q of (opt('--search') ?? '').split(' ').filter(Boolean)) {
      const m = /^(-?)(author|review-requested|reviewed-by):(.+)$/.exec(q);
      if (!m) {
        complain(`fake gh: unsupported search: ${q}\n`);
        exit(1);
      }
      const who = me(m[3]!);
      const has = (p: Pr) => (m[2] === 'author' ? p._author === who : m[2] === 'review-requested' ? (p._requested ?? []).includes(who) : (p._reviewedBy ?? []).includes(who));
      prs = prs.filter((p) => has(p) !== (m[1] === '-'));
    }
    const fields = (opt('--json') ?? '').split(',').filter(Boolean);
    const out = prs.slice(0, Number(opt('--limit') ?? 30)).map((p) => Object.fromEntries(fields.map((f) => [f, p[f]])));
    print(`${JSON.stringify(out)}\n`);
  }
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const r = answerGh(process.argv.slice(2), process.env, { alone: true });
  process.stdout.write(r.out);
  process.stderr.write(r.err);
  process.exitCode = r.status;
}
