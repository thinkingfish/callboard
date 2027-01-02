// What comes at a set time: schedule, and digest.
import { resolve } from 'node:path';
import type { DB } from '../db.ts';
import { expandHome } from '../paths.ts';
import { q } from '../store.ts';
import type { Ctx } from '../engine.ts';
import { digestHelped, findDigest, listDigests, showDigest, skipDigest } from '../digest.ts';
import { validBranch } from '../tasks.ts';
import {
  type ScheduleRow, addSchedule, editSchedule, findSchedule, pauseSchedule, removeSchedule, resumeSchedule, scheduleListText, scheduleShowText, scheduleView,
} from '../schedule.ts';
import { CATCH_UPS, type CatchUp, PR_POLICIES, type PrPolicy, parseCadence } from '../core/schedule.ts';
import { args, attempt, die, knownWorkspace, noInitiative, readBrief, say, stdinText, viewArgs } from './common.ts';

export const SCHEDULE_USAGE = 'usage: schedule add <name> --initiative I --every day|week [...] --brief-file F | schedule edit <name> [--workspace W] [--brief-file F] [--every day|week] [...] | schedule list [--workspace W] | schedule show|pause|resume|rm <name> [--workspace W]';

/** The options of schedule add that schedule edit refuses, and why. */
export const OPEN_RUN_READS = 'a run still open reads it from the schedule, and was told otherwise';
export const OTHER_SCHEDULE = 'where the work goes and where its history starts make it another schedule: callboard schedule add';
export const NOT_EDITED: Record<string, string> = {
  pr: OPEN_RUN_READS, template: OPEN_RUN_READS,
  initiative: OTHER_SCHEDULE, repo: OTHER_SCHEDULE, base: OTHER_SCHEDULE, 'branch-prefix': OTHER_SCHEDULE, reader: OTHER_SCHEDULE, from: OTHER_SCHEDULE,
};

