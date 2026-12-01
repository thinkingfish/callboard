// The terminal renderer (src/core/markdown.ts) on each construct of the
// Markdown subset, with and without color, and the parser the console
// page shares with it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseMarkdown, terminalLines, textLines } from '../src/core/markdown.ts';

const BOLD = '\x1b[1m';
const DIM = '\x1b[2m';
const ITALIC = '\x1b[3m';
const OFF = '\x1b[0m';
const plain = (md: string, width = 60) => terminalLines(md, width, false);

test('headings are bold, emphasis italic, and code spans dim; every line turns its styles off', () => {
  assert.deepEqual(terminalLines('## Done here', 60, true), [`${BOLD}Done here${OFF}`]);
  assert.deepEqual(terminalLines('**b** *i* `c`', 60, true), [`${BOLD}b${OFF} ${ITALIC}i${OFF} ${DIM}c${OFF}`]);
  // Nested: code in bold is both.
  assert.deepEqual(terminalLines('**run `x` now**', 60, true), [`${BOLD}run${OFF} ${BOLD}${DIM}x${OFF} ${BOLD}now${OFF}`]);
  assert.deepEqual(terminalLines('**all of it bold**', 60, true), [`${BOLD}all of it bold${OFF}`]);
  for (const l of terminalLines('# A\n\n> **q** `c`\n\n- *i*\n\n```\ncode\n```\n\n---', 30, true)) {
    if (l.includes('\x1b[')) assert.ok(l.endsWith(OFF), `${JSON.stringify(l)} turns its styles off`);
  }
  // Without color, the same text and no escapes.
  assert.deepEqual(plain('## Done here\n\n**b** *i* `c`'), ['Done here', '', 'b i c']);
});

test('a code span keeps its spaces as written, and moves to the next line whole rather than break at them', () => {
  assert.deepEqual(plain("Run `printf 'a  b'` to print two spaces."), ["Run printf 'a  b' to print two spaces."]);
  // Styled and nested: code in bold keeps its spaces too.
  assert.deepEqual(plain("**run `x   y` now**"), ['run x   y now']);
  assert.deepEqual(plain('see `a  b  c`, then go', 14), ['see a  b  c,', 'then go']);
  assert.deepEqual(plain('then `printf "a  b"` here', 14), ['then', 'printf "a  b"', 'here']);
  // Wider than a line: cut, its spaces still as written.
  assert.deepEqual(plain('`aa  bb  cc  dd  ee`', 10), ['aa  bb  cc', '  dd  ee']);
});

test('lists show their bullets and numbers, nested lists indent, and a wrapped item lines up under its text', () => {
  assert.deepEqual(plain('- one\n- two\n  - nested\n- [x] done\n- [ ] open'), ['• one', '• two', '  ◦ nested', '• ☑ done', '• ☐ open']);
  assert.deepEqual(plain('3. third\n4. fourth item, long enough to wrap', 20), ['3. third', '4. fourth item, long', '   enough to wrap']);
  // An item's code block keeps its blank line, with no trailing spaces.
  assert.deepEqual(plain('- item\n\n  ```\n  a\n\n  b\n  ```\n- next'), ['• item', '    a', '', '    b', '• next']);
  // Numbers right-align when they grow a digit.
  assert.deepEqual(plain('9. nine\n10. ten'), [' 9. nine', '10. ten']);
});

test('block quotes are indented behind a bar, wrapped to the width that is left', () => {
  assert.deepEqual(plain('> quoted text that has to wrap here', 20), ['│ quoted text that', '│ has to wrap here']);
  assert.deepEqual(plain('> one\n>\n> two'), ['│ one', '│', '│ two']);
});

test('code blocks keep their lines and spacing, indented and dim; rules are dim lines of the width', () => {
  assert.deepEqual(plain('```sh\necho   hi  # a comment longer than the width\n\nnext\n```', 20), ['  echo   hi  # a comment longer than the width', '', '  next']);
  assert.deepEqual(terminalLines('```\nx\n```', 20, true), [`  ${DIM}x${OFF}`]);
  assert.deepEqual(terminalLines('---', 12, true), [`${DIM}${'─'.repeat(12)}${OFF}`]);
});

