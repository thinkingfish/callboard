import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { EXIT_CONFIRM_KEY, agyStartupError, agyTranscript, agyTurns, buildLaunch, confirmStartup, exitConfirmation, extractNonces, findAgyTranscript, isHarnessInternal, judgePrompts, judgeThread, profileSelection, queuedAt, rolloutSource, sessionTempDir, takenAt, unjudgedFrom } from '../src/adapters/harness.ts';
import { TOO_NARROW, TMUX_COMMAND_MAX, TmuxAdapter, stripSgr, inputBoxText } from '../src/adapters/tmux.ts';
import { briefingFileOf } from '../src/core/prompts.ts';
import { tempDir } from './helpers.ts';

test('Claude default profile is selected by leaving CLAUDE_CONFIG_DIR unset', () => {
  assert.deepEqual(profileSelection('claude', join(homedir(), '.claude')).env, {});
  assert.deepEqual(profileSelection('claude', '/p/claude-workspace').env, { CLAUDE_CONFIG_DIR: '/p/claude-workspace' });
  assert.deepEqual(profileSelection('codex', join(homedir(), '.codex')).env, { CODEX_HOME: join(homedir(), '.codex') });
});

test('launch command scrubs inherited profile variables and carries the nonce', () => {
  const cmd = buildLaunch({
    launchId: 7, participantId: 't.1.reviewer', taskId: 't.1', harness: 'codex', model: 'm', permissionMode: 'workspace-write/on-request',
    worktree: '/w', repoRoot: '/r', profile: '/p/codex', sessionId: null, briefing: 'brief', briefingFile: null, callboardBin: '/cb/bin/callboard', callboardHome: '/h', tmpDir: '/t',
  });
  assert.ok(cmd.unset.includes('CLAUDE_CONFIG_DIR') && cmd.unset.includes('CODEX_HOME'));
  assert.equal(cmd.env['CODEX_HOME'], '/p/codex');
  // TMPDIR is set, so Callboard knows where the session keeps its temp files.
  assert.equal(cmd.env['TMPDIR'], '/t');
  assert.deepEqual(cmd.argv.slice(-1), ['[callboard launch L7]\nbrief']);
  assert.ok(cmd.argv.includes('-s') && cmd.argv.includes('workspace-write') && cmd.argv.includes('on-request'));
  assert.ok(cmd.argv.some((a) => a.startsWith('notify=["/cb/bin/callboard","hook","codex","--launch","7"]')));
  assert.equal(cmd.env['CALLBOARD_HOME_ID'], undefined, 'none given');
  const withId = buildLaunch({
    launchId: 7, participantId: 't.1.reviewer', taskId: 't.1', harness: 'codex', model: 'm', permissionMode: 'workspace-write/on-request',
    worktree: '/w', repoRoot: '/r', profile: '/p/codex', sessionId: null, briefing: 'brief', briefingFile: null, callboardBin: '/cb/bin/callboard', callboardHome: '/h', tmpDir: '/t',
    homeId: 'the-home-id',
  });
  // The home's identity, which the session's test runs record: a path could name another home later.
  assert.deepEqual([withId.env['CALLBOARD_HOME'], withId.env['CALLBOARD_HOME_ID'], withId.env['CALLBOARD_TASK']], ['/h', 'the-home-id', 't.1']);
});

test('Claude Code keeps a session\'s temp files under its worktree slug; Codex keeps none', () => {
  const uid = process.getuid?.() ?? 0;
  assert.equal(sessionTempDir('claude', '/tmp', '/home/u/w/repo/.callboard-worktrees/x-author', 'abc'),
    `/tmp/claude-${uid}/-home-u-w-repo--callboard-worktrees-x-author/abc`);
  assert.equal(sessionTempDir('codex', '/tmp', '/w', 'abc'), null);
  assert.equal(sessionTempDir('claude', '/tmp', '/w', null), null);
});

test('startup confirmation requires the transcript under the bound profile', () => {
  const ev = [{ event: 'SessionStart', sessionId: 's1', transcriptPath: '/other/projects/x/s1.jsonl', nonces: [] }];
  const r = confirmStartup('claude', '/p/claude', 1, 's1', ev);
  assert.ok(r && 'mismatch' in r && /not under profile \/p\/claude/.test(r.mismatch));
  const ok = confirmStartup('claude', '/p/claude', 1, 's1', [{ ...ev[0]!, transcriptPath: '/p/claude/projects/x/s1.jsonl' }]);
  assert.ok(ok && 'sessionId' in ok && ok.sessionId === 's1');
  const wrong = confirmStartup('claude', '/p/claude', 1, 's2', [{ ...ev[0]!, transcriptPath: '/p/claude/projects/x/s1.jsonl' }]);
  assert.ok(wrong && 'mismatch' in wrong);
});

test('a Codex rollout says whose thread it is from its first line, however long; one not written whole is unknown', (t) => {
  const dir = tempDir(t);
  const f = (name: string, text: string) => {
    writeFileSync(join(dir, name), text);
    return join(dir, name);
  };
  const meta = (source: unknown, pad = '') => JSON.stringify({ type: 'session_meta', payload: { id: 'x', source, base_instructions: pad } });
  assert.equal(rolloutSource(f('s.jsonl', `${meta('cli')}\n{}\n`)), 'session');
  assert.equal(rolloutSource(f('g.jsonl', `${meta({ subagent: { other: 'guardian' } })}\n`)), 'subagent');
  // A header over 1 MiB, as long base instructions make it, is still read whole.
  assert.equal(rolloutSource(f('big.jsonl', `${meta({ subagent: { thread_spawn: { parent_thread_id: 'p', depth: 1 } } }, 'x'.repeat(3 << 20))}\n`)), 'subagent');
  assert.equal(rolloutSource(f('partial.jsonl', meta('cli').slice(0, 40))), 'unknown', 'its first line not written whole');
  assert.equal(rolloutSource(f('empty.jsonl', '')), 'unknown');
  assert.equal(rolloutSource(f('other.jsonl', '{"type":"event_msg"}\n')), 'unknown', 'a first line that is not session_meta');
  assert.equal(rolloutSource(join(dir, 'missing.jsonl')), 'unknown');
});

