// Developer preferences: the one list of keys, how each value is checked,
// how layers resolve, and the "Developer preferences" text agents receive.
// Adding a key is a change to PREF_KEYS, so it goes through review.
import { isWorkspaceColor, WORKSPACE_COLORS } from './colors.ts';
import { checkLaneEnv, checkLanePaths, checkScratchRoot, maskLaneEnv } from './lanes.ts';
import { parseDailyTime } from './schedule.ts';
import { parseKeepDays } from './sessionlogs.ts';

/** Kinds of work a skills.<work> preference names a skill for, with the words briefings use. */
export const SKILL_WORK = {
  'pr-body': 'PR bodies',
  prose: 'prose',
  journal: 'engineering journal entries',
  review: 'reviews',
  diagram: 'diagrams',
  comments: 'code comments',
  page: 'HTML pages',
} as const;

export type SkillWork = keyof typeof SKILL_WORK;

export const PUSH_POLICIES = ['ask', 'allowed'] as const;
export type PushPolicy = (typeof PUSH_POLICIES)[number];

/**
 * Least specific first: a value set on a later layer wins. 'client' is a
 * workspace's layer: the prefs and delegations tables store it under the
 * name it had before workspaces were called that, so values saved then keep
 * applying. Text shows it as layerName gives it.
 */
export const LAYERS = ['global', 'client', 'initiative', 'repo'] as const;
export type Layer = (typeof LAYERS)[number];

/** A layer as the developer reads it: a workspace's layer, stored as 'client', says workspace. */
export function layerName(layer: Layer): string {
  return layer === 'client' ? 'workspace' : layer;
}

/** Keys that belong to some layers only, with the reason. */
export const ONLY_ON: Record<string, { layers: Layer[]; why: string }> = {
  'resources.reserve': { layers: ['client'], why: 'it keeps memory free for one workspace: callboard pref set --workspace <workspace> resources.reserve <size>' },
  'repos.roots': { layers: ['global', 'client'], why: 'the directories the console searches for repositories are yours or one workspace\'s: callboard pref set [--workspace <workspace>] repos.roots ~/src' },
  'workspace.color': { layers: ['client'], why: 'it tells one workspace from the others in the console: callboard pref set --workspace <workspace> workspace.color <color>' },
  'privacy.names': { layers: ['global', 'client'], why: 'names are private to a workspace or to everyone: callboard pref set [--workspace <workspace>] privacy.names <name>,<name>' },
  advisor: { layers: ['global', 'client', 'initiative'], why: 'the advisor briefs on every convergence of a workspace or an initiative: callboard pref set [--workspace <workspace> | --initiative <id>] advisor off' },
  'advisor.harness': { layers: ['global', 'client'], why: "a workspace's advisors run under that workspace's profile: callboard pref set [--workspace <workspace>] advisor.harness codex" },
  'advisor.model': { layers: ['global', 'client'], why: "a workspace's advisors all use one model: callboard pref set [--workspace <workspace>] advisor.model <model>" },
  'advisor.max-sessions': { layers: ['global', 'client'], why: "a workspace's advisors share one memory: callboard pref set [--workspace <workspace>] advisor.max-sessions 3" },
  'advisor.standby': { layers: ['global', 'client'], why: "standby sessions are a workspace's, ready for its next briefing or question: callboard pref set [--workspace <workspace>] advisor.standby 2" },
  writer: { layers: ['global', 'client'], why: "a workspace has one writer, for all its docs: callboard pref set [--workspace <workspace>] writer on" },
  'writer.harness': { layers: ['global', 'client'], why: "a workspace's writer runs under that workspace's profile: callboard pref set [--workspace <workspace>] writer.harness codex" },
  'writer.model': { layers: ['global', 'client'], why: "a workspace's writer uses one model: callboard pref set [--workspace <workspace>] writer.model <model>" },
  'lanes.enabled': { layers: ['client'], why: 'each workspace has its own lane: callboard pref set --workspace <workspace> lanes.enabled on' },
  'lanes.shared': { layers: ['global'], why: 'every lane sees the shared paths; a path for one workspace goes in its lanes.paths: callboard pref set --workspace <workspace> lanes.paths <path>' },
  'lanes.paths': { layers: ['client'], why: 'the paths only one workspace\'s lane sees: callboard pref set --workspace <workspace> lanes.paths <path>; for every lane, use lanes.shared' },
  'lanes.env': { layers: ['client'], why: 'the variables only one workspace\'s lane gets: callboard pref set --workspace <workspace> lanes.env NAME=value' },
  'lanes.scratch': { layers: ['global'], why: 'every lane\'s scratch lies under one directory: callboard pref set lanes.scratch <dir>' },
  'delivery.default': { layers: ['global', 'client'], why: "it is read once, when an initiative is added, so it belongs to you or a workspace: callboard pref set [--workspace <workspace>] delivery.default shadow; an initiative's own delivery changes with callboard delivery on|off <initiative>" },
  'sessions.keep-days': { layers: ['global', 'client'], why: "a task's session logs are in its workspace's profiles, so how long they stay is yours or a workspace's: callboard pref set [--workspace <workspace>] sessions.keep-days 30" },
  'pr.draft-at-convergence': { layers: ['client', 'repo'], why: "it makes work public before you approve its text, so it is turned on for one workspace or one repository at a time: callboard pref set --workspace <workspace> | --repo <path> pr.draft-at-convergence on" },
  'check.full': { layers: ['repo'], why: 'what CI costs and how fast it is differ between repositories: callboard pref set --repo <path> check.full ci --because "<why>"' },
  'merge.order': { layers: ['repo'], why: 'whether the merges follow Callboard\'s order differs between repositories: callboard pref set --repo <path> merge.order none' },
  'digest.at': { layers: ['global', 'client'], why: 'the daily digest is written per workspace, so its time is yours or a workspace\'s: callboard pref set [--workspace <workspace>] digest.at 18:00' },
};

