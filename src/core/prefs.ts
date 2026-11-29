// Developer preferences: the one list of keys, how each value is checked,
// how layers resolve, and the "Developer preferences" text agents receive.
// Adding a key is a change to PREF_KEYS, so it goes through review.

/** Kinds of work a skills.<work> preference names a skill for, with the words briefings use. */
export const SKILL_WORK = {
  'pr-body': 'PR bodies',
  prose: 'prose',
  journal: 'engineering journal entries',
  review: 'reviews',
  diagram: 'diagrams',
} as const;

export type SkillWork = keyof typeof SKILL_WORK;

export const PUSH_POLICIES = ['ask', 'allowed'] as const;
export type PushPolicy = (typeof PUSH_POLICIES)[number];

/** Least specific first: a value set on a later layer wins. */
export const LAYERS = ['global', 'client', 'initiative', 'repo'] as const;
export type Layer = (typeof LAYERS)[number];

export const NOTES_LIMIT = 1000;
const VALUE_LIMIT = 500;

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
];

export function prefKey(key: string): PrefKey {
  const k = PREF_KEYS.find((x) => x.key === key);
  if (!k) throw new Error(`unknown preference ${key}; the keys are ${PREF_KEYS.map((x) => x.key).join(', ')}`);
  return k;
}

/** One stored value on one layer. scope is '' for global, else the client, initiative, or repo path. */
export interface PrefRow {
  layer: Layer;
  scope: string;
  key: string;
  value: string;
}

export interface Effective {
  key: string;
  value: string | null;
  /** Where the value came from: 'default', 'global', or e.g. 'client iop'; null when unset. */
  from: string | null;
}

export function layerLabel(layer: Layer, scope: string): string {
  return layer === 'global' ? 'global' : `${layer} ${scope}`;
}

/**
 * Each key's value in effect, given the rows of the layers that apply. The
 * caller passes only the applicable layers; the most specific one wins.
 */
export function resolvePrefs(rows: readonly PrefRow[]): Effective[] {
  return PREF_KEYS.map((k) => {
    let best: PrefRow | undefined;
    for (const r of rows) {
      if (r.key !== k.key) continue;
      if (!best || LAYERS.indexOf(r.layer) >= LAYERS.indexOf(best.layer)) best = r;
    }
    if (best) return { key: k.key, value: best.value, from: layerLabel(best.layer, best.scope) };
    return { key: k.key, value: k.default, from: k.default === null ? null : 'default' };
  });
}

export function valueOf(eff: readonly Effective[], key: string): string | null {
  return eff.find((e) => e.key === key)?.value ?? null;
}

export function pushPolicy(eff: readonly Effective[]): PushPolicy {
  return valueOf(eff, 'push.policy') === 'allowed' ? 'allowed' : 'ask';
}

const indent = (text: string, by: string) => text.split('\n').map((l) => `${by}${l}`).join('\n');

/**
 * The "Developer preferences" section of a briefing. Never empty: the push
 * policy is always in effect.
 */
export function renderPrefs(eff: readonly Effective[]): string {
  const lines: string[] = [];
  for (const work of Object.keys(SKILL_WORK) as SkillWork[]) {
    const s = valueOf(eff, `skills.${work}`);
    if (s) lines.push(`- For ${SKILL_WORK[work]}, use the ${s} skill.`);
  }
  const trailer = valueOf(eff, 'commit.trailer');
  if (trailer) lines.push(`- End every commit message with:\n${indent(trailer, '    ')}`);
  const footer = valueOf(eff, 'pr.footer');
  if (footer) lines.push(`- End every PR body with:\n    ${footer}`);
  lines.push(pushPolicy(eff) === 'allowed'
    ? '- You may push without asking the developer first.'
    : '- Ask the developer with callboard ask before every push, and wait for the answer.');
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
