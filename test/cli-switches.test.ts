// Turning skills and plugins off for one task's sessions (task add
// --skills-off/--plugins-off, task skills-off/plugins-off): what the
// developer sees in status and plan, the launch command each start and
// retry builds, and Codex's refusal of a plugin. Launches run against a
// stand-in tmux that logs the command and fails the respawn, so no session
// starts; the flags each harness takes were checked by hand
// (docs/agent-harnesses.md, section 8).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { join, resolve } from 'node:path';
import { basicInitiative, rows, setup, type Env } from './helpers.ts';

const SKILL = 'superpowers:systematic-debugging';
const PLUGIN = 'extra@market';

/** A workspace bound to Claude and Codex profiles, a template per harness, and a tmux that logs each argument on a line and fails the respawn. */
function harnesses(e: Env): { log: string; bin: string } {
  for (const h of ['claude', 'codex']) {
    const dir = join(e.dir, `${h}-profile`);
    mkdirSync(dir);
    e.cb('workspace', 'set', 'acme', `--${h}`, dir);
  }
  e.cb('template', 'set', 'claudepair', '--author', 'claude', '--reviewer', 'claude');
  e.cb('template', 'set', 'codexpair', '--author', 'codex', '--reviewer', 'claude');
  const bin = join(e.dir, 'tmux-bin');
  const log = join(e.dir, 'tmux.log');
  mkdirSync(bin);
  writeFileSync(join(bin, 'tmux'), [
    '#!/bin/sh',
    `printf '%s\\n' "$@" >> '${log}'`,
    'case "$*" in',
    '  *new-session*) exit 0 ;;',
    '  *respawn-pane*) echo "create window failed: stand-in" >&2; exit 1 ;;',
    '  *) echo "error connecting to /tmp/cb-no-such/stub (No such file or directory)" >&2; exit 1 ;;',
    'esac',
    '',
  ].join('\n'), { mode: 0o755 });
  e.env['PATH'] = `${bin}:${e.env['PATH'] ?? ''}`;
  return { log, bin };
}

/**
 * A stand-in codex that answers mcp list and mcp get from servers.json in the
 * test's directory ({ name: disabled tools }), logging its directory,
 * CODEX_HOME, and arguments; anything else fails.
 */
type Served = Record<string, string[] | { disabled: string[]; enabled: boolean }>;

function fakeCodex(e: Env, bin: string, servers: Served): { codexLog: string; setServers: (s: Served) => void } {
  const file = join(e.dir, 'servers.json');
  const codexLog = join(e.dir, 'codex.log');
  const setServers = (v: Served) => writeFileSync(file, JSON.stringify(v));
  setServers(servers);
  writeFileSync(join(bin, 'codex'), [
    '#!/usr/bin/env node',
    "const fs = require('node:fs');",
    `fs.appendFileSync(${JSON.stringify(codexLog)}, JSON.stringify({ cwd: process.cwd(), home: process.env.CODEX_HOME, args: process.argv.slice(2) }) + '\\n');`,
    `const servers = Object.fromEntries(Object.entries(JSON.parse(fs.readFileSync(${JSON.stringify(file)}, 'utf8'))).map(([k, v]) => [k, Array.isArray(v) ? { disabled: v, enabled: true } : v]));`,
    'const a = process.argv.slice(2).filter((x, i, all) => x !== \'-c\' && all[i - 1] !== \'-c\');',
    "if (a[0] === 'mcp' && a[1] === 'list') console.log(JSON.stringify(Object.entries(servers).map(([name, v]) => ({ name, enabled: v.enabled }))));",
    "else if (a[0] === 'mcp' && a[1] === 'get' && servers[a[2]]) console.log(JSON.stringify({ name: a[2], enabled: servers[a[2]].enabled, disabled_tools: servers[a[2]].disabled.length ? servers[a[2]].disabled : null }));",
    "else { console.error('stand-in codex: ' + a.join(' ')); process.exit(1); }",
    '',
  ].join('\n'), { mode: 0o755 });
  return { codexLog, setServers };
}

