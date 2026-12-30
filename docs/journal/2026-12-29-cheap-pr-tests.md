---
status: shipped
opened: 2026-12-29
updated: 2026-12-30
prs: [207]
beta_skills: [pr-guide]
---

# Make the PR tests cheap, and check the PR decision over every case

Callboard task `callboard.231`. The branch `cheap-pr-tests` merges this entry,
in PR #207. The plan converged in review round 3. Steps 1 and 2 are built here,
as PR 1; step 3 is a task of its own. The times in the plan are from a scratch copy; what was built
is under "What PR 1 did".

## Goal

- `test/cli-draft-pr.test.ts` takes about half as long, and checks all it does
  now.
- What Callboard does next with a task's PR is one function, and a test checks
  its rules in every case.

## Outcome

The first goal is met: 203 s to 108 s, with every test and assertion kept. The
second is not part of this PR: step 3 was handed to a derived task, on the
branch `pr-decision`, with this entry and the planning sketches.

- The full check passed on `2827685`: 103 unit, 43 CLI, and 42 end-to-end files.
  CI passed on that commit merged with main at `0c568e3`.
- Review round 4 found that the new test of which calls start `gh` failed under
  `CALLBOARD_TEST_SPAWN=1`, where a tick has a process of its own and cannot use
  the answers given in the test's. The test now expects `gh` to start there
  (`2827685`). Round 6 converged.
- Not measured: what step 1 saves the live watcher.

## What PR 1 did

Before is `e756e50`, after is `41e6b21`. All four processes ran at the same
moment, one run, load about 25 on 16 cores; the file ran as two processes, as
under "What was measured".

| | Shared home | The rest | Sum |
| --- | --- | --- | --- |
| Before | 149.8 s | 53.1 s | 203 s |
| After | 69.1 s | 39.2 s | 108 s |

44 of 44 results passed each time (43 tests and the one that holds the shared
home). The plan expected 103 s plus a few for the tests kept on real programs.

**Step 1.** As planned. The context is read before the transaction that records
the prompt, so git does not run while the database is held for writing. The new
test in `test/cli-followup.test.ts` failed before the change: a settled pass
asked git twice whether the repository keeps a journal, for no prompt.

**Step 2.** As planned, with these choices:

- The guarded write is in `src/guardedwrite.ts`, and `src/ghwrite.ts` stays a
  program that always runs. One file for both would have to tell whether it was
  started or imported, and telling wrongly would end a write with status 0 and
  nothing written.
- `test/gh-here.ts` decides which calls are answered in the process.
- `gh.real(t)` puts every call back on the real path, until `t` ends.
- `test/cli-gh-here.test.ts` compares both forms on 30 `gh` calls and 11
  guarded writes, and checks which calls start `gh`. With the hook made to do
  nothing, that last test fails: 9 started where 0 should.
- In the call's row, directory, and files nothing differs but `pid`, which is
  not written: no process has it.

## Proposal in short

| Step | What changes | Whole file | Where |
| --- | --- | --- | --- |
| Today | | 205 s | |
| 1 | A pass builds a prompt's context only when it writes a prompt | about 175 s (derived) | PR 1 |
| 2 | Tests get GitHub's answers in their own process | 103 s | PR 1 |
| 3 | One decision function, checked in every case | 103 s | PR 2 |
| 4 | Git answers that cannot change are kept | about 96 s (derived) | not here: an idea |

The developer can stop after any step. Step 1 also saves the live watcher the
same work on every pass. Step 3 saves no time: it is there for what it proves.

PR 1 is this branch. PR 2 would be a derived task, started once PR 1 merges: it
changes production code that decides what is published, which deserves a review
of its own, and the existing PR tests, unchanged, then check it in half the
time.

## What was measured

At `e756e50`, load 19 to 24 on 16 cores, one run each. The file ran as two
processes, the tests that share a home ("with a draft open") and the rest; the
times are the two added up. All variants ran at the same moment, since the same
work took up to 40% longer from one minute to the next.