test('nonces are extracted without keeping prompt text', () => {
  assert.deepEqual(extractNonces('x [callboard handoff H12] y [callboard launch L3]'), ['[callboard handoff H12]', '[callboard launch L3]']);
  // A prompt relayed by hand from callboard relay show is Callboard's, not typed.
  assert.deepEqual(extractNonces('[callboard shadow relay]\nReview request'), ['[callboard shadow relay]']);
  assert.deepEqual(extractNonces('what does the retry budget cover?'), []);
});

// Shapes captured from Claude Code 2.1.332 transcripts (paths shortened).
const TASK_NOTE = '<task-notification>\n<task-id>beuebqk6x</task-id>\n<tool-use-id>toolu_019A</tool-use-id>\n<output-file>/tmp/x/tasks/beuebqk6x.output</output-file>\n<status>completed</status>\n<summary>Background command "npm run check" completed (exit code 0)</summary>\n</task-notification>';
const AGENT_MSG = '<agent-message from="a4d1044c56821717a">\n[Subagent hand-back] The text below is the final report of a subagent. The report follows:\n  pong\n</agent-message>';

test('harness-internal prompts are told apart from typed ones', () => {
  assert.equal(isHarnessInternal(TASK_NOTE), true);
  assert.equal(isHarnessInternal(`\n  ${TASK_NOTE}\n`), true, 'leading and trailing whitespace');
  assert.equal(isHarnessInternal(AGENT_MSG), true);
  assert.equal(isHarnessInternal(`${TASK_NOTE}\n${AGENT_MSG}\n${TASK_NOTE}`), true, 'several blocks in one prompt');
  // Anything else in the prompt may have been typed.
  assert.equal(isHarnessInternal(`${TASK_NOTE}\nAlso, what changed in draft.md?`), false, 'text after the block');
  assert.equal(isHarnessInternal(`Look at this: ${TASK_NOTE}`), false, 'text before the block');
  assert.equal(isHarnessInternal(`${TASK_NOTE}\nwait\n${TASK_NOTE}`), false, 'text between blocks');
  assert.equal(isHarnessInternal('<task-notification>\n<status>completed</status>'), false, 'unclosed block');
  assert.equal(isHarnessInternal('<agent-message>hi</agent-message>'), false, 'no sender');
  assert.equal(isHarnessInternal('<task-notification-ish>x</task-notification>'), false);
  assert.equal(isHarnessInternal('what does the retry budget cover?'), false);
  assert.equal(isHarnessInternal('   '), false);
});

test('prompts are judged one by one, keeping only nonces and flags', () => {
  assert.deepEqual(judgePrompts([TASK_NOTE]), { nonces: [], typed: false, internal: true });
  assert.deepEqual(judgePrompts([`${TASK_NOTE}\nAnd one more thing`]), { nonces: [], typed: true, internal: false });
  assert.deepEqual(judgePrompts(['[callboard handoff H2]\nFindings ...', TASK_NOTE]), { nonces: ['[callboard handoff H2]'], typed: false, internal: true });
  assert.deepEqual(judgePrompts([TASK_NOTE, 'typed beside it']), { nonces: [], typed: true, internal: true });
  // A notification quoting a nonce (a background grep, say) is not Callboard's prompt arriving.
  assert.deepEqual(judgePrompts([TASK_NOTE.replace('npm run check', 'grep [callboard handoff H7] log')]), { nonces: [], typed: false, internal: true });
  assert.deepEqual(judgePrompts([]), { nonces: [], typed: false, internal: false });
});

test('a Codex thread\'s messages are judged one by one, each with a hash chained over the messages before it', () => {
  const turn1 = ['[callboard launch L1]\nYou are the reviewer ...', 'what does the retry budget cover?'];
  const turn2 = [...turn1, '[callboard handoff H2]\nFindings ...'];
  const a = judgeThread(turn1);
  const b = judgeThread(turn2);
  assert.deepEqual(a.map(({ chain: _, ...j }) => j), [
    { nonces: ['[callboard launch L1]'], typed: false, internal: false },
    { nonces: [], typed: true, internal: false },
  ]);
  assert.deepEqual(b[2], { nonces: ['[callboard handoff H2]'], typed: false, internal: false, chain: b[2]!.chain });
  // The same thread gives the same chain; each hash is 16 hex digits and carries no text.
  assert.deepEqual(b.slice(0, 2), a);
  assert.ok(b.every((m) => /^[0-9a-f]{16}$/.test(m.chain)));
  // A hash covers the messages before it: the same message after different ones hashes differently.
  assert.notEqual(judgeThread(['other', turn1[1]!])[1]!.chain, a[1]!.chain);
  assert.notEqual(judgeThread(['x', 'x'])[1]!.chain, judgeThread(['x', 'x'])[0]!.chain);
  assert.deepEqual(judgeThread([]), []);
});

test('only a Codex thread\'s messages past those judged are new; a shorter or different thread is judged again', () => {
  const chain = judgeThread(['a', 'b', 'c']).map((m) => m.chain);
  assert.deepEqual(unjudgedFrom(undefined, chain), { from: 0, rejudged: false }, 'nothing judged yet');
  assert.deepEqual(unjudgedFrom({ judged: 0, head: '' }, chain), { from: 0, rejudged: false });
  assert.deepEqual(unjudgedFrom({ judged: 2, head: chain[1]! }, chain), { from: 2, rejudged: false });
  assert.deepEqual(unjudgedFrom({ judged: 3, head: chain[2]! }, chain), { from: 3, rejudged: false }, 'a turn with no new message');
  assert.deepEqual(unjudgedFrom({ judged: 4, head: 'f00d' }, chain), { from: 0, rejudged: true }, 'shorter: resumed or compacted');
  const other = judgeThread(['a', 'B', 'c']).map((m) => m.chain);
  assert.deepEqual(unjudgedFrom({ judged: 2, head: chain[1]! }, other), { from: 0, rejudged: true }, 'as long, but different');
});

test('input box: dim placeholder is empty, typed text is a draft (captured from live panes)', async () => {
  const { composerDraft } = await import('../src/adapters/tmux.ts');
  const E = '\x1b';
  const codexEmpty = `${E}[1;2m› ${E}[0m[callboard launch L6]\n  ready\n${E}[1m›${E}[0m ${E}[2mAsk Codex to do anything${E}[0m\n  GPT-6-Astra high`;
  const codexDraft = `${E}[1;2m› ${E}[0m[callboard launch L6]\n${E}[1m›${E}[0m Run the shell command sleep 10\n  GPT-6-Astra high`;
  const claudeEmpty = `❯ earlier prompt\n────\n${E}[39m❯ \n────`;
  const claudeDraft = `────\n${E}[39m❯ draft text\n────`;
  assert.equal(composerDraft(codexEmpty), '');
  assert.equal(composerDraft(codexDraft), 'Run the shell command sleep 10');
  assert.equal(composerDraft(claudeEmpty), '');
  assert.equal(composerDraft(claudeDraft), 'draft text');
  assert.equal(composerDraft('no prompt here'), null);
});

