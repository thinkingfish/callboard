// The script that splits a big source file (test/split.ts), on a small one:
// what it moves reads as before, and its check finds a change of one token.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { differences, edited, importer, type Layer, loading, lost, split } from './split.ts';

const OLD = `// A tool.
import './first.ts';
import { run, type Db } from './db.ts';
import { join } from 'node:path';

/** What it says of itself. */
const USAGE = \`usage:
    add  adds
  rm\`;

/** Stops. */
function die(m: string): never {
  throw new Error(m);
}

interface Ctx { db: Db }

const LATER = USAGE.length;

function dispatch(cmd: string, rest: string[], c: Ctx): void {
  const { db } = c;
  if (cmd === 'send') {
    // Goes alone.
    if (!rest[0]) die('no');
    return;
  }
  switch (cmd) {
    case 'send': {
      die('sent');
      return;
    }
    case 'add': {
      const text = \`one
      two\`;
      run(db, join(text, rest[0]!));
      return;
    }
    default:
      die(cmd);
  }
}
`;
const LAYER: Layer = {
  from: 'src/tool.ts', stays: ['dispatch', 'Ctx'], edits: [],
  to: { 'src/tool/common.ts': { about: 'Shared.', holds: ['USAGE', 'die'] }, 'src/tool/add.ts': { about: 'Adding.', holds: ['case add', 'case send', 'if send', 'LATER'] } },
};
// The context is the old file's own here, where src/cli.ts imports it.
const made = () => split(LAYER, OLD).files;

