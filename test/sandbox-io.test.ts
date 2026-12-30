// What lets Callboard's processes and the suite run in an agent's sandbox
// (I191): src/spawn.ts's synchronous spawns, and the check that every one goes
// through them; and src/stdio.cjs, which gives a Node process the output Node
// cannot give it there.
import { spawn, type SpawnSyncOptions } from 'node:child_process';
import { once } from 'node:events';
import { pathToFileURL } from 'node:url';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { closeSync, openSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync, spawnSync } from '../src/spawn.ts';
import { pipesDropOutput, STDIO_PRELOAD, withStdio } from '../src/stdio.ts';
import { ROOT, tempDir } from './helpers.ts';
import { openFiles } from './processes.ts';

/** The files that may take execFileSync, spawnSync, or execSync from node:child_process: the helper, the test helper that counts its calls, and this file, whose patterns name them. */
const ALLOWED = new Set(['src/spawn.ts', 'test/thread-reads.ts', 'test/sandbox-io.test.ts']);
const MODULE = String.raw`['"](?:node:)?child_process['"]`;

/**
 * The ways a source text reaches node:child_process's synchronous spawns: a
 * named import of one, the module whole (a default or namespace import, a
 * require, or a dynamic import), in either quote style.
 */
function directSpawns(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(new RegExp(String.raw`import\s+([^;]*?)\s+from\s+${MODULE}`, 'g'))) {
    const clause = m[1]!.trim();
    if (clause.startsWith('type ')) continue; // types only: nothing to call
    // A default or namespace import reaches every function; named imports must leave the synchronous ones out.
    if (!clause.startsWith('{') || /\b(execFileSync|spawnSync|execSync)\b/.test(clause)) out.push(`import ${clause.replace(/\s+/g, ' ')}`);
  }
  if (new RegExp(String.raw`require\(\s*${MODULE}\s*\)`).test(text)) out.push('require');
  if (new RegExp(String.raw`import\(\s*${MODULE}\s*\)`).test(text)) out.push('import()');
  return out;
}

test('the check of direct spawns finds each way a file can reach them, in either quote style, and passes what cannot', () => {
  const found = (text: string) => directSpawns(text);
  assert.deepEqual(found(`import { spawnSync } from 'node:child_process';`), ['import { spawnSync }']);
  assert.deepEqual(found(`import { spawnSync } from "node:child_process";`), ['import { spawnSync }']);
  assert.deepEqual(found(`import { execSync } from "child_process";`), ['import { execSync }']);
  assert.deepEqual(found(`import {\n  spawn,\n  execFileSync,\n} from 'node:child_process';`), ['import { spawn, execFileSync, }']);
  assert.deepEqual(found(`import cp from "node:child_process";`), ['import cp']);
  assert.deepEqual(found(`import * as cp from 'node:child_process';`), ['import * as cp']);
  assert.deepEqual(found(`import cp, { spawn } from 'node:child_process';`), ['import cp, { spawn }']);
  assert.deepEqual(found(`const cp = require("node:child_process");`), ['require']);
  assert.deepEqual(found(`const cp = await import("child_process");`), ['import()']);
  // What cannot start a synchronous spawn.
  assert.deepEqual(found(`import { spawn, type ChildProcess } from "node:child_process";`), []);
  assert.deepEqual(found(`import type { SpawnSyncOptions } from 'node:child_process';`), []);
  assert.deepEqual(found(`import { spawnSync } from './spawn.ts';`), []);
});

test('every synchronous spawn in src/ and test/ goes through src/spawn.ts, so none pipes standard input', () => {
  const files = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard', 'src', 'test', 'bin'], { cwd: ROOT, encoding: 'utf8' })
    .split('\0')
    .filter((f) => /\.(ts|js|mjs|cjs)$/.test(f) && !ALLOWED.has(f));
  const offenders: string[] = [];
  for (const f of files) {
    let text: string;
    try {
      text = readFileSync(`${ROOT}/${f}`, 'utf8');
    } catch {
      continue; // listed but deleted in the working tree
    }
    for (const d of directSpawns(text)) offenders.push(`${f}: ${d}`);
  }
  assert.deepEqual(offenders, [], 'import execFileSync and spawnSync from src/spawn.ts instead: Codex\'s sandbox fails a synchronous spawn whose standard input is a pipe');
});

/** Where a child's standard input leads: as readlink(1) reads it in /proc, or, on macOS, as lsof(8) names it. */
const MAC = process.platform === 'darwin';
const READ: [string, string[]] = MAC ? ['sh', ['-c', 'lsof -a -p $$ -d 0 -Fn | sed -n s/^n//p']] : ['readlink', ['/proc/self/fd/0']];
const stdinOf = (opts: Omit<SpawnSyncOptions, 'encoding'> = {}) => spawnSync(...READ, { ...opts, encoding: 'utf8' }).stdout.trim();

test('a synchronous spawn with no input reads /dev/null, whatever stdio says of the other streams', () => {
  assert.equal(stdinOf(), '/dev/null');
  assert.equal(stdinOf({ stdio: 'pipe' }), '/dev/null');
  assert.equal(stdinOf({ stdio: ['pipe', 'pipe', 'ignore'] }), '/dev/null');
  assert.equal(stdinOf({ input: '' }), '/dev/null');
  assert.equal(execFileSync(...READ, { encoding: 'utf8' }).trim(), '/dev/null');
  // Arguments may be left out, as node:child_process allows.
  assert.equal(spawnSync('true', { encoding: 'utf8' }).status, 0);
  assert.equal(execFileSync('pwd', { cwd: '/', encoding: 'utf8' }).trim(), '/');
});

