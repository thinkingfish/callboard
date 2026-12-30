// Loaded first (node --import) into each test file's process that test/run.ts
// starts, and through NODE_OPTIONS into every Node process a unit or CLI file
// starts: it records which of the project's files the test opens, lists, or
// looks for, and which modules it loads, in the directory
// CALLBOARD_TEST_READS names, so that test/reads.ts can tell a test that
// reads what check-scope.json does not say it reads. The quick check leaves
// tests out by what that declaration says.
//
// What it sees: node:fs calls that take a path, modules (as the loader
// resolves them), and what a process starts: each argument that is a path of
// the project, and git run in the project with a command that shows what
// files hold. What it does not see: the files another program opens by names
// it was not given on its command line, and anything a Node process does that
// was started with an environment of its own, without these variables.
//
// A process of a test names the test file in CALLBOARD_TEST_READS_FILE, which
// the processes it starts inherit. Each path is written once, as it is first
// seen, so a process a signal ends has written all it read. It must change
// nothing a test can notice but these variables: a record that cannot be
// written is left out.
import cp from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import { registerHooks, syncBuiltinESMExports } from 'node:module';
import { join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { threadId } from 'node:worker_threads';

const DIR = process.env['CALLBOARD_TEST_READS'];
const ROOT = process.env['CALLBOARD_TEST_READS_ROOT'];
const FILE_VAR = 'CALLBOARD_TEST_READS_FILE';
if (DIR && ROOT && !process.env[FILE_VAR] && process.env['NODE_TEST_CONTEXT'] && process.argv[1]?.endsWith('.ts')) process.env[FILE_VAR] = relative(ROOT, resolve(process.argv[1]));
const FILE = process.env[FILE_VAR];

/** The git commands that show no file's text: names and commits only, or nothing. */
const GIT_NAMES = new Set(['init', 'rev-parse', 'ls-files', 'status', 'config', 'symbolic-ref', 'merge-base', 'rev-list', 'branch', 'remote', 'check-ignore', 'version', '--version']);

if (DIR && ROOT && FILE) {
  const { appendFileSync, statSync } = fs;
  const out = join(DIR, `${process.pid}-${threadId}-${randomBytes(4).toString('hex')}`);
  const seen = new Set<string>();
  const top = ROOT + sep;
  let writing = false;
  const note = (entry: string) => {
    if (seen.has(entry)) return;
    seen.add(entry);
    try {
      appendFileSync(out, `${seen.size === 1 ? `${JSON.stringify(FILE)}\n` : ''}${JSON.stringify(entry)}\n`);
    } catch {
      /* the run's directory is gone */
    }
  };
  /** A path of the project as test/reads.ts reads it, or null: not of the project, or git's or npm's own. A directory ends in a slash. */
  const inProject = (p: unknown): string | null => {
    const path = p instanceof URL ? (p.protocol === 'file:' ? fileURLToPath(p) : null) : Buffer.isBuffer(p) ? p.toString() : typeof p === 'string' ? p : null;
    // An empty path names nothing; resolve would make it the working directory.
    if (!path) return null;
    // The cheap way out for the many paths elsewhere: an absolute path is resolved only when it is under the project.
    const abs = path.startsWith('/') && !path.startsWith(top) && !path.includes('..') ? path : resolve(path);
    if (abs === ROOT) return '';
    if (!abs.startsWith(top)) return null;
    const rel = abs.slice(top.length);
    return /(?:^|\/)(?:\.git|node_modules)(?:\/|$)/.test(rel) ? null : rel;
  };
  /** What is at a path, if anything: a word that could name no file (one too long, say) names none. */
  const there = (abs: string) => {
    try {
      return statSync(abs, { throwIfNoEntry: false });
    } catch {
      return undefined;
    }
  };
  const isDir = (rel: string) => there(join(ROOT, rel))?.isDirectory() ?? false;
  /** Runs a recording, once at a time: the calls it makes itself are not the test's. */
  const recording = (fn: () => void) => {
    if (writing) return;
    writing = true;
    try {
      fn();
    } catch {
      /* what the call makes of such a path or command is its own */
    } finally {
      writing = false;
    }
  };
  const isRead = (p: unknown, list: boolean) => {
    const rel = inProject(p);
    if (rel === null) return;
    if (list) note(rel === '' ? './' : `${rel}/`);
    else if (!seen.has(rel) && !isDir(rel)) note(rel);
  };
  /** Records a path a call was given: its directory's listing for `list`, a file otherwise (a directory only looked for is nothing). */
  const path = (p: unknown, list = false) => recording(() => isRead(p, list));

  type Fn = (...a: unknown[]) => unknown;
  const wrap = (o: object, name: string, before: (a: unknown[]) => void) => {
    const at = o as Record<string, Fn>;
    const real = at[name];
    if (typeof real !== 'function') return;
    const fn = function (this: unknown, ...a: unknown[]) {
      before(a);
      return Reflect.apply(real, this, a);
    };
    // Its own properties too (util.promisify's custom one, exec's and exists'), and its name and length.
    Object.defineProperties(fn, Object.getOwnPropertyDescriptors(real));
    at[name] = fn;
  };
  const one = (a: unknown[]) => path(a[0]);
  const list = (a: unknown[]) => path(a[0], true);
  for (const n of ['open', 'readFile', 'stat', 'lstat', 'access', 'copyFile']) {
    wrap(fs, n, one);
    wrap(fs, `${n}Sync`, one);
    wrap(fs.promises, n, one);
  }
  for (const n of ['exists', 'existsSync', 'createReadStream', 'openAsBlob']) wrap(fs, n, one);
  for (const n of ['readdir', 'opendir', 'cp']) {
    // cp of a file, and of a directory, reads what is under it.
    const how = n === 'cp' ? (a: unknown[]) => path(a[0], isDir(inProject(a[0]) ?? '')) : list;
    wrap(fs, n, how);
    wrap(fs, `${n}Sync`, how);
    wrap(fs.promises, n, how);
  }

  const preload = `--import=${import.meta.url}`;
  const traced = (env: NodeJS.ProcessEnv) => !!env['CALLBOARD_TEST_READS'] && !!env['NODE_OPTIONS']?.includes(preload);
  const tracedEnv = (env: NodeJS.ProcessEnv): NodeJS.ProcessEnv => ({
    CALLBOARD_TEST_READS: DIR, CALLBOARD_TEST_READS_ROOT: ROOT, [FILE_VAR]: FILE, ...env, NODE_OPTIONS: env['NODE_OPTIONS']?.includes(preload) ? env['NODE_OPTIONS'] : `${env['NODE_OPTIONS'] ? `${env['NODE_OPTIONS']} ` : ''}${preload}`,
  });

  /** Records what a started command is given: its arguments that are paths of the project, and the whole of it for git showing what files hold. */
  const command = (cmd: unknown, args: unknown[] | null, opts: { cwd?: unknown } | undefined) => {
    if (typeof cmd !== 'string') return;
    const cwd = opts?.cwd instanceof URL ? fileURLToPath(opts.cwd) : typeof opts?.cwd === 'string' ? opts.cwd : process.cwd();
    // A shell's script (exec's command, or what follows -c) is read word by word; any other argument is one path, or an
    // option's after its equals sign. Text a program is given, a hook's payload say, may name files and commands and read none.
    const script = (w: string) => [w, ...w.split(/[\s'"=;|&<>()]+/)];
    const argv = (args ?? []).filter((x): x is string => typeof x === 'string');
    const scripts = args ? argv.filter((_, k) => /^-\w*c$/.test(argv[k - 1] ?? '')).flatMap(script) : script(cmd);
    const words = [cmd, ...argv.flatMap((w) => (/^--[\w-]+=/.test(w) ? [w.slice(w.indexOf('=') + 1)] : [w])), ...scripts];
    // git itself, or in a script.
    const git = words.findIndex((w, k) => (k === 0 || k >= words.length - scripts.length) && /(?:^|\/)git$/.test(w));
    let at = resolve(cwd);
    let i = git + 1;
    for (; git >= 0 && i < words.length && words[i]!.startsWith('-') && words[i] !== '--version'; i++) {
      if (words[i] === '-C') at = resolve(at, words[++i] ?? '.');
      else if (words[i] === '-c') i++;
    }
    const sub = git < 0 ? null : words[i] ?? '';
    // Node, and Callboard, record what they read themselves; their arguments, and those of a git that only names files, are words.
    const own = cmd === process.execPath || cmd === 'node' || resolve(cwd, cmd) === join(ROOT, 'bin', 'callboard') || (git === 0 && GIT_NAMES.has(sub!));
    for (const w of own ? [cmd] : words) {
      if (!w || w.startsWith('-')) continue;
      const abs = resolve(cwd, w);
      if (abs === ROOT || !abs.startsWith(top)) continue;
      if (there(abs)) isRead(abs, isDir(abs.slice(top.length)));
    }
    // With no command, git is only a word of a script (command -v git).
    if (!sub) return;
    // A clone reads the repository it is given, wherever it runs.
    if (sub === 'clone') {
      if (words.some((w) => w.includes('/') || w === '.' ? resolve(at, w.replace(/^file:\/\//, '')).replace(/\/\.git$/, '') === ROOT : false)) note('git clone');
      return;
    }
    // A repository inside the project's directory but not its own (a test's) has a .git of its own on the way up.
    if ((at === ROOT || at.startsWith(top)) && !GIT_NAMES.has(sub)) {
      for (let d = at; d !== ROOT; d = resolve(d, '..')) if (there(join(d, '.git'))) return;
      note(`git ${sub}`);
    }
  };
  const started = (a: unknown[], shell: boolean) => recording(() => {
    const at = a.findIndex((x, i) => i > 0 && x && typeof x === 'object' && !Array.isArray(x));
    const opts = (at < 0 ? undefined : a[at]) as { cwd?: unknown; env?: NodeJS.ProcessEnv } | undefined;
    // A process given an environment of its own still records: a copy of its options, with these variables back. A Node
    // told to strip no types could not load this file.
    const plain = Array.isArray(a[1]) && a[1].some((x) => /^--no-(?:experimental-)?strip-types$/.test(String(x)));
    if (opts?.env && !plain && !traced(opts.env)) a[at] = { ...opts, env: tracedEnv(opts.env) };
    command(a[0], Array.isArray(a[1]) ? a[1] : shell ? null : [], opts);
  });
  for (const n of ['spawn', 'spawnSync', 'execFile', 'execFileSync', 'exec', 'execSync', 'fork']) wrap(cp, n, (a) => started(a, n === 'exec' || n === 'execSync'));
  syncBuiltinESMExports();

  // The script Node runs. With -e or -p there is none, and the first argument is only a word.
  const evaluated = process.execArgv.some((a) => /^(?:-e|-p|-pe|--eval|--print)(?:=|$)/.test(a));
  if (process.argv[1] && !evaluated) recording(() => { if (there(process.argv[1]!)) isRead(process.argv[1], false); });
  registerHooks({
    resolve(specifier, context, next) {
      const r = next(specifier, context);
      if (r.url.startsWith('file:')) path(fileURLToPath(r.url));
      return r;
    },
  });
}
