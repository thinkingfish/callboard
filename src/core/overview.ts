// A stack's overview: the advisor's page about the whole of a stack, which
// each PR's question opens (docs/journal/2026-12-30-stack-briefings.md). Here
// are its rules: which tasks it covers, its form, what a diagram may hold,
// how the order and the one-line place of a PR read, what changed between two
// versions, and how much of a stack a session is given to read whole. A
// member is a task of the stack. Pure: src/overview.ts keeps the rows.
import { listItems, withoutPoints } from './points.ts';
import { words } from './prose.ts';
import { bodyUnder, headingList, norm, outline } from './sections.ts';

// ---------------------------------------------------------------- which tasks it covers

export interface Node {
  id: string;
  open: boolean;
}

/** task depends on after. Lists of them are oldest first. */
export interface Joined {
  task: string;
  after: string;
}

/** An overview that goes on, or (id null) a new one: its members in the order they joined, and the overviews it takes the place of. */
export interface Kept {
  id: number | null;
  members: string[];
  replaced: number[];
}

/**
 * The overviews a workspace's tasks and links make, given those there are,
 * oldest first. Links join open tasks, directly or through others, and
 * through members that closed. A closed task joins only as a new overview is
 * made, by a direct link of an open member, and no link is followed through
 * it to a closed task that is no member: old links between closed tasks would
 * join most of a workspace. Each stack is worked out whole before an overview
 * takes it, so a task is in one, and the next pass finds nothing to change.
 */
export function membership(tasks: readonly Node[], links: readonly Joined[], known: readonly { id: number; members: readonly string[] }[]): { keep: Kept[]; end: number[] } {
  const there = new Map(tasks.map((t) => [t.id, t.open]));
  const isOpen = (id: string) => there.get(id) === true;
  const has = known.map((k) => ({ id: k.id, members: k.members.filter((m) => there.has(m)) }));
  const inOne = new Set(has.flatMap((k) => k.members));
  // The closed tasks that new overviews bring in. Each may join what stood apart, so the stacks are worked out again with them.
  const under = new Set<string>();
  for (;;) {
    const parts = joined(tasks.filter((t) => t.open || inOne.has(t.id) || under.has(t.id)).map((t) => t.id), links);
    const { keep, end } = given(parts, has, isOpen);
    const taken = new Set(keep.flatMap((k) => k.members));
    const fresh = parts.filter((part) => !part.some((m) => taken.has(m)) && part.filter(isOpen).length > 1);
    const more = links.filter((l) => isOpen(l.task) && there.get(l.after) === false && !inOne.has(l.after) && !under.has(l.after) && fresh.some((part) => part.includes(l.task)));
    if (!more.length) return { keep: [...keep, ...fresh.map((part) => ({ id: null, members: [...part.filter((m) => under.has(m)), ...part.filter((m) => !under.has(m))], replaced: [] }))], end };
    for (const l of more) under.add(l.after);
  }
}

/** The stacks that links make of these tasks, each in the tasks' order; a task alone is one of its own. */
function joined(ids: readonly string[], links: readonly Joined[]): string[][] {
  const partOf = new Map(ids.map((id) => [id, id]));
  const root = (id: string): string => (partOf.get(id) === id ? id : root(partOf.get(id)!));
  for (const l of links) if (partOf.has(l.task) && partOf.has(l.after)) partOf.set(root(l.task), root(l.after));
  const parts = new Map<string, string[]>();
  for (const id of ids) parts.set(root(id), [...(parts.get(root(id)) ?? []), id]);
  return [...parts.values()];
}