/** The Claude flag settings of each launch the stand-in tmux was asked to run, in order. */
function claudeSettings(log: string): { skillOverrides?: unknown; enabledPlugins?: unknown; permissions?: { deny?: string[] } }[] {
  return readFileSync(log, 'utf8').split('\n').filter((l) => l.startsWith('{"hooks"')).map((l) => JSON.parse(l));
}

test('task add --skills-off and --plugins-off are shown in status and plan, and every start and retry of a session launches with them', (t) => {
  const e = setup(t);
  const task = basicInitiative(e, { profileDir: e.profile('acme') });
  const { log } = harnesses(e);
  const id = e.cb('task', 'add', 'demo', '--branch', 'feat/ab', '--title', 'Fixes a bug, skill off', '--brief', 'Fix it.', '--skills-off', SKILL, '--plugins-off', PLUGIN)
    .match(/task (demo\.\d+) added/)![1]!;
  assert.notEqual(id, task);
  assert.match(e.cb('task', 'add', 'demo', '--branch', 'feat/ab2', '--brief', 'x', '--skills-off', 'a', '--skills-off', 'b'), /its sessions start with skills a, b off/);
  assert.match(e.cb('status'), new RegExp(`▸ ${id.replace('.', '\\.')} [^\\n]*\\n(?:    .*\\n)*?    Off     skills ${SKILL}; plugins ${PLUGIN} \\(this task's sessions only\\)`));
  assert.doesNotMatch(e.cb('status').split(`▸ ${task} `)[1]!.split('▸')[0]!, /Off/, 'a task with none shows no line');

  e.cb('plan', id, '--template', 'claudepair');
  const plan = e.cb('plan', 'show', id);
  assert.match(plan, new RegExp(`  turned off +skills ${SKILL}; plugins ${PLUGIN} \\(this task's sessions only\\)`));
  assert.match(plan, /<hook settings; skills and plugins off>/);

  // Each launch reads them from the task: the start, and the retry after it failed.
  assert.match(e.cbRaw({}, 'start', id, '--role', 'author', '--force').out, /author: failed: .*stand-in/);
  assert.match(e.cbRaw({}, 'retry', `${id}.author`, '--force').out, /author: failed: .*stand-in/);
  const launched = claudeSettings(log);
  assert.equal(launched.length, 2);
  for (const s of launched) {
    assert.deepEqual(s.skillOverrides, { [SKILL]: 'off' });
    assert.deepEqual(s.enabledPlugins, { [PLUGIN]: false });
    assert.deepEqual(s.permissions?.deny, [`Skill(${SKILL})`]);
  }
  assert.match(e.cb('log', id), new RegExp(`L\\d+ author claude .* with skills ${SKILL}; plugins ${PLUGIN} off`));
});

