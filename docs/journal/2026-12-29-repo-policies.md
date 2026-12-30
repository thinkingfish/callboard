---
status: shipped
opened: 2026-12-29
updated: 2026-12-30
prs: [208]
beta_skills: [pr-guide]
---

# A repository's policies follow it, with their reason and a date to revisit

Callboard task `callboard.235`. Single-PR lifecycle: the branch
`repo-policy` merges it. The plan was reviewed before any code. The
developer then cut part 1 to a repository's address, and this entry holds
the plan as cut.

## Goal

The developer chose CI over local full checks for this repository, and said
the trade does not hold everywhere: CI can be expensive elsewhere. So a
choice like that is remembered for one repository, with why it was made and
when to look at it again. It is not applied anywhere else.

## Decision Criteria

From the brief:

1. A repository's preferences follow the repository: a moved folder or a
   second clone gets them. Rows from before the upgrade keep working.
2. One workspace never sees or changes what another set for the same
   repository.
3. A preference can hold a reason. A key can require one, and then cannot be
   set globally. No such key is added here (callboard.233 adds the first).
4. A key that needs a reason gets a revisit date: one quiet item when due,
   and keep, change, or never ask again as answers. Other keys never nag.
5. Facts about the repository show beside its preferences, each with its
   age, with no GitHub call on every pass.
6. A reason never enters the repository, a PR, a journal entry, or a prompt.

## Evidence

- `prefs` is keyed `(layer, scope, key)`; a repository's scope is its
  root path (`repoRoot`). `chainForTask` looks it up by `tasks.repo`, so a
  task under a new path finds nothing.
- **Criterion 2 changes today's behavior.** `docs/design-m1.md` says a
  repository preference applies "whichever workspace the task belongs to".
- `normalizeRemote` (`src/derive.ts`) gives one address for the https, scp,
  and ssh forms, but not for all: tried here, `github.com:o/n`,
  `git@github.com:/o/n`, and `git+ssh://` give null, and
  `ssh.github.com:443`, `www.github.com`, and an SSH host alias
  (`git@work:o/n`) give a different address.
- `visibilityOf` (`src/privacy.ts`) already asks GitHub whether a
  repository is public, and keeps the answer an hour.
- `prs.ci_json` holds the CI check's jobs with their start and end times.
  `callboard check` records each local run's duration under the common git
  directory, for 14 days. That duration includes any wait in the test queue.
- `private_checks.remote` holds the origin of a task's repository when its
  commit was checked, so a folder that is already gone may still have a known
  address.

## Plan

### 1. Which repository a folder is

**One repository is one origin address, per workspace.** With no origin, the
folder is the identity. So a moved folder and a second clone get the same
preferences, and a fork gets its own.

`prefs` gains a `client` column, in its primary key: the workspace a
repository's row belongs to. That row's scope is the address, or the folder.
One new table, `repo_folders (client, path, address, confirmed_at)`, keeps the address
a folder had when Callboard first saw it. The watcher's pass, `task add`, and
the `pref` commands record it. Nothing that only reads writes.

**The address** is origin's, for any host, read by a new parser
(`src/core/repository.ts`). `normalizeRemote` is not reused, since it folds
case and drops ports. It stays as it is, because publishing and an
initiative's scope decide by it.

- On github.com, every URL form above gives one address, whatever its case.
- On any other host, two URLs are one address only where that is certain.
  The path keeps its case, a port other than the scheme's own is kept, and so
  is an SSH user other than `git`. Credentials in an http URL are dropped.
- An SSH host's real name, port, and user come from `ssh -G <host>`, which
  connects to nothing.

The address is kept in memory per folder until `.git/config` changes or ten
minutes pass. A decision to publish reads it afresh.

**When a folder's origin is no longer the recorded one**, or is gone:

- The folder is the new address's repository. The old one's preferences stop
  applying there, and stay for its other folders.
- Until the developer confirms it, nothing is pushed or opened early from it,
  whichever layer allows that, and `push.policy` reads `ask`. So an old `off`
  cannot turn into a workspace's `on`. `prefsFor` applies this, so no caller
  can miss it. A PR body the developer approves is published as today.