test('each thing goes to its file with its comments, exported, with the imports it uses', () => {
  const f = made();
  assert.equal(f.get('src/tool/common.ts'), `// Shared.

/** What it says of itself. */
export const USAGE = \`usage:
    add  adds
  rm\`;

/** Stops. */
export function die(m: string): never {
  throw new Error(m);
}
`);
  const add = f.get('src/tool/add.ts')!;
  assert.match(add, /^\/\/ Adding\.\nimport \{ run \} from '\.\.\/db\.ts';\nimport \{ join \} from 'node:path';\nimport \{ USAGE, die \} from '\.\/common\.ts';\n/);
  // The case's code loses its indentation, and the text in its template does not.
  assert.match(add, /export function addCmd\(c: Ctx, rest: string\[\]\): void \{\n  const \{ db \} = c;\n  const text = `one\n      two`;\n  run\(db, /);
  assert.match(add, /callboard send, as a session sends it\. \*\/\nexport function sendSignal\(rest: string\[\]\): void \{\n  \/\/ Goes alone\.\n/);
  const old = f.get('src/tool.ts')!;
  assert.match(old, /^\/\/ A tool\.\nimport '\.\/first\.ts';\n/);
  assert.match(old, /  if \(cmd === 'send'\) return sendSignal\(rest\);\n  switch \(cmd\) \{\n    case 'send':\n      return sendCmd\(\);\n    case 'add':\n      return addCmd\(c, rest\);\n    default:/);
});

test('the check finds nothing but the dispatch in a split, and each change of code, comment, or text', () => {
  const f = made();
  assert.deepEqual(differences(LAYER, OLD, f), [{ name: 'dispatch', what: 'changed' }]);
  const with_ = (file: string, a: string, b: string) => {
    assert.ok(f.get(file)!.includes(a), a);
    return differences(LAYER, OLD, new Map([...f, [file, f.get(file)!.replace(a, b)]])).filter((d) => d.name !== 'dispatch');
  };
  assert.deepEqual(with_('src/tool/add.ts', 'rest[0]!', 'rest[1]!'), [{ name: 'case add', what: 'changed' }]);
  assert.deepEqual(with_('src/tool/add.ts', '// Goes alone.', '// Goes.'), [{ name: 'if send', what: 'changed' }]);
  assert.deepEqual(with_('src/tool/add.ts', '      two`', '  two`'), [{ name: 'case add', what: 'changed' }]);
  assert.deepEqual(with_('src/tool/common.ts', 'function die', 'function stop'), [{ name: 'die', what: 'gone' }, { name: 'stop', what: 'new' }]);
});

test('what runs while a file loads with a value of another file is listed', () => {
  assert.deepEqual(loading(LAYER, made()), ['src/tool/add.ts: LATER uses USAGE of src/tool/common.ts']);
});

test('what the map does not name, and what it names in vain, stop the script', () => {
  assert.throws(() => split({ ...LAYER, stays: ['dispatch'] }, OLD), /has what the map does not name: Ctx/);
  assert.throws(() => split({ ...LAYER, stays: [...LAYER.stays, 'gone'] }, OLD), /the map names what src\/tool\.ts does not have: gone/);
});

test('a file that imports what moved takes it from where it is now', () => {
  const { home } = split(LAYER, OLD);
  assert.equal(importer('test/a.test.ts', "import { die, dispatch, type Ctx } from '../src/tool.ts';\nimport { x } from './b.ts';\n", 'src/tool.ts', home),
    "import { die } from '../src/tool/common.ts';\nimport { type Ctx, dispatch } from '../src/tool.ts';\nimport { x } from './b.ts';\n");
  const other = "import { dispatch } from './tool.ts';\n";
  assert.equal(importer('src/b.ts', other, 'src/tool.ts', home), other);
});

test('a name declared around its use is not imported', () => {
  const { files } = split({ from: 'src/a.ts', stays: [], edits: [], to: { 'src/a/b.ts': { about: 'B.', holds: ['f', 'g'] } } },
    "import { now, then } from './db.ts';\nfunction f(then: string): string {\n  const now = then;\n  return now;\n}\nfunction g(): string {\n  return now();\n}\n");
  assert.match(files.get('src/a/b.ts')!, /^\/\/ B\.\nimport \{ now \} from '\.\.\/db\.ts';\n/);
});

test('an edit made before is left, and one that fits nowhere, or twice, stops the script', () => {
  const e = { file: 'src/a.ts', old: '(src/tool.ts)', new: '(src/tool/add.ts)' };
  assert.equal(edited('see (src/tool.ts)', e), 'see (src/tool/add.ts)');
  assert.equal(edited('see (src/tool/add.ts)', e), 'see (src/tool/add.ts)');
  assert.throws(() => edited('see nothing', e), /src\/a\.ts does not have this once/);
  assert.throws(() => edited('(src/tool.ts) (src/tool.ts)', e), /does not have this once/);
});

// What an open branch may have added to dispatch, which the script once dropped without a word.
const branch = (a: string, b: string) => {
  assert.equal(OLD.split(a).length, 2, a);
  return OLD.replace(a, () => b);
};

test('a block of a shape the script cannot move whole stops it, and nothing is dropped', () => {
  const stops = (text: string, why: RegExp) => assert.throws(() => split(LAYER, text), why);
  const alone = "    if (!rest[0]) die('no');\n    return;\n  }\n";
  stops(branch(alone, `${alone.trimEnd()} else if (cmd === 'resume') {\n    die('resumed');\n  }\n`), /if send has an else/);
  stops(branch("case 'add': {", "case 'add': { if (!rest.length) throw new Error('missing');"), /case add has more on the line of a brace/);
  stops(branch("case 'add': {", "case 'add': { // Why it is so."), /case add has more on the line of a brace/);
  stops(branch("      return;\n    }\n    default:", "      return; }\n    default:"), /case add has more on the line of a brace/);
  stops(branch("if (cmd === 'send') {", "if (cmd === 'send'\n    && rest.length) {"), /if send has more on the line of a brace/);
  stops(branch("      die('sent');\n      return;\n", "      run(db, 'sent');\n      run(db, 'more');\n"), /case send can go on to what follows it/);
  stops(branch(alone, "    if (!rest[0]) die('no');\n    run(c.db, 'x');\n  }\n"), /if send can go on to what follows it/);
});

test('a line that would go nowhere stops the script, whatever it is', () => {
  assert.throws(() => split(LAYER, branch("import { join }", "// Why join.\nimport { join }")), /would be lost: \/\/ Why join\./);
  assert.throws(() => split(LAYER, branch('const LATER = USAGE.length;', 'const LATER = USAGE.length; const MORE = 2;')), /two statements on a line/);
});

test('the check lists the lines of the old file that are in none of the new ones', () => {
  const f = made();
  assert.deepEqual(lost(LAYER, OLD, f), []);
  const was = branch("    return;\n  }\n  switch", "    return;\n  } else if (cmd === 'resume') {\n    die('resumed');\n  }\n  switch");
  assert.deepEqual(lost(LAYER, was, f), ["if (cmd === 'send') {", "} else if (cmd === 'resume') {", "die('resumed');"]);
});
