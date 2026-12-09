// The skills and plugins a task turns off for its own sessions (task add
// --skills-off/--plugins-off, task skills-off/plugins-off), so a skill's
// effect can be measured with it on and off. Only switching off: nothing
// here widens what a session may do. What each harness takes was checked
// in docs/agent-harnesses.md (section 8).
import { skillOfMcp } from './docs.ts';

export interface Switches {
  /** Skills off, named as the harness lists them: a plugin's as plugin:skill. */
  skills: string[];
  /** Claude Code plugins off, as plugin@marketplace. */
  plugins: string[];
}

export const NO_SWITCHES: Switches = { skills: [], plugins: [] };

const SKILL = /^[A-Za-z0-9_][A-Za-z0-9_.-]*(?::[A-Za-z0-9_][A-Za-z0-9_.-]*)?$/;
const PLUGIN = /^[A-Za-z0-9_][A-Za-z0-9_.-]*@[A-Za-z0-9_][A-Za-z0-9_.-]*$/;

/** Why a name cannot be a skill's, or null. */
export function skillNameProblem(name: string): string | null {
  return SKILL.test(name) ? null : `"${name}" is not a skill's name: give it as the session lists it, such as systematic-debugging, or superpowers:systematic-debugging for a plugin's skill`;
}

/** Why a key cannot be a plugin's, or null. */
export function pluginKeyProblem(key: string): string | null {
  return PLUGIN.test(key) ? null : `"${key}" is not a plugin: give it as name@marketplace, as claude plugin list shows it, such as superpowers@superpowers-marketplace`;
}

/** A task's switches from its row; a column never set reads as none. */
export function parseSwitches(row: { skills_off: string | null; plugins_off: string | null }): Switches {
  const list = (s: string | null): string[] => (s ? (JSON.parse(s) as string[]) : []);
  return { skills: list(row.skills_off), plugins: list(row.plugins_off) };
}

/**
 * What Claude Code's flag settings add for the switches. A skill is set off
 * in skillOverrides, which hides it from the session and from /; Claude Code
 * 2.1.337 applies that to its own and a project's or the user's skills, but
 * not to a marketplace plugin's, so each skill is also denied as a Skill
 * call, which refuses it whoever made it. A plugin is false in
 * enabledPlugins: its skills, hooks, and commands are gone. Flag settings
 * win over the profile's and the project's.
 */
export function claudeSwitchSettings(s: Switches): { skillOverrides?: Record<string, 'off'>; deny: string[]; enabledPlugins?: Record<string, false> } {
  return {
    ...(s.skills.length ? { skillOverrides: Object.fromEntries(s.skills.map((k) => [k, 'off' as const])) } : {}),
    // A skill a skills server serves as a tool (mcp__skills-mcp__technical-prose) is denied as that tool on any
    // server, which takes it out of the session's tools (2.1.337).
    deny: s.skills.flatMap((k) => [`Skill(${k})`, ...(serverTool(k) ? [`mcp__*__${k}`] : [])]),
    ...(s.plugins.length ? { enabledPlugins: Object.fromEntries(s.plugins.map((k) => [k, false as const])) } : {}),
  };
}

/** Whether a skill's name is one a skills server serves it as (kebab-case, as Callboard attributes a server's tool: skillOfMcp). */
function serverTool(skill: string): boolean {
  return skillOfMcp('skill', skill) !== null;
}

/** A Codex skills server, and the tools Codex already disables on it for the session, as Codex reports them across its config layers. */
export interface CodexSkillServer {
  name: string;
  disabled: string[];
}

/** Whether a Codex launch must ask Codex for its skills servers: a skill off is one a server would serve. */
export function needsCodexServers(s: Switches): boolean {
  return s.skills.some(serverTool);
}

/** Whether Codex's -c can name an MCP server: a TOML bare key (a quoted one fails to load, codex-cli 0.173.0). */
function bareKey(name: string): boolean {
  return /^[A-Za-z0-9_-]+$/.test(name);
}

/**
 * Why a Codex session cannot start with the skills off on its skills
 * servers, or null: a skills server whose name -c cannot name, or no
 * answer from Codex. Either would leave a skill reported off callable.
 */
export function codexServersProblem(s: Switches, servers: CodexSkillServer[] | { problem: string }): string | null {
  const tools = s.skills.filter(serverTool);
  if (!tools.length) return null;
  if ('problem' in servers) return `Callboard could not ask Codex which MCP servers serve skills, so ${tools.join(', ')} could stay on: ${servers.problem}`;
  const odd = servers.filter((v) => !bareKey(v.name));
  if (!odd.length) return null;
  return `Codex serves skills from MCP server ${odd.map((v) => v.name).join(', ')}, whose name a -c flag cannot name, so ${tools.join(', ')} would stay on there. Rename the server in its config.toml to letters, digits, - and _ only`;
}

/**
 * Codex's flags for the switches: each skill disabled by name in
 * skills.config, and, for a name a skills server serves as a tool, in each
 * skills server's disabled_tools (codex-cli 0.173.0). A -c list replaces
 * the list every config layer gave, so the tools Codex reported disabled
 * are kept.
 */
export function codexSwitchArgs(s: Switches, servers: CodexSkillServer[]): string[] {
  if (!s.skills.length) return [];
  const tools = s.skills.filter(serverTool);
  return [
    '-c', `skills.config=[${s.skills.map((k) => `{name=${JSON.stringify(k)},enabled=false}`).join(',')}]`,
    ...(tools.length ? servers.flatMap((v) => ['-c', `mcp_servers.${v.name}.disabled_tools=${JSON.stringify([...new Set([...v.disabled, ...tools])])}`]) : []),
  ];
}

/** Why a harness's session cannot run with the switches, or null: Codex has no per-session switch for a plugin, and agy none at all. */
export function harnessSwitchProblem(h: string, s: Switches): string | null {
  // agy (an advisor's harness) has no way to turn a skill or plugin off for one session.
  if (h === 'agy' && (s.skills.length || s.plugins.length)) return `agy cannot turn a skill or plugin off for one session, so it would run with ${[...s.skills, ...s.plugins].join(', ')} on`;
  if (h !== 'codex' || !s.plugins.length) return null;
  return `Codex cannot turn a plugin off for one session, so it would run with ${s.plugins.join(', ')} on`;
}

/** The switches as one line ("skills a, b; plugins p@m"), or null for none. */
export function switchesText(s: Switches): string | null {
  const parts = [s.skills.length ? `skills ${s.skills.join(', ')}` : '', s.plugins.length ? `plugins ${s.plugins.join(', ')}` : ''].filter(Boolean);
  return parts.length ? parts.join('; ') : null;
}
