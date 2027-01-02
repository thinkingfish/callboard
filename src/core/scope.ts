// A change's blast radius: which check it needs, from the paths it touches
// against its merge base. The pure rules: the repository's declaration
// (check-scope.json), the class each path falls in, the coverage map and
// what it says a change runs, and how a need reads. Git and the files are
// read in src/scope.ts.
//
// A path falls in the first class of the declaration whose patterns take it
// in. A class's check is one of:
//
// - full: the path always needs the full check (the test runner, the engine);
// - quick: no end-to-end file can notice it (docs, the console page, a unit
//   or CLI test, which the quick check always runs);
// - self: the path is an end-to-end file, which the quick check runs itself;
// - map: the coverage map says which end-to-end files ran the changed code.
//
// A path no class takes in needs the full check, and so does a mapped path
// the map cannot speak for: no map, a map recorded for other code, a file
// new since. The need is the quick check with the end-to-end files the
// paths give, or the full check when any path needs it or the files are
// every end-to-end file there is.
//
// The quick check runs every unit and CLI file besides, but for those the
// declaration says cannot notice the change: a quick class may name the only
// tests that read its paths, and a set of tests kept apart (the test tools'
// own) names all they cover, and runs only for a change that touches it. No
// list of these goes stale silently: a run of the tests fails when one of
// them reads what the declaration does not say it reads (test/reads.ts).

/** The declaration's file, at the repository's top. */
export const SCOPE_FILE = 'check-scope.json';

/** The directory a repository keeps its engineering journal in, from its top. */
export const JOURNAL = 'docs/journal';

export type ClassCheck = 'full' | 'quick' | 'self' | 'map';

export interface PathClass {
  name: string;
  check: ClassCheck;
  /** Globs (`*` within a directory, `**` across them, `?`), each prefixed with `!` to leave paths out. */
  paths: string[];
  /**
   * On a quick class: the only unit and CLI files that read its paths, so a
   * change to nothing else runs no other. Without it, a change to its paths
   * runs every one.
   */
  tests?: string[];
}

/** Tests set apart: unit and CLI files the quick check runs only when a change touches what they cover, or them. */
export interface TestSet {
  name: string;
  tests: string[];
  /** Globs of every file the tests read or load, themselves aside. A directory with a slash after it, or a glob of some, says only that they list it, whatever is in it. */
  covers: string[];
}

/** Changed paths that say something of a change to the workspace's advisor: a kind of path, by name. */
export interface AdvisorClass {
  name: string;
  paths: string[];
}

/** Which changes the repository wants the advisor to read, and which not, by path (src/core/routing.ts). */
export interface AdvisorPaths {
  /** A change to any of these paths is read. */
  read: AdvisorClass[];
  /** A change to nothing but these is not, unless something else asks for a read. */
  skip: AdvisorClass[];
}

/** What a repository declares about its quick check: the command, which takes end-to-end files as arguments, and its path classes. */
export interface ScopeDecl {
  quick: string;
  /** Globs of the unit and CLI files, which the quick check runs whatever changed unless the rule leaves them out; without them it leaves none out. */
  unit?: string[];
  apart?: TestSet[];
  /** Where CI runs the full check, the quick command picks its own files, a guess at what bears on what changed since the last pass, and tells callboard check (CALLBOARD_CHECK_PICK). */
  picks?: true;
  classes: PathClass[];
  /** Which changes the advisor reads. */
  advisor?: AdvisorPaths;
}

const CHECKS: ClassCheck[] = ['full', 'quick', 'self', 'map'];

