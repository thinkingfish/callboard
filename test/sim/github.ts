// The simulated developer's side of GitHub: what the scripted gh
// (test/sim/world.ts) answers about the task's PR, and the merge.
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { one } from '../../src/store.ts';
import type { World } from './scheduler.ts';
import { gitEnvAt, gitIn } from './world.ts';

/**
 * The scripted GitHub: one PR at a time, opened by Callboard (gh pr create,
 * which the scripted gh records in created), its head wherever Callboard
 * pushed origin/feat/demo, and merged by the simulator.
 */
export class SimGh {
  private readonly w: World;
  private n = 0;
  private pr: { n: number; branch: string; state: 'OPEN' | 'MERGED'; merge: string | null } | null = null;
  constructor(w: World) {
    this.w = w;
  }

  /** Takes in a PR the scripted gh opened since, and tells gh the number of the next. */
  private adopt(): void {
    const created = join(this.w.paths.ghDir, 'created');
    const n = existsSync(created) ? Number(readFileSync(created, 'utf8').trim()) : 0;
    if (n && n !== this.pr?.n) {
      this.pr = { n, branch: 'feat/demo', state: 'OPEN', merge: null };
      this.n = n;
      this.write();
    }
    writeFileSync(join(this.w.paths.ghDir, 'next'), String(this.n + 1));
  }

  /** The file gh pr create copies: an open PR whose head gh reads from origin when asked. */
  template(): void {
    writeFileSync(join(this.w.paths.ghDir, 'pr-template.json'), JSON.stringify(this.json('OPEN', null)));
    this.adopt();
  }

  open(): { n: number } | null {
    this.adopt();
    return this.pr?.state === 'OPEN' ? this.pr : null;
  }

  /** Whether the PR merged and no poll saw it yet: the next may be due minutes later. */
  mergeUnseen(): boolean {
    return this.pr?.state === 'MERGED' && !one(this.w.db, "SELECT 1 FROM prs WHERE task_id = ? AND state = 'MERGED'", this.w.taskId);
  }

  /** Whether the open PR is a draft, which GitHub does not merge. */
  draft(): boolean {
    const f = join(this.w.paths.ghDir, `text-${this.pr?.n}.json`);
    return existsSync(f) && readFileSync(f, 'utf8').includes('"isDraft":true');
  }

  /** Merges the PR's head (origin/feat/demo, as Callboard pushed it) into main, as GitHub's merge button does. */
  merge(): void {
    this.adopt();
    if (!this.pr || this.pr.state !== 'OPEN') return;
    const env = gitEnvAt(this.w.clock);
    const head = gitIn(this.w.paths.repo, ['rev-parse', `refs/remotes/origin/${this.pr.branch}`]);
    // GitHub's main never had what only the local one holds, as an old draft merged by hand: where the two conflict, the PR's side stands.
    gitIn(this.w.paths.repo, ['merge', '--no-ff', '-q', '-X', 'theirs', '-m', `Merge pull request #${this.pr.n}`, head], env);
    this.pr.merge = gitIn(this.w.paths.repo, ['rev-parse', 'HEAD']);
    this.pr.state = 'MERGED';
    this.write();
  }

  private json(state: 'OPEN' | 'MERGED', merge: string | null): Record<string, unknown> {
    return {
      state, mergedAt: state === 'MERGED' ? this.w.clock.iso() : null, mergeCommit: merge ? { oid: merge } : null,
      headRefOid: '@ORIGIN@', headRefName: 'feat/demo', headRepository: { name: 'demo' }, headRepositoryOwner: { login: 'acme' }, mergeable: 'MERGEABLE', reviewDecision: '',
      statusCheckRollup: [{ __typename: 'CheckRun', name: 'test', status: 'COMPLETED', conclusion: 'SUCCESS', detailsUrl: 'https://github.com/acme/demo/actions/runs/1/job/1' }],
      latestReviews: [], comments: [],
    };
  }

  private write(): void {
    const p = this.pr!;
    // The file gh reads; written whole, so a poll never sees half of it.
    const path = join(this.w.paths.ghDir, `pr-${p.n}.json`);
    writeFileSync(`${path}.tmp`, JSON.stringify(this.json(p.state, p.merge)));
    renameSync(`${path}.tmp`, path);
  }
}