test('a synchronous spawn with input reads it from a file, which is gone once the call returns', () => {
  const before = readdirSync(tmpdir()).filter((f) => f.startsWith(`callboard-stdin-${process.pid}-`));
  assert.equal(execFileSync('cat', [], { input: 'hello\n', encoding: 'utf8' }), 'hello\n');
  assert.equal(spawnSync('cat', [], { input: Buffer.from('bytes'), encoding: 'utf8' }).stdout, 'bytes');
  // Standard input is a file, not a pipe.
  assert.match(stdinOf({ input: 'x' }), MAC ? /callboard-stdin-/ : /callboard-stdin-.*\(deleted\)$/);
  // A child that fails still has its input closed after it.
  assert.equal(spawnSync('sh', ['-c', 'cat; exit 3'], { input: 'in', encoding: 'utf8' }).status, 3);
  assert.deepEqual(readdirSync(tmpdir()).filter((f) => f.startsWith(`callboard-stdin-${process.pid}-`)), before);
});

test('a caller that chooses its standard input keeps it', () => {
  assert.equal(stdinOf({ stdio: ['ignore', 'pipe', 'pipe'] }), '/dev/null');
  assert.equal(stdinOf({ stdio: ['inherit', 'pipe', 'pipe'] }), openFiles(process.pid).get(0));
});

const STDIO = pathToFileURL(STDIO_PRELOAD).href;

/** Runs a Node child with nothing loaded first (no NODE_OPTIONS), as given, and resolves with what it wrote to its pipes. */
async function child(args: string[], stdio: ('ignore' | 'pipe' | 'inherit' | number)[], env: NodeJS.ProcessEnv = {}): Promise<{ out: string; err: string; code: number | null }> {
  const base = { ...process.env };
  delete base['NODE_OPTIONS'];
  const c = spawn(process.execPath, args, { env: { ...base, ...env }, stdio: stdio as never });
  let out = '';
  let err = '';
  c.stdout?.on('data', (d) => (out += d));
  c.stderr?.on('data', (d) => (err += d));
  const [code] = (await once(c, 'close')) as [number | null];
  return { out, err, code };
}

/**
 * Runs a Node child whose standard output and error are pipes, as a sandboxed
 * one is: with Node's stream that drops every write in place of each, before
 * src/stdio.cjs loads (stdio true) or with nothing to replace it.
 */
function blackHoled(stdio: boolean): ReturnType<typeof child> {
  const script = `
    const { Writable } = await import('node:stream');
    for (const name of ['stdout', 'stderr']) {
      const dropped = new Writable({ write(_b, _e, cb) { cb(); } });
      dropped.fd = name === 'stdout' ? 1 : 2;
      Object.defineProperty(process, name, { configurable: true, enumerable: true, get: () => dropped });
    }
    ${stdio ? `await import(${JSON.stringify(STDIO)});` : ''}
    console.log('to stdout');
    process.stdout.write('written\\n');
    console.error('to stderr');`;
  return child(['--input-type=module', '-e', script], ['ignore', 'pipe', 'pipe']);
}

test('a Node process whose output Node would drop, as it does for a pipe in Codex\'s sandbox, writes it once src/stdio.cjs loads', async () => {
  // The condition itself: Node's stream for an fd of unknown type drops what is written to it.
  assert.deepEqual(await blackHoled(false), { out: '', err: '', code: 0 });
  assert.deepEqual(await blackHoled(true), { out: 'to stdout\nwritten\n', err: 'to stderr\n', code: 0 });
});

test('src/stdio.cjs leaves a stream Node knows as it is: a file, and a pipe wherever Node can tell it is one', async (t) => {
  const file = join(tempDir(t), 'out');
  const fd = openSync(file, 'w');
  const names = `const before = process.stdout.constructor.name; require(${JSON.stringify(STDIO_PRELOAD)}); process.stdout.write(before + ' ' + process.stdout.constructor.name + ' ' + Boolean(process.stdout.callboardStdio));`;
  try {
    assert.equal((await child(['-e', names], ['ignore', fd, 'inherit'])).code, 0);
  } finally {
    closeSync(fd);
  }
  assert.equal(readFileSync(file, 'utf8'), 'SyncWriteStream SyncWriteStream false');
  // A pipe: Node's own stream outside the sandbox, src/stdio.cjs's inside it, where Node cannot tell it is a pipe.
  const piped = await child(['-e', names], ['ignore', 'pipe', 'inherit']);
  assert.equal(piped.out, pipesDropOutput() ? 'Writable Writable true' : 'Socket Socket false');
});

test('withStdio adds src/stdio.cjs to NODE_OPTIONS once, after what is there, only where it is needed; a project that strips no types runs with it', async () => {
  const own = `--require=${JSON.stringify(STDIO_PRELOAD)}`;
  const env = withStdio({ PATH: process.env['PATH'] }, true);
  assert.equal(env['NODE_OPTIONS'], own);
  assert.equal(withStdio(env, true), env);
  assert.equal(withStdio({ NODE_OPTIONS: '--import=a.ts' }, true)['NODE_OPTIONS'], `--import=a.ts ${own}`);
  const plain = { PATH: process.env['PATH'] };
  assert.equal(withStdio(plain, false), plain);
  // A check command that runs Node with type stripping off still runs: the preload is plain JavaScript.
  assert.deepEqual(await child(['--no-experimental-strip-types', '-e', 'console.log(1)'], ['ignore', 'pipe', 'pipe'], { NODE_OPTIONS: own }), { out: '1\n', err: '', code: 0 });
});
