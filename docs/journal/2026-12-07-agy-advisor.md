---
status: shipped
opened: 2026-12-07
updated: 2026-12-08
prs: [123]
beta_skills: [pr-guide]
---

# Run the workspace advisor on agy, in a lane of its own

`callboard pref set --workspace <w> advisor.harness agy` makes agy, the
Antigravity CLI, the harness of a workspace's advisor sessions and its
memory-maker. agy always starts in a lane of its own, whether or not
`lanes.enabled` is on, and in that lane it runs with
`--dangerously-skip-permissions`. Outside a lane it never starts. Callboard
task `callboard.138`, on the branch `agy-advisor`. Single-PR lifecycle.

## Goal

Build items 1–8 of "agy as a Callboard harness" in
`docs/agent-harnesses.md` (as of 1737ab07fb), with the developer's
decision of 2026-12-07 in place of its mode discussion: agy runs only in
a lane, with its permission checks off, and the lane is its only
boundary. The advisor role only; authors and reviewers stay on Claude and
Codex.

## Decision Criteria

Written at the start of the task, from its brief:

1. With `advisor.harness agy`, the workspace's advisors start on agy in a
   lane; they take briefings and consults, report idle, and close as the
   Codex and Claude advisors do.
2. Where the lane cannot start (no bubblewrap, or something a bind needs
   is missing), the launch is refused with a message that says what to do;
   it never falls back to running without one.
3. Nothing in the developer's `~/.gemini` is edited; if the hooks need
   a change there, Callboard ships a command that makes it, and the
   developer runs it.
4. No test starts the real agy.

## Scope

In: the harness, its launch and lane, `callboard hook agy`, agy's screens
in the tmux adapter, the fake-agent's agy mode, `callboard lanes show`,
and the refusals. Out: authors and reviewers on agy, and item 5 (usage
and quota), proposed as an idea (see Deferred).

## Evidence

Measured with agy 1.5.25 in a scratch repository under the session's temp
directory, with one-line prompts, inside a bubblewrap lane built like
Callboard's (system read-only, scratch home and `/tmp`, `~/.local/bin`
read-only, `~/.gemini` read-write, the repository read-write). The
credential files were bound by their directory and never opened.

- **The login needs the keyring, over D-Bus.** In a lane with no session
  bus, `agy usage` answered "Please sign in". With the session bus socket
  bound, it worked. Binding `~/.gemini` alone is not enough: agy keeps its
  token in the desktop keyring (the secret service).
- **A filtered proxy is enough.** Through `xdg-dbus-proxy <bus> <socket>
  --filter --talk=org.freedesktop.secrets` (0.1.7, `/usr/bin`), the login
  worked. Through the same proxy, a call to `org.freedesktop.systemd1`
  answered `ServiceUnknown`, so the lane cannot ask the user's systemd to
  run a command outside it (`systemd-run --user`), which a bound bus would
  allow. The proxy starts and makes its socket even when the upstream bus
  is unreachable, since it connects lazily.
- **Where agy reads hooks.** From `<cwd>/.agents/hooks.json` (even when
  cwd is not a git repository) and from each `--add-dir` directory's
  `.agents/hooks.json`. Not from `~/.agents/hooks.json`.
- **agy's cwd is the first workspace by name.** agy sorts its workspace
  paths, and its commands run in the first. An `--add-dir` of
  `/home/<user>/.cbhooks` moved the shell's `pwd` there, away from the
  checkout; the same directory bound at `/~callboard`, which sorts after
  any home path, left it on the checkout.
- **Skip-permissions in a lane.** With `--dangerously-skip-permissions`,
  the file tool wrote outside every workspace without asking, and shell
  commands ran; the lane's binds were the only limit.
- **Hook events.** `SessionStart` fires with the first prompt, not when
  the TUI starts. Its payload has `conversationId`, `transcriptPath`
  (under `~/.gemini/antigravity-cli/brain/<id>/`), `cwd`,
  `workspacePaths`, `lastUserInput`, and `modelName`. `PreInvocation` with
  `invocationNum` 0 fires for each new prompt, with `lastUserInput` that
  prompt, including a second pasted prompt. `Stop` fires per turn
  (`terminationReason` `NO_TOOL_CALL`, `fullyIdle` true). The hook's
  environment inherits `CALLBOARD_LAUNCH`. agy has no end-of-session hook.