test('a skill or plugin that is not a name is refused at task add, and nothing is added', (t) => {
  const e = setup(t);
  basicInitiative(e, { profileDir: e.profile('acme') });
  const bad = e.cbRaw({}, 'task', 'add', 'demo', '--branch', 'feat/x', '--brief', 'x', '--skills-off', 'two words');
  assert.equal(bad.status, 2);
  assert.match(bad.out, /--skills-off: "two words" is not a skill's name/);
  const plugin = e.cbRaw({}, 'task', 'add', 'demo', '--branch', 'feat/x', '--brief', 'x', '--plugins-off', 'superpowers');
  assert.equal(plugin.status, 2);
  assert.match(plugin.out, /--plugins-off: "superpowers" is not a plugin: give it as name@marketplace/);
  assert.equal(rows(e, "SELECT id FROM tasks WHERE branch = 'feat/x'").length, 0);
});

test('task skills-off and plugins-off replace or clear a task\'s switches until a session starts, then refuse', (t) => {
  const e = setup(t);
  const task = basicInitiative(e, { profileDir: e.profile('acme') });
  harnesses(e);
  assert.match(e.cb('task', 'skills-off', task, 'a', SKILL), new RegExp(`${task}'s sessions start with skills a, ${SKILL} off`));
  assert.match(e.cb('task', 'plugins-off', task, PLUGIN), new RegExp(`${task}'s sessions start with skills a, ${SKILL}; plugins ${PLUGIN} off`));
  assert.match(e.cb('task', 'skills-off', task, SKILL), new RegExp(`with skills ${SKILL}; plugins ${PLUGIN} off`), 'a new list replaces the old');
  assert.match(e.cb('task', 'plugins-off', task, '--clear'), new RegExp(`with skills ${SKILL} off`));
  assert.match(e.cbRaw({}, 'task', 'skills-off', task, 'two words').out, /"two words" is not a skill's name/);
  assert.match(e.cb('log', task), /skills off set to superpowers:systematic-debugging \(was a, superpowers:systematic-debugging\)/);

  e.cb('plan', task, '--template', 'claudepair');
  e.cbRaw({}, 'start', task, '--role', 'author', '--force');
  const late = e.cbRaw({}, 'task', 'skills-off', task, '--clear');
  assert.equal(late.status, 2);
  assert.match(late.out, new RegExp(`${task}'s switches can no longer change: ${task}\\.author has started .*: its sessions keep the switches they started with. To run with others, add a task`));
  assert.match(e.cb('status'), new RegExp(`    Off     skills ${SKILL} \\(this task's sessions only\\)`));
});

test('Codex takes a skill off but no plugin: a plan, a change, and a launch that would leave a plugin on for Codex are refused, saying what to do', (t) => {
  const e = setup(t);
  const task = basicInitiative(e, { profileDir: e.profile('acme') });
  const { log } = harnesses(e);
  e.cb('task', 'skills-off', task, SKILL);
  e.cb('plan', task, '--template', 'codexpair');
  const plan = e.cb('plan', 'show', task);
  assert.match(plan, new RegExp(`skills\\.config=\\[\\{name="${SKILL}",enabled=false\\}\\]`));

  const change = e.cbRaw({}, 'task', 'plugins-off', task, PLUGIN);
  assert.equal(change.status, 2);
  assert.match(change.out, new RegExp(`Codex cannot turn a plugin off for one session, so it would run with ${PLUGIN} on: ${task}\\.author is planned with Codex. Plan it with Claude first: callboard plan ${task} --role author --author-harness claude`));

  const other = e.cb('task', 'add', 'demo', '--branch', 'feat/p', '--brief', 'x', '--plugins-off', PLUGIN).match(/task (demo\.\d+) added/)![1]!;
  const refused = e.cbRaw({}, 'plan', other, '--template', 'codexpair');
  assert.equal(refused.status, 2);
  assert.match(refused.out, new RegExp(`Codex cannot turn a plugin off for one session, so it would run with ${PLUGIN} on: plan the author with Claude \\(--author-harness claude\\), or clear the task's plugins: callboard task plugins-off ${other} --clear`));
  assert.equal(rows(e, 'SELECT id FROM participants WHERE task_id = ?', other).length, 0, 'nothing planned');

  // Set behind the CLI's back, the launch itself refuses.
  const w = new DatabaseSync(join(e.home, 'callboard.db'), { timeout: 5000 });
  t.after(() => w.close());
  w.prepare('UPDATE tasks SET plugins_off = ? WHERE id = ?').run(JSON.stringify([PLUGIN]), task);
  assert.match(e.cbRaw({}, 'start', task, '--role', 'author', '--force').out, new RegExp(`author: blocked: Codex cannot turn a plugin off for one session, so it would run with ${PLUGIN} on`));
  assert.doesNotMatch(readFileSync(log, { encoding: 'utf8', flag: 'a+' }), /respawn-pane/);
});

test('a change that lands while a start prepares its worktree reaches that launch: the switches are read with the launch reserved', (t) => {
  const e = setup(t);
  const task = basicInitiative(e, { profileDir: e.profile('acme') });
  const { log } = harnesses(e);
  e.cb('plan', task, '--template', 'claudepair');
  // git runs post-checkout when the start makes the author's worktree, after the start has checked the task and before it records the launch.
  const out = join(e.dir, 'hook.out');
  const sq = (v: string) => `'${v.replaceAll("'", `'\\''`)}'`;
  writeFileSync(join(e.repo, '.git', 'hooks', 'post-checkout'), [
    '#!/bin/sh',
    // The test's environment, whole: its home, its tmux server, its clock.
    'unset $(env | sed -n "s/^\\([A-Za-z_][A-Za-z0-9_]*\\)=.*/\\1/p")',
    ...Object.entries(e.env).filter(([k, v]) => v !== undefined && /^[A-Za-z_][A-Za-z0-9_]*$/.test(k)).map(([k, v]) => `export ${k}=${sq(v!)}`),
    `${sq(resolve(import.meta.dirname, '..', 'bin', 'callboard'))} task skills-off ${sq(task)} probe >> ${sq(out)} 2>&1 < /dev/null`,
    '',
  ].join('\n'), { mode: 0o755 });

  e.cbRaw({}, 'start', task, '--role', 'author', '--force');
  const said = readFileSync(out, 'utf8');
  const launched = claudeSettings(log);
  assert.equal(launched.length, 1);
  // Either the change landed first and the launch carries it, or the launch was reserved first and the change was refused; never a change reported and missed.
  if (/sessions start with skills probe off/.test(said)) assert.deepEqual(launched[0]!.skillOverrides, { probe: 'off' }, said);
  else assert.match(said, /switches can no longer change/);
});

test("a Codex start with a server's skill off asks Codex, in the session's profile and project, which servers serve skills, and keeps what Codex already disables there; a server -c cannot name refuses it", (t) => {
  const e = setup(t);
  const task = basicInitiative(e, { profileDir: e.profile('acme') });
  const { log, bin } = harnesses(e);
  // Whatever layer disabled them (a single-quoted list, a trusted project's config.toml), Codex reports them.
  const { codexLog, setServers } = fakeCodex(e, bin, { skills: ['profile-off', 'project-off'], github: [] });
  e.cb('task', 'skills-off', task, 'technical-prose');
  e.cb('plan', task, '--template', 'codexpair');
  assert.match(e.cb('plan', 'show', task), /mcp_servers\.skills\.disabled_tools=\["profile-off","project-off","technical-prose"\]/);

  assert.match(e.cbRaw({}, 'start', task, '--role', 'author', '--force').out, /author: failed: .*stand-in/);
  const sent = readFileSync(log, 'utf8');
  assert.match(sent, /^mcp_servers\.skills\.disabled_tools=\["profile-off","project-off","technical-prose"\]$/m);
  assert.doesNotMatch(sent, /mcp_servers\.github/, 'a server whose name says nothing of skills is left alone');
  const asked = readFileSync(codexLog, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as { cwd: string; home: string; args: string[] });
  const atStart = asked.filter((x) => x.cwd.endsWith('-author'));
  assert.ok(atStart.length >= 2, readFileSync(codexLog, 'utf8'));
  for (const x of atStart) {
    assert.equal(x.home, join(e.dir, 'codex-profile'));
    assert.ok(x.args.some((a) => a.startsWith('projects={')), 'the project trusted, as the launch trusts it');
  }
  assert.ok(!asked.some((x) => x.args.includes('get') && x.args.includes('github')));

  // A server Codex reports disabled serves no tools, so its name blocks nothing, and it is not asked about.
  setServers({ skills: [], 'odd.skills': { disabled: [], enabled: false } });
  assert.match(e.cbRaw({}, 'retry', `${task}.author`, '--force').out, /author: failed: .*stand-in/);
  assert.ok(!readFileSync(codexLog, 'utf8').includes('"get","odd.skills"'), 'a disabled server is not asked for its tools');
  assert.equal(readFileSync(log, 'utf8').split('respawn-pane').length - 1, 2);

  setServers({ skills: [], 'odd.skills': [] });
  const refused = e.cbRaw({}, 'retry', `${task}.author`, '--force').out;
  assert.match(refused, /author: blocked: Codex serves skills from MCP server odd\.skills, whose name a -c flag cannot name, so technical-prose would stay on there/);
  assert.match(e.cb('plan', 'show', task), /turned off +BLOCKED: Codex serves skills from MCP server odd\.skills/);
  assert.equal(readFileSync(log, 'utf8').split('respawn-pane').length - 1, 2, 'no third launch was sent');
});
