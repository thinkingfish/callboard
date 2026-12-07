// The skills and plugins a task turns off for its sessions (task add
// --skills-off/--plugins-off): the names each takes, what each harness is
// given, and what a harness that cannot take a switch refuses.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { claudeSwitchSettings, codexSkillServers, codexSwitchArgs, harnessSwitchProblem, parseSwitches, pluginKeyProblem, skillNameProblem, switchesText } from '../src/core/switches.ts';

test('a skill is named as the harness lists it, a plugin as name@marketplace; anything else is refused with what was wrong', () => {
  for (const ok of ['systematic-debugging', 'superpowers:systematic-debugging', 'my_skill', 'a.b']) assert.equal(skillNameProblem(ok), null, ok);
  for (const bad of ['', ' x', 'x y', 'a"b', '-x', 'a=b', ':x']) assert.match(skillNameProblem(bad) ?? '', /skill/, JSON.stringify(bad));
  assert.equal(pluginKeyProblem('superpowers@superpowers-marketplace'), null);
  assert.match(pluginKeyProblem('superpowers') ?? '', /name@marketplace/);
  assert.match(pluginKeyProblem('a@b@c') ?? '', /name@marketplace/);
  assert.match(pluginKeyProblem('a b@c') ?? '', /name@marketplace/);
});

test('a task with no switches stored reads as none, and a stored list reads back', () => {
  assert.deepEqual(parseSwitches({ skills_off: '[]', plugins_off: '[]' }), { skills: [], plugins: [] });
  assert.deepEqual(parseSwitches({ skills_off: null, plugins_off: null }), { skills: [], plugins: [] });
  assert.deepEqual(parseSwitches({ skills_off: '["a","b:c"]', plugins_off: '["p@m"]' }), { skills: ['a', 'b:c'], plugins: ['p@m'] });
});

test('Claude Code gets each skill off in skillOverrides and denied as a Skill call, and each plugin false in enabledPlugins', () => {
  assert.deepEqual(claudeSwitchSettings({ skills: [], plugins: [] }), { deny: [] });
  assert.deepEqual(claudeSwitchSettings({ skills: ['probe', 'superpowers:systematic-debugging'], plugins: ['superpowers@superpowers-marketplace'] }), {
    skillOverrides: { probe: 'off', 'superpowers:systematic-debugging': 'off' },
    // A skill named as a skills server's tool is (kebab-case) is denied as that tool on any server too.
    deny: ['Skill(probe)', 'mcp__*__probe', 'Skill(superpowers:systematic-debugging)'],
    enabledPlugins: { 'superpowers@superpowers-marketplace': false },
  });
});

test('Codex gets each skill as a skills.config entry, disabled by name; no switches, no flag', () => {
  assert.deepEqual(codexSwitchArgs({ skills: [], plugins: [] }, []), []);
  assert.deepEqual(codexSwitchArgs({ skills: ['probe', 'b:c'], plugins: [] }, []), ['-c', 'skills.config=[{name="probe",enabled=false},{name="b:c",enabled=false}]']);
});

test("Codex's skills servers are read from the profile's config.toml, each with the tools it already disables", () => {
  const toml = [
    'model = "x"',
    '[mcp_servers.skills]',
    'command = "/bin/skills-mcp"',
    'disabled_tools = ["profile-off", "other"]',
    '',
    '[mcp_servers.github]',
    'command = "gh-mcp"',
    '[mcp_servers.more-skills]',
    'command = "x"',
    'disabled_tools = [',
    '  "a",',
    ']',
    '[mcp_servers.skills.env]',
    'X = "1"',
  ].join('\n');
  assert.deepEqual(codexSkillServers(toml), [{ name: 'skills', disabled: ['profile-off', 'other'] }, { name: 'more-skills', disabled: ['a'] }]);
  assert.deepEqual(codexSkillServers(''), []);
});

test("Codex disables a skill on each skills server too, keeping the tools the profile disables, since -c replaces that list", () => {
  const servers = [{ name: 'skills', disabled: ['profile-off'] }];
  assert.deepEqual(codexSwitchArgs({ skills: ['technical-prose', 'superpowers:x'], plugins: [] }, servers), [
    '-c', 'skills.config=[{name="technical-prose",enabled=false},{name="superpowers:x",enabled=false}]',
    '-c', 'mcp_servers.skills.disabled_tools=["profile-off","technical-prose"]',
  ]);
  assert.deepEqual(codexSwitchArgs({ skills: ['superpowers:x'], plugins: [] }, servers).length, 2, 'a plugin-qualified skill is no server tool');
});

test('only Codex refuses a switch: a plugin, which it cannot turn off for one session', () => {
  const both = { skills: ['probe'], plugins: ['superpowers@superpowers-marketplace'] };
  assert.equal(harnessSwitchProblem('claude', both), null);
  assert.equal(harnessSwitchProblem('fake', both), null);
  assert.equal(harnessSwitchProblem('codex', { skills: ['probe'], plugins: [] }), null);
  assert.match(harnessSwitchProblem('codex', both) ?? '', /^Codex cannot turn a plugin off for one session, so it would run with superpowers@superpowers-marketplace on/);
});

test('switches read as one line, or none', () => {
  assert.equal(switchesText({ skills: [], plugins: [] }), null);
  assert.equal(switchesText({ skills: ['a', 'b'], plugins: [] }), 'skills a, b');
  assert.equal(switchesText({ skills: ['a'], plugins: ['p@m'] }), 'skills a; plugins p@m');
  assert.equal(switchesText({ skills: [], plugins: ['p@m'] }), 'plugins p@m');
});
