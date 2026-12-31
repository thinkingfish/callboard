// The rules of a stack's overview (src/core/overview.ts): which tasks it
// covers, its form, how the order and the place line read, what changed, and
// how much of it a session is given to read whole.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  INDEX_LIMIT, type IndexMember, type StackMember, isStackPoint, membership, namesHeld, orderTree, overviewChanges, overviewPage, overviewProblems, parseOverview, placeLine,
  stackIndex, svgProblems, withoutStackPoints,
} from '../src/core/overview.ts';

const open = (...ids: string[]) => ids.map((id) => ({ id, open: true }));
const closed = (...ids: string[]) => ids.map((id) => ({ id, open: false }));
const link = (task: string, after: string) => ({ task, after });

// ------------------------------------------------------------ membership

test('a stack is the open tasks that links join, siblings and all; a task that stands alone has none', () => {
  const r = membership(open('a', 'b', 'c', 'd', 'alone'), [link('b', 'a'), link('c', 'a'), link('d', 'c')], []);
  assert.deepEqual(r.keep, [{ id: null, members: ['a', 'b', 'c', 'd'], replaced: [] }]);
  assert.deepEqual(r.end, []);
});

test('a closed task joins only when the overview is made, by a direct link, and none is followed through it', () => {
  const tasks = [...open('b', 'c', 'x'), ...closed('a', 'old')];
  const links = [link('a', 'old'), link('x', 'old'), link('b', 'a'), link('c', 'b')];
  // x is joined to b only through old and a, both closed: it stands alone.
  assert.deepEqual(membership(tasks, links, []).keep, [{ id: null, members: ['a', 'b', 'c'], replaced: [] }]);
  // Once it is made, a link to another closed task brings nothing in.
  const later = membership([...tasks, ...closed('z')], [...links, link('b', 'z')], [{ id: 1, members: ['a', 'b', 'c'] }]);
  assert.deepEqual(later.keep, [{ id: 1, members: ['a', 'b', 'c'], replaced: [] }]);
});

test('a member that closed stays, and still joins the two that stood on it', () => {
  const r = membership([...closed('a'), ...open('b', 'c')], [link('b', 'a'), link('c', 'a')], [{ id: 4, members: ['a', 'b', 'c'] }]);
  assert.deepEqual(r, { keep: [{ id: 4, members: ['a', 'b', 'c'], replaced: [] }], end: [] });
});

test('of two overviews a link joins, the older goes on with all members', () => {
  const r = membership(open('a', 'b', 'c', 'd'), [link('b', 'a'), link('d', 'c'), link('c', 'b')], [{ id: 2, members: ['c', 'd'] }, { id: 5, members: ['a', 'b'] }]);
  assert.deepEqual(r, { keep: [{ id: 2, members: ['c', 'd', 'a', 'b'], replaced: [5] }], end: [] });
});

test('of a stack that split, the part with the member that joined first keeps the overview, and another part of two gets its own', () => {
  const r = membership(open('a', 'b', 'c', 'd'), [link('b', 'a'), link('d', 'c')], [{ id: 3, members: ['a', 'b', 'c', 'd'] }]);
  assert.deepEqual(r.keep, [{ id: 3, members: ['a', 'b'], replaced: [] }, { id: null, members: ['c', 'd'], replaced: [] }]);
  // The first that joined closed and has no link left: the part with open work keeps it.
  const s = membership([...closed('a'), ...open('b', 'c')], [link('c', 'b')], [{ id: 3, members: ['a', 'b', 'c'] }]);
  assert.deepEqual(s.keep, [{ id: 3, members: ['a', 'b', 'c'], replaced: [] }]);
});

