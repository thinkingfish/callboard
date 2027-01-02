// GitHub's answers given in the test's own process, for a home whose fake gh
// is asked to (fakeGh(e, { here: true })): what src/github.ts would start as a
// shell, gh, and for a write a Node child of ours, is worked out here from the
// same files (test/fake-gh.ts, src/publishing/guardedwrite.ts). git stays the real git.
//
// A call that is to be lost, held, or slowed, and every call while the passes
// are not to wait for GitHub, takes the real path: those are about the
// processes, and a call held here would hold the test that is to let it go.
// CALLBOARD_TEST_GH=spawn gives every call the real path, to compare.
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { useAnswers, type Answer, type Command } from '../src/github.ts';
import { guardedWrite } from '../src/publishing/guardedwrite.ts';
import { spawnSync } from '../src/spawn.ts';
import { answerGh } from './fake-gh.ts';

const SPAWN = process.env['CALLBOARD_TEST_GH'] === 'spawn';
const GHWRITE = resolve(import.meta.dirname, '..', 'src', 'publishing', 'ghwrite.ts');
/** How long a test home's pass waits for GitHub (setup in test/helpers.ts): one that waits less is about not waiting. */
export const WAIT_MS = '60000';

/** The directories (FAKE_GH_DIR) of the fakes that answer here. */
const here = new Set<string>();

/** Turns the answers given here on or off for the fake with this directory. */
export function giveHere(dir: string, on: boolean): void {
  if (on && !SPAWN) here.add(dir);
  else here.delete(dir);
  // process.env is the test home's while a Callboard command runs in this process (test/inprocess.ts).
  useAnswers(here.size ? (c) => (here.has(process.env['FAKE_GH_DIR'] ?? '') && plain(process.env) ? answerHere(c, c.env ?? process.env) : null) : null);
}

/** Whether nothing asks for a call in a process of its own. */
function plain(env: NodeJS.ProcessEnv): boolean {
  return env['CALLBOARD_GITHUB_WAIT_MS'] === WAIT_MS && !['lose', 'hold', 'slow'].some((f) => existsSync(join(env['FAKE_GH_DIR']!, f)));
}

/** What the command would answer in env, or null for one that is neither gh, git, nor the child that writes. */
export function answerHere(c: Command, env: NodeJS.ProcessEnv): Answer | null {
  if (c.file === 'gh') return answerGh(c.args, env);
  if (c.file === 'git') return git(c, env);
  if (c.file !== process.execPath || c.args.at(-2) !== GHWRITE) return null;
  return guardedWrite(c.args.at(-1)!, (file, args) => {
    const r = file === 'gh' ? answerGh(args, env) : git({ ...c, file, args }, env);
    return { ok: r.status === 0, out: r.out, err: r.err };
  });
}

function git(c: Command, env: NodeJS.ProcessEnv): Answer {
  const r = spawnSync('git', c.args, { cwd: c.cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  if (r.error) throw r.error;
  return { status: r.status ?? 1, out: r.stdout, err: r.stderr };
}