test("Claude Code's prompt suggestion is no draft, with its cursor drawn on the first letter; typed text there is (captured from Claude Code 2.1.358)", async () => {
  const { composerDraft } = await import('../src/adapters/tmux.ts');
  const E = '\x1b';
  const screen = fixture('claude-suggestion.txt');
  const shown = `❯\u00a0${E}[7mo${E}[0;2mpen it${E}[0m`;
  assert.ok(screen.includes(shown));
  /** The same screen with its input line as captured in another state. */
  const withLine = (line: string) => screen.replace(shown, `❯\u00a0${line}`);
  for (const [why, line] of [
    ['a fresh profile, where Claude Code draws its own cursor', `${E}[7mo${E}[0;2mpen it${E}[0m`],
    ["the terminal's cursor in use", `${E}[2mopen it in the browser${E}[0m`],
    ['cut in a narrow window, its reset on the next line', `${E}[7mo${E}[0;2mpen hello.html in the browser and check that…`],
    ['an empty box', `${E}[7m ${E}[0m`],
  ] as const) {
    assert.equal(composerDraft(withLine(line)), '', why);
    assert.equal(inputBoxText(withLine(line)), '', why);
    assert.equal(looks(withLine(line)).idle, true, why);
  }
  for (const [why, line, text] of [
    ['typed, the cursor after it', `open it${E}[7m ${E}[0m`, 'open it'],
    ['typed, the cursor moved to its start', `${E}[7mo${E}[0mpen it`, 'open it'],
    ['one letter typed, the cursor on it', `${E}[7mx${E}[0m`, 'x'],
    ['a command with its argument hint, the cursor on its slash', `${E}[7m/${E}[0mmodel${E}[38;5;248m[model]${E}[39m`, '/model[model]'],
    // Not seen in any capture: what cannot be told from typed text is taken for it.
    ['dim text before the end', `${E}[7mo${E}[0;2mpen${E}[0m it`, 'o it'],
    ['typed text with a dim completion after the cursor', `/ex${E}[7mi${E}[0;2mt${E}[0m`, '/exi'],
    ['a second line below', `${E}[7mo${E}[0;2mpen it${E}[0m\n  and close it`, 'o'],
  ] as const) {
    assert.equal(composerDraft(withLine(line)), text, why);
    assert.deepEqual(looks(withLine(line)), { idle: false, why: 'input box holds unsent text' }, why);
  }
});

test("Claude Code's exit confirmation is recognized only in the shape observed, with Exit and stop tasks focused", () => {
  // Captured from Claude Code 2.1.332 after /exit with a background shell running (the path shortened).
  const seen = readFileSync(join(import.meta.dirname, 'fixtures', 'claude-exit-confirm.txt'), 'utf8');
  assert.deepEqual(exitConfirmation(seen), { stopping: ['shell · Sleep for 900 seconds in background'] });
  assert.equal(EXIT_CONFIRM_KEY, '1');
  // Several items, and no "Move to background" option.
  const two = seen.replace('shell · Sleep for 900 seconds in background', 'shell · Wait for the check to finish\n  agent · Review the diff')
    .replace('    2. Move to background and exit\n    3. Stay', '    2. Stay');
  assert.deepEqual(exitConfirmation(two), { stopping: ['shell · Wait for the check to finish', 'agent · Review the diff'] });

  const not = (why: string, screen: string) => assert.equal(exitConfirmation(screen), null, why);
  // Claude Code focuses Stay when the dialog shows an error.
  not('focus on Stay', seen.replace('  ❯ 1. Exit and stop tasks', '    1. Exit and stop tasks').replace('    3. Stay', '  ❯ 3. Stay'));
  not('anything below the footer', `${seen}\n  ⏵⏵ auto mode on\n`);
  not('no footer', seen.replace('  Enter to confirm · Esc to cancel', ''));
  not('another option', seen.replace('3. Stay', '3. Stay and keep tasks'));
  not('options out of order', seen.replace('2. Move to background and exit', '2. Stay').replace('3. Stay', '3. Move to background and exit'));
  not('another title', seen.replace('Background work is running', 'Something else is running'));
  not('no subtitle', seen.replace('  The following will stop when you exit:\n', ''));
  not('nothing listed to stop', seen.replace('  shell · Sleep for 900 seconds in background\n', ''));
  not('a permission prompt', ' Do you want to proceed?\n ❯ 1. Yes\n   2. No\n Esc to cancel\n');
  not('an idle prompt', '● started\n❯ \n');
});

test('a briefing in a file: both harnesses get the same first prompt naming it, Claude may read that one file, and the command fits tmux', () => {
  const spec = {
    launchId: 12, participantId: 't.1.author', taskId: 't.1', model: '', permissionMode: '', worktree: '/w', repoRoot: '/r', sessionId: 's',
    briefing: 'x'.repeat(20_000), briefingFile: '/h/briefings/L12.md', callboardBin: '/cb/bin/callboard', callboardHome: '/h', tmpDir: '/t',
  };
  const claude = buildLaunch({ ...spec, harness: 'claude', profile: '/p/claude' });
  const codex = buildLaunch({ ...spec, harness: 'codex', profile: '/p/codex' });
  const first = claude.argv.at(-1)!;
  assert.equal(codex.argv.at(-1), first, 'the same text for each harness');
  assert.ok(first.startsWith('[callboard launch L12]\n'), 'the nonce still opens the first prompt');
  assert.equal(briefingFileOf(first), '/h/briefings/L12.md');
  assert.ok(!first.includes('xxxx'), 'the briefing itself is not on the command line');
  const settings = JSON.parse(claude.argv[claude.argv.indexOf('--settings') + 1]!) as { permissions?: { allow: string[] } };
  assert.deepEqual(settings.permissions?.allow, ['Read(//h/briefings/L12.md)']);
  const more = buildLaunch({ ...spec, harness: 'claude', profile: '/p/claude', readableFiles: ['/h/previous-reports/t.1.md'] });
  assert.deepEqual(JSON.parse(more.argv[more.argv.indexOf('--settings') + 1]!).permissions.allow, ['Read(//h/briefings/L12.md)', 'Read(//h/previous-reports/t.1.md)'], 'and a file its launch names besides');
  const adapter = new TmuxAdapter();
  assert.equal(adapter.commandProblem('cb1a2b-t-1-author-L12', claude), null);
  assert.equal(adapter.commandProblem('cb1a2b-t-1-author-L12', codex), null);

  // Inline, the same briefing would not fit: refused with what is too long, before tmux is asked.
  const inline = buildLaunch({ ...spec, harness: 'claude', profile: '/p/claude', briefingFile: null });
  assert.equal(briefingFileOf(inline.argv.at(-1)!), null);
  assert.ok(!JSON.parse(inline.argv[inline.argv.indexOf('--settings') + 1]!).permissions, 'no read permission without a file');
  const problem = adapter.commandProblem('cb1a2b-t-1-author-L12', inline);
  assert.match(problem ?? '', new RegExp(`^the launch command is \\d+ bytes, and tmux takes at most ${TMUX_COMMAND_MAX}; its longest parts: \\[callboard launch L12\\]\\nxxx.*… \\(20023 bytes\\)`));
});

