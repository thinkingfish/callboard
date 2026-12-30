// Stripped copies of the sources, so a start does not strip the types from a
// hundred files again. bin/callboard loads src/copies-preload.cjs first,
// which registers a load hook: for each .ts file of this checkout's src/ and
// test/, it reads the source, takes its SHA-256, and gives Node the copy of
// that name, or strips the source and writes the copy. The name is the
// content, so a copy is never of an older source, whatever its times say. The
// module keeps its source's URL, so nothing that depends on a file's path,
// line, or column changes.
//
// Copies are under <Callboard home>/code/ (codeDir):
//   own/<node version>/<sha256>.js   from every checkout that uses this home.
//                                    No lane sees it: a copy keeps its
//                                    source's comments and strings.
//   lanes/<checkout>/own/            what a lane sees, read-only, where own/
//                                    is outside (src/copies.ts fills it).
//   tmp/                             files being written, renamed when whole.
//
// Anything that goes wrong here leaves the file to Node, which strips it as
// it does without this. Plain CommonJS: a TypeScript file would itself be
// stripped on each start. CALLBOARD_CODE_COPIES=off turns the copies off.
'use strict';
const { hash, randomBytes } = require('node:crypto');
const { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } = require('node:fs');
const nodeModule = require('node:module');
const { homedir } = require('node:os');
const { dirname, join, resolve, sep } = require('node:path');
const { fileURLToPath, pathToFileURL } = require('node:url');

/** Whether copies are used at all. */
const on = (env) => env.CALLBOARD_CODE_COPIES !== 'off' && typeof nodeModule.registerHooks === 'function' && typeof nodeModule.stripTypeScriptTypes === 'function';

/** The directory CALLBOARD_CODE_DIR names, for a test run's processes to share: only one inside a test run's own (insideTestRoot in src/clock.ts); null otherwise. */
function testCodeDir(env) {
  if (!env.CALLBOARD_CODE_DIR) return null;
  const dir = resolve(env.CALLBOARD_CODE_DIR);
  const root = env.CALLBOARD_TEST_TMP;
  return (root && dir.startsWith(resolve(root) + sep)) || dir.split(sep).slice(0, -1).some((part) => part.startsWith('cb-run-')) ? dir : null;
}

/** Where copies are kept: code/ in the Callboard home (callboardHome in src/paths.ts). */
const codeDir = (env) => testCodeDir(env) ?? join(env.CALLBOARD_HOME ?? join(homedir(), '.local', 'share', 'callboard'), 'code');

/** The directory the loader reads and writes; in a lane, the lane's own is bound there. */
const ownDir = (env) => join(codeDir(env), 'own');

const digest = (source) => hash('sha256', source, 'hex');

/** A copy's place in a directory of copies. */
const copyIn = (dir, sha) => join(dir, process.version, `${sha}.js`);

/** How a whole copy ends. One cut short by a full disk or a power loss does not. */
const ending = (sha) => `\n//# callboard-copy=${sha}\n`;

/** The stripped text of a copy, or null when it is not there, not whole, or cannot be read. */
function readCopy(file, sha) {
  try {
    const text = readFileSync(file, 'utf8');
    const end = ending(sha);
    return text.endsWith(end) ? text.slice(0, -end.length) : null;
  } catch {
    return null;
  }
}

/** Writes a copy whole: to a file of its own in tmp/, then renamed. Throws when it cannot. */
function writeCopy(env, file, sha, text) {
  const code = codeDir(env);
  // The home is made by the command that needs it, never for copies.
  if (!existsSync(dirname(code))) throw new Error(`${dirname(code)} does not exist`);
  mkdirSync(code, { recursive: true, mode: 0o700 });
  mkdirSync(join(code, 'tmp'), { recursive: true });
  mkdirSync(dirname(file), { recursive: true });
  const tmp = join(code, 'tmp', `${process.pid}-${randomBytes(6).toString('hex')}`);
  try {
    writeFileSync(tmp, text + ending(sha), { flag: 'wx' });
    renameSync(tmp, file);
  } catch (e) {
    rmSync(tmp, { force: true });
    throw e;
  }
}

const strip = (source) => nodeModule.stripTypeScriptTypes(source.toString('utf8'));

let writable = true;

/** A source's stripped text: its copy's, or stripped now, and written for the next start where that can be done. */
function stripped(env, source) {
  const sha = digest(source);
  const file = copyIn(ownDir(env), sha);
  const copy = readCopy(file, sha);
  if (copy !== null) return copy;
  const text = strip(source);
  if (writable) {
    try {
      writeCopy(env, file, sha, text);
    } catch {
      // As in a lane: no use trying again for each of the other files.
      writable = false;
    }
  }
  return text;
}

/** Registers the load hook, in this process or worker thread. */
function register(env = process.env) {
  if (!on(env)) return;
  const root = dirname(__dirname);
  const [src, tests, fixtures] = ['src', 'test', 'test/fixtures'].map((d) => `${pathToFileURL(join(root, d)).href}/`);
  nodeModule.registerHooks({
    load(url, context, next) {
      // A fixture may be a project of its own, with modules of another kind.
      if (url.endsWith('.ts') && (url.startsWith(src) || (url.startsWith(tests) && !url.startsWith(fixtures)))) {
        let source = null;
        try {
          source = stripped(env, readFileSync(fileURLToPath(url)));
        } catch {
          /* Node loads it, and says what is wrong with it */
        }
        // The line Node adds to what it strips, so that a module is the same text, and coverage the same map, either way.
        if (source !== null) return { format: 'module', source: `${source}\n\n//# sourceURL=${url}`, shortCircuit: true };
      }
      return next(url, context);
    },
  });
}

module.exports = { codeDir, copyIn, digest, on, ownDir, readCopy, register, strip, testCodeDir, writeCopy };