/**
 * Policies: keys whose choice has a cost that differs between repositories
 * (what CI charges, how fast this machine is). Setting one needs a reason
 * (--because) and a layer other than global, and Callboard asks you to look
 * at the choice again (src/policy.ts). A test adds others.
 */
export const NEEDS_REASON: Set<string> = new Set(['check.full']);

export const MERGE_ORDERS = ['line', 'none'] as const;

export const FULL_CHECKS = ['local', 'ci'] as const;

/** Where the guide helps choose a key's value; pref set and pref show point there. */
export const GUIDED: Record<string, string> = { 'check.full': 'docs/guide/checks.md, "Choose where the full check runs"' };

/** Keys that let something leave this machine without the developer's say, and the value that does not: what applies in a folder whose origin changed until they confirm it (src/repository.ts). */
export const WITHHELD: Record<string, string> = { 'pr.draft-at-convergence': 'off', 'push.policy': 'ask' };

export const ADVISOR_SWITCH = ['on', 'off'] as const;

/** Which converged changes the advisor reads: on, those the rules pick (src/core/routing.ts); every, each one; off, none. */
export const ADVISOR_SETTINGS = ['on', 'every', 'off'] as const;
export type AdvisorSetting = (typeof ADVISOR_SETTINGS)[number];
/** delivery.default's values: an initiative added without --delivery starts delivered, or in shadow (Callboard predicts, you relay). */
export const DELIVERY_DEFAULTS = ['on', 'shadow'] as const;
/** The harnesses the writer may run on; the workspace's binding for it gives the profile. */
export const WRITER_HARNESSES = ['codex', 'claude', 'fake'] as const;
/** The harnesses an advisor may run on: the writer's, and agy, whose one profile is ~/.gemini and which always starts in a lane. */
export const ADVISOR_HARNESSES = [...WRITER_HARNESSES, 'agy'] as const;

