# Callboard implementation kickoff

I use Claude and Codex to review each other’s work before it reaches a PR. Today I read the last signature in a review thread, switch terminals, and tell the next agent to act. Please build the first Callboard milestone around removing that relay. I still want to choose who works on each project, keep client accounts separate, and answer questions that need my judgment.

**Where things are.** Callboard’s code lives in [thinkingfish/callboard](https://github.com/thinkingfish/callboard). The repo is new. It holds this letter at `docs/kickoff-m1.md` and the v1 requirements at `docs/requirements-v1.md`, and nothing else yet. Start by reading the requirements. There are no repository instructions, so record the conventions you choose where both harnesses will read them. Where this letter and the requirements disagree, follow this letter and tell me about the conflict. The trial runs in two repos. The first is this one, under my company’s profiles: whichever of you authors a Callboard change, the other reviews it, so the exchange is real. You have my go-ahead to install the `review-exchange` bridge in this clone. The second is Customer’s repo, `<CUSTOMER_REPO>`, at `~/workspace/<CUSTOMER>/<CUSTOMER_REPO>`, under the Customer profiles. It already has the bridge installed. If it turns out to be missing or outdated, you may install it, since the bridge is local to the clone. There, run shadow mode only, against exchanges I relay myself, until Callboard has passed on this repo and I turn delivery on. [Review-exchange protocol](https://github.com/iopsystems/skills-mcp/blob/main/skills/repository/review-exchange/SKILL.md)

You may launch sessions only under these profiles:

- `~/.claude`, the Claude Code default and my company’s profile;
- `~/.codex`, the Codex default and my company’s profile;
- `~/.claude-<customer>`, the Claude Code profile for Customer, selected with `CLAUDE_CONFIG_DIR`;
- `~/.codex-<customer>`, the Codex profile for Customer, selected with `CODEX_HOME`.

Do not start a session under any other account. Both sets are professional accounts and must stay separate. Customer’s initiatives bind to the two Customer profiles, my company’s work binds to the defaults, and neither may fall back to the other. Where a walkthrough says “personal profile”, use my company’s. For the missing-profile case, bind a stand-in client to a profile directory that does not exist. There is one real customer and no personal account here, so report as simulated whatever in walkthroughs 8 and 22 needs a second customer or a personal account.

You are building Callboard under my company’s account. Callboard itself may read Customer’s review thread on this machine, but do not open Customer’s files, review rounds, or anything Callboard has stored about Customer in your own session. If you need to debug there, tell me.

In this letter a *harness* is an agent CLI (Claude Code or Codex). A *runtime adapter* is whatever launches sessions and delivers prompts to them.

**Shadow first.** Have Callboard predict whose turn it is while I relay a real exchange by hand. Prediction needs only the thread and the role assignments, so it works with sessions I started myself. A prediction can also be “nobody, the review has converged” or “nobody, waiting on Yao”. Signed rounds show who acted but not when I held the relay for a decision, so give me a quick way to mark each prediction right or wrong.

The bar is two complete exchanges, one of them with a decision pause, with no prediction naming the wrong role or account and no missed pause. Report the results. I turn on automatic delivery myself, per initiative, after reading that report.

## What I want to see in the first demo

1. I preview an author–reviewer pair and can inspect each role, harness, model, permission mode, worktree, agent name, and client profile before any session starts. One explicit **Start** launches both. The reviewer waits while the author works. A second initiative can reverse the Claude and Codex roles. A missing client profile calls for my attention even if another of my profiles is available.
2. The author submits a revision with the inputs selected for review. The reviewer gets the draft and its explicit context. An assumption mentioned only in the author’s conversation stays private. A signed finding goes back to the author automatically, and the revised work returns to the same reviewer with its prior finding. I can see what each participant is waiting for without opening either terminal, and I can read the exact prompt text Callboard sent for each handoff.
3. Either agent can raise a question for me. I can see the exact question, the affected task, and where to answer. Once I answer, the pending exchange resumes. An independent task in the same initiative keeps moving throughout.
4. If the reviewer launch fails, I see the failure while the author is still working and can retry the reviewer alone. Also interrupt Callboard after a reviewer starts and, separately, after a prompt is sent but before acknowledgment is recorded. On restart, Callboard reconciles the outstanding action with the available evidence. If the outcome is still uncertain, it shows me what needs resolving. A restart must never silently create a second reviewer or send the same prompt twice.
5. The reviewer signs a round with no findings and no open questions. Callboard sends nothing further and shows the review as converged. The initiative stays visible.

## Limits on acting for me

These decide when Callboard acts on my behalf. Treat them as fixed for this milestone and bring me any change.

- **Deliver only to an idle session.** Send a prompt only when the adapter can confirm the session is waiting at its input. If the session is mid-turn or showing a permission prompt, hold the handoff and show it as waiting. Never send input that could answer a harness dialog.
- **Deliver only to sessions Callboard launched and verified.** Verified means session identity, account, and role all match the assignment. Discovery in this milestone only reconciles launches Callboard itself requested. Enrolling sessions started elsewhere comes later.
- **Stop at convergence.** A reviewer round with no findings and no open questions ends the exchange. If the thread gives no reliable signal that a round is empty, hold and ask me instead of inferring it from prose. If the right fix is a protocol change, such as a verdict field in the round header, propose it to me.
- **Cap the loop.** If an exchange reaches five reviewer rounds without converging, stop and ask me.
- **Human questions are explicit.** An agent raises one with an explicit signal that names the task. Do not infer a question for me from free text. A reviewer’s open questions in a round are for the author and route as normal. A pause ends only when I answer through Callboard, or mark the question answered after replying in the terminal.
- **Check the signature against the assignment.** If a round’s agent name or role does not match the initiative’s assignment, show it to me and do not act on it.

## Working defaults

I recommend TypeScript for the implementation. If you see a strong reason to use another language, tell me before you start.

Use SQLite for assignments, launch intent, pending handoffs, human decisions, and timestamped observations.

The review thread records what the agents exchanged. It is a set of untracked files under the repo’s git directory, one thread per branch. Rounds are attributed by name, not cryptographically signed, and the thread is lost on a fresh clone. So store each handoff’s branch, round number, commit, and a hash of the round in SQLite. Read threads with the bridge’s peek option so Callboard never moves a participant’s read position.

For this milestone a task is one branch and its thread. The independent task in demo 3 is a second branch in the same initiative with its own session.

Git will not check out one branch in two worktrees, and the bridge needs an explicit branch on a detached HEAD. Give the reviewer its own worktree, separate from the author’s, and pass the branch explicitly. Callboard assigns each participant’s `--as` name.

An explicit author submission triggers the first review. It names the revision and the inputs to pass along, and Callboard forwards exactly those. An explicitly named task scopes a human pause. Choose the simplest interfaces for those signals that the repo supports.

A prompt has three observable states: sent (the adapter accepted it), read (the recipient’s cursor passed the round), and acted on (the recipient signed the next round). After a restart, use these to reconcile. If they do not settle whether a prompt arrived, show me the handoff instead of resending.

Treat a launch as unconfirmed after 60 seconds without startup confirmation, and make that configurable. Build in a way to stop Callboard at the two interruption points in demo 4 so those cases can be reproduced.

A CLI is enough for this milestone: one status command covering every initiative and participant, and one attention list. A terminal UI can wait.

## Runtime adapter

Evaluate Paseo as a candidate runtime adapter. It runs agents under its own daemon, not in tmux, so also check how I would open a session and answer in it. With both harnesses, an adapter must provide:

- a session identity that survives a restart of the adapter and of Callboard;
- launch under a named profile, with the account confirmed by the harness itself and not only by the environment passed in;
- a delivery result good enough to avoid sending a prompt twice after reconnecting;
- a way to tell whether a session is idle, working, or waiting on a permission prompt.

Record the version you tested and any gaps. If Paseo misses any of these for either harness, build the milestone on tmux, which I use today. The evaluation must not block the demo. Paseo is AGPL-3.0, so ask me before importing its SDK or copying its code into Callboard. Keep enough separation that choosing another adapter would preserve Callboard’s workflow state.

## Deliverables and scope

Please deliver:

- a runnable local workflow and the commands I need to reproduce the demo;
- the shadow-test results;
- the Paseo findings;
- a short account of what you observed live versus what you simulated;
- a list of the choices you made that I should know about.

Use requirements walkthroughs 1–3, 5, 8, 15, and 20–23, plus the restart case in 17, to check your work.

PR tracking, artifact portability, knowledge capture, repo-wide norms, TODO tracking, the cold-project return view, and enrolling externally started sessions belong to later milestones.

Make routine implementation choices in the repo. Bring me decisions that would change account boundaries, reviewer independence, or when Callboard can act on my behalf. That includes any change to the review-exchange protocol or its bridge.

Yao
