// Splits a big source file into smaller ones, by the map in test/split.json,
// and checks that a split moved text and changed none
// (docs/journal/2027-01-01-split-files.md). It is here while the stack that
// splits the big files is under way: its last layer removes both.
//
//   node test/split.ts <layer>                   makes the layer, from the file as it is in the tree
//   node test/split.ts <layer> --check <commit>  compares the tree with the file as it was there
//
// A layer names the files it makes, what each holds, what stays, and the
// edits by hand. Each thing held is a declaration by its name, "case <x>" of
// dispatch in src/cli.ts, or "if <x>", the block dispatch runs for a command
// before it opens the database. Those two become functions of their own.
//
// Its name does not end in .test.ts, so the suite does not run it.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { execFileSync } from '../src/spawn.ts';

/** A change by hand, to the old file before the move or to another one after it: old is in the file once. */
interface Edit {
  file: string;
  old: string;
  new: string;
}

export interface Layer {
  from: string;
  to: Record<string, { about: string; holds: string[] }>;
  /** What the old file keeps. A declaration in neither list stops the script: it came after the map. */
  stays: string[];
  edits: Edit[];
}

/** One thing that moves or stays: its name as the map has it, its lines (from 1), and its text. */
interface Unit {
  name: string;
  start: number;
  end: number;
  text: string;
}

const parse = (file: string, text: string) => ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);