| Variant | Shared home | The rest | Sum |
| --- | --- | --- | --- |
| Today | 150.2 s | 55.1 s | 205 s |
| GitHub in the process | 89.8 s | 43.6 s | 133 s |
| And the context only when needed | 67.3 s | 36.0 s | 103 s |
| And every git answer kept for the pass (not safe, see step 4) | 56.8 s | 32.2 s | 89 s |

The runner's own record of the file's last pass is 244 s, gate and load
included.

Passes are 80% of today's time. What they start:

- **git**, about 9 ms a call and over 20 calls a pass. About half of them come
  from one line, below.
- **GitHub calls**, 630 in the file. Each is a shell, a Node process, and
  for a write a second Node process.

## Step 1: a prompt's context only when a prompt is written

`ensureFollowUps` (`src/engine.ts`) calls `taskCtx` first, on every pass, for
every open pair task, and uses it only inside the functions that write a
prompt. `taskCtx` starts about ten git processes: where the branch forked,
whether there is a journal, and which file declares the check. On nearly every
pass no prompt is written, and the answers are thrown away.

**Change:** build it the first time a prompt asks for it. Nothing is cached
between passes, so no answer can be stale.

**Test first:** a pass over a converged task with nothing new to tell starts no
`git cat-file` for a prompt's context. It fails today. A
prompt that is written still carries the same context, which the existing prompt
tests check.

The 175 s is today's 205 s less the 30 s this step saved on top of step 2. It
was not timed alone.

## Step 2: GitHub's answers inside the test process

**Change in `src/`:**

- `src/github.ts` gets one hook for tests, as `useProcDir` is now. It is given
  a command and returns its status and output. With no hook, nothing changes.
- With the hook, the call is still a row in `github_calls` with a directory,
  and its answer still goes through `out`, `err`, and `status` and is settled
  by the same code. Only the processes are gone.
- The body of `src/ghwrite.ts` (read, check, write) becomes a function that is
  given how to run a command. The child calls it with real programs, a test
  with the fake.

**Change in `test/`:**

- `test/fake-gh.ts` becomes a function of arguments and environment, plus the
  few lines that make it a program. Both forms use the same files, so commands
  a test spawns work as before.
- `fakeGh(e, { here: true })` turns the hook on for one environment. Only
  `cli-draft-pr` uses it in PR 1. `cli-publish-briefing` (120 s) is the next
  candidate, and not part of this task.
- **A call that is to be lost, held, or slowed always takes the real path**, as
  does any call while `CALLBOARD_GITHUB_WAIT_MS` is lowered. `fakeGh` decides
  this, not the test. In the prototype a held call without this rule waited for
  ever, since the test that would let it go was the one waiting.
- `CALLBOARD_TEST_GH=spawn` runs every test on the real path, to compare.

`git push` stays a real push.

**Tests first:**

- One test gives each command the fake knows to both forms and compares status,
  output, and the files left. It fails until the function exists.
- One test checks that a plain call starts no process, and that a held one does.

### What the real path covers, and who still checks it

| What | Still checked by |
| --- | --- |
| The detached call: shell, pid, output files, status last | the first two tests under "Keep the real programs", `test/cli-slow-github.test.ts`, `test/e2e-publish.test.ts`, every simulator run |
| An answer that comes passes later | `cli-slow-github`: "a push and a PR that take many passes happen once each…" |
| The time limit, and ending a call whole | `cli-slow-github`: "a write past its limit is ended, whole…" and its tests of processes that cannot be told for the call's own |
| A lost answer to a push, an open, or an edit | `cli-slow-github`'s tests of lost answers, and those below |
| A lost answer to a ready | only this file, so it stays real here |
| `ghwrite.ts` as a program | every real write above |

### Keep the real programs

| Test | Why |
| --- | --- |
| "a converged review is pushed and opened as a draft…" | the whole path once with real programs, and the exact `gh pr create` |
| "the dialog names the draft, its checks, and the default…" | the console's dialog over a real poll, edit, and ready |
| "a draft whose answer was lost is found by its text…" | lost create |
| "another task that recorded the PR while the answer to its create was lost…" | lost and held create |
| "close leaves the draft open…" (its second home) | lost and held create |
| "a first edit lost before GitHub took it…" (3) | lost edit, and passes that do not wait |
| "a newer approval goes over the text of the one before it…" | lost edit |
| "the approved text set by hand after a failed edit…" | lost edit |
| "a ready whose answer was lost…" and "a ready that never arrived…" | lost ready |

