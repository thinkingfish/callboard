// What a publishing pass (publishPass, src/publishing/publish.ts) reads, and when: the
// decision asks for facts one at a time (test/publishing/publish-decision.test.ts), and
// this checks that nothing is read before it is asked for, and that what is
// done goes where the check of it looked. Queries are watched, and GitHub's
// answers given, in the test's own process.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { WriteSpec } from '../../src/core/ghwrites.ts';
import { openDb, type DB } from '../../src/db.ts';
import { useAnswers } from '../../src/github.ts';
import { setPref } from '../../src/prefs.ts';
import { publishPass, type PublishInput } from '../../src/publishing/publish.ts';
import { execFileSync } from '../../src/spawn.ts';
import { q, run } from '../../src/store.ts';
import { tempDir } from '../helpers.ts';

const AT = '2026-12-01T10:00:00.000Z';
const CHECKED = 'https://github.com/demo/checked.git';
const CHANGED = 'https://github.com/demo/changed.git';

interface World {
  pass: (x?: Partial<PublishInput>) => void;
  /** The tables the queries of a pass read or wrote, in order, each once. */
  tables: () => string[];
  /** Called before each query, with its number in the pass. */
  before: (fn: ((n: number) => void) | null) => void;
  /** What the opens so far were told to do. */
  opens: (WriteSpec & { kind: 'open' })[];
  db: DB;
  origin: (url: string) => void;
  /** As before any attempt. */
  reset: () => void;
}

