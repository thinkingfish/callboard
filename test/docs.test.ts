// Docs tasks without tmux: the comment lexer, the behavior-change check against a
// real repository (with and without typescript to transpile), template
// fields and their defaults, the docs briefing, and the convergence hold.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from '../src/spawn.ts';
import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { classify, sameCode, stripComments, syntaxFor } from '../src/core/textonly.ts';
import { DOCS_SKILLS, checkSkills, codexSkillCall, codexSkillUses, docsSection, parseDeclared, parseTrack, resolveSkills, skillOfTool } from '../src/core/docs.ts';
import { predict, type Assigned, type DocsBlock } from '../src/core/predict.ts';
import type { Round } from '../src/core/thread.ts';
import { briefing, convergedPrompt, findingsPrompt, firstReviewPrompt } from '../src/core/prompts.ts';
import { resolvePrefs } from '../src/core/prefs.ts';
import { openDb, setSetting, type DB } from '../src/db.ts';
import { BUILTIN_TEMPLATES, describeTemplate, getTemplate, roleLabel, saveTemplate } from '../src/launch.ts';
import { checkScope, checkTextOnly, decideDocs, decisionOf, docsBlocks, docsShow, hasTypescript, lastChecked, openChecks, recordChecked } from '../src/docs.ts';
import { q, run } from '../src/store.ts';
import { tempDir } from './helpers.ts';

const ts = syntaxFor('a.ts')!;

test('a comment-only edit keeps the code; a code edit, or a comment opener that swallows code, does not', () => {
  const before = 'const a = 1; // one\n/* block */\nfunction f() {\n  return "// not a comment";\n}\n';
  const reworded = '/// A doc comment.\nconst a = 1; // the first\n/*\n * block, reworded\n */\n\nfunction f() {\n  //! inner\n  return "// not a comment";\n}\n';
  assert.ok(sameCode(before, reworded, ts));
  assert.ok(!sameCode(before, before.replace('= 1', '= 2'), ts));
  assert.ok(!sameCode(before, before.replace('"// not a comment"', '"// changed"'), ts), 'a string that looks like a comment is code');
  assert.ok(!sameCode(before, before.replace('function f() {', '/*\nfunction f() {').replace('}\n', '}\n*/\n'), ts), 'commenting out code');
  // A regular expression holding /* is not a comment opener.
  const re = 'const r = /[/*]/;\nconst b = 1;\n// end\n';
  assert.ok(!sameCode(re, re.replace('b = 1', 'b = 2'), ts));
  assert.ok(sameCode(re, re.replace('// end', '// the end'), ts));
});

test('each comment syntax: # in Python and shells, nested Rust blocks, char literals and lifetimes', () => {
  const py = syntaxFor('x.py')!;
  assert.ok(sameCode('x = "#no"  # yes\n', 'x = "#no"  # changed\n', py));
  assert.ok(!sameCode('x = "#no"\n', 'x = "#changed"\n', py));
  assert.ok(sameCode('def f():\n    """doc"""\n    return 1\n', 'def f():\n    """doc"""\n    # new\n    return 1\n', py));
  const sh = syntaxFor('x.sh')!;
  assert.equal(stripComments('echo a#b # c\n', sh), 'echo a#b    \n');
  const rs = syntaxFor('x.rs')!;
  assert.ok(sameCode("fn f<'a>(x: &'a str) {} /* outer /* inner */ still */\n", "fn f<'a>(x: &'a str) {}\n", rs));
  assert.ok(!sameCode("let c = '/'; let d = 1;\n", "let c = '/'; let d = 2;\n", rs));
  assert.equal(classify('docs/page.html'), 'docs');
  assert.equal(classify('src/page.html'), 'other');
  assert.equal(classify('README'), 'docs');
  assert.equal(classify('docs/arch.mmd'), 'docs');
  assert.equal(classify('src/a.go'), 'source');
  assert.equal(classify('package.json'), 'other');
});

test('whitespace inside a multiline string is code, and stays so across its line breaks', () => {
  const py = syntaxFor('x.py')!;
  assert.ok(!sameCode('x = """a\nb  c\n"""\n', 'x = """a\nb c\n"""\n', py));
  assert.ok(!sameCode('x = """a\n\nb"""\n', 'x = """a\nb"""\n', py), 'a blank line inside the string');
  assert.ok(!sameCode('x = """a  \nb"""\n', 'x = """a\nb"""\n', py), 'trailing spaces inside the string');
  assert.ok(!sameCode('const t = `a\n  b`;\n', 'const t = `a\n b`;\n', ts));
  assert.ok(sameCode('x = """a\nb  c\n"""  # one\n', 'x = """a\nb  c\n"""  # two\n', py));
});

test('track specs, declared skills, and observed tool calls parse', () => {
  assert.deepEqual(parseTrack('~/w/callboard@e6732e2:src,docs/'), { repo: '~/w/callboard', rev: 'e6732e2', paths: ['src', 'docs'] });
  assert.deepEqual(parseTrack('/r'), { repo: '/r', rev: null, paths: [] });
  assert.throws(() => parseTrack('@abc'), /expected <repo>\[@rev\]\[:paths\]/);
  assert.deepEqual(parseDeclared('Findings\n\nSkills invoked: technical-prose, `sweep-comments`.\n'), ['technical-prose', 'sweep-comments']);
  assert.deepEqual(parseDeclared('- Skills invoked: none'), []);
  assert.equal(parseDeclared('no such line'), null);
  assert.equal(skillOfTool('mcp__skills-mcp__technical-prose', {}), 'technical-prose');
  assert.equal(skillOfTool('Skill', { skill: 'superpowers:brainstorming' }), 'superpowers:brainstorming');
  assert.equal(skillOfTool('Bash', { command: 'ls' }), null);
  assert.equal(skillOfTool('mcp__skills-mcp__vault_search', {}), null, 'the skills server\'s other tools are not skills');
  // Codex: an MCP call of a skills server in the rollout, unless it failed; its ID is the source.
  const mcp = (item: Record<string, unknown>) => JSON.stringify({ timestamp: '2026-11-30T10:00:00.000Z', type: 'event_msg', payload: { type: 'item_completed', item: { type: 'McpToolCall', status: 'completed', ...item } } });
  assert.deepEqual(codexSkillCall(mcp({ id: 'call_1', server: 'skills', tool: 'review-exchange' })), { skill: 'review-exchange', source: 'rollout:call_1', at: '2026-11-30T10:00:00.000Z' });
  assert.equal(codexSkillCall(mcp({ id: 'call_2', server: 'skills', tool: 'skill_catalog' })), null);
  assert.equal(codexSkillCall(mcp({ id: 'call_3', server: 'codex_apps', tool: 'github.fetch_pr' })), null);
  assert.equal(codexSkillCall(mcp({ id: 'call_4', server: 'skills', tool: 'pr-guide', status: 'failed' })), null);
  assert.equal(codexSkillCall('{"type":"McpToolCall"'), null, 'a partial last line');
});