- `callboard pref confirm --repo PATH` confirms it, and so does setting a
  preference there. `pref show` and `status` say so and give the command.
- A round first seen while held never opens a draft early, even once
  confirmed.

A folder that had no origin and gains one keeps its values, unless the
workspace already has preferences for that address. Then the folder is held,
with its own values, until confirmed, even if either side then loses its
preferences.

**Existing rows.** Upgrading copies each repository row to every workspace
that has a task or an initiative in that folder, or to every workspace when
none does. The address comes from the latest `private_checks.remote` of a
task there, only if that one is on github.com. So a folder that has already moved
is found again. Where two folders of one address set a key, a value that
publishes nothing early wins, then the later one. The original row stays,
because a watcher of the earlier version reads it until it is restarted.

**Commands.** `--repo PATH` also takes `--workspace W`. Without it, Callboard
uses the only workspace that has work in the repository, or the only one
there is. Otherwise it refuses and asks for `--workspace`.

### 2. The reason

`prefs` gains `because`, `basis_json`, `kept_at`, and `revisit_at`.
`pref set … --because "<why>"` stores one line of at most 500 characters.
Setting another value without `--because` drops the old reason,
which was for the old value.

`NEEDS_REASON` in `src/core/prefs.ts` lists the keys that require one, and
ships empty. For such a key, `pref set` refuses the global layer and a
missing `--because`. Tests put an existing key in the list and take it out.

**Who reads it:** only the developer, in `pref show`, `attention`, and the
console. A session, even of the same workspace, reads "a reason is recorded;
only the developer sees it", because an agent that reads a reason could
write it into a PR. Prompts, events, and pushes never carry it. callboard.233
therefore gives agents the value, not the reason.

### 3. Looking again

For a key in `NEEDS_REASON`:

- `revisit_at` is three calendar months after it was set or kept.
  `--revisit <YYYY-MM-DD>|<n>d|<n>w|<n>m|none` gives another date, or none.
- `callboard pref keep [layer flags] <key> [--because …] [--revisit …]`
  keeps the choice and sets the next date. `--revisit none` never asks
  again. `pref set` changes it. All are the developer's alone.
- Setting or keeping stores the facts of that moment (`basis_json`): this
  machine's cores and memory, and for a repository those of part 4.
- Attention computes one `[policy]` item from the row, under Housekeeping:
  the choice, its reason, the date, what changed, and the three commands. It
  is never pushed and holds nothing up, and its commands cannot be delegated.
- It comes early for a clear change only: public to private or internal, or
  the reverse; or cores or memory at least doubled or halved. An unknown
  visibility is no change. CI and check times are shown but never bring it
  forward, since they vary by the day. `none` silences early items too.

Like `[price]`, the item's commands run in the developer's shell. The
console gets no new dialog.

### 4. What Callboard knows of the repository

`pref show --repo`, when the developer runs it, ends with:

- **Visibility**, with when it was read.
- **CI**: the median, over the workspace's latest ten PRs there whose CI
  check passed, of the time from its first job's start to its last job's end.
- **Local full check**: the median of the latest ten passing full runs
  recorded in the repository's folders, partial runs left out, marked "with any wait for
  room". Runs of another workspace's tasks are not counted.

Each says how many runs it covers and how old the latest is, or that nothing
is recorded.

**Calls to GitHub.** The watcher reads visibility at most once a day per
GitHub repository that has preferences of its own. A failed read waits a day.
Without it, nothing would notice a repository turned private. `pref` commands
make no call.

### 5. Moved folders

Other records also name a folder and are lost in a move. They do not come
with part 1, since most must keep naming a real directory. They are filed as
an idea, listed there: tasks and their worktrees, initiative repositories,
tracked repositories, the writer's repositories and drift, schedules,
delegations limited to a repository, the advisor's memory of a repository,
and `lanes.paths` and `repos.roots`.

### Tests first

Unit and CLI files, no session. Each fails before its change:

- `test/repository.test.ts`: GitHub's URL forms as one address; on another
  host, port, path case, and SSH user each keep two repositories apart; a
  folder recorded, changed, confirmed, and gone; revisit dates.
- `test/cli-draft-pr.test.ts`, with origin changed before the first PR: a
  review that converges after the change, a round allowed before it, and an
  `off` under a workspace's `on`.
- `test/migration.test.ts`: rows used by one, two, and no workspaces, and a
  folder that is gone. The schema fixture is generated, and an older one
  dropped if the test says so.
- `test/cli-pref.test.ts`: a repository moved between two commands, a second
  clone, two workspaces, `--workspace` inferred and refused, a changed origin,
  reasons, dates, early changes, `pref keep`, the facts, and that no session
  and no event holds a reason.

On the code before the change, all nine tests of `test/cli-pref.test.ts`
fail, and so do the first two origin tests of `test/cli-draft-pr.test.ts`:
that code pushed the branch to the changed origin. The third passes there,
because a path-keyed `off` never moved; it guards the new keying.
`test/repository.test.ts` covers functions that did not exist.

The schema and the engine's pass change, so the scope is the full check.
`docs/design-m1.md` (Developer preferences), the CLI help, and AGENTS.md's
layout change with the code.

## Review

Rounds 1 and 3 of the plan found that a renamed, reused, or changed
repository could get an early push the developer had not allowed. The plan
answered with GitHub's repository ID as identity and a check of it before
each early write. It converged in round 5.

The developer then cut that: these cases are rare, and Callboard has no such
check today. Left out are GitHub IDs, renamed and reused names, merging and
splitting repositories, the unresolved state with its attention item and
command, and the ID check before each push or draft. They are filed as one
idea, with the design and the two findings.

Round 6, of the implementation, had five findings, all fixed. The upgrade
took an older GitHub address over a newer check of another origin. A
`[policy]` item could name a folder that had become another repository, and
`pref keep` would have kept that one's. Past CI runs followed the folder
instead of the PR's repository, as did past check runs. A folder that gained
an address in use lost its own values before being confirmed. Dates were
shown in UTC.

Round 8 had two. That last hold ended by itself when either side lost its last
preference, so a permission could spread between clones; the conflict is now
recorded. And a `[policy]` item went by an origin read up to ten minutes
before; it now reads it again.

Round 10 found that such a read still used a kept answer of `ssh -G`. That
answer is no longer kept apart from the folder's address.

## Risks

- **Accepted by the developer:** another repository could take over a renamed
  one's old name. Origin's URL is then unchanged, so that repository could
  get an early push or draft where `pr.draft-at-convergence` is on.
- A repository renamed on GitHub whose folder then takes the new URL is held
  like any changed origin, and its preferences must be set again.
- I390 (renaming a workspace) is in progress and must rename the `client`
  column of `prefs` and `repo_folders` too. Whichever merges second adds that.
- Until the watcher restarts, the earlier version reads the old rows and
  misses repository preferences set after the upgrade.

## Outcome

Shipped in PR #208, which merges the branch `repo-policy`. A repository's
preferences follow its origin address within one workspace. A folder whose
origin changed publishes nothing early until the developer confirms it. A
preference can hold a reason, and a key that needs one comes up again after
three months or a clear change. `NEEDS_REASON` is still empty:
callboard.233 adds the first key.

The review converged on `c4aea1a` in round 12, and GitHub's CI passed the
full check there. The preference tests, and two that a changed origin
publishes nothing early, fail on the code before. Not tested: a real push
to GitHub from a folder whose origin changed, since the tests use a local
remote and a fake `gh`.

After the merge, the watcher needs a restart (see Risks).

## Skill Feedback

### pr-guide (beta)

- **Confirmation:** its rule to report validation at its actual strength led
  to a look at CI's job list before the body claimed a pass. The list seemed
  to lack parts, since one numbering runs over both kinds of test. It was
  whole.

## Appendix: Skills Invoked

This list may be incomplete: the author's session was compacted before the
implementation.

- `review-exchange`: the answers to the review rounds.
- `pr-guide` (beta): the PR body.
- `engineering-journal`: closing this entry.
