// A converged pair task whose author has asked for its PR text's approval,
// for the tests of what the advisor's read holds: no session runs, and the
// advisor's signals come from a seat written into the database.
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { basicInitiative, fakeGh, rows, seededPair, setup, type Env, type FakeGh, type Seeded } from './helpers.ts';

export const SEAT = 'advisor-acme.advisor';
const BODY = '## TL;DR\nRetries stop after three tries.\n\n## Changes\n- One.\n';

export interface LookRow { id: number; question_id: number; status: string; second: number }
export interface PointRow { name: string; kept: number | null; fix_commit: string | null; fixed_at: string | null }
export interface BriefRow { id: number; round: number; status: string; reason: string | null; why: string | null; sampled: number; text: string | null }

export interface AdviceWorld {
  e: Env; gh: FakeGh; s: Seeded; task: string; body: string;
  /** The question asked when the world was made. */
  qn: number;
  sql(text: string, ...args: (string | number | null)[]): void;
  question(id?: number): { status: string; advice: string | null };
  briefings(): BriefRow[];
  briefing(): BriefRow | undefined;
  looks(): LookRow[];
  points(): PointRow[];
  /** The advisor writes the latest briefing: text, or null for nothing to add. */
  brief(text: string | null): number;
  /** The latest look ends: with findings, or null for none. */
  look(findings: string | null): number;
  /** The author answers the points, one line each; what the command, or the pass that took it in, said. */
  settle(...lines: string[]): string;
  /** The author asks again with this text. */
  ask(text: string): number;
  /** The author's session ends. */
  gone(): void;
  toAuthor(): { prompt: string; status: string }[];
  offer(id: number): string | null;
}

/** seed: files on main before the task starts, such as check-scope.json; files: the change itself, a commit each, in pairs where one file changes twice; ask: false stops at the convergence. */
export async function adviceWorld(t: Parameters<typeof setup>[0], o: { seed?: Record<string, string>; files?: Record<string, string> | [string, string][]; review?: string; ask?: boolean } = {}): Promise<AdviceWorld> {
  const e = setup(t);
  const gh = fakeGh(e, { here: true });
  for (const [f, text] of Object.entries(o.seed ?? {})) {
    writeFileSync(join(e.repo, f), text);
    e.git('add', f);
    e.git('commit', '-qm', `Add ${f}`);
  }
  const task = basicInitiative(e, { profileDir: e.profile('acme') });
  e.cb('config', 'set', 'pr-poll', '0');
  // An advisor whose session waits for memory, so none starts: its reads stay on their way until the test ends them.
  e.cb('pref', 'set', '--workspace', 'acme', 'advisor.harness', 'fake');
  e.cb('pref', 'set', '--workspace', 'acme', 'advisor.standby', '0');
  e.cb('pref', 'set', 'resources.min-available', '900000GiB');
  const s = seededPair(e, task);
  for (const [f, text] of Array.isArray(o.files) ? o.files : Object.entries(o.files ?? { 'draft.md': 'draft v1\n' })) s.commit(f, text);
  s.submit();
  s.review('converged', o.review);
  const w: AdviceWorld = {
    e, gh, s, task, body: BODY, qn: 0,
    sql(text, ...args) {
      const db = new DatabaseSync(join(e.home, 'callboard.db'));
      try {
        db.prepare(text).run(...args);
      } finally {
        db.close();
      }
    },
    question: (id = w.qn) => rows<{ status: string; advice: string | null }>(e, 'SELECT * FROM questions WHERE id = ?', id)[0]!,
    briefings: () => rows<BriefRow>(e, 'SELECT * FROM briefings WHERE task_id = ? ORDER BY round, id', task),
    briefing: () => w.briefings().at(-1),
    looks: () => rows<LookRow>(e, "SELECT * FROM advisor_checks WHERE task_id = ? AND purpose = 'look' ORDER BY id", task),
    points: () => rows<PointRow>(e, 'SELECT * FROM advisor_points WHERE task_id = ? ORDER BY id', task),
    brief(text) {
      const b = w.briefing()!;
      w.sql("UPDATE briefings SET status = 'briefing', reason = NULL, advisor = ?, audience = 'pr' WHERE id = ?", SEAT, b.id);
      signal(['briefing', 'submit', '--task', task], text, '--nothing');
      return b.id;
    },
    look(findings) {
      const k = w.looks().at(-1);
      assert.ok(k, 'Callboard asked for a look at the text');
      w.sql("UPDATE advisor_checks SET status = 'waiting', reason = NULL, advisor = ? WHERE id = ?", SEAT, k.id);
      signal(['advisor', 'checked', `K${k.id}`], findings, '--none');
      return k.id;
    },
    settle(...lines) {
      const file = join(e.dir, 'settle.md');
      writeFileSync(file, `${lines.join('\n')}\n`);
      const r = e.cbRaw({ CALLBOARD_PARTICIPANT: `${task}.author` }, 'advisor', 'settle', '--task', task, '--file', file);
      return r.out + e.cb('tick');
    },
    ask: (text) => s.askPrBody(text).id,
    gone() {
      w.sql("UPDATE participants SET status = 'offline' WHERE id = ?", `${task}.author`);
      e.cb('tick');
    },
    toAuthor: () => rows<{ prompt: string; status: string }>(e, "SELECT prompt, status FROM handoffs WHERE task_id = ? AND kind = 'advisor-points' ORDER BY id", task),
    offer: (id) => rows<{ offer_text: string | null }>(e, 'SELECT offer_text FROM questions WHERE id = ?', id)[0]!.offer_text,
  };
  const signal = (args: string[], text: string | null, none: string) => {
    const file = join(e.dir, 'signal.md');
    if (text !== null) writeFileSync(file, text);
    const r = e.cbRaw({ CALLBOARD_PARTICIPANT: SEAT }, ...args, ...(text === null ? [none] : ['--file', file]));
    assert.equal(r.status, 0, r.out);
    e.cb('tick');
  };
  const at = '2026-12-01T09:00:00.000Z';
  w.sql("INSERT OR IGNORE INTO initiatives (id, name, client, lifecycle, created_at) VALUES ('advisor-acme', 'Advisor for acme', 'acme', 'advisor', ?)", at);
  w.sql("INSERT OR IGNORE INTO tasks (id, initiative_id, repo, branch, base, title, created_at) VALUES ('advisor-acme', 'advisor-acme', ?, 'advisor', '', '', ?)", e.home, at);
  w.sql("INSERT OR IGNORE INTO participants (id, task_id, role, harness, worktree, agent_name, status) VALUES (?, 'advisor-acme', 'advisor', 'fake', ?, 'fake-advisor', 'planned')", SEAT, e.home);
  if (o.ask !== false) w.qn = s.askPrBody(BODY).id;
  return w;
}

/** The advisor's account is at a usage limit until 2100: its work goes back to the queue. */
export function atLimit(w: AdviceWorld): void {
  w.sql("INSERT INTO settings (key, value) VALUES ('advisor_down:acme', ?)", JSON.stringify({ kind: 'limit', why: 'Quota limit reached', n: 1, at: new Date(0).toISOString(), until: '2100-01-01T00:00:00.000Z', harness: 'fake' }));
  w.sql("UPDATE briefings SET status = 'queued', advisor = NULL, launch_id = NULL WHERE status = 'briefing'");
  w.sql("UPDATE advisor_checks SET advisor = NULL, launch_id = NULL WHERE status = 'waiting'");
  w.sql('DELETE FROM launch_waits');
  w.e.cb('tick');
}