/** advisor.max-sessions when no layer sets it, and its largest value. */
export const DEFAULT_ADVISOR_SESSIONS = 3;
export const MAX_ADVISOR_SESSIONS = 10;
/** advisor.standby when no layer sets it: sessions kept started and idle, within advisor.max-sessions. */
export const DEFAULT_ADVISOR_STANDBY = 2;

/** Longest list of private names, and longest name. */
const NAMES_LIMIT = 50;
const NAME_LIMIT = 100;

export const NOTES_LIMIT = 1000;

/** review.max-rounds when no layer sets it: reviewer rounds without convergence before Callboard holds a task. */
export const DEFAULT_MAX_ROUNDS = 10;
const VALUE_LIMIT = 500;

/** The longest reason, and its check: one line, for the developer to read later. */
export const reasonText = (v: string): string => plainText('--because', v, { multiline: false, limit: VALUE_LIMIT });

export interface PrefKey {
  key: string;
  help: string;
  default: string | null;
  /** Returns the value to store, or throws an Error that says what is wrong. */
  check: (value: string) => string;
}

function plainText(key: string, value: string, opts: { multiline: boolean; limit: number }): string {
  const v = value.replace(/\r\n?/g, '\n').split('\n').map((l) => l.trimEnd()).join('\n').replace(/^\n+|\n+$/g, '').trim();
  if (!v) throw new Error(`${key} needs a value; to remove it, use callboard pref unset`);
  if (!opts.multiline && v.includes('\n')) throw new Error(`${key} is one line`);
  // Briefings are typed into a terminal: control characters other than newlines could act as keys.
  if (/[\u0000-\u0009\u000b-\u001f\u007f]/.test(v)) throw new Error(`${key} may not contain control characters or tabs`);
  if (v.length > opts.limit) throw new Error(`${key} is ${v.length} characters; the limit is ${opts.limit}. Preferences are short conventions; task-specific instructions belong in the brief.`);
  return v;
}

const SKILL_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*(:[A-Za-z0-9][A-Za-z0-9._-]*)?$/;