- **Screens.** The submitted prompt echoes as `> text`; the input box is a
  `>` between two `─` rules, with a grey (256-color 246) mode hint when
  empty; the spinner is a braille glyph and `Generating...` or `Running
  command...`; prompts typed while busy are queued. `/exit` exits 0 and
  prints how to resume.
- `--settings '{"trustedWorkspaces": [...]}'` avoids the trust question.

## Design and Implementation

**The lane: narrower than the workspace's.** An advisor on agy gets
`agyLaneFor` (`src/lanes.ts`), the workspace's lane with three changes:

- read-only, as the writer's is: the workspace's repositories and
  worktrees and their git metadata cannot be written; the advisor's own
  checkout or directory and its cases are bound read-write, and the
  checkout's git metadata (its git directory, the common directory, the
  pointer to them) read-only wherever it lives, with no PR-body directory.
  Review round 1 found the lane plan still listed the git write binds a
  pair session gets; a final pass demoted them for repositories of the
  workspace, but not for a repository whose git directory is kept apart
  (`git init --separate-git-dir`), which `test/cli-agy.test.ts` now
  covers;
- agy's profile alone: the workspace's Claude, Codex, and fake profiles
  are left out, and besides `~/.local/bin`, `~/.cargo/bin`, and git's
  configuration, the only programs' directories bound are node's, git's,
  and agy's;
- the hooks file and the keyring proxy (below).

Why narrower: with its checks off, agy runs any command and writes any
path the lane binds, so the lane is all that stands between it and the
developer's other work. The advisor never commits, never records a review
round, and needs no other harness's login, so none of that is bound.
A program installed as a plain file in `~/.local/bin` or `~/.cargo/bin`
now binds that directory alone, not all of `~/.local`, whose `share/`
holds `keyrings/` and other programs' data. That applies to every lane.

**Hooks without touching `~/.gemini`.** The lane carries the hooks file.
The launch writes `.agents/hooks.json` into the session's scratch
(`provided/`), binds it read-only at `/~callboard`, passes that as
`--add-dir`, and trusts it. The hooks run `callboard hook agy --launch N`
on `SessionStart`, `PreInvocation`, `PostToolUse`, and `Stop`. Nothing is
installed in the profile, so the developer runs nothing for hooks. The
writable directories are not passed as `--add-dir`: that could move agy's
cwd, and with its checks off it writes there anyway.

