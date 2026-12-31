// The agents view's data (src/agents.ts) and background work (src/background.ts),
// from fixture transcripts, rollouts, status line input, and a fake /proc.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, copyFileSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  agentsText, agentsView, assumedWindow, claudeLine, codexLine, collectUsage, filterRows, newUsage, profileDefaults, readAppended, statusRecord, statuslineCommand,
  profileName, tokens, type CallRecord, type OnCall, type Usage,
} from '../src/agents.ts';
import { sumTokens } from '../src/core/usage.ts';
import { backgroundOf, backgroundText, commandOf, shellScript } from '../src/background.ts';
import { laneArgv } from '../src/core/lanes.ts';
import { processTable } from '../src/resources.ts';
import { useClockSource } from '../src/clock.ts';
import { openDb } from '../src/db.ts';
import { run } from '../src/store.ts';
import type { Ctx } from '../src/engine.ts';
import type { TmuxAdapter } from '../src/adapters/tmux.ts';
import { ROOT, tempDir } from './helpers.ts';

const FIX = join(ROOT, 'test', 'fixtures', 'agents');

function readAll(file: string, line: (u: Usage, l: string, onCall: OnCall) => void): { u: Usage; calls: CallRecord[] } {
  const u = newUsage();
  const calls: CallRecord[] = [];
  readAppended(file, 0, (l) => line(u, l, (c) => calls.push(c)));
  return { u, calls };
}

/** Each call's ID, time, and every token it used. */
const brief = (calls: CallRecord[]) => calls.map((c) => [c.id, c.at, sumTokens(c.tokens)]);

test('a Claude transcript gives the latest context, the model and effort, and a call for each line of a message', () => {
  const { u, calls } = readAll(join(FIX, 'claude-transcript.jsonl'), claudeLine);
  assert.equal(u.context, 5 + 40000 + 2000, 'input, cache read, and cache creation of the latest message');
  assert.equal(u.model, 'claude-opus-5-5', 'a synthetic message leaves the model as it was');
  assert.equal(u.effort, 'xhigh');
  assert.equal(u.at, '2026-11-30T10:12:00.000Z');
  // A message written twice gives two calls with its ID, which usage_calls keeps as one; no call for a synthetic message.
  assert.deepEqual(brief(calls), [
    ['claude:msg_1', '2026-11-30T10:00:05.000Z', 2 + 30000 + 1000 + 10], ['claude:msg_1', '2026-11-30T10:00:05.000Z', 2 + 30000 + 1000 + 250],
    ['claude:msg_s', '2026-11-30T10:07:00.000Z', 500 + 100], ['claude:msg_2', '2026-11-30T10:12:00.000Z', 5 + 40000 + 2000 + 300],
  ]);
  assert.deepEqual(calls.map((c) => c.main), [true, true, false, true], 'a sidechain line is a subagent\'s');
  assert.doesNotMatch(JSON.stringify([u, calls]), /TEXT/, 'no prompt or response text is kept');
});

test('a Codex rollout gives the context window, a call for each count with new tokens, the effort, and each limit\'s latest windows', () => {
  const { u, calls } = readAll(join(FIX, 'codex-rollout.jsonl'), codexLine);
  assert.equal(u.model, 'gpt-6-astra');
  assert.equal(u.effort, 'high', 'the latest turn_context');
  assert.equal(u.context, 44000);
  assert.equal(u.window, 258400);
  // The second count names only its total: what it adds is input.
  assert.deepEqual(brief(calls), [['codex:1', '2026-11-30T08:01:00.000Z', 20500], ['codex:2', '2026-11-30T08:09:00.000Z', 44500]]);
  assert.equal(calls[1]!.tokens.input, 44500);
  assert.deepEqual(Object.keys(u.limits).sort(), ['codex', 'codex_bengalfox']);
  assert.deepEqual(u.limits['codex']!.windows.map((w) => [w.label, w.usedPct, w.minutes]), [['5-hour', 11, 300], ['weekly', 31, 10080]]);
  assert.equal(u.limits['codex']!.windows[0]!.resetsAt, new Date(1796040000 * 1000).toISOString());
  assert.deepEqual(u.limits['codex_bengalfox']!.windows.map((w) => [w.label, w.usedPct]), [['GPT-6-Astra-Max weekly', 4]], 'a model-specific limit, named');
  assert.doesNotMatch(JSON.stringify([u, calls]), /TEXT/);
});