test("an advisor's case directory: Codex may write it with --add-dir, and Claude may read and edit it without asking", () => {
  const spec = {
    launchId: 14, participantId: 'advisor-acme.advisor', taskId: 'advisor-acme', model: '', permissionMode: '', worktree: '/r/.callboard-worktrees/x-advisor', repoRoot: '/r',
    sessionId: 's', briefing: 'brief', briefingFile: null, callboardBin: '/cb/bin/callboard', callboardHome: '/h', tmpDir: '/t', writableDirs: ['/h/cases/demo.1'],
  };
  const codex = buildLaunch({ ...spec, harness: 'codex', profile: '/p/codex' });
  assert.deepEqual(codex.argv.slice(codex.argv.indexOf('--add-dir'), codex.argv.indexOf('--add-dir') + 4), ['--add-dir', '/h/spool', '--add-dir', '/h/cases/demo.1']);
  const claude = buildLaunch({ ...spec, harness: 'claude', profile: '/p/claude' });
  const settings = JSON.parse(claude.argv[claude.argv.indexOf('--settings') + 1]!) as { permissions?: { allow: string[] } };
  assert.deepEqual(settings.permissions?.allow, ['Read(//h/cases/demo.1/**)', 'Edit(//h/cases/demo.1/**)']);
  assert.ok(!claude.argv.includes('--add-dir'));
});

const agySpec = {
  launchId: 21, participantId: 'advisor-acme.advisor', taskId: 'advisor-acme', harness: 'agy' as const, model: 'gemini-4-carbon-low', permissionMode: '',
  worktree: '/r/.callboard-worktrees/x-advisor', repoRoot: '/r', profile: '/home/u/.gemini', sessionId: null, briefing: 'brief', briefingFile: null,
  callboardBin: '/cb/bin/callboard', callboardHome: '/h', tmpDir: '/t', writableDirs: ['/h/advisor/acme'], lane: true,
};

test('agy starts in a lane with its permission checks off, its hooks in a directory the lane provides, and no added directory that would move its working directory', () => {
  const cmd = buildLaunch(agySpec);
  assert.equal(cmd.argv[0], 'agy');
  assert.ok(cmd.argv.includes('--dangerously-skip-permissions'));
  assert.equal(cmd.argv[cmd.argv.indexOf('--model') + 1], 'gemini-4-carbon-low');
  assert.deepEqual(cmd.argv.slice(-2), ['-i', '[callboard launch L21]\nbrief']);
  // agy runs its commands in the first of its workspaces as sorted (measured, 1.5.25): the hooks' directory sorts after any checkout.
  assert.deepEqual(cmd.argv.filter((a, i) => cmd.argv[i - 1] === '--add-dir'), ['/~callboard']);
  const settings = JSON.parse(cmd.argv[cmd.argv.indexOf('--settings') + 1]!) as { trustedWorkspaces: string[]; showFeedbackSurvey?: boolean };
  assert.deepEqual(settings.trustedWorkspaces, ['/r/.callboard-worktrees/x-advisor', '/~callboard']);
  assert.equal(settings.showFeedbackSurvey, false, "agy's survey takes the place of its input box, and nobody is there to answer it");
  assert.equal(cmd.env['CALLBOARD_AGY_PROFILE'], '/home/u/.gemini');
  assert.equal(cmd.keyring, true, 'agy reads its login from the keyring');
  assert.equal(cmd.provides?.at, '/~callboard');
  const hooks = JSON.parse(cmd.provides!.files['.agents/hooks.json']!) as Record<string, Record<string, unknown[]>>;
  const hook = '/cb/bin/callboard hook agy --launch 21';
  const flat = [{ type: 'command', command: hook, timeout: 30 }];
  assert.deepEqual(hooks, { callboard: { SessionStart: flat, PreInvocation: flat, PostToolUse: [{ matcher: '*', hooks: flat }], Stop: flat } });
  assert.equal(sessionTempDir('agy', '/t', '/w', 'abc'), null, 'agy keeps its sessions under its profile');
});

test('agy never starts outside a lane', () => {
  assert.throws(() => buildLaunch({ ...agySpec, lane: false }), /agy runs only in a lane/);
});

test("agy's startup is confirmed by SessionStart's conversation and a transcript under ~/.gemini", () => {
  const ev = [{ event: 'SessionStart', sessionId: 'c1', transcriptPath: '/home/u/.gemini/antigravity-cli/brain/c1/.system_generated/logs/transcript_full.jsonl', nonces: [] }];
  const ok = confirmStartup('agy', '/home/u/.gemini', 21, null, ev);
  assert.ok(ok && 'sessionId' in ok && ok.sessionId === 'c1');
  const r = confirmStartup('agy', '/home/u/.gemini', 21, null, [{ ...ev[0]!, transcriptPath: '/elsewhere/t.jsonl' }]);
  assert.ok(r && 'mismatch' in r);
});

