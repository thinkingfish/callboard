// callboard journal: the journal's index, generated from entry frontmatter
// and printed, and the reason there is no index file: two branches that each
// add an entry merge without a conflict.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { journalCommand, journalTable, parseEntry, readJournal } from '../src/journal.ts';
import { ROOT, tempDir, type Cleanup } from './helpers.ts';

const entry = (status: string, title: string, extra = '', opened = '2026-11-29') => `---\nstatus: ${status}\nopened: ${opened}\nupdated: 2026-11-29\n${extra}---\n\n# ${title}\n\n## Goal\n`;

/** A repository with a journal README (no table) and one shipped entry. */
function repoWithJournal(t: Cleanup): { repo: string; git: (...a: string[]) => string; write: (f: string, text: string) => void } {
  const repo = tempDir(t);
  const git = (...a: string[]) => execFileSync('git', a, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const write = (f: string, text: string) => writeFileSync(join(repo, f), text);
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 't@example.invalid');
  git('config', 'user.name', 'T');
  mkdirSync(join(repo, 'docs', 'journal'), { recursive: true });
  write('docs/journal/README.md', '# Engineering Journal\n\nEntries are named YYYY-MM-DD-<slug>.md.\n');
  write('docs/journal/2026-11-28-first.md', entry('shipped', 'The first effort', 'prs: [1]\n', '2026-11-28'));
  git('add', '.');
  git('commit', '-qm', 'Journal');
  return { repo, git, write };
}

test('an entry is read from its frontmatter: status, opened, PRs, and the first heading as its title', () => {
  const e = parseEntry('2026-11-29-x.md', '---\nstatus: "Shipped"\nprs: [19, 21]\nopened: 2026-11-28\nupdated: 2026-11-29\n---\n\n# Do X\n\n# Later heading\n');
  assert.deepEqual(e, { file: '2026-11-29-x.md', opened: '2026-11-28', title: 'Do X', status: 'shipped', prs: [19, 21], problems: [] });
  const bare = parseEntry('2026-11-30-y.md', '# Y\nstatus: open\n');
  assert.equal(bare.status, null, 'a status outside the frontmatter is not its status');
  assert.equal(bare.opened, '2026-11-30', 'the file name gives the date when the frontmatter does not');
  assert.deepEqual(bare.problems, ['no status in its frontmatter', 'no opened date in its frontmatter']);
  assert.deepEqual(parseEntry('2026-11-30-z.md', entry('paused', 'Z')).problems, ['status "paused" is not open, shipped, no-go, superseded']);
});

