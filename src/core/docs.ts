// Docs tasks: what a template carries beyond its harnesses (role labels, a
// charter, and the skills each role uses), the built-in docs template's
// text, and the parts of a briefing and a prompt that only docs tasks get.
// Pure: no I/O.
import { posix } from 'node:path';
import { SKILL_WORK, valueOf, type Effective, type SkillWork } from './prefs.ts';

export type Role = 'author' | 'reviewer' | 'worker' | 'advisor' | 'writer';

/**
 * One skill a role uses. when is 'always', or the situation in which the
 * role uses it, in words. An always skill is enforced: a round without it
 * raises [skills] and holds the editor's convergence. onlyIf narrows an
 * always skill to rounds Callboard can recognize from the diff.
 */
export interface SkillEntry {
  work: SkillWork;
  /** The default skill; the developer's skills.<work> preference replaces it. */
  skill: string;
  when: string;
  onlyIf?: 'comments';
}

export const ALWAYS = 'always';

/** A skill entry as it applies to one task: the developer's preference resolved. */
export interface Skill extends SkillEntry {
  /** The default the entry names, when a preference replaced it. */
  replaces: string | null;
}

/** Each entry with the developer's skills.<work> preference in place of its default. */
export function resolveSkills(entries: readonly SkillEntry[], prefs: readonly Effective[]): Skill[] {
  return entries.map((e) => {
    const pref = valueOf(prefs, `skills.${e.work}`);
    return pref && pref !== e.skill ? { ...e, skill: pref, replaces: e.skill } : { ...e, replaces: null };
  });
}

export function describeWhen(s: SkillEntry): string {
  if (s.when !== ALWAYS) return `when ${s.when}`;
  return s.onlyIf === 'comments' ? 'always, for a round that changes code comments' : 'always';
}

export const DOCS_CHARTER = `This is a docs task. Its goal is documentation and code comments that are accurate and easy to read for the readers named below.

Scope. Nothing here changes what software does. You may change documentation files and the comments in code, and nothing else in a source file. User-facing text in code, such as CLI output, help text, and error messages, is software authorship, so it is out of scope: list proposed changes to it in your round, for a follow-up pair task, instead of making them. Callboard checks every submission: a change to a source file that is not a comment or a blank line raises a [behavior-change] item, and the editor cannot converge past it until the developer accepts it.

Accuracy. Check every claim against the tracked repositories at their pinned revisions, which are listed below and are read-only: never commit, check out, or edit anything in them. Cite repo@rev:path:line where a reader would want to verify a claim. The editor checks claims against the code, not against the author's description of it.

Diagrams. Draw liberally. Wherever a mechanism, flow, layout, or structure is easier to see than to read, add or redraw a diagram, and say in the round which diagram skill made it. Every diagram has a caption that states what it shows, and a text alternative.

Readers. Write for the readers named below, people first. The editor reads every changed passage cold, as each named reader, using technical-prose: insider terms, missing context, order, and length. Pages are checked with sharable-artifact: structure, contrast, dark mode, and figures that render.

Editor. Give the exact replacement text wherever a rewrite is the fix, and check that text against the source yourself. The editor does not commit.

Findings block; notes do not. A finding is one of these: a reader did not reach a goal; a reader did something wrong or risky, or would have; the docs say something false, or contradict themselves; a check or a required skill failed. Where a wrong guess can lose work, as in recovery, deletion, ending a process, or a forced push, every guess is a finding, right or not. A guess you cannot show to be right against the source is a finding too. Everything else is a note: a guess that was right, or wording that could be better. List findings under "## Findings" and notes under "## Notes", and for each finding name which of these it is. A round with notes and no findings converges.

A note must be safe to take or leave by itself. It keeps the steps, their order, their conditions, and every claim as they are; a rewrite that changes one is a finding. Put edits that depend on each other, such as a heading and the links to it, in one note: the author takes all of a note or none of it.

Give a note's edit as exact text, in this form, so that the author can take it after you converge with no further round:

### N1. <title>

\`\`\`old <file>
<the text to replace, which occurs once in the file>
\`\`\`

\`\`\`new
<the text in its place>
\`\`\`

A note may hold several such pairs. Where the text itself holds a fence, open and close with more backticks. Callboard compares the author's commit with these pairs, byte for byte, and keeps your convergence when it matches. It accepts documentation files only, so a note on a comment in code still needs a round.

Reader trials. In your first round, run one for each stated reader goal, at most three per round: give a fresh subagent only the docs and that one goal (no repository, no session, no thread), and have it try to reach the goal; for a tutorial, it runs the steps in a sandbox. Report whether the reader reached the goal, and each guess with whether it was right. In a later round, run a trial only for a goal no trial has covered yet, one whose last trial failed, or one whose section changed in substance since: its steps, their order, their conditions, or what it claims. Check every other fix by reading it against the source. Before you converge, every goal needs a trial it passed on text that has not changed in substance since. Say which trial covers each goal.

Author. Answer each finding. A note is yours to take or leave: say in one line which you took. With findings to answer, take notes in the same commit. After a converged round, you may take notes that give exact text in one commit of their own, word for word; Callboard checks it, and no round follows.`;