/** The declaration in a check-scope.json's text, or why it is not one. */
export function parseScopeDecl(text: string): ScopeDecl | { error: string } {
  let j: unknown;
  try {
    j = JSON.parse(text);
  } catch (e) {
    return { error: `${SCOPE_FILE} is not JSON: ${(e as Error).message}` };
  }
  const o = j as { quick?: unknown; unit?: unknown; apart?: unknown; picks?: unknown; classes?: unknown; advisor?: unknown };
  const strings = (v: unknown): v is string[] => Array.isArray(v) && v.every((p) => typeof p === 'string');
  if (!o || typeof o !== 'object' || typeof o.quick !== 'string' || !o.quick.trim()) return { error: `${SCOPE_FILE} names no quick command ("quick")` };
  if (!Array.isArray(o.classes)) return { error: `${SCOPE_FILE} has no "classes" list` };
  if (o.unit !== undefined && !strings(o.unit)) return { error: `${SCOPE_FILE}: "unit" is a list of globs` };
  const isSet = (v: unknown): v is TestSet => {
    const a = v as Partial<TestSet> | null;
    return !!a && typeof a.name === 'string' && strings(a.tests) && strings(a.covers);
  };
  if (o.apart !== undefined && !(Array.isArray(o.apart) && o.apart.every(isSet))) return { error: `${SCOPE_FILE}: "apart" is a list of sets of tests, each with a "name", its "tests", and the globs of what they read ("covers")` };
  const apart = (o.apart as TestSet[] | undefined)?.map((a) => ({ name: a.name, tests: a.tests, covers: a.covers }));
  const advisor = advisorPaths(o.advisor);
  if (advisor === null) return { error: `${SCOPE_FILE}: "advisor" has lists of classes, "read" and "skip", each class with a "name" and a "paths" list of globs` };
  const classes: PathClass[] = [];
  for (const c of o.classes as unknown[]) {
    const k = c as Partial<PathClass>;
    if (!k || typeof k.name !== 'string' || !CHECKS.includes(k.check as ClassCheck) || !strings(k.paths)) {
      return { error: `${SCOPE_FILE}: each class has a "name", a "check" (${CHECKS.join(', ')}), and a "paths" list of globs` };
    }
    if (k.tests !== undefined && (!strings(k.tests) || k.check !== 'quick')) return { error: `${SCOPE_FILE}: "tests" is a list of test files, on a class whose check is quick (${k.name})` };
    classes.push({ name: k.name, check: k.check as ClassCheck, paths: k.paths, ...(k.tests ? { tests: k.tests } : {}) });
  }
  return { quick: o.quick.trim(), ...(o.unit ? { unit: o.unit } : {}), ...(apart ? { apart } : {}), ...(o.picks === true ? { picks: true as const } : {}), classes, ...(advisor ? { advisor } : {}) };
}

/** The declaration's "advisor" part: undefined when there is none, null when it cannot be read. */
function advisorPaths(v: unknown): AdvisorPaths | undefined | null {
  if (v === undefined) return undefined;
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const { read = [], skip = [] } = v as { read?: unknown; skip?: unknown };
  const isClass = (c: unknown): c is AdvisorClass => {
    const k = c as Partial<AdvisorClass> | null;
    return !!k && typeof k.name === 'string' && Array.isArray(k.paths) && k.paths.every((p) => typeof p === 'string');
  };
  if (!Array.isArray(read) || !Array.isArray(skip) || ![...read, ...skip].every(isClass)) return null;
  const pick = (cs: AdvisorClass[]) => cs.map((c) => ({ name: c.name, paths: c.paths }));
  return { read: pick(read as AdvisorClass[]), skip: pick(skip as AdvisorClass[]) };
}

