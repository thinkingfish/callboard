// Stripped copies of the sources (src/copies.cjs): bin/callboard starts from
// a copy of each source file whose types were stripped once, and never from
// one that is not that file as it is now. Each test starts bin/callboard of a
// small checkout of its own, or of this one in a real bubblewrap lane, against
// a home that has no copies yet.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { chmodSync, copyFileSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, truncateSync, utimesSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { execFileSync, spawnSync } from '../src/spawn.ts';
import { bwrapStatus } from '../src/lanes.ts';
import { advance, ROOT, rows, setup, tempDir, type Cleanup, type Env } from './helpers.ts';

const bw = bwrapStatus();
const noBwrap = 'problem' in bw ? `bubblewrap cannot run lanes here: ${bw.problem}` : false;

interface Checkout {
  dir: string;
  home: string;
  env: NodeJS.ProcessEnv;
  /** Starts its bin/callboard and returns what it printed, or its error's first line that names one. */
  start(): string;
  write(name: string, text: string): void;
}

/** The files a checkout needs to start from copies, when they exist. */
const LOADER = ['src/copies.cjs', 'src/copies-preload.cjs'];
const CLI = "import { word } from './word.ts';\nconst n: number = 1;\nconsole.log(word, n);\n";
const word = (w: string) => `interface Unused { a: string }\nexport const word: string = '${w}';\n`;

/** A checkout with this one's launcher and loader, whose command prints a word from a second module. */
function checkout(dir: string, home: string): Checkout {
  mkdirSync(join(dir, 'bin'), { recursive: true });
  mkdirSync(join(dir, 'src'));
  mkdirSync(home, { recursive: true });
  for (const f of ['bin/callboard', ...LOADER]) if (existsSync(join(ROOT, f))) copyFileSync(join(ROOT, f), join(dir, f));
  writeFileSync(join(dir, 'package.json'), '{"type":"module"}\n');
  const env: NodeJS.ProcessEnv = { ...process.env, CALLBOARD_HOME: home };
  delete env['CALLBOARD_CODE_DIR'];
  delete env['CALLBOARD_CODE_COPIES'];
  delete env['NODE_TEST_CONTEXT'];
  const c: Checkout = {
    dir, home, env,
    start() {
      const r = spawnSync(join(dir, 'bin', 'callboard'), [], { env: c.env, encoding: 'utf8' });
      return r.status === 0 ? r.stdout.trim() + r.stderr : `exit ${r.status}: ${/^\w*Error.*$/m.exec(r.stderr)?.[0] ?? r.stderr}`;
    },
    write: (name, text) => writeFileSync(join(dir, 'src', name), text),
  };
  c.write('cli.ts', CLI);
  c.write('word.ts', word('one'));
  return c;
}

function small(t: Cleanup): Checkout {
  const dir = tempDir(t);
  return checkout(join(dir, 'checkout'), join(dir, 'home'));
}

/** Every file under a directory, by its path. */
function filesUnder(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { recursive: true, encoding: 'utf8' }).map((f) => join(dir, f)).filter((f) => lstatSync(f).isFile());
}

/** The copies in a home's own store whose text has the words given. */
const copiesWith = (home: string, text = '') => filesUnder(join(home, 'code')).filter((f) => readFileSync(f, 'utf8').includes(text));

/** The copy of the word module that says w. */
function copyOf(home: string, w: string): string {
  const found = copiesWith(home, `'${w}'`);
  assert.equal(found.length, 1, `one copy says '${w}': ${filesUnder(join(home, 'code')).join(', ') || 'there are no copies'}`);
  return found[0]!;
}

test('a second start runs the copies the first one wrote', (t) => {
  const c = small(t);
  assert.equal(c.start(), 'one 1');
  assert.equal(copiesWith(c.home).length, 2, 'a copy of each module');
  const copy = copyOf(c.home, 'one');
  assert.doesNotMatch(readFileSync(copy, 'utf8'), /interface|: string/, 'its types are gone');
  // The copy is what runs: said otherwise, it is what is printed.
  writeFileSync(copy, readFileSync(copy, 'utf8').replace("'one'", "'copied'"));
  assert.equal(c.start(), 'copied 1');
  c.env['CALLBOARD_CODE_COPIES'] = 'off';
  assert.equal(c.start(), 'one 1', 'turned off, the source runs');
});