const DIAGRAM_KINDS: [string, string][] = [
  ['architecture-diagram', 'a structure or runtime diagram'],
  ['dataflow-diagram', 'a pipeline or dataflow diagram'],
  ['format-layout-diagram', 'a byte or wire layout diagram'],
];

export const DOCS_SKILLS: Record<'author' | 'reviewer', SkillEntry[]> = {
  author: [
    { work: 'prose', skill: 'technical-prose', when: ALWAYS },
    { work: 'comments', skill: 'sweep-comments', when: ALWAYS, onlyIf: 'comments' },
    ...DIAGRAM_KINDS.map(([skill, kind]): SkillEntry => ({ work: 'diagram', skill, when: `${kind} is created or materially changed` })),
    { work: 'page', skill: 'sharable-artifact', when: 'an HTML page is created or revised' },
    { work: 'journal', skill: 'engineering-journal', when: 'the target repository keeps an engineering journal' },
  ],
  reviewer: [
    { work: 'prose', skill: 'technical-prose', when: ALWAYS },
    { work: 'comments', skill: 'sweep-comments', when: 'code comments changed' },
    ...DIAGRAM_KINDS.map(([skill, kind]): SkillEntry => ({ work: 'diagram', skill, when: `you check ${kind}, to check its claims against the code` })),
  ],
};

/** Checks a template's skills field; returns it, or throws an Error saying what is wrong. */
export function checkSkills(raw: unknown): Partial<Record<Role, SkillEntry[]>> {
  if (raw === undefined) return {};
  if (!raw || typeof raw !== 'object') throw new Error('skills is an object of role to a list of entries');
  for (const [role, list] of Object.entries(raw as Record<string, unknown>)) {
    if (!['author', 'reviewer', 'worker'].includes(role)) throw new Error(`skills names role ${role}; the roles are author, reviewer, and worker`);
    if (!Array.isArray(list)) throw new Error(`skills.${role} is a list`);
    for (const e of list as Record<string, unknown>[]) {
      if (!e || typeof e !== 'object' || !(String(e['work']) in SKILL_WORK)) throw new Error(`a skill entry for ${role} names work ${String(e?.['work'])}; the kinds are ${Object.keys(SKILL_WORK).join(', ')}`);
      if (typeof e['skill'] !== 'string' || !e['skill']) throw new Error(`a skill entry for ${role} needs a default skill`);
      if (typeof e['when'] !== 'string' || !e['when']) throw new Error(`skill ${e['skill']} for ${role} needs when: always, or the situation`);
      if (e['onlyIf'] !== undefined && e['onlyIf'] !== 'comments') throw new Error(`skill ${e['skill']}: onlyIf is comments`);
    }
  }
  return raw as Partial<Record<Role, SkillEntry[]>>;
}

/** --track <repo>[@rev][:paths]: a repository the task reads, the revision to pin, and the paths the docs describe. */
export function parseTrack(spec: string): { repo: string; rev: string | null; paths: string[] } {
  const m = /^([^@:]+)(?:@([^:@]+))?(?::(.*))?$/.exec(spec.trim());
  if (!m || !m[1]!.trim()) throw new Error(`--track ${spec}: expected <repo>[@rev][:paths], such as ~/workspace/callboard@main:src,docs`);
  const paths = (m[3] ?? '').split(',').map((p) => p.trim().replace(/^\/+|\/+$/g, '')).filter(Boolean);
  return { repo: m[1]!.trim(), rev: m[2]?.trim() || null, paths };
}

const DECLARED = /^\s*[-*]?\s*Skills invoked:\s*(.*)$/im;

/**
 * The skills a round or submission note declares on its "Skills invoked:"
 * line, or null when it has none. "none" declares none.
 */