test("agy's input box: the grey mode hint is empty, typed text is a draft, a submitted prompt above is neither (captured from agy 1.5.25)", async () => {
  const { composerDraft } = await import('../src/adapters/tmux.ts');
  const E = '\x1b';
  const rule = `${E}[38;5;23m${'─'.repeat(40)}`;
  const sent = `${E}[1m${E}[38;5;32m> [callboard launch L4242]${E}[0m\n${E}[1m${E}[38;5;32m  Run the shell command pwd.${E}[0m\n  /w`;
  const hint = `${sent}\n${rule}\n${E}[38;5;32m>${E}[39m ${E}[38;5;246mAuto mode: edits & safe commands auto-approved (shift+tab to cycle)${E}[39m\n${rule}\n${E}[39mcb-status`;
  const empty = `${sent}\n${rule}\n${E}[38;5;32m>${E}[39m\n${rule}\n? for shortcuts`;
  const draft = `${sent}\n${rule}\n${E}[38;5;32m>${E}[39m abc draft\n${rule}\n? for shortcuts`;
  assert.equal(composerDraft(hint), '');
  assert.equal(composerDraft(empty), '');
  assert.equal(composerDraft(draft), 'abc draft');
  // A quoted line in a reply is not an input box: only a > line right below a rule is.
  assert.equal(composerDraft('> a quoted line\nmore text'), null);
});

test("agy's screens: its spinner is busy, its command and trust questions are dialogs", () => {
  const adapter = new TmuxAdapter();
  const look = (screen: string) => adapter.screenLooksIdle({ tag: 't', launchId: 1, alive: true, exitStatus: null, screen, rawScreen: screen });
  const E = '\x1b';
  const box = `${'─'.repeat(20)}\n>\n${'─'.repeat(20)}`;
  assert.equal(look(box).idle, true);
  assert.deepEqual(look(`> [callboard launch L1]\n⣯  Generating...\n${box}`), { idle: false, why: 'harness shows it is working' });
  assert.deepEqual(look(`● Ran (pwd)\n⡿  Running command...\n${box}`), { idle: false, why: 'harness shows it is working' });
  // Each question with its options below it, as agy draws them, the cursor on any option.
  const options = (first: string) => `${first}\n  2. Yes, and always allow\n  4. No, cancel\n↑/↓ Navigate · tab Amend`;
  assert.equal(look(`echo hi\nRun this command?\n> 1. Yes, run command\n${options('')}`).idle, false);
  assert.equal(look(`echo hi\nRun this command?\n  1. Yes, run command\n${options('').replace('  2.', '> 2.')}`).idle, false);
  assert.equal(look(`Do you trust the contents of this project?\n> 1. Yes, trust\n  2. No, exit`).idle, false);
  // The same words in a reply, any harness's, above an empty input box, are not a dialog.
  assert.equal(look(`● agy asks "Run this command?" before a command, and "Do you trust the contents of this project?" in a new folder.\n${box}`).idle, true);
  assert.equal(look(`● agy asks "Run this command?" before a command.\n────\n${E}[39m❯ \n────`).idle, true);
});

test("agy's survey in place of its input box is known as that, and only there (captured from agy 1.6.4)", async () => {
  const { agySurvey } = await import('../src/adapters/tmux.ts');
  const screen = fixture('agy-survey.txt');
  assert.equal(agySurvey(stripSgr(screen)), true);
  assert.deepEqual(looks(screen), { idle: false, why: "agy's survey covers its input box" });
  // Quoted in a reply or typed as a draft, it has an input box below it or is not at the line's start.
  const rule = '─'.repeat(40);
  assert.equal(agySurvey(`${stripSgr(screen)}${rule}\n>\n${rule}\n? for shortcuts`), false);
  assert.equal(agySurvey(stripSgr(screen).replace(' [1] Good', '     [1] Good')), false);
  assert.equal(agySurvey(stripSgr(screen).replace('[0] Skip', '[0] Send')), false, 'another key 0 is not pressed');
  assert.equal(agySurvey(`${rule}\n>\n${rule}\n? for shortcuts`), false);
});

const fixture = (name: string) => readFileSync(join(import.meta.dirname, 'fixtures', name), 'utf8');
const looks = (screen: string) => new TmuxAdapter().screenLooksIdle({ tag: 't', launchId: 1, alive: true, exitStatus: null, screen: stripSgr(screen), rawScreen: screen });
const permission = fixture('claude-permission.txt');
/** Real dialogs, captured unless said otherwise. */
const menus = {
  'Claude Code 2.1.358, a permission': permission,
  'Claude Code, its numbered options alone': permission.replace('Do you want to proceed?', '').replace(/esc to cancel/g, ''),
  'Claude Code 2.1.358, a question': fixture('claude-question.txt'),
  'Claude Code 2.1.332, its exit confirmation': fixture('claude-exit-confirm.txt'),
  'Codex 0.179.0, its update menu': fixture('codex-update-menu.txt'),
  'Codex 0.179.0, a command': fixture('codex-command.txt'),
  // Recorded in docs/agent-harnesses.md, not captured.
  'agy, a command': 'echo hi\nRun this command?\n> 1. Yes, run command\n  4. No, cancel',
  'agy, a menu of another question': 'Pick one\n> 1. First\n  2. Second\n↑/↓ Navigate',
};
const DIALOG_SHOWN = { idle: false, why: 'harness shows a dialog or permission prompt' };

test('a numbered list quoted above an idle input box is text, not a dialog', () => {
  // Captured from Claude Code 2.1.358: a submitted prompt quotes a list.
  const claude = fixture('claude-quoted-list.txt');
  assert.match(claude, /^ {2}> 1\. first/m);
  assert.equal(looks(claude).idle, true, looks(claude).why);
  // As an earlier Claude Code drew a quote in a reply, and as Codex and agy may.
  const rule = '─'.repeat(20);
  const quote = '● The plan:\n\n  >   1. text\n  >   2. more';
  assert.equal(looks(`${quote}\n\n${rule}\n❯\u00a0\n${rule}`).idle, true);
  assert.equal(looks(`${quote}\n\n› `).idle, true);
  assert.equal(looks(`> 1. text\n> 2. more\n\n${rule}\n>\n${rule}`).idle, true);
  assert.deepEqual(looks(`${quote}\n\n${rule}\n❯ a draft\n${rule}`), { idle: false, why: 'input box holds unsent text' });
});

