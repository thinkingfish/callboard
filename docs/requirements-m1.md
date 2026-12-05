# Callboard v1 requirements

**Working draft · November 28, 2026 · `callboard.cc`**

Callboard lets one developer oversee several initiatives and keep local agents working between human decisions. Today the developer reads the last signature in a review thread, switches to the other agent’s tmux session, and prompts it to act. The first release should remove that manual relay while keeping the developer in control of decisions and role changes.

## Discovering and remembering projects

Callboard needs a durable local project registry. **SQLite is the proposed v1 store.** Each initiative gets a stable ID so a session can end, a branch can change, or a second repo can join without losing the project’s identity.

**Proposed meaning of active.** An active initiative is one the developer is currently tracking. Session availability and recent activity are separate facts. A project waiting overnight for a decision stays in the active view even when all its sessions have exited. The developer can archive it to remove it from that view and reopen it later.

| When | What Callboard does |
| --- | --- |
| First Callboard startup with existing work | Look for local coding-agent sessions in both tmux and ordinary terminals. Use available local process or harness-session evidence and inspect repo, worktree, branch, and agent identifiers when available. Present plausible groupings as candidates with the evidence behind each match. Let the developer confirm a new initiative, attach a candidate to an existing one, or leave it untracked. A developer can also register a project by repo before any agent starts. |
| Callboard restart, external session activity, or a discrepancy in the registry | Load remembered initiatives and reconcile current sessions against them. An unambiguous match to the same participant refreshes its status. A new session that reuses a tmux name or shares a repo with several initiatives needs a confirmed assignment before it receives work. |
| Nothing is running | Keep tracked projects visible with their last known progress, observation time, and outstanding decisions. Show which participants were last seen and which are confirmed offline. Surface a missing role if it blocks pending work. |
| New activity appears for archived work | Offer to reopen the remembered initiative or associate the activity with a new one. Repeated discovery of the same work should produce a single candidate. |

**What to remember.** Persist each initiative’s goal and lifecycle, linked repos and worktrees, assigned participants and roles, last known progress and when it was observed, open human decisions, and pending handoffs. Keep the review thread as the record of what the agents exchanged. Remember which thread and round a handoff concerns so a restart can reconcile outstanding work without blindly sending the same prompt twice.

## One local view across accounts and teams

The default overview and attention overlay cover all tracked initiatives across the developer’s configured accounts and teams. A session launched directly from a shell must be discoverable while it is running and eligible for the same project summaries and role assignments. When evidence from the process, harness, and tmux identifies the same session, show one participant. Track whether Callboard can deliver a prompt separately from whether it can see the session. If a required handoff cannot be delivered, surface it for attention.

Each project shows its workspace, work, or personal context where assigned. Each participant shows its tool and account or team alongside its role. The developer can narrow the view to a context and return to the full view without switching logins.

Discovery must reconcile the registry with evidence available locally across the configured accounts, including when the current shell is signed in to a different account. A live tmux session provides a place to interact with an agent. For a remembered participant whose terminal disappears, retain the last observed state and timestamp, mark current availability as unknown until verified, and preserve outstanding decisions. Where a harness exposes local session identifiers or history for a profile, use those as additional discovery and reconnection evidence. Allow the developer to identify a participant manually when evidence is incomplete.

**Account-aware routing.** Record the account and team on the initiative’s participant assignment. A matching repo path, tool name, or tmux label is insufficient evidence to redirect workspace work to a session under a different account. Pause that handoff for clarification while keeping all contexts visible.

## Starting sessions

**V1 decision.** For coordinated work, the recommended path is a developer-initiated launch through Callboard. The developer reviews the proposed setup and explicitly starts the session. Callboard performs the launch and records the returned session identity against the intended initiative, role, worktree, and account profile. Replacements and restarts also require a developer start action. Callboard may still offer an inspectable shell or tmux command. Previewing a plan starts zero sessions.

Discovery supports first-time setup with existing agents, enrollment of sessions started elsewhere, reconciliation of the registry with live sessions, and recovery after interruption. A successful inline launch supplies its own session identity. If Callboard is interrupted after requesting a launch but before recording its result, first reconcile the pending launch against surviving sessions. Keep ambiguous matches visible for resolution. Automatic handoffs require a verified session identity, account, role assignment, and supported delivery route.