test('a YAML comment is not part of a frontmatter value, and a quoted # is', () => {
  // The example in the journal's README, copied into an entry as it stands.
  const readme = readFileSync(join(ROOT, 'docs', 'journal', 'README.md'), 'utf8');
  const example = /```yaml\n([\s\S]*?)```/.exec(readme)![1]!;
  assert.match(example, /status: open +# open \| shipped \| no-go/);
  const e = parseEntry('2026-11-29-x.md', `${example}\n# X\n`);
  assert.equal(e.status, 'open');
  assert.deepEqual(e.prs, [123]);
  assert.deepEqual(e.problems, []);
  const commented = parseEntry('2026-11-29-y.md', '---\nstatus: shipped#not a comment\nopened: 2026-11-29 # the first commit\nprs: [19] # merged 2026-11-29\n---\n# Y\n');
  assert.deepEqual(commented.prs, [19], 'digits in a comment are not PR numbers');
  assert.equal(commented.opened, '2026-11-29');
  assert.equal(commented.status, 'shipped#not a comment', 'a # with no whitespace before it is part of the value');
  assert.equal(parseEntry('2026-11-29-z.md', '---\nstatus: "no-go" # rejected\nopened: \'2026-11-29 #1\'\n---\n').opened, '2026-11-29 #1');
  assert.equal(parseEntry('2026-11-29-z.md', '---\nstatus: "no-go" # rejected\nopened: 2026-11-29\n---\n').status, 'no-go');
});

test('callboard journal prints every entry in file-name order, filters by status, and writes nothing', (t) => {
  const { repo, git, write } = repoWithJournal(t);
  write('docs/journal/2026-11-29-b.md', entry('open', 'Second, opened later'));
  write('docs/journal/2026-11-29-a.md', entry('no-go', 'Rejected', 'prs: [7]\n'));
  write('docs/journal/notes.txt', 'not an entry\n');
  const dir = join(repo, 'docs', 'journal');
  assert.deepEqual(readJournal(dir).map((e) => e.file), ['2026-11-28-first.md', '2026-11-29-a.md', '2026-11-29-b.md']);
  assert.equal(journalTable(readJournal(dir)), [
    'OPENED      STATUS   PR  TITLE',
    '2026-11-28  shipped  #1  The first effort',
    '2026-11-29  no-go    #7  Rejected',
    '2026-11-29  open     -   Second, opened later',
  ].join('\n'));
  assert.equal(journalCommand(repo, 'open').out.split('\n').slice(1).join('\n'), '2026-11-29  open    -   Second, opened later');
  assert.equal(journalCommand(repo, 'superseded').out, 'no entries');
  assert.match(journalCommand(repo, 'done').err, /--status is open, shipped, no-go, superseded, not "done"/);
  // The CLI, from a subdirectory of the checkout, with no Callboard home: it reads only the journal.
  const sub = join(repo, 'docs');
  const r = spawnSync(join(ROOT, 'bin', 'callboard'), ['journal'], { cwd: sub, encoding: 'utf8', env: { ...process.env, CALLBOARD_HOME: join(repo, 'no-home') } });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^2026-11-29 {2}open {5}- {3}Second, opened later$/m);
  assert.equal(git('status', '--porcelain', '--', 'docs/journal/README.md'), '', 'the README is never written');
  assert.match(git('status', '--porcelain'), /^\?\? docs\/journal\/2026-11-29-a\.md$/m);
  // An entry with no status fails the command and names the file; the rest still print.
  write('docs/journal/2026-11-29-c.md', '# No frontmatter\n');
  const bad = journalCommand(repo);
  assert.equal(bad.code, 1);
  assert.match(bad.err, /^docs\/journal\/2026-11-29-c\.md: no status in its frontmatter$/m);
  assert.match(bad.out, /^2026-11-29 {2}\? {8}- {3}No frontmatter$/m);
  assert.match(journalCommand(join(repo, 'missing')).err, /no journal at /);
});

test('two branches that each add a journal entry merge without a conflict', (t) => {
  const { repo, git, write } = repoWithJournal(t);
  for (const b of ['one', 'two']) {
    git('checkout', '-q', '-b', b, 'main');
    write(`docs/journal/2026-11-29-${b}.md`, entry('open', `Effort ${b}`));
    git('add', '.');
    git('commit', '-qm', `Open the ${b} entry`);
  }
  git('checkout', '-q', 'main');
  git('merge', '-q', '--no-edit', 'one');
  git('merge', '-q', '--no-edit', 'two');
  assert.deepEqual(readJournal(join(repo, 'docs', 'journal')).map((e) => `${e.status} ${e.title}`), ['shipped The first effort', 'open Effort one', 'open Effort two']);

  // What the index table cost: each branch also appends its row to the table, and the second merge conflicts.
  const table = '# Engineering Journal\n\n| Opened | Effort | Status |\n| --- | --- | --- |\n| 2026-11-28 | [The first effort](2026-11-28-first.md) | shipped |\n';
  write('docs/journal/README.md', table);
  git('commit', '-qam', 'An index table');
  for (const b of ['three', 'four']) {
    git('checkout', '-q', '-b', b, 'main');
    write(`docs/journal/2026-11-29-${b}.md`, entry('open', `Effort ${b}`));
    write('docs/journal/README.md', `${table}| 2026-11-29 | [Effort ${b}](2026-11-29-${b}.md) | open |\n`);
    git('add', '.');
    git('commit', '-qm', `Open the ${b} entry`);
  }
  git('checkout', '-q', 'main');
  git('merge', '-q', '--no-edit', 'three');
  assert.throws(() => git('merge', '-q', '--no-edit', 'four'));
  assert.equal(git('diff', '--name-only', '--diff-filter=U'), 'docs/journal/README.md');
  git('merge', '--abort');
});