test("a dialog's words and menu quoted above an idle input box are text, not a dialog", () => {
  // Captured from Claude Code 2.1.358, a reply Callboard took for a dialog; its input box is as drawn when the session was next captured.
  const claude = fixture('claude-quoted-dialog.txt');
  assert.match(claude, /Esc to cancel/);
  assert.equal(looks(claude).idle, true, looks(claude).why);
  // Captured from Codex 0.179.0: a reply with a quoted list, a menu in a code block, and the words of its dialogs.
  const codex = fixture('codex-quoted-dialog.txt');
  assert.equal(looks(codex).idle, true, looks(codex).why);
  // Every dialog's text, above each harness's input box.
  const rule = '─'.repeat(20);
  const boxes = { claude: `${rule}\n❯\u00a0\n${rule}`, codex: '› ', agy: `${rule}\n>\n${rule}` };
  for (const [harness, box] of Object.entries(boxes)) {
    for (const [name, screen] of Object.entries(menus)) assert.equal(looks(`● It showed:\n${screen}\n${box}`).idle, true, `${name}, above ${harness}'s input box`);
  }
});

const WORKING_SHOWN = { idle: false, why: 'harness shows it is working' };

test("each harness's working line, quoted in a reply above an idle input box, is text", () => {
  // Captured from Claude Code 2.1.358, Codex 0.179.0, and agy 1.6.4: a reply quotes the interrupt hint and both kinds of working line.
  for (const harness of ['claude', 'codex', 'agy']) {
    const screen = fixture(`${harness}-quoted-working.txt`);
    assert.match(stripSgr(screen), /^ +• Working \(2s • esc to interrupt\)$/m, harness);
    assert.match(stripSgr(screen), /^ +⣾ {2}Generating\.\.\.$/m, harness);
    assert.equal(looks(screen).idle, true, `${harness}: ${looks(screen).why}`);
  }
  // agy's command dialog below such a reply is a dialog, not work.
  assert.deepEqual(looks(`${fixture('agy-quoted-working.txt').split(/^.*─{20}/m).slice(0, 2).join('─'.repeat(20))}${'─'.repeat(20)}\n${menus['agy, a command']}`), DIALOG_SHOWN);
  // A submitted prompt that quotes it, and a reply whose first line names the hint.
  const box = `${'─'.repeat(20)}\n❯\u00a0\n${'─'.repeat(20)}`;
  assert.equal(looks(`❯ why "Working (2s • esc to interrupt)"?\n\n● It says "esc to interrupt" while it works.\n\n${box}`).idle, true);
});

test('a harness at work reads as working, wherever it draws its working line', () => {
  // Captured from the same versions, each running a command: Claude Code's hint is below the input box, Codex's line above it with a queued message between, agy's above it with a timer.
  const codex = fixture('codex-working.txt');
  const line = '• Working (5s • esc to interrupt) · 1 background terminal running · /ps to view · /stop to close';
  assert.ok(stripSgr(codex).includes(`\n${line}\n`));
  for (const harness of ['claude', 'codex', 'agy']) assert.deepEqual(looks(fixture(`${harness}-working.txt`)), WORKING_SHOWN, harness);
  // As Codex 0.179.0 drew the line without a network, and cut it off in windows 33 to 35 columns wide.
  for (const other of ['◦ Reconnecting... waiting for network (8s • esc to interrupt)', '• Working (6s • esc to interrupt…', '◦ Working (6s • esc to interrupt)…', '◦ Working (7s • esc to interrupt) …']) {
    assert.deepEqual(looks(stripSgr(codex).replace(line, other)), WORKING_SHOWN, other);
  }
});