A launch proposal identifies the initiative, repo or worktree, intended role, suggested agent and model, and proposed concurrency. The developer can change those choices before launch. Where a tool has no corresponding concurrency setting, describe how many independent sessions to start. Discovery also works when the developer launches an agent by hand.

Persist workspace-to-profile bindings locally and apply them across that workspace’s projects. For example, a proposal for a Claude session on a bound workspace project must explicitly select that workspace’s configured Claude profile, even if the current shell uses a personal profile. Reference the local configuration by name or path. If the required binding is missing, ambiguous, or unavailable, identify what needs resolving before enabling launch or offering a runnable command. When the session appears, reconcile its account and role with the intended assignment before sending project work.

### Reusable launch templates

The developer can author a template for a recurring setup with one or more agent roles. Applying it to an initiative produces an editable launch plan. For an author–reviewer pair, the same template can suggest Claude as author and Codex as reviewer on one initiative and let the developer reverse those assignments on another. Resolve account profiles from the target initiative. Show the role, harness, model, working directory, and explicitly supplied context for each participant before the developer chooses Start.

For the first trial, one explicit Start action launches both sessions. The reviewer waits for the first review handoff. The author and reviewer have separate conversations. The reviewer receives the selected work and review inputs for its first read and carries its own findings into later rounds. If a launch starts only part of a setup, show which roles are filled and reconcile their session identities before the developer retries the missing role.

**Expected reviewer fails to start.** Once an authorized reviewer launch is due, Callboard tracks the request and checks its outcome. An explicit launch failure raises an item in the cross-project attention overlay immediately, even if the author is still working. If startup confirmation fails to arrive within the expected startup window, show the launch as unconfirmed and reconcile it against live sessions. Show the initiative, reviewer role, intended harness and account profile, the cause when known, and the available recovery action. Keep the item visible until resolved. Hold work that needs the reviewer while independent work continues.

## What the developer sees

The console opens on a summary of every active project, including projects progressing without intervention. Each summary answers three questions.

| Question | What the summary shows |
| --- | --- |
| What are we trying to achieve? | A short description of the project and its intended outcome. |
| How far have we come? | What has been achieved toward that outcome and what remains. A review round can supply context. Its number alone says little about progress. |
| What is everyone doing now? | Every participating session, its assigned role, and its current activity or reason for waiting. A blocked participant and a working participant can appear side by side. |

**Illustrative project entry**  
**Goal** — Agree on a retry policy for the client library and service before opening their PRs.  
**Progress** — Client library and service now agree on which errors are retryable. The retry budget is the remaining design decision.  
**Participants** — Claude (author) is waiting for a budget decision. Codex (reviewer) raised the question. A separate test-writing session is preparing cases for the agreed error classes.  
**Needs your attention** — Should the budget apply to each request or to the whole operation?

The attention overlay gathers decisions, failed or unconfirmed session launches, and blocked handoffs across projects. On a large display the developer can scan pending items together and choose what to act on. On a smaller display the items have a predictable order. There is no stated need for urgency scoring or time-sensitive alerts. Dynamic filtering is a candidate feature. The exact order and filters can be decided later.

### Following one task through a project

A project can contain several tasks in different stages. A task can outlive a session or pass between an author and a reviewer. Give each task a short title and a link to its origin when available, such as a developer prompt, issue, section of a plan, or failing check. Several tasks can point to the same plan. These links also work with manually supplied references.

| In the task detail | What the developer can learn |
| --- | --- |
| Stage and recent activity | Show the current stage when known, such as planning, implementation, agent review, awaiting human review, or merged. A design exploration can end with a decision or artifact. Show each participant’s latest observed activity, when it was observed, and whether it is waiting on a person or on another session. Silence alone establishes only when the last observation occurred. |
| Decision waiting on me | Show the exact question or requested action, who raised it, how long it has been waiting, which task is blocked, and where to respond. Use the account, workspace, and tmux session or other available destination to identify the right place. Recognize an existing plan or milestone checkpoint when the agent reports one. |
| Handoff and review | Show a short history of meaningful events. For a handoff, identify the sending and receiving sessions, the review round or artifact passed, and the revision it concerns. A prompt sent, a reply received, and a reviewer’s verdict are distinct events. |
| Verification | Beside the task, show the latest observable local test, build, lint, or CI result, its revision, time, and a link to the output where available. Distinguish running, passed, failed, explicitly unrun, and unknown. Keep enough history to see when a passing check began to fail. A pass on an older revision stays labeled with that revision. |