test('an edited source runs as it is now, though its size and times are the old ones, and the old text runs again once put back', (t) => {
  const c = small(t);
  const file = join(c.dir, 'src', 'word.ts');
  const at = new Date('2026-12-01T00:00:00Z');
  utimesSync(file, at, at);
  for (const w of ['one', 'two', 'one', 'six']) {
    // Written in place: the same file, size, and times.
    c.write('word.ts', word(w));
    utimesSync(file, at, at);
    assert.equal(c.start(), `${w} 1`);
  }
});

test('a branch switch and back, and a second worktree, each run their own sources', (t) => {
  const c = small(t);
  const git = (...a: string[]) => execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.invalid', ...a], { cwd: c.dir, stdio: 'pipe' });
  git('init', '-q', '-b', 'main');
  git('add', '.');
  git('commit', '-qm', 'one');
  git('switch', '-qc', 'other');
  c.write('word.ts', word('two'));
  git('commit', '-qam', 'two');
  assert.equal(c.start(), 'two 1');
  git('switch', '-q', 'main');
  assert.equal(c.start(), 'one 1');
  const second = join(dirname(c.dir), 'second');
  git('worktree', 'add', '-q', second, 'other');
  const there = spawnSync(join(second, 'bin', 'callboard'), [], { env: c.env, encoding: 'utf8' });
  assert.equal(there.stdout, 'two 1\n');
  assert.equal(c.start(), 'one 1');
  git('switch', '-q', '--detach', 'other');
  assert.equal(c.start(), 'two 1');
});

test('a deleted source does not run from its copy', (t) => {
  const c = small(t);
  assert.equal(c.start(), 'one 1');
  rmSync(join(c.dir, 'src', 'word.ts'));
  assert.match(c.start(), /^exit 1: Error.*Cannot find module .*word\.ts/);
});

test('a copy cut short, or emptied, is not run, and is written again', (t) => {
  const c = small(t);
  c.start();
  const copy = copyOf(c.home, 'one');
  const whole = readFileSync(copy, 'utf8');
  for (const size of [whole.length - 1, whole.indexOf('export'), 0]) {
    truncateSync(copy, size);
    assert.equal(c.start(), 'one 1', `cut to ${size}`);
    assert.equal(readFileSync(copy, 'utf8'), whole, `cut to ${size}`);
  }
});

test('many first starts at once all run, and leave whole copies and nothing else', async (t) => {
  const c = small(t);
  const out = await Promise.all(Array.from({ length: 12 }, async () => {
    const p = spawn(join(c.dir, 'bin', 'callboard'), [], { env: c.env, stdio: ['ignore', 'pipe', 'inherit'] });
    let text = '';
    p.stdout.setEncoding('utf8').on('data', (d: string) => (text += d));
    const [code] = await once(p, 'close') as [number];
    return `${code} ${text.trim()}`;
  }));
  assert.deepEqual([...new Set(out)], ['0 one 1']);
  assert.equal(copiesWith(c.home).length, 2, filesUnder(c.home).join(', '));
  copyOf(c.home, 'one');
});

test('copies that cannot be written or read change nothing, and no home is made for them', (t) => {
  const c = small(t);
  const code = join(c.home, 'code');
  writeFileSync(code, 'not a directory\n');
  assert.equal(c.start(), 'one 1', 'a file in its place');
  rmSync(code);
  chmodSync(c.home, 0o500);
  try {
    assert.equal(c.start(), 'one 1', 'a home it cannot write');
  } finally {
    chmodSync(c.home, 0o700);
  }
  c.start();
  assert.equal(statSync(code).mode & 0o777, 0o700, 'only the developer reads the copies');
  const copy = copyOf(c.home, 'one');
  chmodSync(copy, 0);
  assert.equal(c.start(), 'one 1', 'a copy it cannot read');
  rmSync(c.home, { recursive: true });
  assert.equal(c.start(), 'one 1', 'no home');
  assert.ok(!existsSync(c.home), 'and none is made');
});

test('errors name the source file with its own lines and columns, and import.meta says where the source is', (t) => {
  const c = small(t);
  c.write('cli.ts', "interface A { b: string }\nconst f = (n: number): string => { throw new Error('é' + n + import.meta.dirname); };\ntry {\n  f(1);\n} catch (e) {\n  console.log((e as Error).stack!.split('\\n').slice(0, 3).join('|'));\n}\n");
  c.env['CALLBOARD_CODE_COPIES'] = 'off';
  const today = c.start();
  assert.ok(today.includes(`Error: é1${join(c.dir, 'src')}|`) && /cli\.ts:2:\d+\)\|.*cli\.ts:4:3/.test(today), today);
  delete c.env['CALLBOARD_CODE_COPIES'];
  assert.deepEqual([c.start(), c.start()], [today, today]);
  assert.ok(copiesWith(c.home, 'const f').length, 'it ran from a copy');
});