/** A Codex rollout's record of a shell command, as 0.179 writes it: with its own reading of what the command does. */
const ran = (cmd: string, parsed: Record<string, unknown>[], o: Record<string, unknown> = {}) => JSON.stringify({ timestamp: '2026-12-31T10:00:00.000Z', type: 'event_msg', payload: { type: 'item_completed', item: {
  type: 'CommandExecution', id: 'exec-1', command: ['/usr/bin/zsh', '-lc', cmd], cwd: 'file:///w/repo', parsed_cmd: parsed, status: 'completed', aggregated_output: 'OUTPUT TEXT', exit_code: 0, ...o } } });
const unparsed = (cmd: string, o: Record<string, unknown> = {}) => ran(cmd, [{ type: 'unknown', cmd }], o);
const names = (line: string) => codexSkillUses(line).map((x) => x.skill);

test('a Codex session that reads a skill\'s SKILL.md used it, marked as read; one that lists, searches, or writes the file did not', () => {
  const path = '/s/review-exchange/SKILL.md';
  assert.deepEqual(codexSkillUses(ran(`cat ${path}`, [{ type: 'read', cmd: `cat ${path}`, name: 'SKILL.md', path }])),
    [{ skill: 'review-exchange', how: 'read', source: 'rollout:exec-1', at: '2026-12-31T10:00:00.000Z' }]);
  assert.deepEqual(names(ran('cat SKILL.md', [{ type: 'read', cmd: 'cat SKILL.md', name: 'SKILL.md', path: 'SKILL.md' }], { cwd: 'file:///s/pr-guide' })), ['pr-guide'], 'a relative path, from the command\'s directory');
  assert.deepEqual(names(ran('ls s/pr-guide/SKILL.md', [{ type: 'list_files', cmd: 'ls s/pr-guide/SKILL.md', path: 'SKILL.md' }])), []);
  assert.deepEqual(names(ran('rg -n hello s/pr-guide/SKILL.md', [{ type: 'search', cmd: 'rg -n hello s/pr-guide/SKILL.md', query: 'hello', path: 'SKILL.md' }])), []);
  assert.deepEqual(names(ran('cat s/pr-guide/notes.md', [{ type: 'read', cmd: 'cat s/pr-guide/notes.md', name: 'notes.md', path: 's/pr-guide/notes.md' }])), [], 'another file of the skill');
  assert.deepEqual(names(ran('cat s/pr-guide/SKILL.md', [{ type: 'read', cmd: '', name: 'SKILL.md', path: 's/pr-guide/SKILL.md' }], { status: 'failed', exit_code: 1 })), [], 'no such file');
  assert.deepEqual(names('{"type":"CommandExecution","SKILL.md'), [], 'a partial last line');
});

/** The head of each skill's file, as a command that read it shows it. */
const heads = (...skills: string[]) => skills.map((x) => `---\nname: ${x}\ndescription: x\n---\nTEXT\n`).join('');

test('a longer command reads a skill\'s file when its words say so and its output shows the file', () => {
  const read: [string, string[]][] = [
    ['cat /s/pr-guide/SKILL.md; git status --short', ['pr-guide']],
    ['git status; sed -n \'1,240p\' \'/s/pr-guide/SKILL.md\'', ['pr-guide']],
    ['cat /s/pr-guide/SKILL.md /s/review-exchange/SKILL.md\ndate', ['pr-guide', 'review-exchange']],
    ['cd /s/pr-guide && cat SKILL.md 2>/dev/null; date', ['pr-guide']],
    ['cat /s/pr-guide/SKILL.md 2>&1; date', ['pr-guide']],
    ['head -c 900 "/s/pr-guide/SKILL.md" | cat -n', ['pr-guide']],
    ["cat /s/pr-guide/SKILL.md | sed -n '1,80p' | head -50", ['pr-guide']],
    ["sed -n -e '1,200p;200q' /s/pr-guide/SKILL.md; date", ['pr-guide']],
    ['sed 40q /s/pr-guide/SKILL.md; date', ['pr-guide']],
    ['date # not this: cat /s/review-exchange/SKILL.md\ncat /s/pr-guide/SKILL.md # nor /s/review-exchange/SKILL.md', ['pr-guide']],
    ['cat /s/a#b/pr-guide/SKILL.md; date', ['pr-guide']],
    ['cat /s/pr-guide/SKILL.md || true', ['pr-guide']],
    // Named, and not read, whatever the output shows.
    ["find / -ipath '*/review-exchange/SKILL.md' 2>/dev/null; date", []],
    ['ls -la /s/pr-guide/SKILL.md; wc -l /s/pr-guide/SKILL.md', []],
    ['grep -n name /s/pr-guide/SKILL.md; date', []],
    ['cat /s/pr-guide/SKILL.md | grep name:', []],
    ['cat /s/pr-guide/SKILL.md | tr a b | grep name:', []],
    ["cat /s/pr-guide/SKILL.md | sed -n '/^name:/p'", []],
    ["cat /s/pr-guide/SKILL.md | awk '/^name:/'", []],
    ["sed -n '/^name:/p' /s/pr-guide/SKILL.md", []],
    ["sed -n '/^name:/,/^desc/p' /s/pr-guide/SKILL.md; date", []],
    ["sed -n -e '/^name:/p' /s/pr-guide/SKILL.md", []],
    ['cat /dev/null # cat /s/pr-guide/SKILL.md', []],
    ['echo "then cat /s/pr-guide/SKILL.md"; date', []],
    ['cat notes.md > /s/pr-guide/SKILL.md; date', []],
    ['cat /s/pr-guide/SKILL.md > /tmp/copy; date', []],
    ["sed -i 's/a/b/' /s/pr-guide/SKILL.md; date", []],
    ['cat /s/*/SKILL.md; date', []],
  ];
  const shown = { aggregated_output: heads('pr-guide', 'review-exchange') };
  for (const [cmd, want] of read) assert.deepEqual(names(unparsed(cmd, shown)), want, cmd);
  assert.deepEqual(names(ran('cat ~/s/pr-guide/SKILL.md; date', [], shown)), ['pr-guide'], 'a command Codex says nothing of');
  assert.deepEqual(names(unparsed('nl -ba /s/pr-guide/SKILL.md; date', { aggregated_output: '     1\t---\n     2\tname: pr-guide\n' })), ['pr-guide'], 'with its lines numbered');
  // A later part of the line failed.
  assert.deepEqual(names(unparsed('cat /s/pr-guide/SKILL.md; find /none', { status: 'failed', exit_code: 1, ...shown })), ['pr-guide']);
});