export const PREF_KEYS: readonly PrefKey[] = [
  ...(Object.keys(SKILL_WORK) as SkillWork[]).map((work): PrefKey => ({
    key: `skills.${work}`,
    help: `the skill to use for ${SKILL_WORK[work]}`,
    default: null,
    check: (v) => {
      const s = v.trim();
      if (!SKILL_NAME.test(s)) throw new Error(`skills.${work} is one skill name, such as pr-guide or plugin:skill, not "${v}"`);
      return s;
    },
  })),
  {
    key: 'commit.trailer',
    help: 'lines to end every commit message with',
    default: null,
    check: (v) => plainText('commit.trailer', v, { multiline: true, limit: VALUE_LIMIT }),
  },
  {
    key: 'pr.footer',
    help: 'a line to end every PR body with',
    default: null,
    check: (v) => plainText('pr.footer', v, { multiline: false, limit: VALUE_LIMIT }),
  },
  {
    key: 'pr.draft-at-convergence',
    help: 'on: when a pair task\'s review converges, Callboard pushes its branch and opens a draft PR with placeholder text, so that CI runs while you read; your approval sets the title and body and marks it ready. The diff, the commit messages, and the branch name are public from then on, without your approval. It covers reviews that converge after you turn it on. Set only with --workspace or --repo',
    default: 'off',
    check: (v) => {
      const s = v.trim();
      if (s !== 'on' && s !== 'off') throw new Error(`pr.draft-at-convergence is on or off, not "${v}"`);
      return s;
    },
  },
  {
    key: 'check.full',
    help: 'who runs a pair task\'s full check: local, on this machine, as its change needs; ci, GitHub Actions, on the draft PR once the review converges, while agents run only the tests of what changed. ci needs pr.draft-at-convergence on. Set only with --repo, and with --because',
    default: 'local',
    check: (v) => {
      const s = v.trim();
      if (!(FULL_CHECKS as readonly string[]).includes(s)) throw new Error(`check.full is local or ci, not "${v}"`);
      return s;
    },
  },
  {
    key: 'merge.order',
    help: 'whether whoever merges this repository\'s PRs follows Callboard\'s order: line, those whose text you approved merge in a line (callboard merge); none, somebody else decides, so Callboard shows no order. Set only with --repo',
    default: 'line',
    check: (v) => {
      const s = v.trim();
      if (!(MERGE_ORDERS as readonly string[]).includes(s)) throw new Error(`merge.order is line or none, not "${v}"`);
      return s;
    },
  },
  {
    key: 'push.policy',
    help: 'ask: agents ask the developer before every push; allowed: agents may push without asking. Enforced only through the briefing',
    default: 'ask',
    check: (v) => {
      const s = v.trim();
      if (!(PUSH_POLICIES as readonly string[]).includes(s)) throw new Error(`push.policy is ask or allowed, not "${v}"`);
      return s;
    },
  },
  {
    key: 'notes',
    help: 'short conventions appended to every briefing',
    default: null,
    check: (v) => plainText('notes', v, { multiline: true, limit: NOTES_LIMIT }),
  },
  {
    key: 'privacy.names',
    help: 'names that must not appear in a public repository, separated by commas; agents and scoped views never see them',
    default: null,
    check: (v) => {
      const names = v.split(/[,\n]/).map((n) => n.trim()).filter(Boolean);
      if (!names.length) throw new Error('privacy.names needs at least one name; to remove the list, use callboard pref unset');
      if (names.length > NAMES_LIMIT) throw new Error(`privacy.names holds at most ${NAMES_LIMIT} names`);
      for (const n of names) {
        if (n.length < 2) throw new Error('each name in privacy.names is at least two characters');
        plainText('privacy.names', n, { multiline: false, limit: NAME_LIMIT });
      }
      return [...new Set(names)].join('\n');
    },
  },
  {
    key: 'review.max-rounds',
    help: 'reviewer rounds without convergence after which Callboard holds a task and asks you; callboard cap <task> <n> overrides it for one task',
    default: String(DEFAULT_MAX_ROUNDS),
    check: (v) => {
      const s = v.trim();
      if (!/^[1-9]\d{0,3}$/.test(s)) throw new Error(`review.max-rounds is a whole number of reviewer rounds, at least 1, not "${v}"`);
      return s;
    },
  },
  {
    key: 'resources.min-available',
    help: 'a launch waits while available memory is below this, such as 4GiB or 512MiB',
    default: '4GiB',
    check: (v) => formatBytes(parseBytes('resources.min-available', v)).replace(' ', ''),
  },
  {
    key: 'resources.max-sessions',
    help: "a launch waits while its workspace runs this many Callboard sessions (set globally, it applies to each workspace); none for no limit",
    default: null,
    check: (v) => {
      const s = v.trim();
      if (!/^[1-9]\d{0,3}$/.test(s)) throw new Error(`resources.max-sessions is a whole number of sessions, at least 1, not "${v}"; to remove the limit, use callboard pref unset`);
      return s;
    },
  },
  {
    key: 'resources.max-pressure',
    help: 'a launch waits while memory pressure (PSI some avg10) is above this percentage',
    default: '20%',
    check: (v) => {
      const s = v.trim().replace(/%$/, '');
      const n = Number(s);
      if (!/^\d+(\.\d+)?$/.test(s) || n <= 0 || n > 100) throw new Error(`resources.max-pressure is a percentage above 0 and at most 100, such as 20%, not "${v}"`);
      return `${n}%`;
    },
  },
  {
    key: 'resources.reserve',
    help: "memory kept free for one workspace: other workspaces' launches wait rather than use it. Set only with --workspace",
    default: null,
    check: (v) => formatBytes(parseBytes('resources.reserve', v)).replace(' ', ''),
  },
  {
    key: 'resources.cleanup-size',
    help: 'temp directories at least this large are listed for cleanup in attention',
    default: '500MiB',
    check: (v) => formatBytes(parseBytes('resources.cleanup-size', v)).replace(' ', ''),
  },
  {
    key: 'advisor',
    help: "on: the workspace's advisor reads the converged changes where it is likely to help, by fixed rules, and its points go to the author before you are asked to approve the PR's text; every: it reads each change; off: it reads none",
    default: 'on',
    check: (v) => {
      const s = v.trim();
      if (!(ADVISOR_SETTINGS as readonly string[]).includes(s)) throw new Error(`advisor is on, every, or off, not "${v}"`);
      return s;
    },
  },
  {
    key: 'advisor.harness',
    help: "the harness the workspace's advisor runs on, under the workspace's profile for it (agy: under ~/.gemini, always in a lane)",
    default: 'codex',
    check: (v) => {
      const s = v.trim();
      if (!(ADVISOR_HARNESSES as readonly string[]).includes(s)) throw new Error(`advisor.harness is ${ADVISOR_HARNESSES.join(', ')}, not "${v}"`);
      return s;
    },
  },
  {
    key: 'advisor.model',
    help: "the model the workspace's advisor uses; unset, its profile's default",
    default: null,
    check: (v) => plainText('advisor.model', v, { multiline: false, limit: 100 }),
  },
  {
    key: 'advisor.max-sessions',
    help: "how many advisor sessions a workspace runs at once, one per briefing or per item you ask about; they share the workspace's one memory",
    default: String(DEFAULT_ADVISOR_SESSIONS),
    check: (v) => {
      const s = v.trim();
      if (!/^\d+$/.test(s) || Number(s) < 1 || Number(s) > MAX_ADVISOR_SESSIONS) throw new Error(`advisor.max-sessions is a number from 1 to ${MAX_ADVISOR_SESSIONS}, not "${v}"`);
      return String(Number(s));
    },
  },
  {
    key: 'advisor.standby',
    help: "how many of a workspace's advisor sessions to keep started and idle, with its memory loaded, so a briefing or your question starts at once; within advisor.max-sessions, and the first ended when memory runs short",
    default: String(DEFAULT_ADVISOR_STANDBY),
    check: (v) => {
      const s = v.trim();
      if (!/^\d+$/.test(s) || Number(s) > MAX_ADVISOR_SESSIONS) throw new Error(`advisor.standby is a number from 0 to ${MAX_ADVISOR_SESSIONS}, not "${v}"`);
      return String(Number(s));
    },
  },
  {
    key: 'writer',
    help: "on: the workspace's writer keeps its docs current, turning docs ideas, drift in the repositories its tasks changed, and your requests into docs tasks it starts and follows to the PR; off: no writer runs",
    default: 'off',
    check: (v) => {
      const s = v.trim();
      if (!(ADVISOR_SWITCH as readonly string[]).includes(s)) throw new Error(`writer is on or off, not "${v}"`);
      return s;
    },
  },
  {
    key: 'writer.harness',
    help: "the harness the workspace's writer runs on, under the workspace's profile for it",
    default: 'codex',
    check: (v) => {
      const s = v.trim();
      if (!(WRITER_HARNESSES as readonly string[]).includes(s)) throw new Error(`writer.harness is ${WRITER_HARNESSES.join(', ')}, not "${v}"`);
      return s;
    },
  },
  {
    key: 'writer.model',
    help: "the model the workspace's writer uses; unset, its profile's default",
    default: null,
    check: (v) => plainText('writer.model', v, { multiline: false, limit: 100 }),
  },
  {
    key: 'sessions.keep-days',
    help: "days after a task closes before Callboard deletes the logs of the sessions it launched for it (Claude Code's transcripts, Codex's rollouts), once their usage is read; off keeps them. A later upgrade of the usage reader cannot read a deleted log again",
    default: '30',
    check: (v) => String(parseKeepDays(v)),
  },
  {
    key: 'digest.at',
    help: "when each workspace's daily digest is written: a time of day, HH:MM, optionally with a time zone (18:00 Europe/Berlin; this machine's zone when none is named), or off. The digest waits for the writer to finish the day's inputs, at most six hours",
    default: '18:00',
    check: (v) => {
      const s = v.trim();
      if (s !== 'off') parseDailyTime(s, 'UTC', 'digest.at');
      return s.replace(/\s+/g, ' ');
    },
  },
  {
    key: 'delivery.default',
    help: "on: an initiative you add starts with automatic delivery; shadow: Callboard only predicts and you paste its prompts (callboard relay show). Read when the initiative is added; initiative add --delivery on|off overrides it, and callboard delivery on|off changes it later",
    default: 'on',
    check: (v) => {
      const s = v.trim();
      if (!(DELIVERY_DEFAULTS as readonly string[]).includes(s)) throw new Error(`delivery.default is on or shadow, not "${v}"`);
      return s;
    },
  },
  {
    key: 'repos.roots',
    help: 'directories, comma-separated, where the console\'s repository search (/) also finds git repositories, at most two levels down',
    default: null,
    check: (v) => {
      const roots = v.split(',').map((x) => x.trim()).filter(Boolean);
      if (!roots.length) throw new Error('repos.roots is one or more directories, comma-separated, such as ~/src');
      for (const r of roots) if (!/^(~|\/)/.test(r)) throw new Error(`repos.roots: ${r} is not an absolute path or one under ~`);
      return roots.join(',');
    },
  },
  {
    key: 'workspace.color',
    help: `the color the console shows the workspace in (its banner, its browser tab's icon, and its dialogs): ${WORKSPACE_COLORS.join(', ')}. Unset, Callboard picks one that no other workspace has while there are enough. Set only with --workspace`,
    default: null,
    check: (v) => {
      const s = v.trim();
      if (!isWorkspaceColor(s)) throw new Error(`workspace.color is ${WORKSPACE_COLORS.join(', ')}, not "${v}"`);
      return s;
    },
  },
  {
    key: 'lanes.enabled',
    help: "on: the workspace's sessions run in a bubblewrap lane that sees only its own repositories, worktrees, profiles, and the shared paths (callboard lanes show). Set only with --workspace",
    default: 'off',
    check: (v) => {
      const s = v.trim();
      if (s !== 'on' && s !== 'off') throw new Error(`lanes.enabled is on or off, not "${v}"`);
      return s;
    },
  },
  {
    key: 'lanes.shared',
    help: 'paths every lane sees read-only, one per line or comma-separated, such as open-source tools and toolchains. Set only globally',
    default: null,
    check: (v) => checkLanePaths('lanes.shared', v, { rw: false }),
  },
  {
    key: 'lanes.paths',
    help: "paths only this workspace's lane sees, read-only unless one ends in :rw, such as a credential of the workspace's own. Set only with --workspace",
    default: null,
    check: (v) => checkLanePaths('lanes.paths', v, { rw: true }),
  },
  {
    key: 'lanes.env',
    help: "variables only this workspace's lane gets, NAME=value one per line; shown by name only. Set only with --workspace",
    default: null,
    check: (v) => checkLaneEnv(v),
  },
  {
    key: 'lanes.scratch',
    help: "the directory, on disk, under which each laned session gets its /tmp and home directory, removed when the session ends; unset, /var/tmp/callboard-<uid>. Set only globally",
    default: null,
    check: (v) => checkScratchRoot(v),
  },
];

