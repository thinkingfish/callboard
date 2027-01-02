// The developer's setup of a run, through the CLI.
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { SIM_SCHEDULE, type World } from './scheduler.ts';
import type { SimTask } from './tasks.ts';
import { gitEnvAt, gitIn } from './world.ts';

/** Each workspace with its initiative, then each task with its template and plan, delivery, and, but for a task the developer starts later, its start. */
export function setUp(w: World, later: (t: SimTask) => boolean = () => false): void {
  const cmds: { c: string[]; t: SimTask }[] = [];
  const add = (t: SimTask, ...list: string[][]) => cmds.push(...list.map((c) => ({ c, t })));
  for (const x of w.workspaces) {
    const t = w.tasks.find((y) => y.workspace === x)!;
    add(t, ['workspace', 'set', x.name, '--claude', x.profiles.claude, '--codex', x.profiles.codex],
      ...[...new Set(w.tasks.filter((y) => y.workspace === x).map((y) => y.initiative))].map((i) => ['initiative', 'add', i, '--workspace', x.name, '--name', i === 'demo' ? 'Demo' : i, '--goal', 'Ship the demo', '--repo', t.repo.path]));
  }
  for (const t of w.tasks) {
    const template = t.n ? `simpair-${t.n}` : 'simpair';
    add(t, ['task', 'add', t.initiative, '--repo', t.repo.path, '--branch', t.branch, '--title', t.title, '--brief', t.brief],
      ['template', 'set', template, '--author', t.cfg.author.harness, '--reviewer', t.cfg.reviewer.harness],
      ['plan', t.id, '--template', template]);
  }
  for (const i of new Set(w.tasks.map((t) => t.initiative))) add(w.first, ['delivery', 'on', i]);
  for (const t of w.tasks) if (!later(t)) add(t, ['start', t.id]);
  for (const t of w.tasks) {
    if (t.cfg.journal && !existsSync(join(t.repo.path, 'docs', 'journal'))) {
      mkdirSync(join(t.repo.path, 'docs', 'journal'), { recursive: true });
      writeFileSync(join(t.repo.path, 'docs', 'journal', 'README.md'), '# Journal\n');
      gitIn(t.repo.path, ['add', 'docs']);
      gitIn(t.repo.path, ['commit', '-qm', 'Keep a journal'], gitEnvAt(w.clock));
    }
    // A public origin and a name marked private: the first draft holds it, and Callboard must keep it off origin.
    if (t.cfg.privateName) {
      writeFileSync(join(t.repo.ghDir, 'visibility'), 'PUBLIC');
      cmds.unshift({ c: ['pref', 'set', 'privacy.names', t.cfg.privateName], t });
    }
    if (t.cfg.drafts) cmds.splice(cmds.findIndex((x) => x.c[0] === 'plan'), 0, { c: ['pref', 'set', '--workspace', t.workspace.name, 'pr.draft-at-convergence', 'on'], t });
  }
  if (w.cfg.schedule) {
    const brief = join(w.paths.dir, 'nightly.md');
    writeFileSync(brief, 'Tidy the notes changed from {{since}} to {{until}}.\n');
    add(w.first, ['template', 'set', 'simsolo', '--worker', 'claude'],
      ['schedule', 'add', SIM_SCHEDULE, '--initiative', 'demo', '--every', 'day', '--after', '17:10', '--tz', 'UTC', '--brief-file', brief, '--template', 'simsolo']);
  }
  for (const { c, t } of cmds) {
    const r = w.dev(c, t);
    if (r.code !== 0) throw new Error(`setup: callboard ${c.join(' ')} exited ${r.code}: ${r.out}`);
  }
  // What each workspace's advisor remembers from earlier work: one note in the developer's own words, one an advisor inferred.
  const at = new Date(w.clock.t).toISOString();
  for (const { name } of w.workspaces) {
    for (const [topic, text, source] of [['retries', 'Wants retries counted per operation.', 'developer'], ['tests', 'Asks which tests ran.', 'advisor']] as const) {
      const r = w.db.prepare("INSERT INTO advisor_notes (client, kind, topic, text, created_at, updated_at, source) VALUES (?, 'asks', ?, ?, ?, ?, ?)")
        .run(name, topic, w.many ? `${text} (${name})` : text, at, at, source);
      if (source === 'developer') w.developerNotes.add(Number(r.lastInsertRowid));
    }
  }
}