test('an exit status of 0 shows a read only where it is the reader\'s own', () => {
  // The output is not looked at: Codex may keep it cut short.
  for (const cmd of ['cat /s/pr-guide/SKILL.md', 'git status && cat /s/pr-guide/SKILL.md', 'cat /s/pr-guide/SKILL.md && date;']) assert.deepEqual(names(unparsed(cmd)), ['pr-guide'], cmd);
  // Nothing was shown: a range past the end of the file.
  assert.deepEqual(names(unparsed("sed -n '900,950p' /s/pr-guide/SKILL.md", { aggregated_output: '' })), []);
  const missing = 'cat: /missing/pr-guide/SKILL.md: No such file or directory\n';
  for (const [cmd, output] of [
    ['cat /missing/pr-guide/SKILL.md 2>/dev/null || true', ''],
    ['cat /missing/pr-guide/SKILL.md; date', missing],
    ['cat /missing/pr-guide/SKILL.md | head -5', missing],
    ['cat /missing/pr-guide/SKILL.md &', ''],
    ['cat /missing/pr-guide/SKILL.md\ntrue', missing],
  ] as const) assert.deepEqual(names(unparsed(cmd, { aggregated_output: output })), [], cmd);
  // Codex's own reading may give each part of a line apart: a read, and what its output goes to.
  const path = '/s/pr-guide/SKILL.md';
  const parts = [{ type: 'read', cmd: `cat ${path}`, name: 'SKILL.md', path }, { type: 'unknown', cmd: 'wc -l' }];
  assert.deepEqual(names(ran(`cat ${path} | wc -l`, parts, { aggregated_output: '17\n' })), []);
  assert.deepEqual(names(ran(`cat ${path} | grep name:`, [parts[0]!, { type: 'search', cmd: 'grep name:' }], { aggregated_output: 'name: pr-guide\n' })), []);
});

test('a script that names a skills server\'s tool and the skill, and calls neither, is no use of it', () => {
  // How Codex 0.179 calls tools: a script, whose nested calls the rollout records as items of their own.
  const script = (input: string) => JSON.stringify({ timestamp: '2026-12-31T10:00:00.000Z', type: 'response_item', payload: { type: 'custom_tool_call', id: 'ctc_1', call_id: 'call_1', name: 'exec', status: 'completed', input } });
  assert.deepEqual(names(script("text(ALL_TOOLS.filter(x=>x.name.endsWith('skill_catalog')));text((await tools.exec_command({cmd:'find / -ipath \"*/review-exchange/SKILL.md\"'})).output)")), []);
  assert.deepEqual(names(script("text(ALL_TOOLS.find(t=>t.name.endsWith('__review_exchange')).description)")), [], 'it reads the tool\'s entry in the list of tools');
  assert.deepEqual(names(script('text(await tools.mcp__skills__review_exchange({}))')), [], 'the call it makes is counted from its own record, once');
  const nested = JSON.stringify({ timestamp: '2026-12-31T10:00:01.000Z', type: 'event_msg', payload: { type: 'item_completed', item: { type: 'McpToolCall', id: 'exec-2', server: 'skills', tool: 'review-exchange', arguments: {}, status: 'completed' } } });
  assert.deepEqual(codexSkillUses(nested), [{ skill: 'review-exchange', how: 'observed', source: 'rollout:exec-2', at: '2026-12-31T10:00:01.000Z' }]);
});

test('templates: a saved one without the new fields keeps working; docs is Codex writing, Claude as editor', () => {
  const db = openDb(':memory:');
  // A template saved before labels, charter, and skills existed.
  setSetting(db, 'template:old', JSON.stringify({ author: { harness: 'claude', model: '', permission: '' }, reviewer: { harness: 'codex', model: 'm', permission: '' } }));
  const old = getTemplate(db, 'old');
  assert.equal(describeTemplate(old), 'author claude, reviewer codex (model m)');
  assert.equal(roleLabel(old, 'reviewer'), 'reviewer');
  const docs = getTemplate(db, 'docs');
  assert.equal(docs.author?.harness, 'codex');
  assert.equal(docs.reviewer?.harness, 'claude');
  assert.equal(roleLabel(docs, 'reviewer'), 'editor');
  assert.match(describeTemplate(docs), /^author codex, editor \(reviewer\) claude; docs task/);
  // Saving over docs changes harnesses and keeps what the template is for.
  saveTemplate(db, 'docs', { author: { harness: 'fake', model: '', permission: '' }, reviewer: { harness: 'fake', model: '', permission: '' } });
  const saved = getTemplate(db, 'docs');
  assert.equal(saved.author?.harness, 'fake');
  assert.equal(saved.charter, BUILTIN_TEMPLATES['docs']!.charter);
  assert.equal(saved.labels?.reviewer, 'editor');
  assert.throws(() => checkSkills({ author: [{ work: 'poetry', skill: 'x', when: 'always' }] }), /names work poetry/);
  assert.throws(() => checkSkills({ editor: [] }), /names role editor/);
});