/** A source with its lines, and which of them start inside a string or template, where indentation is text. */
function source(file: string, text: string) {
  const sf = parse(file, text);
  const lines = text.split('\n');
  const line = (pos: number) => sf.getLineAndCharacterOfPosition(pos).line + 1;
  const inText = new Set<number>();
  const visit = (n: ts.Node): void => {
    if (ts.isNoSubstitutionTemplateLiteral(n) || ts.isTemplateHead(n) || ts.isTemplateMiddleOrTemplateTail(n)) {
      for (let i = line(n.getStart()) + 1; i <= line(n.end); i++) inText.add(i);
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return { sf, lines, line, inText };
}
type Source = ReturnType<typeof source>;

const nameOf = (s: ts.Statement): string | null =>
  ts.isVariableStatement(s) ? s.declarationList.declarations[0]!.name.getText() :
  (ts.isFunctionDeclaration(s) || ts.isInterfaceDeclaration(s) || ts.isTypeAliasDeclaration(s) || ts.isClassDeclaration(s)) && s.name ? s.name.text : null;

/** Lines start to end, less `by` spaces where the indentation is not text. */
const dedented = (s: Source, start: number, end: number, by: number) => s.lines.slice(start - 1, end)
  .map((l, i) => (s.inText.has(start + i) ? l : l.slice(Math.min(by, l.length - l.trimStart().length)))).join('\n');

/** The same, with no indentation and no export: what a move may not change, comments included. */
const bare = (s: Source, start: number, end: number) => dedented(s, start, end, Infinity).replace(/^export /m, '').trim();

/** The blocks dispatch runs: each "case x" and "if x" of more than a line. */
function blocks(s: Source, dispatch: ts.Statement): { name: string; at: ts.Node; body: ts.Block }[] {
  const out: { name: string; at: ts.Node; body: ts.Block }[] = [];
  const long = (b: ts.Block) => s.line(b.end) - s.line(b.getStart()) > 2;
  for (const x of (dispatch as ts.FunctionDeclaration).body!.statements) {
    if (ts.isIfStatement(x) && ts.isBlock(x.thenStatement) && long(x.thenStatement)) {
      const cmd = /^cmd === '([\w-]+)'/.exec(x.expression.getText())?.[1];
      if (cmd) out.push({ name: `if ${cmd}`, at: x, body: x.thenStatement });
    }
    if (!ts.isSwitchStatement(x)) continue;
    for (const c of x.caseBlock.clauses) {
      const b = c.statements[0];
      if (ts.isCaseClause(c) && c.statements.length === 1 && b && ts.isBlock(b) && long(b)) out.push({ name: `case ${(c.expression as ts.StringLiteral).text}`, at: c, body: b });
    }
  }
  return out;
}

/** Whether a statement leaves dispatch, whatever happens: what follows it never runs. */
function leaves(st: ts.Statement | undefined): boolean {
  if (!st) return false;
  if (ts.isReturnStatement(st) || ts.isThrowStatement(st)) return true;
  if (ts.isBlock(st)) return leaves(st.statements.at(-1));
  if (ts.isIfStatement(st)) return leaves(st.thenStatement) && leaves(st.elseStatement);
  return ts.isExpressionStatement(st) && /^(?:die|process\.exit)\(/.test(st.expression.getText());
}

/** Why a block cannot become a function as it stands, or null: only the lines between its braces move, and a return takes their place. */
function unfit(s: Source, b: { at: ts.Node; body: ts.Block }): string | null {
  if (ts.isIfStatement(b.at) && b.at.elseStatement) return 'has an else';
  const line = (pos: number) => s.lines[s.line(pos) - 1]!.trim();
  const head = ts.isCaseClause(b.at) ? `case ${b.at.expression.getText()}: {` : `if (${(b.at as ts.IfStatement).expression.getText()}) {`;
  if (line(b.at.getStart()) !== head || line(b.body.getStart()) !== head || line(b.body.end) !== '}') return 'has more on the line of a brace';
  return leaves(b.body) ? null : 'can go on to what follows it, and as a function would not';
}

/** What a block becomes: pref for "case pref" is prefCmd; a command that has both is prSignal before the database opens. */
function functionFor(name: string, names: string[]): string {
  const [kind, cmd] = name.split(' ') as [string, string];
  const camel = cmd.replace(/-(\w)/g, (_, c: string) => c.toUpperCase());
  return camel + (kind === 'if' && names.includes(`case ${cmd}`) ? 'Signal' : 'Cmd');
}

/** Whether a function or block around the identifier, within the node, declares its name: then it is not the file's. */
function isLocal(id: ts.Identifier, within: ts.Node): boolean {
  const names = (b: ts.BindingName): string[] => (ts.isIdentifier(b) ? [b.text] : b.elements.flatMap((e) => (ts.isOmittedExpression(e) ? [] : names(e.name))));
  const listed = (l: ts.Node | undefined) => !!l && ts.isVariableDeclarationList(l) && l.declarations.some((d) => names(d.name).includes(id.text));
  for (let n: ts.Node = id.parent; n; n = n.parent) {
    if (ts.isFunctionLike(n) && n.parameters.some((p) => names(p.name).includes(id.text))) return true;
    if (ts.isBlock(n) && n.statements.some((x) => (ts.isVariableStatement(x) && listed(x.declarationList)) || (ts.isFunctionDeclaration(x) && x.name?.text === id.text))) return true;
    if ((ts.isForOfStatement(n) || ts.isForStatement(n) || ts.isForInStatement(n)) && listed(n.initializer)) return true;
    if (ts.isCatchClause(n) && n.variableDeclaration && names(n.variableDeclaration.name).includes(id.text)) return true;
    if (n === within) return false;
  }
  return false;
}

/** The identifiers a node uses, but for the names of properties and those declared in it. */
function used(node: ts.Node, loading = false): Set<string> {
  const out = new Set<string>();
  const visit = (n: ts.Node): void => {
    if (loading && (ts.isFunctionLike(n) || ts.isTypeNode(n))) return;
    const p = n.parent;
    if (ts.isIdentifier(n) && !((ts.isPropertyAccessExpression(p) || ts.isPropertyAssignment(p) || ts.isPropertySignature(p)) && p.name === n) && !(ts.isBindingElement(p) && p.propertyName === n) && !isLocal(n, node)) out.add(n.text);
    ts.forEachChild(n, visit);
  };
  visit(node);
  return out;
}

interface Binding {
  module: string;
  text: string;
  type: boolean;
}

/** Every name the file imports, and its modules in order. */
function importsOf(sf: ts.SourceFile): { names: Map<string, Binding>; modules: string[] } {
  const names = new Map<string, Binding>();
  const modules: string[] = [];
  for (const s of sf.statements) {
    if (!ts.isImportDeclaration(s) || !s.importClause) continue;
    const module = (s.moduleSpecifier as ts.StringLiteral).text;
    if (!modules.includes(module)) modules.push(module);
    const b = s.importClause.namedBindings;
    if (!b || !ts.isNamedImports(b)) throw new Error(`cannot move an import that is not { names }: ${s.getText()}`);
    for (const e of b.elements) names.set(e.name.text, { module, text: e.getText().replace(/^type /, ''), type: s.importClause.isTypeOnly || e.isTypeOnly });
  }
  return { names, modules };
}

/** A module named from one file, as another file names it. */
function seenFrom(module: string, from: string, to: string): string {
  if (!module.startsWith('.')) return module;
  const r = relative(dirname(to), join(dirname(from), module));
  return r.startsWith('.') ? r : `./${r}`;
}

const WIDE = 180;

/** An import statement, on lines of its own where it is long; import type when it takes nothing else. */
function importText(module: string, names: Binding[]): string {
  const onlyTypes = names.every((n) => n.type);
  const list = [...names].sort((a, b) => (a.text < b.text ? -1 : 1)).map((n) => (n.type && !onlyTypes ? `type ${n.text}` : n.text));
  const head = onlyTypes ? 'import type' : 'import';
  const whole = `${head} { ${list.join(', ')} } from '${module}';`;
  if (whole.length <= WIDE) return whole;
  const rows: string[] = [];
  for (const n of list) {
    if (rows.length && rows.at(-1)!.length + n.length + 2 <= WIDE) rows[rows.length - 1] += ` ${n},`;
    else rows.push(`  ${n},`);
  }
  return `${head} {\n${rows.join('\n')}\n} from '${module}';`;
}

export interface Made {
  /** Each file the layer writes, with its text. */
  files: Map<string, string>;
  /** Where each name that moved went. */
  home: Map<string, string>;
}

/** The layer made from the old file's text. Importers are not touched here (importer). */
export function split(layer: Layer, text: string): Made {
  const s = source(layer.from, text);
  const { names: imported, modules } = importsOf(s.sf);
  const to = new Map(Object.entries(layer.to).flatMap(([f, t]) => t.holds.map((h) => [h, f] as const)));
  const home = new Map<string, string>();
  const types = new Set<string>();
  const parts = new Map<string, string[]>(Object.keys(layer.to).map((f) => [f, []]));
  const needs = new Map<string, Set<string>>([...parts.keys()].map((f) => [f, new Set()]));
  const give = (f: string, chunk: string, ids: Iterable<string>) => {
    parts.get(f)!.push(chunk);
    for (const i of ids) needs.get(f)!.add(i);
  };
  const stays: string[] = [];
  const seen = new Set<string>();
  const unknown: string[] = [];
  let head = '';
  let prev = 0;
  for (const st of s.sf.statements) {
    const start = prev + 1;
    const end = s.line(st.end);
    if (s.line(st.getStart()) < start) throw new Error(`${layer.from}:${s.line(st.getStart())} has two statements on a line: give each its own`);
    prev = end;
    if (ts.isImportDeclaration(st)) {
      // An import for what it does, and the comments above it, stay first.
      if (!st.importClause) head += `${s.lines.slice(start - 1, end).join('\n')}\n`;
      continue;
    }
    const name = nameOf(st);
    if (name === 'dispatch' && [...to.keys(), ...layer.stays].some((h) => /^(?:case|if) /.test(h))) {
      const lines = s.lines.slice(start - 1, end);
      const found = blocks(s, st);
      const all = found.map((b) => b.name);
      const calls: [number, number, string[]][] = [];
      for (const b of found) {
        seen.add(b.name);
        const f = to.get(b.name);
        if (!f) {
          if (!layer.stays.includes(b.name)) unknown.push(b.name);
          continue;
        }
        const why = unfit(s, b);
        if (why) throw new Error(`${b.name} ${why}: change it in ${layer.from} first, or by an edit in test/split.json`);
        const ids = used(b.body);
        const isCase = b.name.startsWith('case ');
        const needsCtx = isCase && (ids.has('c') || ids.has('db'));
        const given = [...(needsCtx ? ['c: Ctx'] : []), ...(ids.has('rest') ? ['rest: string[]'] : []), ...(ids.has('cmd') ? ['cmd: string'] : []), ...(ids.has('argv') ? ['argv: string[]'] : [])];
        const fn = functionFor(b.name, all);
        for (const own of ['c', 'rest', 'cmd', 'argv', ...(isCase ? ['db'] : [])]) ids.delete(own);
        if (needsCtx) ids.add('Ctx');
        const cmd = b.name.split(' ')[1]!;
        const body = dedented(s, s.line(b.body.getStart()) + 1, s.line(b.body.end) - 1, isCase ? 4 : 2);
        const usesDb = isCase && used(b.body).has('db');
        give(f, `\n/** callboard ${cmd}${fn.endsWith('Signal') ? ', as a session sends it' : ''}. */\nexport function ${fn}(${given.join(', ')}): void {\n${usesDb ? '  const { db } = c;\n' : ''}${body}\n}`, ids);
        home.set(fn, f);
        const call = `return ${fn}(${given.map((g) => g.split(':')[0]).join(', ')});`;
        const first = s.lines[s.line(b.at.getStart()) - 1]!;
        calls.push([s.line(b.at.getStart()) - start, s.line(b.at.end) - s.line(b.at.getStart()) + 1,
          isCase ? [`    case '${cmd}':`, `      ${call}`] : [`${first.replace(/\{$/, '')}${call}`]]);
      }
      for (const [at, n, text] of calls.reverse()) lines.splice(at, n, ...text);
      stays.push(lines.join('\n'));
      seen.add(name);
      continue;
    }
    if (name) seen.add(name);
    const f = name ? to.get(name) : undefined;
    if (!f) {
      if (name && !layer.stays.includes(name)) unknown.push(name);
      stays.push(s.lines.slice(start - 1, end).join('\n'));
      continue;
    }
    const chunk = s.lines.slice(start - 1, end);
    if (!/^export /.test(st.getText())) chunk[s.line(st.getStart()) - start] = `export ${chunk[s.line(st.getStart()) - start]}`;
    give(f, chunk.join('\n'), used(st));
    const declared = ts.isVariableStatement(st) ? st.declarationList.declarations.map((d) => d.name.getText()) : [name!];
    for (const d of declared) home.set(d, f);
    if (ts.isInterfaceDeclaration(st) || ts.isTypeAliasDeclaration(st)) types.add(name!);
  }
  if (prev < s.lines.length) stays.push(s.lines.slice(prev).join('\n').trimEnd());
  if (unknown.length) throw new Error(`${layer.from} has what the map does not name: ${unknown.join(', ')}. Say in test/split.json where each goes, or that it stays`);
  const gone = [...to.keys(), ...layer.stays].filter((n) => !seen.has(n));
  if (gone.length) throw new Error(`the map names what ${layer.from} does not have: ${gone.join(', ')}`);
  const files = new Map<string, string>();
  const write = (f: string, top: string, ids: Set<string>, body: string) => {
    const by = new Map<string, Binding[]>();
    for (const i of ids) {
      const h = home.get(i);
      if (h === f) continue;
      const b = h ? { module: seenFrom(`./${relative(dirname(layer.from), h)}`, layer.from, f), text: i, type: types.has(i) } : imported.get(i);
      if (!b) continue;
      const module = h ? b.module : seenFrom(b.module, layer.from, f);
      by.set(module, [...(by.get(module) ?? []), b]);
    }
    const order = [...modules.map((m) => seenFrom(m, layer.from, f)), ...Object.keys(layer.to).map((t) => seenFrom(`./${relative(dirname(layer.from), t)}`, layer.from, f))];
    const imports = order.filter((m) => by.has(m)).map((m) => importText(m, by.get(m)!));
    files.set(f, `${top}${imports.map((i) => `${i}\n`).join('')}${body.trimEnd()}\n`);
  };
  for (const [f, t] of Object.entries(layer.to)) write(f, `${comment(t.about)}\n`, needs.get(f)!, parts.get(f)!.join('\n'));
  const rest = stays.join('\n');
  write(layer.from, head, used(parse(layer.from, rest)), rest);
  const gap = lost(layer, text, files);
  if (gap.length) throw new Error(`these lines of ${layer.from} would be lost: ${gap.join(' | ')}`);
  return { files, home };
}

/** A text as // lines of at most 79 columns. */
function comment(text: string): string {
  const out = ['//'];
  for (const w of text.split(' ')) {
    if (out.at(-1)!.length + w.length + 1 > 79) out.push('//');
    out[out.length - 1] += ` ${w}`;
  }
  return out.join('\n');
}

/** A file that imports from the old one, with each name that moved taken from where it is now. */
export function importer(file: string, text: string, from: string, home: Map<string, string>): string {
  const s = source(file, text);
  let out = text;
  for (const st of [...s.sf.statements].reverse()) {
    if (!ts.isImportDeclaration(st) || !st.importClause) continue;
    const module = (st.moduleSpecifier as ts.StringLiteral).text;
    if (!module.startsWith('.') || join(dirname(file), module) !== from) continue;
    const b = st.importClause.namedBindings as ts.NamedImports;
    const by = new Map<string, Binding[]>();
    for (const e of b.elements) {
      const to = seenFrom(`./${relative(dirname(from), home.get((e.propertyName ?? e.name).text) ?? from)}`, from, file);
      by.set(to, [...(by.get(to) ?? []), { module: to, text: e.getText().replace(/^type /, ''), type: st.importClause.isTypeOnly || e.isTypeOnly }]);
    }
    if (by.size === 1 && by.has(module)) continue;
    out = out.slice(0, st.getStart()) + [...by].map(([m, names]) => importText(m, names)).join('\n') + out.slice(st.end);
  }
  return out;
}

/** A file with an edit made, or as it is where the edit was made before: the layer is made again each time main moves. */
export function edited(text: string, e: Edit): string {
  if (text.split(e.old).length === 2) return text.replace(e.old, () => e.new);
  if (!text.includes(e.old) && text.split(e.new).length === 2) return text;
  throw new Error(`${e.file} does not have this once, to edit: ${e.old}`);
}

/** What is declared in a file, by name; with dispatch's blocks apart when it has any. */
function unitsOf(file: string, text: string): Unit[] {
  const s = source(file, text);
  const out: Unit[] = [];
  let prev = 0;
  for (const st of s.sf.statements) {
    const start = prev + 1;
    const end = s.line(st.end);
    prev = end;
    const name = nameOf(st);
    if (ts.isImportDeclaration(st) || !name) continue;
    out.push({ name, start, end, text: bare(s, start, end) });
    if (name !== 'dispatch') continue;
    const found = blocks(s, st);
    for (const b of found) {
      const [a, z] = [s.line(b.body.getStart()) + 1, s.line(b.body.end) - 1];
      out.push({ name: b.name, start: a, end: z, text: bare(s, a, z) });
    }
  }
  return out;
}

export interface Difference {
  name: string;
  what: 'changed' | 'gone' | 'new' | 'twice';
}

/** What differs between the old file and the files the layer made, but for where it is, its indentation, and export. */
export function differences(layer: Layer, old: string, now: Map<string, string>): Difference[] {
  const before = unitsOf(layer.from, old);
  const names = before.map((u) => u.name);
  // A function a block became is compared as that block: without its head, and without the line that takes db from c.
  const block = new Map(Object.values(layer.to).flatMap((t) => t.holds).filter((h) => /^(?:case|if) /.test(h)).map((h) => [functionFor(h, names), h]));
  const after = new Map<string, string>();
  const out: Difference[] = [];
  for (const [f, whole] of now) {
    // The comment that says what the file is belongs to no declaration, where no import parts them.
    const about = layer.to[f] ? comment(layer.to[f].about) : '';
    const text = whole.startsWith(about) ? whole.slice(about.length) : whole;
    const s = source(f, text);
    for (const u of unitsOf(f, text)) {
      const was = block.get(u.name);
      const name = was ?? u.name;
      if (after.has(name)) out.push({ name, what: 'twice' });
      let t = u.text;
      if (was) {
        const head = s.lines.findIndex((l, i) => i >= u.start - 1 && /^export function /.test(l)) + 2;
        t = bare(s, /^ {2}const \{ db \} = c;$/.test(s.lines[head - 1]!) ? head + 1 : head, u.end - 1);
      }
      after.set(name, t);
    }
  }
  for (const u of before) {
    const t = after.get(u.name);
    if (t === undefined) out.push({ name: u.name, what: 'gone' });
    else if (t !== u.text) out.push({ name: u.name, what: 'changed' });
  }
  for (const name of after.keys()) if (!names.includes(name)) out.push({ name, what: 'new' });
  return out;
}

/**
 * The lines of the old file that none of the files has, as often as it had
 * them, but for imports, lines of braces alone, and the heads of the blocks
 * that moved. It knows nothing of how the script reads a declaration, so it
 * finds what the script, and differences, would both pass over.
 */
export function lost(layer: Layer, old: string, now: Map<string, string>): string[] {
  const s = source(layer.from, old);
  const skip = new Set<number>();
  for (const st of s.sf.statements) {
    if (ts.isImportDeclaration(st) && st.importClause) for (let i = s.line(st.getStart()); i <= s.line(st.end); i++) skip.add(i);
    if (nameOf(st) !== 'dispatch') continue;
    const moved = new Set(Object.values(layer.to).flatMap((t) => t.holds));
    for (const b of blocks(s, st)) if (moved.has(b.name) && !unfit(s, b)) skip.add(s.line(b.at.getStart()));
  }
  const plain = (l: string) => l.trim().replace(/^export /, '');
  const left = new Map<string, number>();
  for (const t of now.values()) for (const l of t.split('\n').map(plain)) left.set(l, (left.get(l) ?? 0) + 1);
  return s.lines.flatMap((raw, i) => {
    const l = plain(raw);
    if (skip.has(i + 1) || !/[^\s{}()[\];,]/.test(l)) return [];
    const n = left.get(l) ?? 0;
    left.set(l, n - 1);
    return n > 0 ? [] : [l];
  });
}

/** What runs while a file loads and uses a value from another file of the layer: "file: name uses x of other". */
export function loading(layer: Layer, now: Map<string, string>): string[] {
  const out: string[] = [];
  for (const [f, text] of now) {
    const sf = parse(f, text);
    const from = new Map([...importsOf(sf).names].filter(([, b]) => !b.type).map(([n, b]) => [n, b.module.startsWith('.') ? join(dirname(f), b.module) : b.module]));
    for (const st of sf.statements) {
      if (ts.isImportDeclaration(st) || ts.isFunctionDeclaration(st) || ts.isInterfaceDeclaration(st) || ts.isTypeAliasDeclaration(st)) continue;
      for (const i of used(st, true)) if (now.has(from.get(i) ?? '')) out.push(`${f}: ${nameOf(st) ?? 'a statement'} uses ${i} of ${from.get(i)}`);
    }
  }
  return out;
}

const ROOT = join(import.meta.dirname, '..');
const git = (...args: string[]) => execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', maxBuffer: 1024 ** 3 });
const read = (f: string) => readFileSync(join(ROOT, f), 'utf8');
const layerNamed = (name: string): Layer => {
  const all = JSON.parse(read('test/split.json')) as Record<string, Layer>;
  if (!all[name]) throw new Error(`no layer ${name}: ${Object.keys(all).join(', ')}`);
  return all[name];
};

function main(argv: string[]): void {
  const [name, flag, commit] = argv;
  if (!name || (flag !== undefined && (flag !== '--check' || !commit))) throw new Error('usage: node test/split.ts <layer> [--check <commit>]');
  const layer = layerNamed(name);
  if (flag) {
    const now = new Map([layer.from, ...Object.keys(layer.to)].map((f) => [f, read(f)]));
    const old = git('show', `${commit}:${layer.from}`);
    const diff = differences(layer, old, now);
    console.log(`${unitsOf(layer.from, old).length} declarations and blocks in ${layer.from} at ${commit}; the same in the tree but for:`);
    for (const d of diff) console.log(`  ${d.what}: ${d.name}`);
    console.log('lines of it that are nowhere in these files now:');
    for (const l of lost(layer, old, now)) console.log(`  ${l}`);
    console.log('runs while a file loads, with a value of another of these files:');
    for (const l of loading(layer, now)) console.log(`  ${l}`);
    return;
  }
  const made = Object.keys(layer.to).filter((f) => existsSync(join(ROOT, f)));
  if (made.length) throw new Error(`${made[0]} is there already: start from the file before the split`);
  const [before, after] = [layer.edits.filter((e) => e.file === layer.from), layer.edits.filter((e) => e.file !== layer.from)];
  const { files, home } = split(layer, before.reduce(edited, read(layer.from)));
  for (const f of git('ls-files', 'src/*.ts', 'test/*.ts').split('\n').filter((x) => x && !files.has(x) && existsSync(join(ROOT, x)))) {
    const was = read(f);
    const now = importer(f, was, layer.from, home);
    if (now !== was) files.set(f, now);
  }
  for (const e of after) files.set(e.file, edited(files.get(e.file) ?? read(e.file), e));
  for (const [f, t] of files) {
    mkdirSync(dirname(join(ROOT, f)), { recursive: true });
    writeFileSync(join(ROOT, f), t);
    console.log(`${f}: ${t.split('\n').length - 1} lines`);
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    main(process.argv.slice(2));
  } catch (e) {
    console.error(`split: ${(e as Error).message}`);
    process.exitCode = 1;
  }
}