test('a Codex count that starts again (a resumed thread) is a new call, even at a total seen before; a repeated count is none', (t) => {
  const f = join(tempDir(t), 'rollout.jsonl');
  const count = (at: string, input: number) => `${JSON.stringify({ timestamp: at, type: 'event_msg', payload: { type: 'token_count', info: { total_token_usage: { input_tokens: input, total_tokens: input } } } })}\n`;
  writeFileSync(f, count('2026-11-30T08:00:00.000Z', 100) + count('2026-11-30T08:01:00.000Z', 200) + count('2026-11-30T08:01:30.000Z', 200));
  const u = newUsage();
  const calls: CallRecord[] = [];
  const off = readAppended(f, 0, (l) => codexLine(u, l, (c) => calls.push(c)));
  appendFileSync(f, count('2026-11-30T08:02:00.000Z', 100));
  readAppended(f, off, (l) => codexLine(JSON.parse(JSON.stringify(u)) as Usage, l, (c) => calls.push(c)));
  assert.deepEqual(brief(calls), [['codex:1', '2026-11-30T08:00:00.000Z', 100], ['codex:2', '2026-11-30T08:01:00.000Z', 100], ['codex:3', '2026-11-30T08:02:00.000Z', 100]],
    'read on from the kept state, as the watcher does');
  assert.deepEqual(brief(readAll(f, codexLine).calls), brief(calls), 'read again from the start: the same calls');
});

test('reading resumes where it stopped, and a line still being written waits for the next read', (t) => {
  const dir = tempDir(t);
  const f = join(dir, 't.jsonl');
  const [a, b] = readFileSync(join(FIX, 'claude-transcript.jsonl'), 'utf8').split('\n').filter((l) => l.includes('msg_2') || l.includes('"msg_s"'));
  writeFileSync(f, `${a}\n${b!.slice(0, 40)}`);
  const u = newUsage();
  const seen: string[] = [];
  const calls: CallRecord[] = [];
  let off = readAppended(f, 0, (l) => { seen.push(l); claudeLine(u, l, (c) => calls.push(c)); }, 16);
  assert.equal(seen.length, 1, 'only the complete line');
  appendFileSync(f, `${b!.slice(40)}\n`);
  off = readAppended(f, off, (l) => { seen.push(l); claudeLine(u, l, (c) => calls.push(c)); }, 16);
  assert.equal(seen.length, 2);
  assert.equal(seen[1], b);
  assert.equal(off, readFileSync(f).length);
  assert.deepEqual(calls.map((c) => sumTokens(c.tokens)), [600, 42305]);
});