/** Which overview goes on with which stack, the oldest first, and which end. */
function given(parts: readonly string[][], has: readonly { id: number; members: readonly string[] }[], isOpen: (id: string) => boolean): { keep: Kept[]; end: number[] } {
  const partOf = new Map(parts.flatMap((part) => part.map((id) => [id, part] as const)));
  const keep: Kept[] = [];
  const end: number[] = [];
  const taken = new Set<string>();
  const replaced = new Set<number>();
  // A closed member that nothing links to open work any more stays with what is left of its stack.
  const stray = (m: string) => !taken.has(m) && !partOf.get(m)!.some(isOpen);
  for (const [i, k] of has.entries()) {
    if (replaced.has(k.id)) continue; // An older one took its place.
    // Of a stack that split, or that an older overview took some members of, the part with the open member that joined first.
    const first = k.members.find((m) => isOpen(m) && !taken.has(m));
    const part = first === undefined ? [] : partOf.get(first)!;
    // The others whose open members are all here.
    const others = first === undefined ? [] : has.slice(i + 1).filter((o) => !replaced.has(o.id) && o.members.some(isOpen) && o.members.filter(isOpen).every((m) => part.includes(m)));
    const members = [...new Set([...[k, ...others].flatMap((o) => o.members.filter((m) => part.includes(m) || stray(m))), ...part])];
    if (first === undefined || members.length < 2) {
      end.push(k.id);
      continue;
    }
    for (const m of members) taken.add(m);
    for (const o of others) replaced.add(o.id);
    keep.push({ id: k.id, members, replaced: others.map((o) => o.id) });
  }
  return { keep, end };
}

// ---------------------------------------------------------------- its form

export const PURPOSE = 'What it is for';
export const ADDS = 'What each PR adds';
export const DESIGN = 'The finished design';
const TITLES = [PURPOSE, ADDS, DESIGN];

/** The words of an overview, its entries and its diagram aside. */
export const OVERVIEW_WORDS = 250;
export const PURPOSE_CHARS = 1200;
export const LABEL = { words: 8, chars: 80 };
export const ENTRY = { words: 40, chars: 300 };
export const DIAGRAM = { columns: 100, lines: 40 };
export const SVG_LIMIT = 32 * 1024;
/** A version's text, by the command and again when Callboard takes it in. */
export const OVERVIEW_LIMIT = 128 * 1024;
export const WHY_LIMIT = 300;

export interface Entry {
  label: string;
  text: string;
}

export interface Overview {
  purpose: string;
  entries: Map<string, Entry>;
  /** The finished design in words, without its diagram. */
  design: string;
  /** The diagram drawn as text, without its fence; null when there is none. */
  diagram: string | null;
}

const ITEM = /^([\w.-]+)\s+\((.+?)\):\s+([\s\S]+)$/;

/** The fenced blocks of a text, each without its fence, and the text without them. */
function fences(text: string): { blocks: string[]; rest: string } {
  const lines = text.split('\n');
  const o = outline(lines);
  const blocks: string[] = [];
  const rest: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (!o[i + 1]?.code) {
      rest.push(lines[i]!);
      continue;
    }
    let j = i + 1;
    while (o[j]?.code) j++;
    blocks.push(lines.slice(i + 1, j - 1).join('\n'));
    i = j - 1;
  }
  return { blocks, rest: rest.join('\n').trim() };
}

export function parseOverview(text: string): Overview {
  const entries = new Map<string, Entry>();
  for (const item of listItems(bodyUnder(text, ADDS) ?? '').items) {
    const x = ITEM.exec(item);
    if (x) entries.set(x[1]!, { label: x[2]!.trim(), text: x[3]!.replace(/\s+/g, ' ').trim() });
  }
  const { blocks, rest } = fences(bodyUnder(text, DESIGN) ?? '');
  return { purpose: bodyUnder(text, PURPOSE) ?? '', entries, design: rest, diagram: blocks[0] ?? null };
}

