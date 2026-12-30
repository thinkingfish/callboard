// What Callboard does with the stripped copies of its sources beside starting
// from them (src/copies.cjs, which says where they are): the options that
// make a child of its own start from them, the copies each lane is given, and
// the removal of old ones.
//
// A lane sees copies of the sources it can already read, the ones in the
// src/ of the checkout it runs callboard from, as they are now, and nothing
// else: not the store itself, which holds text of every checkout that uses
// the home. So that directory is brought up to date before a lane starts, and
// a lane that cannot have it up to date gets none, and strips in memory.
import { createHash, randomUUID } from 'node:crypto';
import { type BigIntStats, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';

interface Copies {
  codeDir(env: NodeJS.ProcessEnv): string;
  copyIn(dir: string, sha: string): string;
  digest(source: Buffer): string;
  on(env: NodeJS.ProcessEnv): boolean;
  ownDir(env: NodeJS.ProcessEnv): string;
  readCopy(file: string, sha: string): string | null;
  strip(source: Buffer): string;
  testCodeDir(env: NodeJS.ProcessEnv): string | null;
  writeCopy(env: NodeJS.ProcessEnv, file: string, sha: string, text: string): void;
}
const copies = createRequire(import.meta.url)('./copies.cjs') as Copies;
export const { ownDir, testCodeDir } = copies;

/** The checkout this Callboard runs from. */
const CHECKOUT = resolve(import.meta.dirname, '..');
export const COPIES_PRELOAD = join(import.meta.dirname, 'copies-preload.cjs');

/**
 * Node's options that make one of Callboard's own programs start from copies.
 * None when the preload is not there, as after a switch to an older branch
 * under a running watcher: Node would not start.
 */
export function copiesArgs(): string[] {
  return existsSync(COPIES_PRELOAD) ? ['--require', COPIES_PRELOAD] : [];
}

/**
 * A worker thread's options: this process's, which it would inherit, less a
 * preload that is no longer there. The launcher names the preload by way of
 * bin/, and Node keeps the option as given, so paths are compared resolved.
 */
export function workerArgs(args: readonly string[] = process.execArgv): string[] {
  if (existsSync(COPIES_PRELOAD)) return [...args];
  const isPreload = (path: string | undefined) => path !== undefined && resolve(path) === COPIES_PRELOAD;
  return args.filter((a, i) => !(a === '--require' && isPreload(args[i + 1])) && !(args[i - 1] === '--require' && isPreload(a)) && !(a.startsWith('--require=') && isPreload(a.slice('--require='.length))));
}

/** Where a checkout's copies for lanes are: own/, which a lane sees, and beside it which checkout it is for. */
function laneDir(checkout: string, env: NodeJS.ProcessEnv): string {
  return join(copies.codeDir(env), 'lanes', createHash('sha256').update(resolve(checkout)).digest('hex').slice(0, 16));
}

/** What a lane that runs callboard from the checkout sees where the store is outside it. */
export const laneCopiesDir = (checkout: string, env: NodeJS.ProcessEnv = process.env): string => join(laneDir(checkout, env), 'own');

/** The .ts files under a directory: files only, so no link leads out of it. */
function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((d) => {
    const at = join(dir, d.name);
    return d.isDirectory() ? sources(at) : d.isFile() && d.name.endsWith('.ts') ? [at] : [];
  });
}

/** The sources' names, sizes, and times: whether to look at them again, never what runs. */
function signature(checkout: string): string {
  return sources(join(checkout, 'src')).map((f) => {
    const s: BigIntStats | undefined = statSync(f, { bigint: true, throwIfNoEntry: false });
    return `${f}\0${s ? `${s.ino} ${s.size} ${s.mtimeNs} ${s.ctimeNs}` : ''}`;
  }).join('\n');
}

/**
 * Brings a checkout's copies for lanes up to date: a copy of each source as it
 * is now, and nothing else. Returns the directory lanes see. Throws when it
 * cannot, as when an old copy cannot be removed: no lane may be given it then.
 */
export function fillLaneCopies(checkout: string = CHECKOUT, env: NodeJS.ProcessEnv = process.env): string {
  const own = laneCopiesDir(checkout, env);
  for (let tries = 0; tries < 5; tries++) {
    const before = signature(checkout);
    fill(checkout, own, env);
    // An edit meanwhile, or another fill that saw it and finished first: what this one wrote may be old.
    if (signature(checkout) === before) return own;
  }
  throw new Error(`the sources in ${join(checkout, 'src')} keep changing`);
}