test('the status line input gives the rate limits, the context window, and the effort, and nothing else', () => {
  const r = statusRecord(JSON.parse(readFileSync(join(FIX, 'claude-statusline.json'), 'utf8')), '2026-11-30T10:00:00.000Z');
  assert.equal(r.window, 1_000_000);
  assert.equal(r.context, 43005);
  assert.equal(r.effort, 'xhigh');
  assert.equal(r.model, 'claude-opus-5-5');
  assert.deepEqual(r.limits!.windows.map((w) => [w.key, w.label, w.usedPct, w.minutes]), [['five_hour', '5-hour', 42, 300], ['seven_day', 'weekly', 63.5, 10080]]);
  assert.doesNotMatch(JSON.stringify(r), /transcript|\/w\b|Opus"/, 'no paths or names beyond the model id');
});

test('callboard statusline keeps the launch\'s figures and prints the profile\'s own status line', (t) => {
  const dir = tempDir(t);
  const profile = join(dir, 'profile');
  mkdirSync(profile);
  writeFileSync(join(profile, 'settings.json'), JSON.stringify({ statusLine: { type: 'command', command: 'printf "mine:%s" "$(wc -c)"' } }));
  const saved = { home: process.env['CALLBOARD_HOME'], cfg: process.env['CLAUDE_CONFIG_DIR'] };
  process.env['CALLBOARD_HOME'] = join(dir, 'home');
  process.env['CLAUDE_CONFIG_DIR'] = profile;
  t.after(() => {
    for (const [k, v] of [['CALLBOARD_HOME', saved.home], ['CLAUDE_CONFIG_DIR', saved.cfg]] as const) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });
  const input = readFileSync(join(FIX, 'claude-statusline.json'), 'utf8');
  assert.equal(statuslineCommand('7', input), `mine:${Buffer.byteLength(input)}`, 'the profile\'s status line gets the same input');
  const kept = JSON.parse(readFileSync(join(dir, 'home', 'status', 'L7.json'), 'utf8'));
  assert.equal(kept.limits.windows.length, 2);
  assert.equal(statuslineCommand(null, 'not json'), `mine:8`, 'bad input or no launch: nothing kept, the status line still shows');
  writeFileSync(join(profile, 'settings.json'), '{}');
  assert.equal(statuslineCommand('7', input), '', 'no status line of its own: nothing printed');
});

test('a profile\'s own model and effort come from settings.json or config.toml', (t) => {
  const dir = tempDir(t);
  writeFileSync(join(dir, 'settings.json'), JSON.stringify({ model: 'opus', effortLevel: 'high' }));
  writeFileSync(join(dir, 'config.toml'), 'model = "gpt-6-astra"\nmodel_reasoning_effort = "medium"\n\n[profiles.x]\nmodel_reasoning_effort = "low"\n');
  assert.deepEqual(profileDefaults('claude', dir), { model: 'opus', effort: 'high' });
  assert.deepEqual(profileDefaults('codex', dir), { model: 'gpt-6-astra', effort: 'medium' }, 'top-level keys only');
  assert.deepEqual(profileDefaults('codex', join(dir, 'none')), { model: null, effort: null });
  assert.equal(tokens(42005), '42k');
  assert.equal(tokens(1_000_000), '1M');
  assert.equal(tokens(950), '950');
  assert.equal(assumedWindow('opus'), 200_000);
  assert.equal(assumedWindow('opus[1m]'), 1_000_000);
  assert.equal(assumedWindow('opus', 373_059), 1_000_000, 'a context past 200k is in a 1M window');
});

/** A fake /proc with a harness (100) and its children. */
function fakeProc(dir: string, kids: { pid: number; ppid?: number; args: string[]; stdin: string; startTicks: number }[]): string {
  const proc = join(dir, 'proc');
  mkdirSync(proc);
  writeFileSync(join(proc, 'uptime'), '1000.00 4000.00\n');
  for (const k of [{ pid: 100, ppid: 1, args: ['claude', '--settings', '{}'], stdin: '/dev/pts/0', startTicks: 1000 }, ...kids]) {
    const d = join(proc, String(k.pid));
    mkdirSync(join(d, 'fd'), { recursive: true });
    // pid (comm) state ppid ... with starttime as field 22.
    const fields = ['S', String(k.ppid ?? 100), ...Array(17).fill('0'), String(k.startTicks), '0'];
    writeFileSync(join(d, 'stat'), `${k.pid} (${k.args[0]}) ${fields.join(' ')}\n`);
    writeFileSync(join(d, 'cmdline'), `${k.args.join('\0')}\0`);
    symlinkSync(k.stdin, join(d, 'fd', '0'));
  }
  return proc;
}

test("background work in a lane: what the harness inside it runs, never the lane's own shell, keyring proxy, or bwrap", (t) => {
  const agy = ['agy', '--settings', '{}'];
  const keyring = laneArgv('/usr/bin/bwrap', '/s/bwrap.args', agy, { proxy: '/usr/bin/xdg-dbus-proxy', socket: '/s/tmp/bus', bus: 'unix:path=/run/bus' } as never);
  const wrapper = ['/usr/bin/bwrap', '--args', '3', '--', ...agy];
  const tty = '/dev/pts/7';
  // As a session on agy looks: the pane's shell, the proxy beside bwrap, bwrap's monitor, the lane's process 1, and agy.
  const lane = [
    { pid: 200, ppid: 1, args: keyring, stdin: tty, startTicks: 1000 },
    { pid: 201, ppid: 200, args: ['/usr/bin/xdg-dbus-proxy', 'unix:path=/run/bus', 'callboard-keyring.bus'], stdin: '/dev/null', startTicks: 1001 },
    { pid: 202, ppid: 200, args: wrapper, stdin: tty, startTicks: 1002 },
    { pid: 203, ppid: 202, args: wrapper, stdin: tty, startTicks: 1003 },
    { pid: 204, ppid: 203, args: agy, stdin: tty, startTicks: 1004 },
  ];
  const quiet = processTable(fakeProc(tempDir(t), lane))!;
  assert.equal(backgroundOf(quiet, 200), null, 'an idle agy waits on nothing');
  // Without the keyring, bwrap itself is the pane's process.
  assert.equal(backgroundOf(quiet, 202), null);
  const busy = processTable(fakeProc(tempDir(t), [...lane,
    { pid: 205, ppid: 204, args: ['bash', '-c', 'npm test'], stdin: 'pipe:[1]', startTicks: 70000 },
    { pid: 199, ppid: 203, args: ['sleep', '9'], stdin: '/dev/null', startTicks: 80000 }, // left by a command, so the lane's process 1 has it
  ]))!;
  for (const pane of [200, 202]) assert.equal(backgroundOf(busy, pane)?.command, 'npm test');
  assert.equal(backgroundOf(busy, 200)?.more, 0);
});

test('background work: a shell the harness runs a command in, or a command with a terminal; never an MCP server or Callboard\'s own', (t) => {
  const dir = tempDir(t);
  const claudeWrap = "source /home/u/.claude/shell-snapshots/snapshot-zsh-1.sh 2>/dev/null || true && eval 'npm run check 2>&1 | tail -5' \\< /dev/null && pwd -P >| /tmp/claude-1-cwd";
  const proc = fakeProc(dir, [
    { pid: 101, args: ['/home/u/.local/bin/skills-mcp'], stdin: 'socket:[1]', startTicks: 2000 },
    { pid: 102, args: ['/usr/bin/zsh', '-c', claudeWrap], stdin: 'pipe:[2]', startTicks: 70000 },
    { pid: 103, args: ['/usr/bin/zsh', '-c', '/x/bin/callboard hook claude --launch 4'], stdin: 'pipe:[3]', startTicks: 90000 },
    { pid: 104, args: ['npm', 'test'], stdin: '/dev/pts/5', startTicks: 80000 },
    { pid: 105, args: ['python3', '/x/mcp-shim'], stdin: 'pipe:[4]', startTicks: 95000 },
    { pid: 106, ppid: 102, args: ['npm', 'run', 'check'], stdin: '/dev/null', startTicks: 70001 },
  ]);
  const table = processTable(proc)!;
  const b = backgroundOf(table, 100)!;
  assert.equal(b.command, 'npm run check 2>&1 | tail -5', 'the command inside Claude Code\'s wrapper, the longest-running first');
  assert.equal(Math.round(b.ageS!), 300, 'uptime 1000 s, started at 700 s');
  assert.equal(b.more, 1, 'and npm test, run in a terminal');
  assert.equal(backgroundText(b), 'waiting on background work: npm run check 2>&1 | tail -5, 5m 00s (and 1 more)');
  assert.equal(backgroundOf(table, 101), null, 'an MCP server has none');
  assert.equal(shellScript(['bash', '-lc', 'cargo test']), 'cargo test');
  assert.equal(shellScript(['node', '-c', 'x']), null);
  assert.equal(commandOf("eval 'echo '\\''hi'\\'''"), "echo 'hi'");
  assert.equal(commandOf(`x && eval 'grep '"'"'a b'"'"' f' \\< /dev/null && pwd -P`), "grep 'a b' f");
});

test('the agents view: each session\'s type, state, context, and tokens; each profile of the workspace with its windows and Callboard\'s share', (t) => {
  const dir = tempDir(t);
  let now = Date.parse('2026-11-30T12:00:00Z');
  useClockSource({ nowMs: () => now, sleep: () => {} });
  const saved = process.env['CALLBOARD_HOME'];
  process.env['CALLBOARD_HOME'] = join(dir, 'home');
  t.after(() => {
    useClockSource(null);
    if (saved === undefined) delete process.env['CALLBOARD_HOME'];
    else process.env['CALLBOARD_HOME'] = saved;
  });
  const claude = join(dir, 'claude');
  const codex = join(dir, 'codex');
  const other = join(dir, 'claude-other');
  mkdirSync(join(claude, 'projects', 'w'), { recursive: true });
  mkdirSync(join(codex, 'sessions', '2026', '11', '30'), { recursive: true });
  mkdirSync(join(other, 'projects', 'w'), { recursive: true });
  writeFileSync(join(claude, 'settings.json'), JSON.stringify({ effortLevel: 'high' }));
  writeFileSync(join(codex, 'config.toml'), 'model_reasoning_effort = "low"\n');
  // The fixtures, moved to two hours before now so every message is inside the windows.
  const shift = (src: string, dst: string) => writeFileSync(dst, readFileSync(src, 'utf8').replaceAll('2026-11-30T08:', '2026-11-30T10:').replaceAll('2026-11-30T10:', '2026-11-30T10:'));
  const transcript = join(claude, 'projects', 'w', 's-1.jsonl');
  shift(join(FIX, 'claude-transcript.jsonl'), transcript);
  copyFileSync(join(FIX, 'codex-rollout.jsonl'), join(codex, 'sessions', '2026', '11', '30', 'rollout-2026-11-30T08-00-00-thread-1.jsonl'));
  const otherTranscript = join(other, 'projects', 'w', 's-9.jsonl');
  shift(join(FIX, 'claude-transcript.jsonl'), otherTranscript);

  const db = openDb(':memory:');
  const at = '2026-11-30T09:00:00.000Z';
  run(db, 'INSERT INTO clients (name, claude_profile, codex_profile) VALUES (?, ?, ?)', 'acme', claude, codex);
  run(db, 'INSERT INTO clients (name, claude_profile) VALUES (?, ?)', 'other', other);
  for (const [ini, cl] of [['a', 'acme'], ['o', 'other']] as const) {
    run(db, 'INSERT INTO initiatives (id, name, client, created_at) VALUES (?, ?, ?, ?)', ini, ini, cl, at);
    run(db, 'INSERT INTO tasks (id, initiative_id, repo, branch, created_at) VALUES (?, ?, ?, ?, ?)', `${ini}.1`, ini, `/r/${ini}`, 'b', at);
  }
  const part = (id: string, task: string, role: string, harness: string, profile: string, state: string, launch: number, session: string) => {
    run(db, `INSERT INTO participants (id, task_id, role, harness, worktree, agent_name, profile, status, state, state_at, adapter_ref, harness_session)
      VALUES (?, ?, ?, ?, '/w', ?, ?, 'running', ?, ?, ?, ?)`, id, task, role, harness, `${harness}-${role}`, profile, state, at, `ref-${id}`, session);
    run(db, "INSERT INTO launches (id, participant_id, status, adapter_ref, harness_session, requested_at, started_at) VALUES (?, ?, 'confirmed', ?, ?, ?, ?)", launch, id, `ref-${id}`, session, at, at);
  };
  part('a.1.author', 'a.1', 'author', 'claude', claude, 'idle', 1, 's-1');
  part('a.1.reviewer', 'a.1', 'reviewer', 'codex', codex, 'working', 2, 'thread-1');
  part('o.1.author', 'o.1', 'author', 'claude', other, 'working', 3, 's-9');
  const hook = (launch: number, path: string) =>
    run(db, "INSERT INTO hook_events (spool_name, at, launch_id, harness, event, payload) VALUES (?, ?, ?, 'claude', 'SessionStart', ?)", `h${launch}`, at, launch, JSON.stringify({ transcript_path: path }));
  hook(1, transcript);
  hook(3, otherTranscript);
  const adapter = { sessions: () => new Map(), attachCommand: (r: string) => `tmux attach -t '=${r}'` } as unknown as TmuxAdapter;
  const c: Ctx = { db, adapter, out: () => {} };

  collectUsage(c);
  const v = agentsView(c, { client: 'acme' });
  assert.deepEqual(v.sessions.map((r) => r.id), ['a.1.author', 'a.1.reviewer'], 'only the workspace\'s sessions');
  const [author, reviewer] = v.sessions;
  assert.deepEqual([author!.harness, author!.model, author!.effort, author!.profile], ['claude', 'claude-opus-5-5', 'xhigh', profileName(claude)], 'the transcript\'s live effort over the profile\'s');
  assert.deepEqual(author!.context, { used: 42005, window: 200_000, assumed: true, pct: 21 }, 'no status line yet: the window is assumed');
  assert.equal(author!.used, 74157);
  assert.equal(author!.stateText, 'running/idle');
  assert.deepEqual([reviewer!.model, reviewer!.effort, reviewer!.context.window, reviewer!.context.used, reviewer!.stateText], ['gpt-6-astra', 'high', 258400, 44000, 'running/working']);

  assert.deepEqual(v.profiles.map((p) => [p.harness, p.profile]), [['claude', profileName(claude)], ['codex', profileName(codex)]], 'no other workspace\'s profile');
  const [pc, px] = v.profiles;
  assert.match(pc!.source, /^measured by Callboard, not the provider's quota/);
  assert.deepEqual(pc!.windows.map((w) => [w.label, w.share.total]), [['last 5 hours', 74157], ['last 7 days', 74157]]);
  assert.match(px!.source, /reported by Codex/);
  assert.deepEqual(px!.windows.map((w) => [w.label, w.usedPct]), [['5-hour', 11], ['weekly', 31], ['GPT-6-Astra-Max weekly', 4]]);
  assert.deepEqual(px!.windows[1]!.share.tasks, [{ task: 'a.1', tokens: 65000 }]);

  // Claude Code reports its limits to the status line: they replace Callboard's own count, with the share kept.
  const status = JSON.parse(readFileSync(join(FIX, 'claude-statusline.json'), 'utf8'));
  status.rate_limits.five_hour.resets_at = now / 1000 + 3600;
  status.rate_limits.seven_day.resets_at = now / 1000 + 3 * 86400;
  statuslineCommand('1', JSON.stringify(status));
  const v2 = agentsView(c, { client: 'acme' });
  assert.match(v2.profiles[0]!.source, /reported by Claude Code to the status line/);
  assert.deepEqual(v2.profiles[0]!.windows.map((w) => [w.label, w.usedPct, w.share.total, w.stale]), [['5-hour', 42, 74157, false], ['weekly', 63.5, 74157, false]]);
  assert.deepEqual(v2.sessions[0]!.context, { used: 42005, window: 1_000_000, assumed: false, pct: 4 });

  const text = agentsText(c, { client: 'acme' });
  assert.match(text, /type {5}claude · claude-opus-5-5 · effort xhigh · /);
  assert.match(text, /context {2}░{10} 42k of 1M \(4%\) · 74k tokens used in the session/);
  assert.match(text, /5-hour: ████░░░░░░ 42% used, resets in 1h 00m; Callboard's sessions used 74k tokens \(a\.1 74k\)/);
  assert.doesNotMatch(text, /o\.1|claude-other/, 'another workspace\'s session and profile stay out');
  assert.deepEqual(filterRows(v.sessions, { state: 'working' }).map((r) => r.id), ['a.1.reviewer']);
  assert.deepEqual(filterRows(v.sessions, { profile: codex }).map((r) => r.id), ['a.1.reviewer']);
  assert.deepEqual(filterRows(v.sessions, { sort: 'context' }).map((r) => r.id), ['a.1.author', 'a.1.reviewer']);

  // A later launch's report of the same limit replaces an earlier launch's whole: the window it no longer reports is gone.
  now += 31_000;
  run(db, "INSERT INTO launches (id, participant_id, status, adapter_ref, harness_session, requested_at, started_at) VALUES (4, 'a.1.reviewer', 'confirmed', 'ref-a.1.reviewer', 'thread-2', ?, ?)", at, at);
  writeFileSync(join(codex, 'sessions', '2026', '11', '30', 'rollout-2026-11-30T11-00-00-thread-2.jsonl'), `${JSON.stringify({ timestamp: '2026-11-30T11:00:00.000Z', type: 'event_msg', payload: { type: 'token_count', info: null,
    rate_limits: { limit_id: 'codex', primary: { used_percent: 33, window_minutes: 10080, resets_at: now / 1000 + 86400 }, secondary: null } } })}\n`);
  collectUsage(c);
  assert.deepEqual(agentsView(c, { client: 'acme' }).profiles[1]!.windows.map((w) => [w.label, w.usedPct]), [['weekly', 33], ['GPT-6-Astra-Max weekly', 4]]);
});

test("an advisor on agy in the agents view: its profile says Callboard reads neither its quota nor its use, and its settings name no model Callboard reads", (t) => {
  const dir = tempDir(t);
  const gemini = join(dir, 'gemini');
  mkdirSync(gemini);
  // agy's settings are not Claude's: a model named there is not read as one.
  writeFileSync(join(gemini, 'settings.json'), JSON.stringify({ model: 'not-read' }));
  assert.deepEqual(profileDefaults('agy', gemini), { model: null, effort: null });
  const db = openDb(':memory:');
  const at = '2026-11-30T09:00:00.000Z';
  run(db, 'INSERT INTO clients (name) VALUES (?)', 'acme');
  run(db, 'INSERT INTO initiatives (id, name, client, created_at) VALUES (?, ?, ?, ?)', 'a', 'a', 'acme', at);
  run(db, 'INSERT INTO tasks (id, initiative_id, repo, branch, created_at) VALUES (?, ?, ?, ?, ?)', 'a.1', 'a', '/r/a', 'b', at);
  run(db, `INSERT INTO participants (id, task_id, role, harness, worktree, agent_name, profile, status, state, state_at, adapter_ref)
    VALUES ('a.1.advisor', 'a.1', 'advisor', 'agy', '/w', 'agy-advisor', ?, 'running', 'idle', ?, 'ref-1')`, gemini, at);
  run(db, "INSERT INTO launches (id, participant_id, status, adapter_ref, requested_at, started_at) VALUES (1, 'a.1.advisor', 'confirmed', 'ref-1', ?, ?)", at, at);
  const adapter = { sessions: () => new Map(), attachCommand: (r: string) => `tmux attach -t '=${r}'` } as unknown as TmuxAdapter;
  const v = agentsView({ db, adapter, out: () => {} }, { client: 'acme' });
  assert.deepEqual(v.profiles.map((p) => [p.harness, p.path]), [['agy', gemini]]);
  assert.equal(v.profiles[0]!.source, "not read: Callboard reads neither agy's quota nor its sessions' use yet");
});