test('CALLBOARD_CODE_DIR moves the copies only inside a test run\'s directory', (t) => {
  const c = small(t);
  const outside = join(c.home, 'elsewhere');
  const roots = process.env['CALLBOARD_TEST_TMP'];
  mkdirSync(outside);
  // This test's own directory lies in a test run's; without the variable that says so, only a cb-run-* name does.
  delete c.env['CALLBOARD_TEST_TMP'];
  c.env['CALLBOARD_CODE_DIR'] = '/var/empty/callboard-code';
  c.start();
  copyOf(c.home, 'one');
  if (!roots) return;
  c.env['CALLBOARD_TEST_TMP'] = roots;
  c.env['CALLBOARD_CODE_DIR'] = join(outside, 'code');
  c.write('word.ts', word('two'));
  c.start();
  assert.ok(filesUnder(outside).some((f) => readFileSync(f, 'utf8').includes("'two'")), 'the copies went where it says');
});

// ---------------------------------------------------------------- lanes

/** A home whose workspace has its lane on, with no copies of its own yet. */
function lanedHome(t: Cleanup): Env {
  const e = setup(t);
  delete e.env['CALLBOARD_CODE_DIR'];
  // On here, whatever the run was started with.
  delete e.env['CALLBOARD_CODE_COPIES'];
  e.cb('workspace', 'set', 'customer', '--fake', e.profile('customer'));
  e.cb('initiative', 'add', 'work', '--workspace', 'customer', '--name', 'Work', '--repo', e.repo, '--delivery', 'off');
  e.cb('pref', 'set', '--workspace', 'customer', 'lanes.enabled', 'on');
  e.cb('pref', 'set', 'lanes.scratch', join(e.dir, 'scratch'));
  return e;
}

const inLane = (e: Env, script: string) => {
  const r = e.cbRaw({}, 'lanes', 'run', 'customer', '--cwd', e.repo, '--', 'sh', '-c', script);
  return { ok: r.status === 0, out: r.out };
};
/** Where a lane sees copies. */
const SEEN = '"$CALLBOARD_HOME/code/own"';
const laneDirs = (e: Env) => (existsSync(join(e.home, 'code', 'lanes')) ? readdirSync(join(e.home, 'code', 'lanes')).map((d) => join(e.home, 'code', 'lanes', d, 'own')) : []);

test('a lane runs the installed checkout\'s copies, reads no other checkout\'s, and can change none', { skip: noBwrap }, (t) => {
  const e = lanedHome(t);
  // Another checkout uses the same home; the lane does not see that checkout.
  const other = checkout(join(e.dir, 'other-checkout'), e.home);
  other.write('word.ts', word('OTHER-CHECKOUT-SECRET'));
  assert.equal(other.start(), 'OTHER-CHECKOUT-SECRET 1');
  copyOf(e.home, 'OTHER-CHECKOUT-SECRET');

  // A comment of src/cli/access.ts alone, which also refuses an unknown command.
  const seen = inLane(e, `cd ${SEEN} && grep -rl "it never runs for an agent" . | wc -l; grep -rl OTHER-CHECKOUT-SECRET "$CALLBOARD_HOME"; ls "$CALLBOARD_HOME/code"`);
  assert.equal(seen.out.trim(), '1\nown', 'the CLI\'s copy is there, the other checkout\'s text is not, nor any other place of copies');

  const at = SEEN.replaceAll('"', '');
  const change = inLane(e, `f=$(grep -rl "it never runs for an agent" ${SEEN}); for c in "echo x >> $f" "rm -f $f" "mv $f $f.x" "touch ${at}/new" "mkdir ${at}/d"; do sh -c "$c" 2>/dev/null && echo "did: $c"; done; echo tried`);
  assert.equal(change.out.trim(), 'tried');

  // The copy is what the lane runs: said otherwise from outside, it is what is printed.
  const cli = filesUnder(laneDirs(e)[0]!).find((f) => readFileSync(f, 'utf8').includes('it never runs for an agent'))!;
  writeFileSync(cli, readFileSync(cli, 'utf8').replace('unknown command', 'command from the copy'));
  assert.match(inLane(e, `"${join(ROOT, 'bin', 'callboard')}" not-a-command`).out, /command from the copy "not-a-command"/);
});