/** A glob as a regular expression over a repository-relative path. */
export function globRe(glob: string): RegExp {
  let re = '';
  for (let i = 0; i < glob.length; i++) {
    const ch = glob[i]!;
    if (ch === '*' && glob[i + 1] === '*') {
      // `**/` takes in no directory or any; a trailing `**` anything below.
      if (glob[i + 2] === '/') {
        re += '(?:.*/)?';
        i += 2;
      } else {
        re += '.*';
        i += 1;
      }
    } else if (ch === '*') re += '[^/]*';
    else if (ch === '?') re += '[^/]';
    else re += ch.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${re}$`);
}

/** True when the class's patterns take the path in: one pattern does and no `!` pattern leaves it out. */
export function inClass(path: string, c: PathClass): boolean {
  return matches(path, c.paths);
}

/** Whether a unit or CLI file, as the declaration names them. */
export function isUnit(path: string, decl: ScopeDecl): boolean {
  return decl.unit !== undefined && matches(path, decl.unit);
}

/** True when a pattern of the list takes the path in and no `!` pattern of it leaves the path out. */
export function matches(path: string, globs: string[]): boolean {
  const pos = globs.filter((p) => !p.startsWith('!'));
  const neg = globs.filter((p) => p.startsWith('!')).map((p) => p.slice(1));
  return pos.some((p) => globRe(p).test(path)) && !neg.some((p) => globRe(p).test(path));
}

/** The first class that takes the path in, or null. */
export function classOf(path: string, decl: ScopeDecl): PathClass | null {
  return decl.classes.find((c) => inClass(path, c)) ?? null;
}

/** A span of a file's text at the merge base, in UTF-16 offsets as V8 counts them; start === end is a point (an insertion). */
export interface Span {
  start: number;
  end: number;
}

/** One path a change touches: added, modified, or deleted (a rename is a deletion and an addition). */
export interface Change {
  path: string;
  status: 'A' | 'M' | 'D';
  /** For a modified file, the spans of its base text the change replaces; null for the whole file. */
  spans: Span[] | null;
}

/** A hunk of `git diff -U0`, in the base's lines: count lines from start (1-based), or an insertion after line start when count is 0. */
export interface Hunk {
  start: number;
  count: number;
}

/** Each file's hunks in `git diff -U0` output, by its path in the base. A binary file has none, and is marked. */
export function parseHunks(diff: string): Map<string, { hunks: Hunk[]; binary: boolean }> {
  const out = new Map<string, { hunks: Hunk[]; binary: boolean }>();
  let cur: { hunks: Hunk[]; binary: boolean } | null = null;
  for (const line of diff.split('\n')) {
    const head = /^diff --git a\/(.*) b\/.*$/.exec(line);
    if (head) {
      cur = { hunks: [], binary: false };
      out.set(head[1]!, cur);
      continue;
    }
    if (!cur) continue;
    if (line.startsWith('Binary files ')) cur.binary = true;
    const h = /^@@ -(\d+)(?:,(\d+))? \+\d+(?:,\d+)? @@/.exec(line);
    if (h) cur.hunks.push({ start: Number(h[1]), count: h[2] === undefined ? 1 : Number(h[2]) });
  }
  return out;
}

/** The spans of text the hunks replace: whole lines, from the start of the first to the start of the line after the last; an insertion is the point where its line would go. */
export function hunkSpans(text: string, hunks: Hunk[]): Span[] {
  const starts = [0];
  for (let i = 0; i < text.length; i++) if (text[i] === '\n') starts.push(i + 1);
  const at = (line: number) => (line - 1 < starts.length ? starts[line - 1]! : text.length);
  return hunks.map((h) => (h.count === 0 ? { start: at(h.start + 1), end: at(h.start + 1) } : { start: at(h.start), end: at(h.start + h.count) }));
}

/**
 * The coverage map a full run records (test/coverage.ts): for each file the
 * end-to-end tier loaded, each function V8 knew of, as [start, end, the
 * indices in tests of the files that ran it]. The first function of a file
 * is its top level, which every file that loaded it ran. incomplete names
 * the test files whose coverage the map cannot vouch for: a process of the
 * file ended while code it ran was not yet written, or the file's own
 * process wrote nothing. A change to mapped code runs them all.
 *
 * Version 2: version 1 maps (never on main) counted a process a signal ended
 * as complete, and are not read.
 */
export interface CoverageMap {
  version: 2;
  /** The commit the map was recorded on, and its fingerprint (see src/scope.ts). */
  commit?: string;
  fingerprint?: string;
  tests: string[];
  incomplete: string[];
  /** The test files a process of which a signal ended while all it had run was written (informational: the map counts them complete). */
  cut?: string[];
  files: Record<string, [number, number, number[]][]>;
}

/** The map as read for a change's base: usable, or why not. */
export type MapState = { kind: 'ok'; map: CoverageMap } | { kind: 'none'; why: string };

/** The structure of a map read from JSON, or null when it is not one. */
export function asCoverageMap(j: unknown): CoverageMap | null {
  const m = j as Partial<CoverageMap>;
  if (!m || m.version !== 2 || !Array.isArray(m.tests) || !Array.isArray(m.incomplete) || !m.files || typeof m.files !== 'object') return null;
  for (const fns of Object.values(m.files)) {
    if (!Array.isArray(fns) || !fns.every((f) => Array.isArray(f) && typeof f[0] === 'number' && typeof f[1] === 'number' && Array.isArray(f[2]))) return null;
  }
  return m as CoverageMap;
}

/**
 * The functions a span changes: each function the span reaches into, unless
 * the span lies wholly inside one function nested in it (the change is that
 * function's, not its parent's). A point outside every function but the top
 * level changes the top level.
 */
export function changedFunctions(fns: [number, number, number[]][], s: Span): [number, number, number[]][] {
  const point = s.start === s.end;
  const reaches = (f: [number, number, number[]]) => (point ? f[0] < s.start && s.start < f[1] : f[0] < s.end && s.start < f[1]);
  const holds = (f: [number, number, number[]]) => (point ? f[0] < s.start && s.start < f[1] : f[0] <= s.start && s.end <= f[1]);
  const within = (g: [number, number, number[]], f: [number, number, number[]]) => g !== f && f[0] <= g[0] && g[1] <= f[1] && (g[0] !== f[0] || g[1] !== f[1]);
  const hit = fns.filter(reaches);
  const out = hit.filter((f) => !hit.some((g) => within(g, f) && holds(g)));
  return out.length || !fns.length ? out : [fns[0]!];
}

/**
 * The check a change needs. A quick need names the end-to-end files to run,
 * and the unit and CLI files it need not run (left), when there are any; of a
 * run, the ones it left out. Of a run too, ci: the change needs the full
 * check, which CI runs (check.full), and this ran what its author named.
 */
export type Need = { kind: 'quick'; e2e: string[]; left?: string[]; ci?: true } | { kind: 'full' };

/** Why: one path, the class it fell in, and what that asks for. */
export interface Reason {
  path: string;
  /** The class's name, or null when no class takes the path in. */
  class: string | null;
  needs: 'none' | 'files' | 'full';
  /** The end-to-end files the path runs, for needs 'files'. */
  e2e: string[];
  detail: string;
}

/** Unit and CLI files the quick check leaves out, and why. */
export interface Left {
  why: string;
  files: string[];
}

export interface Scope {
  need: Need;
  reasons: Reason[];
  /** What the quick check leaves out of the unit and CLI files: also for a full need, where a quick check may still run on the way there. */
  left: Left[];
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** The scope of a change: each path's reason, and the need they add up to. */
export function scopeOf(changes: Change[], decl: ScopeDecl, map: MapState, unit: string[] = []): Scope {
  // The map names the end-to-end files at the merge base; one the change deletes is not there to run (a renamed one runs by its new path, as a file the change adds).
  const gone = new Set(changes.filter((c) => c.status === 'D').map((c) => c.path));
  const reasons = changes.map((c) => reasonFor(c, decl, map)).map((r) => (r.e2e.some((f) => gone.has(f)) ? { ...r, e2e: r.e2e.filter((f) => !gone.has(f)) } : r));
  const left = leftOut(changes, decl, unit);
  const files = left.flatMap((l) => l.files).sort();
  const full = reasons.some((r) => r.needs === 'full');
  const e2e = [...new Set(reasons.flatMap((r) => r.e2e))].sort();
  if (full) return { need: { kind: 'full' }, reasons, left };
  const every = map.kind === 'ok' ? map.map.tests.filter((t) => !gone.has(t)) : [];
  if (e2e.length && every.length && every.every((t) => e2e.includes(t))) {
    return { need: { kind: 'full' }, reasons: [...reasons, { path: '(all)', class: null, needs: 'full', e2e: [], detail: 'together the paths run every end-to-end file, which is the full check' }], left };
  }
  return { need: { kind: 'quick', e2e, ...(files.length ? { left: files } : {}) }, reasons, left };
}

/**
 * The unit and CLI files (of unit, those there are) a change need not run,
 * and why. A set's tests, where the change touches nothing the set covers;
 * and, where every path it touches is of a class that names the tests that
 * read it, every other file. A test file the change touches always runs.
 * None when nothing changed, or a path is in no class: nothing says what
 * such a change can break.
 */
function leftOut(changes: Change[], decl: ScopeDecl, unit: string[]): Left[] {
  const classes = changes.map((c) => classOf(c.path, decl));
  if (!decl.unit || !changes.length || classes.includes(null)) return [];
  const touched = new Set(changes.map((c) => c.path));
  const run = new Set([...touched, ...classes.flatMap((k) => k!.tests ?? [])]);
  const out: Left[] = [];
  const setApart = new Set<string>();
  for (const a of decl.apart ?? []) {
    if (changes.some((c) => matches(c.path, a.covers))) {
      for (const f of a.tests) run.add(f);
      continue;
    }
    const files = unit.filter((f) => a.tests.includes(f) && !run.has(f) && !setApart.has(f));
    for (const f of files) setApart.add(f);
    if (files.length) out.push({ why: `${a.name}: the change touches nothing they cover`, files });
  }
  const rest = unit.filter((f) => !run.has(f) && !setApart.has(f));
  if (rest.length && classes.every((k) => k!.tests)) out.push({ why: `the change touches only ${[...new Set(classes.map((k) => k!.name))].join(' and ')}, which they do not read`, files: rest });
  // A test of two sets, one of which the change touches, runs.
  return out.map((l) => ({ ...l, files: l.files.filter((f) => !run.has(f)) })).filter((l) => l.files.length);
}

/**
 * The scope of what changed since a commit whose full check passed, when
 * every path is of a class that names the tests that read it (docs): the
 * full check it needs was run there, and only those tests can tell what came
 * after. Null for any other change. The declaration is the base's (decl) and
 * that commit's (then), a full check having held it to what its tests read:
 * a path, and a file left out, must be so by both, so the branch can neither
 * widen the class nor leave out a test it taught to read docs.
 */
export function scopeSince(changes: Change[], decl: ScopeDecl, then: ScopeDecl, unit: string[]): Scope | null {
  if (!changes.length || ![decl, then].every((d) => docsAlone(changes, d))) return null;
  const none: MapState = { kind: 'none', why: '' };
  const scope = scopeOf(changes, decl, none, unit);
  const also = new Set(scopeOf(changes, then, none, unit).left.flatMap((l) => l.files));
  const left = scope.left.map((l) => ({ ...l, files: l.files.filter((f) => also.has(f)) })).filter((l) => l.files.length);
  const files = left.flatMap((l) => l.files).sort();
  return { need: { kind: 'quick', e2e: [], ...(files.length ? { left: files } : {}) }, reasons: scope.reasons, left };
}

/** Whether every path is of a class that names the tests that read it, by this declaration. */
export function docsAlone(changes: Change[], decl: ScopeDecl): boolean {
  return changes.every((c) => {
    const k = classOf(c.path, decl);
    return k?.check === 'quick' && !!k.tests;
  });
}

function reasonFor(c: Change, decl: ScopeDecl, map: MapState): Reason {
  const k = classOf(c.path, decl);
  const r = (needs: Reason['needs'], detail: string, e2e: string[] = []): Reason => ({ path: c.path, class: k?.name ?? null, needs, e2e, detail });
  if (!k) return r('full', `not in any class of ${SCOPE_FILE}`);
  if (k.check === 'full') return r('full', 'always the full check');
  if (k.check === 'quick') return r('none', `no end-to-end file${k.tests && decl.unit ? '; the unit and CLI files that read it' : ''}`);
  if (k.check === 'self') return c.status === 'D' ? r('none', 'deleted') : r('files', 'runs itself', [c.path]);
  if (map.kind === 'none') return r('full', map.why);
  if (c.status === 'A') return r('full', 'new since the coverage map was recorded');
  const m = map.map;
  const fns = m.files[c.path];
  const always = m.incomplete;
  const extra = always.length ? `, and ${plural(always.length, 'file')} whose coverage is incomplete` : '';
  if (!fns) {
    if (!/\.[cm]?[jt]s$/.test(c.path)) return r('full', 'not code the coverage map can see');
    return always.length ? r('files', `no end-to-end file loads it${extra}`, always) : r('none', 'no end-to-end file loads it');
  }
  const spans = c.status === 'D' || c.spans === null ? [{ start: 0, end: Number.MAX_SAFE_INTEGER }] : c.spans;
  const ran = new Set<number>();
  for (const s of spans) for (const f of changedFunctions(fns, s)) for (const i of f[2]) ran.add(i);
  const e2e = [...new Set([...[...ran].map((i) => m.tests[i]!).filter(Boolean), ...always])].sort();
  const what = c.status === 'D' ? 'deleted; loaded by' : 'changed code run by';
  if (!e2e.length) return r('none', 'no end-to-end file runs the changed code');
  return r('files', `${what} ${plural(ran.size, 'end-to-end file')}${extra}`, e2e);
}

/** A need in words: "the full check", "the quick check, with no end-to-end file", "the quick check with 2 end-to-end files". */
export function needWords(n: Need): string {
  if (n.kind === 'full') return 'the full check';
  const left = n.left?.length ? `, leaving out ${plural(n.left.length, 'unit and CLI file')}` : '';
  return `${n.e2e.length ? `the quick check with ${plural(n.e2e.length, 'end-to-end file')}` : 'the quick check, with no end-to-end file'}${left}${n.ci ? ', leaving the rest to CI' : ''}`;
}

/** The reasons, grouped by what each path needs and its class, a line each: "docs (no end-to-end file): docs/a.md, README.md". */
export function reasonLines(reasons: Reason[], max = 4): string[] {
  const groups = new Map<string, string[]>();
  for (const r of [...reasons].sort((a, b) => order(a) - order(b))) {
    const key = `${r.class ?? 'no class'} (${r.detail})`;
    groups.set(key, [...(groups.get(key) ?? []), r.path]);
  }
  return [...groups].map(([k, paths]) => `${k}: ${paths.slice(0, max).join(', ')}${paths.length > max ? `, and ${paths.length - max} more` : ''}`);
}

const order = (r: Reason) => (r.needs === 'full' ? 0 : r.needs === 'files' ? 1 : 2);

/** Whether a run of this scope covers a need: a full run covers any; a quick run, a quick need whose files it ran, and that needs none of the unit and CLI files it left out. */
export function covers(ran: Need, need: Need): boolean {
  if (ran.kind === 'full') return true;
  return need.kind === 'quick' && need.e2e.every((f) => ran.e2e.includes(f)) && (ran.left ?? []).every((f) => need.left?.includes(f));
}
