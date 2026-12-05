// What lets Callboard's processes and the suite run in an agent's sandbox
// (I191): src/spawn.ts's synchronous spawns, and the check that every one goes
// through them; and src/stdio.ts, which gives a Node process the output Node
// cannot give it there.
import { spawn, type SpawnSyncOptions } from 'node:child_process';
import { once } from 'node:events';
import { pathToFileURL } from 'node:url';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, readlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { execFileSync, spawnSync } from '../src/spawn.ts';
import { withStdio } from '../src/stdio.ts';
import { ROOT } from './helpers.ts';

/** The files that may take execFileSync, spawnSync, or execSync from node:child_process: the helper, the test helper that counts its calls, and this file, whose patterns name them. */
const ALLOWED = new Set(['src/spawn.ts', 'test/thread-reads.ts', 'test/sandbox-io.test.ts']);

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
    for (const m of text.matchAll(/import\s+([^;]*?)\s+from\s+'(?:node:)?child_process'/g)) {
      const clause = m[1]!.trim();
      if (clause.startsWith('type ')) continue; // types only: nothing to call
      // A default or namespace import reaches every function; named imports must leave the synchronous ones out.
      if (!clause.startsWith('{') || /\b(execFileSync|spawnSync|execSync)\b/.test(clause)) offenders.push(`${f}: import ${clause}`);
    }
    if (/require\(\s*['"](?:node:)?child_process['"]\s*\)/.test(text)) offenders.push(`${f}: require('child_process')`);
  }
  assert.deepEqual(offenders, [], 'import execFileSync and spawnSync from src/spawn.ts instead: Codex\'s sandbox fails a synchronous spawn whose standard input is a pipe');
});

/** Where a child's standard input leads, as readlink(1) reads it. */
const stdinOf = (opts: Omit<SpawnSyncOptions, 'encoding'> = {}) => spawnSync('readlink', ['/proc/self/fd/0'], { ...opts, encoding: 'utf8' }).stdout.trim();

test('a synchronous spawn with no input reads /dev/null, whatever stdio says of the other streams', () => {
  assert.equal(stdinOf(), '/dev/null');
  assert.equal(stdinOf({ stdio: 'pipe' }), '/dev/null');
  assert.equal(stdinOf({ stdio: ['pipe', 'pipe', 'ignore'] }), '/dev/null');
  assert.equal(stdinOf({ input: '' }), '/dev/null');
  assert.equal(execFileSync('readlink', ['/proc/self/fd/0'], { encoding: 'utf8' }).trim(), '/dev/null');
  // Arguments may be left out, as node:child_process allows.
  assert.equal(spawnSync('true', { encoding: 'utf8' }).status, 0);
  assert.equal(execFileSync('pwd', { cwd: '/', encoding: 'utf8' }).trim(), '/');
});

test('a synchronous spawn with input reads it from a file, which is gone once the call returns', () => {
  const before = readdirSync(tmpdir()).filter((f) => f.startsWith(`callboard-stdin-${process.pid}-`));
  assert.equal(execFileSync('cat', [], { input: 'hello\n', encoding: 'utf8' }), 'hello\n');
  assert.equal(spawnSync('cat', [], { input: Buffer.from('bytes'), encoding: 'utf8' }).stdout, 'bytes');
  // Standard input is a file, not a pipe.
  assert.match(stdinOf({ input: 'x' }), /callboard-stdin-.*\(deleted\)$/);
  // A child that fails still has its input closed after it.
  assert.equal(spawnSync('sh', ['-c', 'cat; exit 3'], { input: 'in', encoding: 'utf8' }).status, 3);
  assert.deepEqual(readdirSync(tmpdir()).filter((f) => f.startsWith(`callboard-stdin-${process.pid}-`)), before);
});

test('a caller that chooses its standard input keeps it', () => {
  assert.equal(stdinOf({ stdio: ['ignore', 'pipe', 'pipe'] }), '/dev/null');
  assert.equal(stdinOf({ stdio: ['inherit', 'pipe', 'pipe'] }), readlinkSync('/proc/self/fd/0'));
});

const STDIO = pathToFileURL(`${ROOT}/src/stdio.ts`).href;

/**
 * Runs a Node child whose standard output and error are pipes, as a sandboxed
 * one is: with Node's stream that drops every write in place of each, before
 * src/stdio.ts loads (stdio true) or with nothing to replace it. Resolves with
 * what the parent read.
 */
async function blackHoled(stdio: boolean): Promise<{ out: string; err: string; code: number | null }> {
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
  // Without the run's NODE_OPTIONS, which would load src/stdio.ts before the script puts Node's stream back.
  const env = { ...process.env };
  delete env['NODE_OPTIONS'];
  const child = spawn(process.execPath, ['--input-type=module', '-e', script], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  let err = '';
  child.stdout.on('data', (d) => (out += d));
  child.stderr.on('data', (d) => (err += d));
  const [code] = (await once(child, 'close')) as [number | null];
  return { out, err, code };
}

test('a Node process whose output Node would drop, as it does for a pipe in Codex\'s sandbox, writes it once src/stdio.ts loads', async () => {
  // The condition itself: Node's stream for an fd of unknown type drops what is written to it.
  assert.deepEqual(await blackHoled(false), { out: '', err: '', code: 0 });
  assert.deepEqual(await blackHoled(true), { out: 'to stdout\nwritten\n', err: 'to stderr\n', code: 0 });
});

test('outside a sandbox src/stdio.ts changes nothing, and withStdio adds it to NODE_OPTIONS once, after what is there', async () => {
  const env = withStdio({ PATH: process.env['PATH'] });
  assert.equal(env['NODE_OPTIONS'], `--import=${STDIO}`);
  assert.equal(withStdio(env), env);
  assert.equal(withStdio({ NODE_OPTIONS: '--import=a.ts' })['NODE_OPTIONS'], `--import=a.ts --import=${STDIO}`);
  // A pipe outside the sandbox keeps Node's own stream for it.
  const child = spawn(process.execPath, ['-e', 'console.log(process.stdout.constructor.name)'], { env: withStdio(process.env), stdio: ['ignore', 'pipe', 'inherit'] });
  let out = '';
  child.stdout.on('data', (d) => (out += d));
  await once(child, 'close');
  assert.equal(out, 'Socket\n');
});