test('a window that cuts the working line short never reads as idle, and a narrow one that shows no line does not either', () => {
  // Captured from Claude Code 2.1.358 and Codex 0.179.0, w<columns> wide, with a turn running, or idle.
  const at = (name: string) => {
    const screen = fixture(`${name}.txt`);
    return new TmuxAdapter().screenLooksIdle({ tag: 't', launchId: 1, alive: true, exitStatus: null, screen: stripSgr(screen), rawScreen: screen, width: Number(/\d+$/.exec(name)![0]) });
  };
  const tail = (name: string) => stripSgr(fixture(`${name}.txt`));
  assert.match(tail('claude-working-w40'), /accept edits on · esc to interru…$/m);
  assert.match(tail('claude-working-w22'), /accept edits on\s*$/, 'too narrow for even the cut hint');
  assert.match(tail('codex-working-w12'), /^• Working \(…$/m);
  for (const name of ['claude-working-w40', 'claude-working-w30', 'claude-working-w22', 'codex-working-w30', 'codex-working-w18', 'codex-working-w12']) {
    assert.deepEqual(at(name), { idle: false, why: TOO_NARROW }, name);
  }
  // Wide enough to tell, and nothing cut.
  for (const name of ['claude-idle-w40', 'codex-idle-w40']) assert.equal(at(name).idle, true, `${name}: ${at(name).why}`);
  // The cut line is enough where the width is not known; the last is all Claude Code leaves of the hint at 26 columns.
  assert.deepEqual(looks(fixture('claude-working-w30.txt')), { idle: false, why: TOO_NARROW });
  assert.deepEqual(looks(stripSgr(fixture('claude-working-w30.txt')).replace('esc …', '…')), { idle: false, why: TOO_NARROW });
  assert.deepEqual(looks(fixture('codex-working-w12.txt')), { idle: false, why: TOO_NARROW });
  // Text that ends with an ellipsis is not a cut working line: a reply, and a path Codex shortens in its status line.
  const box = `${'─'.repeat(20)}\n❯\u00a0\n${'─'.repeat(20)}`;
  assert.equal(looks(`• Working on it (as you asked…\n  press esc …\n\n${box}\n  gpt-5 default · /tmp/…`).idle, true);
});

test("a draft that starts with a number, or quotes a list or a dialog's words, is unsent text, not a dialog", () => {
  const rule = '─'.repeat(20);
  const boxes: Record<string, (draft: string) => string> = {
    claude: (d) => fixture('claude-quoted-list.txt').replace(/^❯\u00a0$/m, `❯\u00a0${d}`),
    codex: (d) => stripSgr(fixture('codex-quoted-dialog.txt')).replace('› Ask Codex to do anything', `› ${d}`),
    agy: (d) => `● ok\n${rule}\n> ${d}\n${rule}\n? for shortcuts`,
  };
  for (const [harness, box] of Object.entries(boxes)) {
    // The last three start with a blank line, as Claude Code 2.1.358 and Codex 0.179.0 were seen to draw one.
    for (const draft of ['1. do this', '2. revise the plan', 'as you said:\n  > 1. text\n  Esc to cancel', '\n  > 1. text\n  Esc to cancel', '\n\n  plain words', '\n  ─────\n  below a drawn line']) {
      const screen = box(draft);
      assert.ok(screen.includes(draft), harness);
      assert.deepEqual(looks(screen), { idle: false, why: 'input box holds unsent text' }, `${harness}: ${draft}`);
    }
  }
});

test("each harness's numbered menu is a dialog, with or without a quoted list above it", () => {
  const quote = '❯ earlier prompt\n  > 1. text\n  > 2. more\n';
  for (const [name, screen] of Object.entries(menus)) {
    assert.deepEqual(looks(screen), DIALOG_SHOWN, name);
    assert.deepEqual(looks(quote + screen), DIALOG_SHOWN, `${name}, below a quoted list`);
  }
});

test("the notes box Codex draws under a question's options is not its input box, whichever option has the cursor", () => {
  // Captured from Codex 0.179.0: the box is between rules and holds a dim placeholder, as its input box does, but is indented.
  const notes = fixture('codex-question-notes.txt');
  assert.match(stripSgr(notes), /^ {2}› Add notes/m);
  assert.deepEqual(looks(notes), DIALOG_SHOWN);
  const second = stripSgr(notes).replace('› 1. First', '  1. First').replace('  2. Second', '› 2. Second').replace('› Add notes', '› ');
  assert.match(second, /^ *› 2\. Second/m);
  assert.deepEqual(looks(second), DIALOG_SHOWN, 'the cursor on the second option');
});

test("a task's switches reach the launch: Claude's flag settings turn each skill and plugin off, Codex disables each skill, and none leaves the command as it was", () => {
  const spec = {
    launchId: 15, participantId: 't.1.author', taskId: 't.1', model: '', permissionMode: '', worktree: '/w', repoRoot: '/r', sessionId: 's',
    briefing: 'brief', briefingFile: '/h/briefings/L15.md', callboardBin: '/cb/bin/callboard', callboardHome: '/h', tmpDir: '/t',
  };
  const switches = { skills: ['superpowers:systematic-debugging'], plugins: ['extra@market'] };
  const claude = buildLaunch({ ...spec, harness: 'claude', profile: '/p/claude', switches });
  const settings = JSON.parse(claude.argv[claude.argv.indexOf('--settings') + 1]!) as { skillOverrides?: unknown; enabledPlugins?: unknown; permissions?: { allow?: string[]; deny?: string[] } };
  assert.deepEqual(settings.skillOverrides, { 'superpowers:systematic-debugging': 'off' });
  assert.deepEqual(settings.enabledPlugins, { 'extra@market': false });
  assert.deepEqual(settings.permissions?.deny, ['Skill(superpowers:systematic-debugging)']);
  assert.deepEqual(settings.permissions?.allow, ['Read(//h/briefings/L15.md)'], 'the allow rules are kept beside the deny');
  const codex = buildLaunch({ ...spec, harness: 'codex', profile: '/p/codex', switches: { skills: switches.skills, plugins: [] } });
  assert.ok(codex.argv.includes('skills.config=[{name="superpowers:systematic-debugging",enabled=false}]'), codex.argv.join(' '));
  assert.equal(codex.argv.at(-1), claude.argv.at(-1), 'the first prompt stays last');

  const plain = JSON.parse(buildLaunch({ ...spec, harness: 'claude', profile: '/p/claude' }).argv[2]!) as Record<string, unknown>;
  assert.deepEqual(Object.keys(plain).sort(), ['hooks', 'permissions', 'statusLine']);
  assert.ok(!(plain['permissions'] as Record<string, unknown>)['deny'], 'no deny rules without switches');
  assert.ok(!buildLaunch({ ...spec, harness: 'codex', profile: '/p/codex' }).argv.some((a) => a.startsWith('skills.config')));
});

test("a Codex launch with a skill off disables it on each skills server Codex reported, keeping the tools Codex already disables there", () => {
  const cmd = buildLaunch({
    launchId: 16, participantId: 't.1.reviewer', taskId: 't.1', harness: 'codex', model: '', permissionMode: '', worktree: '/w', repoRoot: '/r', profile: '/p/codex', sessionId: null,
    briefing: 'brief', briefingFile: null, callboardBin: '/cb/bin/callboard', callboardHome: '/h', tmpDir: '/t', switches: { skills: ['technical-prose'], plugins: [] },
    codexServers: [{ name: 'skills', disabled: ['profile-off'] }],
  });
  assert.ok(cmd.argv.includes('mcp_servers.skills.disabled_tools=["profile-off","technical-prose"]'), cmd.argv.join(' '));
});

test('a Codex message\'s time is its rollout line\'s, found by hash from the latest back; one the rollout shows otherwise has none, and the others still match', (t) => {
  const f = join(tempDir(t), 'rollout.jsonl');
  const T = (s: number) => new Date(Date.UTC(2026, 0, 1) + s * 1000).toISOString();
  const now = (s: number) => Date.parse(T(s));
  const user = (s: number, text: string) => JSON.stringify({ timestamp: T(s), type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text }] } });
  writeFileSync(f, [
    JSON.stringify({ timestamp: T(0), type: 'session_meta', payload: {} }), user(1, '# AGENTS.md instructions'), user(2, 'one'), user(3, 'two, as the rollout has it'),
    JSON.stringify({ timestamp: T(4), type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'it said "role":"user" three' }] } }),
    user(5, 'three'), user(6, 'one'), '{"timestamp":"2026-01-01T00:00:07.000Z","type":"response_item","payload":{"role":"user"',
  ].join('\n'));
  assert.deepEqual(takenAt(f, judgeThread(['one', 'two', 'three', 'one', 'four']), now(10)), [T(2), null, T(5), T(6), null]);
  assert.deepEqual(takenAt(f, judgeThread(['one']), now(10)), [T(6)], 'a compacted thread: the latest with that text');
  assert.deepEqual(takenAt(f, judgeThread(['one']), now(5)), [T(2)], 'none taken after the report');
  assert.deepEqual(takenAt(join(f, 'missing'), judgeThread(['one']), now(10)), [null]);
});