test('a link shows its text followed by the URL; a bare URL, an autolink, and an image show once', () => {
  assert.deepEqual(plain('See [the runbook](https://example.com/run) now.'), ['See the runbook (https://example.com/run) now.']);
  assert.deepEqual(plain('At https://example.org/x. And <https://example.net/y>.'), ['At https://example.org/x. And https://example.net/y.']);
  assert.deepEqual(plain('![chart](https://example.com/c.png)'), ['image: chart (https://example.com/c.png)']);
  // A target the console would not follow is shown the same way.
  assert.deepEqual(plain('[x](javascript:alert(1))'), ['x (javascript:alert(1))']);
});

test('paragraphs wrap at spaces to the width, keep the source\'s line breaks as the console does, and cut a word longer than the width', () => {
  const md = 'The worker rotated the keys on every host, then checked each one.';
  assert.deepEqual(plain(md, 24), ['The worker rotated the', 'keys on every host, then', 'checked each one.']);
  for (const l of plain(md, 24)) assert.ok(l.length <= 24);
  assert.deepEqual(plain('Verified: the binary prints the new version.\nNot done: servers left alone.', 30),
    ['Verified: the binary prints', 'the new version.', 'Not done: servers left alone.']);
  assert.deepEqual(plain('go https://example.com/a/very/long/path ok', 16), ['go', 'https://example.', 'com/a/very/long/', 'path ok']);
  // Columns count characters, not bytes or UTF-16 units.
  assert.deepEqual(plain('☑☑☑☑☑ 😀😀😀😀 ab', 10), ['☑☑☑☑☑ 😀😀😀😀', 'ab']);
  // Styled words wrap as words, keeping their style across the break.
  assert.deepEqual(terminalLines('**one two three**', 10, true), [`${BOLD}one two${OFF}`, `${BOLD}three${OFF}`]);
  // However narrow the terminal, lines are at least ten columns.
  assert.deepEqual(plain('one two three', 3), ['one two', 'three']);
});

test('blocks are separated by one blank line, and a table aligns its columns or, too wide, lists each row', () => {
  assert.deepEqual(plain('# T\n\npara\n\n- a\n- b\n\nend'), ['T', '', 'para', '', '• a', '• b', '', 'end']);
  assert.deepEqual(plain('| a | bee |\n|---|---|\n| 1 | two |'), ['a  bee', '─  ───', '1  two']);
  assert.deepEqual(plain('| name | what |\n|---|---|\n| one | a long description |\n| two | short |', 20),
    ['name: one', 'what: a long', 'description', '', 'name: two', 'what: short']);
});

test('textLines wraps plain text without reading it as Markdown', () => {
  assert.deepEqual(textLines('Report R1 on x.1 "a *b* `c`"', 20, false), ['Report R1 on x.1 "a', '*b* `c`"']);
  assert.deepEqual(textLines('dim', 20, true, { d: true }), [`${DIM}dim${OFF}`]);
});

test('the parser the console shares: a tree of the subset, links marked safe only for http(s) and mailto', () => {
  assert.deepEqual(parseMarkdown('## H\n\n[a](https://x.example) [b](data:x) <mailto:m@x.example>'), [
    { t: 'h', level: 2, c: [{ t: 'text', s: 'H' }] },
    { t: 'p', c: [
      { t: 'link', href: 'https://x.example', safe: true, c: [{ t: 'text', s: 'a' }] }, { t: 'text', s: ' ' },
      { t: 'link', href: 'data:x', safe: false, c: [{ t: 'text', s: 'b' }] }, { t: 'text', s: ' ' },
      { t: 'link', href: 'mailto:m@x.example', safe: true, c: [{ t: 'text', s: 'mailto:m@x.example' }] },
    ] },
  ]);
  assert.deepEqual(parseMarkdown('5. a\n6. b'), [{ t: 'list', ordered: true, start: 5, items: [[{ t: 'p', c: [{ t: 'text', s: 'a' }] }], [{ t: 'p', c: [{ t: 'text', s: 'b' }] }]] }]);
  // Nesting past the limit stays as text, and the terminal shows it as written.
  const deep = Array.from({ length: 12 }, () => '>').join(' ') + ' deep';
  assert.ok(plain(deep).at(-1)!.endsWith('deep'));
});