**The keyring.** The lane's shell starts `xdg-dbus-proxy` beside bwrap,
with its socket in the session's scratch `/tmp` and only
`org.freedesktop.secrets` passed, waits up to 10s for the socket, and
stops the proxy when bwrap exits (`LANE_KEYRING_SHELL`,
`src/core/lanes.ts`); inside, `DBUS_SESSION_BUS_ADDRESS` names it.
The proxy runs in its socket's directory and is given the socket's bare
name. The first full check failed without that: under the test runner's
temp root, the socket's path was 108 bytes, past the 107 a Unix socket's
address holds, and the proxy never made it. A long workspace name under
the default `/var/tmp` scratch could do the same.
Residual risk: agy, through the proxy, can read every secret in the
developer's unlocked keyring, not only its own token. `callboard lanes
show` says so. The Secret Service has no per-application scope: any
client of an unlocked collection may read any item in it.

**Can the keyring be narrowed?** Asked by the lead after review round 1.
Measured 2026-12-07 with agy 1.5.25 and `xdg-dbus-proxy` 0.1.7, in the
scratch lane, with `agy usage` (a quota query, no model call). The proxy
ran with `--log`, which prints each message's method and path, never its
body. No secret was read, and the keyring was not changed by anything but
agy itself.

- **What agy calls.** agy is a Go binary that uses `zalando/go-keyring`
  (its strings name the package and its Secret Service calls). One
  `agy usage` made these calls on `org.freedesktop.secrets`:
  - `Properties.Get` (the `Collections` property), `Service.OpenSession`,
    `Service.Unlock`, and `Session.Close`;
  - `Collection.SearchItems` on `/org/freedesktop/secrets/collection/login`;
  - `Item.GetSecret` on one item, `…/collection/login/12` on this machine;
  - once, last, `Collection.CreateItem` on the login collection, as it
    saved a refreshed token.

  After the CreateItem, the item was still `…/login/12`, and it is the
  only item with `service=gemini`. Its attributes are `service=gemini`,
  `username=antigravity` (a key compiled into agy, not the account), and
  the generic schema. I read only the attribute names and these two
  values, never the label or the secret.
- **Possible: per-method, per-path `--call` rules.** In place of `--talk`,
  the proxy took:
  - `Properties.Get`, `OpenSession`, and `Unlock` at
    `/org/freedesktop/secrets`;
  - `Session.Close` at `…/session/*`;
  - `SearchItems` and `CreateItem` at `…/collection/login`;
  - `Item.GetSecret` at `…/collection/login/12` only.

  `agy usage` then worked, with no sign-in prompt. From the same lane,
  the proxy itself refused each of these with `AccessDenied` (not the
  service's "no such object"):
  - `Item.GetSecret` on any other item path;
  - `Properties.Get` of an item's label;
  - the batch `Service.GetSecrets`, which names its items in the message
    body, where no rule can see them.

  So the lane could read agy's own secret and no other.
- **What such rules cannot close.**
  - `SearchItems` still lists every item path in the login collection
    (paths only: no labels, attributes, or secrets).
  - `CreateItem` must stay open for agy to save a refreshed token. A
    rule cannot see its body, so agy could add items, or, with `replace`
    and another item's attributes, overwrite that item's secret. That is
    a write, not a read, and it comes from the Secret Service spec, not
    a measurement here.
  - `Unlock` takes its paths in the body. Without `Prompt.Prompt`, which
    the rules leave out, it cannot unlock a locked collection. If the
    login keyring is locked, agy cannot ask the developer to unlock it.
  - The item's path is per machine and changes if the item is deleted
    and made again (a fresh sign-in). Callboard would have to find it at
    each launch, outside the lane, with `SearchItems` on
    `{service: gemini, username: antigravity}`. That returns a path,
    never a secret, and needs a D-Bus client such as `gdbus`, since
    Callboard has no D-Bus library. If no item is found, the launch
    would be refused with "sign in to agy once outside Callboard".
- **Not possible: a collection of agy's own.** go-keyring always uses
  the `login` collection, or the default alias when there is none (both
  paths are compiled in; agy has no setting for it). Callboard cannot
  move agy's token without changing agy.
- **A step only the developer can take.** Move the secrets they care
  most about out of the login keyring into a keyring of their own that
  stays locked, for example a "Sensitive" keyring made in Seahorse
  (Passwords and Keys) that is not unlocked at login. While it is locked,
  no rule set and no client can read it, agy included. That is a change
  to their keyring, so Callboard does not make it.

This revision keeps `--talk=org.freedesktop.secrets` and does not build
the narrowing. Whether to build it, to accept the risk as it stands, or
to take the keyring step above is the developer's decision.

**Refusals.** No bubblewrap, no `xdg-dbus-proxy`, or a session bus
address whose every endpoint is a Unix socket that does not answer. The proxy makes its own socket before it ever reaches the
bus, so a dead bus would otherwise show only inside the session, as a
login agy cannot find. Callboard reads `DBUS_SESSION_BUS_ADDRESS` as D-Bus
does: a `;` list tried in order, its values `%`-escaped, `unix:path=` and
`unix:abstract=` alike. It connects to each socket in a child process,
and refuses the launch only when every address is a socket that does not
answer. Otherwise the proxy gets the address as given and falls back
through the list itself: through `tcp:` on port 1 and a missing socket to
the live bus, `xdg-dbus-proxy` 0.1.7 reached it, measured. An address of
another transport is the proxy's to try. Review round 3 found the first
version of this check read the address as a bare path: it refused a live
bus whose name needed escaping, or that came second in a list, and it
passed a socket file nothing listened on. Round 5 found the second
version handed the proxy one address, the first it could not try, which
dropped the live one after it. Round 7 found an empty
`DBUS_SESSION_BUS_ADDRESS` was tried as unset but handed to the proxy
empty; it is now unset in both.
the launch is refused with "agy runs only in a lane of its own, with its
permission checks off, but <problem>. Fix that, or run the advisor on
another harness: callboard pref set --workspace <w> advisor.harness
codex". `buildLaunch` itself refuses agy without a lane.

**The rest.**

- `callboard hook agy` reads the camelCase payloads; `PreInvocation`
  with `invocationNum` 0 is recorded as `UserPromptSubmit` (receipt, by
  the prompt's nonce); it answers agy with `{}`.
- Startup is confirmed as Claude's is, by `SessionStart` naming a
  transcript under the profile; agy names its own session, so Callboard
  gives none.
- The tmux adapter reads the braille spinner as busy, agy's command and
  trust questions as dialogs, and its input box. A question counts only
  as agy draws it, a line of its own with numbered options below it, so
  a reply quoting the words is not a dialog (review round 1).
- No advisor session on agy is kept on standby: a lane is fixed when its
  session starts, so a standby session would not bind the checkout of the
  work it took later. The first e2e run caught two standby sessions
  started on agy.
- agy is advisor-only: `writer.harness` and template roles refuse it.
- A task's switches (#122, `task skills-off`, merged from main after this
  branch was cut) are refused on agy, as Codex refuses a plugin: agy has
  no way to turn a skill or plugin off for one session, so it would have
  started with them on.
- agy's transcript is not read for usage, and its profile's settings are
  not read for a model; the agents view says its quota is not read.
- The CI runner installs `xdg-dbus-proxy`, so `test/e2e-agy.test.ts` runs
  there instead of skipping.

Not done from the doc's list: `PreInvocation` does not map to a state of
its own, as only the first of a turn matters and it already reads as
working. Close kills an advisor's session, as on every harness
(`endAdvisorSession`), and the test checks the keyring proxy ends with it.

## Outcome

Shipped: the branch `agy-advisor` merges it, in PR #123. The review
converged at round 9, on 4d87599, after four rounds of findings: the
read-only git binds (round 1), the dialog layout and the help (round 1),
and the session bus check (rounds 1, 3, 5, and 7). The full check passed
on 4d87599 on a clean tree.

The criteria, as tested:

1. Met in simulation. `test/e2e-agy.test.ts` runs the fake harness in
   agy mode under a real bwrap and `xdg-dbus-proxy`. An advisor on agy,
   with lanes off, starts in its lane, briefs, and answers a consult in
   the same session. Its memory-maker writes the advisor's proposal. It
   reports idle, closes, and its proxy ends. Real agy has not yet run
   under Callboard's own launch. What it was measured to do by hand is
   under Evidence. The first real briefing is the first end-to-end run.
2. Met. Without bubblewrap, without `xdg-dbus-proxy`, or with a session
   bus address whose every endpoint is a Unix socket that does not
   answer, nothing starts, and the refusal says what to do. An address
   with an endpoint of another transport (`tcp:`), which Callboard
   cannot probe, goes to the proxy untried; if that bus is down, it
   shows only after launch, as a login agy cannot find.
3. Met. The hooks file comes with the lane, and nothing in `~/.gemini` is
   written by Callboard.
4. Met. No test starts the real agy.

The keyring risk stands as built: the proxy passes the whole Secret
Service. Whether to narrow it is the developer's decision (see "Can the
keyring be narrowed?").

**What the developer runs once.** Nothing for hooks. `bubblewrap` and
`xdg-dbus-proxy` must be installed (both are on this machine), and agy
signed in once outside Callboard, which it is. The watcher must see the
desktop session's bus (`DBUS_SESSION_BUS_ADDRESS` or
`$XDG_RUNTIME_DIR/bus`).

## Derived Documents

`AGENTS.md` (Layout). `docs/agent-harnesses.md` belongs to
`callboard.137` until it merges, so this entry, not that doc, records the
lane decision and the measurements.

## Deferred or Reopen Items

- Usage and quota for agy (the doc's item 5): read its transcript for
  token use and its status line for quota. Proposed as an idea.
- Narrowing the keyring proxy to agy's own item (see "Can the keyring be
  narrowed?"): waits for the developer's decision. If built, the `--call`
  rules above, with the item's path found at each launch; it would need
  updating if agy's keyring library or its item's attributes change.
- agy updates often; its screens, hook payloads, and hook locations are
  not a stable interface. A changed version is the first suspect when an
  advisor on agy stops confirming or reporting idle.

## Skill Feedback

### pr-guide (beta)

- **Confirmation** — "Report validation at its actual strength" kept the
  hand measurement of real agy apart from the simulated end-to-end run in
  the body. It also brought out that real agy has never run under
  Callboard's launch, which the advisor had suggested stating too.
- **Friction** — The developer's PR bodies have a target under about 400
  words. The draft ran to about 460, mostly the commit-pinned links the
  skill asks for in "Where to look". I tightened the prose rather than
  drop the links.

## Appendix: Skills Invoked

- `superpowers:test-driven-development` — each new test shown failing
  before the code.
- `engineering-journal` — this entry.
- `pr-guide` (beta) — the PR body.