const UNITS: Record<string, number> = {
  '': 1, b: 1,
  k: 1024, kb: 1024, kib: 1024,
  m: 1024 ** 2, mb: 1024 ** 2, mib: 1024 ** 2,
  g: 1024 ** 3, gb: 1024 ** 3, gib: 1024 ** 3,
  t: 1024 ** 4, tb: 1024 ** 4, tib: 1024 ** 4,
};

/** "4GiB", "4 G", "512MiB", "1.5g" to bytes. Units are binary: a GB here is a GiB, as free(1) counts. */
export function parseBytes(key: string, v: string): number {
  const m = /^\s*(\d+(?:\.\d+)?)\s*([a-zA-Z]*)\s*$/.exec(v);
  const unit = m ? UNITS[m[2]!.toLowerCase()] : undefined;
  if (!m || unit === undefined) throw new Error(`${key} is a size such as 4GiB or 512MiB, not "${v}"`);
  const n = Math.round(Number(m[1]) * unit);
  if (n <= 0) throw new Error(`${key} must be more than zero`);
  return n;
}

/** Bytes as "4 GiB", "512 MiB", or "1.5 GiB": at most one decimal, in the largest unit that gives at least 1. */
export function formatBytes(n: number): string {
  const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB'];
  let i = 0;
  let x = n;
  while (x >= 1024 && i < units.length - 1) {
    x /= 1024;
    i++;
  }
  const s = i === 0 || Number.isInteger(x) ? String(Math.round(x)) : x.toFixed(1).replace(/\.0$/, '');
  return `${s} ${units[i]}`;
}

