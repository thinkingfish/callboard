---
status: shipped
opened: 2027-01-01
updated: 2027-01-02
prs: [267]
---

# Gaps in finding private names and old workspace names

Callboard task `callboard.288`, from ideas I558, I559, I560, and I561, which the work
of `2027-01-01-private-names.md` and `2027-01-01-small-commands.md` left. Single-PR
lifecycle for the branch `small-names`, which merges this entry.

## Goal

Four small gaps close, each in a commit of its own, with a failing test first.

## Changes

- **I558.** `workspace rename` and `workspace forget` list the schedules of the
  workspace whose saved brief has the old name as a word, each with its
  `schedule edit` command, and do what was asked. Callboard does not change a brief:
  the word may mean something else there. `acme-tools` and `my_acme` do not count as
  `acme`. A paused schedule is listed, and a removed one is not.
- **I560.** `[pr-body-edited]` shows `<private>` for a listed name, in every view. The
  developer's unscoped view names what was found on its own line, as the other items do.
- **I561.** The check before a push reads every file as text (`git show --text`),
  whatever git or the attributes say. NUL bytes are left out of each line, which finds
  an ASCII name in UTF-16 text, which git takes for binary.
- **I559.** `pref add` and `pref set` read, once, the PRs that no poll reads any more:
  merged, or of a closed task. They print each that shows an added name and each that
  was not checked, and why.

## Decisions

**A large commit is read in parts (I561).** Git may answer with at most 64 MB. With
binary files in the answer, more commits pass that. Such a commit is read by file, in
halves, until each part fits. A file renamed there is read whole, which may report a
name that was published already, and misses none.

**A file too large alone holds the push (I561).** The `[private-name]` item names it
and says to take it out of the commits that add it. So does a file whose path is not
UTF-8, in a commit that has to be read in parts: git could not be asked for it, and
would say nothing. That a file is too large is kept in memory for the watcher's life,
so no pass reads up to 64 MB again to find it out. Before, such a binary file was
pushed unread.

**The raw content is read, and its places are bounded (I561).** A diff's text converter
may say nothing of a name that the push publishes, so none is used (review round 1). A
name that only a converter shows, as in a PDF, is then not found. A binary file may hold
a name any number of times, and 150,000 of them ended the check with an error and no
item (round 1). The check now gives the first 20 lines of a file for each name and
counts the rest, which also keeps the author's prompt short.

**One comparison finds a name and hides it (I560).** A name was found in the lower case
of a text and hidden by a pattern that ignores case. The two differ for some letters, as
in `İstanbul`, whose lower case is longer, and the name then stayed in view (the advisor,
and round 5). Both now use one folded text, and what is found in it is taken back to the
characters it came from.

**Checks are made again once (I561).** A commit found clean before may hold a name in
a binary file. The key a check is kept by now ends in `+text`. Older checks are made
again, and a dismissal stands unless more is found. A place that counts a file's further
lines is no more than the same lines given one by one before; the advisor found that it
was taken for more, which undid the dismissal.

**Old PRs are read by the command, not by the watcher (I559).** A queue the watcher
works through would need its own state, its own retries, and attention items for closed
tasks, which attention does not list. The command needs none of that. The developer
who adds the name is there to read what it says, and adding the name again asks again.
It is small enough to build: one file, `src/pastprs.ts`.

**Its limits (I559).** One GraphQL question asks for 20 PRs. The newest 1,000 are read,
in at most 100 questions, where GitHub allows 5,000 points an hour. Asking whether a
repository is public is one of those questions, which the advisor found uncounted. An
answer kept from the last hour is not one, so trying again goes on from there (round 5).
Older PRs are counted in the output. Repositories known to be private are skipped. When
a question fails for one PR, its batch is asked again in halves. When it fails for any
other reason, the rest of that repository is listed as not checked, without more
questions. The first version left out the second half of a batch when the first half
failed that way (round 1).

## Results

Each test failed before its change, run as
`node --test --test-name-pattern="<name>" test/<file>.test.ts`:

| Test | Failure before |
| --- | --- |
| `cli-workspace-rename`, "rename and forget list…" | the output had no line about schedules |
| `cli-publish-briefing`, "the item for an edited body…" | no `<private>` in the scoped item, which quoted the name |
| `cli-private-range`, "the added lines of a file git shows no diff of…" | `logo.bin` and `strings.txt` were not found |
| the same, "a commit too large…" | `private-check` exited 2 for two files of 33 MB, where 1 was wanted |
| the same, "a file is read as it is…" | `No private names found`, and, past that, no check on record |
| `cli-past-prs`, "when GitHub goes away…" | PRs 29 to 20 of the batch were not named |
| the same, "a dismissal from before…" | the dismissed `[private-name]` item came back |
| `cli-past-prs`, "asking whether…" | 103 questions to GitHub, where 100 were wanted; later, a second try read no PR |
| `cli-publish-briefing`, a name whose case changes in Deseret, and one in Turkish | the name was found, and shown |
| `cli-past-prs`, the other three | no line about PRs, and no question to GitHub |

- The third test first put `.gitattributes` in the author's worktree, and git reads the
  attributes where the check runs, so the `-diff` file was found before the change too.
  It now uses the repository's `info/attributes`. In this form it was run again on the
  earlier check, which pushed the commit with all three files.
- The fourth test was seen to fail with files of 33 MB. It took about 30 seconds, so it
  now sets a limit of 1 MB (`CALLBOARD_GIT_ANSWER_MB`, read in test homes only). In this
  form, on the earlier check, it fails because nothing says the large file is not read.
- The form of the GraphQL question was tried once against GitHub, for one PR that is
  there and one that is not. The answer was as `test/fake-gh.ts` gives it.

## Known limits

- A name inside compressed content, as in an image or an archive, is not found, nor is
  an accented one in UTF-16 text.
- What Git LFS keeps outside the commit is not read.
- There is no way to let through one file that is too large to read, other than to take
  it out or to have no names marked private.
- Of a PR's comments the first 100 are read, whoever wrote them. A later briefing is
  not checked, on another try either; the output names the PR.
- A PR a task had before its present one is not read, since only the present one is on
  record with its state.

## Appendix: Skills Invoked

- `superpowers:test-driven-development`: a failing test before each fix.
- `engineering-journal`: this entry.
