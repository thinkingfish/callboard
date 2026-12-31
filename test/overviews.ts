// A stack whose overview an advisor writes, for the tests of the overview
// (cli-overview*.test.ts): real git, a fake gh, and no session. Each advisor
// session waits for memory, so none starts; its commands come from its seat.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { advance, rows, type Env, type Seeded } from './helpers.ts';
import { stack, type Stack } from './stack.ts';

export interface OverviewRow { id: number; status: string; replaced_by: number | null; work: string | null; why: string | null; reason: string | null; advisor: string | null; case_task: string | null; read_version: number | null }
export interface ReadingRow { id: number; overview_id: number; version: number; participant: string; members: string }

export const DRAWING = '```\nqueue (demo.1) -> branch (demo.2)\n```';
export const SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 100"><rect width="200" height="100" fill="#fff"/><text x="10" y="20">queue (demo.1)</text></svg>';

/** An overview with an entry for each task; design: what "The finished design" holds. */
export const page = (ids: readonly string[], o: { purpose?: string; design?: string } = {}): string => [
  '## What it is for', '', o.purpose ?? 'Work that builds on other work starts before that is merged.', '',
  '## What each PR adds', '', ...ids.map((id) => `- ${id} (part ${id.split('.')[1]}): adds part ${id.split('.')[1]}.`), '',
  '## The finished design', '', o.design ?? DRAWING, '',
].join('\n');

export interface OverviewWorld extends Stack {
  sql(text: string, ...args: (string | number | null)[]): void;
  tick(): string;
  /** Time passes, and a pass runs. */
  later(minutes: number): string;
  overviews(): OverviewRow[];
  overview(): OverviewRow | undefined;
  readings(): ReadingRow[];
  versions(): { n: number; text: string | null; svg: string | null; why: string }[];
  /** How many times an overview was given to a session of its own, and how many to one that wrote a briefing. */
  given(): { own: number; after: number };
  /** The prompts that gave an overview to a session, oldest first. */
  prompts(): { prompt: string; status: string; to: string }[];
  /** A command of the session that has the overview (or the seat named), and the pass that takes it in. */
  advisor(args: string[], seat?: string): { status: number | null; out: string };
  submit(text: string, o?: { svg?: string; why?: string; from?: number; seat?: string }): { status: number | null; out: string };
  same(from?: number): { status: number | null; out: string };
  /** A file of the case the overview was given with. */
  file(path: string): string;
  /** The first overview is written: due, given, handed in. */
  written(ids: readonly string[]): void;
  /** The n-th task converges on a commit that changes this file; with a briefing written by a session when brief is given. */
  converge(n: number, file: string, text: string): Seeded;
}

export function overviewWorld(t: TestContext, n: number, o: { max?: number } = {}): OverviewWorld {
  const s = stack(t, n);
  const { e } = s;
  e.cb('pref', 'set', '--workspace', 'acme', 'advisor.harness', 'fake');
  e.cb('pref', 'set', '--workspace', 'acme', 'advisor.standby', '0');
  if (o.max) e.cb('pref', 'set', '--workspace', 'acme', 'advisor.max-sessions', String(o.max));
  e.cb('pref', 'set', 'resources.min-available', '900000GiB');
  const seeded = new Map<number, Seeded>();
  const w: OverviewWorld = {
    ...s,
    sql(text, ...args) {
      const db = new DatabaseSync(join(e.home, 'callboard.db'));
      try {
        db.prepare(text).run(...args);
      } finally {
        db.close();
      }
    },
    tick: () => e.cb('tick'),
    later(minutes) {
      advance(e, minutes * 60_000);
      return e.cb('tick');
    },
    overviews: () => rows<OverviewRow>(e, 'SELECT * FROM overviews ORDER BY id'),
    overview: () => rows<OverviewRow>(e, "SELECT * FROM overviews WHERE status = 'open' ORDER BY id")[0],
    readings: () => rows<ReadingRow>(e, 'SELECT * FROM overview_readings ORDER BY id'),
    versions: () => rows<{ n: number; text: string | null; svg: string | null; why: string }>(e, 'SELECT * FROM overview_versions ORDER BY id'),
    given: () => {
      const all = rows<{ detail: string }>(e, "SELECT detail FROM events WHERE kind = 'overview-given'");
      return { own: all.filter((x) => !x.detail.includes('after its briefing')).length, after: all.filter((x) => x.detail.includes('after its briefing')).length };
    },
    prompts: () => rows<{ prompt: string; status: string; to: string }>(e, 'SELECT prompt, status, to_participant AS "to" FROM handoffs WHERE kind = \'advisor-overview\' ORDER BY id'),
    advisor(args, seat = w.overview()?.advisor ?? 'advisor-acme.advisor') {
      const r = e.cbRaw({ CALLBOARD_PARTICIPANT: seat }, ...args);
      return { status: r.status, out: r.out + (r.status === 0 ? e.cb('tick') : '') };
    },
    submit(text, x = {}) {
      const dir = join(e.dir, 'handed');
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'overview.md'), text);
      if (x.svg !== undefined) writeFileSync(join(dir, 'design.svg'), x.svg);
      return w.advisor(['stack', 'submit', '--from', `V${x.from ?? w.readings().at(-1)!.id}`, '--why', x.why ?? 'It is the first.', '--file', join(dir, 'overview.md'), ...(x.svg === undefined ? [] : ['--svg', join(dir, 'design.svg')])], x.seat);
    },
    same: (from) => w.advisor(['stack', 'same', '--from', `V${from ?? w.readings().at(-1)!.id}`]),
    file: (path) => readFileSync(join(e.home, 'advisors', 'acme', 'cases', w.overview()!.case_task!, 'stack', path), 'utf8'),
    written(ids) {
      w.tick();
      if (!w.overview()?.work || w.overview()?.work === 'due') w.later(11);
      assert.equal(w.overview()?.work, 'given', 'the first overview is with a session');
      const r = w.submit(page(ids));
      assert.equal(r.status, 0, r.out);
      assert.equal(w.overview()!.work, null, r.out);
    },
    converge(i, file, text) {
      const p = seeded.get(i) ?? s.start(i);
      seeded.set(i, p);
      p.commit(file, text);
      p.submit();
      p.review('converged');
      return p;
    },
  };
  return w;
}

/** The advisor writes the latest briefing of a task from a seat whose session is there, as if it had started. */
export function brief(w: OverviewWorld, task: string, text: string | null): number {
  const { e } = w;
  const b = rows<{ id: number; advisor: string | null; status: string }>(e, 'SELECT id, advisor, status FROM briefings WHERE task_id = ? ORDER BY round DESC, id DESC LIMIT 1', task)[0];
  assert.ok(b?.advisor, `a session has the briefing on ${task}`);
  // As its session's start marks it.
  w.sql("UPDATE briefings SET audience = 'pr' WHERE id = ?", b.id);
  const file = join(e.dir, 'briefing.md');
  if (text !== null) writeFileSync(file, text);
  const r = e.cbRaw({ CALLBOARD_PARTICIPANT: b.advisor }, 'briefing', 'submit', '--task', task, ...(text === null ? ['--nothing'] : ['--file', file]));
  assert.equal(r.status, 0, r.out);
  e.cb('tick');
  return b.id;
}

export const linkOf = (e: Env, task: string, after: string) => e.cb('task', 'after', task, after);
