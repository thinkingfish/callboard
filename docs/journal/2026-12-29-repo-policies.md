---
status: open
opened: 2026-12-29
updated: 2026-12-29
prs: []
---

# A repository's policies follow it, with their reason and a date to revisit

Callboard task `callboard.235`. Single-PR lifecycle: the branch
`repo-policy` merges it. This entry holds the plan, reviewed before any
code.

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
- GitHub's repository ID survives a rename: `gh repo view` of a public
  repository renamed years ago gives the same `id` under both names, and
  the new `nameWithOwner`. `visibilityOf` (`src/privacy.ts`) already runs
  that command, for `visibility` alone, and keeps the answer an hour.
- `prs.ci_json` holds the CI check's jobs with their start and end times.
  `callboard check` records each local run's duration under the common git
  directory, for 14 days. That duration includes any wait in the test queue.
- `private_checks.remote` holds the origin of a task's repository when its
  commit was checked, so a folder that is already gone may still have a known
  address.

## Plan

### 1. Which repository a folder is

Three small tables, one set of rows per workspace:

- `repositories (id, client, github_id, created_at)`.
- `repository_addresses (client, address, repository_id, seen_at)`, unique
  per workspace and address.
- `repository_folders (client, path, repository_id, seen_at)`, unique per
  workspace and path.

A repository preference's scope becomes the repository's ID (`R12`). The ID
belongs to one workspace, so criterion 2 follows from the key itself, and
`prefs` keeps its primary key. Text shows the address, or the folder where
there is none, never the ID.

**The address** is origin's, for any host, not only GitHub: a GitLab
repository moves folders too. A new `repoAddress` in `src/core/` extends
`normalizeRemote` with the forms above, and asks `ssh -G <host>` (offline)
what an alias stands for when the host has no dot. `normalizeRemote` itself
stays as it is, because publishing and an initiative's scope decide by it.
The answer is kept in memory per folder until `.git/config` changes or ten
minutes pass, so a view does not start git for every task.

**Lookup** (`src/repository.ts`) has one function that decides and never
writes, for the read-only console worker, and one that records its answer.
`pref set|unset|keep`, `task add`, and the watcher's pass over open tasks and
initiative repositories record.

| What Callboard finds | What happens |
|---|---|
| Known address, in a new folder | The same repository. This is the move and the second clone. |
| No origin | The folder is the identity. |
| A folder without an address gains one | The repository keeps its values and gets the address. If the workspace already has a repository there, the two merge. |
| Renamed on GitHub, origin unchanged | Nothing changes: the old address still names it. |
| Renamed, and origin updated, or cloned from the new name | One read of the new address gives its GitHub ID. The same ID adds the address to the known repository. |
| A fork | Its own address and ID, so its own identity, with no values. |
| A folder's origin now names another address, and GitHub has not answered | The folder's old values keep applying until it does. Dropping them could turn off a repository's `pr.draft-at-convergence off` and publish work. |
| The same, on another host, or GitHub says it is another repository | A new identity with no values. `pref show --repo` says that values set for the old address do not apply here. |
| Another repository is later created under the same address | The same identity, since the address is what the developer named. |

When two merge and both set a key, the value set last wins, and an event
names the key and the value dropped, but no reason.

**Existing rows.** Upgrading copies each repository row to every workspace
that has a task or an initiative in that folder. That keeps today's effect,
and later changes are separate. The address comes from the latest
`private_checks.remote` of a task in that folder, so a folder that has already
moved is found again where Callboard recorded one. The original row stays,
marked `moved_at`, because a watcher of the earlier version still reads it
until it is restarted. A row no workspace uses is left unmarked, and goes to
the first workspace that records the folder.

**Commands.** `pref set|unset|show --repo PATH` also takes `--workspace W`.
Without it, Callboard uses the only workspace that has work in the
repository, or the only one there is. Otherwise it refuses and asks for
`--workspace`. `pref show --repo` then shows what is in effect for that
workspace and repository.

### 2. The reason

`prefs` gains `because`, `basis_json`, `kept_at`, `revisit_at`, and
`moved_at`. `pref set … --because "<why>"` stores one line of at most 500
characters. Setting another value without `--because` drops the old reason,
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
  is never pushed, holds nothing up, and cannot be delegated.
- It comes early for a clear change only: public to private or internal, or
  the reverse; or cores or memory at least doubled or halved. An unknown
  visibility is no change. CI and check times are shown but never bring it
  forward, since they vary by the day. `none` silences early items too.

Like `[price]`, the item's commands run in the developer's shell. The
console gets no new dialog.

### 4. What Callboard knows of the repository

`pref show --repo`, and `--for <task>` when the developer runs it, end with:

- **Visibility**, with when it was read. The `gh repo view` call asks for
  `id` as well, and the stored answer gains it as a third word, which
  earlier versions ignore.
- **CI**: the median, over the workspace's latest ten PRs there whose CI
  check passed, of the time from its first job's start to its last job's end.
- **Local full check**: the median of the latest ten passing full runs
  recorded in the folder, partial runs left out, marked "with any wait for
  room". Runs of another workspace's tasks are not counted.

Each says how many runs it covers and how old the latest is, or that nothing
is recorded.

**Calls to GitHub.** The watcher re-reads visibility at most once a day per
repository that has preferences, and once for an address it has not met in a
workspace that has repository preferences. Without the daily read, nothing
would notice a repository turned private. A failed read waits a day too.
`pref` commands wait for no call.

### 5. Moved folders

Other records also name a folder and are lost in a move. They do not come
with part 1, since most must keep naming a real directory. They are filed as
an idea, listed there: tasks and their worktrees, initiative repositories,
tracked repositories, the writer's repositories and drift, schedules,
delegations limited to a repository, the advisor's memory of a repository,
and `lanes.paths` and `repos.roots`.

### Tests first

Unit and CLI files, no session. Each fails before its change:

- `test/repository.test.ts`: each row of the table above, every URL form, and
  that the deciding function and the recording one agree.
- `test/prefs.test.ts`: two workspaces with one repository, reasons, dates,
  early changes, and that no prompt, event, or push holds a reason.
- `test/migration.test.ts`: rows used by one, two, and no workspaces, and a
  folder that is gone. The schema fixture is generated, and an older one
  dropped if the test says so.
- `test/cli-pref.test.ts`: a repository moved between two commands, a second
  clone, `--workspace` inferred and refused, `pref keep`, and a session that
  asks for a reason.

The schema and the engine's pass change, so the scope is the full check.
`docs/design-m1.md` (Developer preferences), the CLI help, and AGENTS.md's
layout change with the code.

### Order of commits

1. Identity, its tables, and the upgrade.
2. The reason, and `NEEDS_REASON`.
3. The facts, and the daily read.
4. Revisiting.
5. Docs, and this entry.

## Risks

- I390 (renaming a workspace) is in progress and must rename the `client`
  column of the new tables too. Whichever merges second adds that.
- Until the watcher restarts, the earlier version reads the old rows and
  misses repository preferences set after the upgrade.

## Outcome

Open: the plan awaits review.