test('a lane starts with no copy of a source as it no longer is, and with none at all when they cannot be brought up to date', { skip: noBwrap }, (t) => {
  const e = lanedHome(t);
  assert.ok(inLane(e, 'true').ok);
  const [dir, ...more] = laneDirs(e);
  assert.ok(dir, 'the lane was given copies');
  assert.equal(more.length, 0);
  const [version] = readdirSync(dir);
  // What an edit since taken back left, and another Node's.
  writeFileSync(join(dir, version!, `${'0'.repeat(64)}.js`), 'const was = "TAKEN-BACK";\n');
  mkdirSync(join(dir, 'v0.0.0'));
  writeFileSync(join(dir, 'v0.0.0', 'x.js'), 'const was = "TAKEN-BACK";\n');
  const look = `grep -rl TAKEN-BACK "$CALLBOARD_HOME"; ls ${SEEN}`;
  assert.equal(inLane(e, look).out.trim(), version);

  // A stale copy that cannot be removed: the lane sees none, and its commands still run.
  const stuck = join(dir, version!, 'stuck');
  writeFileSync(stuck, 'TAKEN-BACK\n');
  chmodSync(join(dir, version!), 0o500);
  try {
    const none = inLane(e, `grep -rl TAKEN-BACK "$CALLBOARD_HOME"; "${join(ROOT, 'bin', 'callboard')}" not-a-command`);
    assert.doesNotMatch(none.out, /stuck/);
    assert.match(none.out, /unknown command "not-a-command"/);
  } finally {
    chmodSync(join(dir, version!), 0o700);
  }
});

test('a lane\'s copies hold the files of src alone: a link out of it is not followed', async (t) => {
  const { fillLaneCopies } = await import('../src/copies.ts');
  const c = small(t);
  const secret = join(dirname(c.dir), 'secret.ts');
  writeFileSync(secret, "export const s: string = 'LINKED';\n");
  symlinkSync(secret, join(c.dir, 'src', 'link.ts'));
  symlinkSync(dirname(c.dir), join(c.dir, 'src', 'up'));
  mkdirSync(join(c.dir, 'src', 'core'));
  c.write('core/deep.ts', "export const deep: string = 'DEEP';\n");
  c.write('broken.ts', 'const = ;\n');
  const dir = fillLaneCopies(c.dir, c.env);
  const texts = () => filesUnder(dir).map((f) => readFileSync(f, 'utf8'));
  assert.equal(texts().length, 3, 'cli, word, and core/deep');
  assert.ok(texts().some((x) => x.includes('DEEP')) && !texts().some((x) => x.includes('LINKED')));
  c.write('word.ts', word('two'));
  assert.equal(fillLaneCopies(c.dir, c.env), dir);
  assert.ok(!texts().some((x) => x.includes("'one'")) && texts().some((x) => x.includes("'two'")), 'the edit replaced the old copy');
});

test('a pass brings the lanes\' copies up to date after a source changed, and removes copies written over 30 days ago', async (t) => {
  const { copiesPass, fillLaneCopies } = await import('../src/copies.ts');
  const c = small(t);
  c.start();
  const old = copyOf(c.home, 'one');
  copiesPass(Date.now(), c.dir, c.env);
  assert.deepEqual(readdirSync(join(c.home, 'code')).sort(), ['own', 'tmp'], 'no lane yet, so none is given copies');
  const dir = fillLaneCopies(c.dir, c.env);
  c.write('word.ts', word('two'));
  copiesPass(Date.now(), c.dir, c.env);
  assert.deepEqual(filesUnder(dir).filter((f) => /'(one|two)'/.test(readFileSync(f, 'utf8'))).map((f) => /'(one|two)'/.exec(readFileSync(f, 'utf8'))![1]), ['two']);

  // A checkout that is gone.
  const gone = checkout(join(dirname(c.dir), 'gone'), c.home);
  const goneDir = fillLaneCopies(gone.dir, gone.env);
  rmSync(gone.dir, { recursive: true });

  const month = 30 * 24 * 3600_000;
  copiesPass(Date.now() + month - 3600_000, c.dir, c.env);
  assert.ok(existsSync(old), 'not yet 30 days old');
  assert.ok(!existsSync(goneDir), 'the daily step removed the copies of the checkout that is gone');
  copiesPass(Date.now() + month + 25 * 3600_000, c.dir, c.env);
  assert.ok(!existsSync(old));
  assert.ok(existsSync(dir), 'lanes keep theirs');
  assert.equal(c.start(), 'two 1');
});