test('a task moved from one stack to another between two passes is in the one it moved to alone, and the other goes on or ends', () => {
  const known = [{ id: 1, members: ['a', 'b'] }, { id: 2, members: ['c', 'd'] }];
  // c is left alone.
  assert.deepEqual(membership(open('a', 'b', 'c', 'd'), [link('b', 'a'), link('d', 'b')], known), { keep: [{ id: 1, members: ['a', 'b', 'd'], replaced: [] }], end: [2] });
  // c still has e.
  assert.deepEqual(membership(open('a', 'b', 'c', 'd', 'e'), [link('b', 'a'), link('d', 'b'), link('e', 'c')], [known[0]!, { id: 2, members: ['c', 'd', 'e'] }]),
    { keep: [{ id: 1, members: ['a', 'b', 'd'], replaced: [] }, { id: 2, members: ['c', 'e'], replaced: [] }], end: [] });
  // The one that moved had joined first: the others do not come with it.
  assert.deepEqual(membership(open('a', 'b', 'c', 'd', 'e'), [link('b', 'a'), link('c', 'b'), link('e', 'd')], [known[0]!, { id: 2, members: ['c', 'd', 'e'] }]),
    { keep: [{ id: 1, members: ['a', 'b', 'c'], replaced: [] }, { id: 2, members: ['d', 'e'], replaced: [] }], end: [] });
});

/** What the next pass knows: the overviews kept, the new ones numbered after them. */
const nextKnown = (r: ReturnType<typeof membership>, from = 100) => r.keep.map((k, i) => ({ id: k.id ?? from + i, members: k.members })).sort((x, y) => x.id - y.id);

test('a closed member that another stack took does not come along with the overview that is replaced', () => {
  const tasks = [...open('a', 'b', 'c', 'd', 'y'), ...closed('x')];
  const links = [link('b', 'a'), link('d', 'c'), link('b', 'x'), link('y', 'd')];
  const [ab, cd] = [['a', 'b'], ['c', 'd']];
  for (const [first, second] of [[ab, cd], [cd, ab]]) {
    const r = membership(tasks, links, [{ id: 1, members: first! }, { id: 2, members: second! }, { id: 3, members: ['x', 'y'] }]);
    assert.deepEqual(r.keep.map((k) => [k.id, [...k.members].sort().join('')]).sort(), first === ab ? [[1, 'abx'], [2, 'cdy']] : [[1, 'cdy'], [2, 'abx']]);
    assert.deepEqual(r.keep.find((k) => k.members.includes('y'))!.replaced, [3]);
    assert.deepEqual(membership(tasks, links, nextKnown(r)).keep.map((k) => k.members), nextKnown(r).map((k) => k.members), 'and it stays so');
  }
});

test('two new stacks on one closed task are one stack from the start', () => {
  const r = membership([...open('a', 'b', 'c', 'd'), ...closed('x')], [link('b', 'a'), link('d', 'c'), link('a', 'x'), link('c', 'x')], []);
  assert.deepEqual(r, { keep: [{ id: null, members: ['x', 'a', 'b', 'c', 'd'], replaced: [] }], end: [] });
  // And one new on a closed task that an overview's member is linked to joins that overview.
  const s = membership([...open('a', 'b', 'c', 'd'), ...closed('x')], [link('b', 'a'), link('d', 'c'), link('a', 'x'), link('c', 'x')], [{ id: 1, members: ['a', 'b'] }]);
  assert.deepEqual(s.keep.map((k) => [k.id, [...k.members].sort().join('')]), [[1, 'abcdx']]);
});

test('over random stacks a task is in one overview, each overview has one fate, linked open tasks are together, and one pass settles it', () => {
  // mulberry32: whole over 32 bits, so no seed falls into a short cycle.
  const random = (seed: number) => (n: number) => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) % n;
  };
  const sorted = (ks: readonly { members: readonly string[] }[]) => ks.map((k) => [...k.members].sort().join('')).sort();
  for (let seed = 1; seed <= 6000; seed++) {
    const rnd = random(seed);
    const ids = 'abcdefgh'.slice(0, 4 + rnd(5)).split('');
    const isOpen = new Map(ids.map((id) => [id, rnd(4) > 0]));
    let links: ReturnType<typeof link>[] = [];
    let known: { id: number; members: string[] }[] = [];
    for (let pass = 0; pass < 5; pass++) {
      for (let k = pass ? 1 + rnd(4) : ids.length; k; k--) {
        const [a, b] = [ids[rnd(ids.length)]!, ids[rnd(ids.length)]!];
        const what = pass ? rnd(5) : 0;
        if (what < 2 && a !== b) links.push(a > b ? link(a, b) : link(b, a));
        else if (what < 4) links = links.filter((_, i) => i !== k);
        else isOpen.set(a, !isOpen.get(a));
      }
      const tasks = ids.map((id) => ({ id, open: isOpen.get(id)! }));
      const r = membership(tasks, links, known);
      const at = `seed ${seed}, pass ${pass}: ${JSON.stringify({ closed: ids.filter((id) => !isOpen.get(id)), links: links.map((l) => `${l.task}>${l.after}`), known, r })}`;
      const all = r.keep.flatMap((k) => k.members);
      assert.equal(new Set(all).size, all.length, `a task in two, ${at}`);
      for (const k of known) assert.equal(r.keep.filter((x) => x.id === k.id || x.replaced.includes(k.id)).length + Number(r.end.includes(k.id)), 1, `fates of ${k.id}, ${at}`);
      for (const l of links) if (isOpen.get(l.task) && isOpen.get(l.after)) assert.ok(r.keep.some((k) => k.members.includes(l.task) && k.members.includes(l.after)), `${l.task} and ${l.after} apart, ${at}`);
      known = nextKnown(r, 100 * (pass + 1));
      const again = membership(tasks, links, known);
      assert.deepEqual([sorted(again.keep), again.end], [sorted(known), []], `not settled, ${at}`);
    }
  }
});