export function prefKey(key: string): PrefKey {
  const k = PREF_KEYS.find((x) => x.key === key);
  if (!k) throw new Error(`unknown preference ${key}; the keys are ${PREF_KEYS.map((x) => x.key).join(', ')}`);
  return k;
}

/** One stored value on one layer. scope is '' for global, else the workspace, the initiative, or the repository's address (its folder, when it has no origin). */
export interface PrefRow {
  layer: Layer;
  scope: string;
  key: string;
  value: string;
}

/** What is stored with a value besides: when it was set, the developer's reason, and a policy's dates and facts (src/policy.ts). */
export interface PrefNote {
  set_at: string;
  because: string | null;
  kept_at: string | null;
  revisit_at: string | null;
  basis_json: string | null;
}

export interface Effective {
  key: string;
  value: string | null;
  /** Where the value came from: 'default', 'global', or e.g. 'workspace iop'; null when unset. */
  from: string | null;
}

export function layerLabel(layer: Layer, scope: string): string {
  return layer === 'global' ? 'global' : `${layerName(layer)} ${scope}`;
}

/**
 * Each key's value in effect, given the rows of the layers that apply. The
 * caller passes only the applicable layers; the most specific one wins.
 */
export function resolvePrefs(rows: readonly PrefRow[]): Effective[] {
  return PREF_KEYS.map((k) => {
    const best = winningRow(rows, k.key);
    if (best) return { key: k.key, value: best.value, from: layerLabel(best.layer, best.scope) };
    return { key: k.key, value: k.default, from: k.default === null ? null : 'default' };
  });
}