/** What an overview breaks of its form, each as a sentence that says what to do; none when it may be stored. ids: the members it was written for. */
export function overviewProblems(text: string, ids: readonly string[], svg: string | null): string[] {
  const out: string[] = [];
  const over = (what: string, n: number, unit: string, limit: number) => {
    if (n > limit) out.push(`${what} has ${n} ${unit}; the limit is ${limit}.`);
  };
  if (Buffer.byteLength(text) > OVERVIEW_LIMIT) return [`the overview is larger than ${OVERVIEW_LIMIT / 1024} KiB.`];
  const heads = headingList(text);
  for (const t of TITLES) {
    if (heads.filter((h) => norm(h) === norm(t)).length !== 1 || !bodyUnder(text, t)) out.push(`the overview has one section "## ${t}", with something in it.`);
  }
  const extra = heads.filter((h) => !TITLES.some((t) => norm(t) === norm(h)));
  if (extra.length) out.push(`an overview has only "## ${TITLES.join('", "## ')}"; leave out: ${extra.join('; ')}.`);
  if (out.length) return out;

  const { items, problem } = listItems(bodyUnder(text, ADDS)!);
  if (problem) out.push(`"${ADDS}" is a list, one item a task: ${problem}.`);
  const seen: string[] = [];
  for (const item of items) {
    const x = ITEM.exec(item);
    if (!x) {
      out.push(`"${item.split('\n')[0]!.slice(0, 60)}" does not read as "- <task> (<label>): <what its PR adds>".`);
      continue;
    }
    const [id, label, says] = [x[1]!, x[2]!.trim(), x[3]!.replace(/\s+/g, ' ').trim()];
    if (!ids.includes(id)) out.push(`${id} is not in this stack.`);
    if (seen.includes(id)) out.push(`there are two items for ${id}.`);
    seen.push(id);
    over(`the label of ${id}`, words(label), 'words', LABEL.words);
    over(`the label of ${id}`, label.length, 'characters', LABEL.chars);
    over(`the item of ${id}`, words(says), 'words', ENTRY.words);
    over(`the item of ${id}`, says.length, 'characters', ENTRY.chars);
  }
  for (const id of ids) if (!seen.includes(id) && !items.some((i) => i.startsWith(`${id}:`))) out.push(`there is no item for ${id}.`);

  const purpose = bodyUnder(text, PURPOSE)!;
  over(`"${PURPOSE}"`, purpose.length, 'characters', PURPOSE_CHARS);
  const { blocks, rest } = fences(bodyUnder(text, DESIGN)!);
  const w = words(purpose) + words(rest);
  if (w > OVERVIEW_WORDS) out.push(`the overview has ${w} words besides the items; the limit is ${OVERVIEW_WORDS}.`);
  if (svg !== null && blocks.length) out.push('the overview has a diagram as text and an SVG: keep one.');
  else if (svg === null && !blocks.length) out.push(`"${DESIGN}" has no diagram: draw one in a fenced block, or hand in an SVG with --svg.`);
  else if (blocks.length > 1) out.push(`"${DESIGN}" has ${blocks.length} fenced blocks: keep one diagram.`);
  if (blocks.length) {
    const rows = blocks[0]!.replace(/\n+$/, '').split('\n');
    const wide = Math.max(...rows.map((l) => [...l].length));
    if (wide > DIAGRAM.columns) out.push(`the diagram is ${wide} columns wide; the limit is ${DIAGRAM.columns}.`);
    if (rows.length > DIAGRAM.lines) out.push(`the diagram has ${rows.length} lines; the limit is ${DIAGRAM.lines}.`);
  }
  if (svg !== null) out.push(...svgProblems(svg));
  return out;
}

// ---------------------------------------------------------------- a diagram as SVG

const SVG_NS = 'http://www.w3.org/2000/svg';

/** What a diagram is drawn with. Anything else is refused: what runs, loads, embeds, links, or moves. */
const ELEMENTS = new Set([
  'svg', 'g', 'defs', 'symbol', 'use', 'title', 'desc', 'style', 'path', 'rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon',
  'text', 'tspan', 'textPath', 'marker', 'pattern', 'clipPath', 'mask', 'linearGradient', 'radialGradient', 'stop',
]);