test('a queued Claude prompt\'s time is when it was queued; one that did not wait, or left the queue long ago, has none', (t) => {
  const f = join(tempDir(t), 'transcript.jsonl');
  const at = (s: number) => new Date(Date.UTC(2026, 0, 1) + s * 1000).toISOString();
  const op = (s: number, operation: string, content?: string) => JSON.stringify({ type: 'queue-operation', operation, timestamp: at(s), sessionId: 's', ...(content === undefined ? {} : { content }) });
  const NOTE = '<task-notification>\ndone\n</task-notification>';
  const now = (s: number) => Date.parse(at(s));
  writeFileSync(f, [op(0, 'enqueue', 'go on'), op(5, 'dequeue'), op(10, 'enqueue', 'rebase'), op(20, 'enqueue', NOTE), op(30, 'enqueue', 'and push\nnothing')].join('\n'));
  assert.deepEqual(queuedAt(f, 'go on', now(6)), [at(0)], 'just dequeued');
  assert.deepEqual(queuedAt(f, 'go on', now(600)), [], 'typed again at an idle prompt');
  assert.deepEqual(queuedAt(f, 'rebase', now(600)), [at(10)], 'taken in mid-turn, before its remove line');
  assert.deepEqual(queuedAt(f, `rebase\n${NOTE}\nand push\nnothing`, now(600)), [at(10), at(30)], 'taken together: the notification is not typed');
  assert.deepEqual(queuedAt(f, 'rebase now', now(600)), []);
  assert.deepEqual(queuedAt(join(f, 'missing'), 'rebase', now(600)), []);
  writeFileSync(f, [op(0, 'enqueue', 'go on'), op(5, 'an-operation-not-known')].join('\n'));
  assert.deepEqual(queuedAt(f, 'go on', now(600)), [], 'the queue may have been emptied');
});

test('an /exit left unsubmitted in the input box is unsent text, and is read whole where the box is drawn between two rules', () => {
  // Pasted as Callboard pastes a prompt, with no Enter; each harness then draws its command menu.
  for (const [name, whole] of [
    ['claude-exit-unsent.txt', '/exit'], // Claude Code 2.1.358: the menu is above the box
    ['codex-exit-unsent.txt', '/exit'], // Codex 0.179.0: above it too
    ['agy-exit-unsent.txt', null], // agy 1.6.4: right below it, so where the box ends cannot be told
  ] as const) {
    assert.deepEqual(looks(fixture(name)), { idle: false, why: 'input box holds unsent text' }, name);
    assert.equal(inputBoxText(fixture(name)), whole, name);
  }
  const rule = '─'.repeat(20);
  assert.equal(inputBoxText(`${rule}\n❯ /exit\n  and more\n${rule}`), '/exit\nand more');
  assert.equal(inputBoxText(`${rule}\n❯ /exit\n\n${rule}`), '/exit');
  assert.equal(inputBoxText('❯ /exit'), null, 'without rules, what else the box holds cannot be told');
});

/** A line of agy 1.6.4's transcript_full.jsonl. */
const agyStep = (step_index: number, type: string, more: Record<string, unknown> = {}) => JSON.stringify({ step_index, type, status: 'DONE', created_at: '2026-12-24T17:49:41Z', ...more });
const agyInput = (step: number, text: string) => agyStep(step, 'USER_INPUT', { source: 'USER_EXPLICIT', content: `<USER_REQUEST>\n${text}\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\nThe current local time is: 2026-12-24T09:49:41-08:00.\n</ADDITIONAL_METADATA>` });

test("an agy transcript gives each prompt, whose it was, and each turn's end: the reply that calls no tool", () => {
  const text = [
    agyInput(0, '[callboard launch L5]\nbrief'),
    agyStep(1, 'PLANNER_RESPONSE', { tool_calls: [{ name: 'run_command' }] }),
    agyStep(2, 'GENERIC', { content: '[callboard handoff H9] quoted in a file it read' }),
    agyStep(3, 'PLANNER_RESPONSE', { content: 'I wait for the tests.' }),
    agyStep(4, 'SYSTEM_MESSAGE', { content: 'the command ended' }),
    agyStep(5, 'PLANNER_RESPONSE', { content: 'Submitted.' }),
    agyInput(6, 'and why three?'),
    agyStep(7, 'PLANNER_RESPONSE', { content: 'still wr' }).slice(0, -9),
  ].join('\n');
  assert.deepEqual(agyTurns(text), [
    { step: 0, event: 'UserPromptSubmit', nonces: ['[callboard launch L5]'], typed: false, internal: false },
    { step: 3, event: 'Stop', nonces: [], typed: false, internal: false },
    { step: 4, event: 'UserPromptSubmit', nonces: [], typed: false, internal: true },
    { step: 5, event: 'Stop', nonces: [], typed: false, internal: false },
    { step: 6, event: 'UserPromptSubmit', nonces: [], typed: true, internal: false },
  ]);
});

test("agy's transcript of a launch is the one whose first prompt carries its nonce, written since the launch", (t) => {
  const prof = tempDir(t);
  assert.equal(findAgyTranscript(prof, 5, 0), null, 'no brain directory yet');
  const write = (id: string, at: number, ...lines: string[]) => {
    const path = agyTranscript(prof, id);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, lines.join('\n'));
    utimesSync(path, at, at);
  };
  write('old', 100, agyInput(0, '[callboard launch L5]\nbrief'));
  write('other', 2000, agyInput(0, '[callboard launch L55]\nbrief'), agyInput(1, '[callboard launch L5]\nquoted later'));
  assert.equal(findAgyTranscript(prof, 5, 1000 * 1000), null, "an older home's launch of the same number, and a session that only quotes it");
  write('ours', 2000, agyInput(0, '[callboard launch L5]\nbrief'));
  assert.deepEqual(findAgyTranscript(prof, 5, 1000 * 1000), { conversation: 'ours', path: agyTranscript(prof, 'ours') });
});

test('agy says on a line of its own that it could not start; the same words in a reply or a diff are not that', () => {
  const error = 'failed to construct executor: plan model not specified; you must specify a valid model';
  assert.equal(agyStartupError(`> [callboard launch L5]\n\n⚠ ${error}\n\n────\n>\n────`), error);
  assert.equal(agyStartupError(`+    ⚠ ${error}`), null);
  assert.equal(agyStartupError(`It showed "⚠ ${error}".`), null);
  assert.equal(agyStartupError('⚠ something else'), null);
});
