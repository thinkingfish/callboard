# Engineering Journal

One durable, repository-local record per non-trivial effort: its goal,
evidence, decisions, implementation, outcome, and unresolved work. Issues
and pull requests are the task layer; the journal is the narrative and
decision layer.

Each entry is named `YYYY-MM-DD-<slug>.md`, after the date it was opened, so
this directory sorted by name is the chronological index. There is no index
table: one would repeat what the entries say, and every PR that adds a row
conflicts with every other open PR that adds one.

Each entry's frontmatter is the only source of its status:

```yaml
---
status: open        # open | shipped | no-go
opened: YYYY-MM-DD
updated: YYYY-MM-DD
prs: [123]          # filled when the entry is closed, after the PR opens
---
```

The entry's text is finished before its review converges. Once the PR is
open, one commit sets `status`, `updated`, and `prs`, on one line, and
changes nothing else. Callboard checks that commit itself, so no reviewer
reads it. A commit that changes more is reviewed.

An entry replaced by a later one takes the engineering-journal skill's
`status: superseded`, with `superseded_by` naming the replacement.

To list the entries, with each one's date, status, PR, and title:

```sh
callboard journal                    # every entry
callboard journal --status open      # only the open ones
callboard journal --repo PATH        # another checkout's journal
```

It reads the frontmatter each time and writes nothing. It exits with status
1, naming the file, when an entry has no status or no `opened` date.

The entries opened before 2026-11-29 were written on that date, after the
efforts, from Git history, PR bodies, and review threads. Their `opened`
date is the effort's first commit, in the developer's time zone (UTC−8).