test('an overview ends with its last open member, or when one task is left alone; one open member on closed ones keeps it', () => {
  assert.deepEqual(membership(closed('a', 'b'), [link('b', 'a')], [{ id: 1, members: ['a', 'b'] }]), { keep: [], end: [1] });
  assert.deepEqual(membership(open('a', 'b'), [], [{ id: 1, members: ['a', 'b'] }]), { keep: [], end: [1] });
  assert.deepEqual(membership([...closed('a'), ...open('b')], [link('b', 'a')], [{ id: 1, members: ['a', 'b'] }]).keep, [{ id: 1, members: ['a', 'b'], replaced: [] }]);
});

// ------------------------------------------------------------ the form

const DIAGRAM = '```\ndemo.1 -> demo.2\n```';
const text = (o: { purpose?: string; entries?: string; design?: string } = {}) =>
  `## What it is for\n${o.purpose ?? 'One place for the work.'}\n\n## What each PR adds\n${o.entries ?? '- demo.1 (the queue): Keeps the order.\n- demo.2 (stacked work): Builds on the branch below.'}\n\n## The finished design\n${o.design ?? DIAGRAM}\n`;
const IDS = ['demo.1', 'demo.2'];

test('an overview reads as its purpose, an entry a member, and the design with its diagram', () => {
  const p = parseOverview(text());
  assert.equal(p.purpose, 'One place for the work.');
  assert.deepEqual(p.entries.get('demo.2'), { label: 'stacked work', text: 'Builds on the branch below.' });
  assert.equal(p.diagram, 'demo.1 -> demo.2');
  assert.deepEqual(overviewProblems(text(), IDS, null), []);
});

test('an overview is refused for each thing its form does not allow', () => {
  const bad = (t: string, re: RegExp, svg: string | null = null) => assert.match(overviewProblems(t, IDS, svg).join('\n'), re);
  bad(text({ entries: '- demo.1 (the queue): x' }), /no item for demo\.2/);
  bad(text({ entries: '- demo.1 (a): x\n- demo.2 (b): y\n- demo.9 (c): z' }), /demo\.9 is not in this stack/);
  bad(text({ entries: '- demo.1 (a): x\n- demo.1 (a): x\n- demo.2 (b): y' }), /two items for demo\.1/);
  bad(text({ entries: '- demo.1: no label\n- demo.2 (b): y' }), /- <task> \(<label>\): /);
  bad(text({ entries: '- demo.1 (one two three four five six seven eight nine): x\n- demo.2 (b): y' }), /label of demo\.1 has 9 words; the limit is 8/);
  bad(text({ entries: `- demo.1 (${'w'.repeat(81)}): x\n- demo.2 (b): y` }), /label of demo\.1 has 81 characters; the limit is 80/);
  bad(text({ entries: `- demo.1 (a): ${'word '.repeat(41)}\n- demo.2 (b): y` }), /item of demo\.1 has 41 words; the limit is 40/);
  bad(text({ entries: `- demo.1 (a): ${'w'.repeat(301)}\n- demo.2 (b): y` }), /item of demo\.1 has 301 characters; the limit is 300/);
  bad(text({ purpose: 'word '.repeat(260) }), /words besides the items; the limit is 250/);
  bad(text({ purpose: 'w'.repeat(1201) }), /"What it is for" has 1201 characters; the limit is 1200/);
  bad(text({ design: 'No diagram.' }), /has no diagram/);
  bad(text({ design: `${DIAGRAM}\n\n${DIAGRAM}` }), /one diagram/);
  bad(text({ design: `\`\`\`\n${'x'.repeat(101)}\n\`\`\`` }), /101 columns/);
  bad(text({ design: `\`\`\`\n${'x\n'.repeat(41)}\`\`\`` }), /41 lines/);
  bad(text(), /text and an SVG/, SVG);
  bad(text().replace('## What it is for', '## Why'), /"## What it is for"/);
  bad(`${text()}\n## More\nx\n`, /leave out: More/);
  assert.deepEqual(overviewProblems(text({ design: 'As drawn.' }), IDS, SVG), []);
});

