// callboard merge: the merge line, and moving a PR to its front.
import type { Ctx } from '../engine.ts';
import { beyondMerge, byWhom, logDelegated } from '../delegate.ts';
import { mergeFirst, mergeText } from '../mergeline.ts';
import { acting, args, attempt, die, knownWorkspace, say } from './common.ts';
import { agentWorkspace } from '../gate.ts';

const USAGE = 'usage: merge [--workspace W] | merge first <task> [--workspace W]. Callboard does not merge the PR: this shows the order PRs are to merge in, and moves one to the front';

export function mergeCmd(c: Ctx, rest: string[]): void {
  const { db } = c;
  if (rest[0] === 'first') {
    const { positionals, values } = args(rest.slice(1), { workspace: { type: 'string' } });
    const id = positionals[0];
    if (!id || positionals.length !== 1) die(USAGE);
    const by = acting;
    const own = agentWorkspace(db);
    const client = own ?? knownWorkspace(db, values.workspace);
    const done = attempt(() => mergeFirst(c, id, { name: by?.agent ?? 'developer', whom: byWhom(by), ...(by && { beyond: (m) => beyondMerge(db, m, by.agent, own) }) }, client));
    if (by) logDelegated(db, by, `merge first ${id}`, id);
    say(done);
    return;
  }
  const { positionals, values } = args(rest, { workspace: { type: 'string' } });
  if (positionals.length) die(USAGE);
  say(mergeText(c, knownWorkspace(db, values.workspace)));
}