export function parseDeclared(text: string): string[] | null {
  const m = DECLARED.exec(text);
  if (!m) return null;
  const list = m[1]!.replace(/[`.]/g, '').trim();
  if (!list || /^none$/i.test(list)) return [];
  return [...new Set(list.split(/[,\s]+/).map((s) => s.replace(/^mcp__[^_]+(?:_[^_]+)*?__/, '').trim()).filter((s) => /^[A-Za-z0-9][A-Za-z0-9._:-]*$/.test(s)))];
}

/**
 * The skill an observed tool call stands for: a skills-mcp tool
 * (mcp__skills-mcp__technical-prose) or Claude's Skill tool, whose input
 * names the skill. Null for any other tool.
 */
export function skillOfTool(tool: string, input: unknown): string | null {
  const m = /^mcp__skills-mcp__(.+)$/.exec(tool);
  if (m) return skillOfMcp('skills-mcp', m[1]!);
  if (tool === 'Skill' && input && typeof input === 'object') {
    const s = (input as Record<string, unknown>)['skill'] ?? (input as Record<string, unknown>)['command'];
    return typeof s === 'string' && s ? s.replace(/^\//, '') : null;
  }
  return null;
}

/**
 * The skill an MCP tool call stands for: a tool of a skills server (one
 * whose name says skill) named as a skill is (kebab-case, technical-prose).
 * The server's other tools (skill_catalog, vault_search) are not skills.
 */
export function skillOfMcp(server: string, tool: string): string | null {
  return /skill/i.test(server) && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(tool) ? tool : null;
}

/**
 * A skill a Codex rollout line records: an item_completed event whose item
 * is an McpToolCall (Codex 0.172) of a skills server that did not fail. Its
 * source is the call's ID, so a line read twice counts once. Null for any
 * other line.
 */
export function codexSkillCall(line: string): { skill: string; source: string; at: string | null } | null {
  if (!line.includes('"McpToolCall"')) return null;
  try {
    const o = JSON.parse(line) as { timestamp?: string; payload?: { item?: { type?: string; id?: string; server?: string; tool?: string; status?: string } } };
    const it = o.payload?.item;
    if (it?.type !== 'McpToolCall' || !it.tool || it.status === 'failed') return null;
    const skill = skillOfMcp(it.server ?? '', it.tool);
    return skill ? { skill, source: `rollout:${it.id ?? `${o.timestamp}:${it.tool}`}`, at: o.timestamp ?? null } : null;
  } catch {
    return null; // a partial last line
  }
}

/** A skill a Codex session used: observed, called as a tool; read, its SKILL.md read with a shell command. */
export interface SkillUse {
  skill: string;
  how: 'observed' | 'read';
  source: string;
  at: string | null;
}

/** The commands that show the text they are given, whole or by lines. */
const READERS = new Set(['cat', 'bat', 'head', 'tail', 'less', 'more', 'nl']);

/** Whether a command shows the text it is given: a reader, or sed that prints lines by their numbers (1,200p; 40q). A sed that searches, edits, or rewrites does not count. */
function shows([name, ...args]: string[]): boolean {
  if (name !== 'sed') return READERS.has(name ?? '');
  const flags = args.filter((a) => a.startsWith('-'));
  const script = args.find((a) => !a.startsWith('-')) ?? '';
  return flags.every((f) => /^-[nEer]+$/.test(f)) && /^(?:\s*\d+(?:,\s*(?:\d+|\$))?\s*[pq]\s*;?)+$/.test(script);
}

/** One command of a shell command line. */
interface SimpleCommand {
  words: string[];
  /** Whether its output goes to a file. */
  saved: boolean;
  /** What stands between it and the next: '&&', '||', '|', ';', '&', a newline, a parenthesis; '' at the end. */
  next: string;
}

/** A shell command line as its simple commands. It stops at a here-document, whose text is no command. */
function simpleCommands(line: string): SimpleCommand[] {
  const out: SimpleCommand[] = [];
  let words: string[] = [];
  let word: string | null = null;
  let target = false; // the next word is where output goes
  let saved = false;
  const endWord = () => {
    if (word !== null && !target) words.push(word);
    if (word !== null) target = false;
    word = null;
  };
  const endCommand = (next: string) => {
    endWord();
    if (words.length) out.push({ words, saved, next });
    words = [];
    target = saved = false;
  };
  for (let i = 0; i < line.length; i++) {
    const c = line[i]!;
    if (c === "'") {
      const end = line.indexOf("'", i + 1);
      if (end < 0) break;
      word = (word ?? '') + line.slice(i + 1, end);
      i = end;
    } else if (c === '"') {
      word ??= '';
      for (i++; i < line.length && line[i] !== '"'; i++) word += line[i] === '\\' ? line[++i] ?? '' : line[i]!;
    } else if (c === '\\') {
      i++;
      if (line[i] !== '\n') word = (word ?? '') + (line[i] ?? '');
    } else if (c === '#' && word === null) {
      while (i + 1 < line.length && line[i + 1] !== '\n') i++; // a comment
    } else if (c === '<' && line[i + 1] === '<') {
      break;
    } else if (c === '>') {
      const fd = /^\d+$/.test(word ?? '') ? word : null; // 2>
      if (fd !== null) word = null;
      endWord();
      while (line[i + 1] === '>' || line[i + 1] === '|') i++;
      if (line[i + 1] === '&') i++; // 2>&1: still shown
      else if (fd === null || fd === '1') saved = true;
      target = true;
    } else if (/[|&;\n()]/.test(c)) {
      const twice = (c === '|' || c === '&') && line[i + 1] === c;
      if (twice) i++;
      endCommand(twice ? c + c : c);
    } else if (/[\s<]/.test(c)) {
      endWord();
    } else word = (word ?? '') + c;
  }
  endCommand('');
  return out;
}

/**
 * The files whose text a command line shows, as it names them, from the
 * directory it runs in; and whether its exit status of 0 says that each was
 * read. It does only where && alone joins the commands: otherwise the status
 * is a later command's.
 */
function filesRead(line: string, cwd: string): { files: string[]; sure: boolean } {
  const files: string[] = [];
  let dir = cwd;
  const commands = simpleCommands(line);
  commands.forEach(({ words }, i) => {
    const [name, ...args] = words;
    if (name === 'cd' && args[0]) dir = posix.resolve(dir, args[0]);
    // It, and each command its output goes on to, has to show what it is given: a search or a count among them shows something else.
    let last = i;
    while (commands[last]!.next === '|' && last + 1 < commands.length) last++;
    if (!commands.slice(i, last + 1).every((x) => shows(x.words) && !x.saved)) return;
    files.push(...args.filter((a) => !a.startsWith('-')).map((a) => posix.resolve(dir, a)));
  });
  return { files, sure: commands.every(({ next }, i) => next === '&&' || (i === commands.length - 1 && ['', ';', '\n'].includes(next))) };
}

/** The skill whose SKILL.md a path names: its directory's name. */
function skillOfPath(path: string): string | null {
  const name = posix.basename(posix.dirname(path));
  return posix.basename(path) === 'SKILL.md' && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name) ? name : null;
}

/**
 * The skills whose SKILL.md a Codex rollout line records as read: an
 * item_completed event whose item is a CommandExecution (Codex 0.179). The
 * command line says which files it shows. Codex's own reading of it
 * (parsed_cmd) is not used: it gives a longer line as unknown, and does not
 * say how its parts were joined. Where the exit status does not show that the
 * file was read (filesRead), the skill's name at the head of the file has to
 * be in the output. Where the output is empty, nothing was read.
 */
function codexSkillReads(line: string): SkillUse[] {
  if (!line.includes('"CommandExecution"') || !line.includes('SKILL.md')) return [];
  try {
    const o = JSON.parse(line) as { timestamp?: string; payload?: { item?: { type?: string; id?: string; cwd?: string; command?: string[]; exit_code?: number; aggregated_output?: string } } };
    const it = o.payload?.item;
    if (it?.type !== 'CommandExecution') return [];
    // ["/usr/bin/zsh", "-lc", "<the command line>"]
    const { files, sure } = filesRead(it.command?.at(-1) ?? '', (it.cwd ?? '/').replace(/^file:\/\//, ''));
    const output = (it.aggregated_output ?? '').split('\n').map((l) => l.replace(/^\s*\d+\s+/, '')); // nl and cat -n number the lines
    const shown = (skill: string) => (sure && it.exit_code === 0 && output.some((l) => l.trim())) || output.includes(`name: ${skill}`);
    const skills = new Set(files.map(skillOfPath).filter((s) => s !== null).filter(shown));
    return [...skills].map((skill) => ({ skill, how: 'read', source: `rollout:${it.id ?? o.timestamp}`, at: o.timestamp ?? null }));
  } catch {
    return []; // a partial last line
  }
}

/** The skills a Codex rollout line records as used. A script that only names a skill or its tool (a custom_tool_call) is no use: each call it makes has a record of its own. */
export function codexSkillUses(line: string): SkillUse[] {
  const x = codexSkillCall(line);
  return x ? [{ ...x, how: 'observed' }] : codexSkillReads(line);
}

/** A skill name as it matches another: a plugin prefix (plugin:skill) is ignored. */
export function sameSkill(a: string, b: string): boolean {
  const bare = (s: string) => s.slice(s.lastIndexOf(':') + 1).toLowerCase();
  return bare(a) === bare(b);
}

export interface TrackedCtx {
  /** The repository's directory name, as revisions are cited: callboard@e6732e2. */
  name: string;
  repo: string;
  rev: string;
  /** Each role's own read-only worktree of it, once that role has launched. */
  worktrees: Partial<Record<Role, string>>;
  paths: string[];
}

/** What a docs task, or any task with tracked repositories, adds to a briefing. */
export interface DocsCtx {
  /** The name the developer sees for each role, such as editor for the reviewer. */
  labels: Partial<Record<Role, string>>;
  charter: string;
  readers: string[];
  tracked: TrackedCtx[];
  /** Each role's skills, preferences resolved. */
  skills: Partial<Record<Role, Skill[]>>;
  /** Whether the behavior-change check applies (a docs template). */
  textOnly: boolean;
}

export const short = (sha: string) => sha.slice(0, 7);

export function roleName(labels: Partial<Record<Role, string>> | undefined, role: Role): string {
  return labels?.[role] ?? role;
}

/** The docs section of a briefing. */
export function docsSection(d: DocsCtx, role: Role): string {
  const label = roleName(d.labels, role);
  const parts: string[] = [];
  const named = Object.entries(d.labels).filter(([r, l]) => l && l !== r).map(([r, l]) => `the ${r} is called the ${l}`);
  if (named.length) parts.push(`On this task ${named.join(', and ')}. The review exchange still uses the role names: pass --role ${role === 'worker' ? 'worker' : role} to the bridge.`);
  if (d.charter) parts.push(d.charter.trim());
  if (d.readers.length) parts.push(`Readers and their goals:\n${d.readers.map((r) => `- ${r}`).join('\n')}`);
  if (d.tracked.length) {
    parts.push(`Tracked repositories, read-only, at the revisions every claim is checked against:\n${d.tracked.map((t) =>
      `- ${t.name}@${short(t.rev)} (${t.rev})${t.worktrees[role] ? ` at ${t.worktrees[role]}` : ''}${t.paths.length ? `; the docs describe ${t.paths.join(', ')}` : ''}`).join('\n')}\n` +
      `Each is a detached worktree of its own for this session. Callboard checks at every submission that none has a commit or a change, and raises a [docs-scope] item if one does.`);
  }
  const skills = d.skills[role] ?? [];
  if (skills.length) {
    const lines = skills.map((s) => `- ${s.skill} (${SKILL_WORK[s.work]}${s.replaces ? `; the developer's preference, in place of ${s.replaces}` : ''}): ${describeWhen(s)}`);
    parts.push(
      `Skills for you, the ${label}:\n${lines.join('\n')}\n` +
      `Callboard records each skill you invoke as a skills-mcp tool or with the Skill tool. If you used one another way, declare it on one line of your round${role === 'author' ? ' (or of the --note of callboard submit)' : ''}, exactly in this form:\n` +
      `  Skills invoked: technical-prose, sweep-comments\n` +
      `Callboard shows those as declared, not observed. A round without an "always" skill raises a [skills] item and holds the editor's convergence until the developer accepts it.`,
    );
  }
  return parts.join('\n\n');
}