test('a process that started before its copies were removed goes on, and loads the rest from the sources', async (t) => {
  const c = small(t);
  c.write('cli.ts', "console.log('up');\nprocess.stdin.once('data', async () => {\n  const m: { word: string } = await import('./word.ts');\n  console.log(m.word);\n  process.exit(0);\n});\n");
  const p = spawn(join(c.dir, 'bin', 'callboard'), [], { env: c.env, stdio: ['pipe', 'pipe', 'inherit'] });
  t.after(() => p.kill());
  let text = '';
  p.stdout.setEncoding('utf8').on('data', (d: string) => (text += d));
  await once(p.stdout, 'data');
  assert.ok(existsSync(join(c.home, 'code')));
  renameSync(join(c.home, 'code'), join(c.home, 'gone'));
  p.stdin.write('go\n');
  await once(p, 'close');
  assert.equal(text, 'up\none\n');
});

test('the watcher\'s pass runs the copies step', { skip: noBwrap }, (t) => {
  const e = lanedHome(t);
  inLane(e, 'true');
  const [dir] = laneDirs(e);
  assert.ok(dir, 'the lane was given copies');
  const fake = join(e.home, 'code', 'lanes', 'f'.repeat(16));
  mkdirSync(fake);
  writeFileSync(join(fake, 'checkout'), '/nowhere/at/all\n');
  advance(e, 25 * 3600_000);
  e.cb('tick');
  assert.ok(!existsSync(fake), 'the checkout it was for is gone');
  assert.deepEqual(rows(e, "SELECT detail FROM events WHERE kind = 'error'"), []);
});

test('under npm test, a test file\'s own process runs copies from the run\'s directory, as the commands it starts do', { skip: !process.execArgv.some((a) => a.endsWith('output-preload.ts')) && 'run through npm test (test/run.ts), which starts it so' }, () => {
  assert.ok(process.execArgv.includes(join(ROOT, 'src', 'copies-preload.cjs')), process.execArgv.join(' '));
  const dir = process.env['CALLBOARD_CODE_DIR'];
  assert.ok(dir, 'the run names a directory for copies');
  // This file's own copy: other files' processes share the directory, and only this one loads this file.
  const mine = join(dir, 'own', process.version, `${createHash('sha256').update(readFileSync(import.meta.filename)).digest('hex')}.js`);
  // A run may be started with copies off, to compare.
  const on = process.env['CALLBOARD_CODE_COPIES'] !== 'off';
  assert.equal(existsSync(mine), on, mine);
  if (on) assert.ok(filesUnder(join(dir, 'own')).length > 100, 'and one of every source');
});

test('a program Callboard starts is given the preload only while it is there', async (t) => {
  const { copiesArgs, workerArgs } = await import('../src/copies.ts');
  const preload = join(ROOT, 'src', 'copies-preload.cjs');
  assert.deepEqual(copiesArgs(), ['--require', preload]);
  assert.deepEqual(workerArgs(['--a', '--require', preload, '--require', 'x.cjs']), ['--a', '--require', preload, '--require', 'x.cjs']);
  // An older branch under a running watcher: a checkout of its own, whose preload is gone by the time it is asked.
  const c = small(t);
  copyFileSync(join(ROOT, 'src', 'copies.ts'), join(c.dir, 'src', 'copies.ts'));
  c.write('cli.ts', "import { copiesArgs, workerArgs } from './copies.ts';\nimport { rmSync } from 'node:fs';\nimport { Worker } from 'node:worker_threads';\nconst p = copiesArgs()[1]!;\nrmSync(p);\nconsole.log(copiesArgs().length, workerArgs(['--a', '--require', p, `--require=${p}`, '--require', 'x.cjs']).join(' '));\n"
    // With the options the launcher itself gave this process, spelled as it spells them.
    + "new Worker(\"console.log('worker runs')\", { eval: true, execArgv: workerArgs() }).on('error', (e) => console.log(e.message.split('\\n')[0]));\n");
  assert.equal(c.start(), '0 --a --require x.cjs\nworker runs');
});