/** The row that sets a key on the most specific layer among those given, or none. */
export function winningRow<R extends PrefRow>(rows: readonly R[], key: string): R | undefined {
  let best: R | undefined;
  for (const r of rows) {
    if (r.key !== key) continue;
    if (!best || LAYERS.indexOf(r.layer) >= LAYERS.indexOf(best.layer)) best = r;
  }
  return best;
}

export function valueOf(eff: readonly Effective[], key: string): string | null {
  return eff.find((e) => e.key === key)?.value ?? null;
}

/** Whether Callboard opens a draft PR when a review converges, before the developer approves its text. */
export function draftsAtConvergence(eff: readonly Effective[]): boolean {
  return valueOf(eff, 'pr.draft-at-convergence') === 'on';
}

/** The names the developer marked private, or none. */
export function privateNames(eff: readonly Effective[]): string[] {
  return (valueOf(eff, 'privacy.names') ?? '').split('\n').filter(Boolean);
}

/** How a preference's value is shown where its readers may not see it: privacy.names only as a count, lanes.env by its names. */
export function maskedValue(key: string, value: string): string {
  if (key === 'lanes.env') return maskLaneEnv(value);
  if (key !== 'privacy.names') return value;
  const n = value.split('\n').filter(Boolean).length;
  return `${n} name${n === 1 ? '' : 's'} (shown only in callboard pref show with no scope)`;
}