test('what is in the diagram counts against no word limit', () => {
  assert.deepEqual(overviewProblems(text({ design: `\`\`\`\n${`${'a b c d e f g h '.repeat(5)}\n`.repeat(39)}\`\`\`` }), IDS, null), []);
});

// ------------------------------------------------------------ the SVG

const svg = (inner: string, attrs = 'viewBox="0 0 200 100"') => `<svg xmlns="http://www.w3.org/2000/svg" ${attrs}><rect width="200" height="100" fill="#fff"/>${inner}</svg>`;
const SVG = svg('<g id="a"><text x="4" y="9">demo.1 &amp; demo.2</text></g><use href="#a" x="9"/><path d="M0 0L9 9" style="fill:none;stroke:url(#g)"/>');

test('a plain SVG passes', () => {
  assert.deepEqual(svgProblems(SVG), []);
  assert.deepEqual(svgProblems(`<?xml version="1.0"?>\n<!-- the design -->\n${svg('<style>.a { fill: #123 }</style><defs><marker id="m"/></defs>')}`), []);
});

test('an SVG that runs, loads, or embeds anything is refused, however it is written', () => {
  const bad = (s: string, re: RegExp) => assert.match(svgProblems(s).join('\n'), re, s);
  bad(svg('<script>alert(1)</script>'), /<script>/);
  bad(svg('<SCRIPT/>'), /<SCRIPT>/);
  bad(svg('<x:script xmlns:x="http://www.w3.org/2000/svg"/>'), /<x:script>/);
  bad(svg('<foreignObject><p>x</p></foreignObject>'), /<foreignObject>/);
  bad(svg('<image href="data:image/png;base64,AA"/>'), /<image>/);
  bad(svg('<animate attributeName="href" to="x"/>'), /<animate>/);
  for (const on of ['onload', 'ONLOAD', 'onclick', 'onbegin']) bad(svg(`<g ${on}="alert(1)"/>`), new RegExp(`the attribute ${on}`));
  bad(svg('', 'viewBox="0 0 1 1" onload="alert(1)"'), /the attribute onload/);
  bad(svg("<g onload\n=\n'x'/>"), /the attribute onload/);
  bad(svg('<use href="http://127.0.0.1/a.svg#x"/>'), /a link to something else/);
  bad(svg('<use xlink:href="other.svg#x"/>'), /a link to something else/);
  bad(svg('<a href="java&#115;cript:alert(1)"><text>x</text></a>'), /<a>/);
  bad(svg('<rect fill="url(http://127.0.0.1/x)"/>'), /a link to something else/);
  bad(svg('<rect fill="u&#114;l(http://127.0.0.1/x)"/>'), /a link to something else/);
  bad(svg('<rect style="fill:u\\72l(http://127.0.0.1/x)"/>'), /a backslash/);
  bad(svg('<style>@import "http://127.0.0.1/x.css";</style>'), /@import/);
  bad(svg('<style><![CDATA[@import "x.css";]]></style>'), /CDATA/);
  bad(svg('<style>.a{fill:url("//h/x")}</style>'), /a link to something else/);
  bad(svg('<style>@font-face{src:image-set("http://h/x" 1x)}</style>'), /@/);
  bad(`<!DOCTYPE svg [<!ENTITY x "y">]>${SVG}`, /document type/);
  bad(`<?xml-stylesheet href="http://h/x.css"?>${SVG}`, /processing instruction/);
});