const TAG = /^<([^\s/>=<"'&]+)((?:\s+[^\s=/><"']+\s*=\s*(?:"[^"<]*"|'[^'<]*'))*)\s*(\/?)>/;
const ATTRIBUTE = /([^\s=]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const REFERENCE = /&(?:#(\d{1,7})|#x([0-9a-f]{1,6})|([a-z]+));/gi;

/** A text with its character references read; null for one that names an entity XML does not have. */
function decoded(s: string): string | null {
  let ok = !/&(?!(?:#\d{1,7}|#x[0-9a-fA-F]{1,6}|amp|lt|gt|quot|apos);)/.test(s);
  const out = s.replace(REFERENCE, (_, dec?: string, hex?: string, name?: string) => {
    if (name) return ENTITIES[name] ?? '';
    const n = dec ? Number(dec) : parseInt(hex!, 16);
    if (n > 0x10ffff) ok = false;
    return n > 0x10ffff ? '' : String.fromCodePoint(n);
  });
  return ok ? out : null;
}

const OUTSIDE = 'a link to something else than a part of itself';

/** What a style, or the value of any attribute, may not hold. */
function styleProblems(css: string, sheet: boolean): string[] {
  const out: string[] = [];
  if (css.includes('\\')) out.push('a backslash in a style or an attribute');
  if (sheet && /@/.test(css)) out.push(/@import/i.test(css) ? '@import in its style' : 'an @ rule in its style');
  for (const m of css.matchAll(/url\s*\(\s*(["']?)([^)]*)/gi)) if (!m[2]!.startsWith('#')) out.push(OUTSIDE);
  if (/\b(?:image-set|image|cross-fade|src)\s*\(/i.test(css)) out.push(OUTSIDE);
  return out;
}

/**
 * Why Callboard does not take an SVG; none when it does. The console shows one
 * only in an img, where nothing in it runs or loads; this is for the programs
 * that read the file, such as timg.
 */
export function svgProblems(svg: string): string[] {
  const size = Buffer.byteLength(svg);
  if (size > SVG_LIMIT) return [`the SVG is ${size} bytes; the limit is ${SVG_LIMIT / 1024} KiB.`];
  const holds = new Set<string>();
  const open: string[] = [];
  let rootDone = false;
  let box: number[] | null = null;
  let namespace = false;
  let ground = false;
  const broken = (why: string) => [`the SVG is not well formed: ${why}.`];
  let at = 0;
  const s = svg.replace(/^\uFEFF/, '').trim();
  const declared = /^<\?xml\s[^?]*\?>/.exec(s);
  if (declared) at = declared[0].length;
  while (at < s.length) {
    const next = s.indexOf('<', at);
    const between = s.slice(at, next < 0 ? s.length : next);
    if (between.trim() && !open.length) return at || rootDone ? broken('it has text outside its svg element') : ['the file is not an SVG: it starts with something else.'];
    if (decoded(between) === null) return broken('a & that starts no character reference');
    if (open.at(-1) === 'style') styleProblems(decoded(between)!, true).forEach((p) => holds.add(p));
    if (next < 0) break;
    const rest = s.slice(next);
    if (rest.startsWith('<!--')) {
      const end = rest.indexOf('-->');
      if (end < 0) return broken('a comment does not end');
      at = next + end + 3;
      continue;
    }
    if (rest.startsWith('<![CDATA[')) {
      holds.add('a CDATA section');
      const end = rest.indexOf(']]>');
      if (end < 0) return broken('a CDATA section does not end');
      at = next + end + 3;
      continue;
    }
    // What a document type or an instruction does to the rest is not read any further.
    if (rest.startsWith('<!')) return ['the SVG holds a document type: leave it out.'];
    if (rest.startsWith('<?')) return ['the SVG holds a processing instruction: leave it out.'];
    const close = /^<\/([^\s>]+)\s*>/.exec(rest);
    if (close) {
      if (open.pop() !== close[1]) return broken(`</${close[1]}> closes nothing`);
      if (!open.length) rootDone = true;
      at = next + close[0].length;
      continue;
    }
    const tag = TAG.exec(rest);
    if (!tag) return broken(`"${rest.slice(0, 30).replace(/\s+/g, ' ')}" is no tag`);
    const [whole, name, attributes, empty] = tag as unknown as [string, string, string, string];
    if (rootDone) return broken('something follows its svg element');
    if (!open.length && name !== 'svg') return ['the file is not an SVG: its first element is another.'];
    if (!ELEMENTS.has(name)) holds.add(`<${name}>`);
    const values = new Map<string, string>();
    for (const a of attributes.matchAll(ATTRIBUTE)) {
      const [key, value] = [a[1]!, decoded(a[2] ?? a[3] ?? '')];
      if (value === null) return broken('a & that starts no character reference');
      if (values.has(key)) return broken(`${name} has the attribute ${key} twice`);
      values.set(key, value);
      const local = key.slice(key.indexOf(':') + 1).toLowerCase();
      if (/^on/i.test(local)) holds.add(`the attribute ${key}`);
      if ((local === 'href' || local === 'src') && !value.startsWith('#')) holds.add(OUTSIDE);
      if (key.toLowerCase() === 'xml:base') holds.add('the attribute xml:base');
      if (key === 'xmlns' && value !== SVG_NS) holds.add('another namespace');
      styleProblems(value, false).forEach((p) => holds.add(p));
    }
    if (!open.length) {
      namespace = values.has('xmlns');
      box = values.get('viewBox')?.trim().split(/[\s,]+/).map(Number) ?? null;
      ground = /\bbackground(?:-color)?\s*:/.test(values.get('style') ?? '');
    }
    const covers = (v: string | undefined, side: number) => v === '100%' || Number.parseFloat(v ?? '') >= side;
    if (name === 'rect' && box && values.get('fill') !== 'none' && covers(values.get('width'), box[2]!) && covers(values.get('height'), box[3]!)) ground = true;
    if (!empty) open.push(name);
    else if (!open.length) rootDone = true;
    at = next + whole.length;
  }
  if (open.length) return broken(`<${open.at(-1)}> is not closed`);
  if (!rootDone) return ['the file is not an SVG: it has no svg element.'];
  const out = holds.size ? [`the SVG holds ${[...holds].join(', ')}: draw it with shapes, text, and its own styles alone.`] : [];
  if (!namespace) out.push(`the svg element needs xmlns="${SVG_NS}".`);
  if (!box || box.length !== 4 || box.some((n) => !Number.isFinite(n)) || box[2]! <= 0 || box[3]! <= 0) out.push('the svg element needs a viewBox of four numbers.');
  else if (!ground) out.push('the SVG needs a background of its own, so that it reads in every theme: a first rect as large as its viewBox.');
  return out;
}

// ---------------------------------------------------------------- the order, and a PR's place in it

/** A member as the developer reads of it. Lists of them are in the order they joined. */
export interface StackMember {
  id: string;
  title: string;
  /** What the overview calls it; null before one says. */
  label: string | null;
  /** The member it builds on, or, before it does, the first it was linked to; null for one that starts at its base. */
  parent: string | null;
  /** The other members it depends on. */
  also: string[];
  /** The branch it goes into in the end. */
  base: string;
  /** How it stands: "merged, PR #7", "PR #9 open", "in progress", "not started". */
  state: string;
  /** The same for the place line: "merged", "PR #9". */
  short: string;
  /** Whether it has a change that no session checked its entry against. */
  planned: boolean;
}

const nameOf = (m: StackMember) => m.label ?? m.title;

/** The members as a tree, each under the one it builds on, with its state; me: the task whose question this stands beside. */
export function orderTree(members: readonly StackMember[], me: string | null): string[] {
  const rows: { left: string; m: StackMember }[] = [];
  const under = (parent: string | null, base: string) => members.filter((m) => m.parent === parent && (parent !== null || m.base === base));
  const draw = (list: StackMember[], indent: string) => list.forEach((m, i) => {
    const last = i === list.length - 1;
    rows.push({ left: `${indent}${last ? '└─' : '├─'} ${m.id}  ${nameOf(m)}`, m });
    draw(under(m.id, m.base), `${indent}${last ? '   ' : '│  '}`);
  });
  const out: string[] = [];
  const bases = [...new Set(members.filter((m) => m.parent === null).map((m) => m.base))];
  const starts = bases.map((base) => {
    const from = rows.length;
    draw(under(null, base), '');
    return { base, from, to: rows.length };
  });
  const wide = Math.max(0, ...rows.map((r) => [...r.left].length));
  const state = Math.max(0, ...rows.map((r) => r.m.state.length));
  for (const b of starts) {
    out.push(b.base);
    for (const { left, m } of rows.slice(b.from, b.to)) {
      out.push([left + ' '.repeat(wide - [...left].length), m.state.padEnd(state), m.also.length ? `also after ${m.also.join(', ')}` : '', m.id === me ? '← this PR' : ''].filter(Boolean).join('  ').trimEnd());
    }
  }
  return out;
}

/** The members a member depends on, directly or through others: nearest first. */
export function below(members: readonly StackMember[], id: string): string[] {
  const out: string[] = [];
  for (const queue = [id]; queue.length;) {
    const m = members.find((x) => x.id === queue[0]);
    queue.shift();
    for (const d of m ? [m.parent, ...m.also] : []) {
      if (d === null || out.includes(d)) continue;
      out.push(d);
      queue.push(d);
    }
  }
  return out;
}

/** The members that depend on a member, directly or through others: nearest first. */
export function above(members: readonly StackMember[], id: string): string[] {
  const out: string[] = [];
  for (const queue = [id]; queue.length;) {
    const at = queue.shift()!;
    for (const m of members) {
      if (out.includes(m.id) || !(m.parent === at || m.also.includes(at))) continue;
      out.push(m.id);
      queue.push(m.id);
    }
  }
  return out;
}

/** The members in their order when each stands on the one before; null for a stack that forks or joins. */
function straight(members: readonly StackMember[]): string[] | null {
  const first = members.filter((m) => m.parent === null);
  if (first.length !== 1 || members.some((m) => m.also.length || members.filter((x) => x.parent === m.id).length > 1)) return null;
  return [first[0]!.id, ...above(members, first[0]!.id)];
}

export const PLACE_LIMIT = 240;

const clip = (s: string, n: number) => ([...s].length <= n ? s : `${[...s].slice(0, n - 1).join('').trimEnd()}…`);

/**
 * A PR's place in its stack, in one line of at most 240 characters: what it
 * stands on, what is beside it, what it adds, and what comes later. open says
 * how to open the overview: a key, or a command; null to say nothing of one.
 */
export function placeLine(a: { members: readonly StackMember[]; me: string; open: string | null; written: boolean; changed: boolean }): string {
  const by = new Map(a.members.map((m) => [m.id, m]));
  const mine = by.get(a.me)!;
  const [down, up] = [below(a.members, a.me), above(a.members, a.me)];
  const beside = a.members.map((m) => m.id).filter((id) => id !== a.me && !down.includes(id) && !up.includes(id));
  const chain = straight(a.members);
  const end = a.open === null ? '' : !a.written ? `The overview is not written yet: ${a.open}` : a.changed ? `Overview, changed since you read it: ${a.open}` : `Overview: ${a.open}`;
  const say = (chars: number, countBeside: boolean): string => {
    const near = (ids: string[]) => {
      const m = by.get(ids[0]!)!;
      return `"${clip(nameOf(m), chars)}" (${m.short}${m.planned ? ', as planned' : ''})${ids.length > 1 ? ` and ${ids.length - 1} more` : ''}`;
    };
    const parts = [
      down.length ? `on ${near(down)}` : '',
      beside.length ? (countBeside ? `${beside.length} beside` : `beside ${near(beside)}`) : '',
      `adds "${clip(nameOf(mine), chars)}"${mine.planned ? ', as planned' : ''}`,
      up.length ? `later ${near(up)}` : '',
    ].filter(Boolean);
    return `In the stack${chain ? `, ${chain.indexOf(a.me) + 1} of ${chain.length}` : ''}: ${parts.join('; ')}. ${end}`.replace(/\s+/g, ' ').trimEnd();
  };
  let line = say(LABEL.chars, false);
  for (let chars = LABEL.chars; line.length > PLACE_LIMIT && chars > 6; chars -= 2) line = say(chars, true);
  return line;
}

/** An overview as the page shows it, in Markdown: an entry for each member there is now, marked where no session checked it against the member's change. */
export function overviewPage(text: string, members: readonly StackMember[]): string {
  const o = parseOverview(text);
  return [
    `## ${PURPOSE}`, '', o.purpose, '', `## ${ADDS}`, '',
    ...members.map((m) => {
      const e = o.entries.get(m.id);
      return e ? `- ${m.id} (${e.label}): ${e.text}${m.planned ? ' *(as planned: no session has checked this against its present change)*' : ''}` : `- ${m.id} (${m.title}): the overview has no entry for it yet`;
    }),
    '', `## ${DESIGN}`, '', ...(o.design ? [o.design, ''] : []), ...(o.diagram === null ? [] : ['```', o.diagram, '```', '']),
  ].join('\n').trimEnd();
}

// ---------------------------------------------------------------- what changed

export interface Change {
  section: string;
  lines: { sign: '-' | '+'; text: string }[];
}

/** The lines that differ between two versions, by section, in the order of the page. */
export function overviewChanges(old: string, now: string): Change[] {
  return TITLES.flatMap((section) => {
    const [a, b] = [old, now].map((t) => (bodyUnder(t, section) ?? '').split('\n').map((l) => l.trimEnd()).filter(Boolean));
    const lines = differing(a!, b!);
    return lines.length ? [{ section, lines }] : [];
  });
}

/** The lines of a that b lacks and those b adds, in order, by their longest common part. */
function differing(a: readonly string[], b: readonly string[]): Change['lines'] {
  const common = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) common[i]![j] = a[i] === b[j] ? common[i + 1]![j + 1]! + 1 : Math.max(common[i + 1]![j]!, common[i]![j + 1]!);
  }
  const out: Change['lines'] = [];
  let [i, j] = [0, 0];
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) [i, j] = [i + 1, j + 1];
    else if (i < a.length && (j === b.length || common[i + 1]![j]! >= common[i]![j + 1]!)) out.push({ sign: '-', text: a[i++]! });
    else out.push({ sign: '+', text: b[j++]! });
  }
  return out;
}

// ---------------------------------------------------------------- what stays off the PR

/** How a point about the stack starts. It goes to the author and the developer as any point does, and never on the PR. */
export const STACK_TAG = '[stack]';

export const isStackPoint = (item: string): boolean => /^[*_`\s]*\[stack\]/i.test(item);

/** The numbers, from 1, of a briefing's points that are about the stack. */
export function stackPoints(briefing: string): number[] {
  return listItems(bodyUnder(briefing, 'Where I disagree') ?? '').items.flatMap((x, i) => (isStackPoint(x) ? [i + 1] : []));
}

/** A briefing without its points about the stack. */
export const withoutStackPoints = (briefing: string): string => withoutPoints(briefing, stackPoints(briefing));

/** What of a briefing's text that can go on the PR names a member with no PR of its own: its ID, its branch, its full title, or the short name the developer gave it. One word counts too: a common one costs its advisor another word, a name let through stays public. remotes: the names of the remotes the stack's repositories have, besides origin and upstream; null when not all are known, and then a branch is held after any name and a slash. */
export function namesHeld(briefing: string, members: readonly { id: string; branch: string; title: string; name?: string }[], remotes: readonly string[] | null = []): string[] {
  const text = withoutStackPoints(briefing).replace(/\s+/g, ' ');
  const literal = (s: string) => s.replace(/\s+/g, ' ').trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const has = (name: string, flags = '') => !!name.trim() && new RegExp(`(?<![\\w./-])${literal(name)}(?![\\w/-]|\\.\\w)`, `u${flags}`).test(text);
  // A branch also as Git and GitHub write it: after a remote or refs/heads/, at the end of a range, and in an address, where a path may follow.
  const remote = [...new Set(['origin', 'upstream', ...remotes ?? []])].map(literal).join('|');
  const hasBranch = (name: string) => has(name) || !!name.trim() && new RegExp(
    `(?:(?:(?<![\\w./-])|(?<=\\.\\.))(?:(?:refs/)?(?:heads|remotes/[\\w.-]+)/|(?:(?:refs/)?remotes/)?(?:${remote})/)?|(?<=${remotes ? '/compare/' : '/'}))${literal(name)}(?![\\w/-]|\\.\\w)|/(?:tree|blob|commits)/${literal(name)}(?![\\w-]|\\.\\w)`, 'u').test(text);
  return members.flatMap((m) => [...(has(m.id) ? [m.id] : []), ...(hasBranch(m.branch) ? [m.branch] : []), ...[...new Set([m.title, m.name ?? ''])].filter((x) => has(x, 'i'))]);
}

// ---------------------------------------------------------------- what a session reads whole

/** The most of a stack a session is told to read whole, in bytes: about 6,000 tokens. */
export const INDEX_LIMIT = 24 * 1024;
/** Room kept for what the index leaves out, and where that is. */
const LEFT_OUT_ROOM = 1000;
const BRIEF_CHARS = 1200;
const FILES_SHOWN = 30;
/** The most one list of files takes, in bytes. With the other limits, one item always fits beside the start of the index, so every reading takes something in. */
const FILES_BYTES = 1500;
/** The nearest members whose items come first. */
const NEAREST = 6;

export interface IndexMember {
  id: string;
  /** Its label, or its title. */
  label: string;
  /** The overview's entry for it; null when there is none. */
  entry: string | null;
  state: string;
  /** What the overview has not taken in yet, in words; null for nothing. */
  fresh: string | null;
  /** How many members lie between it and the case's own task, 0 for that one. */
  distance: number;
  brief: string;
  /** The files it changes, each with its line counts. */
  files: string[];
  /** Those the case's own task changes too. */
  both: string[];
  /** Where its brief, plan, and change are. */
  dir: string;
}

/**
 * stack/index.md, at most INDEX_LIMIT bytes, and the members it shows whole:
 * only those count as read. newFirst: for a session that works on the
 * overview, which reads what is new before what is near, so that one reading
 * after another gets through a stack of any size.
 */
export function stackIndex(a: {
  me: string; place: string; purpose: string; design: string; members: readonly IndexMember[]; diagram: string | null; svg: { path: string; bytes: number } | null;
  overviewFile: string; membersFile: string; dir: string; newFirst?: boolean;
}): { text: string; shown: Set<string> } {
  const mine = a.members.find((m) => m.id === a.me)!;
  const others = a.members.filter((m) => m.id !== a.me).sort((x, y) => x.distance - y.distance);
  const shown = new Set([a.me]);
  const parts = [[
    `# The stack that ${a.me} is in`, '', clip(a.place, 500), '',
    '## What the stack is for', '', a.purpose ? clip(a.purpose, PURPOSE_CHARS) : 'No overview says yet.', '',
    '## This task', '', head(mine), '',
  ].join('\n')];
  let used = Buffer.byteLength(parts[0]!);
  const add = (text: string): boolean => {
    const n = Buffer.byteLength(text) + 1;
    if (used + n > INDEX_LIMIT - LEFT_OUT_ROOM) return false;
    parts.push(text);
    used += n;
    return true;
  };
  add('## The members near it, and those with something new\n');
  const near = others.slice(0, NEAREST);
  const first = a.newFirst ? [...others.filter((m) => m.fresh), ...near.filter((m) => !m.fresh)] : [...near, ...others.slice(NEAREST).filter((m) => m.fresh)];
  for (const m of first) if (add(item(m))) shown.add(m.id);
  const drawing = a.diagram ? `## The finished design\n\n${a.design ? `${a.design}\n\n` : ''}\`\`\`\n${a.diagram}\n\`\`\`\n`
    : a.svg ? `## The finished design\n\n${a.design ? `${a.design}\n\n` : ''}Drawn in ${a.svg.path} (${a.svg.bytes} bytes): open it only to change it.\n` : null;
  const noDrawing = !!drawing && !add(drawing);
  const rest = others.filter((m) => !shown.has(m.id));
  let named = 0;
  if (rest.length && add('## The other members\n')) for (const m of rest) if (add(`- ${m.id} (${clip(m.label, LABEL.chars)}): ${m.state}${m.fresh ? '; NEW since the overview' : ''}`)) named++;
  const full = `the whole overview is ${a.overviewFile}, and every member, one line each, is in ${a.membersFile}. A member's brief, plan, and change are in ${a.dir}/<task>/.`;
  const missing = [
    rest.length ? `${rest.length} of ${a.members.length} members are not shown whole, ${rest.length - named} of them not named` : '',
    noDrawing ? 'the diagram does not fit' : '',
  ].filter(Boolean);
  parts.push(`\n## What is left out\n\n${missing.length ? `Left out for lack of room: ${missing.join('; ')}. For it, ${full}` : `Nothing is left out here; ${full}`}\n`);
  return { text: parts.join('\n'), shown };
}

const head = (m: IndexMember) => [
  `### ${m.id} (${clip(m.label, LABEL.chars)}): ${m.state}`, '',
  m.entry ? clip(m.entry, ENTRY.chars) : 'The overview has no entry for it yet.',
  ...(m.fresh ? [`NEW since the overview: ${m.fresh}.`] : []),
].join('\n');

/** The first of a list of files, as many as its room holds, and how many more there are. */
function someFiles(files: readonly string[]): string {
  const some: string[] = [];
  let used = 0;
  for (const f of files.slice(0, FILES_SHOWN)) {
    used += Buffer.byteLength(f) + 2;
    if (used > FILES_BYTES) break;
    some.push(f);
  }
  const more = files.length - some.length;
  return some.length ? `${some.join(', ')}${more ? `, and ${more} more` : ''}` : `${files.length} with long paths`;
}

function item(m: IndexMember): string {
  return [
    head(m),
    ...(m.both.length ? [`Files that this PR changes too: ${someFiles(m.both)}.`] : []),
    ...(m.files.length ? [`It changes: ${someFiles(m.files)}.`] : []),
    `Its brief${[...m.brief].length > BRIEF_CHARS ? `, the start of it (whole: ${m.dir}/brief.md)` : ''}:`,
    ...clip(m.brief.trim() || '(no brief)', BRIEF_CHARS).split('\n').map((l) => `> ${l}`.trimEnd()),
    '',
  ].join('\n');
}