function fill(checkout: string, own: string, env: NodeJS.ProcessEnv): void {
  const want = new Set<string>();
  for (const f of sources(join(checkout, 'src'))) {
    let source: Buffer;
    try {
      source = readFileSync(f);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') continue;
      throw e;
    }
    const sha = copies.digest(source);
    const at = copies.copyIn(own, sha);
    if (copies.readCopy(at, sha) === null) {
      const stored = copies.copyIn(copies.ownDir(env), sha);
      let text = copies.readCopy(stored, sha);
      if (text === null) {
        try {
          text = copies.strip(source);
        } catch {
          // Half an edit, say. Node says what is wrong when it is run.
          continue;
        }
      }
      copies.writeCopy(env, at, sha, text);
    }
    want.add(at);
  }
  mkdirSync(own, { recursive: true });
  for (const version of readdirSync(own)) {
    const dir = join(own, version);
    if (version !== process.version) rmSync(dir, { recursive: true, force: true });
    else for (const name of readdirSync(dir)) if (!want.has(join(dir, name))) rmSync(join(dir, name), { recursive: true, force: true });
  }
  // Which checkout it is, for the day it is gone.
  const note = join(own, '..', 'checkout');
  if (!existsSync(note)) {
    const tmp = `${note}.${randomUUID()}`;
    writeFileSync(tmp, `${resolve(checkout)}\n`);
    renameSync(tmp, note);
  }
}

/** Writes the store a copy of each source under a checkout's src/ that it lacks, so that processes started together do not each strip them. */
export function fillStore(checkout: string, env: NodeJS.ProcessEnv): void {
  if (!copies.on(env)) return;
  for (const f of sources(join(checkout, 'src'))) {
    const source = readFileSync(f);
    const sha = copies.digest(source);
    const at = copies.copyIn(copies.ownDir(env), sha);
    if (copies.readCopy(at, sha) === null) copies.writeCopy(env, at, sha, copies.strip(source));
  }
}

const DAY_MS = 24 * 3600_000;
/** How long the store keeps a copy after it was written. One still in use is written again by the next start. */
const KEEP_MS = 30 * DAY_MS;

/** Removes what the store no longer needs: old copies, files left half-written, and lanes' copies of a checkout that is gone. */
function removeOld(nowMs: number, env: NodeJS.ProcessEnv): void {
  const code = copies.codeDir(env);
  const list = (d: string) => (existsSync(d) ? readdirSync(d).map((n) => join(d, n)) : []);
  const olderThan = (f: string, ms: number) => nowMs - (statSync(f, { throwIfNoEntry: false })?.mtimeMs ?? nowMs) > ms;
  for (const version of list(join(code, 'own'))) {
    for (const f of list(version)) if (olderThan(f, KEEP_MS)) rmSync(f, { force: true });
  }
  for (const f of list(join(code, 'tmp'))) if (olderThan(f, DAY_MS)) rmSync(f, { force: true });
  for (const d of list(join(code, 'lanes'))) {
    const note = join(d, 'checkout');
    if (existsSync(note) && !existsSync(readFileSync(note, 'utf8').trim())) rmSync(d, { recursive: true, force: true });
  }
}

const seen = new Map<string, string>();
const removed = new Map<string, number>();

/**
 * A pass's part: once a checkout's lanes have copies, keeps them up to date
 * when a source changed, so that running lanes see no old text and find the
 * new copies; and once a day removes old ones. A test run's shared directory
 * is left alone: its tests move their clocks by months.
 */
export function copiesPass(nowMs: number, checkout: string = CHECKOUT, env: NodeJS.ProcessEnv = process.env): void {
  if (!copies.on(env)) return;
  const code = copies.codeDir(env);
  const lanes = laneDir(checkout, env);
  if (existsSync(lanes)) {
    const sig = signature(checkout);
    if (seen.get(lanes) !== sig) {
      fillLaneCopies(checkout, env);
      seen.set(lanes, sig);
    }
  }
  if (copies.testCodeDir(env) || !existsSync(code) || nowMs - (removed.get(code) ?? -Infinity) < DAY_MS) return;
  removed.set(code, nowMs);
  removeOld(nowMs, env);
}

/** Whether lanes are given copies at all. */
export const copiesOn = (env: NodeJS.ProcessEnv = process.env): boolean => copies.on(env);