test('an SVG needs a viewBox, a background, its size limit, and to be well formed', () => {
  const bad = (s: string, re: RegExp) => assert.match(svgProblems(s).join('\n'), re);
  bad('<svg xmlns="http://www.w3.org/2000/svg"><rect width="100%" height="100%" fill="#fff"/></svg>', /viewBox/);
  bad('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 100"><rect width="20" height="10" fill="#fff"/></svg>', /background/);
  bad('<svg viewBox="0 0 200 100"><rect width="100%" height="100%" fill="#fff"/></svg>', /xmlns/);
  bad(svg(`<text>${'x'.repeat(33 * 1024)}</text>`), /the limit is 32 KiB/);
  bad(svg('<g>'), /not well formed/);
  bad(svg('<text>a < b</text>'), /not well formed/);
  bad(`${SVG}<g/>`, /not well formed/);
  bad('a picture', /not an SVG/);
});

// ------------------------------------------------------------ the order and the line

const m = (id: string, parent: string | null, o: Partial<StackMember> = {}): StackMember =>
  ({ id, title: `Title of ${id}`, label: `label ${id.split('.')[1]}`, parent, also: [], base: 'main', state: 'not started', short: 'not started', planned: false, ...o });
const merged = { state: 'merged, PR #7', short: 'merged' };
const prOpen = (n: number) => ({ state: `PR #${n} open`, short: `PR #${n}` });

const FORK = [m('demo.1', null, prOpen(7)), m('demo.2', 'demo.1', prOpen(9)), m('demo.3', 'demo.1', { state: 'in progress', short: 'in progress' }), m('demo.4', 'demo.2')];

test('the order is a tree, with each member\'s state, and marks this PR', () => {
  assert.deepEqual(orderTree(FORK, 'demo.2').map((l) => l.trimEnd()), [
    'main',
    '└─ demo.1  label 1        PR #7 open',
    '   ├─ demo.2  label 2     PR #9 open   ← this PR',
    '   │  └─ demo.4  label 4  not started',
    '   └─ demo.3  label 3     in progress',
  ]);
});

test('a member that depends on two stands under the one it builds on, and names the other; one with no label shows its title', () => {
  const lines = orderTree([m('demo.1', null), m('demo.2', null), m('demo.3', 'demo.1', { also: ['demo.2'], label: null })], 'demo.3').join('\n');
  assert.match(lines, /├─ demo\.1.*\n│  └─ demo\.3  Title of demo\.3 +not started +also after demo\.2 +← this PR\n└─ demo\.2/);
});

const line = (members: StackMember[], me: string, o: { written?: boolean; changed?: boolean } = {}) => placeLine({ members, me, open: 's', written: o.written ?? true, changed: o.changed ?? false });

test('in a straight stack the line gives the place, what is below, what this adds, and what comes later', () => {
  const three = [m('demo.1', null, merged), m('demo.2', 'demo.1', prOpen(9)), m('demo.3', 'demo.2')];
  assert.equal(line(three, 'demo.2'), 'In the stack, 2 of 3: on "label 1" (merged); adds "label 2"; later "label 3" (not started). Overview: s');
  assert.equal(line(three, 'demo.1'), 'In the stack, 1 of 3: adds "label 1"; later "label 2" (PR #9) and 1 more. Overview: s');
  assert.equal(line(three, 'demo.3'), 'In the stack, 3 of 3: on "label 2" (PR #9) and 1 more; adds "label 3". Overview: s');
});

test('in a fork the line gives no count, and says what is beside this PR', () => {
  assert.equal(line(FORK, 'demo.2'), 'In the stack: on "label 1" (PR #7); beside "label 3" (in progress); adds "label 2"; later "label 4" (not started). Overview: s');
  assert.equal(line(FORK, 'demo.1'), 'In the stack: adds "label 1"; later "label 2" (PR #9) and 2 more. Overview: s');
});

