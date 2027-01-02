// The simulated developer's side of GitHub: what the scripted gh
// (test/sim/world.ts) answers about a task's PR, and the merge.
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { one } from '../../src/store.ts';
import type { SimTask } from './tasks.ts';
import { gitEnvAt, gitIn } from './world.ts';

/**
 * The scripted GitHub, for one task's branch: one PR at a time, opened by
 * Callboard (gh pr create, which the scripted gh records in created-<branch>),
 * its head wherever Callboard pushed the branch on origin, and merged by the
 * simulator.
 */
export class SimGh {
  private readonly t: SimTask;
  /** The branch as the scripted gh's files name it. */
  private readonly slug: string;
  private n: number;
  private pr: { n: number; state: 'OPEN' | 'MERGED'; merge: string | null } | null = null;

  constructor(t: SimTask, first: number) {
    this.t = t;
    this.slug = t.branch.replaceAll('/', '-');
    this.n = first - 1;
  }

  /** The number of the last PR, or null before the first. */
  get number(): number | null {
    this.adopt();
    return this.pr?.n ?? null;
  }

  /** The same, as last looked at. */
  get last(): number | null {
    return this.pr?.n ?? null;
  }

  /** Takes in a PR the scripted gh opened since, and tells gh the number of the next. */
  private adopt(): void {
    const created = join(this.t.repo.ghDir, `created-${this.slug}`);
    const n = existsSync(created) ? Number(readFileSync(created, 'utf8').trim()) : 0;
    if (n && n !== this.pr?.n) {
      this.pr = { n, state: 'OPEN', merge: null };
      this.n = n;
      this.write();
    }
    writeFileSync(join(this.t.repo.ghDir, `next-${this.slug}`), String(this.n + 1));
  }

  /** The file gh pr create copies: an open PR whose head gh reads from origin when asked. */
  template(): void {
    writeFileSync(join(this.t.repo.ghDir, `pr-template-${this.slug}.json`), JSON.stringify(this.json('OPEN', null)));
    this.adopt();
  }

  open(): { n: number } | null {
    this.adopt();
    return this.pr?.state === 'OPEN' ? this.pr : null;
  }

  /** Whether the PR merged and no poll saw it yet: the next may be due minutes later. */
  mergeUnseen(): boolean {
    return this.pr?.state === 'MERGED' && !one(this.t.w.db, "SELECT 1 FROM prs WHERE task_id = ? AND state = 'MERGED'", this.t.id);
  }

  /** Whether the open PR is a draft, which GitHub does not merge. */
  draft(): boolean {
    const f = join(this.t.repo.ghDir, `text-${this.pr?.n}.json`);
    return existsSync(f) && readFileSync(f, 'utf8').includes('"isDraft":true');
  }

  /** Merges the PR's head (the branch on origin, as Callboard pushed it) into main, as GitHub's merge button does. */
  merge(): void {
    this.adopt();
    if (!this.pr || this.pr.state !== 'OPEN') return;
    const { repo, w } = this.t;
    const head = gitIn(repo.path, ['rev-parse', `refs/remotes/origin/${this.t.branch}`]);
    // GitHub's main never had what only the local one holds, as an old draft merged by hand: where the two conflict, the PR's side stands.
    gitIn(repo.path, ['merge', '--no-ff', '-q', '-X', 'theirs', '-m', `Merge pull request #${this.pr.n}`, head], gitEnvAt(w.clock));
    this.pr.merge = gitIn(repo.path, ['rev-parse', 'HEAD']);
    this.pr.state = 'MERGED';
    this.write();
  }

  private json(state: 'OPEN' | 'MERGED', merge: string | null): Record<string, unknown> {
    const { slug } = this.t.repo;
    const [login, name] = slug.split('/');
    return {
      state, mergedAt: state === 'MERGED' ? this.t.w.clock.iso() : null, mergeCommit: merge ? { oid: merge } : null,
      headRefOid: '@ORIGIN@', headRefName: this.t.branch, headRepository: { name }, headRepositoryOwner: { login }, ...(this.t.n ? { baseRefName: this.t.base } : {}), mergeable: 'MERGEABLE', reviewDecision: '',
      statusCheckRollup: [{ __typename: 'CheckRun', name: 'test', status: 'COMPLETED', conclusion: 'SUCCESS', detailsUrl: `https://github.com/${slug}/actions/runs/1/job/1` }],
      latestReviews: [], comments: [],
    };
  }

  private write(): void {
    const p = this.pr!;
    // The file gh reads; written whole, so a poll never sees half of it.
    const path = join(this.t.repo.ghDir, `pr-${p.n}.json`);
    writeFileSync(`${path}.tmp`, JSON.stringify(this.json(p.state, p.merge)));
    renameSync(`${path}.tmp`, path);
  }
}