export function pushPolicy(eff: readonly Effective[]): PushPolicy {
  return valueOf(eff, 'push.policy') === 'allowed' ? 'allowed' : 'ask';
}

const indent = (text: string, by: string) => text.split('\n').map((l) => `${by}${l}`).join('\n');

/**
 * The "Developer preferences" section of a briefing. Never empty: the push
 * policy is always in effect. A repository that keeps no engineering
 * journal gets no skills.journal line, so its sessions never read about one.
 */
export function renderPrefs(eff: readonly Effective[], repo: { journal: boolean; pair?: boolean; branch?: string; scheduled?: unknown }): string {
  const lines: string[] = [];
  for (const work of Object.keys(SKILL_WORK) as SkillWork[]) {
    if (work === 'journal' && !repo.journal) continue;
    const s = valueOf(eff, `skills.${work}`);
    if (s) lines.push(`- For ${SKILL_WORK[work]}, use the ${s} skill.`);
  }
  const trailer = valueOf(eff, 'commit.trailer');
  if (trailer) lines.push(`- End every commit message with:\n${indent(trailer, '    ')}`);
  const footer = valueOf(eff, 'pr.footer');
  if (footer) lines.push(`- End every PR body with:\n    ${footer}`);
  // A pair task's branch is pushed by Callboard (src/publishing/publish.ts); the policy covers any other push.
  if (repo.pair) {
    const when = draftsAtConvergence(eff) ? "and opens a draft PR once its review converges, before the developer approves the PR's title and body" : 'once the developer approves its PR body';
    lines.push(`- Callboard pushes this task's branch ${when}: never push it yourself. ` +
      (pushPolicy(eff) === 'allowed' ? 'Any other push you may make without asking.' : 'Before any other push, ask the developer with callboard ask, and wait for the answer.'));
  } else if (repo.scheduled && repo.branch) {
    // A scheduled solo run: the developer's schedule is the permission on record for the routine's own branch and PR.
    // Whatever the push policy, a run pushes only its own branch, as its guardrails and its Scheduled run section say.
    lines.push(`- The developer's schedule lets this run push ${repo.branch}, never with force, and open its pull request from it, without asking. Push no other branch.`);
  } else {
    lines.push(pushPolicy(eff) === 'allowed'
      ? '- You may push without asking the developer first.'
      : '- Ask the developer with callboard ask before every push, and wait for the answer.');
  }
  // The names themselves never reach a session: it checks with a command that does not print them.
  if (privateNames(eff).length) {
    lines.push(repo.pair
      ? '- The developer marked some names private; they must not appear in a public repository. Before you ask for a PR body\'s approval, run callboard private-check --task <this task> --file <PR body>, and remove whatever it reports; Callboard checks the branch itself before it pushes.'
      : '- The developer marked some names private; they must not appear in a public repository. Before every push, run callboard private-check --task <this task> [--file <PR body>], and remove whatever it reports.');
  }
  const notes = valueOf(eff, 'notes');
  if (notes) lines.push(`- Notes:\n${indent(notes, '    ')}`);
  return `Developer preferences (set by the developer for this task):\n${lines.join('\n')}`;
}

/**
 * Appended to a handoff prompt when the session last received other
 * preferences, or none: a preference set after a session started reaches it
 * this way, and only this way.
 */
export function prefsUpdate(section: string): string {
  return `The developer's preferences for this task have changed. These replace any you received before:\n${section}`;
}