test('the line says what no session checked, that no overview is written, and that it changed since it was read', () => {
  const two = [m('demo.1', null, merged), m('demo.2', 'demo.1', { ...prOpen(9), planned: true })];
  assert.match(line(two, 'demo.2'), /adds "label 2", as planned\. Overview: s$/);
  assert.match(line(two, 'demo.2', { changed: true }), /Overview, changed since you read it: s$/);
  const none = two.map((x) => ({ ...x, label: null, planned: false }));
  assert.equal(line(none, 'demo.2', { written: false }), 'In the stack, 2 of 2: on "Title of demo.1" (merged); adds "Title of demo.2". The overview is not written yet: s');
});

test('the line is one line of at most 240 characters, however long the labels and however wide the fork', () => {
  const long = (x: StackMember) => ({ ...x, label: `${x.id} ${'long '.repeat(15)}`.slice(0, 80) });
  const wide = [m('demo.1', null), ...Array.from({ length: 20 }, (_, i) => m(`demo.${i + 2}`, 'demo.1')), m('demo.99', 'demo.2')].map(long);
  for (const x of wide) {
    const l = line(wide, x.id, { changed: true });
    assert.ok(l.length <= 240, `${l.length}: ${l}`);
    assert.doesNotMatch(l, /\n/);
    assert.match(l, /adds ".+"/);
    assert.match(l, /: s$/);
  }
  // The ones beside are counted before anything else is shortened.
  const some = FORK.map((x) => ({ ...x, label: `${x.id} ${'w'.repeat(45)}` }));
  assert.match(line(some, 'demo.2'), /; 1 beside; /);
});

// ------------------------------------------------------------ what changed

test('the changes are the lines that differ, by section', () => {
  const now = text({ entries: '- demo.1 (the queue): Keeps the order.\n- demo.2 (stacked work): Rebases by itself.' });
  assert.deepEqual(overviewChanges(text(), now), [{
    section: 'What each PR adds',
    lines: [{ sign: '-', text: '- demo.2 (stacked work): Builds on the branch below.' }, { sign: '+', text: '- demo.2 (stacked work): Rebases by itself.' }],
  }]);
  assert.deepEqual(overviewChanges(text(), text()), []);
});

// ------------------------------------------------------------ [stack] points, and names

test('a [stack] point is told by its tag, and leaves what is posted with its section when it is alone', () => {
  assert.ok(isStackPoint('[stack] It limits the next.'));
  assert.ok(isStackPoint('**[stack]** It limits the next.'));
  assert.ok(!isStackPoint('The [stack] tag.'));
  const b = '## Where I disagree\n- [stack] demo.3 needs the column.\n- The retry is short.\n\n## The bigger picture\nMore.';
  assert.equal(withoutStackPoints(b), '## Where I disagree\n- The retry is short.\n\n## The bigger picture\nMore.');
  assert.equal(withoutStackPoints('## Where I disagree\n- [stack] demo.3 needs the column.'), '');
});

test('a member with no PR is named by its ID, its branch, or its full title, outside [stack] points alone', () => {
  const held = [{ id: 'demo.3', branch: 'feat/three', title: 'Add the third thing' }];
  const b = (s: string) => namesHeld(`## The bigger picture\n${s}`, held);
  assert.deepEqual(b('It helps demo.3 most.'), ['demo.3']);
  assert.deepEqual(b('It helps demo.31 most.'), []);
  assert.deepEqual(b('See `feat/three`.'), ['feat/three']);
  assert.deepEqual(b('See feat/three-b.'), []);
  assert.deepEqual(b('It helps to add the  third thing.'), ['Add the third thing']);
  assert.deepEqual(namesHeld('## Where I disagree\n- [stack] It limits demo.3.', held), []);
});

test('a branch is held in each way Git and GitHub write it, and another branch or a path is not', () => {
  const b = (s: string) => namesHeld(`## The bigger picture\n${s}`, [{ id: 'demo.3', branch: 'feat/three', title: 'Add the third thing' }]);
  for (const s of ['origin/feat/three', 'refs/heads/feat/three', 'heads/feat/three', 'refs/remotes/fork/feat/three', 'remotes/fork/feat/three', 'main..feat/three', 'main...feat/three', 'main..origin/feat/three', 'feat/three..main', 'someone:feat/three', 'feat/three:src/a.ts',
    'https://github.com/acme/demo/tree/feat/three', 'https://github.com/acme/demo/blob/feat/three/src/a.ts', 'https://github.com/acme/demo/compare/main...feat/three']) assert.deepEqual(b(`See ${s}.`), ['feat/three'], s);
  for (const s of ['origin/feat/three-b', 'refs/heads/feat/three/b', 'my-feat/three', 'src/feat/three', 'xorigin/feat/three', 'refs/heads/other/feat/three', 'feat/three.ts']) assert.deepEqual(b(`See ${s}.`), [], s);
});

