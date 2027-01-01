---
status: shipped
opened: 2027-01-01
updated: 2027-01-01
prs: [251]
---

# Small faults in commands

Callboard task `callboard.278`, from ideas I499, I492, I477, I476, I420, and
I159. Single-PR lifecycle for the branch `command-faults`, which merges this
entry.

## Goal

Fix six small faults that do not depend on one another, each in a commit of its
own, and move no code to other files: a planned stack splits the big files soon.

## Decision Criteria

- Each fault is checked on main (`113b91df`) first. One that is fixed already,
  or is no fault, is left alone and recorded here.
- Each fix has a test that failed before it, for the fault it names.

## What was found and done

**`--client` in the words of an answer (I499).** Every argument that was
`--client` or began with `--client=` was rewritten before any command knew which
arguments were flags. An answer of `--client=orchard` was recorded as
`--workspace=orchard`, and so were a note, a task's title, and a progress line.
The old spelling is now read where a command parses its flags (`readingClient`
in `src/cli.ts`), and where the gates look for the workspace a command names. A
command that takes no workspace now names the flag as it was typed
("Unknown option '--client'"). The delegate gate refuses `close` with
`--client` as it does with `--workspace`.

**Names of new workspaces (I492).** `workspace set` took any text. A new name
must now pass the check a rename makes: letters, digits, `.`, `_`, and `-`, a
letter or digit first, at most 64 characters. A plain name is refused too when
its advisor's or writer's folder would be, hold, or lie in another workspace's,
as `globex` beside an old `./globex`, or through a link. A workspace that exists
under an odd name can still be set and used. Two kinds refuse no new name, since
they would block them all: one named `..`, whose folder is around every other's,
and one whose name no folder can have, such as 256 letters. Round 1 of the review
found the link that leads inside another's folder, and the long name.

**An instruction of another workspace (I477).** `instruction change` and `end`
from the developer's shell now refuse a `--workspace` that exists but is not the
instruction's, and name the one that is.

**File names git quotes (I420).** The writer's drift check and the journal
entries in a briefing's case now read names with `-z`. The drift check had the
fault a second time, in its `git grep` for the docs that cite a change: a doc
named `réglages.md` was dropped. That is fixed with it, for a name that holds a line
break too (round 1). The advisor found that git's own settings (`grep.lineNumber`,
`grep.column`, `color.ui=always`) put more in that output and hid every doc that
cites a change, on main as well. The search now turns them off.

**Two commands for one failed input (I159).** A refused launch now returns its
reason apart from the command it ends with (`why` in `StartResult`), and the
writer keeps the reason. The item names `callboard writer retry` alone. The
comment on `retryInput` the idea calls stale was corrected on main already.

**The pager that prints a report twice (I476): no fault on main.** The idea saw
`EPIPE` from Node's own `spawnSync`. Callboard's is the one in `src/spawn.ts`,
which since #106 passes input as a file and never as a pipe. With 2 MB of text
and a pager that reads one line, Node's gives `EPIPE` with status 0, and
Callboard's gives no error with status 0. `page()` called directly with such a
pager reports that the text was shown. `test/sandbox-io.test.ts` already checks
that every file uses that `spawnSync`. Nothing was changed.

## Results

Each test failed before its change:

| Test | Failure before |
| --- | --- |
| `cli-workspace`, "--client in the words of an answer…" | the answer is `--workspace=orchard`, expected `--client=orchard` |
| `cli-workspace`, "workspace set refuses a new name…" | `workspace ./acme saved`, status 0 where 2 is expected |
| `cli-workspace`, "…whose folder leads, by a link, into another workspace's", after round 1 | `workspace inside saved`, status 0 where 2 is expected |
| `cli-workspace`, "an old workspace whose name no folder can have…", after round 1 | `ELOOP` thrown for the new name `second` |
| `cli-standing`, "the developer changes or ends an instruction under --workspace…" | `G1 changed: text`, status 0 where 2 is expected |
| `writer`, "drift: a changed file and a doc whose names git quotes…" | `1 file changed, and no doc names them` |
| the same test, a doc with a line break in its name, after round 1 | the doc is missing from the drift input |
| `writer`, "drift: the docs that cite a change are found whatever git is set to show…", after round 3 | `grep.lineNumber`: `1 file changed, and no doc names them` |
| `cli-overview`, "a case lists a journal entry whose name git quotes" | the entry is missing from `case.md` |
| `writer`, "an input fails, saying why…" | the item says `then run: callboard start writer-acme --role writer` |

Two existing tests made odd names with `workspace set`: one in
`cli-workspace-rename`, and one in `cli-lanes` ("Team West"), which the first
quick check found. Both now add them as rows, as an older version left them.

## Deferred

Both are read in the code, not reproduced, and proposed as ideas:

- The advisor keeps a refused launch's `callboard start` command in its reason,
  as the writer did.
- The prompt that asks for a rebase lists changed files without `-z`
  (`src/stackwork.ts`).

## Appendix: Skills Invoked

- `superpowers:systematic-debugging` — checking each fault on main before its fix.
- `superpowers:test-driven-development` — failing tests before each fix.
- `engineering-journal` — this entry.