The first two are real throughout. The dialog test shares its home with others,
so it turns the hook off for itself and back on when it ends, passed or failed.
In the others only the calls that are lost, held, or not waited for are real.

### What happens to each test

No test is removed, merged, or shortened, and no assertion changes: 43 before
and after. The commands they compare (`gh.calls()`) are still the ones
Callboard made, since the fake logs them in both forms.

The tests not listed above change in one way: they no longer also start the
shell, `gh`, and `ghwrite.ts` programs. None of them asserts anything about
those. The table before last says where that is checked.

I looked for tests the decision check of step 3 could replace, and propose none.
Each also checks that the facts are read right, what status and attention say,
or what reached GitHub, which step 3 does not. With a median under 3 s
they are now cheap enough to keep.

The 103 s was measured with lost calls inside the process and the first two
tests too, so expect a few seconds more.

## Step 3: the decision as one function

### The function

`publishPass` and the functions it calls (`push`, `openDraft`, `open`,
`setBody`, `markReady`) mix what to do with doing it. `src/core/publish.ts`
gets `nextPublish(facts)`, which returns one of:

- nothing, or wait, with the reason
- note that GitHub already has the approved text
- push, open a draft, open the PR, set the text, or mark it ready
- refuse, for a reason the developer must see: a private name, a destination
  Callboard cannot check, a push that would need force

`publishPass` becomes a loop: ask, do it, ask again only after a push that
ended well or a noted text, as now. A pass makes at most one push.

**Facts are asked for, not handed over.** Each is a function, because some cost
a git call, some may answer "GitHub has not said yet" (`GithubPending`), and
none should be read when an earlier one decides. The order of the questions is
today's. So nothing asks GitHub about a task with no approval and no setting,
and a test can check that too.

About 24 facts: a write under way; approved, or approved before Callboard
published; the four that allow a draft before approval, below; the PR's state;
whether it has the approved text; converged; commits beyond the base; a private name in the commits or the text;
pushed; where origin pushes; whether the push would need force; how the last
push, open, edit, and ready ended; ready asked for; read since; at the converged
commit; edited by someone.

**What allows a draft before approval is four facts, not one.** The engine now
passes them in as one (`early`): delivery is on; the task is not parked; the
setting was on when Callboard first saw the round that converged
(`rounds.draft_ok`); and it is on now. The last two can differ either way. A
round that converged with drafts off must not be published because someone later
removed the repository's override, nor one that converged with them on after they
were turned off. The function asks for each by itself, and only once a round has
converged.

The refusals just before a write stay where they are, in the child: they
compare with what GitHub has at that moment. The rule for a lost open, now
inside `settleOpen`, becomes a function beside `ownPr` and `editOutcome` in
`src/core/ghwrites.ts`.

### The test of every case

The test gives a fact each of its values the first time anything asks for it,
the decision **or a rule**, and follows every branch.

- A fact the decision did not ask for cannot change the decision, but it can
  change whether the decision is allowed. Take out the private-name check, and
  the same push stands for a clean commit and for one with a private name. So a
  rule's own questions branch too, and each rule is checked on every completion
  that matters to it.
- What the decision read is recorded apart, before any rule asks. So a rule's
  question never hides that the decision asked for too much or too little.

In a sketch, the decision has 283 paths, which cover all 764 million
combinations. Fifteen rules, with the facts they ask for besides, make 4247
cases and take 31 ms. The rules, each written without looking at how the
function does it:

- before an approval, only a push and the placeholder draft, and only with
  delivery on, the task not parked, and the setting on both at convergence and
  now
- every push, approved or not, is of a converged commit with changes beyond the
  base
- one write at a time; nothing on a merged or closed PR
- a PR is opened only when none is on record, on a converged commit already
  pushed, and not after a failed attempt until the developer asks
- no commit or text with a private name leaves
- never a push that needs force or goes where Callboard did not check
- a failed step is not repeated by itself
- ready only when asked for, on the converged commit, with the approved text
  unedited