export interface DocsReturn {
  kind: 'behavior-change' | 'skills';
  /** What the developer sent back, as attention showed it. */
  detail: string;
  note: string | null;
}

/** The prompt that hands a failed check the developer sent back to the role that has to fix it. */
export function docsReturnText(r: DocsReturn, role: Role, t: { taskId: string; branch: string }, agentName: string): string {
  const note = r.note ? `\nThe developer's note: ${r.note}\n` : '';
  if (r.kind === 'behavior-change') {
    return (
      `The developer sent back changes on ${t.branch} that are not documentation or comments. A docs task changes nothing the code does.\n` +
      `${r.detail}\n${note}` +
      `\nSteps:\n` +
      `1. Revert those changes. If one is worth making, list it in your round as a proposal for a follow-up pair task.\n` +
      `2. Commit, then submit the new revision: callboard submit --task ${t.taskId} --revision <full sha>\n` +
      `The editor reviews it again.`
    );
  }
  const sign = role === 'author'
    ? `2. Revise if the skill changes anything, commit, and submit the new revision: callboard submit --task ${t.taskId} --revision <full sha>`
    : `2. Sign a new round with your verdict: git review-note --as ${agentName} --role reviewer --branch ${t.branch} --verdict converged|findings -F <file>`;
  return (
    `The developer sent back rounds of yours on ${t.branch} that miss a skill this task requires.\n` +
    `${r.detail}\n${note}` +
    `\nSteps:\n` +
    `1. Invoke each missing skill and apply it to the work it covers.\n` +
    `${sign}`
  );
}