For example, the author can be finished, the reviewer can have converged, and a build on the same change can still be failing. The summary should show all three facts. The task remains visible through review and integration, including after its agent sessions exit.

**Proposed integration with MCP Tasks and Elicitation.** When a supported server reports a long-running operation on assigned work, associate its task ID, server, account, and observed outcome with the durable Callboard task. An operation requiring a developer decision can surface its question and response destination in the attention view. Keep independent work moving. Save relevant results with the project for later recall, including when the server record expires or its session ends. A completed operation contributes evidence for its own step. Project progress and review convergence follow their existing criteria. [MCP Tasks extension](https://modelcontextprotocol.io/extensions/tasks/overview)

### Tracking pull requests from local work

**V1 decision.** Once a pull request is known to belong to a tracked task, follow it through merge or closure. Accept an explicit PR URL or an unambiguous match using repository and branch or commit evidence. If the match is ambiguous, leave it unresolved until confirmed. Persist the association by provider, repository, and PR identity so it survives a session exit or local branch deletion. An initiative spanning several repos can have several linked PRs.

Show each PR’s draft or open state, review requests and outcomes, checks for the current head, and whether it was merged or closed without merging. Read these facts from the provider in the appropriate account context. If a refresh fails, show the last observation and its time. Aggregate linked PRs awaiting the developer’s review across projects in the attention view, with a link to act on the provider. Keep agent review convergence, provider review, and CI status separately visible. A merged PR advances its task’s progress and can leave other initiative work outstanding.

PR tracking is read-only in v1. Creating, approving, or merging a PR through Callboard would require a separate scope decision.

## Artifacts at the project frontier

Developers produce documents, diagrams, and interactive widgets to reason about the design and problem space. Organize these artifacts by initiative and by the part of the problem they explain. Keep this collection available after the session that produced an artifact ends.

The collection must accommodate the artifact locations already used in development.

| Artifact | How to return to it |
| --- | --- |
| Claude Artifact | Open the artifact in its originating account or team context. Preserve interactivity for widgets. |
| Markdown document in a source repo | Retain the repo and relative path, with a section reference when a particular passage matters. |
| D2 diagram in a source repo | Open the diagram for inspection. For generated diagrams, retain references to the source inputs and generator program when known. |
| Published web page | Open its URL in the context of the initiative and design question it supports. |

**Proposed approach for generated artifacts.** When available, record which source revision a diagram was generated from. That lets a returning developer judge whether it describes the code relevant to the current question.

**Working meaning of frontier.** The frontier is where current work meets what the developer or agents still need to understand, decide, or try to reach the project goal. Several questions can be live in parallel. In the project view, pair each live question with the artifacts that help answer it. Include enough orientation to show how that question fits into the larger design. An older diagram may still provide the best overview.

From a current or cold project, the developer should be able to open a relevant document passage, inspect a diagram, or use a widget in its interactive form. As the frontier moves, update which artifacts are featured and keep earlier ones available with the questions they helped resolve. How artifacts are registered and who selects them remain open design choices.

### Contributing knowledge back to the vault

Callboard must help teams contribute durable knowledge as work happens. For IOP initiatives, use the configured `knowledge-iop` vault to find prior decisions and to identify decisions, rationale, or reusable findings missing from its current notes. Each initiative controls its approved destination and account. Each workspace's material stays within its own boundary.

**Proposed v1 workflow.** When a review settles a design question, look for an existing vault note on that question. If the rationale is missing or stale, surface one suggestion in Things on deck with the source review, the proposed change, and the destination. When the developer selects it, or when capture is already part of an assigned workflow, route a focused draft to an existing eligible session. Prefer updating the relevant note and linking the supporting artifact. Follow the project's review and commit policy. Keep the work visible until Callboard can link the vault path and commit containing the accepted change. An unavailable writer or unresolved decision should hold only the work that depends on it.

## Repository norms

Callboard should enforce the developer’s adopted engineering norms consistently across projects, including repos with different agent tools or local conventions. Use the shared catalog to identify relevant skills and templates. Active skills can be invoked through MCP, repository skills are also distributed through the Claude plugin, and projects can use locally customized template instances. [skills-mcp catalog and adoption model](https://github.com/iopsystems/skills-mcp#active-skill-inert-template-or-installed-instance)

**Proposed v1 behavior**

| When | What Callboard does |
| --- | --- |
| A repo joins or its workflow changes | Compare the applicable shared norms with the repo’s adopted practices, equivalents, and explicit exceptions. Show coverage across projects and the evidence behind each assessment. Offer newly applicable practices in Things on deck. |
| An agent reaches a step covered by an adopted norm | Include the required practice in the handoff and direct the assigned session to the appropriate shared skill or project-local equivalent. Check availability in the actual session and account. |
| The step is about to advance | Check the expected result for the relevant revision or round. For example, inspect the CI result for a generated diagram or the reviewer’s signed round for local review convergence. An installed skill establishes availability. Verifying a norm also requires evidence of the expected outcome. |
| Evidence is missing or a check fails | Route an in-scope correction back to the assigned participant when possible. For a norm designated as required, hold the dependent transition until the check passes or the developer records an exception. Surface decisions in the attention overlay and let independent work continue. |

The shared catalog supplies practices. Which practices apply by default, which warrant a blocking check, and how a repo records an equivalent workflow or exception are policy decisions for the developer.

### Delivering skills to coding agents

The developer observes that agents often skip a relevant skill even when it is exposed through MCP. Callboard should explicitly name the adopted skill at the step where it applies and direct the assigned session to use it. Record the delivery route and, when observable, whether the agent actually used it. If use cannot be observed, leave it unknown. Check the resulting work against the norm.

**V1 decision.** Keep the canonical skill definitions in skills-mcp. Use Claude’s existing `iop` plugin where available. For Codex, explicitly request the named skill through MCP at the relevant handoff. Defer new native plugin packaging pending the technical-writing pilot below.

**Pilot with technical writing.** In a repo that has adopted `technical-prose`, give Claude and Codex the same representative design-note edit. Include an unexplained internal reference and a claim stronger than the evidence. Have the harness request the prose pass and the reviewer inspect whether the edit gives the intended reader enough context and preserves uncertainty. Record missed uses and manual reminders for each route. Repeated misses with explicit MCP handoffs are grounds to revisit a native package for that agent. [Technical prose workflow](https://github.com/iopsystems/skills-mcp/blob/main/skills/repository/technical-prose/SKILL.md)

**Proposed extension to the pilot.** Expose the same `technical-prose` definition through the MCP Skills extension and compare it with the existing Claude plugin in the same eligible Claude Code account, using the same model, handoff, and design-note edit. Select the route explicitly for each run. Record availability, observed loading, manual reminders, and the reviewer’s assessment of the resulting text separately. Confirm support for the actual client and client-bound account before choosing the route. Codex can use the existing named MCP tool until the extension is verified there. [MCP Skills extension](https://modelcontextprotocol.io/extensions/skills/overview) · [Claude Code skill discovery and availability](https://code.claude.com/docs/en/mcp#use-skills-from-mcp-servers)

**First proposed norm — check diagrams in CI.** For a diagram maintained in a repo, CI should run the repo’s diagram build or validation command. For a checked-in D2 file derived from source code, rerun the repo’s generator against the revision under test and compare its output with the checked-in diagram. A stale diagram should fail that check even when it still renders. For a hand-authored D2 file, rendering it successfully checks that it builds. The appropriate command and comparison depend on how the repo produces the artifact.

## Keeping track of TODOs

Maintain a durable list of outstanding work for each initiative and let the developer see their own next actions across projects. Capture explicit TODOs where the developer or an agent records them, including in a design document or review round. Also identify follow-ups implied by progress. For example, settling a retry policy may leave a previously written client library example inconsistent with the decision.

Preserve the wording and source of an explicit TODO. Where known, show who owns it and what must happen before it can proceed.

**Things on deck.** Present inferred follow-ups as options the developer can pick from. Each suggestion identifies the project, the proposed action, and the evidence that makes it relevant now. A suggestion can stay on deck while ongoing work proceeds. Only the developer’s explicit selection can move an inferred item into planned or active work. Ordinary review handoffs within work already assigned continue automatically.

As the frontier changes, reconcile TODOs with review rounds and artifacts. A repeated mention should lead back to the existing item. Evidence that work was completed or superseded should be visible when revisiting the list. An outstanding TODO belongs in the attention overlay when it requires a human decision or intervention. Other items remain available in the project and cross-project lists, including after all sessions have ended.

## Returning to a cold project

A developer returning after an absence should be able to pick up the work even if every agent session has ended and nobody wrote a handoff before leaving. A quiet project retains its tracking status. Opening its history does not by itself restart automation.

**Proposed return view.** Bring back the frontier and its supporting artifacts. Alongside the project goal, show the last meaningful result, decisions that shaped the current approach and their rationale, and the question or action that was pending when work stopped. Include an attempted approach and its outcome when knowing about it would prevent repeated work. Link to the relevant design passage, review round, commit, or developer note so the developer can inspect the evidence directly.

Record enough context as work happens to survive loss of a terminal. Date the last known state. If new evidence has appeared since then, show what changed and whether it affects the pending step. Distinguish an agreed next action from a suggested one and leave missing rationale visible as a gap. How the console gathers this context and how much detail belongs in the first screen remain open.

## How work moves

| Event | Required behavior |
| --- | --- |
| Sessions join an initiative | Associate each participating session with the initiative and explicitly assign its role before starting automation. Claude can author in one initiative and review in another at the same time. Most initiatives center on one repo. Related work can span repos. |
| An agent signs a review round | Identify whose turn follows from the last signature in that thread and the roles assigned for that initiative. Prompt the assigned local session through its supported delivery route. Continue subsequent rounds without requiring the developer to switch sessions. |
| A reviewer reports convergence | For repos using review-exchange, a reviewer round with no findings or open questions closes the local exchange. Reflect that milestone in project progress. The broader project may still have work left. |
| Any participating agent requests a human decision | Surface the question and the work it blocks. Hold the affected automation pending the decision. Other work in the same initiative or elsewhere continues wherever it can proceed independently. |
| A session joins, leaves, or becomes unable to act | Reevaluate the role assignments. If the next actor is ambiguous or unavailable, surface the reason and hold the affected handoff. An exhausted token quota is one example even if the tmux session still exists. |
| A reviewer needs replacing | In v1 the developer chooses the replacement. Once the assignment is clear and the blocker is resolved, the pending review can proceed. Automatic substitution is a later policy decision. |

**Reviewer context across rounds.** By default, the first handoff identifies the work and revision under review and includes only explicitly supplied context, such as a problem statement or milestone specification. The author’s conversation or a summary of it is included only when explicitly selected. The reviewer can ask for missing context. After the author revises the work, route it back to the same reviewer session with its own prior findings, the author’s reply in the review thread, and the new revision. The reviewer checks which findings are resolved and which remain open.

## First-release boundaries

Callboard follows work by initiative and task across the places where it happens. V1 starts session discovery and automated handoffs on one machine as an implementation simplification. Linked PRs and their provider-side checks are remote evidence for those same tasks. The developer currently uses separate tmux sessions to leave one agent working, use another in parallel, and return to either conversation with its context intact. These capabilities should survive a change in terminal layout or harness. Starting a local agent directly from a shell is also a supported workflow. The console must work with that arrangement on a large monitor and on a laptop. Combining terminal panes is a separate project. A future web console could support remote inspection and interaction with local sessions. Remote execution and cross-host review exchanges are future design questions.

The initial automated workflow covers local review of design, writing, and other branch changes before the PR stage. In repos with review-exchange installed, the existing branch thread provides signed rounds, roles, commits, and replies. The console can observe unread feedback using the bridge’s peek operation while preserving each participant’s read position. Linked worktrees share the thread within a clone. [Existing review-exchange protocol](https://github.com/iopsystems/skills-mcp/blob/main/skills/repository/review-exchange/SKILL.md)

### Reliability of the local observer

Observing a session should work with the developer’s usual launch method. If Callboard stops, running agents can continue their current work. On restart, reconcile available source events with recorded handoffs before prompting again. When delivery is uncertain, show the outstanding handoff and its last known state. Keep concise events and links to evidence for recall. Exclude credentials and raw environment values from stored activity summaries. Full terminal transcripts are unnecessary for this view.

**Suggested rollout test.** On one real initiative, let Callboard predict whose turn comes next while the developer continues the manual relay. Compare predictions with actual handoffs and decisions. Check for missed decisions, false requests for attention, and prompts aimed at the wrong role or account. Then exercise automatic delivery on that same workflow. This tests confidence in the v1 handoff feature before Callboard delivers prompts on the developer’s behalf. Session startup is unchanged by the test: Callboard performs each launch, and only after the developer’s explicit Start.

**Scale and future reach.** Use the 9–20 concurrent agents reported in the parallel interview as a workload for testing the local overview. Keep the observation format consistent across Claude and Codex so a future tool or host can report the same task and session facts. A private multi-host collector and a web view are future options. Exact freshness targets, history retention periods, and support for additional CLIs or hosted sandboxes require separate decisions.

## Acceptance walkthrough

1. Use inline launch to set up two initiatives with opposite Claude and Codex roles in separate local sessions. Both summaries show their goal, progress, and all participants. Automation waits until the relevant roles are assigned.
2. Have Codex post findings in the first initiative. Claude receives the handoff there, replies, and Codex receives the next handoff. The developer never has to issue a “read the review” prompt. The second initiative keeps its own routing.
3. Have either participant request a decision. The question appears in the overlay and the affected exchange pauses. An independent task in the same initiative continues. After the developer settles the question, the exchange can continue from the pending work.
4. Exhaust the assigned reviewer’s quota or detach it from the initiative. The console identifies the unavailable role and presents the pending handoff for attention. The developer can assign a replacement and continue.
5. Converge a local review while another initiative still needs a decision. Both project summaries stay visible. The completed review appears as progress, and the pending decision remains available on either screen size.
6. Start Callboard with an existing pair of agent sessions, confirm their initiative and roles, and raise a decision. Close both sessions and restart Callboard. The initiative appears once, still active, with the decision intact and both sessions offline. Start a different agent under a reused tmux name. It receives work only after its assignment is resolved.
7. Register a project with no running agent and link a second repo to it. Both repos appear under the same initiative. Archive the initiative and confirm it leaves the active view and can later be reopened.
8. Track personal work and two workspace initiatives under different accounts or teams. The default view shows all three and their pending decisions. Remove a workspace’s tmux session and switch the shell’s active login. Its initiative and pending decision remain visible with the last observation time. A same-named participant under the other account receives no workspace handoff.
9. Return to a quiet project weeks after both agents exited. From the project entry, identify the decision already made, why it was made, and the next unresolved step. Open its supporting evidence directly without reconstructing the sequence from terminal logs. If a later commit addressed that step, the return view flags the change.
10. Start a local coding agent in an ordinary terminal outside Callboard. Discover it, assign it to an initiative, and show its status alongside a tmux-hosted participant. If its harness provides no supported way to receive a prompt, keep the pending handoff visible for the developer.
11. Return to the retry-policy initiative with an older system diagram, a widget comparing retry budgets, and a newer document about a settled issue. From the project goal, locate the open budget decision, see where retries occur in the diagram, and use the widget to explore the choice. When work moves to a different question, the earlier materials remain retrievable.
12. Record an explicit TODO to update the retry-policy document. Later a review settles the policy and reveals that an example still uses the old behavior. On returning to the project, find the stated TODO and the suggested example fix, trace each to its source, and see which actions remain after the document is updated. Reading the same review a second time leaves a single item in Things on deck. Even with an idle author available, the item stays there until the developer picks it. Other assigned work continues.
13. Onboard a repo with a generated D2 file and an existing diagram CI check. Recognize the existing job. Change an input so the generated diagram should change, leave the checked-in diagram as it was, and verify CI reports the mismatch. Regenerate it and verify the check passes. For a repo with the same diagram workflow and no CI check, surface the missing check once in Things on deck.
14. Adopt review-exchange as a required pre-PR practice in two repos with opposite Claude and Codex roles. One repo has a converged reviewer round for the current change. The other exposes the skill to the assigned session but has only the author’s reply. Show the evidence for each assessment, prompt the second repo’s reviewer, and keep its review open while the first repo can advance. A new practice proposed for either repo stays in Things on deck until selected.
15. With a personal profile active, request a reviewer for a workspace whose projects always use a particular Claude configuration. Inspect the proposed agent, model, concurrency, and workspace profile in the launch plan. Confirm that requesting the plan starts zero agent sessions. Choose Start in Callboard and verify exactly one session is registered with that workspace’s profile and reviewer assignment before it receives project work. Repeat with the bound profile unavailable and verify the console calls for attention without offering a personal-profile fallback.
16. Review a task whose previous commit passed locally and whose current commit has converged in agent review. First show the new revision with checks unknown. When its build fails, show the failure and open its log from the task. The older pass and the reviewer’s verdict remain attributable to the revisions they cover.
17. At the representative 9–20-session workload, find two human decisions across different projects and identify where to answer each. Leave an unrelated session quiet and check that the console shows its last observation time. Restart Callboard after a handoff and verify that reconciliation produces one history entry and no duplicate prompt.
18. Link a PR to a tracked task, then end both local sessions and remove the local branch. Request the developer’s review on the provider and verify that the PR appears in the cross-project attention view. Push a newer head and verify that the previous head’s checks remain associated with that revision. After merge or closure, the task shows the outcome and the review request clears even with no agent running.
19. Settle a retry-policy question in a review while its rationale is missing from the existing IOP design brief. Observe the review twice and restart Callboard. One capture item remains. Select it, have the assigned session draft an update to the existing brief, and verify the item stays open through draft review. After the approved update is committed, open the brief at that commit from the initiative. Repeat for a workspace project with a different destination and verify that its material stays in that account.
20. Give the reviewer a draft and an explicit milestone spec. Put an assumption only in the author’s conversation and verify the first handoff omits it. Have the reviewer raise two findings and the author fix one. Return the revision to the same reviewer session and verify it can identify the resolved finding and explain why the other remains open.
21. Interrupt Callboard after the provider starts a requested reviewer and before the session ID is saved. On restart, reconcile the pending launch with the surviving session and verify there is one participant and one running reviewer. Repeat with ambiguous evidence and verify the handoff stays pending for attention.
22. Apply one author–reviewer template to two initiatives with different workspace profiles. Reverse the harness assignments on the second plan. Verify both previews resolve to the intended profiles and opening them starts zero sessions. Launch the first pair, interrupt the second launch after its author starts, and verify that completing the second pair reuses its existing author and fills only the missing reviewer role.
23. Choose Start once on the author–reviewer template and verify both launches are requested before a draft is ready. Have the harness reject the reviewer launch. With the author still working, verify the failure appears in the cross-project attention overlay before a review is due. From that item, identify the affected initiative, profile, cause, and retry action. After correcting the issue, retry only the reviewer and verify its confirmed startup resolves the item. Repeat with a lost startup acknowledgment and verify Callboard reports an unconfirmed launch and reconciles the surviving reviewer without creating a duplicate.

## Decisions left open

- After the first trial, whether deferred reviewer startup would be useful enough to offer as a template option.
- Which knowledge-capture events become adopted project norms, and who may approve, commit, or push a vault update for each account.
- Whether to fetch live GitHub or Linear issue metadata for task origins.
- Which skills-mcp practices form the shared baseline, which can block a transition, and where per-repo adoption, equivalents, and exceptions are recorded.
- Which source captures the developer’s explicit TODOs most reliably.
- How artifacts enter the project collection and how the developer, agents, or console associate them with the current frontier.
- How goals are entered and how the console obtains evidence of progress toward them, including what to display when progress is unknown.
- How to discover and deliver prompts to directly launched sessions for each harness, and how accounts and teams are selected locally for each tool. Discovery of hosted-only work is an open scope question.
- Whether first-run discovery should also scan developer-selected repo directories for initiatives without live sessions.
- Which agent identifiers and events are available for reliable session matching, how agents signal decisions and quota stalls, and how a human answer reaches the right session.
- How to identify which work depends on a decision, especially across repositories.
- How repos without review-exchange participate in automated handoffs.
- Which decisions can be settled in the overlay, which need a jump into tmux, and which compact-view ordering and filters work best in practice.