- an approved, converged, pushed change with nothing in its way is opened: a
  function that always waits would pass the others
- a text GitHub already has is noted, not set again
- a body approved before Callboard published opens no PR
- an open goes only where its destination was checked

And over what the decision read: nothing about GitHub for a task with no
approval that no setting allows, and the setting at convergence only for a round
that converged.

**Do the rules catch anything?** In the sketch each of 31 conditions was taken
out in turn, and the fifteen rules caught 30. The last, that nothing has
converged, changes only what is read, so the rules over the reads are what must
catch it; they are not in the sketch. Four broken versions (without the
private-name check, either half of the setting, or the check for changes beyond
the base) were also tried with the rules given one default for each fact the
decision had not read: none was caught. With rules that branch, all four were.

The test itself takes out each condition, so one that no rule needs fails it.
This is also what stands in for a failing-first test here.

### "No second PR after a lost answer" needs sequences

One decision cannot show it. A second test runs every sequence, up to a bound,
of: a pass whose create is answered, refused, or lost before or after GitHub
took it; the answer settled; an approval; a retry; someone else opening a PR.
It calls the real decision, the real guard of the child, and the real rule for
a lost open, against a small model of GitHub. A sketch of 12 steps reached 557
states in 44 ms and found no second PR. With the child's guard taken out it
found one in five steps.

### What this proves, and what it does not

It proves that, for any facts, the function's answer keeps the rules, and that
no sequence in the model opens a second PR.

It does not prove:

| Not proved | Checked by |
| --- | --- |
| The facts are read right from the database, git, and GitHub | the CLI tests of the PR, unchanged, and `test/e2e-publish.test.ts` |
| The call made does what the answer means | the same, by exact command and by what reached the fake GitHub |
| GitHub behaves as the model does | nothing here; the model is as good as the fake |
| The engine does what the function says over time | the simulator's `publish` rule, with drafts on in seed 58 (PR #204) |

## Step 4: git answers a pass asks for twice

After step 1, what repeats most is where a commit forked from the base and
whether it has commits beyond it: three or more times a pass.

- **Safe to keep:** an answer about full commit IDs only, such as whether one
  commit is an ancestor of another, or a file at a commit. Git can never give
  another one. "There is no such commit" is not safe: a fetch may bring it.
- **Not safe, even within a pass:** an answer about a branch, `origin/<branch>`,
  or a remote's URL. Callboard's own push moves the first two, sessions commit
  meanwhile, and the check of where origin pushes must be made just before the
  push. In the prototype that kept them, a head read before a push was used
  after it, and the push was recorded as failed. The kept read was the fake
  GitHub's own, but the engine's reads would go wrong the same way.

Keeping the safe ones took 14% off the time in passes, about 7 s of the file,
one paired run on the smaller half. That is little for a rule every later git
call has to respect. I propose it as an idea, not here.

## Checks

PR 1 changes `src/engine.ts` and `test/helpers.ts`, so it needs the full check.
PR 1's entry will give the file's time before and after, run side by side.
PR 2 changes only `src/` files the coverage map knows, plus new ones, so its
scope will also ask for the full check.

## Review

Round 1 agreed with the split, and with two tests that are real throughout. Its
two findings changed step 3: rules branch on the facts they ask for, and the
setting is two facts, with a rule for every push.

## Questions asked in round 1

1. Is the split right: PR 1 for time, PR 2 for the decision?
2. Are two tests that are real throughout enough in this file, given
   `cli-slow-github` and the simulator?
3. Is a rule missing from the list in step 3?

## Deferred or Reopen Items

- Step 3, on the branch `pr-decision`, once PR #207 has merged.
- Step 4, proposed as an idea: git answers that can never change.
- `cli-publish-briefing` (120 s) could take GitHub's answers in its own process
  too. Nothing is filed for it.

## Skill Feedback

### pr-guide (beta)

- **Confirmation**: "Name gaps that affect the claims of this change" put what
  the tests no longer run in a section of its own, before the validation.

## Appendix: Skills Invoked

The record is incomplete: the effort's first session was compacted.

- `review-exchange`: answering rounds 1 and 4.
- `pr-guide` (beta): the PR body.
- `engineering-journal`: closing this entry.
