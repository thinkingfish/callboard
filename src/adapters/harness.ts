// How each harness is launched under a profile and how Callboard confirms,
// from evidence the harness itself produced, which session and profile it is.
import { createHash } from 'node:crypto';
import { closeSync, existsSync, openSync, readdirSync, readFileSync, readSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import type { LaunchCommand, Pace } from './types.ts';
import { TEST_CLOCK, testClock } from '../clock.ts';
import { briefingFilePrompt } from '../core/prompts.ts';
import { type CodexSkillServer, type Switches, claudeSwitchSettings, codexSwitchArgs } from '../core/switches.ts';
import { inside } from '../paths.ts';
import { copiesArgs } from '../copies.ts';
import { execFileSync } from '../spawn.ts';
import { TMUX_SERVER_ENV } from './tmux.ts';

export type HarnessName = 'claude' | 'codex' | 'fake' | 'agy';
/** The harnesses a template's roles run on. agy (the Antigravity CLI) serves only as a workspace's advisor (advisor.harness). */
export const HARNESSES: HarnessName[] = ['claude', 'codex', 'fake'];

/** Why a harness cannot run a template's role, or null when it can. */
export function roleHarnessProblem(h: string): string | null {
  if ((HARNESSES as string[]).includes(h)) return null;
  if (h === 'agy') return "agy serves only as a workspace's advisor (advisor.harness agy); a template's roles run on claude, codex, or fake";
  return `unknown harness ${h}`;
}

/**
 * agy's profile. agy always reads ~/.gemini, and its login is in the OS
 * keyring, so one user has one agy profile and one account: no workspace
 * binds another. CALLBOARD_AGY_PROFILE names another directory for the
 * tests' stand-in, which reads it; agy itself ignores the variable.
 */
export const AGY_PROFILE_ENV = 'CALLBOARD_AGY_PROFILE';
export function agyProfile(): string {
  return resolve(process.env[AGY_PROFILE_ENV] || join(homedir(), '.gemini'));
}

/**
 * Where agy's lane provides the directory that holds Callboard's hooks for
 * the session (.agents/hooks.json), which agy loads from each of its
 * workspaces (measured with 1.5.25; --settings refuses hooks). agy runs its
 * commands in the first of its workspaces as it sorts them, so the directory
 * sits at a path that sorts after any checkout: its working directory stays
 * the checkout it started in.
 */
export const AGY_HOOKS_AT = '/~callboard';

export interface LaunchSpec {
  launchId: number;
  participantId: string;
  taskId: string;
  harness: HarnessName;
  model: string;
  permissionMode: string;
  worktree: string;
  repoRoot: string;
  profile: string;
  /** Pre-assigned harness session id where the harness accepts one. */
  sessionId: string | null;
  briefing: string;
  /**
   * Where the briefing was written when it is too long for the command
   * line; null to pass it inline. With a file, the first prompt names it
   * instead of carrying the briefing.
   */
  briefingFile: string | null;
  callboardBin: string;
  callboardHome: string;
  /** The home's identity (homeId in src/db.ts), which a test run the session starts records; absent where nothing reads it. */
  homeId?: string | null;
  /** TMPDIR for the session, set explicitly so Callboard knows where its temp files go. */
  tmpDir: string;
  /**
   * The branch the task's change is measured against (its base), which the
   * session's callboard check, submit, and npm run check:quick read from
   * CALLBOARD_CHECK_BASE to size the check as the engine does.
   */
  checkBase?: string;
  /**
   * The session runs in its workspace's bubblewrap lane (src/lanes.ts). The
   * harnesses' own sandboxes are bubblewrap too, and a bwrap inside a lane
   * cannot make a namespace (measured on 2026-11-29: "No permissions to
   * create a new namespace"), so they are turned off and the lane is the
   * filesystem boundary; the approval prompts stay.
   */
  lane?: boolean;
  /**
   * Directories outside the worktree the session reads and writes without
   * asking: the advisor's case, where it also drafts its briefing. Codex
   * adds each with --add-dir; Claude Code gets Read and Edit rules for it
   * (not --add-dir, which asks the developer to trust the directory).
   */
  writableDirs?: string[];
  /**
   * Directories outside the worktree the session reads without asking, and
   * never writes: the writer's workspace's repositories. Claude Code gets Read
   * rules for them; Codex reads outside its workspace already.
   */
  readableDirs?: string[];
  /** Single files outside the worktree the session reads without asking, as the briefing file: the whole report of a scheduled run's last run. */
  readableFiles?: string[];
  /** The skills and plugins the task turns off for its sessions (src/core/switches.ts); none when absent. */
  switches?: Switches;
  /** Codex's skills servers, as askCodexSkillServers reported them, where a skill off is one a server serves. */
  codexServers?: CodexSkillServer[];
}

/** Environment variables that must never leak from the launching shell. */
const SCRUB = [
  'CLAUDE_CONFIG_DIR',
  'CODEX_HOME',
  'CLAUDECODE',
  'CLAUDE_CODE_ENTRYPOINT',
  'CLAUDE_CODE_SSE_PORT',
  'CODEX_THREAD_ID',
  'CODEX_SANDBOX',
  'CODEX_SANDBOX_NETWORK_DISABLED',
  'FAKE_PROFILE',
  'CALLBOARD_CHECK_BASE',
];

/** The fake harness's pace (see Pace): short, as its screen and input need no time to settle. */
export const FAKE_PACE: Pace = { settleMs: 100, pasteMs: 50 };

/** Claude Code's default profile, for the home directory in effect now. */
const defaultClaude = () => join(homedir(), '.claude');

export function profileEnvVar(h: HarnessName): string {
  return h === 'claude' ? 'CLAUDE_CONFIG_DIR' : h === 'codex' ? 'CODEX_HOME' : h === 'agy' ? AGY_PROFILE_ENV : 'FAKE_PROFILE';
}

/**
 * How the profile is selected. Claude Code's default profile must be selected
 * by leaving CLAUDE_CONFIG_DIR unset: when the variable is set, even to
 * ~/.claude, Claude reads ~/.claude/.claude.json instead of ~/.claude.json and
 * starts as a fresh install (observed with 2.1.332).
 */
export function profileSelection(h: HarnessName, profile: string): { env: Record<string, string>; describe: string } {
  const p = resolve(profile);
  if (h === 'claude' && p === defaultClaude()) {
    return { env: {}, describe: `${p} (Claude default: CLAUDE_CONFIG_DIR unset)` };
  }
  return { env: { [profileEnvVar(h)]: p }, describe: `${p} (${profileEnvVar(h)}=${p})` };
}

/** A path as Claude Code names its per-project directories: every character other than a letter or digit becomes '-'. */
export function pathSlug(path: string): string {
  return path.replace(/[^a-zA-Z0-9]/g, '-');
}

/**
 * Where the harness keeps temp files for one session, or null when it keeps
 * none per session. Claude Code uses $TMPDIR/claude-<uid>/<worktree slug>/<session id>
 * (observed with 2.1.332). Codex keeps its sessions under CODEX_HOME, which
 * holds the record of the session, not temp files, so it has none. The fake
 * harness mirrors Claude's layout under fake-<uid>, so tests can see close remove it.
 */
export function sessionTempDir(h: HarnessName, tmpDir: string, worktree: string, sessionId: string | null): string | null {
  if (!sessionId || h === 'codex' || h === 'agy') return null;
  const uid = process.getuid?.() ?? 0;
  return join(tmpDir, `${h === 'claude' ? 'claude' : 'fake'}-${uid}`, pathSlug(worktree), sessionId);
}

export function launchNonce(launchId: number): string {
  return `[callboard launch L${launchId}]`;
}

export function buildLaunch(spec: LaunchSpec): LaunchCommand {
  const sel = profileSelection(spec.harness, spec.profile);
  const env: Record<string, string> = {
    ...sel.env,
    CALLBOARD_HOME: spec.callboardHome,
    CALLBOARD_PARTICIPANT: spec.participantId,
    CALLBOARD_TASK: spec.taskId,
    CALLBOARD_LAUNCH: String(spec.launchId),
    ...(spec.homeId ? { CALLBOARD_HOME_ID: spec.homeId } : {}),
    ...(spec.checkBase ? { CALLBOARD_CHECK_BASE: spec.checkBase } : {}),
    PATH: `${resolve(spec.callboardBin, '..')}:${process.env['PATH'] ?? '/usr/bin:/bin'}`,
    TMPDIR: spec.tmpDir,
  };
  // A test's clock reaches the session's hooks; any other is scrubbed, so a
  // session never inherits one from the tmux server's environment.
  const clock = testClock();
  if (clock) env[TEST_CLOCK] = clock;
  // The tmux server named in Callboard's environment reaches the session's
  // own callboard commands (a test's server); otherwise they read the
  // setting from the home, so a stray variable is scrubbed too.
  const server = process.env[TMUX_SERVER_ENV];
  if (server !== undefined) env[TMUX_SERVER_ENV] = server;
  const unset = [...SCRUB, ...(clock ? [] : [TEST_CLOCK]), ...(server !== undefined ? [] : [TMUX_SERVER_ENV])];
  const hook = (h: string) => [spec.callboardBin, 'hook', h, '--launch', String(spec.launchId)];
  const spool = join(spec.callboardHome, 'spool');
  // Every harness gets the same first prompt: the briefing, or the file it is in.
  const briefing = `${launchNonce(spec.launchId)}\n${spec.briefingFile ? briefingFilePrompt(spec.briefingFile) : spec.briefing}`;

  if (spec.harness === 'claude') {
    // SessionEnd tells callboard close that /exit worked.
    const events = ['SessionStart', 'UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'PermissionRequest', 'Notification', 'Stop', 'SessionEnd'];
    const hooks: Record<string, unknown> = {};
    for (const e of events) {
      hooks[e] = [{ hooks: [{ type: 'command', command: hook('claude').map(shq).join(' ') }] }];
    }
    // No --add-dir for the spool: Claude asks the developer to trust an added
    // directory (2.1.332), and `callboard ask/submit` write the spool as a
    // subprocess, which Claude's file permissions do not govern.
    // The status line hands Callboard the account's rate limits and the
    // context window (src/agents.ts); callboard statusline then runs the
    // profile's own status line, so the screen shows what it showed before.
    const statusLine = { type: 'command', command: [spec.callboardBin, 'statusline', '--launch', String(spec.launchId)].map(shq).join(' ') };
    // A briefing file is outside the worktree, where Claude Code asks before
    // reading; this launch may read that one file, and any other it names, without asking.
    // (// starts an absolute path in a permission rule.)
    const allow = [
      ...[...(spec.briefingFile ? [spec.briefingFile] : []), ...(spec.readableFiles ?? [])].map((f) => `Read(/${resolve(f)})`),
      ...(spec.writableDirs ?? []).flatMap((d) => [`Read(/${resolve(d)}/**)`, `Edit(/${resolve(d)}/**)`]),
      ...(spec.readableDirs ?? []).map((d) => `Read(/${resolve(d)}/**)`),
    ];
    // The task's switches: each skill off and refused as a Skill call, each plugin off.
    const { deny, ...off } = spec.switches ? claudeSwitchSettings(spec.switches) : { deny: [] };
    const permissions = allow.length || deny.length ? { permissions: { ...(allow.length ? { allow } : {}), ...(deny.length ? { deny } : {}) } } : {};
    // In a lane, Claude Code's sandbox is off whatever the profile says: flag settings win over the profile's.
    const sandbox = spec.lane ? { sandbox: { enabled: false } } : {};
    const argv = ['claude', '--settings', JSON.stringify({ hooks, statusLine, ...permissions, ...sandbox, ...off })];
    if (spec.sessionId) argv.push('--session-id', spec.sessionId);
    if (spec.model) argv.push('--model', spec.model);
    if (spec.permissionMode) argv.push('--permission-mode', spec.permissionMode);
    argv.push(briefing);
    return { argv, env, unset, cwd: spec.worktree };
  }

  if (spec.harness === 'codex') {
    const argv = [
      'codex',
      // Trust is scoped to this launch; Codex otherwise stops at a trust
      // dialog for every new worktree of the repo.
      '-c', `projects={${JSON.stringify(spec.repoRoot)}={trust_level="trusted"}}`,
      '-c', `notify=${JSON.stringify(hook('codex'))}`,
      '--add-dir', spool,
      ...(spec.writableDirs ?? []).flatMap((d) => ['--add-dir', resolve(d)]),
      ...(spec.switches ? codexSwitchArgs(spec.switches, spec.codexServers ?? []) : []),
    ];
    if (spec.model) argv.push('-m', spec.model);
    if (spec.lane) argv.push(...codexInLane(spec.permissionMode));
    else if (spec.permissionMode) argv.push(...codexPermission(spec.permissionMode));
    argv.push(briefing);
    return { argv, env, unset, cwd: spec.worktree };
  }

  if (spec.harness === 'agy') return agyLaunch(spec, briefing, env, unset, hook('agy'));

  // Fake harness for tests: a scripted TUI stand-in. It draws each screen
  // whole and reads a paste and its Enter in order, so it needs none of the
  // real harnesses' settle and paste waits.
  const fake = resolve(import.meta.dirname, '..', '..', 'test', 'fake-agent.ts');
  const argv = ['node', '--disable-warning=ExperimentalWarning', ...copiesArgs(), fake, '--launch', String(spec.launchId)];
  if (spec.sessionId) argv.push('--session-id', spec.sessionId);
  argv.push(briefing);
  return { argv, env, unset, cwd: spec.worktree, pace: FAKE_PACE };
}

/**
 * agy's launch. agy runs only in a lane, with its permission checks off: its
 * own sandbox needs a user namespace, which AppArmor refuses here and which
 * cannot nest in a lane's, so the lane is its boundary, as it is for Claude
 * Code (its sandbox off) and Codex (danger-full-access) in one. Its file
 * tools then write outside its workspaces without asking (measured with
 * 1.5.25), so the advisor's case directories need no --add-dir, which would
 * also move its working directory (AGY_HOOKS_AT). Its hooks come from a
 * directory the lane provides; its login, from the keyring, which the lane
 * reaches through a D-Bus proxy (keyring).
 */
function agyLaunch(spec: LaunchSpec, briefing: string, env: Record<string, string>, unset: string[], hook: string[]): LaunchCommand {
  if (!spec.lane) throw new Error('agy runs only in a lane, with its permission checks off; it never starts outside one');
  const handler = [{ type: 'command', command: hook.map(shq).join(' '), timeout: 30 }];
  // The events Callboard reads: no PreToolUse hook, which denies every tool unless it answers with a decision (measured).
  const hooks = { callboard: { SessionStart: handler, PreInvocation: handler, PostToolUse: [{ matcher: '*', hooks: handler }], Stop: handler } };
  // No survey: it takes the place of the input box after a turn, and holds what Callboard would type until someone answers it (agySurvey).
  const settings = { trustedWorkspaces: [spec.worktree, AGY_HOOKS_AT], showFeedbackSurvey: false };
  const argv = ['agy', '--dangerously-skip-permissions', '--settings', JSON.stringify(settings), '--add-dir', AGY_HOOKS_AT];
  if (spec.model) argv.push('--model', spec.model);
  argv.push('-i', briefing);
  return {
    argv, env, unset, cwd: spec.worktree,
    provides: { at: AGY_HOOKS_AT, files: { '.agents/hooks.json': `${JSON.stringify(hooks, null, 2)}\n` } },
    keyring: true,
  };
}

/**
 * Codex's skills servers for a session, and the tools it already disables on
 * each, as Codex itself reads them: under the session's profile, from its
 * working directory, with the repository trusted as the launch trusts it, so
 * a trusted project's config.toml counts too. A server counts when Codex
 * reports it enabled and its name says skill, as the usage attribution
 * counts it (skillOfMcp). A
 * { problem } when Codex did not answer.
 */
export function askCodexSkillServers(profile: string, repoRoot: string, cwd: string): CodexSkillServer[] | { problem: string } {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const k of SCRUB) delete env[k];
  Object.assign(env, profileSelection('codex', profile).env);
  const codex = (args: string[]): unknown => JSON.parse(execFileSync('codex', ['-c', `projects={${JSON.stringify(repoRoot)}={trust_level="trusted"}}`, 'mcp', ...args, '--json'], {
    cwd: existsSync(cwd) ? cwd : repoRoot, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 15_000,
  }) as string);
  try {
    // A server Codex reports disabled serves no tools: nothing to turn off there.
    const names = (codex(['list']) as { name: string; enabled?: boolean }[]).filter((x) => x.enabled !== false).map((x) => x.name).filter((n) => /skill/i.test(n));
    return names.map((name) => ({ name, disabled: (codex(['get', name]) as { disabled_tools?: string[] | null }).disabled_tools ?? [] }));
  } catch (e) {
    const err = e as { stderr?: string; message: string };
    return { problem: (err.stderr?.trim() || err.message).split('\n')[0]! };
  }
}

function codexPermission(mode: string): string[] {
  // Accept either a sandbox name or "sandbox/approval", e.g. workspace-write/on-request.
  const [sandbox, approval] = mode.split('/');
  const out: string[] = [];
  if (sandbox) out.push('-s', sandbox);
  if (approval) out.push('-a', approval);
  return out;
}

/**
 * Codex in a lane: no sandbox of its own (its Linux sandbox is bubblewrap,
 * which cannot nest), and the approval policy the plan names, if any; with
 * none named, the profile's own applies.
 */
function codexInLane(mode: string): string[] {
  const approval = mode.split('/')[1];
  return ['-s', 'danger-full-access', ...(approval ? ['-a', approval] : [])];
}

function shq(s: string): string {
  return /^[\w@%+=:,./-]+$/.test(s) ? s : `'${s.replaceAll("'", `'\\''`)}'`;
}

export interface HookEvidence {
  event: string;
  sessionId: string | null;
  transcriptPath: string | null;
  nonces: string[];
}

/**
 * Startup confirmation from the harness's own evidence. Returns the harness
 * session id and a description of how the profile was confirmed, or null.
 */
export function confirmStartup(
  harness: HarnessName,
  profile: string,
  launchId: number,
  expectedSession: string | null,
  events: HookEvidence[],
): { sessionId: string; how: string } | { mismatch: string } | null {
  const p = resolve(profile);
  if (harness === 'claude' || harness === 'fake' || harness === 'agy') {
    const start = events.find((e) => e.event === 'SessionStart' && e.sessionId);
    if (!start) return null;
    if (expectedSession && start.sessionId !== expectedSession) {
      return { mismatch: `harness reported session ${start.sessionId}, expected ${expectedSession}` };
    }
    if (!start.transcriptPath || !start.transcriptPath.startsWith(p + '/')) {
      return { mismatch: `harness transcript ${start.transcriptPath ?? '(none)'} is not under profile ${p}` };
    }
    return { sessionId: start.sessionId!, how: `harness wrote transcript ${start.transcriptPath}` };
  }
  // Codex: the briefing turn completes with our launch nonce; the rollout
  // for that thread must live under CODEX_HOME.
  // Codex 0.164 also reports a hidden title-generation thread whose input
  // repeats the briefing but which has no rollout, so a candidate counts only
  // once its rollout exists under CODEX_HOME. Until then, keep waiting.
  // A subagent the session spawned can report the nonce too (spawned with
  // the session's history, or told it): its rollout says it is a subagent,
  // and it is never the session. A rollout is read only inside the profile,
  // as the filesystem resolves it, and one that cannot yet say what it is
  // holds the confirmation until it can.
  const nonce = launchNonce(launchId);
  const candidates = [...new Set(events.filter((e) => e.event === 'agent-turn-complete' && e.sessionId && e.nonces.includes(nonce)).map((e) => e.sessionId!))];
  const found: { id: string; rollout: string }[] = [];
  for (const id of candidates) {
    const rollout = findCodexRollout(p, id);
    if (!rollout || !inside(rollout, p)) continue;
    const source = rolloutSource(rollout);
    if (source === 'unknown') return null;
    if (source === 'session') found.push({ id, rollout });
  }
  if (found.length > 1) return { mismatch: `launch reported ${found.length} threads with rollouts: ${found.map((x) => x.id).join(', ')}` };
  if (found.length === 0) return null;
  return { sessionId: found[0]!.id, how: `harness wrote rollout ${found[0]!.rollout}` };
}

/** Where agy keeps a conversation's transcript under its profile, one JSON line per step. */
export function agyTranscript(profile: string, conversation: string): string {
  return join(resolve(profile), 'antigravity-cli', 'brain', conversation, '.system_generated', 'logs', 'transcript_full.jsonl');
}

/**
 * The agy conversation whose first prompt carries a launch's nonce, or null.
 * Its first line is that prompt. Only transcripts written since the time
 * given (ms) count, the latest first: another Callboard home may have used
 * the launch's number before, under the same profile.
 */
export function findAgyTranscript(profile: string, launchId: number, since: number): { conversation: string; path: string } | null {
  const brain = join(resolve(profile), 'antigravity-cli', 'brain');
  if (!existsSync(brain)) return null;
  const nonce = launchNonce(launchId);
  const found: { conversation: string; path: string; at: number }[] = [];
  for (const conversation of readdirSync(brain)) {
    const path = agyTranscript(profile, conversation);
    try {
      const at = statSync(path).mtimeMs;
      if (at < since || !inside(path, resolve(profile))) continue;
      const first = agyTurns(readFileSync(path, 'utf8').split('\n', 1)[0]!)[0];
      if (first?.nonces.includes(nonce)) found.push({ conversation, path, at });
    } catch {
      continue; // no transcript there, or it went
    }
  }
  const last = found.sort((a, b) => b.at - a.at)[0];
  return last ? { conversation: last.conversation, path: last.path } : null;
}

/** A prompt a session took, or the end of its turn, as agy's transcript has it. */
export interface AgyTurn extends Judgement {
  step: number;
  event: 'UserPromptSubmit' | 'Stop';
}

/**
 * The prompts and turn ends in an agy transcript (1.6.4), under the names
 * agy's hooks give them: a USER_INPUT step is a prompt, which agy wraps in
 * <USER_REQUEST>; a SYSTEM_MESSAGE step (a background command ended) starts
 * a turn of agy's own; and a model's reply that calls no tool ends the turn.
 * A last line still being written is left for the next read.
 */
export function agyTurns(text: string): AgyTurn[] {
  const out: AgyTurn[] = [];
  for (const line of text.split('\n')) {
    let x: { step_index?: unknown; type?: unknown; status?: unknown; content?: unknown; tool_calls?: unknown[] } | null;
    try {
      x = JSON.parse(line) as typeof x;
    } catch {
      continue;
    }
    if (!x || typeof x.step_index !== 'number') continue;
    const none = { nonces: [], typed: false, internal: false };
    if (x.type === 'USER_INPUT') {
      const content = String(x.content ?? '');
      out.push({ step: x.step_index, event: 'UserPromptSubmit', ...judgePrompts([/<USER_REQUEST>\n?([\s\S]*?)\n?<\/USER_REQUEST>/.exec(content)?.[1] ?? content]) });
    } else if (x.type === 'SYSTEM_MESSAGE') {
      out.push({ step: x.step_index, event: 'UserPromptSubmit', ...none, internal: true });
    } else if (x.type === 'PLANNER_RESPONSE' && x.status === 'DONE' && !x.tool_calls?.length) {
      out.push({ step: x.step_index, event: 'Stop', ...none });
    }
  }
  return out;
}

/** The error on agy's screen that says it could not start its first turn (seen with 1.5.25 when it had fetched no models), or null. agy stays open, with an empty input box. */
export function agyStartupError(screen: string): string | null {
  return /^\s*⚠\ufe0f?\s+(failed to construct executor: .*\S)\s*$/m.exec(screen)?.[1] ?? null;
}

/**
 * What a Codex rollout says it is, from its first line, session_meta:
 * a subagent's when its source names one (Codex 0.172: {"subagent":
 * {"thread_spawn": {"parent_thread_id": …}}}, or {"subagent": {"other":
 * "guardian"}}), a session's own otherwise. Unknown when that line cannot
 * be read whole (not written yet, missing, longer than 16 MiB) or is not
 * session_meta: a caller deciding which thread is the session waits.
 */
export type RolloutSource = 'session' | 'subagent' | 'unknown';

export function rolloutSource(path: string): RolloutSource {
  let fd: number;
  try {
    fd = openSync(path, 'r');
  } catch {
    return 'unknown';
  }
  try {
    const chunks: Buffer[] = [];
    const chunk = Buffer.alloc(1 << 20);
    let pos = 0;
    let line: string | null = null;
    while (pos < 16 << 20) {
      const n = readSync(fd, chunk, 0, chunk.length, pos);
      if (n <= 0) break;
      pos += n;
      const part = Buffer.from(chunk.subarray(0, n));
      const nl = part.indexOf(0x0a);
      if (nl >= 0) {
        chunks.push(part.subarray(0, nl));
        line = Buffer.concat(chunks).toString('utf8');
        break;
      }
      chunks.push(part);
    }
    if (line === null) return 'unknown';
    const d = JSON.parse(line) as { type?: unknown; payload?: { source?: unknown } };
    if (d.type !== 'session_meta') return 'unknown';
    const src = d.payload?.source;
    return src && typeof src === 'object' && 'subagent' in src ? 'subagent' : 'session';
  } catch {
    return 'unknown';
  } finally {
    closeSync(fd);
  }
}

export function findCodexRollout(codexHome: string, threadId: string): string | null {
  const root = join(codexHome, 'sessions');
  if (!existsSync(root)) return null;
  // sessions/YYYY/MM/DD/rollout-<ts>-<thread>.jsonl; newest days first.
  const walk = (dir: string, depth: number): string | null => {
    let names: string[];
    try {
      names = readdirSync(dir).sort().reverse();
    } catch {
      return null;
    }
    for (const n of names) {
      const full = join(dir, n);
      if (depth < 3) {
        if (statSync(full).isDirectory()) {
          const hit = walk(full, depth + 1);
          if (hit) return hit;
        }
      } else if (n.endsWith(`${threadId}.jsonl`)) {
        return full;
      }
    }
    return null;
  };
  return walk(root, 0);
}

/**
 * Prompt nonces found in a hook payload, without storing the prompt text.
 * `[callboard shadow relay]` marks a Callboard prompt the developer pasted
 * by hand (callboard relay show), so a relay is not a typed prompt.
 * `[callboard say M<n>]` marks a message a delegate typed with callboard
 * say, which is the delegate's, not the developer's.
 */
export function extractNonces(text: string): string[] {
  return [...text.matchAll(/\[callboard (?:launch L\d+|handoff H\d+|shadow relay|say M\d+)\]/g)].map((m) => m[0]);
}

/**
 * Prompts a harness submits by itself. They fire the same prompt hook as a
 * prompt someone typed, so the typed-prompt hold must tell them apart. Each
 * is one block from its opening tag to its closing tag. Add a form only with
 * evidence that the harness raises a prompt hook for it.
 */
const HARNESS_INTERNAL_PROMPTS: { open: RegExp; close: string }[] = [
  // Claude Code 2.1.332: a background command or agent finished. Seen live in
  // callboard.9, fed to the model mid-turn and reported as UserPromptSubmit.
  { open: /^<task-notification>/, close: '</task-notification>' },
  // Claude Code 2.1.332: a background subagent's report handed back to the
  // session. A probe session with a UserPromptSubmit hook logged it.
  { open: /^<agent-message from="[^"\n]*">/, close: '</agent-message>' },
];

/**
 * True when a prompt is only harness-internal messages: one or more of the
 * blocks above, separated by nothing but whitespace. Any other text, before,
 * between, or after them, makes it a prompt someone may have typed.
 */
export function isHarnessInternal(prompt: string): boolean {
  let rest = prompt.trimStart();
  if (rest === '') return false;
  while (rest !== '') {
    const form = HARNESS_INTERNAL_PROMPTS.find((f) => f.open.test(rest));
    if (!form) return false;
    const end = rest.indexOf(form.close);
    if (end < 0) return false;
    rest = rest.slice(end + form.close.length).trimStart();
  }
  return true;
}

/** What Callboard keeps from one prompt: its nonces, and whether it was typed or the harness's own. */
export interface Judgement {
  nonces: string[];
  typed: boolean;
  internal: boolean;
}

/**
 * One prompt judged: the nonces it carries unless it is harness-internal (a
 * background command's summary can quote one), whether it is neither
 * Callboard's nor the harness's own (typed), and whether it is
 * harness-internal. No text is kept. A block from another session is text
 * whatever it quotes: typed, until the harness's record says otherwise.
 */
function judgeOne(prompt: string): Judgement {
  if (peerHash(prompt)) return { nonces: [], typed: true, internal: false };
  const internal = isHarnessInternal(prompt);
  const nonces = internal ? [] : extractNonces(prompt);
  return { nonces, typed: prompt.trim() !== '' && !internal && nonces.length === 0, internal };
}

/** Several prompts' judgements as one: every nonce, in order, and whether any was typed or internal. */
export function combineJudgements(js: Judgement[]): Judgement {
  return { nonces: js.flatMap((j) => j.nonces), typed: js.some((j) => j.typed), internal: js.some((j) => j.internal) };
}

/**
 * What Callboard keeps from a hook's prompts, judged one prompt at a time (a
 * Codex turn can carry several), without keeping any text.
 */
export function judgePrompts(prompts: string[]): Judgement {
  return combineJudgements(prompts.map(judgeOne));
}

/**
 * One of a Codex thread's input messages, judged, with a hash that stands
 * for the thread's messages up to and including it.
 */
export interface ThreadMessage extends Judgement {
  chain: string;
}

/**
 * Codex's notify reports, at each turn's end, every user message of the
 * thread so far, not only the turn's (observed with Codex 0.172: each
 * turn's nonces repeat every earlier turn's; see
 * docs/journal/2026-12-01-codex-typed-repeat.md). Each message is judged on
 * its own, and carries a hash chained over the messages before it, so
 * ingest can tell which messages it has judged already and whether the
 * thread it judged is still the one reported. The chain is a hash, never
 * the text: chain[i] = sha256(chain[i-1], message i), cut to 16 hex digits.
 */
export function judgeThread(messages: string[]): ThreadMessage[] {
  let chain = '';
  return messages.map((m) => {
    chain = chained(chain, m);
    return { ...judgeOne(m), chain };
  });
}

/** The chain hash of a message after those that chain stands for. */
function chained(chain: string, message: string): string {
  return createHash('sha256').update(chain).update('\0').update(message).digest('hex').slice(0, 16);
}

/**
 * When a Codex session took each message its notify reported, by the
 * timestamps of its rollout's user messages (response_item lines). The
 * notify comes only when the turn ends, which can be long after. A message
 * is found by its chain hash, so no text is needed to name it, and the user
 * messages Codex adds itself (the project's instructions) match none. The
 * search runs back from the latest line up to `at`, the report's time: the
 * last message reported is the last one taken, while an earlier one with the
 * same text may be gone from a thread Codex compacted. Null for a message
 * the rollout does not show. Checked with Codex 0.172, 0.173,
 * and 0.177.4.
 */
export function takenAt(rollout: string, messages: ThreadMessage[], at: number): (string | null)[] {
  const taken: { at: string; text: string }[] = [];
  for (const l of logLines(rollout, '"role":"user"')) {
    const d = l as { type?: unknown; timestamp?: unknown; payload?: { type?: unknown; role?: unknown; content?: unknown } };
    if (d.type !== 'response_item' || d.payload?.type !== 'message' || d.payload.role !== 'user' || !Array.isArray(d.payload.content) || typeof d.timestamp !== 'string' || !(Date.parse(d.timestamp) <= at)) continue;
    const text = (d.payload.content as { type?: unknown; text?: unknown }[]).filter((x) => x.type === 'input_text').map((x) => String(x.text)).join('\n');
    taken.push({ at: d.timestamp, text });
  }
  const out: (string | null)[] = messages.map(() => null);
  let end = messages.length;
  for (const t of taken.reverse()) {
    // Past a message the rollout shows otherwise than notify reported it, the ones before it still match.
    const i = messages.findLastIndex((m, k) => k < end && chained(messages[k - 1]?.chain ?? '', t.text) === m.chain);
    if (i < 0) continue;
    out[i] = t.at;
    end = i;
  }
  return out;
}

/**
 * What a line of a Codex session's rollout says of its turn: when it ended,
 * null for one that began or ended on an error (kept as turn-failed), and
 * undefined for a line that says nothing of it.
 */
export function codexTurnEnd(line: string): string | null | undefined {
  if (!/"type":"(task_started|task_complete|turn_aborted)"/.test(line)) return undefined;
  let d: { type?: unknown; timestamp?: unknown; payload?: { type?: unknown; error?: unknown } };
  try {
    d = JSON.parse(line) as typeof d;
  } catch {
    return undefined;
  }
  const what = d.type === 'event_msg' ? d.payload?.type : undefined;
  if (what === 'task_started') return null;
  if (what !== 'task_complete' && what !== 'turn_aborted') return undefined;
  return !d.payload!.error && typeof d.timestamp === 'string' ? d.timestamp : null;
}

/**
 * A Codex session's rollout as it stands, in one read: when its last turn
 * ended (codexTurnEnd), and its user messages as the notify reports them
 * (input-messages): its UserMessage items, which leave out what Codex adds
 * itself. Checked with Codex 0.179.0: their chain is the one of the notify's.
 * Null when it cannot be read, which says nothing of who typed.
 */
export function codexThread(rollout: string, thread: string): { ended: string | null; said: { at: string; text: string }[] } | null {
  let text: string;
  try {
    text = readFileSync(rollout, 'utf8');
  } catch {
    return null;
  }
  let ended: string | null = null;
  const said: { at: string; text: string }[] = [];
  for (const line of text.split('\n')) {
    const end = codexTurnEnd(line);
    if (end !== undefined) ended = end;
    if (!line.includes('"UserMessage"')) continue;
    let d: { timestamp?: unknown; payload?: { type?: unknown; thread_id?: unknown; item?: { type?: unknown; content?: unknown } } };
    try {
      d = JSON.parse(line) as typeof d;
    } catch {
      continue; // still being written
    }
    const item = d.payload?.item;
    if (d.payload?.type !== 'item_completed' || d.payload.thread_id !== thread || item?.type !== 'UserMessage' || !Array.isArray(item.content) || typeof d.timestamp !== 'string') continue;
    said.push({ at: d.timestamp, text: (item.content as { text?: unknown }[]).map((x) => (typeof x.text === 'string' ? x.text : '')).join('') });
  }
  return { ended, said };
}

/** The parsed lines of a transcript or rollout that contain `having`; none when it cannot be read. */
function* logLines(path: string, having: string): Generator<unknown> {
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch {
    return;
  }
  for (const line of text.split('\n')) {
    if (!line.includes(having)) continue;
    try {
      yield JSON.parse(line);
    } catch {
      /* a line still being written */
    }
  }
}

/** How long after a prompt left Claude Code's queue its prompt hook may run (observed: under 2 s). */
const LEFT_QUEUE_MS = 10_000;

/**
 * When the text of a prompt Claude Code reports now was typed, if it waited
 * in the session's queue: Claude Code queues what is typed while a turn
 * runs, and runs the prompt hook only when the session takes it. The
 * transcript's queue-operation lines say when each text was queued, and when
 * one left the queue (dequeue as a turn ends, just before the hook; remove
 * in mid-turn, just after it). Several queued texts can be taken as one
 * prompt, a line break between them: each typed one's time, in order. Empty
 * for a prompt that did not wait. A text that just left the queue may have
 * been reported already: ingest takes each time once. Checked with Claude Code 2.1.332 to
 * 2.1.351.
 */
export function queuedAt(transcript: string, prompt: string, at: number): string[] {
  const queue: { at: string; text: string; left: number | null }[] = [];
  for (const l of logLines(transcript, '"queue-operation"')) {
    const d = l as { type?: unknown; operation?: unknown; timestamp?: unknown; content?: unknown };
    if (d.type !== 'queue-operation' || typeof d.timestamp !== 'string') continue;
    if (d.operation === 'enqueue') {
      if (typeof d.content === 'string') queue.push({ at: d.timestamp, text: d.content.trim(), left: null });
      continue;
    }
    const left = Date.parse(d.timestamp);
    // An operation not known here may have emptied the queue: a text taken for waiting would date a later prompt like it.
    if (d.operation !== 'dequeue' && d.operation !== 'remove') for (const e of queue) e.left ??= left;
    const x = queue.find((e) => e.left === null && (typeof d.content !== 'string' || e.text === d.content.trim()));
    if (x) x.left = left;
  }
  const waiting = queue.filter((e) => e.left === null || e.left >= at - LEFT_QUEUE_MS);
  for (let from = 0; from < waiting.length; from++) {
    const times: string[] = [];
    let rest = prompt.trim();
    for (const e of waiting.slice(from)) {
      if (rest !== e.text && !rest.startsWith(`${e.text}\n`)) break;
      if (judgeOne(e.text).typed) times.push(e.at);
      rest = rest.slice(e.text.length).trimStart();
      if (rest === '') return times;
    }
  }
  return [];
}

/** A prompt that is nothing but one message from another Claude session, as Claude Code wraps it: it runs the prompt hook once for each. */
const PEER_BLOCK = /^<cross-session-message(?: [a-z-]+="[^"<>\n\r]*")*>\n[\s\S]*\n<\/cross-session-message>$/;

/**
 * A hash of a prompt that looks like a message from another Claude session,
 * or null for any other. It proves nothing by itself, as anyone can type the
 * wrapper: peerRecords finds the harness's own word for it.
 */
export function peerHash(prompt: string): string | null {
  const text = prompt.trim();
  return PEER_BLOCK.test(text) ? createHash('sha256').update(text).digest('hex') : null;
}

/**
 * Whether a transcript holds a Callboard marker that no other session's
 * message brought: a record of such a message counts for nothing, since it
 * keeps the message outside its block too (origin.body), and neither does
 * what stands in a block elsewhere, as in the queue's lines.
 */
export function carriesMarker(transcript: string, marker: string): boolean {
  return transcript.split('\n').some((line) => {
    if (!line.replace(/<cross-session-message.*<\/cross-session-message>/g, '').includes(marker)) return false;
    try {
      const d = JSON.parse(line) as { origin?: { kind?: unknown } | null; attachment?: { origin?: { kind?: unknown } | null } | null } | null;
      return d?.origin?.kind !== 'peer' && d?.attachment?.origin?.kind !== 'peer';
    } catch {
      return !line.startsWith('{'); // A record still being written does not say yet whose it is: the next pass reads it whole.
    }
  });
}

/** Claude Code's record of a prompt that is one cross-session block: the message's ID, or null when a person sent it, and the sender's name. */
export interface PeerRecord {
  id: string | null;
  name: string;
}

/** How far a prompt's own record, or its leaving the queue, may be from its hook (observed: 9 ms before, and 12 to 34 ms after). */
const PEER_NEAR_MS = 10_000;

/**
 * The records in a Claude Code transcript of a block with this hash that the
 * session took when a prompt hook ran at `at`, by their origin, which only
 * Claude Code writes: "peer" for a message from another session, "human" for
 * a prompt someone typed or pasted, the same text included; anything else
 * counts as a person's. An idle session writes a user message with a line of
 * Claude Code's around the block, just before the hook runs. One taken in
 * mid-turn is an attachment dated when it was queued, which can be long
 * before: the queue's remove line, just after the hook, says when it was
 * taken, and without that line it is no record of this prompt. Checked with
 * 2.1.358.
 */
export function peerRecords(transcript: string, hash: string, at: number): PeerRecord[] {
  const near = (time: number) => Math.abs(time - at) <= PEER_NEAR_MS;
  const queue: { at: string; text: string; left: number | null }[] = [];
  const out: PeerRecord[] = [];
  for (const l of logLines(transcript, '<cross-session-message')) {
    const d = l as { type?: unknown; operation?: unknown; content?: unknown; timestamp?: unknown; origin?: unknown; message?: { content?: unknown }; attachment?: { type?: unknown; prompt?: unknown; origin?: unknown } };
    if (typeof d.timestamp !== 'string') continue;
    if (d.type === 'queue-operation') {
      if (typeof d.content !== 'string') continue;
      if (d.operation === 'enqueue') queue.push({ at: d.timestamp, text: d.content, left: null });
      else if (d.operation === 'remove') {
        const x = queue.find((e) => e.left === null && e.text === d.content);
        if (x) x.left = Date.parse(d.timestamp);
      }
      continue;
    }
    const queued = d.type === 'attachment' && d.attachment?.type === 'queued_command';
    const text = queued ? d.attachment!.prompt : d.type === 'user' ? d.message?.content : undefined;
    if (typeof text !== 'string') continue;
    const from = text.indexOf('<cross-session-message');
    const close = '</cross-session-message>';
    const to = text.lastIndexOf(close);
    if (from < 0 || to < from || peerHash(text.slice(from, to + close.length)) !== hash) continue;
    const taken = queued ? queue.find((e) => e.at === d.timestamp && e.text === text)?.left ?? null : Date.parse(d.timestamp);
    const origin = (queued ? d.attachment!.origin : d.origin) as { kind?: unknown; msg_id?: unknown; name?: unknown } | undefined;
    if (origin?.kind !== 'peer') {
      // A person's that says not when it was taken still leaves doubt from when it was queued.
      if (near(taken ?? Date.parse(d.timestamp))) out.push({ id: null, name: '' });
    } else if (typeof origin.msg_id === 'string' && taken !== null && near(taken)) {
      out.push({ id: origin.msg_id, name: typeof origin.name === 'string' ? origin.name : '' });
    }
  }
  return out;
}

/** How far into a Codex thread Callboard has judged: the messages judged, and the chain hash of the last. */
export interface ThreadCursor {
  judged: number;
  head: string;
}

/**
 * Where a thread's unjudged messages start. Past the cursor when the
 * reported thread still begins with the messages already judged; from the
 * start, once more, when it is shorter or its messages differ (a resumed or
 * compacted thread), since missing a typed message would let a handoff land
 * in the developer's conversation.
 */
export function unjudgedFrom(cursor: ThreadCursor | undefined, chain: string[]): { from: number; rejudged: boolean } {
  if (!cursor || cursor.judged === 0) return { from: 0, rejudged: false };
  if (chain.length >= cursor.judged && chain[cursor.judged - 1] === cursor.head) return { from: cursor.judged, rejudged: false };
  return { from: 0, rejudged: true };
}

/**
 * Claude Code's confirmation on /exit while background work runs (observed
 * with 2.1.332, a background shell running; the text is in its bundle):
 *
 *   Background work is running
 *   The following will stop when you exit:
 *   shell · Wait for the check to finish
 *   ❯ 1. Exit and stop tasks
 *     2. Move to background and exit
 *     3. Stay
 *   Enter to confirm · Esc to cancel
 *
 * "Move to background and exit" is shown only when the session can move.
 * The dialog sits at the bottom of the screen, with nothing below it.
 */
const EXIT_CONFIRM = {
  title: 'Background work is running',
  subtitle: 'The following will stop when you exit:',
  options: [['Exit and stop tasks', 'Move to background and exit', 'Stay'], ['Exit and stop tasks', 'Stay']],
  footer: 'Enter to confirm · Esc to cancel',
};

/**
 * The key that picks "Exit and stop tasks". It is always option 1, and a
 * digit picks its option at once (observed with 2.1.332). Enter would pick
 * the focused option, and Claude Code focuses "Stay" instead when the
 * dialog shows an error, so Enter is not used.
 */
export const EXIT_CONFIRM_KEY = '1';

/**
 * The work Claude Code says /exit will stop, when the screen ends with its
 * exit confirmation exactly as above, with "Exit and stop tasks" focused.
 * Null for any other screen, including that dialog in any other shape:
 * the close answers only this one.
 */
export function exitConfirmation(screen: string): { stopping: string[] } | null {
  const lines = screen.split('\n').map((l) => l.replace(/\s+/g, ' ').trim()).filter((l) => l !== '');
  if (lines.pop() !== EXIT_CONFIRM.footer) return null;
  const options: { focused: boolean; n: number; label: string }[] = [];
  for (;;) {
    const m = /^(❯ )?(\d)\. (.+)$/.exec(lines.at(-1) ?? '');
    if (!m) break;
    options.unshift({ focused: !!m[1], n: Number(m[2]), label: m[3]! });
    lines.pop();
  }
  const labels = options.map((o) => o.label).join('\n');
  if (!EXIT_CONFIRM.options.some((want) => want.join('\n') === labels)) return null;
  if (options.some((o, i) => o.n !== i + 1 || o.focused !== (i === 0))) return null;
  const sub = lines.lastIndexOf(EXIT_CONFIRM.subtitle);
  if (sub < 1 || lines[sub - 1] !== EXIT_CONFIRM.title) return null;
  const stopping = lines.slice(sub + 1);
  return stopping.length ? { stopping } : null;
}