const FIRST = { id: 3, revision: 'c0ffee', commit: 'c0ffee', inputs: [], note: '' };

test('the charter says what blocks a docs review and what is a note, and runs reader trials in the first round, then only where one is due', () => {
  const c = BUILTIN_TEMPLATES['docs']!.charter!;
  assert.doesNotMatch(c, /Every point where the reader got stuck, guessed/, 'a right guess is no longer a finding by itself');
  assert.doesNotMatch(c, /Before a converged round, run a reader trial/);
  assert.match(c, /Findings block; notes do not\./);
  assert.match(c, /a reader did not reach a goal; a reader did something wrong or risky, or would have; the docs say something false, or contradict themselves/);
  assert.match(c, /Where a wrong guess can lose work, as in recovery, deletion, ending a process, or a forced push, every guess is a finding, right or not\./);
  assert.match(c, /A guess you cannot show to be right against the source is a finding too\./);
  assert.match(c, /A round with notes and no findings converges\./);
  assert.match(c, /A note must be safe to take or leave by itself\./);
  assert.match(c, /Put edits that depend on each other, such as a heading and the links to it, in one note/);
  assert.match(c, /In your first round, run one for each stated reader goal, at most three per round/);
  assert.match(c, /In a later round, run a trial only for a goal no trial has covered yet, one whose last trial failed, or one whose section changed in substance since/);
  assert.match(c, /Before you converge, every goal needs a trial it passed on text that has not changed in substance since\./);
  assert.match(c, /Author\. Answer each finding\. A note is yours to take or leave/);
});

