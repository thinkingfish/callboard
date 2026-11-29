import { test } from 'node:test';
import assert from 'node:assert/strict';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { buildLaunch, confirmStartup, extractNonces, profileSelection } from '../src/adapters/harness.ts';

test('Claude default profile is selected by leaving CLAUDE_CONFIG_DIR unset', () => {
  assert.deepEqual(profileSelection('claude', join(homedir(), '.claude')).env, {});
  assert.deepEqual(profileSelection('claude', '/p/claude-client').env, { CLAUDE_CONFIG_DIR: '/p/claude-client' });
  assert.deepEqual(profileSelection('codex', join(homedir(), '.codex')).env, { CODEX_HOME: join(homedir(), '.codex') });
});

test('launch command scrubs inherited profile variables and carries the nonce', () => {
  const cmd = buildLaunch({
    launchId: 7, participantId: 't.1.reviewer', taskId: 't.1', harness: 'codex', model: 'm', permissionMode: 'workspace-write/on-request',
    worktree: '/w', repoRoot: '/r', profile: '/p/codex', sessionId: null, briefing: 'brief', callboardBin: '/cb/bin/callboard', callboardHome: '/h',
  });
  assert.ok(cmd.unset.includes('CLAUDE_CONFIG_DIR') && cmd.unset.includes('CODEX_HOME'));
  assert.equal(cmd.env['CODEX_HOME'], '/p/codex');
  assert.deepEqual(cmd.argv.slice(-1), ['[callboard launch L7]\nbrief']);
  assert.ok(cmd.argv.includes('-s') && cmd.argv.includes('workspace-write') && cmd.argv.includes('on-request'));
  assert.ok(cmd.argv.some((a) => a.startsWith('notify=["/cb/bin/callboard","hook","codex","--launch","7"]')));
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

test('nonces are extracted without keeping prompt text', () => {
  assert.deepEqual(extractNonces('x [callboard handoff H12] y [callboard launch L3]'), ['[callboard handoff H12]', '[callboard launch L3]']);
  // A prompt relayed by hand from callboard shadow prompt is Callboard's, not typed.
  assert.deepEqual(extractNonces('[callboard shadow relay]\nReview request'), ['[callboard shadow relay]']);
  assert.deepEqual(extractNonces('what does the retry budget cover?'), []);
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