test('a branch is held after the name of each remote there is, and after no other name', () => {
  const b = (s: string, remotes: string[] | null) => namesHeld(`## The bigger picture\n${s}`, [{ id: 'demo.3', branch: 'feat/three', title: 'Add the third thing' }], remotes);
  const remotes = ['origin', 'fork', 'team/mirror', 'a.b+c'];
  for (const s of ['fork/feat/three', 'team/mirror/feat/three', 'a.b+c/feat/three', 'main..fork/feat/three', 'remotes/team/mirror/feat/three', 'refs/remotes/team/mirror/feat/three', 'origin/feat/three', 'upstream/feat/three']) assert.deepEqual(b(`See ${s}.`, remotes), ['feat/three'], s);
  for (const s of ['src/feat/three', 'src/fork/feat/three', 'xfork/feat/three', 'axb+c/feat/three', 'fork/feat/three-b', 'fork/other/feat/three', 'fork/feat/three.ts']) assert.deepEqual(b(`See ${s}.`, remotes), [], s);
  assert.deepEqual(b('See fork/feat/three.', ['origin']), []);
  // With the remotes not known, any name before it may be one's; the branch in a longer name, and other text, is no more held than before.
  for (const s of ['fork/feat/three', 'team/mirror/feat/three', 'src/feat/three', 'main..fork/feat/three']) assert.deepEqual(b(`See ${s}.`, null), ['feat/three'], s);
  for (const s of ['fork/feat/three-b', 'fork/my-feat/three', 'src/three', 'feat/three.ts']) assert.deepEqual(b(`See ${s}.`, null), [], s);
});

test('a title of one word, and the short name the developer gave, are held as a full title is', () => {
  const b = (s: string) => namesHeld(`## The bigger picture\n${s}`, [{ id: 'demo.3', branch: 'feat/three', title: 'Moonbridge', name: 'far side' }]);
  assert.deepEqual(b('This prepares Moonbridge.'), ['Moonbridge']);
  assert.deepEqual(b('This prepares moonbridge.'), ['Moonbridge']);
  assert.deepEqual(b('This prepares Moonbridges.'), []);
  assert.deepEqual(b('This reaches the far side.'), ['far side']);
});

// ------------------------------------------------------------ the index

const im = (i: number, o: Partial<IndexMember> = {}): IndexMember => ({
  id: `demo.${i}`, label: `label ${i}`, entry: `Adds ${i}. ${'w '.repeat(100)}`, state: 'not started', fresh: null, distance: Math.abs(i - 50),
  brief: 'b'.repeat(4000), files: [`src/${i}.ts +10 -2`], both: [], dir: `/case/stack/demo.${i}`, ...o,
});
const index = (members: IndexMember[], o: { diagram?: string; purpose?: string } = {}) =>
  stackIndex({ me: 'demo.50', place: 'In the stack: adds "label 50".', purpose: o.purpose ?? 'Why.', design: '', members, diagram: o.diagram ?? null, svg: null, overviewFile: '/case/stack/overview.md', membersFile: '/case/stack/members.md', dir: '/case/stack' });
const bytes = (s: string) => Buffer.byteLength(s);

test('the index of a small stack holds all of it, and what is new', () => {
  const r = index([im(49, { fresh: 'a new commit' }), im(50), im(51, { both: ['src/50.ts'] })], { diagram: 'demo.49 -> demo.50' });
  assert.match(r.text, /demo\.49.*\n[\s\S]*NEW since the overview: a new commit/);
  assert.match(r.text, /this PR changes too: src\/50\.ts/);
  assert.match(r.text, /demo\.49 -> demo\.50/);
  assert.match(r.text, /Nothing is left out/);
  assert.deepEqual([...r.shown].sort(), ['demo.49', 'demo.50', 'demo.51']);
});