/** A pair task whose converged commit is on origin already, with no PR, and with or without an approved body. */
function world(t: TestContext, o: { approved: boolean }): World {
  const dir = tempDir(t);
  const saved = process.env['CALLBOARD_HOME'];
  process.env['CALLBOARD_HOME'] = join(dir, 'home');
  const db = openDb(join(dir, 'callboard.db'));
  const opens: World['opens'] = [];
  // The child of an open writes nothing here: it only shows what it was told.
  useAnswers((c) => {
    assert.match(c.args.at(-2) ?? '', /ghwrite\.ts$/);
    opens.push(JSON.parse(readFileSync(join(c.args.at(-1)!, 'spec.json'), 'utf8')) as WriteSpec & { kind: 'open' });
    return { status: 1, out: '', err: 'not here' };
  });
  t.after(() => {
    useAnswers(null);
    db.close();
    if (saved === undefined) delete process.env['CALLBOARD_HOME'];
    else process.env['CALLBOARD_HOME'] = saved;
  });
  const repo = join(dir, 'repo');
  const git = (...args: string[]) => execFileSync('git', args, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  git('init', '-q', '-b', 'main', repo);
  const at = (...args: string[]) => git('-C', repo, '-c', 'user.name=T', '-c', 'user.email=t@example.com', ...args);
  at('commit', '-q', '--allow-empty', '-m', 'base');
  at('checkout', '-q', '-b', 'feat/demo');
  at('commit', '-q', '--allow-empty', '-m', 'work');
  const commit = at('rev-parse', 'HEAD');
  at('remote', 'add', 'origin', CHECKED);
  at('update-ref', 'refs/remotes/origin/feat/demo', commit);

  run(db, "INSERT INTO clients (name) VALUES ('acme')");
  run(db, "INSERT INTO initiatives (id, name, client, created_at) VALUES ('demo', 'Demo', 'acme', ?)", AT);
  run(db, "INSERT INTO tasks (id, initiative_id, repo, branch, base, title, created_at) VALUES ('demo.1', 'demo', ?, 'feat/demo', 'main', 'Demo', ?)", repo, AT);
  run(db, "INSERT INTO rounds (task_id, n, agent, role, verdict, commit_sha, hash, seen_at, draft_ok) VALUES ('demo.1', 1, 'r', 'reviewer', 'converged', ?, 'h', ?, 1)", commit, AT);
  setPref(db, { layer: 'client', scope: 'acme' }, 'pr.draft-at-convergence', 'on');
  if (o.approved) {
    run(db, "INSERT INTO questions (id, task_id, text, kind, status, title, created_at, answered_at) VALUES (1, 'demo.1', 'Body?', 'pr-body', 'answered', 'The change', ?, '2100-01-01T00:00:00.000Z')", AT);
    run(db, "INSERT INTO documents (id, question_id, version, by, path, text, created_at) VALUES (1, 1, 1, 'agent', '/body.md', 'What it does.', ?)", AT);
    run(db, 'UPDATE questions SET approved_doc = 1 WHERE id = 1');
  }

  const task = q.task(db, 'demo.1')!;
  let seen: string[] = [];
  let hook: ((n: number) => void) | null = null;
  const watched = new Proxy(db, {
    get(target, key) {
      const value = Reflect.get(target, key, target) as unknown;
      if (typeof value !== 'function') return value;
      if (key !== 'prepare') return value.bind(target) as unknown;
      return (sql: string) => {
        seen.push(/\b(?:FROM|INTO|UPDATE)\s+(\w+)/i.exec(sql)?.[1] ?? sql);
        hook?.(seen.length);
        return target.prepare(sql);
      };
    },
  });
  return {
    db, opens,
    pass(x = {}) {
      seen = [];
      publishPass({ db: watched, out: () => {} }, task, { converged: { commit, round: { n: 1 } }, delivery: true, parked: false, ...x });
    },
    tables: () => [...new Set(seen)],
    before: (fn) => (hook = fn),
    origin: (url) => void at('remote', 'set-url', 'origin', url),
    reset: () => void ['publishes', 'github_calls', 'prs'].forEach((table) => run(db, `DELETE FROM ${table}`)),
  };
}

const slugs = (s: WriteSpec & { kind: 'open' }) => ({
  head: /^repos\/([^/]+\/[^/]+)\//.exec(s.head[1]!)?.[1], list: s.list[s.list.indexOf('--repo') + 1], create: s.create[s.create.indexOf('--repo') + 1],
});

for (const approved of [true, false]) {
  test(`${approved ? 'an approved PR' : 'a draft'} opens in the repository that was checked, whenever origin changes during the pass`, (t) => {
    const w = world(t, { approved });
    w.pass();
    assert.deepEqual(w.opens.map(slugs), [{ head: 'demo/checked', list: 'demo/checked', create: 'demo/checked' }]);
    let queries = 0;
    w.reset();
    w.before((n) => (queries = n));
    w.pass();
    const opened = new Set<string>();
    for (let at = 1; at <= queries; at++) {
      w.reset();
      w.origin(CHECKED);
      w.opens.length = 0;
      w.before((n) => n === at && w.origin(CHANGED));
      w.pass();
      for (const s of w.opens.map(slugs)) {
        assert.deepEqual(s, { head: s.head, list: s.head, create: s.head }, `origin changed at query ${at} of ${queries}`);
        opened.add(s.head!);
      }
    }
    // Changed after the check, and before it: some query falls on each side.
    assert.ok(opened.has('demo/checked'));
    t.diagnostic(`${queries} queries; opened in ${[...opened].join(' and ')}`);
  });
}

test('a pass reads nothing beyond a write under way, and nothing of the PR for a task that nothing allows', (t) => {
  const w = world(t, { approved: false });
  w.pass({ delivery: false });
  assert.deepEqual(w.tables(), ['github_calls', 'questions']);
  w.pass({ converged: null });
  assert.deepEqual(w.tables(), ['github_calls', 'questions']);
  w.pass({ parked: true });
  assert.deepEqual(w.tables(), ['github_calls', 'questions']);
  assert.deepEqual(w.opens, []);
  run(w.db, "INSERT INTO github_calls (key, task_id, step, what, ctx_json, started_at) VALUES ('write|demo.1', 'demo.1', 'open', 'opening', '{}', ?)", AT);
  w.pass();
  assert.deepEqual(w.tables(), ['github_calls']);
});