test('a docs task\'s review request says notes do not block, and its findings prompt that a note may be left; a pair task\'s say neither', () => {
  const part = { role: 'reviewer' as const, agentName: 'claude-reviewer', worktree: '/w', context: [] };
  const ask = firstReviewPrompt({ ...taskCtx, docs: docsCtx }, part, FIRST);
  assert.match(ask, /List what blocks under "## Findings" and what does not under "## Notes", as the charter in your briefing says: a round with notes and no findings is converged\./);
  assert.doesNotMatch(firstReviewPrompt(taskCtx, part, FIRST), /## Notes/);
  const back = { id: 4, round: 1, commit: 'c0ffee', reviewer: 'claude-reviewer' };
  assert.match(findingsPrompt({ ...taskCtx, docs: docsCtx }, { ...part, role: 'author' }, back), /A note is yours to take or leave: say in one line which you took\./);
  assert.doesNotMatch(findingsPrompt(taskCtx, { ...part, role: 'author' }, back), /note is yours/);
});

const prefs = resolvePrefs([{ layer: 'global', scope: '', key: 'skills.prose', value: 'house-prose' }]);
const docsCtx = {
  labels: { reviewer: 'editor' }, charter: BUILTIN_TEMPLATES['docs']!.charter!, readers: ['a new user who wants to run a first review exchange'],
  tracked: [{ name: 'callboard', repo: '/w/callboard', rev: 'e6732e2'.padEnd(40, '0'), paths: ['src'], worktrees: { reviewer: '/w/callboard/.callboard-worktrees/track-docs-1-reviewer' } }],
  skills: { author: resolveSkills(DOCS_SKILLS.author, prefs), reviewer: resolveSkills(DOCS_SKILLS.reviewer, prefs) }, textOnly: true,
};
const taskCtx = { taskId: 'docs.1', title: 'Tutorial', initiative: 'Docs', goal: '', branch: 'docs/tutorial', base: 'main', brief: 'Build a tutorial for the CLI.', prefs, journal: true };

test('a docs briefing carries the charter, readers, read-only tracked worktrees, and each role\'s skills', () => {
  const editor = briefing({ ...taskCtx, docs: docsCtx }, { role: 'reviewer', agentName: 'claude-reviewer', worktree: '/w', context: [] });
  assert.match(editor, /^You are the reviewer on Callboard task docs\.1/);
  assert.match(editor, /On this task the reviewer is called the editor\. The review exchange still uses the role names: pass --role reviewer/);
  assert.match(editor, /User-facing text in code, such as CLI output, help text, and error messages, is software authorship/);
  assert.match(editor, /Reader trials\. In your first round/);
  assert.match(editor, /- a new user who wants to run a first review exchange/);
  assert.match(editor, /- callboard@e6732e2 \(e6732e20+\) at \/w\/callboard\/\.callboard-worktrees\/track-docs-1-reviewer; the docs describe src/);
  assert.match(editor, /Skills for you, the editor:\n- house-prose \(prose; the developer's preference, in place of technical-prose\): always\n- sweep-comments \(code comments\): when code comments changed/);
  assert.doesNotMatch(editor, /sharable-artifact \(/);
  const author = briefing({ ...taskCtx, docs: docsCtx }, { role: 'author', agentName: 'codex-author', worktree: '/w', context: [] });
  assert.match(author, /- sweep-comments \(code comments\): always, for a round that changes code comments/);
  assert.match(author, /- architecture-diagram \(diagrams\): when a structure or runtime diagram is created or materially changed/);
  assert.match(author, /- sharable-artifact \(HTML pages\): when an HTML page is created or revised/);
  assert.match(author, /declare it on one line of your round \(or of the --note of callboard submit\)/);
  // The PR body is drafted at convergence, so the line is in the prompt that asks for it, not in the briefing.
  assert.doesNotMatch(author, /The PR body of this docs task/);
  assert.doesNotMatch(editor, /The PR body of this docs task/);
  const body = convergedPrompt({ ...taskCtx, docs: docsCtx }, { id: 7, round: 2, commit: 'c0ffee', reviewer: 'claude-editor', stage: 'pr-body', journal: 'none', bodyFile: '/w/pr-bodies/docs.md' });
  assert.match(body, /1\. Draft the PR body with the [\w:.-]+ skill, and write it to \/w\/pr-bodies\/docs\.md\. Keep it outside the repository, so it is not committed\. Whatever else the skill says, the body opens with "## TL;DR"[^\n]* The PR body of this docs task states what the docs were checked against, in one line: Checked against callboard@e6732e2\.\n2\. /);
  assert.doesNotMatch(convergedPrompt(taskCtx, { id: 7, round: 2, commit: 'c0ffee', reviewer: 'r', stage: 'pr-body', journal: 'none' }), /checked against/);
  // A converged round whose notes give exact text: the author may take them first, with no review.
  const noted = convergedPrompt({ ...taskCtx, docs: docsCtx }, { id: 7, round: 2, commit: 'c0ffee', reviewer: 'claude-editor', stage: 'pr-body', journal: 'none', bodyFile: '/w/pr.md', notes: true });
  assert.match(noted, /Before that, you may take notes of round 2 that give exact text\. Apply each note you take in all its pairs, word for word, in one commit that changes nothing else, and submit it with no --note: callboard submit --task \S+ --revision HEAD\nCallboard checks that commit itself, and the convergence stands\. Anything else in it sends it to the editor\./);
  assert.doesNotMatch(body, /you may take notes/);
  assert.match(author, /- callboard@e6732e2 \(e6732e20+\); the docs describe src/, 'no worktree of the author is listed before it launches');
  // A pair task's briefing has no docs section.
  const pair = briefing(taskCtx, { role: 'author', agentName: 'claude-author', worktree: '/w', context: [] });
  assert.doesNotMatch(pair, /docs task|Tracked repositories|Skills for you/);
});

const author: Assigned = { participantId: 'd.author', agentName: 'codex-author', profile: '/p', harness: 'codex' };
const editor: Assigned = { participantId: 'd.reviewer', agentName: 'claude-reviewer', profile: '/p', harness: 'claude' };
const round = (n: number, role: string, verdict: Round['verdict'], commit: string): Round =>
  ({ n, agent: role === 'author' ? 'codex-author' : 'claude-reviewer', role, verdict, branch: 'b', base: 'main', commit, mergeBase: 'm', repliesTo: null, written: '', body: '', hash: String(n) });
const sub = { id: 1, revision: 'c1', commit: 'c1', roundsBefore: 0 };

test('a failed docs check holds the editor\'s convergence until accepted; sent back, it is a turn', () => {
  const rounds = [round(1, 'reviewer', 'converged', 'c1')];
  const input = { rounds, author, reviewer: editor, submission: sub, submissions: [sub], openQuestions: [] };
  assert.equal(predict(input).next, 'converged');
  const block: DocsBlock = { kind: 'behavior-change', subject: 'c1', reason: 'commit c1 changes behavior (code or configuration)', detail: 'src/a.ts: changes code', returnTo: null, note: null };
  const held = predict({ ...input, docs: [block] });
  assert.ok(held.next === 'waiting-on-yao' && held.why === 'docs-check', JSON.stringify(held));
  assert.match(held.reason, /round 1 converged, but commit c1 changes behavior \(code or configuration\)/);
  const back = predict({ ...input, docs: [{ ...block, returnTo: 'author' }] });
  assert.ok(back.next === 'author' && back.kind === 'docs-return' && back.trigger === 'docs-return:behavior-change:c1', JSON.stringify(back));
  const skills = predict({ ...input, docs: [{ ...block, kind: 'skills', subject: 'round:1', returnTo: 'reviewer' }] });
  assert.ok(skills.next === 'reviewer' && skills.kind === 'docs-return');
});

function world(t: Parameters<typeof tempDir>[0]): { db: DB; repo: string; git: (...a: string[]) => string; commit: (files: Record<string, string>) => string } {
  const repo = join(tempDir(t), 'target');
  mkdirSync(repo);
  const git = (...a: string[]) => execFileSync('git', a, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 't@example.invalid');
  git('config', 'user.name', 'T');
  const commit = (files: Record<string, string>) => {
    for (const [f, text] of Object.entries(files)) {
      mkdirSync(dirname(join(repo, f)), { recursive: true });
      writeFileSync(join(repo, f), text);
    }
    git('add', '-A');
    git('commit', '-qm', 'c');
    return git('rev-parse', 'HEAD');
  };
  commit({ 'src/a.ts': 'export const a: number = 1; // one\n', 'src/b.py': 'x = 1  # one\n', 'README.md': '# R\n' });
  git('checkout', '-qb', 'docs/x');
  const db = openDb(':memory:');
  run(db, "INSERT INTO clients (name) VALUES ('c')");
  run(db, "INSERT INTO initiatives (id, name, client, created_at) VALUES ('d', 'D', 'c', 'now')");
  run(db, "INSERT INTO tasks (id, initiative_id, repo, branch, base, created_at, template) VALUES ('d.1', 'd', ?, 'docs/x', 'main', 'now', 'docs')", repo);
  return { db, repo, git, commit };
}

test('the behavior-change check passes documentation and comments, and lists the hunks that change code', (t) => {
  const w = world(t);
  const task = q.task(w.db, 'd.1')!;
  const ok = w.commit({ 'README.md': '# R\n\nMore.\n', 'docs/guide.md': 'guide\n', 'src/b.py': 'x = 1  # the first\n' });
  const r1 = checkTextOnly(w.db, task, ok);
  assert.equal(r1.ok, 1, r1.detail);
  const bad = w.commit({ 'src/b.py': 'x = 2  # the first\n', 'package.json': '{}\n' });
  const r2 = checkTextOnly(w.db, task, bad);
  assert.equal(r2.ok, 0);
  assert.match(r2.detail, /src\/b\.py: changes code, not only comments\n  @@ -1 \+1 @@\n  -x = 1  # one\n  \+x = 2  # the first/);
  assert.match(r2.detail, /package\.json: not documentation, and not a source file/);
  assert.equal(checkTextOnly(w.db, task, bad).at, r2.at, 'cached by commit');
});

test('with typescript in the target repository, scripts are compared by transpiling with comments removed', (t) => {
  let tsDir: string;
  try {
    tsDir = dirname(createRequire(import.meta.url).resolve('typescript/package.json'));
  } catch {
    t.skip('typescript is not installed');
    return;
  }
  const w = world(t);
  mkdirSync(join(w.repo, 'node_modules'));
  symlinkSync(tsDir, join(w.repo, 'node_modules', 'typescript'));
  writeFileSync(join(w.repo, '.git', 'info', 'exclude'), 'node_modules\n');
  assert.ok(hasTypescript(w.repo));
  const task = q.task(w.db, 'd.1')!;
  const comment = w.commit({ 'src/a.ts': '/** The answer. */\nexport const a: number = 1; // one\n' });
  const r1 = checkTextOnly(w.db, task, comment);
  assert.equal(r1.ok, 1, r1.detail);
  assert.match(r1.detail, /scripts compared by transpiling/);
  const code = w.commit({ 'src/a.ts': '/** The answer. */\nexport const a: number = 2; // one\n' });
  const r2 = checkTextOnly(w.db, task, code);
  assert.equal(r2.ok, 0);
  assert.match(r2.detail, /src\/a\.ts: changes code: its transpiled output differs/);
});

test('an acceptance of behavior changes carries forward: later commits are covered until one changes a file outside the accepted set, which alone is listed', (t) => {
  const w = world(t);
  const task = q.task(w.db, 'd.1')!;
  w.git('checkout', '-q', 'main');
  w.commit({ 'src/c.py': 'c = 1\n', 'package.json': '{}\n', 'src/d.js': 'console.log("side effect");\n' });
  w.git('checkout', '-qB', 'docs/x');
  // What attention lists for a converged commit, and whether it holds.
  const open = (commit: string) => openChecks(w.db, task, [round(1, 'reviewer', 'converged', commit)]).filter((c) => c.kind === 'behavior-change');
  const first = w.commit({ 'src/c.py': 'c = 2\n', 'package.json': '{"a": 1}\n' });
  assert.deepEqual(open(first).map((c) => c.subject), [first]);
  assert.deepEqual(decideDocs(w.db, task, 'behavior-change', 'accept', null, { rounds: [round(1, 'reviewer', 'converged', first)], submissions: [] }),
    [`d.1: accepted the behavior changes in commit ${first.slice(0, 7)}; recorded with your decision, and they no longer hold the editor's convergence.`]);
  assert.deepEqual(open(first), []);
  // A docs-only commit: the same files change behavior, still covered.
  const docs = w.commit({ 'README.md': '# R\n\nMore.\n' });
  assert.equal(checkTextOnly(w.db, task, docs).ok, 0);
  assert.deepEqual(open(docs), []);
  assert.equal(decisionOf(w.db, 'd.1', 'behavior-change', docs)?.decision, 'accept');
  // A commit that changes an accepted file again: covered too.
  const again = w.commit({ 'src/c.py': 'c = 3\n', 'package.json': '{"a": 2}\n' });
  assert.deepEqual(open(again), []);
  // A file outside the accepted set: the item comes back, listing only that file.
  const fresh = w.commit({ 'src/d.js': '/*\nconsole.log("side effect");\n*/\n' });
  const [item] = open(fresh);
  assert.ok(item, 'the new file brings the item back');
  assert.match(item.detail, /^src\/d\.js: changes code, not only comments\n/);
  assert.doesNotMatch(item.detail, /src\/c\.py|package\.json/);
  assert.match(item.detail, /\n\(2 more files you accepted earlier left out\)$/);
  assert.match(checkTextOnly(w.db, task, fresh).detail, /^package\.json: [^]*\nsrc\/c\.py: [^]*\nsrc\/d\.js: /, 'the check itself still lists every file');
  assert.equal(decisionOf(w.db, 'd.1', 'behavior-change', fresh), null);
  // Rejected, it goes back to the author with only the new file.
  assert.match(decideDocs(w.db, task, 'behavior-change', 'return', null, { rounds: [round(1, 'reviewer', 'converged', fresh)], submissions: [] })[0]!, /sent the behavior changes in commit [0-9a-f]{7} back to the author/);
  const [block] = docsBlocks(w.db, task, [round(1, 'reviewer', 'converged', fresh)], []);
  assert.equal(block!.returnTo, 'author');
  assert.doesNotMatch(block!.detail, /src\/c\.py/);
});

test('a check stored before its files were: decided, it keeps only the files its detail named; undecided, it is checked again from its commit', (t) => {
  const w = world(t);
  const task = q.task(w.db, 'd.1')!;
  w.git('checkout', '-q', 'main');
  w.commit({ 'src/c.py': 'c = 1\n' });
  w.git('checkout', '-qB', 'docs/x');
  const open = (commit: string) => openChecks(w.db, task, [round(1, 'reviewer', 'converged', commit)]).filter((c) => c.kind === 'behavior-change');
  // As an earlier version left them: no files, and a detail cut off after the first file.
  const legacy = (commit: string) => {
    const r = checkTextOnly(w.db, task, commit);
    run(w.db, 'UPDATE docs_checks SET problems = NULL, detail = ? WHERE subject = ?', `${r.detail.split('\n')[0]}\n  … (cut off)`, commit);
  };
  const stored = (commit: string) => ({ ...w.db.prepare("SELECT detail, problems FROM docs_checks WHERE kind = 'behavior-change' AND subject = ?").get(commit) });
  const first = w.commit({ 'src/c.py': 'c = 2\n', 'package.json': '{}\n' });
  legacy(first);
  const before = stored(first);
  run(w.db, "INSERT INTO docs_decisions (task_id, kind, subject, decision, note, at) VALUES ('d.1', 'behavior-change', ?, 'accept', 'fine', 'then')", first);
  // A later commit to the file the accepted detail named is covered.
  const json = w.commit({ 'package.json': '{"a": 1}\n' });
  assert.match(checkTextOnly(w.db, task, json).detail, /src\/c\.py/, 'the branch still changes src/c.py since its base');
  // src/c.py was past the cut, so you never saw it: it is listed, not covered.
  assert.equal(decisionOf(w.db, 'd.1', 'behavior-change', json), null);
  assert.match(open(json)[0]!.detail, /^src\/c\.py: changes code, not only comments\n[^]*\n\(1 more file you accepted earlier left out\)$/);
  // An undecided stored check is checked again: a new file past its cut is found and listed, with src/c.py.
  const added = w.commit({ 'src/z.py': 'z = 1\n' });
  legacy(added);
  assert.equal(decisionOf(w.db, 'd.1', 'behavior-change', added), null);
  assert.deepEqual(open(added)[0]!.detail.split('\n').filter((l) => /^\S/.test(l)), ['src/c.py: changes code, not only comments', 'src/z.py: a new source file with code in it', '(1 more file you accepted earlier left out)']);
  // The accepted row itself is never checked again or rewritten: it stays the record of what you decided.
  assert.deepEqual(stored(first), before);
  // A stored check whose commit is gone: its files cannot be known, so only your own decision covers it.
  run(w.db, "INSERT INTO docs_checks (task_id, kind, subject, ok, detail, at) VALUES ('d.1', 'behavior-change', ?, 0, 'package.json: not documentation', 'then')", 'f'.repeat(40));
  assert.equal(decisionOf(w.db, 'd.1', 'behavior-change', 'f'.repeat(40)), null);
});

test('an acceptance stored before files were covers only what it listed then, even when the check would now list more', (t) => {
  const w = world(t);
  const task = q.task(w.db, 'd.1')!;
  w.git('checkout', '-q', 'main');
  w.commit({ 'src/app.py': 'a = 1\n', 'config.json': '{}\n' });
  w.git('checkout', '-qB', 'docs/x');
  // The commit you accepted changed config.json and src/app.py; the check then listed only config.json
  // (as with TypeScript installed, which passed a type-only change that the comment lexer now flags).
  const accepted = w.commit({ 'config.json': '{"a": 1}\n', 'src/app.py': 'a = 1  # was typed\nb = 0\n' });
  run(w.db, "INSERT INTO docs_checks (task_id, kind, subject, ok, detail, at) VALUES ('d.1', 'behavior-change', ?, 0, 'config.json: not documentation, and not a source file whose comments Callboard can read', 'then')", accepted);
  run(w.db, "INSERT INTO docs_decisions (task_id, kind, subject, decision, note, at) VALUES ('d.1', 'behavior-change', ?, 'accept', NULL, 'then')", accepted);
  // A real runtime change to src/app.py later: not covered by that acceptance, and listed alone.
  const runtime = w.commit({ 'src/app.py': 'a = 2  # was typed\nb = 0\n' });
  assert.equal(decisionOf(w.db, 'd.1', 'behavior-change', runtime), null);
  const item = openChecks(w.db, task, [round(1, 'reviewer', 'converged', runtime)]).find((c) => c.kind === 'behavior-change')!;
  assert.match(item.detail, /^src\/app\.py: changes code, not only comments\n[^]*\(1 more file you accepted earlier left out\)$/);
});

test("an old acceptance of a file whose name holds ': ' and a reason's words covers that file, never the shorter name inside it", (t) => {
  const w = world(t);
  const task = q.task(w.db, 'd.1')!;
  w.git('checkout', '-q', 'main');
  w.commit({ 'config.json': '{}\n' });
  w.git('checkout', '-qB', 'docs/x');
  const long = 'config.json: changes code notes.txt.bak';
  const accepted = w.commit({ [long]: 'backup\n' });
  // As an earlier version stored and you accepted it: the detail line, with no files.
  run(w.db, "INSERT INTO docs_checks (task_id, kind, subject, ok, detail, at) VALUES ('d.1', 'behavior-change', ?, 0, ?, 'then')",
    accepted, `${long}: not documentation, and not a source file whose comments Callboard can read`);
  run(w.db, "INSERT INTO docs_decisions (task_id, kind, subject, decision, note, at) VALUES ('d.1', 'behavior-change', ?, 'accept', NULL, 'then')", accepted);
  // The backup changed again: covered, as the file you accepted.
  const again = w.commit({ [long]: 'backup 2\n' });
  assert.equal(checkTextOnly(w.db, task, again).ok, 0);
  assert.equal(decisionOf(w.db, 'd.1', 'behavior-change', again)?.decision, 'accept');
  // The backup reverted and the real config.json changed: not covered, and listed.
  w.git('rm', '-q', '--', long);
  const real = w.commit({ 'config.json': '{"a": 1}\n' });
  assert.equal(decisionOf(w.db, 'd.1', 'behavior-change', real), null);
  const item = openChecks(w.db, task, [round(1, 'reviewer', 'converged', real)]).find((c) => c.kind === 'behavior-change')!;
  assert.match(item.detail, /^config\.json: not documentation/);
});

test('an old acceptance of a commit that changes a file whose name holds a line break covers nothing', (t) => {
  const w = world(t);
  const task = q.task(w.db, 'd.1')!;
  w.git('checkout', '-qB', 'docs/x');
  // The name's second line reads as a line of its own in the stored detail, naming config.json.
  const odd = 'notes\nconfig.json';
  const accepted = w.commit({ [odd]: 'x\n', 'config.json': '{}\n' });
  run(w.db, "INSERT INTO docs_checks (task_id, kind, subject, ok, detail, at) VALUES ('d.1', 'behavior-change', ?, 0, ?, 'then')",
    accepted, `config.json: not documentation, and not a source file whose comments Callboard can read\n${odd}: not documentation, and not a source file whose comments Callboard can read`);
  run(w.db, "INSERT INTO docs_decisions (task_id, kind, subject, decision, note, at) VALUES ('d.1', 'behavior-change', ?, 'accept', NULL, 'then')", accepted);
  // The odd file removed, so only config.json is left to judge.
  w.git('rm', '-q', '--', odd);
  const later = w.commit({ 'config.json': '{"a": 1}\n' });
  assert.match(checkTextOnly(w.db, task, later).detail, /^config\.json: not documentation[^\n]*$/);
  assert.equal(decisionOf(w.db, 'd.1', 'behavior-change', later), null);
});

test('an old acceptance of a rename whose source name holds a line break covers nothing', (t) => {
  const w = world(t);
  const task = q.task(w.db, 'd.1')!;
  w.git('checkout', '-q', 'main');
  // The source's middle line reads, in the stored detail, as a reason for app.py.
  const source = 'notes\napp.py: changes code, not only comments\nold.py';
  w.commit({ [source]: 'def f():\n    return 1\n', 'app.py': 'a = 1\n' });
  w.git('checkout', '-qB', 'docs/x');
  w.git('mv', '--', source, 'module.py');
  // The rename, and a comment-only change to app.py, which the check passes.
  const accepted = w.commit({ 'app.py': 'a = 1  # one\n' });
  const listed = checkTextOnly(w.db, task, accepted).detail;
  assert.match(listed, /^module\.py: renamed from notes\napp\.py: changes code, not only comments\nold\.py, which changes how code finds it$/);
  // As an earlier version stored and you accepted it.
  run(w.db, "UPDATE docs_checks SET problems = NULL WHERE kind = 'behavior-change' AND subject = ?", accepted);
  run(w.db, "INSERT INTO docs_decisions (task_id, kind, subject, decision, note, at) VALUES ('d.1', 'behavior-change', ?, 'accept', NULL, 'then')", accepted);
  // The rename undone and app.py changed at runtime: app.py was never accepted.
  w.git('mv', '--', 'module.py', source);
  const later = w.commit({ 'app.py': 'a = 2  # one\n' });
  assert.match(checkTextOnly(w.db, task, later).detail, /^app\.py: changes code, not only comments\n/);
  assert.equal(decisionOf(w.db, 'd.1', 'behavior-change', later), null);
});

test('deleting the last source file does not switch the check off', (t) => {
  const w = world(t);
  const task = q.task(w.db, 'd.1')!;
  w.git('rm', '-q', 'src/a.ts', 'src/b.py');
  w.git('commit', '-qm', 'remove the code');
  const r = checkTextOnly(w.db, task, w.git('rev-parse', 'HEAD'));
  assert.equal(r.ok, 0);
  assert.match(r.detail, /src\/a\.ts: a deleted source file that had code in it/);
});

test('a changed tracked worktree is named by the role label its session pane shows: the docs editor, not the reviewer', (t) => {
  const w = world(t);
  const task = q.task(w.db, 'd.1')!;
  const path = join(dirname(w.repo), 'tracked');
  w.git('worktree', 'add', '-q', '--detach', path, 'main');
  run(w.db, "INSERT INTO participants (id, task_id, role, harness, worktree, agent_name) VALUES ('d.1.reviewer', 'd.1', 'reviewer', 'claude', '', 'claude-reviewer')");
  run(w.db, 'INSERT INTO tracked (task_id, repo, pinned) VALUES (?, ?, ?)', 'd.1', w.repo, w.git('rev-parse', 'main'));
  run(w.db, 'INSERT INTO tracked_worktrees (participant_id, repo, path, rev, created) VALUES (?, ?, ?, ?, 1)', 'd.1.reviewer', w.repo, path, w.git('rev-parse', 'main'));
  writeFileSync(join(path, 'NOTES.md'), 'scratch\n');
  // The [docs-scope] item prints this detail as it is.
  assert.equal(checkScope(w.db, task, 'S1')?.detail, `target worktree of the editor at ${path}: 1 changed or untracked path: NOTES.md`);
  assert.ok(docsShow(w.db, task, true).includes(`      editor: ${path}`), 'docs show lists the worktree under the same name');
});

test('a docs task that tracks nothing records its convergence, so the developer can record a read', (t) => {
  const w = world(t);
  assert.equal(lastChecked(w.db, 'd.1'), null);
  recordChecked(w.db, q.task(w.db, 'd.1')!, 1);
  assert.equal(lastChecked(w.db, 'd.1'), 1);
});

test('a target with no source file is not a code repository, so the check does not apply', (t) => {
  const w = world(t);
  w.git('rm', '-q', 'src/a.ts', 'src/b.py');
  w.git('commit', '-qm', 'docs only');
  w.git('branch', '-f', 'main');
  const task = q.task(w.db, 'd.1')!;
  const c = w.commit({ 'site.json': '{}\n', 'index.html': '<p>hi</p>\n' });
  assert.equal(checkTextOnly(w.db, task, c).ok, 1);
});

test('a docs branch started from origin\'s base, ahead of a stale local base, is checked from where it started: code origin merged since is not its change (I238)', (t) => {
  const w = world(t);
  // origin's main has a code change merged by another PR; the local main is behind it.
  const origin = join(tempDir(t), 'origin.git');
  w.git('checkout', '-q', 'main');
  execFileSync('git', ['clone', '-q', '--bare', w.repo, origin], { stdio: 'ignore' });
  w.git('remote', 'add', 'origin', origin);
  w.commit({ 'src/b.py': 'x = 2  # one\n' });
  w.git('push', '-q', 'origin', 'main');
  w.git('fetch', '-q', 'origin');
  w.git('reset', '-q', '--hard', 'HEAD~1');
  // The docs branch starts from origin's tip, as a start makes it, and changes only documentation.
  w.git('checkout', '-q', '-B', 'docs/x', 'origin/main');
  const docs = w.commit({ 'README.md': '# R\n\nMore.\n' });
  const r = checkTextOnly(w.db, q.task(w.db, 'd.1')!, docs);
  assert.equal(r.ok, 1, r.detail);
});