test('the index of 100 members is at most 24 KiB, with the purpose, this PR\'s entry and the nearest in it, and names the files that have the rest', () => {
  const all = Array.from({ length: 100 }, (_, i) => im(i + 1, i === 98 ? { fresh: 'a new brief' } : {}));
  // A diagram of characters that take three bytes each, and an overview that alone passes the limit.
  const r = index(all, { diagram: Array(40).fill('─'.repeat(100)).join('\n'), purpose: '€'.repeat(1200) });
  assert.ok(bytes(r.text) <= INDEX_LIMIT, `${bytes(r.text)}`);
  assert.equal(INDEX_LIMIT, 24 * 1024);
  assert.match(r.text, /€{1200}/);
  assert.match(r.text, /Adds 50\./);
  for (const i of [47, 48, 49, 51, 52, 53]) assert.match(r.text, new RegExp(`Adds ${i}\\.`));
  assert.match(r.text, /Adds 99\./);
  assert.match(r.text, /left out/i);
  assert.match(r.text, /\/case\/stack\/overview\.md/);
  assert.match(r.text, /\/case\/stack\/members\.md/);
  assert.ok(!r.shown.has('demo.1') && r.shown.has('demo.99'));
});

test('an item too large for the index is shown smaller, so a reading always takes something in, what is new before what is near', () => {
  // The worst one can be: long paths, and four bytes a character everywhere.
  const huge = { files: Array.from({ length: 30 }, (_, i) => `src/${'d'.repeat(900)}/${i}.ts +1 -1`), both: Array.from({ length: 30 }, (_, i) => `src/${'d'.repeat(900)}/${i}.ts`), brief: '😀'.repeat(4000), label: '😀'.repeat(80), entry: '😀'.repeat(300) };
  const one = index([im(50, huge), im(51, { ...huge, fresh: 'its brief' })], { purpose: '😀'.repeat(1200) });
  assert.ok(bytes(one.text) <= INDEX_LIMIT, `${bytes(one.text)}`);
  assert.ok(one.shown.has('demo.51'));
  assert.match(one.text, /and \d+ more/);
  // Read over and over, taking in what each reading shows: every member gets its turn.
  const left = new Set(Array.from({ length: 12 }, (_, i) => `demo.${i + 51}`));
  for (let n = 0; left.size; n++) {
    const members = [im(50), ...Array.from({ length: 12 }, (_, i) => im(i + 51, { ...huge, fresh: left.has(`demo.${i + 51}`) ? 'its brief' : null }))];
    const r = stackIndex({ me: 'demo.50', place: '', purpose: '😀'.repeat(1200), design: '', members, diagram: null, svg: null, overviewFile: '/o', membersFile: '/m', dir: '/d', newFirst: true });
    const before = left.size;
    for (const id of r.shown) left.delete(id);
    assert.ok(left.size < before, `reading ${n + 1} took nothing in`);
  }
});

const LINE = [m('demo.1', null), m('demo.2', 'demo.1'), m('demo.3', 'demo.2')];

test('where no overview is to come, the line says nothing of one', () => {
  const line = placeLine({ members: LINE, me: 'demo.2', open: null, written: false, changed: false });
  assert.doesNotMatch(line, /overview/i);
  assert.match(line, /^In the stack, 2 of 3: .*\.$/);
});

test('the page has an entry for each member there is now, marked where no session checked it, and none for one that left', () => {
  const text = ['## What it is for', '', 'Why.', '', '## What each PR adds', '', '- demo.1 (one): adds one.', '- demo.2 (two): adds two.', '- demo.9 (nine): adds nine.', '', '## The finished design', '', '```', 'one (demo.1) -> two (demo.2)', '```'].join('\n');
  const shown = overviewPage(text, [{ ...LINE[0]!, planned: true }, LINE[1]!, LINE[2]!]);
  assert.match(shown, /- demo\.1 \([^)]*\): [^\n]*as planned/);
  assert.match(shown, /- demo\.2 \([^)]*\): (?!.*as planned)/);
  assert.match(shown, /- demo\.3 \([^)]*\): the overview has no entry for it yet/);
  assert.doesNotMatch(shown, /demo\.9 \(/);
  assert.match(shown, /## The finished design/);
});