/** schedule add, edit, list, show, pause, resume, and rm. */
export function scheduleCommand(db: DB, rest: string[], say: (s: string) => void): void {
  const [sub] = rest;
  const workspaceOpt = (v: { workspace?: string }) => {
    if (v.workspace !== undefined && !q.client(db, v.workspace)) die(`no workspace ${v.workspace}`);
    return v.workspace ?? null;
  };
  switch (sub) {
    case 'add': {
      const a = args(rest.slice(1), {
        initiative: { type: 'string' }, every: { type: 'string' }, on: { type: 'string' }, after: { type: 'string' }, tz: { type: 'string' },
        'brief-file': { type: 'string' }, title: { type: 'string' }, template: { type: 'string' }, repo: { type: 'string' }, base: { type: 'string' },
        'branch-prefix': { type: 'string' }, model: { type: 'string' }, pr: { type: 'string' }, start: { type: 'boolean' }, 'catch-up': { type: 'string' },
        from: { type: 'string' }, reader: { type: 'string', multiple: true },
      });
      const v = a.values;
      const [name, ...extra] = a.positionals;
      if (!name || extra.length) die(SCHEDULE_USAGE);
      if (!v.initiative) die(`schedule add needs --initiative: the initiative each run's task goes in`);
      if (!q.initiative(db, v.initiative)) noInitiative(db, v.initiative);
      if (!v['brief-file']) die('schedule add needs --brief-file F: what each run does ({{since}}, {{until}}, and {{previous}} are filled for each run; - reads stdin)');
      if (v.pr !== undefined && !(PR_POLICIES as readonly string[]).includes(v.pr)) die(`--pr is ${PR_POLICIES.join(', ')}, not "${v.pr}"`);
      if (v['catch-up'] !== undefined && !(CATCH_UPS as readonly string[]).includes(v['catch-up'])) die(`--catch-up is ${CATCH_UPS.join(' or ')}, not "${v['catch-up']}"`);
      if (v['branch-prefix'] !== undefined && !validBranch(process.cwd(), `${v['branch-prefix']}2026-01-01`)) die(`--branch-prefix ${v['branch-prefix']} does not make a branch name git takes`);
      let s: ScheduleRow;
      try {
        s = addSchedule(db, {
          name, initiative: v.initiative, cadence: parseCadence(v), brief: v['brief-file'] === '-' ? stdinText() : readBrief(v['brief-file']),
          title: v.title, template: v.template, repo: v.repo === undefined ? undefined : resolve(expandHome(v.repo)), base: v.base, branchPrefix: v['branch-prefix'],
          model: v.model, policy: v.pr as PrPolicy | undefined, start: v.start, catchUp: v['catch-up'] as CatchUp | undefined,
          readers: (v.reader ?? []).map((r) => r.trim()).filter(Boolean), from: v.from,
        });
      } catch (e) {
        die((e as Error).message);
      }
      const view = scheduleView(db, s, 0);
      say(`schedule ${s.name} (${view.id}) added in ${s.initiative_id}, workspace ${view.workspace}: ${view.cadence}`);
      say(`each run is a ${s.template} task in ${s.repo}, on a branch ${s.branch_prefix}<due date>, ${s.start ? 'started once queued' : '[ready] for you to start'}; its PR: ${s.pr_policy}`);
      say(`the first run is due ${view.next!.at}, and covers from ${s.since}`);
      return;
    }
    case 'list': {
      const a = viewArgs('schedule list', rest.slice(1), { workspace: { type: 'string' } }, 'One schedule: callboard schedule show <name>. One workspace\'s: callboard schedule list --workspace W');
      say(scheduleListText(db, workspaceOpt(a.values)));
      return;
    }
    case 'edit': {
      const a = args(rest.slice(1), {
        workspace: { type: 'string' }, 'brief-file': { type: 'string' }, every: { type: 'string' }, on: { type: 'string' }, after: { type: 'string' }, tz: { type: 'string' },
        title: { type: 'string' }, model: { type: 'string' }, 'no-model': { type: 'boolean' }, start: { type: 'boolean' }, 'no-start': { type: 'boolean' }, 'catch-up': { type: 'string' },
        pr: { type: 'string' }, template: { type: 'string' }, initiative: { type: 'string' }, repo: { type: 'string' }, base: { type: 'string' },
        'branch-prefix': { type: 'string' }, reader: { type: 'string', multiple: true }, from: { type: 'string' },
      });
      const { workspace, ...v } = a.values;
      const [ref, ...extra] = a.positionals;
      if (!ref || extra.length) die(SCHEDULE_USAGE);
      for (const [k, why] of Object.entries(NOT_EDITED)) if (k in v) die(`schedule edit does not change --${k}: ${why}`);
      if (!Object.keys(v).length) die('name what to change: --brief-file, --every, --on, --after, --tz, --title, --model or --no-model, --start or --no-start, --catch-up');
      if (v.start && v['no-start']) die('--start and --no-start do not go together');
      if (v.model !== undefined && v['no-model']) die('--model and --no-model do not go together');
      if (v['catch-up'] !== undefined && !(CATCH_UPS as readonly string[]).includes(v['catch-up'])) die(`--catch-up is ${CATCH_UPS.join(' or ')}, not "${v['catch-up']}"`);
      const brief = v['brief-file'] === undefined ? undefined : readBrief(v['brief-file']);
      const client = workspaceOpt({ workspace });
      say(attempt(() => editSchedule(db, findSchedule(db, ref, client), {
        brief, every: v.every, on: v.on, after: v.after, tz: v.tz, title: v.title,
        model: v['no-model'] ? null : v.model, start: v['no-start'] ? false : v.start, catchUp: v['catch-up'] as CatchUp | undefined,
      })));
      return;
    }
    case 'show': case 'pause': case 'resume': case 'rm': {
      const a = args(rest.slice(1), { workspace: { type: 'string' } });
      const [ref, ...extra] = a.positionals;
      if (!ref || extra.length) die(SCHEDULE_USAGE);
      let s: ScheduleRow;
      try {
        s = findSchedule(db, ref, workspaceOpt(a.values));
      } catch (e) {
        die((e as Error).message);
      }
      say(sub === 'show' ? scheduleShowText(db, s) : sub === 'pause' ? pauseSchedule(db, s) : sub === 'resume' ? resumeSchedule(db, s) : removeSchedule(db, s));
      return;
    }
    default:
      die(SCHEDULE_USAGE);
  }
}

/** callboard digest. */
export function digestCmd(c: Ctx, rest: string[]): void {
  const { db } = c;
  const a = args(rest, { workspace: { type: 'string' } });
  const [first, ...more] = a.positionals;
  const sub = first === undefined || /^D?\d+$/.test(first) ? 'show' : first;
  const pos = first === undefined || /^D?\d+$/.test(first) ? a.positionals : more;
  const usage = 'usage: digest [show] [D<n>] [--workspace W] | digest list [--workspace W] | digest helped D<n> <task>=yes|partly|no... | digest skip D<n> | digest read D<n>';
  if (!['show', 'list', 'helped', 'skip', 'read'].includes(sub)) die(usage);
  knownWorkspace(db, a.values.workspace);
  try {
    if (sub === 'list') {
      if (pos.length) die(usage);
      say(listDigests(db, a.values.workspace));
      return;
    }
    if (sub === 'show') {
      if (pos.length > 1) die(usage);
      say(showDigest(db, findDigest(db, pos[0], a.values.workspace), !process.env['CALLBOARD_PARTICIPANT']));
      return;
    }
    if (!pos[0] || !/^D?\d+$/.test(pos[0])) die(usage);
    const d = findDigest(db, pos[0], undefined);
    if (sub === 'read') {
      if (pos.length > 1) die(usage);
      showDigest(db, d, true);
      say(`D${d.id}: your read of the digest is recorded`);
      return;
    }
    if (sub === 'skip') {
      if (pos.length > 1) die(usage);
      say(skipDigest(db, d));
      return;
    }
    say(digestHelped(db, d, pos.slice(1)));
  } catch (e) {
    die((e as Error).message);
  }
  return;
}
