// callboard — command-line interface.
// First, so what Callboard prints reaches a pipe inside an agent's sandbox (src/stdio.ts).
import './stdio.ts';
import { execFileSync, spawnSync } from './spawn.ts';
import { parseArgs, type ParseArgsConfig } from 'node:util';
import { readdirSync, readFileSync, realpathSync, rmSync, statSync, existsSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDb, openDbReadOnly, now, logEvent, getSetting, setSetting, tx, type DB } from './db.ts';
import { declineMessage, deliverMessage, messageOf, messageTarget, messagesText, messageTextRefusal, parseMessageRef } from './message.ts';
import { bwrapStatus, inLane, LANE_ENV, laneFor, lanesShowText, makeScratch, removeScratch, scratchProblem } from './lanes.ts';
import { nowMs, sleep, sleepSync } from './clock.ts';
import { callboardHome, dbPath, expandHome } from './paths.ts';
import { writeSpool } from './spool.ts';
import { checkCommandAt, type CiTasks, commonGitDir, readCiTasks, readCoverageMap, type CheckRun, runCheck } from './check.ts';
import { type CheckRecord, describeRun, RUN_WHOLE, submitCheckLine } from './core/check.ts';
import { classOf, isUnit, needWords, reasonLines } from './core/scope.ts';
import { pollAgain, readBeforeClose } from './prwatch.ts';
import { measuredFrom, startPoint } from './stackwork.ts';
import { checkBase } from './cut.ts';
import { fingerprint, needView, scopeDeclAt, scopeFor, standingWith } from './scope.ts';
import { terminalLines, textLines } from './core/markdown.ts';
import { all, one, q, questionTask, run, type DerivationRow, type HandoffRow, type PredictionRow, type QuestionRow, type ReportRow, type Requester, type TaskRow } from './store.ts';
import { TMUX_SERVER_ENV, TMUX_SERVER_NAME, TMUX_SERVER_SETTING, type TmuxAdapter, TmuxTimeout, adapterNow } from './adapters/tmux.ts';
import { judgePrompts, judgeThread, peerHash, queuedAt, roleHarnessProblem, type HarnessName } from './adapters/harness.ts';
import { bodyWait, deliverable, describePrediction, eventState, handoffText, noPrStale, prefsReceived, prefsSection, ingestSpool, isSolo, type TaskSnapshot, receiptTimeout, reconcileLaunches, refreshParticipants, releaseHold, taskSnapshot, tick, wouldSend, type Ctx } from './engine.ts';
import { CLOSE_GRACE_SETTING, answeredClose, answeredCloseReason, beginClose, closeGrace, closePreview, closeRefusals, closeTask, reopenTask, type CloseOpts } from './close.ts';
import {
  abandonLaunch, describeTemplate, listTemplates, planTask, previewParticipant, retryParticipant, saveTemplate, shapeOf, startTask, getTemplate, repoRoot, branchStart, hasOrigin,
  type Role, type Template, type TemplateRole,
} from './launch.ts';
import { ackVia, ago, attention, blockedByQuestion, reportState, staleReport, attentionText, clock, endedTasks, endingAck, endingOf, endingText, pendingRoundChange, plural, statusText, waitingAfterMinutes, type Ending, type TaskFilter } from './view.ts';
import { NOTE_LIMIT as HANDOFF_NOTE_LIMIT, REPORT_LIMIT } from './core/prompts.ts';
import { LOST_GRACE_SETTING, PARK_TIMEOUT_SETTING, lostGrace, notesText, parkPass, parkState, parkTask, parkTimeout, requeueHandoff, resumeTask } from './park.ts';
import { DEFAULT_MAX_ROUNDS, GUIDED, PREF_KEYS, maskedValue, winningRow, type PrefNote } from './core/prefs.ts';
import { factsOf, factsText } from './policy.ts';
import { localDay } from './core/policy.ts';
import { confirmFolder, placeOf, recordFolder, workspacesOf } from './repository.ts';
import { dismissShown, privateCheck } from './privacy.ts';
import { journalCommand } from './journal.ts';
import { branchEntries, commonDir } from './followup.ts';
import { assignColors, workspaceColors } from './colors.ts';
import { chainForTask, changeNames, deliveryDefault, heldText, keepPref, maxRoundsCommand, namesAt, namesNotIn, prefsFor, roundCapFor, roundCapSource, rowsFor, setPref, shellWord, storedAt, unsetPref, whereText, type Chain as PrefChain, type Scope as PrefScope } from './prefs.ts';
import { isReportOutcome, REPORT_OUTCOMES } from './core/predict.ts';
import { stdinLines } from './stdin.ts';
import { notifyCommand, notifyPass, notifyTimeout, setNotifyCommand, NOTIFY_TIMEOUT_SETTING, runNotify } from './notify.ts';
import { bridgeVersion, readThread, readThreadCounts } from './core/thread.ts';
import { startConsole } from './console.ts';
import { AGENT_SORTS, AGENT_STATES, type AgentSort, agentsText, statuslineCommand } from './agents.ts';
import {
  type UsageQuery, EXPORT_CALL_COLUMNS, EXPORT_TURN_COLUMNS, dismissPrice, missingReport, missingText, prices, priceText, pricesText, queryError, setPrice, toCsv,
  unsetPrice, usageExport, usageReport, usageText,
} from './usage.ts';
import { type Dimension, type Measure, type Period, type Where, DIMENSIONS, dimensionName, MEASURES, PERIODS, parsePrice, parseWhen, parseWhere, priceFor } from './core/usage.ts';
import { addAfter, afterOf, clearAfter, isTaskHeld, makeLater, moveTask, nextInQueue, queueOf, waited, waitsList } from './queue.ts';
import type { Where as QueuePlace } from './core/stacks.ts';
import { DOC_LIMIT, QUESTION_KINDS, approves, closesWithNoPr, isQuestionKind } from './core/document.ts';
import { answerWithDocument, storeVersion } from './documents.ts';
import { allowOver, askReady, draftRefusal, keepBody, privateInBody, prRemote, prTitle, requestReady, restoreBody, retryPublish } from './publish.ts';
import { retryPosts } from './briefingpost.ts';
import { digestHelped, findDigest, listDigests, showDigest, skipDigest } from './digest.ts';
import { sweepSessionLogs, sweepText } from './sessionlogs.ts';
import { agentWorkspace, viewOf, cleanupSize, dirs, fmt, holderText, homeTagOf, insideTempRoot, liveTempDirs, passesOf, resourcesText, SESSION_NAME, stuckAction, stuckLine, sweep, testDirsIn, testRoots, testTmpRoot, WATCH_INTERVAL, watcherRefusal, watcherWaitLine } from './gate.ts';
import { GithubUnanswered, githubBudget, sayGone } from './github.ts';
import { askRun, CI_RUN_USAGE, ciRunArgs } from './cirun.ts';
import { type Holder, type Lock, TICK_LOCK, WATCH_LOCK, acquireForPass, acquireWaiting, olderHolder, progress, stuck } from './ticklock.ts';
import { diskUsage } from './resources.ts';
import { moveFirst, testQueueView, testsText, waitingRunTask } from './testqueue.ts';
import { STOPPED_SETTING, awaitSay, excerpt, say as sayInto, stoppedAfterMinutes } from './speakers.ts';
import { addTracked, decideDocs, docsShow, isDocsTask, lastChecked, recordRead, setReaders } from './docs.ts';
import { parseTrack, skillOfTool } from './core/docs.ts';
import {
  DELEGATION_KINDS, KIND_HELP, STALE_SETTING, type Acting, addDelegation, addNote, byWhom, parseUntil, UNTIL_USAGE, checkDelegated, claimTyping, delegationsText,
  isDelegationKind, logDelegated, releaseOwn, removeDelegation, scopeOf as delegationScope, staleAfterMinutes, takeBack, taskScope, type DelegationKind,
} from './delegate.ts';
import {
  type Self, QUESTION_FILES, addStanding, addWorknote, changeStanding, changeWorknote, delegateWorkspace, delegateWorkspaces, doneWorknote, endStanding,
  handoffText as delegateHandoffText, inForceCount, standingOf, standingText, stateOf, taskIn, useStanding, worknoteOf, worknoteText,
} from './standing.ts';
import { LIMITS, handoffCommand, isStandingKind, isWorknoteKind, parseRef, standingProblem, tasksOf } from './core/standing.ts';
import { branchFor, branchSource, branchTask, branchTaken, branchUse, discardTask, freeBranch, initiativeRepos, nextTaskId, setBrief, setHeld, setName, setSwitches, editInitiative, setTitle, switchesSaid, switchNamesProblem, validBranch } from './tasks.ts';
import { NAME_MAX, nameProblem, nameText, taskLabel, taskName, titleBeyond } from './core/names.ts';
import { addSchedule, editSchedule, findSchedule, pauseSchedule, removeSchedule, resumeSchedule, scheduleListText, scheduleShowText, scheduleView, type ScheduleRow } from './schedule.ts';
import { CATCH_UPS, PR_POLICIES, parseCadence, type CatchUp, type PrPolicy } from './core/schedule.ts';
import { IDEA_NOTE_LIMIT, type IdeaFields, type IdeaRow, acceptIdea, addIdea, answerIdea, checkedAnswer, staleQuestion, unanswerable, dropIdea, editIdea, ideaListText, ideaOf, ideaShowText, ideaView, ideaViews, labelIdea, labelsOf, markDone, reopenIdea, splitIdea } from './ideas.ts';
import { BLOCKER_KINDS, IDEA_STATUSES, type IdeaStatus, ideaId, isBlockerKind, isIdeaStatus, parseIdeaId } from './core/ideas.ts';
import { HANDOFF_LIMIT, acceptDerivation, addScope, normalizePattern, ownerOf, rejectDerivation, remoteOf, scopeOf } from './derive.ts';
import {
  ADVISOR_LIFECYCLE, advisorSignalProblem, approvedAnyway, askBriefing, checkText, checksBody, consult, consultsText, isMemoryMaker, itemOf, readBriefing, itemText, memoryText,
  docsNoteProblem, evidenceText, freeAdvisor, requestCheck, restartAdvisor, showBriefing, skipBriefing, statusLines,
} from './advisor.ts';
import { answerProblem, askStack, readStack, showStack, skipStack, stackProblem } from './overview.ts';
import { svgProblems } from './core/overview.ts';
import {
  WRITER_LIFECYCLE, checkTaskAsk, launchOf, requestDocs, restartWriter, retryInput, dismissInput, trackRepo, untrackRepo, writerMemoryText, writerSignalProblem, writerStatusLines, type TaskAsk,
} from './writer.ts';
import { REASON_LIMIT, WRITER_KINDS, closingReason, isWriterKind } from './core/writer.ts';
import {
  ANSWER_LIMIT, BRIEFING_FORM, BRIEFING_LIMIT, DOCS_LABEL, MEMORY_KINDS, NOTE_LIMIT, QUESTION_LIMIT, FINDING_KINDS, briefingProblems, isMemoryKind, parseFindings,
  parseItem,
} from './core/advisor.ts';
import { dismissRejection } from './rejected.ts';
import { prTextProblems } from './core/prtext.ts';
import { finishRename, formerNames, type PendingRename, pendingRename, RENAME_ACTION, renameLeftText, workspaceNow } from './renamemoves.ts';
import { newWorkspaceProblem, renameWorkspace, RenameRefused } from './rename.ts';
import { crashPoint, pausePoint } from './faults.ts';
import { namedBriefing, offeredBriefing } from './briefingpost.ts';
import { settleRead } from './points.ts';
import { SETTLE_FORM } from './core/points.ts';

const USAGE = `callboard — coordinate local agent sessions

From a session Callboard launched, the views show only that session's workspace, signals
must name its own task, and every other command is the developer's, unless the developer
delegated it to the session's agent name (see Delegation): ask for it with
callboard ask --task <your task> "<what you need>".

Setup
  workspace set <name> [--claude DIR] [--codex DIR] [--fake DIR]   bind a workspace to profiles
  workspace list
  workspace rename <old> <new>          give a workspace another name, and keep all it has: tasks, history,
                                        preferences, ideas, memory. None of its sessions may be running; it
                                        names those that are, and how to end each. --workspace <old> still works
  workspace forget <old>                free a workspace's former name: --workspace <old> stops working
  initiative [list] [--workspace W]     the active initiatives: id, name, workspace, delivery, open tasks
  initiative add <id> --workspace W --name N [--goal G] [--repo PATH] [--delivery on|off]
                                        --delivery: whether Callboard types handoffs into its sessions;
                                        left out, delivery.default (on unless you set it to shadow)
  initiative edit <id> [--name N] [--goal G]
                                        change its name or goal; --goal "" clears the goal. The ID stays
  initiative archive <id> [--close-tasks] [--force]
                                        archive; refused while it has open tasks, unless
                                        --close-tasks closes each one first (as callboard close)
  initiative reopen <id>
  initiative progress <id> "<text>"
  initiative scope <id> [add|rm <owner-or-repo>]   where derived tasks start without asking,
                                        e.g. github.com/iopsystems or github.com/iopsystems/skills-mcp
  delivery on|off <initiative>          turn automatic delivery on, or off (shadow: Callboard predicts
                                        and you paste its prompts, callboard relay show)
  task add <initiative> [--repo PATH] [--branch B] [--base main] [--name N] [--title T] [--origin O] [--brief TEXT | --brief-file F] [--after TASK]...
           [--hold] [--template T] [--track REPO[@REV][:PATHS]]... [--reader TEXT]... [--idea I<n>]
           [--skills-off SKILL]... [--plugins-off NAME@MARKETPLACE]...
                                        a new task is queued, and [ready] at once: you, or a delegate with
                                        ready, plan and start it; Callboard never starts it by itself. --repo: the
                                        initiative's repository when left out. --name: a few words shown
                                        beside the task's ID everywhere (see task name). --branch: left out,
                                        a new branch named from the name, else the title's first words (or <initiative>-<n>),
                                        with -2, -3... if that exists here or on origin; named, an existing
                                        branch is continued. --brief-file -: the brief from stdin. --after: it waits for
                                        TASK, and is [ready] once TASK closes or merges. --hold: it is not
                                        [ready] until you release it (task unhold).
                                        --template: the template plan uses unless you name another.
                                        --track: a repository the task reads and never changes (another
                                        repository, or this one), pinned at REV or its default branch's tip
                                        when first planned; PATHS (comma-separated) are what the docs describe.
                                        --reader: one reader and their goal; a docs task needs at least one.
                                        --idea: the task is queued from that idea (see Ideas): its title and
                                        brief are the defaults, and idea show lists the task.
                                        --skills-off, --plugins-off: its sessions start with that skill
                                        (as the session lists it, such as superpowers:systematic-debugging)
                                        or Claude Code plugin turned off, to compare a skill on and off
                                        (see task skills-off)
  task after <task> <other>             make a task wait for another, whose work it depends on; tasks linked
                                        so are shown as a stack. For "later", move it in the queue instead
  task after <task> --clear [<other>]   stop it waiting for <other>, or for every task
  task move <task> first|last           move a task that has not started in its initiative's queue; its stack
  task move <task> before|behind <other>   moves with it. A new task goes to the end. The first task that is not
                                        held and waits for nothing is the next to start; launches that already
                                        wait for a session are not in the queue, and nothing here moves them
  task later [--workspace W]            list every wait for an open task, with the command that clears it
  task later <task>... [--for <other>]  these waits, or only those for <other>, meant "later", not that the task
                                        depends on the other: make each a place in the queue behind it
  task hold <task>                      hold back a task that has not started: it is not [ready], and no
                                        delegate starts it, until you release it
  task unhold <task>                    release a held task
  task brief <task> --brief-file F | --brief TEXT
                                        replace a task's brief until a session of it starts (- reads stdin);
                                        callboard log <task> keeps the old text
  task skills-off <task> <skill>... | --clear
  task plugins-off <task> <name@marketplace>... | --clear
                                        replace the skills, or Claude Code plugins, the task's sessions start
                                        with turned off, until a session of it starts; every start, retry,
                                        and resume keeps them. Claude Code hides and refuses each skill (a
                                        plugin's skill stays listed, and is refused when called) and drops
                                        each plugin; Codex disables each skill, and cannot turn a plugin off,
                                        so a task with plugins off is not planned with Codex
  task title <task> "<text>"            a one-sentence tagline of what the task does; any time
  task name <task> "<words>" | --clear  two to four words, at most 32 characters (such as "advisor console"),
                                        shown beside the task's ID in every view, header, and push; any time,
                                        by you or a delegate that covers the task. Without one, the title's
                                        first words are shown. The branch keeps the name it was given
  task discard <task>                   remove a task no session has started, with its plan
  schedule add <name> --initiative I --every day|week [--on sun] [--after HH:MM] [--tz UTC] --brief-file F
               [--title T] [--template solo|pair|docs|<saved>] [--repo PATH] [--base B] [--branch-prefix P]
               [--model M] [--pr review|auto-merge|auto-merge-unless-asked] [--start] [--catch-up latest|all]
               [--from YYYY-MM-DD] [--reader "<reader and goal>"]...
                                        a recurring task: at each due time the watcher queues a task from the
                                        brief, named and branched with its due date, planned from the template
                                        (solo by default; --model for its worker, or author), and [ready];
                                        --start starts it too. While the last run's task is open, a due time is
                                        skipped. A due time missed while the watcher was stopped runs once
                                        (--catch-up all: each one, in turn). The brief's {{since}}, {{until}},
                                        and {{previous}} are the window the run covers, from where the last
                                        successful run stopped (or --from), and that run's PR and report.
                                        --pr: the run's PR waits for you (review, the default), or Callboard
                                        merges it once the run reports done and its checks pass (auto-merge),
                                        unless the run asked you anything (auto-merge-unless-asked)
  schedule list [--workspace W]         each schedule: its cadence, last run, next run, and state
  schedule show <name> [--workspace W]  one schedule, every run it made or skipped, and its brief
  schedule edit <name> [--workspace W] [--brief-file F] [--every day|week] [--on sun] [--after HH:MM] [--tz UTC]
                [--title T] [--model M | --no-model] [--start | --no-start] [--catch-up latest|all]
                                        change a schedule in place: its history and window stay, and a run already
                                        queued keeps its brief. After a change of time, the next run is the first
                                        more than half a period after the last one; a due time that has come is
                                        still run. --no-model goes back to the template's model
  schedule pause|resume <name> [--workspace W]
                                        stop queueing runs, or start again from now; the next run's window
                                        still starts where the last successful run stopped
  schedule rm <name> [--workspace W]    queue no more runs; a run already queued goes on, the history is kept
  template set <name> --author H --reviewer H [--author-model M] [--reviewer-model M] [--author-permission P] [--reviewer-permission P]
                                        a pair template: an author and a reviewer exchange review rounds
  template set <name> --worker H [--worker-model M] [--worker-permission P]
                                        a solo template: one worker does a chore, with no review
  template list                         every template with its roles (built in: pair, solo, docs)
                                        docs: Codex writes, Claude edits (shown as the editor), with the
                                        writing and diagram skills and the behavior-change check
  config set launch-timeout <seconds> | config set derive-limit <n> | config set derive-template <name>
  config set receipt-timeout <seconds>  list a prompt in attention when nothing shows it arrived after this long (default 60)
  config set delegate-stale <minutes>   list a delegated item as yours again after that long with no status
  config set idle-after <minutes>       list turns with no new round for that long in attention, as idle turns
  config set waiting-after <minutes>    a session idle on its turn that waits on work it started, still making
                                        progress (a test run in the queue, a build), shows as waiting, not as an
                                        idle turn, until it has waited this long (default 120)
  config set stopped-after <minutes>    list a session that stopped on its turn without a signal, after a
                                        prompt from Callboard or a delegate, once it has sat that long (default 2)
  config set pr-poll <seconds>          poll each task's PR with gh at most this often (default 120)
  config set notify-command '<command>' run it once per new attention item, with a one-line summary
                                        as its last argument; '' turns it off
  config set notify-timeout <seconds>   kill a notify-command run after this long (default 30)
  config set close-grace <seconds>      how long close waits for a session to exit after /exit (default 15)
  config set park-timeout <seconds>     how long park waits for the sessions' handoff notes (default 600)
  config set lost-grace <seconds>       how long after a task's last session ended unexpectedly it is parked (default 60)
  config set price <model> [input=$] [cache-read=$] [cache-write=$] [cache-write-1h=$] [output=$] [reasoning=$]
                                        what callboard usage estimates a model's cost at, in dollars per
                                        million tokens; it replaces the model's whole entry (a class left
                                        out has no price). <model> also covers IDs that add a -suffix
  config unset price <model>            back to the published list price, or none
  price dismiss <model>                 leave a model with no price: its [price] item clears and does not come back,
                                        in any workspace
  config show

Sessions
  plan <task> [--template T] [--swap] [--author-model M] [--reviewer-model M] [--author-permission P]
              [--reviewer-permission P] [--author-context PATH]... [--reviewer-context PATH]... [--author-worktree PATH]
              [--worker-model M] [--worker-permission P] [--worker-context PATH]... [--role author|reviewer|worker]
                                        preview a launch plan (starts nothing); --role plans one role only.
                                        The template sets the task's shape: --template solo plans one worker.
                                        Once a session has started, the task keeps its shape
  plan show <task>
  start <task> [--role R] [--force]     launch every planned role (one explicit Start), or only role R;
                                        refused while the task has no roles planned (callboard plan <task>).
                                        A launch waits while memory is short, and waits its turn at the session
                                        limit you set (resources.max-sessions); callboard resources shows both.
                                        It starts by itself once there is room; --force starts it at once
  retry <participant> [--force]         relaunch one role whose launch failed
  park <task> [--reason TEXT] [--now]   end a task's sessions while its work waits, and keep the task and its
                                        worktrees: each session first writes a handoff note (up to park-timeout);
                                        --now ends them at once, without notes. Attention then shows one line for it
  park show <task>                      the task's parked state and its sessions' handoff notes
  resume <task> [--force]               relaunch a parked task's sessions, or those that ended unexpectedly, as
                                        start does: each gets its handoff note and the prompt it had not acted on
  launch abandon L<id>                  stop a bad launch so the role can be retried
  assign <task> --role R --agent NAME --harness H --profile DIR
                                        record an externally started session (shadow only)
  release <participant>                 you are done typing into a session; Callboard may deliver to it again

Signals (run by agents)
  check --task T [--quick [--base BRANCH] [<end-to-end test file> ...]] [--as NAME]
                                        run the repository's check command (a "check" script in package.json, or a
                                        check target in its Makefile) in the current checkout, and record the result
                                        by commit, with whether the tree was clean: the evidence its reviewer judges, who runs no tests.
                                        --quick: run what the commit's change needs instead, where check-scope.json
                                        declares a quick check: its quick command with the end-to-end files the change
                                        runs, and any you name; refused when the change needs the full check, unless
                                        CI runs that here (check.full), and the record then says so. The change is measured
                                        against BRANCH, else the task's base as its session has it
                                        (CALLBOARD_CHECK_BASE), else origin's default branch
  submit --task T --revision REV [--input PATH]... [--note TEXT] [--plan] [--rebase-of OLD] [--as NAME]
                                        REV is resolved in the current checkout (HEAD is your worktree's HEAD).
                                        Prints what the commit's change needs and the recorded check that covers it.
                                        --plan: REV is a plan, not yet implemented; when the reviewer converges on it, its author
                                        is sent on to implement it, and submits the implementation without --plan
                                        --rebase-of: REV rebases the branch that was at OLD; the reviewer compares the two
  pr --task T --url URL [--as NAME]     the task's pull request is open at URL; Callboard watches it with gh.
                                        A pair task's PR is opened by Callboard once you approve its body
  private-check --task T [--file PATH]...
                                        look for names the developer marked private in your branch's diff,
                                        commit messages, and name, and in each file; prints places, never names
  ask --task T "<question>" [--context TEXT | --context-file F] [--as NAME]
                                        ask the developer what needs their judgment. The question alone goes in quotes;
                                        what you found or tried, and what follows from each answer, is the context, shown below it
  ask --task T --withdraw [Q<n>] --note "<why>" [--as NAME]
                                        take back your own open question, once events settled it; Q<n> when you have several
  ask --task T --kind pr-body --title TITLE --file F "<question>" [--as NAME]
                                        ask the developer to approve a PR's title and body; Callboard keeps a copy
                                        of F as it is now, which the developer reads and edits. Asked before the
                                        latest revision's review converges, it waits until it does. On approval
                                        Callboard pushes the branch and opens the PR with them, or sets them on the open PR
  done --task T [--outcome done|no-go] --note-file F [--as NAME]
                                        a solo task's worker is finished; F is its report (at most 64 KiB).
                                        no-go: it could not do the chore. The default is done
  handoff-note --task T --file F [--as NAME]
                                        while the task is being parked: F is your handoff note (at most 64 KiB)
  derive --task T --repo PATH --branch B [--base main] [--title T] (--note TEXT | --note-file F) [--input PATH]... [--as NAME]
                                        hand work off to a new task in another repo or branch
  message send --task T --to <task>.<role> ("<text>" | --file F)
                                        news another task's session in your workspace needs (a branch you
                                        rewrote under its work): the developer, or an agent they let do it, approves
                                        it, then Callboard types it into that session and tells you; use ask for what needs their judgment
  idea propose --task T "<title>" [--note-file F] [--as NAME]
                                        work you think should be done later, outside this task: the
                                        developer's ideas list it as proposed, in your task's workspace; F is
                                        its brief. Use it instead of a note in the PR body

Ideas (work discussed but not yet scheduled, to choose the next work from; shown as I<n>)
  idea add "<title>" [--workspace W] [--initiative I] [--brief-file F | --brief-path P]
           [--blocker-kind K --blocker "<text>" [--blocker-ref ID]] [--first-discussed YYYY-MM-DD]
           [--source "<text>"] [--parent I<n>]
                                        the title says in one line what it does for you. --brief-file: the
                                        brief as text (- reads stdin); --brief-path: a design document that is
                                        the brief. --blocker-kind: none, decision (yours), task, idea, or
                                        outside; --blocker-ref names the task or idea it waits on.
                                        --first-discussed: today when left out. --workspace: left out, the
                                        workspace of --initiative or --parent, or the only workspace there is
  idea edit I<n> ["<new title>"] [the options of idea add]
  idea label I<n> <label>... [--remove]  attach free-form labels (soon, console, testing), or take them off
  idea split I<n> "<stage title>"...    an idea under I<n> for each stage of a staged design
  idea queue I<n> [--initiative I] [task add options]
                                        add a task from the idea (task add --idea): its title and brief
                                        are the defaults; --initiative is needed when the idea names none.
                                        Run it again for another task
  idea answer I<n> ("<text>" | --answer-file F) [--question "<text>"] [--queue [--initiative I] [task add options]]
                                        answer an open idea that needs you (blocker kind decision): the
                                        answer is kept with the question, which is cleared. F - reads
                                        stdin. --question: only while it still asks this. --queue, last,
                                        then adds a task from it, as idea queue does
  idea done I<n>                        you mark it done: closed tasks never do
  idea drop I<n> --reason "<why>" [--question "<text>"]
                                        dropped ideas are kept with the reason, so they are not proposed
                                        again. --question: only while it still asks this
  idea reopen I<n>                      a done or dropped idea is open again
  idea accept I<n>                      a proposed idea (from an agent) becomes yours, open; drop refuses it
  idea list [--workspace W] [--status S[,S...]] [--label L] [--all]
                                        proposed ideas first, then newest first discussed, each with its
                                        status ("in progress" while a task of it is open, with the tasks'
                                        progress), blocker, and labels. Done and dropped ones only with
                                        --all or --status
  idea show I<n>                        an idea with its brief, its tasks, its stages, and your answers

Advisor (your coworker: it reads each converged pair task's change cold, while the author writes the PR's text, and says only where
it disagrees and what the change means for the bigger picture; often it has nothing to add. It answers your questions about
what you read. Up to advisor.max-sessions sessions per workspace at once, advisor.standby of them kept ready, all reading
the workspace's one memory, which the workspace's memory-maker alone writes from their proposals)
  briefing show <task> [B<n> | K<n>]    what the advisor says of the task's latest convergence, and what it found in the PR's
                                        text (your first read is recorded); with B<n> or K<n>,
                                        that briefing or those findings alone. It goes on the PR, as a comment, only when your
                                        approval of the PR's text names it: answer Q<n> --approve --briefing B<n>. What it
                                        holds against the change goes to the author first; a disagreement you had not read when you approved is in attention, under
                                        [advisor]. The copy here is deleted when the task closes; a disagreement you had not
                                        read by then stays until a day after you read it
  briefing ask <task>                   ask for one: on a change the advisor did not read (the advisor preference says which it reads),
                                        on a round that converged since it did, or after one that failed or that you called off
  briefing read <task> [B<n>] [K<n>]    record that you read the briefing, or the findings K<n>, without printing it (the console's)
  briefing skip <task>                  call off one that is not written yet; a question that waits for the advisor, or for the
                                        author's answers to its points, comes to you at once
  stack show <task> [--since <version>]  the overview of the stack a task is in, which the advisor writes and keeps up to date: what the
                                        stack is for, what each PR adds, the finished design, and the order of the PRs as they
                                        stand; after a change, what changed since you read it, or since a version. A drawing
                                        is a file; with timg installed it shows in the terminal too
  stack ask <task>                      ask for an update of it now
  stack read <task> O<n> <version>      record that you read a version, without printing it (the console's)
  stack skip <task>                     call off the update under way
  advisor consult <kind:id> "<question>" | --file F|-
                                        ask the advisor about what you read: briefing:<task>, brief:<task>, report:R<n>,
                                        pr-body:Q<n>, overview:O<n>, or idea:I<n>. It goes to the advisor session for it, or a fresh one;
                                        the advisor asks the author when it cannot settle something itself.
                                        briefing:<task> needs no briefing: ask before it is written, or with none coming
  advisor consults <kind:id>            your questions about it and the advisor's answers, kept while it exists
  advisor item <kind:id>                what the advisor reads for it
  advisor check Q<n>                    the advisor's check of a PR body you edited and approved: when you approve an edited
                                        body, it checks each claim before the approval goes, which it does at once if it finds
                                        nothing. To approve without it, or despite its findings: answer Q<n> --approve --body F --anyway
  advisor status [--workspace W]        its pool (serving and on standby), its memory-maker and the proposals waiting for
                                        it, its memory, and the briefings and questions in progress
  advisor briefings [--workspace W]     each briefing it wrote: how often you read and questioned it, how many questions
                                        to the author it took, its length, what it says, how many went to each PR, and what it
                                        handed to the docs. The evidence for whether they are worth reading
  advisor memory [--workspace W] [--log]
                                        what it remembers of you and the project, and (--log) each change with the proposals
                                        behind it, and the proposals declined or waiting. You never edit it: tell an advisor,
                                        and it proposes the change as yours, which wins over its own inference
  advisor restart [--workspace W]       end its sessions and its memory-maker; each briefing in progress starts again in a
                                        fresh one, and standby refills
  advisor free <session>                when every advisor session is busy and work waits (attention's [advisor-full]):
                                        end this one (its participant ID) so the waiting work starts in its slot; what
                                        it was doing waits for the next free session. A session on standby is free already
  Settings: callboard pref set [--workspace W | --initiative I] advisor on|off (default on);
            callboard pref set [--workspace W] advisor.harness codex|claude|fake|agy (default codex), advisor.model M,
            advisor.max-sessions N (default 3), counted apart from resources.max-sessions; a launch still waits
            for memory; advisor.standby N (default 2) of them kept started and idle, ended first when memory runs
            short. The memory-maker runs while proposals wait, beside the pool. All run under the workspace's profile.
            On agy, they run under ~/.gemini, agy's only profile, each in a lane of its own with agy's permission
            checks off, and none is kept on standby: callboard lanes show W says what that lane binds.
  When a task closes, the advisor's note for the docs is proposed to you as an idea labeled docs (callboard idea list
  --label docs); queue it, and the task it adds is a docs task.
  Run by the advisor and authors:
  advisor ask --task T [--consult C<n> | --check K<n>] "<question>"
                                        the advisor asks the task's author, for the briefing, your question, or a check
  advisor answer --task T --question A<n> "<answer>" | --file F    the author answers it
  advisor settle --task T --file F      the author answers each of the advisor's points, before you are asked to approve the
                                        PR's text: fixed in a commit, in the text, or in both; or kept, and why. What the
                                        advisor found later may be answered too, until you approve the text
  advisor reply C<n> --file F           the advisor answers your question
  advisor checked K<n> --file F | --none  the advisor's findings on the PR's text, or none
  advisor propose --kind K --topic "<topic>" --because "<why>" [--replaces N<n> | --forget N<n>] [--developer "<their words>"]
                [--task T] "<note>"     the advisor proposes a change to the memory; --developer when you said so yourself
  advisor remember --for P<n>[,..] --kind K --topic "<topic>" [--replaces N<n>] [--because "<why>"] "<note>"
  advisor forget N<n> --for P<n>[,..] [--because "<why>"]
  advisor decline P<n> --because "<why>"  the memory-maker settles the proposals in order; each change is logged with them
  briefing submit --task T (--file F | --nothing)
                                        the advisor's briefing: "Where I disagree", "The bigger picture", or both, at most
                                        250 words; or that it has nothing to add
  stack submit --from V<n> --why "<what changed, and why>" --file F [--svg F]
                                        the advisor hands in a stack's overview, from what Callboard gave it (V<n>)
  stack same --from V<n>                or says that the present one still holds
  briefing docs --task T --file F       after it, when the docs need a change: its note for the docs

Writer (keeps a workspace's docs current: one session per workspace at most, off until you turn it on. It takes one input at a
time, oldest first: an idea labeled docs, drift in a repository it tracks, or your request. For each it starts a docs task
from the idea, under the rules a delegate with ready follows, and follows it to the PR; or closes the input with the
reason. It never edits docs itself. Each docs task's PR body, its verdicts, docs helped, and merging stay yours)
  writer status [--workspace W]         its session, its queue and what it decided, the docs tasks it started and where
                                        each stands, its memory, and the repositories it tracks for drift and why
  writer ask [--workspace W] "<request>" | --file F|-
                                        ask it for docs, such as a tutorial: queued after the inputs waiting
  writer track <repo> [--workspace W]   check a repository no task of the workspace has changed for drift too. Each
                                        repository where a task's PR merged is tracked from that merge, with nothing to set up
  writer untrack <repo> [--workspace W]
                                        stop checking it; a later merge there does not track it again
  writer memory [--workspace W] [--log]
                                        what it remembers of the docs (structure, voice, readers, your decisions), and
                                        (--log) each change with what prompted it. You never edit it: tell the writer
  writer restart [--workspace W]        end its session; the input it was on starts again in a fresh one
  writer retry W<n>                     a failed input waits again; one paused after a failed start starts on the next pass.
                                        Callboard tries a session that failed to start again by itself, after 5 minutes,
                                        30 minutes, and 2 hours, and only then lists it in attention ([writer-failed])
  writer dismiss W<n>                   leave a failed input for good: attention stops listing it (never delegated)
  Settings: callboard pref set [--workspace W] writer on|off (default off); writer.harness codex|claude|fake (default
            codex), writer.model M. It runs under the workspace's profile for that harness, counted apart from
            resources.max-sessions; a launch still waits for memory.
  Drift: when a tracked repository's default branch moves, as its refs show it (Callboard never fetches), and the
  change touches files that docs name, the writer gets the range, the commits, and the docs that cite them.
  Run by the writer:
  writer task W<n> --brief-file F --repo R --reader "<reader and goal>"... [--track <repo>[@rev][:paths]]...
              [--initiative I] [--title T] [--name N] [--branch B]
                                        start a docs task for the input, from its idea (a drift or request gets an
                                        idea labeled docs, filed for it)
  writer close W<n> --because "<why>"   nothing needs to change, and why
  writer remember --kind structure|voice|readers|decision --topic "<topic>" --because "<why>" [--replaces N<n>] "<note>"
  writer forget N<n> --because "<why>"  the writer changes its own notes; each change is logged

Decisions
  answer Q<id> "<answer>"               answer through Callboard; delivered to the asker
  answer Q<id> --approve [--briefing B<n>] [--body F|-] [--comment TEXT] [--anyway] [--ready | --draft]
                                        approve a PR-body question ("open it"). --body: your edited body, which the
                                        advisor checks first (advisor check Q<id>); --anyway: approve without the check
                                        (- reads it from stdin), saved as a new version the asker must use.
                                        --briefing: post that briefing on the PR as a comment, where anyone who can
                                        read the repository sees it; without it, none is posted.
                                        A PR Callboard opens, or its draft with no approved text yet, is marked ready
                                        for review; --draft keeps it a draft. An approved draft stays one: --ready
  answer Q<id> --comment TEXT [--body F|-]
                                        send a comment instead: the asker revises and asks again
  answered Q<id> [--note TEXT]          you replied in the terminal; resume the exchange
  verdict <task> <round> converged|findings   verdict for a reviewer round that has none
  verdict <task> behavior-change accept|reject [--note TEXT]
                                        a docs task that changes behavior (code or configuration), which a
                                        docs task normally doesn't: accept the change (recorded; it stops
                                        holding the editor's convergence), or, once the editor converges,
                                        reject it, and the author reverts it (text-only accept|return still works)
  verdict <task> skills accept|return [--note TEXT]
                                        a docs task's [skills] misses: accept them, or, once the editor
                                        converges, send them back to be fixed
  cap <task> [<n>]                      the reviewer-round cap in effect for a task and where it comes from;
                                        with n, set this task's own cap, which overrides review.max-rounds
                                        (default ${DEFAULT_MAX_ROUNDS}; set with callboard pref set review.max-rounds <n>)
  ack <task>... | ack --all [--workspace W] [--initiative I]
                                        you have seen that the task converged or finished; clears its
                                        [converged], [finished], or [no-go] item, and a [round-changed] item
                                        once you have read the round. --all: every converged or finished task
                                        not yet acknowledged
  ack <task> --report R<n>              the same, only if R<n> is still the task's latest report (the
                                        console's report dialog sends it, so a newer report is not acked unread)
  close <task>... [--force]             end a converged or finished (done or no-go) task: ack it, /exit the sessions
                                        Callboard launched, remove its worktrees that lose nothing
  close <task> --report R<n> [--force]  the same, only if R<n> is still the task's latest report
  close --all [--workspace W] [--initiative I] [--yes] [--force]
                                        every converged or finished open task: lists what it would close,
                                        then asks; with no terminal it needs --yes
  close <task> --abandon --reason TEXT [--force]
                                        the same for one task that has neither (never with --all)
  reopen <task>                         make a closed task active again; then callboard start <task>
  handoff show H<id> | handoff list [task] | handoff resolve H<id> --delivered|--resend
                                        --resend also sends again a handoff an earlier session of its recipient received
  signal dismiss <id>
  pr seen <task>                        you have seen the PR's review activity or its closing; clears [pr-review] and [pr-closed]
  pr retry <task> [--over <commit>]     Callboard tries again what it could not publish: a push, the PR, or its body ([publish]).
                                        --over lets the push of a rebased branch replace that one commit on GitHub
  pr ready <task>                       mark the task's approved draft PR ready for review, once its review has converged
  pr restore <task>                     put the body you approved back on the PR, over the edit made on GitHub ([pr-body-edited])
  pr keep <task>                        keep the PR's body as edited on GitHub: it becomes the approved one ([pr-body-edited])
  ci run <task> [--after <task>]        ask GitHub to run the check workflow on the task's PR merged with its base as it
                                        is now, without a push; --after merges that task's PR first, and only reports.
                                        The Check line in callboard status shows how it stands
  private-name dismiss <task> [--pr]    the private names Callboard found in the task's commits are fine to publish;
                                        with --pr, those its PR shows on GitHub may stay there, and no commit's
  derive list [--workspace W] | derive accept D<id> [--add-scope owner|repo] | derive reject D<id> [--reason TEXT]

Delegation (the developer's; delegates act with --as <agent>)
  delegate add <agent> --what <kind>[,<kind>...] (--workspace W | --initiative I | --repo PATH [--workspace W])
                                        let an agent take some of your actions; the items they answer
                                        are listed by callboard delegated, not as yours. Kinds:
                                        converged  ack and close a converged pair task, after its PR;
                                                   ask CI to run on its PR (callboard ci run)
                                        ready      plan and start a [ready] task (never --force)
                                        own-holds  type into a session with callboard say, and release
                                                   the hold that causes; answer a [stopped] session
                                        cleanup    close an ended task's idle sessions; remove a Callboard
                                                   session's temp files (cleanup temp)
                                        park       park a task (callboard park) and resume it (never --force)
                                        tests      move a task's test run to the head of its lane of the test
                                                   queue, and put it back (callboard tests first)
                                        messages   deliver a message between two tasks it covers, edited or
                                                   not, or decline it; never one the delegate sent
                                        Never delegated: delivery, workspace, pref set|unset|add|remove, answer,
                                        answered, verdict, delegate add|rm, and another workspace's work
  delegate rm <agent> [--what <kind>[,...]] [--workspace W | --initiative I | --repo PATH]
  delegate list [--workspace W]
  delegated take <task>|<item>          take a delegated item back: it is yours until its delegate
                                        posts a status on the task again (never delegated)
  <action> ... --as <agent>             take a delegated action; refused unless a delegation covers it,
                                        and logged as by <agent> under delegation. A name is not proof
                                        of identity: every session runs as the same Unix user
  note <task> "<status>" [--until <time>] --as <agent>
                                        a delegate's status line, shown on its delegated items; an item
                                        with none for delegate-stale minutes (default 30) is yours again.
                                        --until (90m, 4h, 2d, or a date and time) holds the items it is
                                        posted on until then, and delegate-stale counts from it. An item
                                        that waits on something no delegate does (a parked task's resume,
                                        your merge of its PR) never comes back to you for want of a status
  say <participant> --as <agent> "<text>" | --file F
                                        a delegate types a message into an idle session: Callboard starts
                                        it with [<agent>], marks it as the delegate's (not the developer's
                                        typing), submits it, and checks that it arrived. Delivery to the
                                        session is held until callboard release <participant> --as <agent>
                                        (own-holds). The session answers in its chat
  typing <participant> --as <agent>     a delegate is about to type into a session by hand; the hold it
                                        causes is the delegate's to release (own-holds), as soon as
                                        it is done typing. Prefer say

A delegate's own record, per workspace (from a delegate: --as <agent>, or its launched session)
  instruction add --kind grant|rule|preference|setup --topic "<a line>" "<text>" [--because "<words>"]
      [--on YYYY-MM-DD] [--until <time> | --tasks a,b] [--agent A] [--workspace W]
                                        a standing instruction you gave a delegate beyond the delegation
                                        kinds. You name the delegate with --agent; a delegate records its
                                        own only with --because quoting your words. Every change is logged
  instruction change G<n> [--kind K] [--topic T] [--text "<text>"] [--until <time> | --tasks a,b | --no-end] [--because "<words>"]
  instruction end G<n> [--because "<why>"]
                                        revoke one (yours on any; a delegate's on its own, quoting you)
  instruction use G<n> [--task T] [--note "<what it did>"] --as <agent>
                                        a delegate acted under it: the counts show which grants recur
  instruction list [--agent A] [--workspace W] [--all] [--log]
                                        each delegate's instructions in force, with uses and last use
  worknote add [--kind waiting|promise|check|note] [--task T] "<text>" --as <agent>
  worknote change F<n> "<text>" --as <agent> | worknote done F<n> [--note "<how>"] --as <agent>
  worknote list [--agent A] [--workspace W] [--all]
                                        a delegate's working notes: what it follows and why
  delegate handoff <agent> [--workspace W] | delegate handoff --as <agent> [--peek]
                                        everything a fresh session of any harness resumes from: its
                                        delegations, instructions, notes, held items, open questions
                                        and answers since its last handoff, and the tasks it follows.
                                        A delegate's run is recorded, unless --peek; yours never is
  ask --as <agent> [--workspace W] [--file F]... "<question>"
                                        a delegate's question to you that names no task, with up to 5
                                        files; attention lists it, and you answer it as any question

Preferences (the developer's settings; agents never set them)
  pref set [--workspace W | --initiative I | --repo PATH] <key> <value> [--because "<why>"] [--revisit WHEN]
                                        set a key on one layer (global without a flag). The most
                                        specific layer wins: global, workspace, initiative, repository.
                                        A repository's belong to one workspace (--workspace W --repo PATH,
                                        where several use it) and follow its origin's address, so a moved
                                        folder and a second clone have them. --because keeps why, for you alone
  pref unset [--workspace W | --initiative I | --repo PATH] <key>
  pref add|remove [--workspace W] privacy.names <name>[,<name>...]
                                        add names to the private ones of one layer, or take some off, and
                                        keep the rest. pref show with no scope shows each layer's
  pref keep [--workspace W | --initiative I | --repo PATH] <key> [--because "<why>"] [--revisit WHEN]
                                        you looked at a [policy] item and keep the value: it comes back in
                                        three months, or WHEN: a date, 30d, 2w, 6m, or none for never
  pref confirm --repo PATH [--workspace W]
                                        the folder's origin changed and that is meant: preferences set for
                                        its new address, and your workspace's, apply there from now on
  pref show [--workspace W | --initiative I | --repo PATH | --for <task>]
                                        each key's value in effect there and the layer it came from
                                        keys: ${PREF_KEYS.map((k) => k.key).join(', ')}

Views
  status [<task>] [--all] [--workspace W]
                                        every initiative and participant; with a task, open or closed, that task alone
  agents [--workspace W] [--all] [--task T] [--state S] [--profile P] [--sort task|state|profile|context|age]
                                        each session Callboard launched: harness, model, effort, profile,
                                        state, tokens in context, age, and memory; and each profile's quota
                                        windows with Callboard's share. --all adds ended sessions
  usage [--rows D[,D…]] [--cols D] [--where D=V[,V…]]… [--measure cost|tokens|calls|coverage] [--top N]
        [--since WHEN] [--until WHEN] [--workspace W] [--json]
                                        what Callboard's sessions used and roughly cost, as a pivot: rows
                                        nested by each --rows dimension with subtotals (default: task;
                                        --by is the same), one --cols dimension across with a total, the
                                        slice --where keeps (one dimension per flag, several values with
                                        commas), and the measure (default cost). Rows sort by the measure,
                                        largest first; days, weeks, phases, rounds, and classes in order.
                                        --top N keeps the largest N values per level, the rest as other.
                                        D: task, initiative, workspace, role, agent, profile, harness, model,
                                        template, phase, subagent, turn, prompt, round, skill, day, week,
                                        class (input, cache-read, cache-write-5m, cache-write-1h, output,
                                        reasoning). A turn is one session's work from the prompt that
                                        started it (its launch, or a handoff) until the next; skill is each
                                        skill invoked in a call's turn, so a turn's calls count under each.
                                        WHEN: a date, a time, or how long ago (7d, 12h). Costs are
                                        estimates from list prices (config show lists them)
  usage --measure coverage [--rows D…] [--cols D] [--where D=V…] [--list-missing SKILL]
                                        how consistently skills are invoked: of the turns in each group,
                                        the share that invoked the skill (skill in the rows or columns, or
                                        one skill=NAME in --where). --list-missing SKILL lists the turns in
                                        the slice that did not invoke it: task, role, phase, round, when;
                                        --where, --since, and --until choose the slice, not --rows or --cols
  usage export --csv|--json [--turns] [--where D=V…] [--since WHEN] [--until WHEN] [--workspace W]
                                        the rows under the pivot: one per call and token class, with every
                                        attribute and its estimated cost; --turns, one per turn with the
                                        skills it invoked. No prompt or response text
  console [--port N] [--workspace W] [--new-token]
                                        a web console on 127.0.0.1: workstreams, attention, delegated items,
                                        repositories (where n starts a new task and / searches), ideas,
                                        and agents.
                                        It keeps its URL across restarts; --new-token replaces the token in it
                                        side by side, live; prints the URL to open (with its token)
  attention [--workspace W] [--delegated]  what needs you, across initiatives, under a heading for what each
                                        item asks of you, and one line for what your delegates hold;
                                        --delegated lists those items instead
  delegated [--workspace W]             the items your delegates hold, by delegate: each one's latest
                                        status, the command it would run, and when it comes back to you
  journal [--status open|shipped|no-go|superseded] [--repo PATH]
                                        the engineering journal's entries (docs/journal/), from each
                                        entry's frontmatter: date, status, PR, and title. Prints only;
                                        the journal keeps no index file
  probe <participant>                   would Callboard deliver to it now? (read-only)
  log <task> [-n N]                     history for a task
  report show <task> [--raw]            the report a solo task's worker signalled done with: rendered in a
                                        terminal (through $PAGER, else less -R, when taller than it); as
                                        written when piped or with --raw
  docs readers <task> --reader TEXT...  who a docs task is for and what each wants to do; replaces the list
  docs show <task> [--full]             a docs task's readers, tracked repositories, checks, and skills used
  docs helped <task> yes|partly|no [--note TEXT]
                                        your read of a converged docs task: did it help the readers it names? Optional:
                                        nothing waits on it, and the daily digest asks for several at once

Daily digest (once a day per workspace, at digest.at, after the writer has worked through the day's inputs: what merged or
closed, each task's PR and briefing in brief, what the briefings left for you, the docs proposals, and the writer's drift)
  digest [show] [D<n>] [--workspace W]  read the latest digest, or D<n> (your first read is recorded, and it leaves attention)
  digest list [--workspace W]           every digest, newest first, read or not
  digest helped D<n> <task>=yes|partly|no...
                                        record, for each docs task in the digest, whether its docs helped, in one step
  digest skip D<n>                      leave it unread: it leaves attention
  digest read D<n>                      record that you read it, without printing it (the console's)
  relay show <task>                     with delivery off: the prompt Callboard would send now, to paste
                                        into the session yourself (old name: shadow prompt)
  relay done <task> <trigger>           you pasted it; clears that turn's [relay] item in attention
                                        (old name: shadow relayed)
  message list [--workspace W] [--all]  messages agents asked you to relay to another task's session; --all
                                        adds the delivered, declined, and undelivered ones
  message deliver X<n> [--file F|-]     Callboard types X<n> into its target session, now if it is idle, else
                                        when it is; F (or - for stdin) is your edited text. The sender is told
  message decline X<n> [--reason TEXT]  X<n> does not go; the sender is told, with your reason

Lanes (namespaced: a workspace's sessions see only that workspace's files)
  lanes show [<workspace>]              every path a workspace's lane binds, with its mode and source, the
                                        names of the variables it sets, and what it cannot do. A lane is on
                                        for a workspace with: callboard pref set --workspace W lanes.enabled on
                                        lanes.shared (global: read-only in every lane), lanes.paths and
                                        lanes.env (per workspace) add to it. Needs bubblewrap (bwrap)
  lanes run <workspace> [--cwd DIR] -- <command> [args...]
                                        run a command in the workspace's lane, in this terminal, to see what
                                        its sessions would see

Resources
  resources [--workspace W]             available memory, swap, pressure, tmpfs, and what Callboard's
                                        sessions (by task) and test temp space hold
  cleanup session <name>                kill a tmux session named like Callboard's that it does not track
  cleanup temp <path>                   remove a temp directory listed under [cleanup]
  cleanup tests                         remove test temp directories untouched for an hour, and their
                                        tmux sessions
  gc [--dry-run] [--workspace W] [--as <agent>]
                                        delete the logs (transcripts, rollouts) of the sessions Callboard
                                        launched for tasks closed sessions.keep-days ago (default 30; off
                                        keeps them), once their usage is read; --dry-run lists them and the
                                        space they free. Every workspace's, unless you name one: callboard
                                        gc --dry-run --workspace W. A delegate only lists: gc --dry-run
                                        --as <agent> covers the workspaces where it holds a delegation, and a
                                        launched session's its own. The watcher does this once a day
  thresholds are preferences:           resources.min-available (default 4GiB), resources.max-sessions
                                        (per workspace; default none), resources.max-pressure (default 20%),
                                        resources.reserve (--workspace only: memory other workspaces leave free),
                                        resources.cleanup-size (default 500MiB); set with callboard pref set
                                        From a session Callboard launched, resources shows only its own workspace

Test queue
  tests [--workspace W] [--json]        the npm test runs and quick checks: running, then waiting in the
                                        fast lane and the slow lane, in order, with each one's task (or
                                        directory), what it costs, when it can start, full or named files,
                                        how long it has waited or run, why it waits, and the time a
                                        run has left; the test files each is still running, with the time
                                        used and the budget; the load, and how long a new full run waits
  tests first <task>|<pid> [--undo]     move a waiting run, or a task's next run, to the head of its lane;
                                        it still waits for room on the machine. --undo puts it back

Loop
  tick                                  one reconciliation pass
  watch [--interval S] [--console [--port N] [--workspace W] [--new-token]]
                                        reconcile continuously; --console also serves the console
`;

/** The report --report names, as R2 or 2; dies on anything else. */
function reportRef(ref: string): number {
  const n = /^R?(\d+)$/.exec(ref)?.[1];
  if (!n) die(`--report takes a report such as R2, not ${ref}`);
  return Number(n);
}

/**
 * Shows text through the developer's pager: $PAGER, else less -R. less
 * shows the style escapes as styles when LESS is unset. False when no
 * pager could run, so the caller prints the text itself.
 */
function page(text: string): boolean {
  const pager = process.env['PAGER']?.trim() || 'less -R';
  const r = spawnSync('sh', ['-c', pager], { input: text, stdio: ['pipe', 'inherit', 'inherit'], env: { ...process.env, LESS: process.env['LESS'] ?? 'R' } });
  return !r.error && r.status !== 126 && r.status !== 127;
}

function die(msg: string): never {
  process.stderr.write(`callboard: ${msg}\n`);
  process.exit(2);
}

/** What pref show adds under a value: why it was chosen, and when attention asks about it again. A session reads only that there is a reason. */
function prefNote(r: PrefNote, session: boolean): string | null {
  if (session) return r.because ? '(a reason is recorded; only the developer sees it)' : null;
  const dates = [`set ${localDay(r.set_at)}`, ...(r.kept_at ? [`kept ${localDay(r.kept_at)}`] : []), ...(r.basis_json ? [r.revisit_at ? `to look at again ${localDay(r.revisit_at)}` : 'not to be asked about again'] : [])].join(', ');
  return r.because ? `because: ${r.because} (${dates})` : r.basis_json ? `(${dates})` : null;
}

/** The workspace a repository's preferences are for when --workspace names none: the only one with work there, or the only one there is. */
function repoWorkspace(db: DB, repo: string): string {
  const using = workspacesOf(db, repo);
  const every = all<{ name: string }>(db, 'SELECT name FROM clients ORDER BY name').map((c) => c.name);
  const found = using.length ? using : every;
  if (found.length === 1) return found[0]!;
  die(!found.length ? "a repository's preferences belong to a workspace, and there is none yet: callboard workspace set <name>"
    : `${using.length ? `${found.slice(0, -1).join(', ')} and ${found.at(-1)} ${found.length === 2 ? 'both' : 'all'} use ${repo}` : `no workspace works in ${repo} yet`}: say whose preference this is with --workspace (${found.join(', ')})`);
}

function args<const O extends NonNullable<ParseArgsConfig['options']>>(argv: string[], options: O) {
  let a;
  try {
    a = parseArgs({ args: readingClient(argv, options), options, allowPositionals: true, strict: true });
  } catch (e) {
    die((e as Error).message);
  }
  nameNow(a.values);
  return a;
}

/**
 * The arguments with the old --client and --client=NAME, which still work, as
 * --workspace: up to a bare --, after which every word is text. Only for a
 * command that reads the flag: in any other, --client is a word like the rest.
 */
function clientNow(tokens: string[]): string[] {
  const end = tokens.indexOf('--');
  return tokens.map((t, i) => (end >= 0 && i > end ? t : t.replace(/^--client(?==|$)/, '--workspace')));
}

/** A command's arguments as it parses them: where it takes --workspace, --client is that, and the command says so once. */
function readingClient(argv: string[], options: object): string[] {
  if (!Object.hasOwn(options, 'workspace')) return argv;
  const out = clientNow(argv);
  if (!clientSaid && out.some((t, i) => t !== argv[i])) {
    clientSaid = true;
    process.stderr.write(`callboard: --client is now --workspace. ${OLD_FORM}\n`);
  }
  return out;
}

/** Puts the workspace that parsed flags name under the name it has now. */
function nameNow(values: { workspace?: unknown }): void {
  if (typeof values.workspace === 'string') values.workspace = calledNow(values.workspace);
}

/** An argument a view does not use, refused with what does what was asked: never dropped, which would show something else than was asked for. */
function unusedArg(view: string, arg: string, instead: string): never {
  die(`${view} takes no ${arg}. ${instead}`);
}

/** The arguments of a read-only view. It refuses, naming what to run instead, a flag it does not have and any word past the first `words`; and a flag given an empty value, which would read as no flag and show everything. */
function viewArgs<const O extends NonNullable<ParseArgsConfig['options']>>(view: string, argv: string[], options: O, instead: string, words = 0) {
  let a;
  try {
    a = parseArgs({ args: readingClient(argv, options), options, allowPositionals: true, strict: true });
  } catch (e) {
    const flag = (e as NodeJS.ErrnoException).code === 'ERR_PARSE_ARGS_UNKNOWN_OPTION' ? /'(-[^']*)'/.exec((e as Error).message)?.[1] : undefined;
    if (flag) unusedArg(view, flag, instead);
    die((e as Error).message);
  }
  // --as says for itself that it names an agent: a delegate that left it out would see every workspace.
  const empty = Object.entries(a.values).find(([k, v]) => k !== 'as' && [v].flat().includes(''))?.[0];
  if (empty) die(`${view}: --${empty} was given no value: name one, or leave out --${empty}`);
  const extra = a.positionals[words];
  if (extra !== undefined) unusedArg(view, `"${extra}"`, instead);
  nameNow(a.values);
  return a;
}

/** The workspace a view was asked for, if any. One Callboard does not know is refused: it would read as a workspace with nothing in it. */
function knownWorkspace(db: DB, name: string | undefined): string | undefined {
  if (name !== undefined && !q.client(db, name)) die(`no workspace ${name}`);
  return name;
}

function roleOpt(r: string | undefined): TemplateRole[] | undefined {
  if (r === undefined) return undefined;
  if (r !== 'author' && r !== 'reviewer' && r !== 'worker') die(`--role must be author, reviewer, or worker, not ${r}`);
  return [r];
}

/** The --approve, --comment, and --body form of answer, for a question that carries a document. */
function docReply(db: DB, qn: QuestionRow, argv: string[]): { approve: boolean; comment: string; body: string | null; anyway: boolean; ready?: boolean; briefing?: number | null } {
  const a = args(argv, { briefing: { type: 'string' }, approve: { type: 'boolean' }, comment: { type: 'string' }, body: { type: 'string' }, anyway: { type: 'boolean' }, ready: { type: 'boolean' }, draft: { type: 'boolean' } });
  if (a.positionals.length) die(`answer with --approve or --comment takes no other text: put it in --comment`);
  // A plain question takes a comment, which is its answer text; only a document can be approved or edited.
  if (qn.kind !== 'pr-body' && (a.values.approve || a.values.body !== undefined)) die(`Q${qn.id} carries no document to approve or edit: answer it with your text, or --comment TEXT`);
  const comment = (a.values.comment ?? '').trim();
  if (!a.values.approve && !comment) die('answer needs --approve, or --comment with your comment');
  if (Buffer.byteLength(comment) > DOC_LIMIT) die(`the comment is larger than ${DOC_LIMIT} bytes`);
  let body: string | null = null;
  if (a.values.body !== undefined) {
    try {
      body = a.values.body === '-' ? stdinText() : readFileSync(a.values.body, 'utf8');
    } catch (e) {
      die(`cannot read the body from ${a.values.body === '-' ? 'stdin' : a.values.body}: ${(e as Error).message}`);
    }
    if (!body.trim()) die('the body is empty: approve without --body to use the copy you reviewed');
    if (Buffer.byteLength(body) > DOC_LIMIT) die(`the body is larger than ${DOC_LIMIT} bytes`);
  }
  if (a.values.anyway && !a.values.approve) die('--anyway goes with --approve: it approves without the advisor\'s check, or despite it');
  if (a.values.ready && a.values.draft) die('choose one of --ready and --draft');
  for (const f of ['ready', 'draft'] as const) if (a.values[f] && (!a.values.approve || qn.kind !== 'pr-body')) die(`--${f} goes with --approve of a PR body`);
  let briefing: number | null = null;
  if (a.values.briefing !== undefined) {
    if (!a.values.approve || qn.kind !== 'pr-body') die('--briefing goes with --approve of a PR body: it names the briefing to post on the PR');
    try {
      briefing = namedBriefing(db, questionTask(qn), a.values.briefing);
    } catch (e) {
      die((e as Error).message);
    }
  }
  return { approve: !!a.values.approve, comment, briefing, body, anyway: !!a.values.anyway, ...(a.values.ready || a.values.draft ? { ready: !!a.values.ready } : {}) };
}

function idNum(s: string | undefined, prefix: string): number {
  const m = new RegExp(`^${prefix}?(\\d+)$`, 'i').exec(s ?? '');
  if (!m) die(`expected ${prefix}<number>, got "${s ?? ''}"`);
  return Number(m[1]);
}

/**
 * What a command runs against. The CLI uses the defaults. Tests run commands
 * in their own process (test/inprocess.ts): the deterministic simulator
 * (test/sim/) passes its simulated runtime and its open database, and both
 * it and the end-to-end tests pass the command's standard input and collect
 * the databases it opens, to close them once it returns.
 */
export interface CliIo {
  adapter?: TmuxAdapter;
  /** Standard input, all of it; when given, standard input is not a terminal. */
  stdin?: string;
  db?: DB;
  /** When given, every database the command opens is added here, for its caller to close. */
  opened?: DB[];
}

let io: CliIo = {};

/** Opens the database read-write for this command, adding it to io.opened when the caller collects them. */
function openOwn(): DB {
  const own = openDb(dbPath());
  io.opened?.push(own);
  return own;
}

/** All of standard input. */
function stdinText(): string {
  return io.stdin ?? readFileSync(0, 'utf8');
}

/** Whether standard input is a terminal the developer can answer at. */
function stdinIsTerminal(): boolean {
  return io.stdin === undefined && Boolean(process.stdin.isTTY);
}

function ctx(db: DB): Ctx {
  // Read for each use: the watcher keeps this context for every pass. An
  // adapter passed in (the simulator's runtime) is used as it is.
  const adapter = adapterNow(() => getSetting(db, TMUX_SERVER_SETTING, ''));
  const given = io.adapter;
  return {
    db,
    get adapter() {
      return given ?? adapter();
    },
    out: (l) => process.stdout.write(`${l}\n`),
    session: !!process.env['CALLBOARD_PARTICIPANT'],
  };
}

/** How long a command waits for the tick lock: a pass takes seconds. */
const LOCK_WAIT_S = 30;

/**
 * Takes the tick lock for what, waiting for a pass (or another command) to
 * let it go, and saying so when its holder has held it much longer than a
 * pass takes.
 */
function tickLock(db: DB, what: string, say: (s: string) => void, onWait?: (h: Holder) => void): Lock {
  return acquireWaiting(TICK_LOCK, what, LOCK_WAIT_S, { onWait, onStuck: (h) => say(`${stuckLine(h)} To ${stuckAction(h)}`), passes: () => passesOf(db) });
}

/** Does what a pass must not do at the same time: a pass and the command would each fill the same free slot. Throws, saying what did not happen, when the lock is not let go. */
function underTickLock<T>(c: Ctx, what: string, undone: string, step: () => T): T {
  const lock = tickLock(c.db, what, (s) => process.stderr.write(`${s}\n`));
  if ('heldBy' in lock) throw new Error(`${undone}. ${notTaken(c.db, lock.heldBy)}`);
  try {
    return step();
  } finally {
    lock.release();
  }
}

/** Why a command that needs the tick lock did not get it. */
function notTaken(db: DB, h: Holder): string {
  const s = stuck(h, passesOf(db));
  return s ? `${stuckLine(s)} To ${stuckAction(s)}` : `${holderText(h)} still holds the tick lock after ${LOCK_WAIT_S}s; try again`;
}

/**
 * Brings hook events and session states up to date before close and its kin
 * judge the sessions. It waits for a pass that is running; if the lock is
 * not let go, it says so and the command goes on with what the last pass
 * recorded. closing: the tasks to be closed, whose PRs are read again first.
 */
function freshenSessions(c: Ctx, say: (s: string) => void = c.out, closing: readonly string[] = []): void {
  const lock = tickLock(c.db, 'bringing sessions up to date', say);
  if ('heldBy' in lock) {
    say(`sessions not brought up to date first: ${holderText(lock.heldBy)} held the tick lock for ${LOCK_WAIT_S}s; going on with what the last pass recorded`);
    return;
  }
  try {
    githubBudget(c.db, () => {
      readBeforeClose(c, closing);
      freshen(c);
    });
  } catch (e) {
    if (!(e instanceof TmuxTimeout)) throw e;
    say(`sessions not brought up to date first: ${e.message}; going on with what the last pass recorded`);
  } finally {
    lock.release();
  }
}

/** A pass's first steps, with the tick lock held: what sessions reported, and how each stands. */
function freshen(c: Ctx): void {
  githubBudget(c.db, () => {
    progress('taking in what sessions reported');
    ingestSpool(c);
    progress('looking at the sessions');
    reconcileLaunches(c);
    refreshParticipants(c);
  });
}

/** callboard workspace rename, under the tick lock from its first check to its last move, so no pass sees the state between. */
function renameCommand(c: Ctx, from: string, to: string, say: (s: string) => void): void {
  const lock = tickLock(c.db, 'callboard workspace rename', say);
  if ('heldBy' in lock) die(`nothing was renamed. ${notTaken(c.db, lock.heldBy)}`);
  try {
    freshen(c);
    const lines = renameWorkspace(c, from, to);
    crashPoint('rename-after-commit');
    const left = finishRename(c.db);
    for (const l of lines) say(l);
    if (left) die(`${renameLeftText(left)}. ${RENAME_ACTION[0]!.toUpperCase()}${RENAME_ACTION.slice(1)}`);
  } catch (e) {
    if (e instanceof RenameRefused) die(e.message);
    throw e;
  } finally {
    lock.release();
  }
}

/** Finishes a rename that a crash cut short before a command that changes anything runs, or refuses the command while a folder cannot move. */
function finishRenameFirst(db: DB, argv: string[]): void {
  if (!pendingRename(db) || laneOf(argv)?.spec.lane === 'read' || onlyReads(argv) || ['tick', 'watch', 'console'].includes(argv[0]!)) return;
  // One still running holds the lock: this waits for it.
  const lock = tickLock(db, `callboard ${commandWords(argv)}`, (s) => process.stderr.write(`${s}\n`));
  if ('heldBy' in lock) die(notTaken(db, lock.heldBy));
  let left: PendingRename | null;
  try {
    left = finishRename(db);
  } finally {
    lock.release();
  }
  if (left) die(`${renameLeftText(left)}. Until then only commands that read work. ${RENAME_ACTION[0]!.toUpperCase()}${RENAME_ACTION.slice(1)}`);
}

/** Removes test temp directories last touched more than this long ago. */
const TEST_DIR_IDLE_MS = 60 * 60 * 1000;

/** callboard cleanup: removes only what the developer names, and only what Callboard does not track. */
function cleanupCommand(c: Ctx, rest: string[], say: (s: string) => void): void {
  const [sub, x] = rest;
  const drop = (key: string) => run(c.db, 'DELETE FROM cleanup_findings WHERE key = ?', key);
  if (sub === 'session' && x) {
    if (!SESSION_NAME.test(x)) die(`${x} is not named like a Callboard session (cb<tag>-<task>-<role>-L<n>); Callboard removes only its own kind`);
    const l = one<{ participant_id: string; status: string }>(c.db, 'SELECT participant_id, status FROM launches WHERE adapter_ref = ? ORDER BY id DESC LIMIT 1', x);
    if (l) {
      const p = q.participant(c.db, l.participant_id)!;
      die(`${x} is ${p.id}'s session (launch ${l.status}); end it with its task: callboard close ${p.task_id}`);
    }
    if (!c.adapter.sessions().has(x)) {
      drop(`session:${x}`);
      die(`no tmux session ${x}; it has already gone`);
    }
    c.adapter.kill(x);
    drop(`session:${x}`);
    logEvent(c.db, 'cleanup', `tmux session ${x} killed by the developer`);
    say(`killed tmux session ${x}`);
    return;
  }
  if (sub === 'temp' && x) {
    const path = resolve(x);
    if (!existsSync(path)) {
      drop(`temp:${path}`);
      die(`${path} does not exist; it has already gone`);
    }
    if (!insideTempRoot(path)) die(`${path} is not inside a temp directory (${[...new Set([tmpdir(), testTmpRoot()])].join(', ')}); Callboard removes nothing else`);
    const live = [...liveTempDirs(c.db)].find((d) => d === path || d.startsWith(`${path}/`));
    if (live) die(`${path} holds ${live}, the temp files of a running Callboard session; close its task first`);
    const size = diskUsage([path]).get(path) ?? null;
    rmSync(path, { recursive: true, force: true });
    drop(`temp:${path}`);
    logEvent(c.db, 'cleanup', `${path} (${fmt(size)}) removed ${byWhom(acting)}`);
    if (acting) logDelegated(c.db, acting, `cleanup of ${path}`, null);
    say(`removed ${path} (${fmt(size)})`);
    return;
  }
  if (sub === 'tests') {
    const roots = testRoots();
    const sessions = c.adapter.sessions();
    let removed = 0;
    let kept = 0;
    let bytes = 0;
    let killed = 0;
    for (const root of roots) {
      for (const dir of testDirsIn(root)) {
        // A run still going touches its home's database every tick.
        const homes = [dir, join(dir, 'home'), ...safeDirs(dir).map((d) => join(dir, d, 'home'))];
        const touched = Math.max(...[dir, ...homes, ...homes.map((h) => join(h, 'callboard.db'))].map(mtimeMs));
        if (nowMs() - touched < TEST_DIR_IDLE_MS) {
          kept++;
          continue;
        }
        for (const h of homes) {
          const tag = homeTagOf(h);
          for (const name of sessions.keys()) if (name.startsWith(tag)) { c.adapter.kill(name); killed++; }
        }
        bytes += diskUsage([dir]).get(dir) ?? 0;
        rmSync(dir, { recursive: true, force: true });
        removed++;
      }
    }
    drop('tests');
    logEvent(c.db, 'cleanup', `test temp: ${removed} directories (${fmt(bytes)}) and ${killed} tmux sessions removed by the developer`);
    say(`removed ${dirs(removed, 'test')} (${fmt(bytes)}) and ${plural(killed, 'tmux session')}${kept ? `; kept ${kept} touched in the last hour (a test run may be using them)` : ''}`);
    sweep(c, true);
    return;
  }
  die(`usage: cleanup session <name> | cleanup temp <path> | cleanup tests (anything over ${fmt(cleanupSize(c.db))} is listed under [cleanup] in callboard attention)`);
}

function safeDirs(dir: string): string[] {
  try {
    return readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name);
  } catch {
    return [];
  }
}

function mtimeMs(path: string): number {
  try {
    return statSync(path).mtimeMs;
  } catch {
    return 0;
  }
}

/** Runs one close and prints what it did; false when it was refused. */
function runClose(c: Ctx, taskId: string, o: CloseOpts, say: (s: string) => void): boolean {
  const t = q.task(c.db, taskId)!;
  const r = closeTask(c, t, o);
  if (r.refused.length) {
    for (const x of r.refused) say(`refused: ${x}`);
    return false;
  }
  for (const l of r.lines) say(l);
  return true;
}

/** Console options from --port and --workspace. */
function consoleOpts(db: DB, v: { port?: string; workspace?: string; 'new-token'?: boolean }): { port: number; client?: string; newToken: boolean } {
  const port = Number(v.port ?? '0');
  if (!Number.isInteger(port) || port < 0 || port > 65535) die(`--port must be a port number, not ${v.port}`);
  if (v.workspace !== undefined && !q.client(db, v.workspace)) die(`no workspace ${v.workspace}`);
  return { port, client: v.workspace, newToken: v['new-token'] === true };
}

/** The answer recorded for callboard answered without --note. */
const TERMINAL_PLACEHOLDER = '(answered in the terminal)';

/** Where an "already happened" message says it happened. */

/**
 * The tasks a multi-task ack or close acts on: the named tasks, in order and
 * without repeats, or none when --all selects them. Refuses mixing the two,
 * and a filter without --all.
 */
function namedTasks(cmd: string, positionals: string[], v: { all?: boolean; workspace?: string; initiative?: string }, usage: string): string[] {
  if (v.all && positionals.length) die(`${cmd}: name tasks or pass --all, not both`);
  if (!v.all && (v.workspace !== undefined || v.initiative !== undefined)) die(`${cmd}: --workspace and --initiative go with --all`);
  if (!v.all && !positionals.length) die(`usage: ${usage}`);
  return [...new Set(positionals)];
}

function filterOf(db: DB, v: { workspace?: string; initiative?: string }): { f: TaskFilter; where: string } {
  knownWorkspace(db, v.workspace);
  if (v.initiative !== undefined && !q.initiative(db, v.initiative)) die(`no initiative ${v.initiative}`);
  const parts = [v.workspace !== undefined && `workspace ${v.workspace}`, v.initiative !== undefined && `initiative ${v.initiative}`].filter(Boolean);
  return { f: { client: v.workspace, initiative: v.initiative }, where: parts.length ? ` in ${parts.join(', ')}` : '' };
}

/** Prints one task's failure as its own error line; the command goes on with the rest. */
function failLine(msg: string): void {
  process.stderr.write(`callboard: ${msg}\n`);
  process.exitCode = 2;
}

function hookCommand(argv: string[]): void {
  // Must never fail the harness: swallow every error.
  try {
    const harness = argv[0] ?? '';
    const a = parseArgs({ args: argv.slice(1), options: { launch: { type: 'string' } }, allowPositionals: true, strict: false });
    let payload: Record<string, unknown> = {};
    if (harness === 'codex') {
      payload = JSON.parse(a.positionals[a.positionals.length - 1] ?? '{}');
    } else {
      payload = JSON.parse(stdinText() || '{}');
    }
    let event: string, session: unknown;
    let prompts: string[] = [];
    let agyEvent: string | null = null;
    let transcript: unknown = payload['transcript_path'];
    if (harness === 'codex') {
      event = String(payload['type'] ?? '');
      session = payload['thread-id'];
      const msgs = payload['input-messages'];
      prompts = Array.isArray(msgs) ? msgs.map((m) => String(m)) : [];
    } else if (harness === 'agy') {
      // agy's payloads are camelCase, and it has no prompt hook: the first
      // model call of a turn (PreInvocation, invocationNum 0) carries the
      // prompt that started it in lastUserInput, which every later event of
      // the turn repeats (measured with 1.5.25). That call is the prompt's
      // receipt, under Claude Code's name for it.
      agyEvent = String(payload['hookEventName'] ?? '');
      session = payload['conversationId'];
      transcript = payload['transcriptPath'];
      const first = agyEvent === 'PreInvocation' && Number(payload['invocationNum']) === 0;
      event = first ? 'UserPromptSubmit' : agyEvent;
      if (first && payload['lastUserInput'] != null) prompts = [String(payload['lastUserInput'])];
      // agy reads a hook's output as JSON; an empty object changes nothing.
      process.stdout.write('{}\n');
    } else {
      event = String(payload['hook_event_name'] ?? '');
      session = payload['session_id'];
      if (payload['prompt'] != null) prompts = [String(payload['prompt'])];
    }
    const judged = judgePrompts(prompts);
    const peer = harness === 'claude' && prompts.length === 1 ? peerHash(prompts[0]!) : null;
    writeSpool('hook', {
      harness,
      launch: a.values['launch'] ?? process.env['CALLBOARD_LAUNCH'] ?? null,
      // The session's own launch, which ingest checks against the one named.
      session_launch: process.env['CALLBOARD_LAUNCH'] ?? null,
      event,
      session_id: session ?? null,
      transcript_path: transcript ?? null,
      ...(agyEvent ? { agy_event: agyEvent } : {}),
      notification_type: payload['notification_type'] ?? null,
      // A skills-mcp tool or the Skill tool: only the skill's name leaves the hook.
      skill: event === 'PostToolUse' ? skillOfTool(String(payload['tool_name'] ?? ''), payload['tool_input']) : null,
      // A draft written where the harness keeps its plans, which no one is told of: only its path leaves the hook.
      ...(event === 'PostToolUse' && harness === 'claude' ? planDraft(payload['tool_name'], payload['tool_input']) : {}),
      // Judged per prompt: a Codex turn can carry a Callboard prompt and a
      // typed one together, and Claude Code submits its own notifications.
      // Only nonces and flags leave the hook, never the text.
      ...judged,
      // Claude Code runs this hook when the session takes a prompt, which can be long after it was typed.
      ...(harness === 'claude' && judged.typed && typeof transcript === 'string' ? { typed_times: queuedAt(transcript, prompts[0] ?? '', nowMs()) } : {}),
      // It looks like another Claude session's message: its hash, by which ingest looks for Claude Code's own record of it. Until then it counts as typed.
      ...(peer ? { peer } : {}),
      // Codex reports every message of the thread so far: each one judged,
      // with a chained hash, so ingest judges only those it has not seen.
      ...(harness === 'codex' ? { messages: judgeThread(prompts) } : {}),
    });
  } catch {
    /* ignore */
  }
}

/** callboard ask --withdraw: the asker's own question, taken back; Callboard finds it, and checks whose it is, when it reads the signal. */
function withdrawAsked(v: { task?: string; as?: string; note?: string; kind?: string; file?: string[]; title?: string; workspace?: string }, named: string): void {
  if (!v.task) die('--withdraw needs --task: a session takes back its own question on its task');
  if (v.kind !== undefined || v.file !== undefined || v.title !== undefined || v.workspace !== undefined) die('--withdraw takes only the question (Q<n>), --note, and --as');
  if (named && !/^Q?\d+$/i.test(named)) die(`--withdraw takes back the question you name by its number, Q<n>, or your only open one; "${named}" is no number`);
  const note = v.note?.trim();
  if (!note) die('--withdraw needs --note "<why>": the developer reads why the question no longer needs an answer');
  writeSpool('ask-withdraw', { task: v.task, question: named ? Number(named.replace(/^Q/i, '')) : null, note, participant: process.env['CALLBOARD_PARTICIPANT'] ?? null, launch: process.env['CALLBOARD_LAUNCH'] || null, as: v.as ?? null });
  process.stdout.write(`withdrawal of ${named || 'your open question'} on ${v.task} queued: go on with your work. If Callboard refuses it, as when the developer has answered meanwhile, it tells you here.\n`);
}

/** The file of a write into Claude Code's plan folder, under the session's own profile or the default one; nothing for any other tool call. */
function planDraft(tool: unknown, input: unknown): { draft?: string } {
  const file = ['Write', 'Edit', 'MultiEdit'].includes(String(tool)) ? (input as { file_path?: unknown } | null)?.file_path : null;
  if (typeof file !== 'string') return {};
  const folders = [process.env['CLAUDE_CONFIG_DIR'], join(homedir(), '.claude')].filter((x): x is string => !!x).map((x) => `${join(x, 'plans')}/`);
  return folders.some((x) => file.startsWith(x)) ? { draft: file.slice(0, 500) } : {};
}

/** A revision resolved in the checkout at cwd: the full commit, and the repository's shared git directory. */
function resolveRevision(cwd: string, revision: string): { commit: string; commonDir: string } {
  const git = (args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  let commonDir: string;
  try {
    commonDir = realpathSync(git(['rev-parse', '--path-format=absolute', '--git-common-dir']));
  } catch {
    die(`${cwd} is not inside a git repository; run callboard submit from your checkout of the task's repository`);
  }
  try {
    return { commit: git(['rev-parse', '--verify', '--quiet', `${revision}^{commit}`]), commonDir };
  } catch {
    die(`revision "${revision}" does not resolve to a commit in ${cwd}`);
  }
}

// ---------------------------------------------------------------- lanes
//
// A session Callboard launched carries CALLBOARD_PARTICIPANT, CALLBOARD_TASK,
// and CALLBOARD_LAUNCH. From such a session, a read shows only the session's
// own workspace, a signal names only its own task, and a developer action is
// refused. This is a check on Callboard's own commands, keyed on the
// environment Callboard sets: it keeps a well-behaved agent in its lane, and
// it is not isolation (see "Agent lanes" in docs/design-m1.md).

/** What a command is: a read, an agent's signal, or the developer's action. */
export type Lane = 'read' | 'signal' | 'developer';

/** A session Callboard launched, as its environment names it. */
export interface Agent {
  participant: string;
  task: string;
  launch: string | null;
}

/** The session behind a command: the developer, or an agent and, once the database is read, its workspace. */
export type Caller =
  | { kind: 'developer' }
  | (Agent & { kind: 'agent'; initiative?: string; client?: string; problem?: string });

/** What a refused read named: a workspace, or the ID of an initiative, a task, or a session. */
interface Named {
  kind: 'workspace' | 'id';
  name: string;
}

/**
 * How a read is limited to the agent's workspace: its arguments as they run,
 * or a refusal. A scope that refuses for an argument gives each one it
 * judged as names, for the refusal's record: a second reading of the
 * arguments could take another one for it. It gives them all, never which
 * ones exist, since that is not the session's to learn.
 */
type Scope = (args: string[], who: Agent & { client: string }, db: DB) => string[] | { refuse: string; names?: Named[] };

export interface LaneSpec {
  lane: Lane;
  /** A developer command that only reads: refused to a session all the same, but its refusal is logged and never counts toward an attention item. */
  reads?: true;
  /** For a read: what its first argument names, a workspace, an item (brief:<task>), or the ID of a task, session, or initiative; left out when it names none of these. */
  names?: 'id' | 'workspace' | 'item';
  /**
   * For a read. Left out, which is the default: the command runs with
   * --workspace <the agent's workspace>, and a --workspace naming another is refused,
   * so the command must take --workspace. 'none' opts out for a command that
   * prints no workspace's data. A function scopes the arguments itself.
   */
  scope?: 'none' | Scope;
}

/** A command's lane, or one per subcommand. A key that starts with -- is a flag, which counts wherever it stands. */
type LaneEntry = LaneSpec | { subs: Record<string, LaneSpec>; other: LaneSpec };

const READ: LaneSpec = { lane: 'read' };
const SIGNAL: LaneSpec = { lane: 'signal' };
const DEV: LaneSpec = { lane: 'developer' };
const DEV_READ: LaneSpec = { lane: 'developer', reads: true };

/**
 * Every command's lane, applied by laneGate before dispatch. A command with
 * no entry is refused to every agent, and test/lanes.test.ts fails until it
 * has one. A subcommand with no entry takes the command's `other` lane.
 */
export const LANES: Record<string, LaneEntry> = {
  help: { lane: 'read', scope: 'none' },
  hook: SIGNAL,
  // Claude Code's status line: keeps its figures for the session's own launch, like a hook.
  statusline: SIGNAL,
  'notify-run': DEV,
  submit: SIGNAL,
  // Runs the check in the session's own checkout and records it beside the repository's git data; no database.
  check: SIGNAL,
  ask: SIGNAL,
  done: SIGNAL,
  derive: { subs: { list: READ, accept: DEV, reject: DEV }, other: SIGNAL },
  workspace: { subs: { list: DEV_READ }, other: DEV },
  // initiative list is a view, scoped to the session's workspace like status; the rest is the developer's.
  initiative: { subs: { list: READ }, other: DEV },
  delivery: DEV,
  task: DEV,
  // A workspace's schedules are its own to read; adding and changing them is the developer's.
  schedule: { subs: { list: READ, show: READ }, other: DEV },
  template: { subs: { list: { lane: 'read', scope: 'none' } }, other: DEV },
  pref: { subs: { show: { lane: 'read', scope: prefShowScope } }, other: DEV },
  config: { subs: { show: DEV_READ }, other: DEV },
  plan: { subs: { show: { ...DEV_READ, names: 'id' } }, other: DEV },
  start: DEV,
  retry: DEV,
  resources: { lane: 'read', scope: ownViewScope },
  // The test queue is every workspace's runs: a session sees its own workspace's, and the rest as counts. Moving a run first is the developer's, or a tests delegate's.
  tests: { subs: { first: DEV }, other: READ },
  cleanup: DEV,
  // Listing the logs due is a view, scoped to the session's workspace; deleting them is the developer's.
  gc: { subs: { '--dry-run': { lane: 'read', scope: gcScope } }, other: DEV },
  launch: DEV,
  // Asks GitHub for a run of a PR's CI: the developer's, or a converged delegate's.
  ci: DEV,
  assign: DEV,
  release: DEV,
  answer: DEV,
  answered: DEV,
  verdict: DEV,
  cap: DEV,
  ack: DEV,
  close: DEV,
  reopen: DEV,
  // park show prints a task's handoff notes: its own workspace's only. park and resume are the developer's, or a park delegate's.
  park: { subs: { show: { lane: 'read', scope: parkShowScope, names: 'id' } }, other: DEV },
  resume: DEV,
  'handoff-note': SIGNAL,
  handoff: { subs: { show: DEV_READ, list: { ...DEV_READ, names: 'id' } }, other: DEV },
  signal: DEV,
  status: { lane: 'read', scope: statusScope, names: 'id' },
  agents: READ,
  usage: READ,
  console: DEV,
  attention: READ,
  probe: DEV,
  log: { ...DEV_READ, names: 'id' },
  report: { subs: { show: { ...DEV_READ, names: 'id' } }, other: DEV },
  relay: { subs: { show: { ...DEV_READ, names: 'id' } }, other: DEV },
  // A message to another task's session: send is a session's signal, list reads its own workspace's; deliver and decline are the developer's.
  message: { subs: { send: SIGNAL, list: READ }, other: DEV },
  // The old names of relay show and relay done; the review commands it also held are gone.
  shadow: DEV,
  // A docs task's readers and the developer's read of it are the developer's; show reads one task.
  docs: { subs: { show: { lane: 'read', scope: ownTaskScope, names: 'id' } }, other: DEV },
  // delegate handoff is a delegate's own, as is the rest of its record: instruction and worknote. delegateSelf lets an agent
  // that holds a delegation run them for itself in its workspace; any other session is refused, the lists included.
  delegate: { subs: { list: DEV_READ }, other: DEV },
  instruction: { subs: { list: DEV_READ }, other: DEV },
  worknote: { subs: { list: DEV_READ }, other: DEV },
  // The delegated items, as attention --delegated lists them; taking one back is the developer's.
  delegated: { subs: { take: DEV }, other: READ },
  note: DEV,
  say: DEV,
  typing: DEV,
  tick: DEV,
  watch: DEV,
  // pr --task T --url U records the author's own task's PR, like submit; seen, retry, restore, and keep are the developer's.
  pr: { subs: { seen: DEV, retry: DEV, restore: DEV, keep: DEV }, other: SIGNAL },
  // Changes nothing and opens the database read-only, so a sandboxed author can run it; laneGate's
  // scoped reads open the database to write, so it checks itself that --task is the session's own.
  'private-check': { lane: 'read', scope: 'none' },
  'private-name': DEV,
  price: DEV,
  // Reads a repository's docs/journal/, never Callboard's database, so it shows no workspace's data.
  journal: { lane: 'read', scope: 'none' },
  // An agent reads its own workspace's ideas and proposes one from its own task; the rest is the developer's.
  idea: { subs: { list: READ, show: { lane: 'read', scope: ownIdeaScope }, propose: SIGNAL }, other: DEV },
  // Every workspace's lane: what it binds is the developer's to see, and to try.
  lanes: { subs: { show: { ...DEV_READ, names: 'workspace' } }, other: DEV },
  // The advisor's status and memory are its workspace's to read; ask and propose are the advisor's signals, answer the author's;
  // remember, forget, and decline are the memory-maker's. advisor item prints what the developer reads, for the advisor answering
  // about it: its own workspace's only. reply and checked are the advisor's answers to the developer; consult, consults, and check are the developer's.
  advisor: {
    subs: {
      status: READ, memory: READ, item: { lane: 'read', scope: itemScope, names: 'item' }, ask: SIGNAL, answer: SIGNAL, propose: SIGNAL,
      remember: SIGNAL, forget: SIGNAL, decline: SIGNAL, reply: SIGNAL, checked: SIGNAL, settle: SIGNAL,
      briefings: DEV_READ, consults: { ...DEV_READ, names: 'item' },
    },
    other: DEV,
  },
  // A briefing is the developer's to read and to ask for; only the advisor submits one, and its note for the docs.
  // A stack's overview is the developer's to read, ask for, and call off; the advisor that has it hands it in, or keeps it.
  stack: { subs: { submit: SIGNAL, same: SIGNAL, show: { ...DEV_READ, names: 'id' } }, other: DEV },
  briefing: { subs: { submit: SIGNAL, docs: SIGNAL, show: { ...DEV_READ, names: 'id' } }, other: DEV },
  // The daily digest is the developer's: it spans a workspace's tasks, and its reads and answers are the developer's own.
  digest: { subs: { show: DEV_READ, list: DEV_READ }, other: DEV },
  // The writer's status and memory are its workspace's to read; task, close, remember, and forget are its signals.
  // Asking it for docs, what it tracks, and restarting or retrying it are the developer's.
  writer: { subs: { status: READ, memory: READ, task: SIGNAL, close: SIGNAL, remember: SIGNAL, forget: SIGNAL }, other: DEV },
};

/** Commands that open no database, so they run in a namespaced lane besides the signals. */
const NO_DATABASE = ['help', 'journal'];

/** The signals that name a task, which must be the session's own. */
const TASK_SIGNALS = ['submit', 'check', 'ask', 'done', 'derive', 'pr', 'handoff-note'];

/**
 * The PR Callboard recorded for each journal entry a task's branch changes,
 * by the entry's file name, for the repository's tasks. Read-only, and empty
 * when there is no database to read.
 */
function recordedPrs(repo: string): Map<string, number> {
  const found = new Map<string, number>();
  const mine = commonDir(repo);
  if (!mine || !existsSync(dbPath())) return found;
  let rdb: DB;
  try {
    rdb = openDbReadOnly(dbPath());
  } catch {
    return found;
  }
  try {
    const rows = all<TaskRow & { number: number; head_oid: string | null }>(rdb,
      'SELECT t.*, p.number, p.head_oid FROM prs p JOIN tasks t ON t.id = p.task_id ORDER BY p.recorded_at');
    for (const x of rows) {
      if (commonDir(x.repo) !== mine) continue;
      // The branch as it is; once it is gone (merged and deleted), the PR's head as last polled.
      const entries = branchEntries(x.repo, measuredFrom(rdb, x, x.branch), x.branch);
      for (const f of entries.length || !x.head_oid ? entries : branchEntries(x.repo, measuredFrom(rdb, x, x.head_oid), x.head_oid)) found.set(f, x.number);
    }
  } catch {
    /* an older database without these tables: nothing recorded */
  } finally {
    rdb.close();
  }
  return found;
}

/** pr's developer subcommands; anything else is the agent signal pr --task T --url U. */
const PR_SUBS = ['seen', 'retry', 'ready', 'restore', 'keep'];

/** The command name LANES knows it by: help has three spellings. */
function laneCommand(cmd: string | undefined): string {
  return !cmd || cmd === '--help' || cmd === '-h' ? 'help' : cmd;
}

/** A command's lane, and how many leading words (command, subcommand) name it. */
export function laneOf(argv: string[]): { spec: LaneSpec; words: number } | undefined {
  const e = LANES[laneCommand(argv[0])];
  if (!e) return undefined;
  if (!('subs' in e)) return { spec: e, words: 1 };
  const sub = argv[1];
  if (sub !== undefined && Object.hasOwn(e.subs, sub)) return { spec: e.subs[sub]!, words: 2 };
  const end = argv.indexOf('--');
  const flag = argv.slice(1, end < 0 ? undefined : end).find((t) => t.startsWith('--') && Object.hasOwn(e.subs, t));
  return { spec: flag ? e.subs[flag]! : e.other, words: 1 };
}

/** The commands that act when run with nothing after them; any other alone prints its usage, or what it shows. */
const ACTS_ALONE = new Set(['notify-run', 'console', 'gc', 'tick', 'watch']);

/** Whether a developer command only reads. */
function onlyReads(argv: string[]): boolean {
  return laneOf(argv)?.spec.reads === true || (argv.length === 1 && !ACTS_ALONE.has(argv[0]!));
}

/** The flags of a read that name something. */
const NAMING_FLAGS = { workspace: 'workspace', initiative: 'id', for: 'id', task: 'id' } as const;

/** What an argument names, by what it stands for; an item other than a briefing or a brief names none of these. */
function named(kind: NonNullable<LaneSpec['names']>, arg: string | undefined): Named[] {
  if (!arg) return [];
  if (kind !== 'item') return [{ kind, name: kind === 'workspace' ? calledNow(arg) : arg }];
  const item = parseItem(arg);
  return item?.kind === 'brief' || item?.kind === 'briefing' ? [{ kind: 'id', name: item.id }] : [];
}

/** What a refused read named, by its flags and its first argument. */
function namesIn(argv: string[]): Named[] {
  const found = laneOf(argv);
  if (!found) return [];
  const text = { type: 'string', multiple: true } as const;
  // Every other flag that takes a value, for the command that has it: elsewhere what follows it is an argument.
  const options: NonNullable<ParseArgsConfig['options']> = {
    workspace: text, initiative: text, for: text, task: text, as: text,
    ...(argv[0] === 'log' ? { n: { ...text, short: 'n' } } : {}), ...(argv[0] === 'pref' ? { repo: text } : {}),
  };
  const a = parseArgs({ args: clientNow(argv.slice(found.words)), options, allowPositionals: true, strict: false });
  const flags = Object.entries(NAMING_FLAGS).flatMap(([f, kind]) => [a.values[f] ?? []].flat().flatMap((v) => (typeof v === 'string' ? named(kind, v) : [])));
  return found.spec.names ? [...flags, ...named(found.spec.names, a.positionals[0])] : flags;
}

/** The command as a refusal names it: the command, and its subcommand when the next word is one. */
function commandWords(argv: string[]): string {
  return argv.slice(0, /^[a-z][a-z-]*$/.test(argv[1] ?? '') ? 2 : 1).join(' ');
}

const USAGE_INSTEAD = 'One task: callboard usage --where task=T. One workspace: callboard usage --workspace W. Every flag: callboard help';

/** Every value given for --name, as --name V or --name=V, up to a bare --. */
function flagValues(tokens: string[], name: string): string[] {
  const out: string[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i]!;
    if (t === '--') break;
    if (t === `--${name}`) {
      if (i + 1 < tokens.length) out.push(tokens[++i]!);
    } else if (t.startsWith(`--${name}=`)) out.push(t.slice(name.length + 3));
  }
  return out;
}

/** Every workspace given with --workspace, or the old --client, by the name it has now. */
const workspacesNamed = (tokens: string[]) => flagValues(clientNow(tokens), 'workspace').map(calledNow);

/**
 * Who runs this command. The developer when CALLBOARD_PARTICIPANT is unset;
 * otherwise the participant and its task, and, given the database, its
 * initiative and workspace. A participant Callboard does not know, or one whose
 * task is closed, comes back with a problem: it may send signals, which
 * ingest judges, and nothing else.
 */
export function resolveCaller(db?: DB): Caller {
  const participant = process.env['CALLBOARD_PARTICIPANT'];
  if (!participant) return { kind: 'developer' };
  // Participant IDs are <task>.<role>, so the task is known without the database.
  const task = process.env['CALLBOARD_TASK'] || participant.replace(/\.[^.]*$/, '');
  const who = { kind: 'agent' as const, participant, task, launch: process.env['CALLBOARD_LAUNCH'] || null };
  if (!db) return who;
  const row = one<{ task_id: string; closed_at: string | null; initiative_id: string; client: string }>(db,
    `SELECT p.task_id, t.closed_at, t.initiative_id, i.client FROM participants p JOIN tasks t ON t.id = p.task_id
     JOIN initiatives i ON i.id = t.initiative_id WHERE p.id = ?`, participant);
  if (!row) {
    return { ...who, problem: `this session is participant ${participant}, which Callboard does not know, so it can read nothing from Callboard. Raise it with: callboard ask --task ${task} "<what you need>"` };
  }
  if (row.closed_at) {
    return { ...who, task: row.task_id, problem: `this session's task ${row.task_id} is closed, so it can read nothing from Callboard. Stop here: the developer reopens the task if there is more to do` };
  }
  return { ...who, task: row.task_id, initiative: row.initiative_id, client: row.client };
}

const GC_OPTIONS = { 'dry-run': { type: 'boolean' }, workspace: { type: 'string' }, as: { type: 'string', multiple: true } } as const;
const STATUS_OPTIONS = { all: { type: 'boolean' }, workspace: { type: 'string' } } as const;

/** The default scope: the agent's own workspace, and never another's. */
const workspaceScope: Scope = (args, who) => {
  const named = workspacesNamed(args);
  if (named.some((c) => c !== who.client)) {
    return { refuse: `you can read only your own workspace's work (workspace ${who.client}); leave out --workspace, or pass --workspace ${who.client}` };
  }
  return named.length ? args : ['--workspace', who.client, ...args];
};

/** status: the agent's workspace, and a task only when it is that workspace's; another's is refused just as one that does not exist. */
function statusScope(args: string[], who: Agent & { client: string }, db: DB): ReturnType<Scope> {
  const scoped = workspaceScope(args, who, db);
  if ('refuse' in scoped) return scoped;
  const tasks = parseArgs({ args: clientNow(args), options: STATUS_OPTIONS, allowPositionals: true, strict: false }).positionals;
  if (tasks.some((t) => taskScope(db, t)?.client !== who.client)) {
    return { refuse: `you can read only your own workspace's tasks; for your own, run: callboard status ${who.task}`, names: tasks.flatMap((t) => named('id', t)) };
  }
  return scoped;
}

/** gc --dry-run: the agent's workspace. --as adds nothing for a session, whose name Callboard knows, so it may name only that. */
function gcScope(args: string[], who: Agent & { client: string }, db: DB): ReturnType<Scope> {
  let as: string[] | undefined;
  try {
    as = parseArgs({ args: clientNow(args), options: GC_OPTIONS, allowPositionals: true, strict: true }).values.as;
  } catch {
    // Arguments that do not parse: gc reads them the same way, and says what is wrong.
    return workspaceScope(args, who, db);
  }
  if (!as) return workspaceScope(args, who, db);
  if (as.length > 1) return { refuse: '--as names one agent' };
  const me = q.participant(db, who.participant)?.agent_name;
  if (as[0] !== me) return { refuse: `this session acts only as ${me}, its own agent name` };
  return workspaceScope(withoutAs(args).rest, who, db);
}

/** pref show: the agent's workspace, initiative, or task; never another workspace's, and no repository layer. */
function prefShowScope(args: string[], who: Agent & { client: string }, db: DB): ReturnType<Scope> {
  const mine = { refuse: `you can read only your own workspace's preferences; for those in effect for your task, run: callboard pref show --for ${who.task}` };
  if (flagValues(args, 'repo').length) return mine;
  if (workspacesNamed(args).some((c) => c !== who.client)) return mine;
  // Another workspace's task or initiative is refused just as one that does not exist.
  for (const t of flagValues(args, 'for')) {
    if (one<{ client: string }>(db, 'SELECT i.client FROM tasks t JOIN initiatives i ON i.id = t.initiative_id WHERE t.id = ?', t)?.client !== who.client) return mine;
  }
  for (const i of flagValues(args, 'initiative')) {
    if (q.initiative(db, i)?.client !== who.client) return mine;
  }
  const named = ['workspace', 'for', 'initiative'].some((f) => flagValues(clientNow(args), f).length);
  return named ? args : ['--workspace', who.client, ...args];
}

/**
 * docs show <task>: only a task of the agent's own workspace. Another workspace's
 * task is refused just as one that does not exist, so the refusal says
 * nothing about it, its tracked repositories included.
 */
function ownTaskScope(args: string[], who: Agent & { client: string }, db: DB): ReturnType<Scope> {
  const task = args.find((a) => !a.startsWith('-'));
  const client = task ? one<{ client: string }>(db, 'SELECT i.client FROM tasks t JOIN initiatives i ON i.id = t.initiative_id WHERE t.id = ?', task)?.client : undefined;
  if (client !== who.client) return { refuse: `you can read only your own workspace's tasks; for your own, run: callboard docs show ${who.task}`, names: named('id', task) };
  return args;
}

/** park show <task>: only a task of the agent's own workspace. */
function parkShowScope(args: string[], who: Agent & { client: string }, db: DB): ReturnType<Scope> {
  const task = args.find((a) => !a.startsWith('-'));
  const client = task ? one<{ client: string }>(db, 'SELECT i.client FROM tasks t JOIN initiatives i ON i.id = t.initiative_id WHERE t.id = ?', task)?.client : undefined;
  if (client !== who.client) return { refuse: `you can read only your own workspace's tasks; for your own, run: callboard park show ${who.task}`, names: named('id', task) };
  return args;
}

/** idea show I<n>: only an idea of the agent's own workspace; another workspace's is refused as one that does not exist. */
function ownIdeaScope(args: string[], who: Agent & { client: string }): ReturnType<Scope> {
  if (workspacesNamed(args).some((c) => c !== who.client)) return { refuse: `you can read only your own workspace's ideas (workspace ${who.client}); leave out --workspace` };
  return [...args, '--workspace', who.client];
}

/** advisor item <kind:id>: only an item of the agent's own workspace; another workspace's is refused as one that does not exist. */
function itemScope(args: string[], who: Agent & { client: string }, db: DB): ReturnType<Scope> {
  const ref = args.find((a) => !a.startsWith('-')) ?? '';
  let client: string | null = null;
  try {
    client = itemOf(db, ref).client;
  } catch {
    client = null;
  }
  // Not echoed: what the agent named may be another workspace's identifier.
  if (client !== who.client) return { refuse: `you can read only your own workspace's items (workspace ${who.client}): name one of its briefings, briefs, reports, PR bodies, overviews, or ideas`, names: named('item', ref) };
  return args;
}

/** resources: no flag added, because its own scoping (viewOf in src/gate.ts) shows an agent its workspace in detail and refuses another's --workspace. */
function ownViewScope(args: string[]): string[] {
  return args;
}

/**
 * Refuses the command, telling the agent what to do instead, and records the
 * refusal in the spool, which a sandboxed agent can write: the next pass logs
 * it, and repeated refusals from one session raise an attention item. A
 * command that only reads goes as a read whoever it belongs to, with the
 * names it gave, and those its scope judged: only one that names another
 * workspace's work counts.
 */
function refuseAgent(who: Agent, argv: string[], lane: Lane, reason: string, judged: Named[] = []): never {
  const read = lane === 'read' || (lane === 'developer' && onlyReads(argv));
  try {
    writeSpool('refused', {
      participant: who.participant, task: who.task, launch: who.launch, lane: read ? 'read' : lane,
      // The command words only, never the text an agent passed with them; of a read, also what it named.
      command: commandWords(argv).slice(0, 80), reason, ...(read ? { names: [...namesIn(argv), ...judged] } : {}),
    });
  } catch {
    /* The refusal stands even when it cannot be recorded. */
  }
  die(reason);
}

/**
 * The lane check, applied before dispatch: returns the arguments the command
 * runs with. The developer's commands run unchanged. An agent's read is
 * limited to its workspace, its signal must name its own task, and a developer
 * action is refused.
 */
export function laneGate(argv: string[]): string[] {
  const caller = resolveCaller();
  const inLane = process.env[LANE_ENV];
  if (caller.kind === 'developer' && inLane === undefined) return delegateGate(argv);
  const found = laneOf(argv);
  // A command with no lane is unknown, or new and not yet classed: it never runs for an agent.
  if (!found) die(`unknown command "${argv[0]}"; run callboard help`);
  const { spec, words } = found;
  const shown = commandWords(argv);
  if (inLane !== undefined) {
    // In a namespaced lane the database is absent: only signals, which go through the workspace's spool, and commands that need no database run.
    if (spec.lane !== 'signal' && !NO_DATABASE.includes(laneCommand(argv[0]))) {
      const task = caller.kind === 'agent' ? caller.task : '<task>';
      if (spec.lane === 'developer') {
        const plain = `${shown}: this is the developer's action; raise it with callboard ask --task ${task} "<what you need and why>" instead${insteadHint(argv, task)}`;
        if (caller.kind === 'agent') refuseAgent(caller, argv, 'developer', plain);
        die(plain);
      }
      die(argv[0] === 'private-check'
        ? `private-check: this session runs in workspace ${inLane}'s lane, which cannot reach Callboard's database, where the private names are. Before a push, ask the developer to run it: callboard ask --task ${task} "<what you are about to push>"`
        : `${shown}: Callboard's views are not available in this session: it runs in workspace ${inLane}'s lane, which cannot reach Callboard's database. Your prompts carry what you need; callboard submit, ask, done, and derive work as usual`);
    }
    if (caller.kind === 'developer') return argv;
  }
  if (caller.kind === 'developer') return delegateGate(argv);
  if (spec.lane === 'developer') return agentDelegateGate(caller, argv, shown);
  if (spec.lane === 'signal') {
    if (argv[0] === 'hook') {
      // A hook reports the session it runs in, and never fails the harness.
      if (caller.launch && flagValues(argv, 'launch').some((l) => l !== caller.launch)) {
        try {
          writeSpool('refused', { participant: caller.participant, task: caller.task, launch: caller.launch, lane: 'signal', command: 'hook', reason: 'a hook event for another launch' });
        } catch {
          /* never fail the harness */
        }
        process.exit(0);
      }
      return argv;
    }
    // Another launch's figures are not kept; the profile's own status line still shows.
    if (argv[0] === 'statusline' && caller.launch && flagValues(argv, 'launch').some((l) => l !== caller.launch)) return ['statusline'];
    const taskSignal = TASK_SIGNALS.includes(argv[0]!) || (argv[0] === 'idea' && argv[1] === 'propose') || (argv[0] === 'advisor' && (argv[1] === 'answer' || argv[1] === 'settle')) || (argv[0] === 'message' && argv[1] === 'send');
    // The writer asks the developer on its own task; the rest of its work goes to the docs tasks it starts.
    if (taskSignal && caller.participant.endsWith('.writer') && argv[0] !== 'ask') {
      refuseAgent(caller, argv, 'signal', `${commandWords(argv)}: the writer sends no task signal but callboard ask. A change to the docs goes to a docs task: callboard writer task W<n> ...; ` +
        'work for later goes in a docs task\'s brief, or ask the developer');
    }
    // The advisor's own task is only where its session lives: what it cannot settle goes in the briefing.
    if (taskSignal && caller.participant.endsWith('.advisor')) {
      refuseAgent(caller, argv, 'signal', `${commandWords(argv)}: the advisor sends no task signals. What you cannot settle goes in the briefing's section for it; questions for the author go through callboard advisor ask`);
    }
    if (taskSignal && flagValues(argv, 'task').some((t) => t !== caller.task)) {
      refuseAgent(caller, argv, 'signal', `${argv[0]}: a session sends signals only for its own task, ${caller.task}; run it again with --task ${caller.task}. Work on another task is the developer's to arrange: raise it with callboard ask --task ${caller.task} "<what you need>"`);
    }
    return argv;
  }
  if (spec.scope === 'none') return argv;
  const db = openOwn();
  const who = resolveCaller(db);
  if (who.kind !== 'agent') return argv;
  if (who.problem || !who.client) refuseAgent(who, argv, 'read', `${shown}: ${who.problem}`);
  const scoped = (spec.scope ?? workspaceScope)(argv.slice(words), { ...who, client: who.client }, db);
  if ('refuse' in scoped) refuseAgent(who, argv, 'read', `${shown}: ${scoped.refuse}`, scoped.names);
  return [...argv.slice(0, words), ...scoped];
}

// ---------------------------------------------------------------- delegation
//
// A developer action taken under a delegation names its agent: with --as,
// or, from a session Callboard launched, by that session's agent name. It
// runs only when a delegation of that agent's covers it, and is logged as
// "by <agent> under delegation". This records who acted; it is not
// authentication (see "Delegations" in docs/design-m1.md).

/** The delegate taking this command's action, once the gate has allowed it; null for the developer. */
let acting: Acting | null = null;

/** Who asks for a launch this command makes: the delegate acting, or the developer. */
function requester(): Requester {
  return acting ? { by: 'delegate', agent: acting.agent } : { by: 'developer' };
}

/** The arguments without --as, and the names it gave. */
function withoutAs(argv: string[]): { rest: string[]; as: string[] } {
  const rest: string[] = [];
  const as: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const t = argv[i]!;
    if (t === '--') {
      rest.push(...argv.slice(i));
      break;
    }
    if (t === '--as') {
      if (i + 1 < argv.length) as.push(argv[++i]!);
      continue;
    }
    if (t.startsWith('--as=')) {
      as.push(t.slice(5));
      continue;
    }
    rest.push(t);
  }
  return { rest, as };
}

/** Commands only a delegate runs, by their words: the developer has nothing to name with them. */
const DELEGATE_ONLY: Record<string, string> = {
  note: 'note is how a delegate reports on work you delegated to it',
  say: 'say is how a delegate reports on work you delegated to it',
  typing: 'typing is how a delegate reports on work you delegated to it',
  'worknote add': 'worknote add is how a delegate keeps its working notes',
  'worknote change': 'worknote change is how a delegate keeps its working notes',
  'worknote done': 'worknote done is how a delegate keeps its working notes',
  'instruction use': "a use is the delegate's to record",
};

/** The DELEGATE_ONLY entry the arguments name, if any. */
function delegateOnly(argv: string[]): string | null {
  return DELEGATE_ONLY[`${argv[0]} ${argv[1]}`] ?? DELEGATE_ONLY[argv[0]!] ?? null;
}

/**
 * The commands of a delegate's own record (src/standing.ts): its standing
 * instructions, working notes, and handoff. No delegation kind covers them;
 * delegateSelf lets an agent run them for itself, in a workspace where it
 * holds a delegation.
 */
function isSelfCommand(argv: string[]): boolean {
  return argv[0] === 'instruction' || argv[0] === 'worknote' || (argv[0] === 'delegate' && argv[1] === 'handoff');
}

/** The delegate running a command of its own record, once the gate has allowed it; null for the developer. */
let self: Self | null = null;

/**
 * Whether agent may run a command of its own record, and in which workspace:
 * the one named with --workspace, or the only one where it holds a
 * delegation. A launched session passes its own workspace, and reaches no other.
 */
function delegateSelf(db: DB, argv: string[], agent: string, client?: string): Self | { refuse: string } {
  const words = commandWords(argv);
  const named = workspacesNamed(argv);
  if (named.length > 1) return { refuse: `${words}: name one workspace` };
  if (client !== undefined) {
    if (named.length && named[0] !== client) return { refuse: `${words}: this session works in workspace ${client}, and reaches no other; leave out --workspace` };
    return { agent, client };
  }
  const r = delegateWorkspace(db, agent, named[0]);
  return 'refuse' in r ? { refuse: `${words}: ${r.refuse}` } : { agent, client: r.client };
}

/** From the developer's shell: a developer action with --as runs only under a delegation that covers it. */
function delegateGate(argv: string[]): string[] {
  const found = laneOf(argv);
  if (!found || found.spec.lane !== 'developer') return argv;
  const { rest, as } = withoutAs(argv);
  if (!as.length) {
    const only = delegateOnly(argv);
    if (only) die(`${only}: run it with --as <agent>`);
    return argv;
  }
  if (as.length > 1 || !as[0]) die('--as names one agent');
  const db = openOwn();
  if (isSelfCommand(rest)) {
    const s = delegateSelf(db, rest, as[0]);
    if ('refuse' in s) die(s.refuse);
    self = s;
    return rest;
  }
  const r = checkDelegated(ctx(db), rest, as[0]);
  if ('refuse' in r) die(r.refuse);
  acting = r;
  return rest;
}

/** What the agent can run in place of a developer command: for say, tried with news for another session, a message; for pref, the preferences that hold for its task. */
function insteadHint(argv: string[], task: string): string {
  if (argv[0] === 'pref') return `. What is in effect for your task: callboard pref show --for ${task}`;
  return argv[0] === 'say'
    ? `. To pass a message to another task's session, ask the developer to relay it: callboard message send --task ${task} --to <task>.<role> "<text>"`
    : '';
}

/**
 * From a session Callboard launched: a developer action runs only when the
 * session's agent name holds a delegation covering it, within the session's
 * own workspace. --as, if given, must be that name.
 */
function agentDelegateGate(caller: Agent, argv: string[], shown: string): string[] {
  const plain = `${shown}: this is the developer's action; raise it with callboard ask --task ${caller.task} "<what you need and why>" instead${insteadHint(argv, caller.task)}`;
  const db = openOwn();
  const who = resolveCaller(db);
  const part = q.participant(db, caller.participant);
  // A session Callboard does not know, or whose task is closed, holds no delegation: the plain refusal, as before delegations.
  if (who.kind !== 'agent' || who.problem || !who.client || !part) refuseAgent(caller, argv, 'developer', plain);
  // The writer holds no delegation: each docs task's PR body, verdicts, docs helped, merging, plan, and start stay the developer's.
  if (part.role === 'writer') {
    refuseAgent(caller, argv, 'developer', `${shown}: this is the developer's, and the writer holds no delegation. A docs task you start with callboard writer task is planned and started for you; ` +
      `anything else you need from the developer: callboard ask --task ${caller.task} "<what you need and why>"`);
  }
  const { rest, as } = withoutAs(argv);
  if (as.some((a) => a !== part.agent_name)) {
    refuseAgent(caller, argv, 'developer', `${shown}: this session acts only as ${part.agent_name}, its own agent name`);
  }
  if (!one(db, 'SELECT 1 FROM delegations WHERE agent = ? AND client = ?', part.agent_name, who.client)) refuseAgent(caller, argv, 'developer', plain);
  if (isSelfCommand(rest)) {
    const s = delegateSelf(db, rest, part.agent_name, who.client);
    if ('refuse' in s) refuseAgent(caller, argv, 'developer', s.refuse);
    self = s;
    return rest;
  }
  const r = checkDelegated(ctx(db), rest, part.agent_name, who.client);
  if ('refuse' in r) refuseAgent(caller, argv, 'developer', `${r.refuse}. Anything else: raise it with callboard ask --task ${caller.task} "<what you need and why>"${insteadHint(argv, caller.task)}`);
  acting = r;
  return rest;
}

// ---------------------------------------------------------------- a delegate's own record
//
// Standing instructions, working notes, and the handoff (src/standing.ts).
// The developer runs these for any delegate; a delegate, for itself, once
// delegateSelf has set self.

const BECAUSE = "--because is required: quote the developer's words that gave you this instruction";

/** Today, as the developer's calendar reads it: YYYY-MM-DD. */
function today(): string {
  const d = new Date(nowMs());
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** An instruction's end from --until or --tasks: an expiry ahead, or tasks of its workspace. */
/** An instruction's end from --until or --tasks; `empty` says what to do instead of a --tasks list that names no task. */
function endOf(db: DB, client: string, until: string | undefined, tasks: string | undefined, empty: string): { endsAt: string | null; tasks: string[] } {
  if (until !== undefined && tasks !== undefined) die('give --until or --tasks, not both');
  if (until !== undefined) {
    const at = parseUntil(until, nowMs());
    if (!at) die(UNTIL_USAGE);
    return { endsAt: at, tasks: [] };
  }
  const ids = (tasks ?? '').split(',').map((x) => x.trim()).filter(Boolean);
  // An explicit list with no ID (", ", or an empty shell expansion) would take the limit away: refused, never read as no limit.
  if (tasks !== undefined && !ids.length) die(`--tasks names no task; ${empty}`);
  for (const id of ids) if (!taskIn(db, client, id)) die(`no task ${id} in workspace ${client}`);
  return { endsAt: null, tasks: [...new Set(ids)] };
}

/** The instruction a ref names: for a delegate, one of its own in its workspace; for the developer, one of the workspace they named, if any. */
function ownStanding(db: DB, ref: string | undefined, usage: string, workspace?: string) {
  const id = ref === undefined ? null : parseRef(ref, 'G');
  if (id === null) die(`usage: ${usage}`);
  const s = standingOf(db, id);
  if (self) {
    if (!s || s.client !== self.client) die(`no instruction G${id} of ${self.agent}'s in workspace ${self.client}`);
    if (s.agent !== self.agent) die(`G${id} is ${s.agent}'s instruction, not ${self.agent}'s`);
  } else if (!s) die(`no instruction G${id}`);
  else if (workspace !== undefined && s.client !== workspace) die(`G${id} is an instruction of workspace ${s.client}, not ${workspace}; nothing changed`);
  return s;
}

function instructionCmd(db: DB, rest: string[], say: (s: string) => void): void {
  const [sub, ...more] = rest;
  const mine = self;
  const by = mine?.agent ?? 'developer';
  if (sub === 'list') {
    const a = args(more, { workspace: { type: 'string' }, agent: { type: 'string' }, all: { type: 'boolean' }, log: { type: 'boolean' } });
    if (!mine && a.values.workspace !== undefined && !q.client(db, a.values.workspace)) die(`no workspace ${a.values.workspace}`);
    const clients = mine ? [mine.client] : a.values.workspace !== undefined ? [a.values.workspace] : null;
    say(standingText(db, { clients, agent: a.values.agent, all: a.values.all, log: a.values.log }));
    return;
  }
  if (sub === 'add') {
    const a = args(more, {
      kind: { type: 'string' }, topic: { type: 'string' }, because: { type: 'string' }, on: { type: 'string' }, until: { type: 'string' }, tasks: { type: 'string' },
      agent: { type: 'string' }, workspace: { type: 'string' },
    });
    const usage = 'instruction add --kind grant|rule|preference|setup --topic "<a line>" "<text>" [--because "<the developer\'s words>"] [--on YYYY-MM-DD] [--until <time> | --tasks a,b]';
    const kind = a.values.kind;
    if (kind === undefined || !isStandingKind(kind)) die(`--kind is grant, rule, preference, or setup${kind === undefined ? '' : `, not "${kind}"`}. ${usage}`);
    let client: string;
    let agent: string;
    if (mine) {
      if (a.values.agent !== undefined && a.values.agent !== mine.agent) die(`--agent: a delegate records instructions only for itself, ${mine.agent}`);
      if (a.values.because === undefined) die(BECAUSE);
      ({ agent, client } = mine);
    } else {
      if (a.values.agent === undefined) die('instruction add needs --agent <delegate>: the delegate the instruction is for');
      agent = a.values.agent;
      const r = delegateWorkspace(db, agent, a.values.workspace);
      if ('refuse' in r) die(r.refuse);
      client = r.client;
    }
    const on = a.values.on ?? today();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(on)) die('--on takes the day the developer said it: YYYY-MM-DD');
    const topic = (a.values.topic ?? '').trim();
    const text = a.positionals.join(' ').trim();
    const source = (a.values.because ?? 'set by the developer').trim();
    const problem = standingProblem({ topic: a.values.topic ?? '', text, source });
    if (problem) die(`instruction add: ${problem}. ${usage}`);
    const end = endOf(db, client, a.values.until, a.values.tasks, 'name one or more (--tasks demo.1,demo.2), or leave --tasks out');
    const s = addStanding(db, client, agent, { kind, topic, text, source, sourceOn: on, endsAt: end.endsAt, tasks: end.tasks }, by);
    say(`G${s.id} recorded for ${agent} in workspace ${client}: [${s.kind}] ${s.topic}. Each change is logged; ${mine ? 'the developer sees it and can end it' : `${agent} reads it in its handoff`}: callboard instruction list --agent ${agent}`);
    return;
  }
  if (sub === 'change') {
    const a = args(more, {
      kind: { type: 'string' }, topic: { type: 'string' }, text: { type: 'string' }, because: { type: 'string' }, on: { type: 'string' },
      until: { type: 'string' }, tasks: { type: 'string' }, 'no-end': { type: 'boolean' }, workspace: { type: 'string' },
    });
    if (!mine) knownWorkspace(db, a.values.workspace);
    const s = ownStanding(db, a.positionals[0], 'instruction change G<n> [--kind K] [--topic T] [--text "<text>"] [--until <time> | --tasks a,b | --no-end] [--because "<the developer\'s words>"]', a.values.workspace);
    if (mine && a.values.because === undefined) die(BECAUSE);
    if (s.ended_at) die(`G${s.id} has ended; add a new instruction instead`);
    const kind = a.values.kind;
    if (kind !== undefined && !isStandingKind(kind)) die(`--kind is grant, rule, preference, or setup, not "${kind}"`);
    const because = (a.values.because ?? 'changed by the developer').trim();
    const problem = standingProblem({ topic: a.values.topic, text: a.values.text, source: a.values.because === undefined ? undefined : because });
    if (problem) die(`instruction change: ${problem}`);
    if (a.values.on !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(a.values.on)) die('--on takes the day the developer said it: YYYY-MM-DD');
    const ending = a.values.until !== undefined || a.values.tasks !== undefined || !!a.values['no-end'];
    if (a.values['no-end'] && (a.values.until !== undefined || a.values.tasks !== undefined)) die('--no-end takes the end away: leave out --until and --tasks');
    const end = ending ? endOf(db, s.client, a.values.until, a.values.tasks, 'to end its limit to tasks, use --no-end') : { endsAt: null, tasks: [] };
    const changed = changeStanding(db, s, {
      kind, topic: a.values.topic?.trim(), text: a.values.text?.trim(), sourceOn: a.values.on ?? today(), end: ending, endsAt: end.endsAt, tasks: end.tasks,
    }, by, because, a.values.because !== undefined);
    say(changed.length ? `G${s.id} changed: ${changed.join(', ')}` : `G${s.id}: nothing changed`);
    return;
  }
  if (sub === 'end') {
    const a = args(more, { because: { type: 'string' }, workspace: { type: 'string' } });
    if (!mine) knownWorkspace(db, a.values.workspace);
    const s = ownStanding(db, a.positionals[0], 'instruction end G<n> [--because "<why>"]', a.values.workspace);
    if (mine && a.values.because === undefined) die(BECAUSE);
    // A blank quote is refused as add and change refuse it, before anything ends or is logged.
    const problem = a.values.because === undefined ? null : standingProblem({ source: a.values.because });
    if (problem) die(`instruction end: ${problem}`);
    if (s.ended_at) die(`G${s.id} has already ended`);
    endStanding(db, s, by, (a.values.because ?? 'ended by the developer').trim());
    say(`G${s.id} ended${mine ? '' : `; ${s.agent}'s next handoff says to stop following it`}`);
    return;
  }
  if (sub === 'use') {
    // delegateGate refused it without --as: a use is the delegate's.
    const a = args(more, { task: { type: 'string' }, note: { type: 'string' }, workspace: { type: 'string' } });
    const s = ownStanding(db, a.positionals[0], 'instruction use G<n> [--task T] [--note "<what you did>"]');
    const state = stateOf(db, s);
    if (state !== 'in force') die(`G${s.id} is not in force (${state}); nothing recorded`);
    const task = a.values.task;
    if (task !== undefined && !taskIn(db, s.client, task)) die(`no task ${task} in workspace ${s.client}`);
    const only = tasksOf(s);
    if (only.length && task === undefined) die(`G${s.id} is for ${only.join(', ')} only: name the task with --task`);
    if (only.length && !only.includes(task!)) die(`G${s.id} is for ${only.join(', ')} only`);
    const note = a.values.note?.trim() || null;
    if (note && note.length > LIMITS.use) die(`the note is ${note.length} characters; the limit is ${LIMITS.use}`);
    const n = useStanding(db, s, mine!.agent, task ?? null, note);
    say(`G${s.id} used${task ? ` on ${task}` : ''} (${n} use${n === 1 ? '' : 's'})`);
    return;
  }
  die('usage: instruction add|change|end|use|list ... (callboard help instruction)');
}

function worknoteCmd(db: DB, rest: string[], say: (s: string) => void): void {
  const [sub, ...more] = rest;
  const mine = self;
  if (sub === 'list') {
    const a = args(more, { workspace: { type: 'string' }, agent: { type: 'string' }, all: { type: 'boolean' } });
    if (mine) {
      if (a.values.agent !== undefined && a.values.agent !== mine.agent) die(`worknote list: a delegate reads its own notes; the developer reads ${a.values.agent}'s`);
      say(worknoteText(db, { clients: [mine.client], agent: mine.agent, all: a.values.all }));
      return;
    }
    if (a.values.workspace !== undefined && !q.client(db, a.values.workspace)) die(`no workspace ${a.values.workspace}`);
    say(worknoteText(db, { clients: a.values.workspace !== undefined ? [a.values.workspace] : null, agent: a.values.agent, all: a.values.all }));
    return;
  }
  // delegateGate refused the rest without --as: they are the delegate's.
  const me = mine!;
  const own = (ref: string | undefined, usage: string) => {
    const id = ref === undefined ? null : parseRef(ref, 'F');
    if (id === null) die(`usage: ${usage}`);
    const n = worknoteOf(db, id);
    if (!n || n.client !== me.client || n.agent !== me.agent) die(`no working note F${id} of ${me.agent}'s in workspace ${me.client}`);
    return n;
  };
  const checked = (text: string) => {
    if (!text) die('the note is empty');
    if (text.length > LIMITS.worknote) die(`the note is ${text.length} characters; the limit is ${LIMITS.worknote}`);
    return text;
  };
  if (sub === 'add') {
    const a = args(more, { kind: { type: 'string' }, task: { type: 'string' }, workspace: { type: 'string' } });
    const kind = a.values.kind ?? 'note';
    if (!isWorknoteKind(kind)) die(`--kind is waiting, promise, check, or note, not "${kind}"`);
    const task = a.values.task;
    if (task !== undefined && !taskIn(db, me.client, task)) die(`no task ${task} in workspace ${me.client}`);
    const id = addWorknote(db, me, kind, task ?? null, checked(a.positionals.join(' ').trim()));
    say(`F${id} recorded for ${me.agent} in workspace ${me.client}; mark it done with: callboard worknote done F${id} --as ${me.agent}`);
    return;
  }
  if (sub === 'change') {
    const a = args(more, { workspace: { type: 'string' } });
    const n = own(a.positionals[0], 'worknote change F<n> "<text>"');
    changeWorknote(db, n.id, checked(a.positionals.slice(1).join(' ').trim()));
    say(`F${n.id} changed`);
    return;
  }
  if (sub === 'done') {
    const a = args(more, { note: { type: 'string' }, workspace: { type: 'string' } });
    const n = own(a.positionals[0], 'worknote done F<n> [--note "<how it ended>"]');
    if (n.done_at) die(`F${n.id} is done already`);
    doneWorknote(db, n.id, a.values.note?.trim() || null);
    say(`F${n.id} done`);
    return;
  }
  die('usage: worknote add|change|done|list ... (callboard help worknote)');
}

function delegateHandoff(c: Ctx, argv: string[], say: (s: string) => void): void {
  const a = args(argv, { peek: { type: 'boolean' }, workspace: { type: 'string' } });
  const named = a.positionals[0];
  if (self) {
    if (named !== undefined && named !== self.agent) die(`delegate handoff: a delegate reads its own handoff; the developer reads ${named}'s`);
    let text: string;
    try {
      text = delegateHandoffText(c, self.client, self.agent, !a.values.peek);
    } catch (e) {
      die((e as Error).message);
    }
    process.stdout.write(text);
    return;
  }
  if (named === undefined) die('delegate handoff names the delegate: callboard delegate handoff <agent> [--workspace W]');
  const r = delegateWorkspace(c.db, named, a.values.workspace);
  if ('refuse' in r) die(r.refuse);
  // The developer's read: what the delegate would resume from, never recorded as its handoff.
  process.stdout.write(delegateHandoffText(c, r.client, named, false));
  void say;
}

/** A file a question carries, read as it is now: readable, not empty, and within DOC_LIMIT. */
function readAsked(file: string): { path: string; text: string } {
  const path = resolve(file);
  let body: string;
  try {
    body = readFileSync(path, 'utf8');
  } catch (e) {
    die(`cannot read ${file}: ${(e as Error).message}`);
  }
  if (!body.trim()) die(`${file} is empty`);
  if (Buffer.byteLength(body) > DOC_LIMIT) die(`${file} is ${Buffer.byteLength(body)} bytes; the limit is ${DOC_LIMIT}`);
  return { path, text: body };
}

/** What a question rests on, given apart from it so the question stands out: the text, or the file's as it is now; null for none. */
function askedWith(text: string | undefined, file: string | undefined): string | null {
  if (text !== undefined && file !== undefined) die('--context and --context-file say the same thing: give one');
  if (file !== undefined) return readAsked(file).text.trim();
  if (text === undefined) return null;
  if (!text.trim()) die('the context is empty: leave --context out, or say what the question rests on');
  if (Buffer.byteLength(text) > DOC_LIMIT) die(`the context is ${Buffer.byteLength(text)} bytes; the limit is ${DOC_LIMIT}`);
  return text.trim();
}

/**
 * callboard ask --as A without --task: a delegate's question to the
 * developer that names no task, such as a draft brief to add or a choice
 * between designs. From the developer's shell only: a session Callboard
 * launched asks on its own task. Checked here, read now, and recorded by
 * the next pass, like every question.
 */
function askAsDelegateCli(v: { as?: string; kind?: string; file?: string[]; title?: string; workspace?: string }, text: string, context: () => string | null): void {
  if (!v.as) die('ask needs --task, or --as <agent> for a delegate\'s question that names no task');
  if (resolveCaller().kind === 'agent') die('ask needs --task: a session Callboard launched asks on its own task');
  if (v.kind !== undefined) die(`--kind ${v.kind} needs --task: a PR body is a task's`);
  if (v.title !== undefined) die('--title goes with --kind pr-body, which needs --task');
  if (!text) die(`usage: ask --as ${v.as} [--workspace W] [--file <path>]... "<question>" [--context "<what it rests on>" | --context-file <path>]`);
  const db = openOwn();
  const r = delegateWorkspace(db, v.as, v.workspace);
  db.close();
  if ('refuse' in r) die(`ask: ${r.refuse}`);
  const files = v.file ?? [];
  if (files.length > QUESTION_FILES) die(`a question carries at most ${QUESTION_FILES} files`);
  const docs = files.map(readAsked);
  writeSpool('ask', { task: null, workspace: r.client, text, context: context(), as: v.as, files: docs });
  process.stdout.write(`question queued for the developer in workspace ${r.client}. ${docs.length ? `Callboard keeps a copy of ${docs.map((d) => d.path).join(', ')} as ${docs.length === 1 ? 'it is' : 'they are'} now. ` : ''}` +
    `Attention lists it for the developer, who answers it there or in this conversation. Read the answer in: ${handoffCommand(v.as, r.client)}\n`);
}

/** The kinds a --what list names. */
function kindsOf(what: string | undefined, required: boolean): DelegationKind[] | null {
  if (what === undefined) {
    if (required) die(`name what it covers: --what <kind>[,<kind>...]; the kinds are ${DELEGATION_KINDS.join(', ')}`);
    return null;
  }
  const ks = what.split(',').map((k) => k.trim()).filter(Boolean);
  const bad = ks.filter((k) => !isDelegationKind(k));
  if (bad.length || !ks.length) die(`unknown kind ${bad.join(', ') || '(none)'}; the kinds are ${DELEGATION_KINDS.join(', ')}`);
  return [...new Set(ks)] as DelegationKind[];
}

/** The active initiatives the caller may see: all of them for the developer, its own workspace's for a session Callboard launched. */
function visibleInitiatives(db: DB, client?: string): { id: string; name: string; client: string; delivery: number }[] {
  const who = resolveCaller(db);
  const mine = who.kind === 'agent' ? who.client ?? null : null;
  return all<{ id: string; name: string; client: string; delivery: number }>(db, "SELECT id, name, client, delivery FROM initiatives WHERE lifecycle = 'active' ORDER BY created_at, id")
    .filter((i) => (who.kind !== 'agent' || i.client === mine) && (!client || i.client === client));
}

/** Refuses a command that names an initiative there is none of, naming the ones there are. */
function noInitiative(db: DB, id: string): never {
  const ids = visibleInitiatives(db).map((i) => i.id);
  die(ids.length
    ? `no initiative ${id}. The active initiatives: ${ids.join(', ')} (callboard initiative list shows each one's workspace)`
    : `no initiative ${id}, and no initiative is active. Add one first: callboard initiative add <id> --workspace W --name N [--repo PATH]`);
}

/** Reads a brief, or what names it: from the file, or from stdin when the file is -. */
function readBrief(file: string, what = 'the brief'): string {
  try {
    return file === '-' ? stdinText() : readFileSync(file, 'utf8');
  } catch (e) {
    die(`cannot read ${what} from ${file === '-' ? 'stdin' : file}: ${(e as Error).message}`);
  }
}

/** The idea a new task is queued from: open, and of the initiative's workspace. */
function ideaForTask(db: DB, ref: string, ini: string): IdeaRow {
  const idea = attempt(() => ideaOf(db, ref));
  const client = q.initiative(db, ini)!.client;
  const id = ideaId(idea.id);
  if (idea.client !== client) die(`${id} is workspace ${idea.client}'s and initiative ${ini} is workspace ${client}'s: queue it in an initiative of ${idea.client}`);
  if (idea.status === 'proposed') die(`${id} is proposed: accept it first (callboard idea accept ${id}), then queue it`);
  if (idea.status !== 'open') die(`${id} is ${idea.status}: callboard idea reopen ${id} first, then queue it`);
  return idea;
}

/** An idea's brief as a task's: its text, or the text of the design document it names, read now. */
function ideaBrief(idea: IdeaRow): string {
  if (idea.brief) return idea.brief;
  if (!idea.brief_path) return '';
  try {
    return readFileSync(idea.brief_path, 'utf8');
  } catch (e) {
    die(`cannot read ${ideaId(idea.id)}'s brief at ${idea.brief_path}: ${(e as Error).message}. Give the task its brief with --brief-file F, or fix the path: callboard idea edit ${ideaId(idea.id)} --brief-path P`);
  }
}

/** Runs fn, and fails the command with its error's message. */
function attempt<T>(fn: () => T): T {
  try {
    return fn();
  } catch (e) {
    die((e as Error).message);
  }
}

/** The options idea add and idea edit take. */
const IDEA_FIELDS = {
  workspace: { type: 'string' }, initiative: { type: 'string' }, 'brief-file': { type: 'string' }, 'brief-path': { type: 'string' },
  'blocker-kind': { type: 'string' }, blocker: { type: 'string' }, 'blocker-ref': { type: 'string' }, 'first-discussed': { type: 'string' },
  source: { type: 'string' }, parent: { type: 'string' },
} as const;

const IDEA_USAGE = 'usage: idea add|edit|label|done|drop|reopen|accept|answer|list|show|split|queue|propose ... (see callboard help)';

/** The fields idea add and idea edit were given, as stored. */
function ideaFields(v: { [K in keyof typeof IDEA_FIELDS]?: string }): IdeaFields {
  const f: IdeaFields = {};
  if (v.initiative !== undefined) f.initiative = v.initiative || null;
  if (v['brief-file'] !== undefined && v['brief-path'] !== undefined) die('pass --brief-file (the brief as text) or --brief-path (a design document that is the brief), not both');
  if (v['brief-file'] !== undefined) f.brief = readBrief(v['brief-file']);
  if (v['brief-path'] !== undefined) f.briefPath = v['brief-path'];
  if (v['blocker-kind'] !== undefined) {
    if (!isBlockerKind(v['blocker-kind'])) die(`--blocker-kind is one of ${BLOCKER_KINDS.join(', ')}, not ${v['blocker-kind']}`);
    f.blockerKind = v['blocker-kind'];
  }
  if (v['blocker-ref'] !== undefined) f.blockerRef = v['blocker-ref'];
  if (v.blocker !== undefined) f.blocker = v.blocker;
  if (v['first-discussed'] !== undefined) f.firstDiscussed = v['first-discussed'];
  if (v.source !== undefined) f.source = v.source;
  if (v.parent !== undefined) {
    const n = parseIdeaId(v.parent);
    if (n === null) die(`--parent names an idea like I3, not ${v.parent}`);
    f.parent = n;
  }
  return f;
}

/** The workspace a new idea belongs to: --workspace, or the workspace of its initiative or parent, or the only workspace there is. */
function ideaWorkspace(db: DB, v: { workspace?: string; initiative?: string; parent?: string }): string {
  if (v.workspace !== undefined) {
    if (!q.client(db, v.workspace)) die(`no workspace ${v.workspace}; callboard workspace list shows them`);
    return v.workspace;
  }
  if (v.initiative) {
    const i = q.initiative(db, v.initiative);
    if (!i) noInitiative(db, v.initiative);
    return i.client;
  }
  const parent = parseIdeaId(v.parent);
  if (parent !== null) return attempt(() => ideaOf(db, v.parent)).client;
  const clients = all<{ name: string }>(db, 'SELECT name FROM clients ORDER BY name').map((r) => r.name);
  if (clients.length === 1) return clients[0]!;
  die(clients.length ? `name the workspace the idea is for: --workspace W (one of ${clients.join(', ')}), or --initiative I` : 'no workspace yet: add one with callboard workspace set <name> first');
}

/** callboard idea: the developer's ideas, and an agent's read of its own workspace's. */
function ideaCommand(db: DB, rest: string[], say: (s: string) => void): void {
  const [sub, ...more] = rest;
  switch (sub) {
    case 'add': {
      const a = args(more, IDEA_FIELDS);
      const title = a.positionals.join(' ').trim();
      if (!title) die('usage: idea add "<title>" [--workspace W] [--initiative I] [--brief-file F | --brief-path P] [--blocker-kind K --blocker "<text>" [--blocker-ref ID]] [--first-discussed YYYY-MM-DD] [--source "<text>"] [--parent I<n>]');
      const client = ideaWorkspace(db, a.values);
      const n = attempt(() => addIdea(db, client, { ...ideaFields(a.values), title }));
      say(`idea ${ideaId(n)} added for workspace ${client}: ${title}`);
      return;
    }
    case 'edit': {
      const a = args(more, IDEA_FIELDS);
      const [ref, ...words] = a.positionals;
      if (!ref) die('usage: idea edit I<n> ["<new title>"] [--initiative I] [--brief-file F | --brief-path P] [--blocker-kind K ...] [--first-discussed D] [--source S] [--parent I<n>]');
      const idea = attempt(() => ideaOf(db, ref));
      const f = ideaFields(a.values);
      if (words.length) f.title = words.join(' ');
      if (a.values.workspace !== undefined) f.client = a.values.workspace;
      say(attempt(() => editIdea(db, idea.id, f)));
      return;
    }
    case 'label': {
      const a = args(more, { remove: { type: 'boolean' } });
      const [ref, ...labels] = a.positionals;
      if (!ref || !labels.length) die('usage: idea label I<n> <label>... [--remove]');
      const idea = attempt(() => ideaOf(db, ref));
      say(attempt(() => labelIdea(db, idea.id, labels, !!a.values.remove)));
      return;
    }
    case 'done': case 'reopen': case 'accept': {
      const [ref, ...extra] = more;
      if (!ref || extra.length) die(`usage: idea ${sub} I<n>`);
      const idea = attempt(() => ideaOf(db, ref));
      say(attempt(() => (sub === 'done' ? markDone : sub === 'reopen' ? reopenIdea : acceptIdea)(db, idea.id)));
      return;
    }
    case 'drop': {
      const a = args(more, { reason: { type: 'string' }, question: { type: 'string' } });
      const [ref, ...extra] = a.positionals;
      if (!ref || extra.length || a.values.reason === undefined) die('usage: idea drop I<n> --reason "<why>" [--question "<text>"]: the reason is kept, so the idea is not proposed again');
      const idea = attempt(() => ideaOf(db, ref));
      say(attempt(() => dropIdea(db, idea.id, a.values.reason!, a.values.question)));
      return;
    }
    case 'list': {
      const a = viewArgs('idea list', more, { workspace: { type: 'string' }, status: { type: 'string' }, all: { type: 'boolean' }, label: { type: 'string' } },
        'One idea: callboard idea show I<n>. Some of them: callboard idea list [--workspace W] [--status S[,S...]] [--label L] [--all]');
      if (a.values.all && a.values.status !== undefined) die('idea list --status lists the ideas of the statuses you name, done and dropped ones too: leave out --all');
      let status: IdeaStatus[] | undefined;
      if (a.values.status !== undefined) {
        const ss = a.values.status.split(',').map((x) => x.trim()).filter(Boolean);
        const bad = ss.filter((x) => !isIdeaStatus(x));
        if (bad.length || !ss.length) die(`--status is one or more of ${IDEA_STATUSES.join(', ')}, not ${bad.join(', ') || '(none)'}`);
        status = ss as IdeaStatus[];
      }
      const f = { client: knownWorkspace(db, a.values.workspace), status, all: !!a.values.all, label: a.values.label };
      say(ideaListText(ideaViews(db, f), f));
      return;
    }
    case 'show': {
      const a = args(more, { workspace: { type: 'string' } });
      const [ref, ...extra] = a.positionals;
      if (!ref || extra.length) die('usage: idea show I<n>');
      const ws = knownWorkspace(db, a.values.workspace);
      const idea = attempt(() => ideaOf(db, ref, ws));
      say(ideaShowText(ideaView(db, idea.id)!));
      return;
    }
    case 'split': {
      const [ref, ...titles] = more;
      if (!ref || !titles.length) die('usage: idea split I<n> "<stage title>"...: each title becomes an idea under I<n>');
      const idea = attempt(() => ideaOf(db, ref));
      const made = attempt(() => splitIdea(db, idea.id, titles));
      say(`${ideaId(idea.id)} split into ${made.map(ideaId).join(', ')}; callboard idea show ${ideaId(idea.id)} shows its stages`);
      return;
    }
    case 'queue': {
      const [ref, ...opts] = more;
      if (!ref) die('usage: idea queue I<n> [--initiative I] [task add options]: adds a task from the idea, linked to it');
      const idea = attempt(() => ideaOf(db, ref));
      queueFromIdea(db, idea, opts, `idea queue ${ideaId(idea.id)}`, say);
      return;
    }
    case 'answer': {
      // idea answer I<n> <text>... | --answer-file F [--question Q] [--queue [task add options]]; after a bare --, every word is the answer's.
      const dash = more.indexOf('--');
      const head = dash < 0 ? more : more.slice(0, dash);
      const qi = head.indexOf('--queue');
      const [ref, ...given] = qi < 0 ? head : head.slice(0, qi);
      const opts = qi < 0 ? null : head.slice(qi + 1);
      const usage = 'usage: idea answer I<n> "<text>" | --answer-file F [--question "<text>"] [--queue [task add options]]: answers an idea that needs you, and with --queue adds a task from it';
      if (!ref) die(usage);
      const files = flagValues(given, 'answer-file');
      const asked = flagValues(given, 'question');
      if (asked.length > 1) die('--question names one question');
      const question = asked[0];
      const words = withoutFlag(withoutFlag(given, 'answer-file'), 'question');
      const odd = words.find((w) => w.startsWith('--'));
      if (odd) die(`${odd}: idea answer takes --answer-file and --question, and --queue after the answer; an answer that starts with a dash goes after --`);
      const typed = [...words, ...(dash < 0 ? [] : more.slice(dash + 1))].join(' ');
      if (files.length > 1 || (files.length && typed.trim())) die('give the answer once: as words, or with --answer-file F (- reads stdin)');
      const text = files.length ? readBrief(files[0]!, 'the answer') : typed;
      if (!text.trim()) die(usage);
      const idea = attempt(() => ideaOf(db, ref));
      // Everything about the answer is checked before the task is added: a refused task add, which
      // exits, leaves the idea as it was, so the same command can run again.
      const refused = staleQuestion(idea, question) ?? unanswerable(idea);
      if (refused) die(refused);
      attempt(() => checkedAnswer(idea.id, text));
      const queued = opts ? queueFromIdea(db, idea, opts, `idea answer ${ideaId(idea.id)} "<text>" --queue`, say) : null;
      try {
        say(answerIdea(db, idea.id, text, question));
      } catch (e) {
        // Changed since the checks above: the task goes too, so nothing is left half done.
        if (queued) attempt(() => discardTask(db, queued));
        die(`${(e as Error).message}${queued ? `; ${queued}, added for it, was discarded` : ''}`);
      }
      return;
    }
    default:
      die(IDEA_USAGE);
  }
}

/** idea queue, and idea answer --queue: task add --idea in the idea's initiative, or the one --initiative names; returns the task. how is the command to run again with --initiative. */
function queueFromIdea(db: DB, idea: IdeaRow, opts: string[], how: string, say: (s: string) => void): string {
  // --initiative names where the task goes; everything else is task add's.
  const named = flagValues(opts, 'initiative');
  if (named.length > 1) die('--initiative names one initiative');
  const ini = named[0] ?? idea.initiative;
  if (!ini) {
    const inis = all<{ id: string }>(db, "SELECT id FROM initiatives WHERE client = ? AND lifecycle = 'active' ORDER BY created_at, id", idea.client).map((r) => r.id);
    die(`${ideaId(idea.id)} names no initiative, so name the one the task goes in: callboard ${how} --initiative I${inis.length ? ` (workspace ${idea.client}'s: ${inis.join(', ')})` : ''}`);
  }
  if (opts.some((o) => o === '--idea' || o.startsWith('--idea='))) die(`the task is linked to ${ideaId(idea.id)} already; leave out --idea`);
  return taskAdd(db, ini, [...withoutFlag(opts, 'initiative'), '--idea', ideaId(idea.id)], say);
}

/** The arguments without any --name V or --name=V, up to a bare --. */
function withoutFlag(tokens: string[], name: string): string[] {
  const out: string[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i]!;
    if (t === '--') {
      out.push(...tokens.slice(i));
      break;
    }
    if (t === `--${name}`) i++;
    else if (!t.startsWith(`--${name}=`)) out.push(t);
  }
  return out;
}

/**
 * task add <initiative> [options], and idea queue, which adds a task from an
 * idea: a new task, queued until the developer plans and starts it.
 */
function taskAdd(db: DB, ini: string, argv: string[], say: (s: string) => void): string {
  if (!q.initiative(db, ini)) noInitiative(db, ini);
  const a = args(argv, {
    repo: { type: 'string' }, branch: { type: 'string' }, base: { type: 'string' }, title: { type: 'string' }, name: { type: 'string' }, origin: { type: 'string' }, brief: { type: 'string' }, 'brief-file': { type: 'string' },
    after: { type: 'string', multiple: true }, hold: { type: 'boolean' }, template: { type: 'string' }, track: { type: 'string', multiple: true }, reader: { type: 'string', multiple: true },
    idea: { type: 'string' }, 'skills-off': { type: 'string', multiple: true }, 'plugins-off': { type: 'string', multiple: true },
  });
  // The skills and plugins its sessions start with turned off: names only, checked before anything is added.
  const skillsOff = [...new Set(a.values['skills-off'] ?? [])];
  const pluginsOff = [...new Set(a.values['plugins-off'] ?? [])];
  for (const [flag, kind, names] of [['--skills-off', 'skills', skillsOff], ['--plugins-off', 'plugins', pluginsOff]] as const) {
    const problem = switchNamesProblem(kind, names);
    if (problem) die(`${flag}: ${problem}`);
  }
  // Queued from an idea: its title and brief are the defaults, and the task links to it.
  const idea = a.values.idea === undefined ? null : ideaForTask(db, a.values.idea, ini);
  // Left out, the repository is the initiative's own.
  let repoArg = a.values.repo;
  if (repoArg === undefined) {
    const repos = initiativeRepos(db, ini);
    if (!repos.length) die(`initiative ${ini} has no repository, so name one: callboard task add ${ini} --repo PATH. (callboard initiative add --repo records one with an initiative.)`);
    if (repos.length > 1) die(`initiative ${ini} has ${repos.length} repositories (${repos.join(', ')}), so name the one this task works in with --repo PATH`);
    repoArg = repos[0]!;
  }
  for (const x of a.values.after ?? []) if (!q.task(db, x)) die(`--after: no task ${x}`);
  const name = nameText(a.values.name ?? '');
  if (a.values.name !== undefined) {
    const problem = nameProblem(name);
    if (problem) die(`--name: ${problem}`);
  }
  if (a.values.brief !== undefined && a.values['brief-file'] !== undefined) die('pass --brief or --brief-file, not both');
  let tpl: Template | null = null;
  // An idea labeled docs, such as the advisor's note for the docs, is queued as a docs task unless --template says otherwise.
  const docsIdea = a.values.template === undefined && !!idea && labelsOf(db, idea.id).includes(DOCS_LABEL);
  const template = a.values.template ?? (docsIdea ? 'docs' : undefined);
  if (template !== undefined) {
    try {
      tpl = getTemplate(db, template);
    } catch (e) {
      die((e as Error).message);
    }
  }
  // A tracked repository is read, never changed: each is pinned when the task is first planned.
  const tracks = (a.values.track ?? []).map((spec) => {
    let t: ReturnType<typeof parseTrack>;
    try {
      t = parseTrack(spec);
    } catch (e) {
      die((e as Error).message);
    }
    let root: string;
    try {
      root = repoRoot(resolve(expandHome(t.repo)));
    } catch {
      die(`--track ${spec}: ${t.repo} is not a git repository`);
    }
    return { ...t, repo: root };
  });
  const readers = (a.values.reader ?? []).map((r) => r.trim()).filter(Boolean);
  let repo: string;
  try {
    repo = repoRoot(resolve(expandHome(repoArg)));
  } catch {
    die(`${repoArg} is not a git repository`);
  }
  const id = nextTaskId(db, ini);
  const brief = a.values['brief-file'] ? readBrief(a.values['brief-file']) : (a.values.brief ?? (idea ? ideaBrief(idea) : ''));
  const title = (a.values.title ?? idea?.title ?? '').replace(/\s+/g, ' ').trim();
  // Left out, the branch is new: named from the name, the title, or the task's ID, and never one that exists here or on origin.
  let branch = a.values.branch;
  let named = '';
  if (branch === undefined) {
    const wanted = branchFor({ name, title }, id);
    try {
      branch = freeBranch(db, repo, wanted);
    } catch (e) {
      die((e as Error).message);
    }
    named = branch === wanted ? ` (new, named from the ${branchSource({ name, title })})` : ` (new: ${wanted} already exists ${branchTaken(db, repo, wanted, branchUse(repo, wanted)) ?? 'in the repository'})`;
  } else {
    // A named branch may be continued, but by one task at a time.
    const holder = branchTask(db, repo, branch);
    if (holder) die(`${holder} already has branch ${branch} in ${repo}; name another branch, or leave out --branch for a new one`);
  }
  tx(db, () => {
    const at = now();
    run(db, 'INSERT INTO tasks (id, initiative_id, repo, branch, base, title, name, origin, brief, created_at, template, idea, held_at, skills_off, plugins_off) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      id, ini, repo, branch!, a.values.base ?? 'main', title, name, a.values.origin ?? '', brief, at, template ?? null, idea?.id ?? null, a.values.hold ? at : null,
      JSON.stringify(skillsOff), JSON.stringify(pluginsOff));
    if (a.values.hold) logEvent(db, 'task-hold', `${id} held back by the developer`, { task: id });
    if (idea) logEvent(db, 'idea', `${id} queued from ${ideaId(idea.id)}`, { task: id });
    run(db, 'INSERT OR IGNORE INTO repos (initiative_id, path) VALUES (?, ?)', ini, repo);
    for (const x of a.values.after ?? []) addAfter(db, id, x);
    addTracked(db, id, tracks);
    setReaders(db, id, readers);
  });
  recordFolder(db, q.initiative(db, ini)!.client, repo);
  const v = bridgeVersion(repo);
  // Only a template with a reviewer needs the bridge; the task's template is chosen when it is planned.
  // "task <id> added" stays the first words: the console's form, and scripts, read the ID from them.
  say(`task ${id} added in ${repo} (branch ${branch}${named}; review bridge ${v ? `v${v}` : 'not installed, so plan it with a solo template, or install the bridge for a template with a reviewer'}${v && v < 3 ? '; reviewer rounds will lack verdicts and be held' : ''})`);
  say(`${id} shows as "${taskName({ name, title, branch: branch! })}" beside its ID${name ? '' : `; to name it: callboard task name ${id} "<two to four words>"`}`);
  if (idea) say(`${id} is linked to idea ${ideaId(idea.id)}: callboard idea show ${ideaId(idea.id)} lists its tasks`);
  if (skillsOff.length || pluginsOff.length) say(`${id}: ${switchesSaid({ skills: skillsOff, plugins: pluginsOff })}, on every start, retry, and resume`);
  if (tpl) say(`${id} is planned from template ${template}${docsIdea ? ` (its idea is labeled ${DOCS_LABEL}; --template names another)` : ''} when you run callboard plan ${id}`);
  for (const t of tracks) say(`${id} tracks ${t.repo}${t.rev ? ` at ${t.rev}` : ' at its default branch'}${t.paths.length ? ` (${t.paths.join(', ')})` : ''}, read-only; pinned when you plan it`);
  if (tpl?.docs && !readers.length) say(`${id} is a docs task and names no readers, so it cannot start yet. Add each reader and goal: callboard docs readers ${id} --reader "<reader and goal>"`);
  const after = afterOf(db, id);
  const waits = after.length ? `after ${after.join(', ')}` : '';
  say(a.values.hold
    ? `${id} is queued${waits ? ` ${waits}` : ''} and held: it is not [ready], and no delegate starts it, until you release it with callboard task unhold ${id}`
    : after.length
      ? `${id} is queued ${waits}; it is [ready] once ${after.length === 1 ? 'that task closes or merges' : 'those tasks close or merge'}`
      : `${id} is queued and [ready]: callboard plan ${id}, then callboard start ${id}. A delegate with ready may start it; to keep it back: callboard task hold ${id}`);
  return id;
}

const SCHEDULE_USAGE = 'usage: schedule add <name> --initiative I --every day|week [...] --brief-file F | schedule edit <name> [--workspace W] [--brief-file F] [--every day|week] [...] | schedule list [--workspace W] | schedule show|pause|resume|rm <name> [--workspace W]';

/** The options of schedule add that schedule edit refuses, and why. */
const OPEN_RUN_READS = 'a run still open reads it from the schedule, and was told otherwise';
const OTHER_SCHEDULE = 'where the work goes and where its history starts make it another schedule: callboard schedule add';
const NOT_EDITED: Record<string, string> = {
  pr: OPEN_RUN_READS, template: OPEN_RUN_READS,
  initiative: OTHER_SCHEDULE, repo: OTHER_SCHEDULE, base: OTHER_SCHEDULE, 'branch-prefix': OTHER_SCHEDULE, reader: OTHER_SCHEDULE, from: OTHER_SCHEDULE,
};

/** schedule add, edit, list, show, pause, resume, and rm. */
function scheduleCommand(db: DB, rest: string[], say: (s: string) => void): void {
  const [sub] = rest;
  const workspaceOpt = (v: { workspace?: string }) => {
    if (v.workspace !== undefined && !q.client(db, v.workspace)) die(`no workspace ${v.workspace}`);
    return v.workspace ?? null;
  };
  switch (sub) {
    case 'add': {
      const a = args(rest.slice(1), {
        initiative: { type: 'string' }, every: { type: 'string' }, on: { type: 'string' }, after: { type: 'string' }, tz: { type: 'string' },
        'brief-file': { type: 'string' }, title: { type: 'string' }, template: { type: 'string' }, repo: { type: 'string' }, base: { type: 'string' },
        'branch-prefix': { type: 'string' }, model: { type: 'string' }, pr: { type: 'string' }, start: { type: 'boolean' }, 'catch-up': { type: 'string' },
        from: { type: 'string' }, reader: { type: 'string', multiple: true },
      });
      const v = a.values;
      const [name, ...extra] = a.positionals;
      if (!name || extra.length) die(SCHEDULE_USAGE);
      if (!v.initiative) die(`schedule add needs --initiative: the initiative each run's task goes in`);
      if (!q.initiative(db, v.initiative)) noInitiative(db, v.initiative);
      if (!v['brief-file']) die('schedule add needs --brief-file F: what each run does ({{since}}, {{until}}, and {{previous}} are filled for each run; - reads stdin)');
      if (v.pr !== undefined && !(PR_POLICIES as readonly string[]).includes(v.pr)) die(`--pr is ${PR_POLICIES.join(', ')}, not "${v.pr}"`);
      if (v['catch-up'] !== undefined && !(CATCH_UPS as readonly string[]).includes(v['catch-up'])) die(`--catch-up is ${CATCH_UPS.join(' or ')}, not "${v['catch-up']}"`);
      if (v['branch-prefix'] !== undefined && !validBranch(process.cwd(), `${v['branch-prefix']}2026-01-01`)) die(`--branch-prefix ${v['branch-prefix']} does not make a branch name git takes`);
      let s: ScheduleRow;
      try {
        s = addSchedule(db, {
          name, initiative: v.initiative, cadence: parseCadence(v), brief: v['brief-file'] === '-' ? stdinText() : readBrief(v['brief-file']),
          title: v.title, template: v.template, repo: v.repo === undefined ? undefined : resolve(expandHome(v.repo)), base: v.base, branchPrefix: v['branch-prefix'],
          model: v.model, policy: v.pr as PrPolicy | undefined, start: v.start, catchUp: v['catch-up'] as CatchUp | undefined,
          readers: (v.reader ?? []).map((r) => r.trim()).filter(Boolean), from: v.from,
        });
      } catch (e) {
        die((e as Error).message);
      }
      const view = scheduleView(db, s, 0);
      say(`schedule ${s.name} (${view.id}) added in ${s.initiative_id}, workspace ${view.workspace}: ${view.cadence}`);
      say(`each run is a ${s.template} task in ${s.repo}, on a branch ${s.branch_prefix}<due date>, ${s.start ? 'started once queued' : '[ready] for you to start'}; its PR: ${s.pr_policy}`);
      say(`the first run is due ${view.next!.at}, and covers from ${s.since}`);
      return;
    }
    case 'list': {
      const a = viewArgs('schedule list', rest.slice(1), { workspace: { type: 'string' } }, 'One schedule: callboard schedule show <name>. One workspace\'s: callboard schedule list --workspace W');
      say(scheduleListText(db, workspaceOpt(a.values)));
      return;
    }
    case 'edit': {
      const a = args(rest.slice(1), {
        workspace: { type: 'string' }, 'brief-file': { type: 'string' }, every: { type: 'string' }, on: { type: 'string' }, after: { type: 'string' }, tz: { type: 'string' },
        title: { type: 'string' }, model: { type: 'string' }, 'no-model': { type: 'boolean' }, start: { type: 'boolean' }, 'no-start': { type: 'boolean' }, 'catch-up': { type: 'string' },
        pr: { type: 'string' }, template: { type: 'string' }, initiative: { type: 'string' }, repo: { type: 'string' }, base: { type: 'string' },
        'branch-prefix': { type: 'string' }, reader: { type: 'string', multiple: true }, from: { type: 'string' },
      });
      const { workspace, ...v } = a.values;
      const [ref, ...extra] = a.positionals;
      if (!ref || extra.length) die(SCHEDULE_USAGE);
      for (const [k, why] of Object.entries(NOT_EDITED)) if (k in v) die(`schedule edit does not change --${k}: ${why}`);
      if (!Object.keys(v).length) die('name what to change: --brief-file, --every, --on, --after, --tz, --title, --model or --no-model, --start or --no-start, --catch-up');
      if (v.start && v['no-start']) die('--start and --no-start do not go together');
      if (v.model !== undefined && v['no-model']) die('--model and --no-model do not go together');
      if (v['catch-up'] !== undefined && !(CATCH_UPS as readonly string[]).includes(v['catch-up'])) die(`--catch-up is ${CATCH_UPS.join(' or ')}, not "${v['catch-up']}"`);
      const brief = v['brief-file'] === undefined ? undefined : readBrief(v['brief-file']);
      const client = workspaceOpt({ workspace });
      say(attempt(() => editSchedule(db, findSchedule(db, ref, client), {
        brief, every: v.every, on: v.on, after: v.after, tz: v.tz, title: v.title,
        model: v['no-model'] ? null : v.model, start: v['no-start'] ? false : v.start, catchUp: v['catch-up'] as CatchUp | undefined,
      })));
      return;
    }
    case 'show': case 'pause': case 'resume': case 'rm': {
      const a = args(rest.slice(1), { workspace: { type: 'string' } });
      const [ref, ...extra] = a.positionals;
      if (!ref || extra.length) die(SCHEDULE_USAGE);
      let s: ScheduleRow;
      try {
        s = findSchedule(db, ref, workspaceOpt(a.values));
      } catch (e) {
        die((e as Error).message);
      }
      say(sub === 'show' ? scheduleShowText(db, s) : sub === 'pause' ? pauseSchedule(db, s) : sub === 'resume' ? resumeSchedule(db, s) : removeSchedule(db, s));
      return;
    }
    default:
      die(SCHEDULE_USAGE);
  }
}

/** What a check of the database says, or null where a lane hides it: ingest makes the check again. */
function unlessUnread<T>(check: (db: DB) => T): T | null {
  try {
    const db = openDbReadOnly(dbPath());
    try {
      return check(db);
    } finally {
      db.close();
    }
  } catch {
    return null;
  }
}

/** stack submit and stack same: the overview of a stack, from the advisor session that has it. Checked here where the database can be read, so it hears at once, and again in the pass. */
function stackSignal(argv: string[]): void {
  const [, sub, ...rest] = argv as [string, string, ...string[]];
  const a = args(rest, { from: { type: 'string' }, why: { type: 'string' }, file: { type: 'string' }, svg: { type: 'string' } });
  const v = a.values;
  const same = sub === 'same';
  if (!v.from || !/^V\d+$/i.test(v.from) || a.positionals.length || (same ? v.file !== undefined || v.svg !== undefined || v.why !== undefined : !v.file || !v.why)) {
    die('usage: stack submit --from V<n> --why "<what changed, and why>" --file F [--svg F] | stack same --from V<n>');
  }
  const participant = process.env['CALLBOARD_PARTICIPANT'] || null;
  if (!participant) die(`stack ${sub}: only a workspace's advisor runs this. To have an update: callboard stack ask <task>`);
  const read = (f: string): string => {
    try {
      return readFileSync(f, 'utf8').trim();
    } catch (e) {
      die(`cannot read ${f}: ${(e as Error).message}`);
    }
  };
  const handed = same ? null : { text: read(v.file!), svg: v.svg === undefined ? null : read(v.svg), why: v.why! };
  const problem = unlessUnread((db) => answerProblem(db, participant, v.from!, handed)) ?? (handed?.svg ? svgProblems(handed.svg).join(' ') || null : null);
  if (problem) die(`stack ${sub}: nothing is recorded. ${problem}`);
  writeSpool('stack-overview', { participant, launch: process.env['CALLBOARD_LAUNCH'] || null, at: now(), from: v.from, ...(handed ?? { same: true }) });
  process.stdout.write(`${same ? 'your word that the overview still holds' : 'the overview'} queued; Callboard stores it on its next pass. End your turn.\n`);
}

/**
 * advisor ask, answer, propose, reply, checked, and briefing submit and docs (the
 * advisor's), and remember, forget, and decline (the memory-maker's):
 * checked here first (a session that is not its workspace's advisor, or not its
 * memory-maker, is refused at once), then written to the spool, where ingest
 * checks them again.
 */
function advisorSignal(argv: string[]): void {
  const [cmd, sub, ...rest] = argv as [string, string, ...string[]];
  const participant = process.env['CALLBOARD_PARTICIPANT'] || null;
  const words = `${cmd} ${sub}`;
  const a = args(rest, {
    task: { type: 'string' }, section: { type: 'string' }, question: { type: 'string' }, file: { type: 'string' }, as: { type: 'string' },
    kind: { type: 'string' }, topic: { type: 'string' }, because: { type: 'string' }, replaces: { type: 'string' }, forget: { type: 'string' },
    developer: { type: 'string' }, for: { type: 'string' }, consult: { type: 'string' }, check: { type: 'string' }, none: { type: 'boolean' },
    nothing: { type: 'boolean' },
    // What a prompt from before the briefing was short gives: read so that its refusal names the form now.
    depth: { type: 'string' }, docs: { type: 'string' }, 'no-docs': { type: 'string' },
  });
  const v = a.values;
  const text = (): string => {
    if (v.file === undefined) return a.positionals.join(' ').trim();
    try {
      return readFileSync(v.file, 'utf8').trim();
    } catch (e) {
      die(`cannot read ${v.file}: ${(e as Error).message}`);
    }
  };
  const advisorOnly = (task: string | null, also?: (rdb: DB) => string | null) => {
    if (!participant) die(`${words}: only a workspace's advisor runs this. To change what the advisor remembers, tell an advisor session; it proposes the change, and the workspace's memory-maker writes it`);
    let rdb: DB;
    try {
      rdb = openDbReadOnly(dbPath());
    } catch {
      return; // Ingest checks it.
    }
    let more: string | null;
    // Closed however the check ends, a refusal included: a process that runs many commands (a test's) would keep it open.
    try {
      const problem = advisorSignalProblem(rdb, participant, task);
      const caller = resolveCaller();
      if (problem && caller.kind === 'agent') refuseAgent(caller, argv, 'signal', `${words}: ${problem}`);
      // A check that needs the database, made here so the advisor hears at once; ingest makes it again.
      more = also ? also(rdb) : null;
    } finally {
      rdb.close();
    }
    if (more) die(`${words}: ${more}`);
  };
  const base = { participant, launch: process.env['CALLBOARD_LAUNCH'] || null, as: v.as ?? null, at: now() };
  if (cmd === 'briefing') {
    if (sub === 'docs') {
      if (!v.task || v.file === undefined) die('usage: briefing docs --task T --file F');
      advisorOnly(v.task);
      const note = text();
      const problem = docsNoteProblem(note);
      if (problem) die(problem);
      writeSpool('briefing-docs', { ...base, task: v.task, text: note });
      process.stdout.write(`your note for the docs of ${v.task} queued; Callboard proposes it to the developer when the task closes\n`);
      return;
    }
    const usage = 'usage: briefing submit --task T (--file F | --nothing)';
    if ([v.depth, v.kind, v.docs, v['no-docs']].some((x) => x !== undefined)) {
      die(`${usage}. A briefing has no --depth, --kind, --docs, or --no-docs now, and is short. ${BRIEFING_FORM}. A note for the docs goes after it: callboard briefing docs --task T --file F`);
    }
    if (!v.task || (v.file === undefined) !== !!v.nothing) die(usage);
    advisorOnly(v.task);
    if (v.nothing) {
      writeSpool('briefing', { ...base, task: v.task, nothing: true });
    } else {
      const body = text();
      const problems = briefingProblems(body);
      const stack = problems.length ? null : unlessUnread((db) => stackProblem(db, v.task!, body));
      if (stack) problems.push(stack);
      if (problems.length) die(`${problems.join(' ')} Then submit it again.`);
      if (Buffer.byteLength(body) > BRIEFING_LIMIT) die(`the briefing is ${Buffer.byteLength(body)} bytes; the limit is ${BRIEFING_LIMIT}. Shorten it.`);
      writeSpool('briefing', { ...base, task: v.task, text: body });
    }
    process.stdout.write(`briefing on ${v.task} queued; Callboard stores it on its next pass${v.nothing ? ', and tells the developer you have nothing to add' : ', for the developer to read'}. Then a note for the docs and what it taught you, if anything, and end your turn.\n`);
    return;
  }
  if (sub === 'ask') {
    const q0 = text();
    const usage = 'usage: advisor ask --task T [--consult C<n> | --check K<n>] "<question>"';
    const forDev = v.consult ?? v.check;
    if (!v.task || !q0 || (v.consult !== undefined && v.check !== undefined)) die(usage);
    if (forDev !== undefined && !/^[CK]?\d+$/i.test(forDev)) die(usage);
    if (q0.length > QUESTION_LIMIT) die(`the question is ${q0.length} characters; the limit is ${QUESTION_LIMIT}. Ask one thing at a time.`);
    advisorOnly(v.task);
    writeSpool('advisor-ask', { ...base, task: v.task, consult: v.consult ?? null, check: v.check ?? null, text: q0 });
    process.stdout.write(`question for ${v.task}'s author queued; Callboard delivers it, and the answer arrives here. End your turn now.\n`);
    return;
  }
  if (sub === 'reply') {
    const id = a.positionals[0];
    if (!id || !/^C?\d+$/i.test(id)) die('usage: advisor reply C<n> --file F');
    const ans = v.file !== undefined ? text() : a.positionals.slice(1).join(' ').trim();
    if (!ans) die('usage: advisor reply C<n> --file F (or the answer after C<n>)');
    if (Buffer.byteLength(ans) > ANSWER_LIMIT) die(`the answer is ${Buffer.byteLength(ans)} bytes; the limit is ${ANSWER_LIMIT}. Shorten it: the developer asked one thing.`);
    advisorOnly(null);
    writeSpool('advisor-reply', { ...base, consult: id, text: ans });
    process.stdout.write(`your answer to ${id} queued; the developer reads it in the console. End your turn.\n`);
    return;
  }
  if (sub === 'checked') {
    const id = a.positionals[0];
    if (!id || !/^K?\d+$/i.test(id) || (v.none ? v.file !== undefined : v.file === undefined)) die('usage: advisor checked K<n> --file F | advisor checked K<n> --none');
    advisorOnly(null);
    if (v.none) {
      writeSpool('advisor-checked', { ...base, check: id, none: true });
      process.stdout.write(`${id}: nothing found; recorded. End your turn.\n`);
      return;
    }
    const body = text();
    const parsed = parseFindings(body);
    if (parsed.problems.length) die(`the findings: ${parsed.problems.join('; ')}. Each finding is a list item that starts with one of ${FINDING_KINDS.map((k) => `[${k}]`).join(', ')}, with its evidence`);
    if (Buffer.byteLength(body) > ANSWER_LIMIT) die(`the findings are ${Buffer.byteLength(body)} bytes; the limit is ${ANSWER_LIMIT}`);
    writeSpool('advisor-checked', { ...base, check: id, text: body });
    process.stdout.write(`${id}: ${parsed.findings.length} finding${parsed.findings.length === 1 ? '' : 's'} queued for the developer. End your turn.\n`);
    return;
  }
  if (sub === 'answer') {
    const ans = text();
    if (!v.task || !v.question || !ans) die('usage: advisor answer --task T --question A<n> ("<answer>" | --file F)');
    if (ans.length > ANSWER_LIMIT) die(`the answer is ${ans.length} characters; the limit is ${ANSWER_LIMIT}. Shorten it.`);
    writeSpool('advisor-answer', { ...base, task: v.task, question: v.question, text: ans });
    process.stdout.write(`answer to ${v.question} queued; Callboard delivers it to the advisor. End your turn: answering changes nothing in the task.\n`);
    return;
  }
  if (sub === 'settle') {
    const said = text();
    if (!v.task || v.file === undefined || !said) die(`usage: advisor settle --task T --file F, with one line for each point:\n${SETTLE_FORM.map((f) => `  ${f}`).join('\n')}`);
    if (Buffer.byteLength(said) > ANSWER_LIMIT) die(`the answers are ${Buffer.byteLength(said)} bytes; the limit is ${ANSWER_LIMIT}. Say each reason briefly.`);
    // Checked here where the database can be read, so the author hears at once; ingest checks it again.
    let problems: string[] = [];
    try {
      const rdb = openDbReadOnly(dbPath());
      try {
        problems = settleRead(rdb, v.task, said).problems;
      } finally {
        rdb.close();
      }
    } catch { /* ingest checks it */ }
    if (problems.length) die(`advisor settle: nothing is recorded. ${problems.join('; ')}. One line for each point:\n${SETTLE_FORM.map((f) => `  ${f}`).join('\n')}`);
    writeSpool('advisor-settle', { ...base, task: v.task, text: said });
    process.stdout.write(`your answers to the advisor's points on ${v.task} queued. What you said is fixed counts once Callboard has it: submit a commit, and ask again with a new text. With every point kept, the question goes to the developer.\n`);
    return;
  }
  // The memory: advisors propose; the memory-maker alone writes, citing the proposals.
  const maker = (want: boolean) => (rdb: DB): string | null => {
    const p = participant ? q.participant(rdb, participant) : undefined;
    if (!p || isMemoryMaker(rdb, p) === want) return null;
    return want ? 'only the memory-maker writes the memory; propose the change instead: callboard advisor propose' : 'you are the memory-maker: change the memory with advisor remember or forget, citing the proposals with --for';
  };
  const noteText = (n: string) => {
    if (n.length > NOTE_LIMIT) die(`the note is ${n.length} characters; the limit is ${NOTE_LIMIT}: one distilled fact about the developer or the project, never a change's details`);
  };
  if (sub === 'propose') {
    const usage = `usage: advisor propose --kind ${MEMORY_KINDS.join('|')} --topic "<topic>" --because "<why>" [--replaces N<n>] [--developer "<their words>"] [--task T] "<note>"\n` +
      '   or: advisor propose --forget N<n> --because "<why>" [--developer "<their words>"] [--task T]';
    if (!v.because?.trim()) die(`${words} needs --because "<what prompted it>": the briefing on a task, or a question the developer asked. ${usage}`);
    if (v.developer !== undefined && !v.developer.trim()) die('--developer quotes what the developer said to you');
    if (v.forget !== undefined) {
      if (!/^N?\d+$/i.test(v.forget) || v.replaces !== undefined || v.kind !== undefined || a.positionals.length) die(usage);
      advisorOnly(v.task ?? null, maker(false));
      writeSpool('advisor-propose', { ...base, forget: v.forget, because: v.because, developer: v.developer ?? null, task: v.task ?? null });
      process.stdout.write(`proposed: remove ${v.forget}. The workspace's memory-maker settles it with the other proposals, in order\n`);
      return;
    }
    const note = text();
    if (!v.kind || !v.topic || !note) die(usage);
    if (!isMemoryKind(v.kind)) die(`--kind is one of ${MEMORY_KINDS.join(', ')}`);
    if (v.replaces !== undefined && !/^N?\d+$/i.test(v.replaces)) die(usage);
    noteText(note);
    advisorOnly(v.task ?? null, maker(false));
    // note_kind: the spool's own kind field names the signal.
    writeSpool('advisor-propose', { ...base, note_kind: v.kind, topic: v.topic, text: note, because: v.because, replaces: v.replaces ?? null, developer: v.developer ?? null, task: v.task ?? null });
    process.stdout.write(`proposed: ${v.replaces ? `change ${v.replaces}` : 'a new note'}. The workspace's memory-maker settles it with the other proposals, in order\n`);
    return;
  }
  if (sub === 'decline') {
    const id = a.positionals[0];
    if (!id || !/^P?\d+$/i.test(id) || !v.because?.trim()) die('usage: advisor decline P<n> --because "<why>"');
    advisorOnly(null, maker(true));
    writeSpool('advisor-decline', { ...base, proposal: id, because: v.because });
    process.stdout.write(`declining ${id}; Callboard logs it with why\n`);
    return;
  }
  if (!v.for || !/^P?\d+(,\s*P?\d+)*$/i.test(v.for)) die(`${words} needs --for P<n>[,P<n>...]: the proposals the change settles`);
  if (sub === 'forget') {
    const note = a.positionals[0];
    if (!note || !/^N?\d+$/i.test(note)) die('usage: advisor forget N<n> --for P<n>[,P<n>...] [--because "<why>"]');
    advisorOnly(null, maker(true));
    writeSpool('advisor-memory', { ...base, action: 'forget', replaces: note, for: v.for, because: v.because ?? null });
    process.stdout.write(`removing ${note} for ${v.for}; Callboard logs it with the proposals behind it\n`);
    return;
  }
  const note = text();
  if (!v.kind || !v.topic || !note) die(`usage: advisor remember --for P<n>[,P<n>...] --kind ${MEMORY_KINDS.join('|')} --topic "<topic>" [--replaces N<n>] [--because "<why>"] "<note>"`);
  if (!isMemoryKind(v.kind)) die(`--kind is one of ${MEMORY_KINDS.join(', ')}`);
  noteText(note);
  advisorOnly(null, maker(true));
  writeSpool('advisor-memory', { ...base, action: 'remember', note_kind: v.kind, topic: v.topic, text: note, for: v.for, because: v.because ?? null, replaces: v.replaces ?? null });
  process.stdout.write(`${v.replaces ? `changing ${v.replaces}` : 'adding a note'} for ${v.for}; Callboard logs it with the proposals behind it\n`);
}

/**
 * writer task, close, remember, and forget: the writer's signals. Checked
 * here first (a session that is not its workspace's writer is refused at once,
 * and a docs task outside its workspace's lane is refused with what to do),
 * then written to the spool, where ingest checks them again.
 */
function writerSignal(argv: string[]): void {
  const [cmd, sub, ...rest] = argv as [string, string, ...string[]];
  const participant = process.env['CALLBOARD_PARTICIPANT'] || null;
  const words = `${cmd} ${sub}`;
  const a = args(rest, {
    'brief-file': { type: 'string' }, repo: { type: 'string' }, track: { type: 'string', multiple: true }, reader: { type: 'string', multiple: true },
    initiative: { type: 'string' }, title: { type: 'string' }, name: { type: 'string' }, branch: { type: 'string' },
    because: { type: 'string' }, kind: { type: 'string' }, topic: { type: 'string' }, replaces: { type: 'string' },
  });
  const v = a.values;
  const problem = (rdb: DB) => writerSignalProblem(rdb, participant ?? undefined);
  const writerOnly = (also?: (rdb: DB) => string | null) => {
    if (!participant) die(`${words}: only a workspace's writer runs this. To change what the writer does, tell it in its session, or: callboard writer ask "<request>"`);
    let rdb: DB;
    try {
      rdb = openDbReadOnly(dbPath());
    } catch {
      return; // Ingest checks it.
    }
    let more: string | null = null;
    // Closed however the check ends, a refusal included: a process that runs many commands (a test's) would keep it open.
    try {
      const caller = resolveCaller();
      const p0 = problem(rdb);
      if (p0 && caller.kind === 'agent') refuseAgent(caller, argv, 'signal', `${words}: ${p0}`);
      try {
        more = also ? also(rdb) : null;
      } catch (e) {
        more = (e as Error).message.replace(/^writer (task|close|memory): /, '');
      }
    } finally {
      rdb.close();
    }
    if (more) die(`${words}: ${more}`);
  };
  // The session it came from: a decision from a session that has since ended decides nothing.
  const launch = process.env['CALLBOARD_LAUNCH'] || null;
  const base = { participant, launch, at: now() };
  if (sub === 'task') {
    const usage = 'usage: writer task W<n> --brief-file F --repo R --reader "<reader and goal>" [--reader ...] [--track <repo>[@rev][:paths] ...] [--initiative I] [--title T] [--name N] [--branch B]';
    const [input] = a.positionals;
    if (!input || v['brief-file'] === undefined || !v.repo) die(usage);
    let brief: string;
    try {
      brief = readFileSync(v['brief-file'], 'utf8');
    } catch (e) {
      die(`cannot read ${v['brief-file']}: ${(e as Error).message}`);
    }
    const abs = (x: string) => resolve(expandHome(x));
    const ask: TaskAsk = {
      input, brief, repo: abs(v.repo), tracks: (v.track ?? []).map((t) => {
        try {
          const x = parseTrack(t);
          return `${abs(x.repo)}${x.rev ? `@${x.rev}` : ''}${x.paths.length ? `:${x.paths.join(',')}` : ''}`;
        } catch (e) {
          die((e as Error).message);
        }
      }), readers: v.reader ?? [], initiative: v.initiative ?? null, title: v.title ?? null, name: v.name ?? null, branch: v.branch ?? null,
    };
    // An origin that cannot be reached is no fault of the request: ingest waits for its answer.
    let unanswered = false;
    writerOnly((rdb) => {
      try {
        checkTaskAsk(rdb, q.participant(rdb, participant!), ask, launchOf(base));
      } catch (e) {
        if (!(e instanceof GithubUnanswered)) throw e;
        unanswered = true;
      }
      return null;
    });
    writeSpool('writer-task', { ...base, ...ask });
    process.stdout.write(`${input}: Callboard adds the docs task on its next pass, plans it from the docs template, and starts it when it is ready; writer status shows it. ` +
      (unanswered ? `origin has not said whether it has the branch ${ask.branch}, so the request waits for its answer, 10 minutes at most. ` : '') +
      'Now update your notes with what this input taught you about the docs, then end your turn.\n');
    return;
  }
  if (sub === 'close') {
    const [input] = a.positionals;
    const because = closingReason(v.because ?? '');
    if (!input || !because) die('usage: writer close W<n> --because "<why nothing needs to change>"');
    if (because.length > REASON_LIMIT) die(`the reason is ${because.length} characters; the limit is ${REASON_LIMIT}. Shorten it: the developer reads it in one line.`);
    writerOnly();
    writeSpool('writer-close', { ...base, input, because });
    process.stdout.write(`${input}: closed on Callboard's next pass, with your reason for the developer. Now update your notes, then end your turn.\n`);
    return;
  }
  if (!v.because?.trim()) die(`${words} needs --because "<what prompted it>": the input, or the developer's own words`);
  if (sub === 'forget') {
    const [note] = a.positionals;
    if (!note || !/^N?\d+$/.test(note)) die('usage: writer forget N<n> --because "<why>"');
    writerOnly();
    writeSpool('writer-memory', { ...base, action: 'forget', replaces: note, because: v.because });
    process.stdout.write(`${note}: removed on Callboard's next pass.\n`);
    return;
  }
  const note = a.positionals.join(' ').trim();
  if (!v.kind || !v.topic || !note) die(`usage: writer remember --kind ${WRITER_KINDS.join('|')} --topic "<topic>" --because "<why>" [--replaces N<n>] "<note>"`);
  if (!isWriterKind(v.kind)) die(`--kind is one of ${WRITER_KINDS.join(', ')}`);
  if (note.length > NOTE_LIMIT) die(`a note is at most ${NOTE_LIMIT} characters: one distilled fact about the docs, not a change's details`);
  writerOnly();
  writeSpool('writer-memory', { ...base, action: 'remember', note_kind: v.kind, topic: v.topic, text: note, because: v.because, replaces: v.replaces ?? null });
  process.stdout.write(`note ${v.replaces ? `${v.replaces} changed` : 'added'} on Callboard's next pass.\n`);
}

/** What the old form of a command or a flag says after the new one. */
const OLD_FORM = 'The old form still works for now; use the new one.';

/** Whether this command has said that --client is now --workspace. */
let clientSaid = false;

/**
 * A workspace was called a client before, and the client command still works
 * as workspace, and says so. The flag --client is read where a command parses
 * its flags (readingClient): only there is it known from the words of an
 * answer or a note.
 */
export function renamedCommand(argv: string[]): { argv: string[]; note: string | null } {
  if (argv[0] !== 'client') return { argv, note: null };
  const named = (cmd: string) => `callboard ${cmd} ${argv[1] ?? ''}`.trimEnd();
  return { argv: ['workspace', ...argv.slice(1)], note: `${named('client')} is now ${named('workspace')}. ${OLD_FORM}` };
}

/** The former names this command was given and has said the new name of. */
let formerSaid = new Set<string>();

/**
 * A workspace by the name it has now, given one a command reads as a
 * workspace: the value of its --workspace, or the word lanes show takes. A
 * former name gives the new one, and says so once on standard error. The
 * arguments themselves are never changed: only the command knows which of
 * them are flags and which are the words of an answer or a note. In a
 * namespaced lane the database is absent and nothing takes a workspace. An
 * agent is told only of its own: another's names are not its to learn.
 */
function calledNow(name: string): string {
  if (process.env[LANE_ENV] !== undefined || !existsSync(dbPath())) return name;
  let db: DB | null = null;
  let now: string | null;
  try {
    // Only read: a session's sandbox may not write Callboard's home. The command itself says what is wrong with a database this cannot read.
    db = io.db ?? openDbReadOnly(dbPath());
    now = workspaceNow(db, name);
    const who = now === null ? null : resolveCaller(db);
    if (now === null || (who?.kind === 'agent' && who.client !== now)) return name;
  } catch {
    return name;
  } finally {
    if (db && db !== io.db) db.close();
  }
  if (!formerSaid.has(name)) process.stderr.write(`callboard: workspace ${name} is now ${now}; use the new name.\n`);
  formerSaid.add(name);
  return now;
}

/** Other words for a command: pref list is pref show, and initiative alone, or with only --workspace, is initiative list. */
function sameCommand(argv: string[]): string[] {
  const [cmd, sub, ...rest] = argv;
  if (cmd === 'pref' && sub === 'list') return [cmd, 'show', ...rest];
  if (cmd === 'initiative' && (sub === undefined || /^--(workspace|client)(=|$)/.test(sub))) return [cmd, 'list', ...argv.slice(1)];
  return argv;
}

export function main(argv: string[], given: CliIo = {}): void {
  try {
    dispatch(argv, given);
  } catch (e) {
    // What needed an answer from tmux stopped there, before it recorded anything on a guess.
    if (e instanceof TmuxTimeout) die(`${e.message}, so this command stopped. See whether tmux answers you, then run it again: callboard attention says since when it has not`);
    throw e;
  }
}

function dispatch(argv: string[], given: CliIo): void {
  io = given;
  acting = null;
  self = null;
  formerSaid = new Set();
  clientSaid = false;
  const renamed = renamedCommand(argv);
  if (renamed.note) process.stderr.write(`callboard: ${renamed.note}\n`);
  argv = laneGate(sameCommand(renamed.argv));
  const [cmd, ...rest] = argv;
  if (!cmd || cmd === 'help' || cmd === '--help' || cmd === '-h') {
    process.stdout.write(USAGE);
    return;
  }
  if (cmd === 'hook') return hookCommand(rest);
  if (cmd === 'statusline') {
    // Must never fail the harness: what the profile's own status line prints, or nothing.
    const a = parseArgs({ args: rest, options: { launch: { type: 'string' } }, allowPositionals: true, strict: false });
    let stdin = '';
    try {
      stdin = stdinText();
    } catch {
      /* no input */
    }
    process.stdout.write(statuslineCommand(typeof a.values.launch === 'string' ? a.values.launch : null, stdin));
    return;
  }
  if (cmd === 'notify-run') return runNotify();

  // Agent signals go through the spool so a sandboxed agent never opens the database.
  if (cmd === 'submit') {
    const a = args(rest, { task: { type: 'string' }, revision: { type: 'string' }, input: { type: 'string', multiple: true }, note: { type: 'string' }, plan: { type: 'boolean' }, 'rebase-of': { type: 'string' }, as: { type: 'string' } });
    if (!a.values.task || !a.values.revision) die('submit needs --task and --revision');
    // HEAD, @, HEAD~1, and the like mean what they mean in the sender's
    // checkout, so the revision is resolved here, not where Callboard runs.
    const at = resolveRevision(process.cwd(), a.values.revision);
    const rebaseOf = a.values['rebase-of'] !== undefined ? resolveRevision(process.cwd(), a.values['rebase-of']).commit : null;
    // The thread's length now, not when Callboard's pass reads this: a round
    // signed in between comes after the submission.
    let threadRounds: ReturnType<typeof readThreadCounts>;
    try {
      threadRounds = readThreadCounts(process.cwd());
    } catch (e) {
      // Without the count, a round signed before Callboard reads this would be taken for one before it.
      die(`cannot count the review rounds before this submission: ${(e as Error).message}; fix that, then submit again`);
    }
    const name = writeSpool('submit', {
      task: a.values.task, revision: a.values.revision, commit: at.commit, git_common_dir: at.commonDir, inputs: a.values.input ?? [], note: a.values.note ?? '', plan: a.values.plan ?? false, rebase_of: rebaseOf,
      thread_rounds: threadRounds,
      participant: process.env['CALLBOARD_PARTICIPANT'] ?? null, as: a.values.as ?? null, cwd: process.cwd(),
    });
    const shown = at.commit.startsWith(a.values.revision) ? at.commit.slice(0, 12) : `${a.values.revision} = ${at.commit.slice(0, 12)}`;
    process.stdout.write(`submission of ${shown}${a.values.plan ? ' as a plan' : ''} queued for ${a.values.task} (${name}); Callboard validates it on its next pass\n`);
    const against = checkBase(process.cwd(), a.values.task);
    const ci = ciTask(process.cwd(), a.values.task);
    const nv = needView(process.cwd(), at.commit, against, against, false, ci?.passed);
    process.stdout.write(`${submitCheckLine(at.commit, standingWith(process.cwd(), at.commit, nv), checkCommandAt(process.cwd(), at.commit), nv, a.values.task, ci ? { quick: nv !== null } : null)}\n`);
    return;
  }
  if (cmd === 'check') {
    const a = args(rest, { task: { type: 'string' }, as: { type: 'string' }, quick: { type: 'boolean' }, base: { type: 'string' } });
    if (!a.values.task) die('check needs --task');
    if (a.positionals.length && !a.values.quick) die('end-to-end files go with --quick: the full check runs every one');
    if (a.values.base !== undefined && !a.values.quick) die('--base goes with --quick: the full check runs everything, whatever the base');
    const by = process.env['CALLBOARD_PARTICIPANT'] || a.values.as || null;
    const cwd = process.cwd();
    const plan = checkPlan(cwd, a.values.task, a.values.quick === true, a.values.base ?? checkBase(cwd, a.values.task), a.positionals);
    let running: Promise<CheckRecord>;
    try {
      running = runCheck({ cwd, task: a.values.task, by, echo: (chunk) => process.stdout.write(chunk), ...plan }, (s) => {
        const what = s.scope.kind === 'quick' ? `, ${needWords(s.scope).replace(/^the /, '')}${s.scope.ci ? '' : ", which this commit's change needs"}` : plan.map ? ', recording a coverage map of the end-to-end files' : '';
        process.stdout.write(`callboard check: running \`${s.command}\` on ${s.commit.slice(0, 12)}${what}; its output also goes to ${s.log}\n`);
      });
    } catch (e) {
      die((e as Error).message);
    }
    void running.then((r) => {
      process.stdout.write(`\ncallboard check: recorded for ${r.commit.slice(0, 12)}: ${describeRun(r)}\n`);
      if (r.result === 'stopped') process.stdout.write('callboard check: a stopped run is neither a pass nor a failure: an earlier result of this commit stands\n');
      if (r.map) process.stdout.write('callboard check: kept the coverage map of the end-to-end files for this commit\'s code; a quick check of a change from it runs only the end-to-end files that ran the changed code\n');
      else if (r.partial) process.stdout.write(`callboard check: this run does not cover the commit: it left out what its log names; ${RUN_WHOLE.replace('run it', 'run it again')}\n`);
      else if (plan.map && r.result === 'pass' && r.clean) process.stdout.write('callboard check: the run wrote no coverage map, so changes from this code still need the full check wherever they touch mapped code\n');
      if (!r.clean) process.stdout.write('callboard check: a run on a tree that was not clean does not count for the commit; commit or remove the changes and run it again\n');
      process.exitCode = r.result === 'pass' ? 0 : (r.exit || 1);
    }, (e: Error) => {
      process.stderr.write(`callboard check: ${e.message}\n`);
      process.exitCode = 1;
    });
    return;
  }
  if (cmd === 'ask') {
    const a = args(rest, { task: { type: 'string' }, as: { type: 'string' }, kind: { type: 'string' }, file: { type: 'string', multiple: true }, title: { type: 'string' }, workspace: { type: 'string' }, withdraw: { type: 'boolean' }, note: { type: 'string' }, context: { type: 'string' }, 'context-file': { type: 'string' } });
    const text = a.positionals.join(' ').trim();
    if (a.values.note !== undefined && !a.values.withdraw) die('--note goes with --withdraw: why the question no longer needs an answer');
    if (a.values.withdraw && (a.values.context ?? a.values['context-file']) !== undefined) die('--context goes with a question: why you take one back goes in --note');
    if (a.values.withdraw) return withdrawAsked(a.values, text);
    const context = () => askedWith(a.values.context, a.values['context-file']);
    if (!a.values.task) return askAsDelegateCli(a.values, text, context);
    if (a.values.workspace !== undefined) die('--workspace goes with a delegate\'s question that names no task: a task names its own workspace');
    if (!text) die('ask needs --task and the question text');
    if ((a.values.file ?? []).length > 1) die('--file names one file: the PR body');
    const file = a.values.file?.[0];
    const kind = a.values.kind;
    if (kind !== undefined && !isQuestionKind(kind)) die(`--kind is ${QUESTION_KINDS.join(' or ')}, not "${kind}"; leave it out for a plain question`);
    if (kind && !file) die(`--kind ${kind} needs --file <path>: the file the developer reviews`);
    if (file && !kind) die('--file goes with --kind pr-body; a delegate\'s question that names no task (ask --as A, without --task) carries files too');
    const title = a.values.title?.replace(/\s+/g, ' ').trim();
    if (a.values.title !== undefined && !kind) die('--title goes with --kind pr-body: the title of the PR the body is for');
    if (kind === 'pr-body' && !title) die('--kind pr-body needs --title "<the PR title>": the developer approves the title with the body, and Callboard opens the PR with both');
    if (title && title.length > 256) die(`the title is ${title.length} characters; GitHub takes at most 256`);
    let doc: { path: string; text: string } | null = null;
    // Read now: the developer reviews the file as it is when the question is raised.
    if (file) doc = readAsked(file);
    // The developer reads the text's opening first, and may read no more: the author fixes it now, not they.
    const problems = kind === 'pr-body' && doc ? prTextProblems(doc.text) : [];
    if (problems.length) die(`${problems.join(' ')} Then ask again.`);
    writeSpool('ask', { task: a.values.task, text, context: context(), participant: process.env['CALLBOARD_PARTICIPANT'] ?? null, launch: process.env['CALLBOARD_LAUNCH'] || null, as: a.values.as ?? null, ...(kind ? { question_kind: kind, doc, title } : {}) });
    process.stdout.write(`question queued for the developer on ${a.values.task}. ${doc ? `Callboard keeps a copy of ${doc.path} as it is now; later edits to the file do not reach the developer. ` : ''}Stop and wait for the answer: Callboard delivers it to a session it launched; in any other session, the developer replies there.\n`);
    return;
  }

  if (cmd === 'done') {
    const a = args(rest, { task: { type: 'string' }, outcome: { type: 'string' }, 'note-file': { type: 'string' }, as: { type: 'string' } });
    if (!a.values.task || !a.values['note-file']) die('done needs --task and --note-file <report>');
    const outcome = a.values.outcome ?? 'done';
    if (!isReportOutcome(outcome)) die(`--outcome is ${REPORT_OUTCOMES.join(' or ')}, not "${outcome}". no-go means you could not do the chore`);
    let text: string;
    try {
      text = readFileSync(a.values['note-file'], 'utf8');
    } catch (e) {
      die(`cannot read the report: ${(e as Error).message}`);
    }
    if (!text.trim()) die('the report is empty: state the result, what you did, the evidence, what you did not do, and the skills you used');
    const size = Buffer.byteLength(text);
    if (size > REPORT_LIMIT) die(`the report is ${size} bytes; the limit is ${REPORT_LIMIT}. Shorten it.`);
    const name = writeSpool('done', { task: a.values.task, outcome, text, participant: process.env['CALLBOARD_PARTICIPANT'] ?? null, as: a.values.as ?? null, at: now() });
    process.stdout.write(`${outcome} report queued for ${a.values.task} (${name}); Callboard validates it on its next pass and shows the task as ${outcome === 'no-go' ? 'a no-go' : 'finished'}. Stop here: the developer reads the report and closes the task.\n`);
    return;
  }

  if (cmd === 'handoff-note') {
    const a = args(rest, { task: { type: 'string' }, file: { type: 'string' }, as: { type: 'string' } });
    if (!a.values.task || !a.values.file) die('handoff-note needs --task and --file <note>');
    let text: string;
    try {
      text = a.values.file === '-' ? stdinText() : readFileSync(a.values.file, 'utf8');
    } catch (e) {
      die(`cannot read the note: ${(e as Error).message}`);
    }
    if (!text.trim()) die('the note is empty: say where you are, what is committed and what is not, what you were about to do, what you wait on, and what to check first');
    const size = Buffer.byteLength(text);
    if (size > HANDOFF_NOTE_LIMIT) die(`the note is ${size} bytes; the limit is ${HANDOFF_NOTE_LIMIT}. Shorten it.`);
    const name = writeSpool('handoff-note', { task: a.values.task, text, participant: process.env['CALLBOARD_PARTICIPANT'] ?? null, launch: process.env['CALLBOARD_LAUNCH'] || null, as: a.values.as ?? null, at: now() });
    process.stdout.write(`handoff note queued for ${a.values.task} (${name}). If the task is being parked, stop here: Callboard ends this session once every note is in.\n`);
    return;
  }

  if (cmd === 'message' && rest[0] === 'send') {
    const a = args(rest.slice(1), { task: { type: 'string' }, to: { type: 'string' }, file: { type: 'string' } });
    const usage = 'usage: message send --task <your task> --to <task>.<role> "<text>" | --file F';
    const from = process.env['CALLBOARD_PARTICIPANT'];
    if (!from) die('message send is a session\'s signal: from your own shell, type into the session yourself, or have a delegate use callboard say --as <agent>');
    if (!a.values.task || !a.values.to) die(usage);
    const words = a.positionals.join(' ');
    if (a.values.file !== undefined && words.trim()) die('give the text or --file, not both');
    let text = words;
    if (a.values.file !== undefined) {
      try {
        text = a.values.file === '-' ? stdinText() : readFileSync(a.values.file, 'utf8');
      } catch (e) {
        die(`cannot read ${a.values.file}: ${(e as Error).message}`);
      }
    }
    const bad = messageTextRefusal(text);
    if (bad) die(`message send: ${bad}. ${usage}`);
    // Outside a lane the database is there to read: a message that cannot go is refused now, not at the next pass.
    if (process.env[LANE_ENV] === undefined && existsSync(dbPath())) {
      const db = openDbReadOnly(dbPath());
      try {
        const r = messageTarget(db, a.values.task, a.values.to);
        if ('refuse' in r) die(`message send: ${r.refuse}`);
      } finally {
        db.close();
      }
    }
    writeSpool('message', { task: a.values.task, participant: from, launch: process.env['CALLBOARD_LAUNCH'] || null, to: a.values.to, text: text.trim(), at: now() });
    process.stdout.write(`message to ${a.values.to} queued: the developer, or an agent they let do it, approves it before Callboard delivers it, and you are told when it is delivered or declined. Keep working: do not wait for it.\n`);
    return;
  }

  // Run by agents before they push, possibly from a sandbox that may not write Callboard's home: it only reads.
  if (cmd === 'private-check') {
    const a = args(rest, { task: { type: 'string' }, file: { type: 'string', multiple: true } });
    if (!a.values.task) die('usage: private-check --task T [--file PATH]...');
    const caller = resolveCaller();
    if (caller.kind === 'agent' && a.values.task !== caller.task) {
      refuseAgent(caller, argv, 'read', `private-check: a session checks only its own task, ${caller.task}; run it again with --task ${caller.task}`);
    }
    let rdb: DB;
    try {
      rdb = openDbReadOnly(dbPath());
    } catch (e) {
      die(`cannot read Callboard's database to check for private names: ${(e as Error).message}`);
    }
    io.opened?.push(rdb);
    const t = q.task(rdb, a.values.task);
    if (!t) die(`no task ${a.values.task}`);
    const r = privateCheck(rdb, t, process.cwd(), (a.values.file ?? []).map((f) => resolve(f)));
    process.stdout.write(`${r.text}\n`);
    process.exitCode = r.code;
    return;
  }

  // Reads the repository's journal; in the developer's own shell, also the PR numbers Callboard recorded, when its database is there.
  if (cmd === 'journal') {
    const a = args(rest, { status: { type: 'string' }, repo: { type: 'string' } });
    const repo = resolve(expandHome(a.values.repo ?? '.'));
    const r = journalCommand(repo, a.values.status, resolveCaller().kind === 'developer' ? recordedPrs(repo) : undefined);
    if (r.out) process.stdout.write(`${r.out}\n`);
    if (r.err) process.stderr.write(`${r.err}\n`);
    process.exitCode = r.code;
    return;
  }

  if (cmd === 'idea' && rest[0] === 'propose') {
    const a = args(rest.slice(1), { task: { type: 'string' }, 'note-file': { type: 'string' }, as: { type: 'string' } });
    const title = a.positionals.join(' ').replace(/\s+/g, ' ').trim();
    if (!a.values.task || !title) die('usage: idea propose --task T "<title>" [--note-file F]: work you think should be done later, outside this task');
    if (title.length > 200) die(`the title is ${title.length} characters; say in one line of at most 200 what the idea does for the developer, and put the rest in --note-file`);
    let note: string | null = null;
    if (a.values['note-file'] !== undefined) {
      try {
        note = readFileSync(a.values['note-file'], 'utf8');
      } catch (e) {
        die(`cannot read the note: ${(e as Error).message}`);
      }
      if (Buffer.byteLength(note) > IDEA_NOTE_LIMIT) die(`the note is ${Buffer.byteLength(note)} bytes; the limit is ${IDEA_NOTE_LIMIT}. Shorten it.`);
    }
    writeSpool('idea', { task: a.values.task, title, note, participant: process.env['CALLBOARD_PARTICIPANT'] ?? null, as: a.values.as ?? null });
    process.stdout.write(`idea "${title}" proposed from ${a.values.task}; Callboard adds it to the developer's ideas on its next pass, for the developer to accept or drop. Keep working on ${a.values.task}, and leave this out of the PR body.\n`);
    return;
  }

  if (cmd === 'pr' && !PR_SUBS.includes(rest[0] ?? '')) {
    const a = args(rest, { task: { type: 'string' }, url: { type: 'string' }, as: { type: 'string' } });
    if (!a.values.task || !a.values.url) die('pr needs --task and --url <the pull request URL>');
    const name = writeSpool('pr', { task: a.values.task, url: a.values.url, participant: process.env['CALLBOARD_PARTICIPANT'] ?? null, as: a.values.as ?? null });
    process.stdout.write(`PR ${a.values.url} queued for ${a.values.task} (${name}); Callboard records it on its next pass and watches it from then on\n`);
    return;
  }

  if (cmd === 'derive' && !['list', 'accept', 'reject'].includes(rest[0] ?? '')) {
    const a = args(rest, {
      task: { type: 'string' }, repo: { type: 'string' }, branch: { type: 'string' }, base: { type: 'string' }, title: { type: 'string' },
      note: { type: 'string' }, 'note-file': { type: 'string' }, input: { type: 'string', multiple: true }, as: { type: 'string' },
    });
    if (!a.values.task || !a.values.repo || !a.values.branch) die('derive needs --task, --repo, and --branch');
    const note = a.values['note-file'] ? readFileSync(a.values['note-file'], 'utf8') : (a.values.note ?? '');
    if (!note.trim()) die('derive needs --note or --note-file: the note and inputs are all the new author receives');
    // Inputs are copied now, so the new author reads what this author meant.
    const inputs = (a.values.input ?? []).map((p) => ({ path: p, text: readFileSync(resolve(p), 'utf8') }));
    const size = Buffer.byteLength(note) + inputs.reduce((n, i) => n + Buffer.byteLength(i.text), 0);
    if (size > HANDOFF_LIMIT) die(`the note and inputs are ${size} bytes; the limit is ${HANDOFF_LIMIT}. Name fewer or smaller files.`);
    writeSpool('derive', {
      task: a.values.task, repo: resolve(expandHome(a.values.repo)), branch: a.values.branch, base: a.values.base ?? '', title: a.values.title ?? '',
      note, inputs, participant: process.env['CALLBOARD_PARTICIPANT'] ?? null, as: a.values.as ?? null,
    });
    process.stdout.write(`handoff to ${a.values.branch} in ${a.values.repo} queued for ${a.values.task}. Callboard starts it when the repo is in scope and asks the developer otherwise. Keep working on ${a.values.task}.\n`);
    return;
  }

  // The advisor's signals, and an author's answer to it: through the spool, like every signal.
  if ((cmd === 'advisor' && ['ask', 'answer', 'propose', 'remember', 'forget', 'decline', 'reply', 'checked', 'settle'].includes(rest[0] ?? '')) || (cmd === 'briefing' && (rest[0] === 'submit' || rest[0] === 'docs'))) {
    return advisorSignal(argv);
  }
  if (cmd === 'stack' && (rest[0] === 'submit' || rest[0] === 'same')) return stackSignal(argv);
  // The writer's signals: through the spool, like every signal.
  if (cmd === 'writer' && ['task', 'close', 'remember', 'forget'].includes(rest[0] ?? '')) {
    return writerSignal(argv);
  }

  const db = io.db ?? openOwn();
  const c = ctx(db);
  const say = (s: string) => process.stdout.write(`${s}\n`);
  finishRenameFirst(db, argv);

  switch (cmd) {
    case 'workspace': {
      const [sub, name] = rest;
      if (sub === 'list') {
        for (const r of all<Record<string, string | null>>(db, 'SELECT * FROM clients ORDER BY name')) {
          const former = formerNames(db, r['name']!);
          say(`${r['name']}: claude=${r['claude_profile'] ?? '-'} codex=${r['codex_profile'] ?? '-'}${r['fake_profile'] ? ` fake=${r['fake_profile']}` : ''}${former.length ? ` (formerly ${former.join(', ')})` : ''}`);
        }
        return;
      }
      if (sub === 'rename') {
        const a = args(rest.slice(1), {});
        const [from, to, extra] = a.positionals;
        if (!from || to === undefined || extra !== undefined) die('usage: workspace rename <old> <new>');
        renameCommand(c, from, to, say);
        return;
      }
      if (sub === 'forget') {
        const a = args(rest.slice(1), {});
        const [old, extra] = a.positionals;
        if (!old || extra !== undefined) die('usage: workspace forget <old name>');
        const now = workspaceNow(db, old);
        if (!now) die(q.client(db, old) ? `${old} is a workspace, not a former name of one` : `${old} is not a former name of a workspace`);
        run(db, 'DELETE FROM former_workspaces WHERE name = ?', old);
        logEvent(db, 'workspace-forgotten', `${old} no longer names workspace ${now}`);
        say(`the name ${old} is free: --workspace ${shellWord(old)} no longer goes to ${now}, and a workspace may take it`);
        return;
      }
      if (sub !== 'set' || !name) die('usage: workspace set <name> [--claude DIR] [--codex DIR] [--fake DIR] | workspace rename <old> <new> | workspace forget <old> | workspace list');
      const a = args(rest.slice(2), { claude: { type: 'string' }, codex: { type: 'string' }, fake: { type: 'string' } });
      const norm = (v: string | undefined) => (v ? resolve(expandHome(v)) : null);
      // A script that still has the old name would make a second workspace, empty, and fill it. Looked at and saved in one
      // transaction: a rename that came between would leave the name free of both.
      const refused = tx(db, () => {
        const nowCalled = workspaceNow(db, name);
        if (nowCalled) return `${name} was renamed to ${nowCalled}: use callboard workspace set ${shellWord(nowCalled)}. To make a new workspace ${name}, free the name first: callboard workspace forget ${shellWord(name)}`;
        // One that exists keeps its name, however odd.
        const problem = q.client(db, name) ? null : newWorkspaceProblem(db, name);
        if (problem) return problem;
        pausePoint('workspace-checked');
        run(db, `INSERT INTO clients (name, claude_profile, codex_profile, fake_profile) VALUES (?, ?, ?, ?)
                 ON CONFLICT(name) DO UPDATE SET claude_profile = COALESCE(excluded.claude_profile, claude_profile),
                 codex_profile = COALESCE(excluded.codex_profile, codex_profile), fake_profile = COALESCE(excluded.fake_profile, fake_profile)`,
          name, norm(a.values.claude), norm(a.values.codex), norm(a.values.fake));
        return null;
      });
      if (refused) die(refused);
      assignColors(db);
      say(`workspace ${name} saved`);
      return;
    }
    case 'initiative': {
      const [sub, id] = rest;
      if (sub === 'list') {
        const a = args(rest.slice(1), { workspace: { type: 'string' } });
        if (a.values.workspace !== undefined && !q.client(db, a.values.workspace)) die(`no workspace ${a.values.workspace}`);
        const list = visibleInitiatives(db, a.values.workspace);
        if (!list.length) {
          say(`No active initiatives${a.values.workspace ? ` for workspace ${a.values.workspace}` : ''}. Add one: callboard initiative add <id> --workspace W --name N [--repo PATH]`);
          return;
        }
        const open = (ini: string) => one<{ n: number }>(db, 'SELECT COUNT(*) AS n FROM tasks WHERE initiative_id = ? AND closed_at IS NULL', ini)!.n;
        const rows = list.map((i) => [i.id, i.name, i.client, i.delivery ? 'delivery on' : 'shadow', plural(open(i.id), 'open task')]);
        const w = [0, 1, 2, 3].map((k) => Math.max(...rows.map((r) => r[k]!.length)));
        for (const r of rows) say(r.map((x, k) => (k < 4 ? x.padEnd(w[k]!) : x)).join('  '));
        return;
      }
      if (!id) die('usage: initiative list [--workspace W] | initiative add|edit|archive|reopen|progress|scope <id> ...');
      if (sub === 'add') {
        const a = args(rest.slice(2), { workspace: { type: 'string' }, name: { type: 'string' }, goal: { type: 'string' }, repo: { type: 'string', multiple: true }, delivery: { type: 'string' } });
        if (!a.values.workspace || !q.client(db, a.values.workspace)) die(`initiative add needs --workspace naming a configured workspace`);
        if (q.initiative(db, id)) die(`initiative ${id} exists already; pick another id, or see it with callboard initiative list`);
        const flag = a.values.delivery;
        if (flag !== undefined && flag !== 'on' && flag !== 'off') die(`--delivery is on or off, not "${flag}"; leave it out to use delivery.default (callboard pref show --workspace ${a.values.workspace})`);
        // --delivery decides for this initiative; otherwise delivery.default, read now and never again.
        const chosen = flag !== undefined ? { on: flag === 'on', from: 'flag' } : deliveryDefault(db, a.values.workspace!);
        tx(db, () => {
          run(db, 'INSERT INTO initiatives (id, name, client, goal, delivery, created_at) VALUES (?, ?, ?, ?, ?, ?)', id, a.values.name ?? id, a.values.workspace!, a.values.goal ?? '', chosen.on ? 1 : 0, now());
          // The delivery it starts with, and why, in the event log beside each later delivery on|off.
          logEvent(db, 'delivery', `delivery ${chosen.on ? 'on' : 'off'} for ${id} when it was added (${chosen.from === 'flag' ? '--delivery' : `delivery.default, ${chosen.from}`})`);
          for (const r of a.values.repo ?? []) {
            const root = repoRoot(resolve(r));
            run(db, 'INSERT INTO repos (initiative_id, path) VALUES (?, ?)', id, root);
            // The owner of an initiative repo is in scope: its other repos are the same organization.
            const remote = remoteOf(root);
            if (remote) addScope(db, id, ownerOf(remote));
          }
        });
        const why = chosen.from === 'flag' ? `--delivery ${flag}`
          : chosen.from === 'default' ? 'the default'
          : chosen.from === 'global' ? 'delivery.default, set globally'
          : `delivery.default for ${chosen.from}`;
        say(chosen.on
          ? `initiative ${id} added, delivery on (${why}; callboard delivery off ${id} keeps prompts for you to paste)`
          : `initiative ${id} added, delivery off: Callboard predicts and you paste its prompts (${why}; callboard delivery on ${id} turns delivery on)`);
        const sc = scopeOf(db, id);
        say(`scope for derived tasks: ${sc.length ? sc.join(', ') : 'only the initiative repos'} (change with: callboard initiative scope ${id} add|rm ...)`);
        return;
      }
      // The advisor's own initiative is Callboard's: it is never archived, reopened, or given progress or scope.
      if (q.initiative(db, id)?.lifecycle === ADVISOR_LIFECYCLE) die(`${id} holds a workspace's advisor, not your work; see it with callboard advisor status`);
      if (q.initiative(db, id)?.lifecycle === WRITER_LIFECYCLE) die(`${id} holds a workspace's writer, not your work; see it with callboard writer status`);
      if (sub === 'edit') {
        const a = args(rest.slice(2), { name: { type: 'string' }, goal: { type: 'string' } });
        if (a.positionals.length || (a.values.name === undefined && a.values.goal === undefined)) die('usage: initiative edit <id> [--name N] [--goal G] (--goal "" clears the goal)');
        if (!q.initiative(db, id)) noInitiative(db, id);
        try {
          say(editInitiative(db, id, a.values));
        } catch (e) {
          die((e as Error).message);
        }
        return;
      }
      if (sub === 'archive') {
        if (!q.initiative(db, id)) noInitiative(db, id);
        const a = args(rest.slice(2), { 'close-tasks': { type: 'boolean' }, force: { type: 'boolean' } });
        const open = q.tasksOf(db, id).filter((t) => !t.closed_at);
        if (open.length && !a.values['close-tasks']) {
          say(`refused: initiative ${id} has ${open.length} open task(s):`);
          for (const t of open) say(`  ${t.id}  ${t.title || t.branch}: ${describePrediction(taskSnapshot(c, t).prediction)}`);
          die(`close them with callboard close <task> [--abandon --reason TEXT], or pass --close-tasks`);
        }
        if (open.length) {
          freshenSessions(c);
          // The same refusals as callboard close, all checked before any task closes.
          const refused = open.flatMap((t) => closeRefusals(c, t, { force: a.values.force }));
          if (refused.length) {
            for (const x of refused) say(`refused: ${x}`);
            die(`initiative ${id} not archived; no task was closed`);
          }
          // A task can change while earlier ones shut down: each close is honored.
          const failed = open.filter((t) => !runClose(c, t.id, { force: a.values.force }, say)).map((t) => t.id);
          const still = q.tasksOf(db, id).filter((t) => !t.closed_at).map((t) => t.id);
          if (failed.length || still.length) {
            const closed = open.filter((t) => !still.includes(t.id)).map((t) => t.id);
            die(`initiative ${id} not archived; still open: ${[...new Set([...failed, ...still])].join(', ')}${closed.length ? `; closed: ${closed.join(', ')}` : ''}`);
          }
        }
        run(db, "UPDATE initiatives SET lifecycle = 'archived' WHERE id = ?", id);
        logEvent(db, 'archive', `initiative ${id} archived${open.length ? ` after closing ${open.map((t) => t.id).join(', ')}` : ''}`);
        say(`initiative ${id} archived`);
        return;
      }
      if (sub === 'reopen') {
        if (!q.initiative(db, id)) noInitiative(db, id);
        run(db, "UPDATE initiatives SET lifecycle = 'active' WHERE id = ?", id);
        say(`initiative ${id} reopened`);
        return;
      }
      if (sub === 'progress') {
        if (!q.initiative(db, id)) noInitiative(db, id);
        run(db, 'UPDATE initiatives SET progress = ?, progress_at = ? WHERE id = ?', rest.slice(2).join(' '), now(), id);
        say('progress noted');
        return;
      }
      if (sub === 'scope') {
        if (!q.initiative(db, id)) noInitiative(db, id);
        const [op, raw] = rest.slice(2);
        if (op === 'add' || op === 'rm') {
          const pattern = normalizePattern(raw ?? '');
          if (!pattern) die('scope entries look like github.com/<owner> or github.com/<owner>/<repo>');
          if (op === 'add') addScope(db, id, pattern);
          else {
            run(db, 'DELETE FROM scope WHERE initiative_id = ? AND pattern = ?', id, pattern);
            logEvent(db, 'scope', `${pattern} removed from the scope of ${id}`);
          }
        } else if (op) die('usage: initiative scope <id> [add|rm <owner-or-repo>]');
        const repos = all<{ path: string }>(db, 'SELECT path FROM repos WHERE initiative_id = ? ORDER BY path', id).map((r) => r.path);
        say(`scope of ${id}: ${[...scopeOf(db, id), ...repos].join(', ') || '(empty)'}`);
        return;
      }
      die('usage: initiative list [--workspace W] | initiative add|edit|archive|reopen|progress|scope <id> ...');
    }
    case 'delivery': {
      const [mode, id] = rest;
      if ((mode !== 'on' && mode !== 'off') || !id) die('usage: delivery on|off <initiative>');
      if (!q.initiative(db, id)) noInitiative(db, id);
      run(db, 'UPDATE initiatives SET delivery = ? WHERE id = ?', mode === 'on' ? 1 : 0, id);
      logEvent(db, 'delivery', `delivery turned ${mode} for ${id}`);
      say(`delivery ${mode} for ${id}`);
      return;
    }
    case 'task': {
      const [sub, ini] = rest;
      if (sub === 'after') {
        const a = args(rest.slice(1), { clear: { type: 'boolean' } });
        const [id, other, ...extra] = a.positionals;
        if (!id || extra.length || (!a.values.clear && !other)) die('usage: task after <task> <other> | task after <task> --clear [<other>]');
        if (!q.task(db, id)) die(`no task ${id}`);
        try {
          say(a.values.clear ? clearAfter(db, id, other ?? null) : addAfter(db, id, other!));
        } catch (e) {
          die((e as Error).message);
        }
        return;
      }
      if (sub === 'move') {
        const [id, at, other, ...extra] = rest.slice(1);
        const to: QueuePlace | null = at === 'first' || at === 'last' ? (other ? null : { at }) : (at === 'before' || at === 'behind') && other ? { at, other } : null;
        if (!id || !to || extra.length) die('usage: task move <task> first|last | task move <task> before|behind <other>');
        try {
          say(moveTask(c, id, to));
        } catch (e) {
          die((e as Error).message);
        }
        return;
      }
      if (sub === 'later') {
        const a = args(rest.slice(1), { for: { type: 'string', multiple: true }, workspace: { type: 'string' } });
        const only = a.values.for ?? [];
        if (only.length > 1 || (a.positionals.length ? a.values.workspace !== undefined : only.length)) die('usage: task later [--workspace W] | task later <task>... [--for <other>]');
        const ws = knownWorkspace(db, a.values.workspace);
        try {
          for (const l of a.positionals.length ? makeLater(c, a.positionals, only[0]) : waitsList(db, ws)) say(l);
        } catch (e) {
          die((e as Error).message);
        }
        return;
      }
      if (sub === 'hold' || sub === 'unhold') {
        const [id, ...extra] = rest.slice(1);
        if (!id || extra.length) die(`usage: task ${sub} <task>`);
        if (!q.task(db, id)) die(`no task ${id}`);
        try {
          say(setHeld(db, id, sub === 'hold'));
        } catch (e) {
          die((e as Error).message);
        }
        return;
      }
      if (sub === 'brief') {
        const a = args(rest.slice(1), { brief: { type: 'string' }, 'brief-file': { type: 'string' } });
        const [id, ...extra] = a.positionals;
        if (!id || extra.length || (a.values.brief === undefined) === (a.values['brief-file'] === undefined)) die('usage: task brief <task> --brief-file F (- reads stdin) | task brief <task> --brief TEXT');
        if (!q.task(db, id)) die(`no task ${id}`);
        // Read before the try: a brief that cannot be read exits with its own message.
        const brief = a.values.brief ?? readBrief(a.values['brief-file']!);
        try {
          say(setBrief(db, id, brief));
        } catch (e) {
          die((e as Error).message);
        }
        return;
      }
      if (sub === 'title') {
        const [id, ...words] = rest.slice(1);
        if (!id || !words.length) die('usage: task title <task> "<one-sentence tagline of what the task does>"');
        if (!q.task(db, id)) die(`no task ${id}`);
        try {
          say(setTitle(db, id, words.join(' ')));
        } catch (e) {
          die((e as Error).message);
        }
        return;
      }
      if (sub === 'name') {
        const a = args(rest.slice(1), { clear: { type: 'boolean' } });
        const [id, ...words] = a.positionals;
        if (!id || (a.values.clear ? words.length : !words.length)) die(`usage: task name <task> "<two to four words, at most ${NAME_MAX} characters>" | task name <task> --clear`);
        if (!q.task(db, id)) die(`no task ${id}`);
        try {
          say(setName(db, id, a.values.clear ? '' : words.join(' '), byWhom(acting)));
        } catch (e) {
          die((e as Error).message);
        }
        return;
      }
      if (sub === 'skills-off' || sub === 'plugins-off') {
        const a = args(rest.slice(1), { clear: { type: 'boolean' } });
        const [id, ...names] = a.positionals;
        const what = sub === 'skills-off' ? '<skill>' : '<name@marketplace>';
        if (!id || (a.values.clear ? names.length : !names.length)) die(`usage: task ${sub} <task> ${what}... | task ${sub} <task> --clear`);
        if (!q.task(db, id)) die(`no task ${id}`);
        try {
          say(setSwitches(db, id, sub === 'skills-off' ? 'skills' : 'plugins', a.values.clear ? [] : names));
        } catch (e) {
          die((e as Error).message);
        }
        return;
      }
      if (sub === 'discard') {
        const [id, ...extra] = rest.slice(1);
        if (!id || extra.length) die('usage: task discard <task>');
        if (!q.task(db, id)) die(`no task ${id}`);
        try {
          say(discardTask(db, id));
        } catch (e) {
          die((e as Error).message);
        }
        return;
      }
      if (sub !== 'add' || !ini) die('usage: task add <initiative> [--repo PATH] [--branch B] ... | task after|move|later|hold|unhold|brief|title|name|skills-off|plugins-off|discard <task> ... (see callboard help)');
      taskAdd(db, ini, rest.slice(2), say);
      return;
    }
    case 'schedule':
      return scheduleCommand(db, rest, say);
    case 'idea':
      return ideaCommand(db, rest, say);
    case 'template': {
      const [sub, name] = rest;
      if (sub === 'list') {
        for (const t of listTemplates(db)) {
          say(`${t.name.padEnd(12)} ${shapeOf(t.template).padEnd(5)} ${describeTemplate(t.template)}${t.builtin ? (t.saved ? '  (built in, saved over)' : '  (built in)') : ''}`);
        }
        return;
      }
      if (sub !== 'set' || !name) die('usage: template set <name> --author H --reviewer H ... | template set <name> --worker H ... | template list');
      const a = args(rest.slice(2), {
        author: { type: 'string' }, reviewer: { type: 'string' }, worker: { type: 'string' },
        'author-model': { type: 'string' }, 'reviewer-model': { type: 'string' }, 'worker-model': { type: 'string' },
        'author-permission': { type: 'string' }, 'reviewer-permission': { type: 'string' }, 'worker-permission': { type: 'string' },
      });
      const v = a.values;
      const pairFlags = Object.keys(v).filter((k) => k.startsWith('author') || k.startsWith('reviewer'));
      const soloFlags = Object.keys(v).filter((k) => k.startsWith('worker'));
      if (pairFlags.length && soloFlags.length) die(`a template has either a worker or an author and a reviewer: --${soloFlags[0]} does not go with --${pairFlags[0]}`);
      if (soloFlags.length && !v.worker) die('a solo template needs --worker <harness>');
      for (const h of [v.author, v.reviewer, v.worker]) if (h && roleHarnessProblem(h)) die(roleHarnessProblem(h)!);
      const t: Template = soloFlags.length
        ? { worker: { harness: v.worker as HarnessName, model: v['worker-model'] ?? '', permission: v['worker-permission'] ?? '' } }
        : {
          author: { harness: (v.author ?? 'claude') as HarnessName, model: v['author-model'] ?? '', permission: v['author-permission'] ?? '' },
          reviewer: { harness: (v.reviewer ?? 'codex') as HarnessName, model: v['reviewer-model'] ?? '', permission: v['reviewer-permission'] ?? '' },
        };
      try {
        saveTemplate(db, name, t);
      } catch (e) {
        die((e as Error).message);
      }
      say(`template ${name} saved (${shapeOf(t)}): ${describeTemplate(getTemplate(db, name))}`);
      return;
    }
    case 'pref': {
      const [sub, ...more] = rest;
      if (sub !== 'set' && sub !== 'unset' && sub !== 'add' && sub !== 'remove' && sub !== 'show' && sub !== 'keep' && sub !== 'confirm') die('usage: pref set|unset|add|remove|keep|confirm|show (see callboard help)');
      const a = args(more, { workspace: { type: 'string' }, initiative: { type: 'string' }, repo: { type: 'string' }, for: { type: 'string' }, because: { type: 'string' }, revisit: { type: 'string' } });
      const v = a.values;
      // A repository's preferences are a workspace's own, so --workspace goes with --repo and names no layer then.
      const layers = (['workspace', 'initiative', 'repo'] as const).filter((k) => v[k] !== undefined && !(k === 'workspace' && v.repo !== undefined));
      if (layers.length + (v.for !== undefined ? 1 : 0) > 1) die('name one of --workspace, --initiative, --repo, or --for');
      if (v.workspace !== undefined && !q.client(db, v.workspace)) die(`no workspace ${v.workspace}`);
      const ini = v.initiative !== undefined ? q.initiative(db, v.initiative) : undefined;
      if (v.initiative !== undefined && !ini) die(`no initiative ${v.initiative}`);
      let repo: string | undefined;
      if (v.repo !== undefined) {
        try {
          repo = repoRoot(resolve(expandHome(v.repo)));
        } catch {
          die(`${v.repo} is not a git repository`);
        }
      }
      const scope: PrefScope = repo !== undefined ? { layer: 'repo', scope: repo, client: v.workspace ?? repoWorkspace(db, repo) }
        : v.workspace !== undefined ? { layer: 'client', scope: v.workspace }
        : ini ? { layer: 'initiative', scope: ini.id }
        : { layer: 'global', scope: '' };
      if (sub !== 'set' && sub !== 'keep' && (v.because !== undefined || v.revisit !== undefined)) die('--because and --revisit go with pref set and pref keep');
      const reason = { because: v.because, revisit: v.revisit };
      if (sub === 'confirm') {
        if (repo === undefined || a.positionals.length) die('usage: pref confirm --repo PATH [--workspace W]');
        const held = confirmFolder(db, scope.client!, repo);
        say(held ? `${repo} is ${held.is ?? 'a repository with no origin'} in workspace ${scope.client} from now on. What applies there: callboard pref show --workspace ${shellWord(scope.client!)} --repo ${shellWord(repo)}` : `${repo}'s origin has not changed; nothing to confirm`);
        return;
      }
      if (sub === 'keep') {
        const [key, ...extra] = a.positionals;
        if (!key || extra.length || v.for !== undefined) die('usage: pref keep [--workspace W | --initiative I | --repo PATH] <key> [--because "<why>"] [--revisit <date>|30d|2w|6m|none]');
        try {
          const next = keepPref(db, scope, key, reason);
          say(`${key} stays as it is on ${whereText(storedAt(db, scope))}. ${next ? `Attention asks you to look at it again on ${localDay(next)}, or sooner if what it rests on clearly changes.` : 'Attention does not ask about it again.'}`);
        } catch (e) {
          die((e as Error).message);
        }
        return;
      }
      if (sub === 'add' || sub === 'remove') {
        const [key, ...words] = a.positionals;
        if (!key || !words.length || v.for !== undefined) die(`usage: pref ${sub} [--workspace W] privacy.names <name>[,<name>...]`);
        if (key !== 'privacy.names') die(`pref add and pref remove are for privacy.names, the one key that holds a list of names; for ${key}, use callboard pref set`);
        try {
          say(`${changeNames(db, scope, sub, words.join(' '))} (shown only in callboard pref show with no scope)`);
        } catch (e) {
          die((e as Error).message);
        }
        return;
      }
      if (sub === 'set' || sub === 'unset') {
        if (v.for !== undefined) die('--for goes with pref show');
        const [key, ...words] = a.positionals;
        if (!key) die(`usage: pref ${sub} [--workspace W | --initiative I | --repo PATH] <key>${sub === 'set' ? ' <value>' : ''}`);
        if (sub === 'set' && !words.length) die(`pref set ${key} needs a value; to remove it, use callboard pref unset`);
        if (sub !== 'set' && words.length) die('pref unset takes a key and no value');
        try {
          if (sub === 'set') {
            const had = key === 'privacy.names' ? namesAt(db, scope) : [];
            const set = setPref(db, scope, key, words.join(' '), reason);
            const value = maskedValue(key, set);
            const where = whereText(storedAt(db, scope));
            say(`${key} set on ${where}:${value.includes('\n') ? '\n' : ' '}${value}`);
            const dropped = key === 'privacy.names' ? namesNotIn(had, set.split('\n')).length : 0;
            if (dropped) say(`${plural(dropped, 'name')} that ${dropped === 1 ? 'was' : 'were'} on it ${dropped === 1 ? 'is' : 'are'} not any more. To change one name and keep the rest: callboard pref add or pref remove`);
          } else {
            const where = whereText(storedAt(db, scope));
            if (!unsetPref(db, scope, key)) {
              say(`${key} was not set on ${where}; nothing changed`);
              return;
            }
            say(`${key} unset on ${where}`);
          }
        } catch (e) {
          die((e as Error).message);
        }
        if (key.startsWith('lanes.')) {
          say(`New sessions start ${key === 'lanes.enabled' ? 'in the lane, or out of it, as now set' : 'in a lane with the change'}; a session already running keeps the lane it started in until it is relaunched.`);
          say(`What the lane binds now: callboard lanes show${scope.layer === 'client' ? ` ${scope.scope}` : ''}`);
          return;
        }
        if (key === 'workspace.color') {
          const colors = workspaceColors(db);
          const mine = colors.get(scope.scope);
          say(`The console shows workspace ${scope.scope} in ${mine} from its next refresh.`);
          if ([...colors].some(([w, x]) => w !== scope.scope && x === mine)) say(`Another workspace is ${mine} too: callboard pref set --workspace ${shellWord(scope.scope)} workspace.color <color> tells them apart.`);
          return;
        }
        if (['advisor.harness', 'advisor.model'].includes(key)) {
          say(`Each advisor session, and the memory-maker, that starts from now on runs on it; one already running keeps the ${key === 'advisor.harness' ? 'harness' : 'model'} it started with. To start them all again: callboard advisor restart --workspace ${scope.layer === 'client' ? shellWord(scope.scope) : '<workspace>'}`);
          return;
        }
        if (GUIDED[key]) say(`What to weigh, and when to look again: ${GUIDED[key]}.`);
        say(key === 'review.max-rounds'
          ? 'Callboard applies it on its next pass to every task it reaches that has no cap of its own (callboard cap).'
          : 'New sessions get the change in their briefing; a session already running gets it with its next handoff prompt.');
        return;
      }
      if (a.positionals.length) die('usage: pref show [--workspace W | --initiative I | --repo PATH | --for <task>]');
      let chain: PrefChain = {};
      let header = 'Global preferences';
      let task: ReturnType<typeof q.task>;
      if (v.for !== undefined) {
        task = q.task(db, v.for);
        if (!task) die(`no task ${v.for}`);
        chain = chainForTask(db, task);
        header = `Preferences in effect for ${task.id} (workspace ${chain.client}, initiative ${chain.initiative}, repo ${placeOf(db, chain.client!, chain.repo!).scope})`;
      } else if (scope.layer === 'client') {
        chain = { client: scope.scope };
        header = `Preferences in effect for workspace ${scope.scope}`;
      } else if (ini) {
        chain = { client: ini.client, initiative: ini.id };
        header = `Preferences in effect for initiative ${ini.id} (workspace ${ini.client})`;
      } else if (repo !== undefined) {
        chain = { client: scope.client, repo };
        header = `Preferences in effect for repo ${placeOf(db, scope.client!, repo).scope} in workspace ${scope.client}; a task also gets its initiative's (see --for)`;
      }
      const eff = prefsFor(db, chain);
      const stored = rowsFor(db, chain);
      say(`${header}:`);
      const held = chain.repo !== undefined ? placeOf(db, chain.client!, chain.repo).held : null;
      if (held) say(`  ${heldText(chain.client!, chain.repo!, held)}.`);
      const width = Math.max(...eff.map((e) => e.key.length));
      // privacy.names is shown only in the developer's unscoped view.
      const unscoped = v.for === undefined && layers.length === 0 && !process.env['CALLBOARD_PARTICIPANT'];
      for (const e of eff) {
        // lanes.env may hold tokens: its values are shown only to the developer, for one workspace.
        const raw = unscoped || (e.key === 'lanes.env' && scope.layer === 'client' && !process.env['CALLBOARD_PARTICIPANT']);
        const [first, ...cont] = (e.value === null ? '-' : raw ? e.value : maskedValue(e.key, e.value)).split('\n');
        // The color picked for a workspace that has none set, once the view is of one workspace.
        const auto = e.key === 'workspace.color' && e.value === null && chain.client !== undefined ? workspaceColors(db).get(chain.client) : undefined;
        say(`  ${e.key.padEnd(width)}  ${auto ?? first}${auto ? '  (picked automatically)' : e.from ? `  (${e.from})` : ''}`);
        for (const l of cont) say(`  ${''.padEnd(width)}  ${l}`);
        const row = e.from?.startsWith('held: ') ? undefined : winningRow(stored, e.key);
        if (!row) continue;
        const note = prefNote(row, !!process.env['CALLBOARD_PARTICIPANT']);
        if (note) say(`  ${''.padEnd(width)}  ${note}`);
        if (GUIDED[e.key]) say(`  ${''.padEnd(width)}  what to weigh: ${GUIDED[e.key]}`);
      }
      // A workspace's own names show in no view of that workspace, so the developer reads them here.
      if (unscoped) {
        for (const { name } of all<{ name: string }>(db, 'SELECT name FROM clients ORDER BY name')) {
          const names = namesAt(db, { layer: 'client', scope: name });
          if (names.length) say(`  privacy.names of workspace ${name}: ${names.join(', ')}`);
        }
      }
      if (chain.repo !== undefined && !process.env['CALLBOARD_PARTICIPANT']) {
        say(`What Callboard knows of ${placeOf(db, chain.client!, chain.repo).scope}:`);
        for (const l of factsText(factsOf(db, chain.client!, placeOf(db, chain.client!, chain.repo).scope), ago)) say(`  ${l}`);
      }
      say('New sessions get these in their briefing. A change reaches a session already running only through its next handoff prompt.');
      if (task) {
        const section = prefsSection(db, task);
        for (const p of q.participantsOf(db, task.id)) {
          if (p.status === 'planned' || p.status === 'ended') continue;
          if (p.status === 'external') {
            say(`  ${p.agent_name} (${p.role}) was started outside Callboard; callboard relay show appends these to the prompt you relay.`);
            continue;
          }
          say(prefsReceived(db, p) === section
            ? `  ${p.agent_name} (${p.role}) has these.`
            : `  ${p.agent_name} (${p.role}) has ${prefsReceived(db, p) === null ? 'none from Callboard' : 'older ones'}; its next handoff prompt carries these.`);
        }
      }
      return;
    }
    case 'config': {
      const [sub, key, value] = rest;
      if (sub === 'set' && key === 'launch-timeout' && value && Number(value) > 0) {
        setSetting(db, 'launch_timeout_s', String(Number(value)));
        say(`launch timeout ${value}s`);
        return;
      }
      if (sub === 'set' && key === 'receipt-timeout' && value && Number(value) > 0) {
        setSetting(db, 'receipt_timeout_s', String(Number(value)));
        say(`attention lists a prompt typed into a session ${value}s ago with no sign it arrived`);
        return;
      }
      if (sub === 'set' && key === 'derive-limit' && value && Number.isInteger(Number(value)) && Number(value) >= 0) {
        setSetting(db, 'derive_limit', value);
        say(`each task may start ${value} derived task(s) without asking`);
        return;
      }
      if (sub === 'set' && key === 'pr-poll' && value && Number.isInteger(Number(value)) && Number(value) >= 0) {
        setSetting(db, 'pr_poll_s', String(Number(value)));
        say(`each task's PR is polled with gh at most every ${value}s, and right after the task pushes`);
        return;
      }
      if (sub === 'set' && key === 'idle-after' && value && Number(value) > 0) {
        setSetting(db, 'idle_after_min', String(Number(value)));
        say(`a turn with no new round for more than ${value} min is listed in attention, as an idle turn`);
        return;
      }
      if (sub === 'set' && key === 'waiting-after' && value && Number(value) > 0) {
        setSetting(db, 'waiting_after_min', String(Number(value)));
        say(`a session idle on its turn that waits on work it started, still making progress, shows as waiting for up to ${value} min; after that it is listed in attention, as an idle turn`);
        return;
      }
      if (sub === 'set' && key === 'stopped-after' && value && Number(value) > 0) {
        setSetting(db, STOPPED_SETTING, String(Number(value)));
        say(`a session that stops on its turn without a signal is listed in attention after ${value} min`);
        return;
      }
      if (sub === 'set' && key === 'delegate-stale' && value && Number(value) > 0) {
        setSetting(db, STALE_SETTING, String(Number(value)));
        say(`a delegated item with no status update for more than ${value} min is listed as yours again`);
        return;
      }
      if (sub === 'set' && key === 'notify-command' && value !== undefined) {
        // Quoted or not: everything after the key is the command.
        const command = rest.slice(2).join(' ').trim();
        const seeded = setNotifyCommand(c, command);
        say(command
          ? `notify-command set: each new attention item runs it once. ${seeded} item(s) listed now were recorded as already notified.`
          : 'notify-command off: nothing is pushed');
        return;
      }
      if (sub === 'set' && key === 'notify-timeout' && value && Number(value) > 0) {
        setSetting(db, NOTIFY_TIMEOUT_SETTING, String(Number(value)));
        say(`a notify-command run is killed after ${value}s`);
        return;
      }
      if (sub === 'set' && key === 'close-grace' && value && Number(value) > 0) {
        setSetting(db, CLOSE_GRACE_SETTING, String(Number(value)));
        say(`close waits up to ${value}s for a session to exit after /exit`);
        return;
      }
      if (sub === 'set' && key === 'park-timeout' && value && Number(value) > 0) {
        setSetting(db, PARK_TIMEOUT_SETTING, String(Number(value)));
        say(`park waits up to ${value}s for the sessions' handoff notes, then ends them without the rest`);
        return;
      }
      if (sub === 'set' && key === 'lost-grace' && value && Number(value) >= 0) {
        setSetting(db, LOST_GRACE_SETTING, String(Number(value)));
        say(`a task whose sessions all ended without park is parked ${value}s after the last one ended`);
        return;
      }
      if (sub === 'set' && key === 'derive-template' && value) {
        getTemplate(db, value);
        setSetting(db, 'derive_template', value);
        say(`derived tasks are planned from template ${value}`);
        return;
      }
      if (sub === 'set' && key === 'tmux-server' && value) {
        const name = value === 'default' ? '' : value;
        if (name && !TMUX_SERVER_NAME.test(name)) die(`tmux-server: "${value}" is not a tmux socket name (letters, digits, '.', '_', '-'), or default`);
        // Sessions already running stay on the server they started on, where Callboard would no longer look.
        const live = one<{ n: number }>(db, "SELECT COUNT(*) AS n FROM launches WHERE status NOT IN ('failed', 'superseded', 'ended')")!.n;
        if (live && name !== getSetting(db, TMUX_SERVER_SETTING, '')) die(`tmux-server: ${plural(live, 'Callboard session')} still running on the current server would be lost to Callboard; close their tasks first`);
        setSetting(db, TMUX_SERVER_SETTING, name);
        const env = process.env[TMUX_SERVER_ENV];
        const overridden = env !== undefined && env !== name ? `; here ${TMUX_SERVER_ENV}=${env} overrides it` : '';
        say(`${name ? `sessions start on tmux server ${name} (tmux -L ${name})` : 'sessions start on your default tmux server'}${overridden}`);
        return;
      }
      if (sub === 'set' && key === 'price' && value) {
        try {
          const price = parsePrice(rest.slice(3));
          setPrice(db, value, price);
          say(`callboard usage estimates ${value} at ${priceText(price)}`);
        } catch (e) {
          die(`config set price: ${(e as Error).message}`);
        }
        return;
      }
      if (sub === 'unset' && key === 'price' && value) {
        if (!unsetPrice(db, value)) die(`no price of yours for ${value}: config show lists the prices`);
        const back = priceFor(prices(db), value);
        say(back ? `${value} is estimated at ${back.model}'s ${back.source}: ${priceText(back.price)}` : `${value} has no price: callboard usage shows its tokens with no cost`);
        return;
      }
      if (sub === 'show') {
        say(`launch-timeout ${getSetting(db, 'launch_timeout_s', '60')}s, receipt-timeout ${getSetting(db, 'receipt_timeout_s', '60')}s`);
        say(`derive-limit ${getSetting(db, 'derive_limit', '2')} per task, derive-template ${getSetting(db, 'derive_template', 'pair')}`);
        say(`idle-after ${getSetting(db, 'idle_after_min', '30')} min, waiting-after ${waitingAfterMinutes(db)} min, stopped-after ${stoppedAfterMinutes(db)} min, delegate-stale ${staleAfterMinutes(db)} min`);
        say(`pr-poll ${getSetting(db, 'pr_poll_s', '120')}s`);
        say(`notify-command ${notifyCommand(db) || '(off)'}, notify-timeout ${notifyTimeout(db)}s`);
        say(`close-grace ${closeGrace(db)}s, park-timeout ${parkTimeout(db)}s, lost-grace ${lostGrace(db)}s`);
        say(`tmux-server ${c.adapter.server || '(default)'}`);
        say(`home ${callboardHome()}`);
        for (const l of pricesText(db)) say(l);
        return;
      }
      die("usage: config set launch-timeout <seconds> | receipt-timeout <seconds> | derive-limit <n> | derive-template <name> | idle-after <minutes> | waiting-after <minutes> | stopped-after <minutes> | delegate-stale <minutes> | pr-poll <seconds> | notify-command '<command>' | notify-timeout <seconds> | close-grace <seconds> | park-timeout <seconds> | lost-grace <seconds> | tmux-server <name>|default | price <model> input=… output=… | config unset price <model> | config show");
    }
    case 'plan': {
      if (rest[0] === 'show') {
        const parts = q.participantsOf(db, rest[1] ?? '');
        if (!parts.length) die(`no plan for ${rest[1]}`);
        for (const p of parts) say(previewParticipant(db, p).join('\n'));
        return;
      }
      const task = rest[0];
      if (!task) die('usage: plan <task> [...]');
      const a = args(rest.slice(1), {
        template: { type: 'string' }, swap: { type: 'boolean' },
        'author-model': { type: 'string' }, 'reviewer-model': { type: 'string' }, 'worker-model': { type: 'string' },
        'author-permission': { type: 'string' }, 'reviewer-permission': { type: 'string' }, 'worker-permission': { type: 'string' },
        'author-harness': { type: 'string' }, 'reviewer-harness': { type: 'string' }, 'worker-harness': { type: 'string' },
        'author-context': { type: 'string', multiple: true }, 'reviewer-context': { type: 'string', multiple: true }, 'worker-context': { type: 'string', multiple: true },
        'author-worktree': { type: 'string' }, role: { type: 'string' },
      });
      const v = a.values;
      for (const h of [v['author-harness'], v['reviewer-harness'], v['worker-harness']]) if (h && roleHarnessProblem(h)) die(roleHarnessProblem(h)!);
      const roles = roleOpt(v.role);
      let parts;
      try {
        parts = planTask(db, task, {
          template: v.template, swap: v.swap,
          models: { author: v['author-model'], reviewer: v['reviewer-model'], worker: v['worker-model'] },
          permissions: { author: v['author-permission'], reviewer: v['reviewer-permission'], worker: v['worker-permission'] },
          harness: { author: v['author-harness'] as HarnessName | undefined, reviewer: v['reviewer-harness'] as HarnessName | undefined, worker: v['worker-harness'] as HarnessName | undefined },
          context: { author: v['author-context'], reviewer: v['reviewer-context'], worker: v['worker-context'] },
          authorWorktree: v['author-worktree'],
          roles,
        });
      } catch (e) {
        die((e as Error).message);
      }
      if (acting) logDelegated(db, acting, `plan of ${task} (${parts.map((p) => `${p.role} ${p.harness}`).join(', ')})`, task);
      say(`Launch plan for ${task} (no sessions started; run: callboard start ${task})\n`);
      const t = q.task(db, task)!;
      const use = branchUse(t.repo, t.branch);
      // Where a new branch would start, as origin was last fetched: the start fetches it again (branchStart).
      const from = (fetched: string) => {
        const below = startPoint(db, t);
        if (below) return below.text;
        const at = branchStart(t.repo, t.base, { fetch: false });
        if (!at) return `${t.base}, which names no commit here yet`;
        return `${at.text}${hasOrigin(t.repo) ? fetched : ''}`;
      };
      say(`Branch ${t.branch} in ${t.repo}: ${use.local ? 'exists here, so the session continues it'
        : use.remote ? `exists on origin only. The session would start a new branch from ${from(' (Callboard fetches origin first)')}; to continue origin's, first run: git -C ${t.repo} fetch origin ${t.branch}:${t.branch}`
        : `new: starts from ${from('. Callboard fetches origin first when it starts')}`}\n`);
      if (parts.some((p) => p.role === 'reviewer') && !bridgeVersion(t.repo)) {
        say(`warning: ${t.repo} has no review bridge, and this plan has a reviewer. Install it (bridge/install.sh), or plan the task with a solo template.\n`);
      }
      for (const p of parts) say(previewParticipant(db, p).join('\n') + '\n');
      return;
    }
    case 'start': {
      const task = rest[0];
      if (!task) die('usage: start <task> [--role author|reviewer|worker] [--force]');
      if (!q.task(db, task)) die(`no task ${task}`);
      const a = args(rest.slice(1), { role: { type: 'string' }, force: { type: 'boolean' } });
      const open = waited(db, task).filter((w) => !w.done).map((w) => w.id);
      const row = q.task(db, task)!;
      const held = isTaskHeld(row);
      if (!row.closed_at && !q.participantsOf(db, task).length) die(`${task} has no roles planned, so nothing was started. First run: callboard plan ${task}`);
      // The queue as it stood: a task started for the first time leaves it.
      const iq = queueOf(c, row.initiative_id);
      const next = iq.members.some((m) => m.id === task && !m.started) ? nextInQueue(db, iq) : null;
      const results = startTask(db, c.adapter, task, roleOpt(a.values.role), { force: a.values.force, by: requester() });
      for (const r of results) say(`${r.participant}: ${r.outcome}`);
      if (acting && results.length) logDelegated(db, acting, `start of ${task} (${results.map((r) => `${r.participant}: ${r.outcome}`).join('; ')})`, task);
      // A launch held for memory has started too: the task left its queue.
      const left = results.some((r) => r.outcome.startsWith('started') || r.outcome.startsWith('waiting:'));
      if (open.length && left) say(`note: ${task} was waiting for ${open.join(', ')}, which ${open.length === 1 ? 'is' : 'are'} still open`);
      if (next && next !== task && left) say(`note: ${next} ${taskName(q.task(db, next)!)} is next in the queue of ${row.initiative_id}`);
      // Only the developer starts a held task, and starting it ends the hold.
      if (held && left) {
        run(db, 'UPDATE tasks SET held_at = NULL WHERE id = ?', task);
        logEvent(db, 'task-hold', `${task} released by the developer's start`, { task });
        say(`note: ${task} was held; starting it released the hold`);
      }
      return;
    }
    case 'retry': {
      const a = args(rest, { force: { type: 'boolean' } });
      const r = retryParticipant(db, c.adapter, a.positionals[0] ?? '', { force: a.values.force, by: requester() });
      say(`${r.participant}: ${r.outcome}`);
      if (acting) logDelegated(db, acting, `retry of ${r.participant} (${r.outcome})`, q.participant(db, r.participant)?.task_id ?? null, r.participant);
      return;
    }
    case 'lanes': {
      const [sub, ...more] = rest;
      if (sub === 'show') {
        const [given, extra] = more;
        const client = given === undefined ? undefined : calledNow(given);
        if (extra !== undefined) die('usage: lanes show [<workspace>]');
        if (client !== undefined && !q.client(db, client)) die(`no workspace ${client}`);
        say(lanesShowText(db, client));
        return;
      }
      if (sub === 'run') {
        // As the developer, in a terminal: what the workspace's sessions would see. Its exit status is the command's.
        const dash = more.indexOf('--');
        const a = args(dash < 0 ? more : more.slice(0, dash), { cwd: { type: 'string' } });
        const [given] = a.positionals;
        const client = given === undefined ? undefined : calledNow(given);
        const cmd = dash < 0 ? [] : more.slice(dash + 1);
        if (!client || a.positionals.length > 1 || !cmd.length) die('usage: lanes run <workspace> [--cwd DIR] -- <command> [args...]');
        if (!q.client(db, client)) die(`no workspace ${client}`);
        const bw = bwrapStatus();
        if ('problem' in bw) die(bw.problem);
        const cwd = resolve(expandHome(a.values.cwd ?? process.cwd()));
        const scratchWhy = scratchProblem(db, client);
        if (scratchWhy) die(scratchWhy);
        // Its scratch is named for this process, so a pass that runs meanwhile leaves it while the run lasts.
        const lane = laneFor(db, client, { session: `${homeTagOf(callboardHome())}run-${process.pid}` });
        const launch = inLane(lane, { argv: cmd, env: {}, unset: [], cwd }, bw.path);
        makeScratch(launch);
        let r: ReturnType<typeof spawnSync>;
        try {
          r = spawnSync(launch.argv[0]!, launch.argv.slice(1), { cwd, stdio: 'inherit' });
        } finally {
          removeScratch(lane.scratch);
        }
        if (r.error) die(`lanes run: ${r.error.message}`);
        process.exitCode = r.status ?? 1;
        return;
      }
      die('usage: lanes show [<workspace>] | lanes run <workspace> [--cwd DIR] -- <command> [args...]');
    }
    case 'advisor': {
      const [sub] = rest;
      // consult, consults, item, and check take their own arguments, below.
      const own = ['consult', 'consults', 'item', 'check'].includes(sub ?? '');
      const a = args(own ? [] : rest.slice(1), { workspace: { type: 'string' }, log: { type: 'boolean' } });
      const clients = all<{ name: string }>(db, 'SELECT name FROM clients ORDER BY name').map((r) => r.name);
      if (a.values.workspace !== undefined && !clients.includes(a.values.workspace)) die(`no workspace ${a.values.workspace}`);
      const pick = (what: string) => a.values.workspace ?? (clients.length === 1 ? clients[0]! : die(`${what} needs --workspace: ${clients.length ? `one of ${clients.join(', ')}` : 'no workspace is set up'}`));
      if (sub === 'status') {
        const shown = a.values.workspace ? [a.values.workspace] : clients;
        if (!shown.length) die('no workspace is set up: callboard workspace set <name> ...');
        say(shown.map((cl) => statusLines(c, cl).join('\n')).join('\n\n'));
        return;
      }
      if (sub === 'memory') {
        say(memoryText(db, pick('advisor memory'), !!a.values.log));
        return;
      }
      if (sub === 'briefings') {
        const shown = a.values.workspace ? [a.values.workspace] : clients;
        if (!shown.length) die('no workspace is set up: callboard workspace set <name> ...');
        say(shown.map((cl) => evidenceText(db, cl)).join('\n\n'));
        return;
      }
      if (sub === 'free') {
        const [ref] = a.positionals;
        if (!ref || a.positionals.length !== 1) die('usage: advisor free <session>, its participant ID, as callboard advisor status lists it');
        try {
          say(underTickLock(c, 'callboard advisor free', 'nothing was freed', () => freeAdvisor(c, ref)));
        } catch (e) {
          die((e as Error).message);
        }
        return;
      }
      if (sub === 'restart') {
        const client = pick('advisor restart');
        try {
          say(underTickLock(c, 'callboard advisor restart', 'nothing was restarted', () => restartAdvisor(c, client)));
        } catch (e) {
          die((e as Error).message);
        }
        return;
      }
      if (sub === 'consult' || sub === 'consults' || sub === 'item') {
        const b = args(rest.slice(1), { file: { type: 'string' } });
        const [ref, ...words] = b.positionals;
        if (!ref) die(`usage: advisor ${sub} <kind:id>${sub === 'consult' ? ' ("<question>" | --file F|-)' : ''}; kind:id is briefing:<task>, brief:<task>, report:R<n>, pr-body:Q<n>, overview:O<n>, or idea:I<n>`);
        try {
          if (sub === 'item' || sub === 'consults') {
            say(sub === 'item' ? itemText(db, ref) : consultsText(db, ref));
            return;
          }
          let question = words.join(' ');
          if (b.values.file !== undefined) {
            question = b.values.file === '-' ? stdinText() : readFileSync(b.values.file, 'utf8');
          }
          say(consult(db, ref, question));
        } catch (e) {
          die((e as Error).message);
        }
        return;
      }
      if (sub === 'check') {
        const id = idNum(rest[1], 'Q');
        say(checkText(db, id));
        return;
      }
      die('usage: advisor status|memory|briefings|restart [--workspace W] (memory: [--log]) | advisor consult|consults|item <kind:id> | advisor check Q<n>; the advisor runs advisor ask, reply, checked, remember, and forget, and an author advisor answer and settle');
    }
    case 'writer': {
      const [sub] = rest;
      const a = args(rest.slice(1), { workspace: { type: 'string' }, log: { type: 'boolean' }, file: { type: 'string' } });
      const clients = all<{ name: string }>(db, 'SELECT name FROM clients ORDER BY name').map((r) => r.name);
      if (a.values.workspace !== undefined && !clients.includes(a.values.workspace)) die(`no workspace ${a.values.workspace}`);
      const pick = (what: string) => a.values.workspace ?? (clients.length === 1 ? clients[0]! : die(`${what} needs --workspace: ${clients.length ? `one of ${clients.join(', ')}` : 'no workspace is set up'}`));
      // What the writer's functions throw is the developer's to read. Checks that exit run outside it.
      const attempt = <T>(f: () => T): T => {
        try {
          return f();
        } catch (e) {
          die((e as Error).message);
        }
      };
      if (sub === 'status') {
        const shown = a.values.workspace ? [a.values.workspace] : clients;
        if (!shown.length) die('no workspace is set up: callboard workspace set <name> ...');
        say(attempt(() => shown.map((cl) => writerStatusLines(c, cl).join('\n')).join('\n\n')));
        return;
      }
      if (sub === 'memory') {
        const client = pick('writer memory');
        say(attempt(() => writerMemoryText(db, client, !!a.values.log)));
        return;
      }
      if (sub === 'ask') {
        const file = a.values.file;
        const text = attempt(() => (file === undefined ? a.positionals.join(' ') : file === '-' ? stdinText() : readFileSync(file, 'utf8')));
        const client = pick('writer ask');
        say(attempt(() => requestDocs(db, client, text)));
        return;
      }
      if (sub === 'track' || sub === 'untrack') {
        const [repo] = a.positionals;
        if (!repo || a.positionals.length !== 1) die(`usage: writer ${sub} <repo> [--workspace W]`);
        const client = pick(`writer ${sub}`);
        say(attempt(() => (sub === 'track' ? trackRepo(db, client, repo) : untrackRepo(db, client, repo))));
        return;
      }
      if (sub === 'restart') {
        const client = pick('writer restart');
        say(attempt(() => restartWriter(c, client)));
        return;
      }
      if (sub === 'retry') {
        const [ref] = a.positionals;
        if (!ref) die('usage: writer retry W<n>');
        say(attempt(() => retryInput(db, ref)));
        return;
      }
      if (sub === 'dismiss') {
        const [ref] = a.positionals;
        if (!ref || a.positionals.length !== 1) die('usage: writer dismiss W<n>');
        say(attempt(() => dismissInput(db, ref)));
        return;
      }
      die('usage: writer status|memory|restart [--workspace W] (memory: [--log]) | writer ask [--workspace W] "<request>" | --file F|- | writer track|untrack <repo> [--workspace W] | writer retry|dismiss W<n>; the writer runs writer task, close, remember, and forget');
    }
    case 'digest': {
      const a = args(rest, { workspace: { type: 'string' } });
      const [first, ...more] = a.positionals;
      const sub = first === undefined || /^D?\d+$/.test(first) ? 'show' : first;
      const pos = first === undefined || /^D?\d+$/.test(first) ? a.positionals : more;
      const usage = 'usage: digest [show] [D<n>] [--workspace W] | digest list [--workspace W] | digest helped D<n> <task>=yes|partly|no... | digest skip D<n> | digest read D<n>';
      if (!['show', 'list', 'helped', 'skip', 'read'].includes(sub)) die(usage);
      knownWorkspace(db, a.values.workspace);
      try {
        if (sub === 'list') {
          if (pos.length) die(usage);
          say(listDigests(db, a.values.workspace));
          return;
        }
        if (sub === 'show') {
          if (pos.length > 1) die(usage);
          say(showDigest(db, findDigest(db, pos[0], a.values.workspace), !process.env['CALLBOARD_PARTICIPANT']));
          return;
        }
        if (!pos[0] || !/^D?\d+$/.test(pos[0])) die(usage);
        const d = findDigest(db, pos[0], undefined);
        if (sub === 'read') {
          if (pos.length > 1) die(usage);
          showDigest(db, d, true);
          say(`D${d.id}: your read of the digest is recorded`);
          return;
        }
        if (sub === 'skip') {
          if (pos.length > 1) die(usage);
          say(skipDigest(db, d));
          return;
        }
        say(digestHelped(db, d, pos.slice(1)));
      } catch (e) {
        die((e as Error).message);
      }
      return;
    }
    case 'stack': {
      const a = args(rest, { since: { type: 'string' } });
      const [sub, task, ...extra] = a.positionals;
      const version = a.values.since === undefined ? undefined : Number(/^v?(\d+)$/i.exec(a.values.since)?.[1] ?? NaN);
      const seen = sub === 'read' ? /^O\d+$/i.exec(extra.shift() ?? '')?.[0] ?? '' : 'none';
      const read = sub === 'read' ? Number(extra.shift() ?? NaN) : 0;
      if (!task || extra.length || !['show', 'ask', 'skip', 'read'].includes(sub ?? '') || !seen || Number.isNaN(read) || (version !== undefined && (sub !== 'show' || Number.isNaN(version)))) {
        die('usage: stack show <task> [--since <version>] | stack ask <task> | stack read <task> O<n> <version> | stack skip <task>');
      }
      try {
        if (sub === 'show') {
          showStack(db, task, { developer: !process.env['CALLBOARD_PARTICIPANT'], ...(version === undefined ? {} : { since: version }), terminal: !!process.stdout.isTTY || process.env['CALLBOARD_TEST_TTY'] === '1', say });
        } else say(sub === 'ask' ? askStack(db, task) : sub === 'read' ? readStack(db, task, seen, read) : skipStack(db, task));
      } catch (e) {
        die((e as Error).message);
      }
      return;
    }
    case 'briefing': {
      // --full: a stored briefing at short depth too, with the validation addendum the developer's copy leaves out.
      const sub = rest[0];
      const full = sub === 'show' && rest.at(-1) === '--full';
      const [, task, ...which] = full ? rest.slice(0, -1) : rest;
      const usage = 'usage: briefing show <task> [B<n> | K<n>] | briefing ask <task> | briefing read <task> [B<n>] [K<n>] | briefing skip <task>';
      if (!task || !['show', 'ask', 'skip', 'read'].includes(sub ?? '')) die(usage);
      const idOf = (letter: string) => which.find((x) => new RegExp(`^${letter}\\d+$`).test(x))?.slice(1);
      const [b, k] = [idOf('B'), idOf('K')];
      if (which.length !== (sub === 'read' ? Number(b !== undefined) + Number(k !== undefined) : sub === 'show' ? Number(b !== undefined || k !== undefined) : 0)) die(usage);
      try {
        // read is the console's: it counts your read of what it shows (the briefing B<n>, the findings K<n>), as show does, without printing it.
        if (sub === 'read') say(readBriefing(db, task, b === undefined ? undefined : Number(b), k === undefined ? undefined : Number(k)));
        else if (sub === 'ask') {
          const t = q.task(db, task);
          if (!t) die(`no task ${task}`);
          const at = taskSnapshot(c, t).converged;
          say(askBriefing(c, t, at && { n: at.round.n, commit: at.commit }));
        } else say(sub === 'show' ? showBriefing(db, task, { developer: !process.env['CALLBOARD_PARTICIPANT'], full, ref: which[0] }) : skipBriefing(db, task));
      } catch (e) {
        die((e as Error).message);
      }
      return;
    }
    case 'resources': {
      const a = args(rest, { workspace: { type: 'string' } });
      // Refused before the workspace is looked up, so the answer says nothing about which workspaces exist.
      const own = agentWorkspace(db);
      if (own !== undefined && a.values.workspace !== undefined && a.values.workspace !== own) {
        die("a session Callboard launched sees only its own workspace's resources; run callboard resources without --workspace");
      }
      if (a.values.workspace !== undefined && !q.client(db, a.values.workspace)) die(`no workspace ${a.values.workspace}`);
      say(resourcesText(c, a.values.workspace));
      return;
    }
    case 'cleanup': {
      cleanupCommand(c, rest, say);
      return;
    }
    case 'gc': {
      const a = viewArgs('gc', rest, GC_OPTIONS,
        'It covers whole workspaces: callboard gc --dry-run --workspace W lists one\'s logs. What it deleted of one task: callboard log <task>');
      const named = a.values.workspace;
      let client: string | string[] | null = named ?? null;
      // From a terminal, a delegate is known only by --as, which the gate lets through with --dry-run alone. A session's --as ends at the gate.
      const as = a.values.as;
      if (as) {
        if (as.length > 1 || !as[0]) die('--as names one agent');
        const held = delegateWorkspaces(db, as[0]);
        if (!held.length) die(`gc: ${as[0]} holds no delegation in any workspace, so there is nothing for it to list`);
        // In the same words whether or not the workspace exists.
        if (named !== undefined && !held.includes(named)) die(`gc: ${as[0]} holds no delegation in a workspace named ${named}`);
        client = named ?? held;
      }
      if (named !== undefined && !q.client(db, named)) die(`no workspace named ${named}`);
      // A sweep reads usage and deletes files a pass would read: never beside one.
      const lock = tickLock(db, 'callboard gc', say);
      if ('heldBy' in lock) die(`nothing swept. ${notTaken(db, lock.heldBy)}`);
      try {
        const dryRun = !!a.values['dry-run'];
        say(sweepText(sweepSessionLogs(c, { dryRun, unbounded: true, client }), dryRun));
      } finally {
        lock.release();
      }
      return;
    }
    case 'tests': {
      if (rest[0] === 'first') {
        const a = args(rest.slice(1), { undo: { type: 'boolean' } });
        const ref = a.positionals[0];
        if (!ref || a.positionals.length !== 1) die('usage: tests first <task>|<pid> [--undo]');
        let done = '';
        // A delegate's, once the gate allowed it (the narrowing in main does not see the gate set it).
        const by = acting as Acting | null;
        try {
          done = moveFirst(db, ref, by?.agent ?? 'developer', { undo: a.values.undo });
        } catch (e) {
          die((e as Error).message);
        }
        const task = /^\d+$/.test(ref) ? waitingRunTask(db, Number(ref)).task : ref;
        logEvent(db, 'tests-first', `${a.values.undo ? 'undo: ' : ''}${done} ${byWhom(by)}`, { task });
        if (by) logDelegated(db, by, `tests first ${a.values.undo ? '--undo ' : ''}${ref}`, task);
        say(done);
        return;
      }
      if (rest[0] !== undefined && !rest[0].startsWith('-')) die('usage: tests [--workspace W] [--json] | tests first <task>|<pid> [--undo]');
      const a = args(rest, { workspace: { type: 'string' }, json: { type: 'boolean' } });
      const own = agentWorkspace(db);
      if (own !== undefined && a.values.workspace !== undefined && a.values.workspace !== own) die("a session Callboard launched sees only its own workspace's test runs; run callboard tests without --workspace");
      if (a.values.workspace !== undefined && !q.client(db, a.values.workspace)) die(`no workspace ${a.values.workspace}`);
      const view = testQueueView(db, { client: a.values.workspace ?? null });
      say(a.values.json ? JSON.stringify(view, null, 2) : testsText(view));
      return;
    }
    case 'launch': {
      if (rest[0] !== 'abandon') die('usage: launch abandon L<id>');
      const id = idNum(rest[1], 'L');
      try {
        say(abandonLaunch(db, c.adapter, id, requester()));
      } catch (e) {
        die((e as Error).message);
      }
      const p = q.participant(db, one<{ participant_id: string }>(db, 'SELECT participant_id FROM launches WHERE id = ?', id)?.participant_id ?? '');
      if (acting) logDelegated(db, acting, `abandon of L${id}`, p?.task_id ?? null, p?.id ?? null);
      return;
    }
    case 'assign': {
      const task = rest[0];
      const a = args(rest.slice(1), { role: { type: 'string' }, agent: { type: 'string' }, harness: { type: 'string' }, profile: { type: 'string' } });
      const t = q.task(db, task ?? '');
      if (!task || !a.values.role || !a.values.agent || !a.values.harness || !a.values.profile) die('usage: assign <task> --role R --agent NAME --harness H --profile DIR');
      if (!t) die(`no task ${task}`);
      if (a.values.role !== 'author' && a.values.role !== 'reviewer') die('role must be author or reviewer');
      if (isSolo(db, t.id)) die(`${t.id} is a solo task: it has a worker, and no ${a.values.role}`);
      const id = `${t.id}.${a.values.role}`;
      const existing = q.participant(db, id);
      if (existing && existing.status !== 'external' && existing.status !== 'planned') die(`${id} is a Callboard-launched participant (${existing.status})`);
      run(db, `INSERT INTO participants (id, task_id, role, harness, worktree, agent_name, profile, status) VALUES (?, ?, ?, ?, ?, ?, ?, 'external')
               ON CONFLICT(id) DO UPDATE SET harness = excluded.harness, agent_name = excluded.agent_name, profile = excluded.profile, status = 'external'`,
        id, t.id, a.values.role, a.values.harness, t.repo, a.values.agent, resolve(expandHome(a.values.profile)));
      say(`${id} recorded as external ${a.values.harness} session ${a.values.agent} (Callboard never delivers to external sessions)`);
      return;
    }
    case 'release': {
      // Someone typed into the session, so delivery to it was held.
      const p = q.participant(db, rest[0] ?? '');
      if (!p) die(`usage: release <participant>; no participant ${rest[0] ?? ''}`);
      const before = p.released_at;
      const by = acting as Acting | null;
      if (by) {
        const r = releaseOwn(db, p.id, by);
        if ('refuse' in r) die(r.refuse);
        logDelegated(db, by, `release of ${p.id}`, p.task_id, p.id);
        say('was' in r
          ? `${p.id} released (typed into at ${clock(r.was.at)}); the next pass may deliver to it, subject to the usual checks`
          : `${p.id} released; the next pass will not hold it for what you typed after announcing it at ${clock(r.announced)}, though the session reports it later. Before you type into it again, announce it again: callboard typing ${p.id} --as ${by.agent}`);
        return;
      }
      const was = releaseHold(db, p);
      // Codex's rollout dates a message when the session takes it, not when it was typed: one still waiting reads as typed after this.
      const waiting = p.harness === 'codex' ? '. A message Codex has not taken yet (it waits while a tool runs) can hold it when the turn ends; check then, and release it again if it is held' : '';
      say(was
        ? `${p.id} released (typed into at ${clock(was.at)}); the next pass may deliver to it, subject to the usual checks`
        : before
          ? `${p.id} was already released at ${clock(before)}, and nothing typed into it since holds it; prompts typed into it before now will not hold it${waiting}`
          : `${p.id} released; it was not held, and prompts typed into it before now will not hold it${waiting}`);
      return;
    }
    case 'answer':
    case 'answered': {
      const id = idNum(rest[0], 'Q');
      const qn = one<QuestionRow>(db, 'SELECT * FROM questions WHERE id = ?', id);
      if (!qn) die(`no question Q${id}`);
      // --approve, --comment, and --body answer a question that carries a document;
      // anything else is the answer text, as always.
      const flags = cmd === 'answer' && rest.slice(1).some((x) => /^--(approve|comment|body|anyway|ready|draft|briefing)(=|$)/.test(x)) ? docReply(db, qn, rest.slice(1)) : null;
      const doc = flags && qn.kind === 'pr-body' ? flags : null;
      const text = cmd === 'answer' ? (flags ? (flags.approve ? 'open it' : flags.comment) : rest.slice(1).join(' ').trim()) : '';
      if (cmd === 'answer' && !text) die('answer needs the answer text');
      const note = cmd === 'answered' ? args(rest.slice(1), { note: { type: 'string' } }).values.note : undefined;
      if (qn.status === 'waiting') die(`Q${id} waits: ${bodyWait(c, q.task(db, qn.task_id!)!, qn)}.`);
      if (qn.status === 'withdrawn') {
        const why = one<{ detail: string }>(db, "SELECT detail FROM events WHERE kind = 'question-withdrawn' AND detail LIKE ? ORDER BY id DESC LIMIT 1", `Q${id} withdrawn:%`)?.detail;
        die(`${why ?? `Q${id} was withdrawn`}. Nothing was recorded; see callboard attention for what is before you now.`);
      }
      if (qn.status !== 'open') {
        // Say what already happened. Repeating it is harmless; a different answer is not recorded.
        const how = qn.answered_via === 'callboard' ? 'through Callboard' : qn.answered_via === 'terminal' ? 'in the terminal' : 'by you';
        const was = `Q${id} was already ${qn.status}${qn.answered_at ? ` at ${clock(qn.answered_at)}` : ''} ${how}${qn.answer && qn.answer !== TERMINAL_PLACEHOLDER ? `: '${qn.answer}'` : ''}`;
        const differs = cmd === 'answer' ? text !== qn.answer : note !== undefined && note !== qn.answer;
        if (differs) die(`${was}. Your new ${cmd === 'answer' ? 'answer' : 'note'} was not recorded.`);
        say(was);
        return;
      }
      if (cmd === 'answer' && qn.kind === 'no-pr') {
        // The decision stands for one converged round with no commits and no PR: anything since retires it, unanswered.
        const t = q.task(db, questionTask(qn))!;
        let converged: TaskSnapshot['converged'] = null;
        try {
          converged = taskSnapshot(c, t).converged;
        } catch { /* an unreadable thread: nothing converged */ }
        const why = noPrStale(db, t, qn, converged);
        if (why) {
          tx(db, () => {
            run(db, "UPDATE questions SET status = 'withdrawn' WHERE id = ? AND status = 'open'", id);
            logEvent(db, 'question-withdrawn', `Q${id} withdrawn: ${why}`, { task: t.id });
          });
          die(`Q${id} no longer fits ${t.id}: ${why}. It is withdrawn, and nothing was closed or sent.`);
        }
      }
      if (cmd === 'answer' && qn.kind === 'pr-body' && (doc?.approve || (!doc && approves(text)))) {
        // What would be published: the title and the body approved, checked for private names before the approval is recorded.
        const t = q.task(db, questionTask(qn))!;
        const mine = doc?.body ?? null;
        // A PR already open gets the body where it is; otherwise the PR opens in origin's repository.
        const open = q.pr(db, t.id);
        const no = doc?.ready === false ? draftRefusal(open) : null;
        if (no) die(`Q${id} not approved: ${no}`);
        const places = privateInBody(db, t, prTitle(t, qn), mine ?? q.documents(db, id)[0]?.text ?? '', mine !== null ? 'your version of the body' : 'the body', open ? prRemote(open) : undefined);
        if (places.length) die(`Q${id} not approved: a name marked private (not shown here) is in ${places.join(', ')}. Callboard would publish it as approved. Remove it and approve again, or answer with a comment for the author.`);
      }
      if (cmd === 'answer') {
        // An approved body you edited: the advisor checks it before the approval goes, unless you approve --anyway.
        const asked = doc ? q.documents(db, id)[0] : undefined;
        if (doc && doc.approve && !doc.anyway && doc.body !== null && asked && doc.body !== asked.text && checksBody(db, qn)) {
          const k = tx(db, () => {
            const mine = q.documents(db, id).filter((v) => v.by === 'developer').at(-1);
            const saved = mine && mine.text === doc.body ? mine : storeVersion(db, id, 'developer', doc.body!, null);
            return { check: requestCheck(db, qn, saved.version, doc.comment, doc.ready, doc.briefing), saved };
          });
          say(`your version of the body is saved as ${k.saved.path}`);
          say(`Q${id}: the advisor checks your body before it goes to the author (K${k.check.id}). If it finds nothing, your approval goes at once; ` +
            `otherwise its findings show in the console's approval dialog and in: callboard advisor check Q${id}. To approve without the check: add --anyway`);
          return;
        }
        if (doc) {
          // A check this answer leaves behind: overridden (--anyway), or made moot by a comment or another body.
          const k = approvedAnyway(db, qn, doc.anyway ? 'anyway' : 'revised');
          if (k && doc.anyway) say(`approved without the advisor's check K${k.id}${k.status === 'findings' ? ` and its ${k.count === 1 ? 'finding' : `${k.count} findings`}` : ''}; that is recorded`);
        }
        // Marked under way with the answer, so no pass closes the task at the same time.
        let closing: (() => void) | null = null;
        // A briefing the approval could have named and did not: said, since it stays off the PR.
        const offered = qn.kind === 'pr-body' && (doc ? doc.approve && !doc.briefing : approves(text)) ? offeredBriefing(db, questionTask(qn)) : null;
        const unnamed = offered && `the advisor's briefing B${offered.id} stays here, off the PR: this approval did not name it (--briefing B${offered.id})`;
        if (doc) {
          const reply = answerWithDocument(db, qn, doc);
          if (reply.saved) say(`your version of the body is saved as ${reply.saved.path}`);
          if (unnamed) say(unnamed);
        } else {
          // 'open it' typed as the answer to a PR body approves the copy the developer read.
          const approved = qn.kind === 'pr-body' && approves(text) ? (q.documents(db, id)[0]?.id ?? null) : null;
          tx(db, () => {
            run(db, "UPDATE questions SET status = 'answered', answer = ?, answered_via = 'callboard', answered_at = ?, approved_doc = ? WHERE id = ?", text, now(), approved, id);
            logEvent(db, 'answer', `Q${id} answered through Callboard${approved ? ' (approved)' : ''}: ${text}`, { task: qn.task_id });
            if (approved !== null) requestReady(db, qn);
            if (approved !== null && unnamed) say(unnamed);
            if (qn.kind === 'no-pr' && closesWithNoPr(text)) closing = beginClose(db, questionTask(qn));
          });
        }
        // A branch with no commits: 'close it' closes the task with no PR, now, or as soon as nothing blocks it (closeAnswered); anything else sends it back to its author.
        if (closing) {
          const t = q.task(db, questionTask(qn))!;
          try {
            freshenSessions(c);
            const fits = answeredClose(c, t);
            if (fits && 'overtaken' in fits) {
              say(`Q${id} answered. ${t.id} is not closed: ${fits.overtaken}. callboard attention says what you can do.`);
              return;
            }
            const r = closeTask(c, t, { reason: answeredCloseReason(t) });
            for (const l of r.lines) say(l);
            if (!r.refused.length) return;
            const a = answeredClose(c, t);
            const waits = a && 'waits' in a ? a.waits.map((w) => `${w.what}${w.command ? ` (${w.command})` : ''}`) : null;
            // Not one the watcher closes (its initiative is paused, say): the refusals say what to do.
            say(`Q${id} answered. ${t.id} is not closed yet: ${waits ? `it waits on ${waits.join('; ') || "the watcher's next pass"}. Callboard closes it once nothing blocks it.` : `${r.refused.join('; ')}. Close it when it can be: callboard close ${t.id}`}`);
          } finally {
            closing();
          }
          return;
        }
        const pr = qn.kind === 'pr-body' && (doc?.approve || (!doc && approves(text))) ? q.pr(db, questionTask(qn)) : undefined;
        if (pr?.state === 'CLOSED') say(`PR #${pr.number} is closed on GitHub, so Callboard publishes nothing until it is reopened: gh pr reopen ${pr.url}`);
        // A delegate's question that names no task reaches no session: the delegate reads the answer in its handoff.
        say(qn.task_id === null && qn.raised_by
          ? `Q${id} answered; ${qn.raised_by} reads it in ${handoffCommand(qn.raised_by, qn.client ?? '')}`
          : `Q${id} answered; Callboard delivers it to the asker when that session is idle`);
      } else {
        run(db, "UPDATE questions SET status = 'answered', answer = ?, answered_via = 'terminal', answered_at = ? WHERE id = ?", note ?? TERMINAL_PLACEHOLDER, now(), id);
        logEvent(db, 'answer', `Q${id} marked answered in the terminal`, { task: qn.task_id });
        say(qn.task_id === null ? `Q${id} marked answered` : `Q${id} marked answered; the exchange resumes`);
      }
      return;
    }
    case 'verdict': {
      if (rest[1] === 'behavior-change' || rest[1] === 'skills' || rest[1] === 'text-only') {
        const a = args(rest, { note: { type: 'string' } });
        const [task, given, said, ...extra] = a.positionals;
        // text-only accept|return is the old name of behavior-change accept|reject: it still works, and says the new form.
        const old = given === 'text-only';
        const kind = old ? 'behavior-change' : given as 'behavior-change' | 'skills';
        const verbs = kind === 'behavior-change' && !old ? ['accept', 'reject'] : ['accept', 'return'];
        const t = q.task(db, task ?? '');
        if (!task || !verbs.includes(said ?? '') || extra.length) {
          die(old ? 'usage: verdict <task> behavior-change accept|reject [--note TEXT] (text-only accept|return is its old name)' : `usage: verdict <task> ${kind} ${verbs.join('|')} [--note TEXT]`);
        }
        if (!t) die(`no task ${task}`);
        if (t.closed_at) die(`${t.id} is closed (${t.outcome}); reopen it first: callboard reopen ${t.id}`);
        const decision = said === 'accept' ? 'accept' : 'return';
        if (old) say(`text-only is now behavior-change; next time run: callboard verdict ${t.id} behavior-change ${decision === 'accept' ? 'accept' : 'reject'}`);
        try {
          const snap = taskSnapshot(c, t);
          for (const l of decideDocs(db, t, kind, decision, a.values.note?.trim() || null, snap)) say(l);
        } catch (e) {
          die((e as Error).message);
        }
        return;
      }
      const [task, n, v] = rest;
      const t = q.task(db, task ?? '');
      if (!task || !n || !(Number(n) > 0) || (v !== 'converged' && v !== 'findings')) die('usage: verdict <task> <round> converged|findings | verdict <task> behavior-change accept|reject | verdict <task> skills accept|return [--note TEXT]');
      if (!t) die(`no task ${task}`);
      // A round that carries its own verdict ignores yours: say so rather than record it.
      let own: { verdict: string; agent: string; written: string } | null = null;
      try {
        const r = bridgeVersion(t.repo) > 0 ? readThread(t.repo, t.branch).find((x) => x.n === Number(n)) : undefined;
        if (r?.verdict) own = { verdict: r.verdict, agent: r.agent, written: r.written };
      } catch {
        own = null; // An unreadable thread: record the verdict as before.
      }
      if (own) {
        const was = `round ${n} of ${task} already carries verdict ${own.verdict} from ${own.agent}${own.written ? `, written at ${clock(own.written)}` : ''}`;
        if (own.verdict !== v) die(`${was}. Your verdict ${v} was not recorded.`);
        say(`${was}; nothing to record`);
        return;
      }
      const prev = one<{ verdict: string; at: string }>(db, 'SELECT verdict, at FROM verdict_overrides WHERE task_id = ? AND n = ?', task, Number(n));
      if (prev?.verdict === v) {
        say(`round ${n} of ${task} already has verdict ${v} from you, set at ${clock(prev.at)}`);
        return;
      }
      run(db, 'INSERT OR REPLACE INTO verdict_overrides (task_id, n, verdict, at) VALUES (?, ?, ?, ?)', task, Number(n), v, now());
      logEvent(db, 'verdict', `developer set verdict ${v} for round ${n}${prev ? ` (was ${prev.verdict}, set at ${prev.at})` : ''}`, { task });
      say(`round ${n} of ${task}: verdict ${v} (from you)${prev ? `; it was ${prev.verdict}, set at ${clock(prev.at)}` : ''}`);
      return;
    }
    case 'cap': {
      const [task, n, ...extra] = rest;
      if (!task || extra.length || (n !== undefined && !/^[1-9]\d{0,3}$/.test(n))) die('usage: cap <task> [<n>], where n is a whole number of reviewer rounds, at least 1');
      const t = q.task(db, task);
      if (!t) die(`no task ${task}`);
      if (n === undefined) {
        const rc = roundCapFor(db, t);
        say(`cap for ${task}: ${rc.cap} reviewer rounds, ${roundCapSource(rc)}`);
        say(`To change it for this task: callboard cap ${task} <reviewer rounds>. For the default: ${maxRoundsCommand(rc).command}${rc.from === 'task' ? ', which does not reach a task with its own cap' : ''}`);
        return;
      }
      const was = roundCapFor(db, t);
      run(db, 'UPDATE tasks SET cap = ? WHERE id = ?', Number(n), task);
      logEvent(db, 'cap', `developer set the reviewer-round cap to ${n}`, { task });
      say(`cap for ${task}: ${n} reviewer rounds, set for this task (it was ${was.cap}, ${roundCapSource(was)}); review.max-rounds no longer changes it`);
      return;
    }
    case 'ack': {
      // Acknowledges the converged round or the finished report, not the task: a later one is news again.
      const a = args(rest, { all: { type: 'boolean' }, workspace: { type: 'string' }, initiative: { type: 'string' }, report: { type: 'string' } });
      const ids = namedTasks('ack', a.positionals, a.values, 'ack <task>... | ack <task> --report R<n> | ack --all [--workspace W] [--initiative I]');
      // Bound to the report the developer read: refused if another one is the task's news now.
      if (a.values.report !== undefined) {
        if (ids.length !== 1) die('--report goes with one task: ack <task> --report R<n>');
        const stale = staleReport(db, ids[0]!, reportRef(a.values.report));
        if (stale) die(`${stale}; nothing acknowledged`);
      }
      // The reminder that a later convergence is listed again goes with a single ack, not on every line.
      const several = a.values.all || ids.length > 1;
      const ack = (id: string, end: Ending) => {
        if (end.kind === 'converged') {
          run(db, "INSERT INTO acks (task_id, round, commit_sha, at, via, by_agent) VALUES (?, ?, ?, ?, 'ack', ?)", id, end.round.n, end.commit, now(), acting?.agent ?? null);
          logEvent(db, 'ack', `${acting ? `${acting.agent} under delegation` : 'developer'} acknowledged convergence at round ${end.round.n} (${end.commit.slice(0, 10)})`, { task: id });
          if (acting) logDelegated(db, acting, `ack of convergence at round ${end.round.n}`, id);
          say(`${id}: convergence at round ${end.round.n} acknowledged${several ? '' : '; a new submission that converges again is listed again'}`);
        } else {
          run(db, "UPDATE reports SET acked_at = ?, acked_via = 'ack' WHERE id = ?", now(), end.report.id);
          logEvent(db, 'ack', `developer acknowledged report R${end.report.id}`, { task: id });
          say(`${id}: report R${end.report.id} acknowledged${several ? '' : `; the task stays open until: callboard close ${id}`}`);
        }
      };
      if (a.values.all) {
        const { f, where } = filterOf(db, a.values);
        const todo = endedTasks(c, f).filter((x) => !endingAck(db, x.task.id, x.end));
        if (!todo.length) {
          say(`nothing to acknowledge: no converged or finished task${where} is waiting for an ack`);
          return;
        }
        for (const x of todo) ack(x.task.id, x.end);
        say(`acknowledged ${plural(todo.length, 'task')}`);
        return;
      }
      // A change to a round already read ([round-changed]) is the developer's to acknowledge, never a delegate's.
      const ackChange = (id: string, e: { id: number; detail: string }) => {
        const n = /round (\d+)/.exec(e.detail)?.[1] ?? '?';
        run(db, 'INSERT OR IGNORE INTO round_change_acks (event_id, task_id, at) VALUES (?, ?, ?)', e.id, id, now());
        logEvent(db, 'ack', `developer acknowledged that round ${n} changed after Callboard first read it (event ${e.id})`, { task: id });
        say(`${id}: you have read the change to round ${n}${several ? '' : '; a later change to a round is listed again'}`);
      };
      let acked = 0;
      const already: string[] = [];
      const failed: string[] = [];
      for (const id of ids) {
        const t = q.task(db, id);
        if (!t) {
          failLine(`no task ${id}`);
          failed.push(id);
          continue;
        }
        const changed = acting ? null : pendingRoundChange(db, id);
        let snap;
        try {
          snap = taskSnapshot(c, t);
        } catch (e) {
          if (changed) {
            ackChange(id, changed);
            acked++;
            continue;
          }
          failLine(`${id}: cannot read its thread (${(e as Error).message.split('\n')[0]}); nothing to acknowledge`);
          failed.push(id);
          continue;
        }
        const p = snap.prediction;
        const end = endingOf(db, p);
        const was = end ? endingAck(db, id, end) : null;
        if (!end || was) {
          if (changed) {
            ackChange(id, changed);
            acked++;
            continue;
          }
        }
        if (!end) {
          const blocked = blockedByQuestion(db, id, snap);
          failLine(blocked ? `${blocked}; nothing to acknowledge` : `${id} has not ${isSolo(db, id) ? 'finished' : 'converged'} (${describePrediction(p)}); nothing to acknowledge`);
          failed.push(id);
          continue;
        }
        if (was) {
          say(`${id}: ${end.kind === 'converged' ? `round ${end.round.n}` : `report R${end.report.id}`} was already acknowledged at ${clock(was.at)} ${ackVia(was.via)}`);
          already.push(id);
          continue;
        }
        ack(id, end);
        if (changed) ackChange(id, changed);
        acked++;
      }
      if (several) {
        const extra = [already.length && `${already.length} already acknowledged`, failed.length && `${failed.length} failed (${failed.join(', ')})`].filter(Boolean);
        say(`acknowledged ${plural(acked, 'task')}${extra.length ? `; ${extra.join('; ')}` : ''}`);
      }
      return;
    }
    case 'close': {
      const a = args(rest, {
        abandon: { type: 'boolean' }, reason: { type: 'string' }, force: { type: 'boolean' },
        all: { type: 'boolean' }, workspace: { type: 'string' }, initiative: { type: 'string' }, yes: { type: 'boolean' }, report: { type: 'string' },
      });
      const ids = namedTasks('close', a.positionals, a.values, 'close <task>... [--force] | close <task> --report R<n> [--force] | close --all [--workspace W] [--initiative I] [--yes] [--force] | close <task> --abandon --reason TEXT [--force]');
      // Bound to the report the developer read: refused if another one is the task's news now.
      if (a.values.report !== undefined) {
        if (ids.length !== 1 || a.values.abandon) die('--report goes with one finished task: close <task> --report R<n>');
        const stale = staleReport(db, ids[0]!, reportRef(a.values.report));
        if (stale) die(`${stale}; nothing closed`);
      }
      if (a.values.reason !== undefined && !a.values.abandon) die('--reason goes with --abandon');
      if (a.values.abandon && a.values.all) die('close --all closes only converged or finished tasks; close any other task by itself with --abandon --reason');
      if (a.values.abandon && ids.length > 1) die('--abandon closes one task at a time; name one task');
      if (a.values.yes && !a.values.all) die('--yes goes with --all');
      const o: CloseOpts = { abandon: a.values.abandon, reason: a.values.reason, force: a.values.force };
      freshenSessions(c, c.out, ids);
      let targets = ids;
      if (a.values.all) {
        const { f, where } = filterOf(db, a.values);
        const todo = endedTasks(c, f);
        if (!todo.length) {
          say(`nothing to close: no open task${where} has converged or finished`);
          return;
        }
        // Never silent: what it would close, then a confirmation.
        say(`close --all would close ${plural(todo.length, 'task')}${where}:`);
        for (const { task: t, end } of todo) {
          say(`  ${t.id}  ${t.title || t.branch}: ${endingText(end)}`);
          for (const l of closePreview(c, t, o)) say(`    ${l}`);
          for (const r of closeRefusals(c, t, { force: o.force })) say(`    refused if closed now: ${r}`);
        }
        if (!a.values.yes) {
          if (!stdinIsTerminal()) die('close --all needs --yes when no terminal is attached; nothing was closed');
          process.stdout.write(`Close ${todo.length === 1 ? 'this task' : `these ${todo.length} tasks`}? [y/N] `);
          const answer = stdinLines()();
          if (!/^\s*y(es)?\s*$/i.test(answer ?? '')) die('not confirmed; nothing was closed');
        }
        targets = todo.map((x) => x.task.id);
        freshenSessions(c, c.out, targets);
      }
      let closed = 0;
      const failed: string[] = [];
      for (const id of targets) {
        // Each close is judged on the task as it is now, after earlier ones shut down.
        if (!q.task(db, id)) {
          failLine(`no task ${id}`);
          failed.push(id);
        } else if (runClose(c, id, o, say)) {
          closed++;
          if (acting) logDelegated(db, acting, `close of ${id}`, id);
        } else {
          failLine(`${id} not closed; nothing was changed`);
          failed.push(id);
        }
      }
      if (targets.length > 1 || a.values.all) say(`closed ${plural(closed, 'task')}${failed.length ? `; ${failed.length} failed (${failed.join(', ')})` : ''}`);
      return;
    }
    case 'park': {
      if (rest[0] === 'show') {
        const t = q.task(db, rest[1] ?? '');
        if (!t) die(`usage: park show <task>; no task ${rest[1] ?? ''}`);
        say(notesText(c, t, clock));
        return;
      }
      const a = args(rest, { reason: { type: 'string' }, now: { type: 'boolean' } });
      const t = q.task(db, a.positionals[0] ?? '');
      if (!t || a.positionals.length !== 1) die(`usage: park <task> [--reason TEXT] [--now]${a.positionals[0] && !t ? `; no task ${a.positionals[0]}` : ''}`);
      freshenSessions(c);
      for (const l of attempt(() => parkTask(c, t, { reason: a.values.reason, now: a.values.now, by: acting?.agent }))) say(l);
      if (acting) logDelegated(db, acting, `park of ${t.id}`, t.id);
      // Typed in now when the session is free, rather than on the watcher's next pass.
      const lock = tickLock(db, 'park', say);
      if ('heldBy' in lock) {
        say(`the park requests go in on the watcher's next pass: ${holderText(lock.heldBy)} held the tick lock for ${LOCK_WAIT_S}s`);
        return;
      }
      try {
        const now = q.task(db, t.id)!;
        if (parkState(now)?.kind === 'parking') parkPass(c, now);
      } finally {
        lock.release();
      }
      return;
    }
    case 'resume': {
      const a = args(rest, { force: { type: 'boolean' } });
      const t = q.task(db, a.positionals[0] ?? '');
      if (!t || a.positionals.length !== 1) die(`usage: resume <task> [--force]${a.positionals[0] && !t ? `; no task ${a.positionals[0]}` : ''}`);
      freshenSessions(c);
      const r = attempt(() => resumeTask(c, q.task(db, t.id)!, { force: a.values.force, by: requester() }));
      for (const l of r.lines) say(l);
      for (const x of r.results) say(`${x.participant}: ${x.outcome}`);
      if (acting) logDelegated(db, acting, `resume of ${t.id}${r.results.length ? ` (${r.results.map((x) => `${x.participant}: ${x.outcome}`).join('; ')})` : ''}`, t.id);
      return;
    }
    case 'reopen': {
      const t = q.task(db, rest[0] ?? '');
      if (!t) die(`usage: reopen <task>; no task ${rest[0] ?? ''}`);
      if (!t.closed_at) die(`${t.id} is not closed`);
      for (const l of reopenTask(db, t)) say(l);
      return;
    }
    case 'handoff': {
      const [sub, target] = rest;
      if (sub === 'list') {
        const rows = all<HandoffRow>(db, `SELECT * FROM handoffs ${target ? 'WHERE task_id = ?' : ''} ORDER BY id`, ...(target ? [target] : []));
        for (const h of rows) {
          const to = q.participant(db, h.to_participant);
          say(`H${h.id} ${h.task_id} ${h.kind} → ${to?.agent_name} [${h.status}]${h.round !== null ? ` round ${h.round}` : ''}${h.commit_sha ? ` @${h.commit_sha.slice(0, 10)}` : ''} sent=${h.sent_at ?? '-'} received=${h.received_at ?? '-'} read=${h.read_at ?? '-'} acted=${h.acted_at ?? '-'}${h.hold_reason ? `\n    ${h.hold_reason}` : ''}`);
        }
        return;
      }
      const id = idNum(target, 'H');
      const h = one<HandoffRow>(db, 'SELECT * FROM handoffs WHERE id = ?', id);
      if (!h) die(`no handoff H${id}`);
      if (sub === 'show') {
        const to = q.participant(db, h.to_participant)!;
        say(`H${h.id} ${h.kind} for task ${h.task_id} → ${to.agent_name} (${to.role}, ${to.harness}, ${to.profile}, ${to.adapter_ref ?? 'no session'})`);
        say(`trigger ${h.trigger_key} · branch ${h.branch}${h.round !== null ? ` · round ${h.round}` : ''} · commit ${h.commit_sha ?? '-'} · round hash ${h.round_hash?.slice(0, 16) ?? '-'}`);
        say(`status ${h.status} · created ${h.created_at} · sent ${h.sent_at ?? '-'} · received ${h.received_at ?? '-'} · read ${h.read_at ?? '-'} · acted ${h.acted_at ?? '-'}`);
        if (h.receipt) say(`receipt: ${h.receipt}`);
        if (h.hold_reason) say(`note: ${h.hold_reason}`);
        say('----- exact prompt text -----');
        say(handoffText(h));
        say('-----------------------------');
        return;
      }
      if (sub === 'resolve') {
        const a = args(rest.slice(2), { delivered: { type: 'boolean' }, resend: { type: 'boolean' } });
        // Uncertain (Callboard stopped while typing it), or typed with no evidence yet that it arrived.
        const unconfirmed = h.status === 'sent' && !h.received_at;
        // Received by a session that has since been replaced: the new session never saw it, so it may be sent again.
        const current = q.latestLaunch(db, h.to_participant);
        const elsewhere = h.status === 'sent' && !!h.received_at && h.launch_id !== null && current !== undefined && current.id !== h.launch_id;
        if (elsewhere && a.values.resend) {
          tx(db, () => requeueHandoff(db, h, `resend approved by the developer: L${h.launch_id} received it, and L${current.id} is the session now`));
          logEvent(db, 'handoff-resolved', `H${id} resolved by the developer: resend to L${current.id}`, { task: h.task_id });
          say(`H${id} will be sent to the current session (L${current.id}) when it is idle`);
          return;
        }
        if (h.status !== 'uncertain' && !unconfirmed) {
          die(h.status === 'sent'
            ? `H${id} was received (${h.receipt ?? 'before Callboard recorded receipts'}) by the current session${h.launch_id ? ` (L${h.launch_id})` : ''}; nothing to resolve`
            : `H${id} is ${h.status}, not uncertain or unconfirmed`);
        }
        if (!!a.values.delivered === !!a.values.resend) die('pass exactly one of --delivered or --resend');
        if (a.values.delivered) {
          run(db, "UPDATE handoffs SET status = 'sent', sent_at = COALESCE(sent_at, sending_at, ?), hold_reason = 'marked delivered by the developer', received_at = ?, receipt = 'marked delivered by the developer' WHERE id = ?", now(), now(), id);
        } else {
          tx(db, () => {
            run(db, "UPDATE handoffs SET status = 'pending', hold_reason = 'resend approved by the developer', sent_at = NULL WHERE id = ?", id);
            // The send it replaces no longer makes the recipient look busy, so the resend can go once it is idle.
            run(db, 'DELETE FROM hook_events WHERE spool_name = ?', `delivered-H${id}`);
          });
        }
        logEvent(db, 'handoff-resolved', `H${id} resolved by the developer: ${a.values.delivered ? 'delivered' : 'resend'}`, { task: h.task_id });
        say(`H${id} ${a.values.delivered ? 'marked delivered' : 'will be resent when the recipient is idle'}`);
        return;
      }
      die('usage: handoff show|list|resolve');
    }
    case 'pr': {
      // pr seen|retry|ready|restore|keep <task>, developer actions (LANES); the agent signal pr --task is handled above.
      const t = q.task(db, rest[1] ?? '');
      if (!PR_SUBS.includes(rest[0] ?? '') || !rest[1]) die('usage: pr seen|retry|ready|restore|keep <task>');
      if (!t) die(`no task ${rest[1]}`);
      if (rest[0] === 'retry') {
        const { positionals: more, values } = args(rest.slice(2), { over: { type: 'string' } });
        if (more.length) die('usage: pr retry <task> [--over <commit>]');
        if (values.over !== undefined) {
          if (acting) die('only the developer lets a push replace a commit on GitHub (pr retry --over)');
          try {
            allowOver(db, t.id, values.over);
          } catch (e) {
            die((e as Error).message);
          }
        }
        const n = retryPublish(db, t.id) + retryPosts(db, t.id) + (sayGone(db, t.id) ? 1 : 0);
        if (!n) {
          say(`${t.id}: Callboard has nothing it could not publish; nothing changed`);
          return;
        }
        logEvent(db, 'publish-retry', `${byWhom(acting)} asked Callboard to try again what it could not publish`, { task: t.id });
        if (acting) logDelegated(db, acting, `pr retry of ${t.id}`, t.id);
        say(`${t.id}: Callboard tries again on its next pass`);
        return;
      }
      if (rest[0] === 'ready' || rest[0] === 'restore' || rest[0] === 'keep') {
        try {
          say(rest[0] === 'ready' ? askReady(db, t) : rest[0] === 'restore' ? restoreBody(db, t) : keepBody(db, t));
        } catch (e) {
          die((e as Error).message);
        }
        return;
      }
      const pr = q.pr(db, t.id);
      if (!pr) die(`${t.id} has no PR recorded; its author records one with callboard pr --task ${t.id} --url <url>`);
      run(db, 'UPDATE prs SET seen_at = ? WHERE task_id = ?', now(), t.id);
      // A closed PR is read seldom, and this often follows its being reopened.
      pollAgain(db, 'task_id = ?', t.id);
      logEvent(db, 'pr-seen', `the developer saw PR #${pr.number}'s activity`, { task: t.id });
      say(`PR #${pr.number} of ${t.id} seen; [pr-review] and [pr-closed] come back only for newer activity`);
      return;
    }
    case 'ci': {
      const named = ciRunArgs(rest);
      if (!named) die(`usage: ${CI_RUN_USAGE}`);
      const { task: id, after } = named;
      const by = acting as Acting | null;
      let done = '';
      try {
        done = askRun(db, id, after, by?.agent ?? 'developer');
      } catch (e) {
        die(`ci run: ${(e as Error).message}`);
      }
      logEvent(db, 'ci-run', `a run of CI asked for${after ? ` after ${after}` : ''} ${byWhom(by)}`, { task: id });
      if (by) logDelegated(db, by, `ci run ${id}${after ? ` --after ${after}` : ''}`, id);
      say(done);
      return;
    }
    case 'private-name': {
      const a = args(rest, { pr: { type: 'boolean' } });
      const [sub, id, ...extra] = a.positionals;
      if (sub !== 'dismiss' || !id || extra.length) die('usage: private-name dismiss <task> [--pr]');
      const t = q.task(db, id);
      if (!t) die(`no task ${id}`);
      // Apart from the commits: saying that what the PR shows may stay must not let another name be pushed.
      if (a.values.pr) {
        if (!dismissShown(db, t.id)) {
          say(`${t.id}'s PR shows no private name waiting on you; nothing changed`);
          return;
        }
        logEvent(db, 'private-name-dismissed', 'the developer said the private name its PR shows on GitHub may stay there', { task: t.id });
        say(`${t.id}: the private name may stay in its PR's text on GitHub. A name that holds its push still does.`);
        return;
      }
      const r = run(db, "UPDATE private_checks SET dismissed_at = ? WHERE task_id = ? AND dismissed_at IS NULL AND hits_json != '[]'", now(), t.id);
      if (!r.changes) {
        say(`${t.id} has no private name in its commits waiting on you; nothing changed. For one its PR shows: callboard private-name dismiss ${t.id} --pr`);
        return;
      }
      logEvent(db, 'private-name-dismissed', `the developer said the private name found in ${plural(r.changes, 'checked commit')} may be published`, { task: t.id });
      say(`${t.id}: the private name may be published. If its review has converged, the author's next step goes out on the next pass.`);
      return;
    }
    case 'price': {
      const model = rest[1];
      if (rest[0] !== 'dismiss' || !model || rest.length > 2) die('usage: price dismiss <model>');
      if (!dismissPrice(db, model)) die(`${model} has no [price] item: callboard attention lists the models with no price`);
      say(`${model} stays with no price: callboard usage shows its tokens with no cost, and attention does not list it again. To price it later: callboard config set price`);
      return;
    }
    case 'signal': {
      if (rest[0] !== 'dismiss') die('usage: signal dismiss <id>');
      dismissRejection(db, Number(rest[1]));
      say('dismissed');
      return;
    }
    case 'status': {
      const a = viewArgs('status', rest, STATUS_OPTIONS, 'One task: callboard status <task>. One workspace: callboard status --workspace W', Infinity);
      const [id, ...more] = a.positionals;
      const ws = knownWorkspace(db, a.values.workspace);
      if (id === undefined) {
        say(statusText(c, { all: a.values.all, client: ws }));
        return;
      }
      if (more.length) die(`status shows one task at a time, not ${a.positionals.join(', ')}; for all of a workspace's: callboard status --workspace W`);
      if (a.values.all) die(`status ${id} shows the task whether it is open or closed: leave out --all`);
      const t = q.task(db, id);
      const ini = t && q.initiative(db, t.initiative_id);
      if (!t || !ini || (ws !== undefined && ini.client !== ws)) {
        die(ws === undefined ? `no task ${id}; callboard status --all lists every task` : `no task ${id} in workspace ${ws}; callboard status --all --workspace ${ws} lists its tasks`);
      }
      // The advisor's and the writer's own tasks only hold their sessions; status lists neither.
      if (ini.lifecycle === 'advisor' || ini.lifecycle === 'writer') die(`${id} is where the ${ini.lifecycle}'s session lives, not a task status shows: callboard ${ini.lifecycle} status --workspace ${ini.client}`);
      say(statusText(c, { task: t }));
      return;
    }
    case 'agents': {
      const a = viewArgs('agents', rest, { workspace: { type: 'string' }, all: { type: 'boolean' }, task: { type: 'string' }, state: { type: 'string' }, profile: { type: 'string' }, sort: { type: 'string' } },
        'One task\'s sessions: callboard agents --task T. One workspace\'s: callboard agents --workspace W');
      const own = agentWorkspace(db);
      if (own !== undefined && a.values.workspace !== undefined && a.values.workspace !== own) die("a session Callboard launched sees only its own workspace's agents; run callboard agents without --workspace");
      if (a.values.workspace !== undefined && !q.client(db, a.values.workspace)) die(`no workspace ${a.values.workspace}`);
      const sort = a.values.sort ?? 'task';
      if (!(AGENT_SORTS as string[]).includes(sort)) die(`--sort takes ${AGENT_SORTS.join(', ')}`);
      if (a.values.state !== undefined && !(AGENT_STATES as string[]).includes(a.values.state)) die(`--state takes ${AGENT_STATES.join(', ')}`);
      say(agentsText(c, { client: a.values.workspace, all: a.values.all, task: a.values.task, state: a.values.state, profile: a.values.profile, sort: sort as AgentSort }));
      return;
    }
    case 'usage': {
      // export is a word, not a flag: the lane gate may put --workspace before it.
      const a = viewArgs('usage', rest, {
        rows: { type: 'string', multiple: true }, by: { type: 'string', multiple: true }, cols: { type: 'string' }, where: { type: 'string', multiple: true },
        measure: { type: 'string' }, top: { type: 'string' }, 'list-missing': { type: 'string' }, per: { type: 'string' },
        since: { type: 'string' }, until: { type: 'string' }, workspace: { type: 'string' }, json: { type: 'boolean' }, csv: { type: 'boolean' }, turns: { type: 'boolean' },
      }, USAGE_INSTEAD, Infinity);
      const exporting = a.positionals[0] === 'export';
      const extra = a.positionals[exporting ? 1 : 0];
      if (extra !== undefined) unusedArg(exporting ? 'usage export' : 'usage', `"${extra}"`, USAGE_INSTEAD);
      // The pivot's flags mean nothing to a list of calls or turns.
      const list = exporting ? 'usage export' : a.values['list-missing'] !== undefined ? 'usage --list-missing' : null;
      const unused = list && (['rows', 'by', 'cols', 'per', 'top', ...(exporting ? ['measure', 'list-missing'] as const : [])] as const).find((f) => a.values[f] !== undefined);
      if (unused) unusedArg(list, `--${unused}`, `It lists ${exporting ? 'the calls, or with --turns the turns,' : 'turns'} one by one: --where D=V, --since, and --until choose which`);
      const own = agentWorkspace(db);
      if (own !== undefined && a.values.workspace !== undefined && a.values.workspace !== own) die("a session Callboard launched sees only its own workspace's usage; run callboard usage without --workspace");
      if (a.values.workspace !== undefined && !q.client(db, a.values.workspace)) die(`no workspace ${a.values.workspace}`);
      const dims = (flag: string, vs: string[] | undefined) => {
        const out = (vs ?? []).flatMap((v) => v.split(',')).map((v) => dimensionName(v.trim())).filter(Boolean);
        for (const d of out) if (!(DIMENSIONS as readonly string[]).includes(d)) die(`--${flag} takes ${DIMENSIONS.join(', ')}`);
        return out as Dimension[];
      };
      const rowsNamed = [...dims('rows', a.values.rows), ...dims('by', a.values.by)];
      const cols = a.values.cols === undefined || a.values.cols === 'none' ? null : dims('cols', [a.values.cols]);
      if (cols && cols.length !== 1) die('--cols takes one dimension');
      const per = a.values.per;
      if (per !== undefined && !(PERIODS as readonly string[]).includes(per)) die(`--per takes ${PERIODS.join(' or ')}`);
      const missing = a.values['list-missing'];
      const measure = a.values.measure ?? (missing !== undefined ? 'coverage' : 'cost');
      if (!(MEASURES as readonly string[]).includes(measure)) die(`--measure takes ${MEASURES.join(', ')}`);
      if (missing !== undefined && measure !== 'coverage') die('--list-missing lists the turns that did not invoke a skill: it goes with --measure coverage');
      let top: number | null = null;
      if (a.values.top !== undefined) {
        top = Number(a.values.top);
        if (!Number.isInteger(top) || top < 1) die('--top takes a whole number, 1 or more');
      }
      let where: Where = {};
      let since: number | null = null;
      let until: number | null = null;
      try {
        where = parseWhere(a.values.where ?? []);
        if (a.values.since !== undefined) since = parseWhen(a.values.since, nowMs());
        if (a.values.until !== undefined) until = parseWhen(a.values.until, nowMs());
      } catch (e) {
        die((e as Error).message);
      }
      const query: UsageQuery = {
        rows: rowsNamed.length ? rowsNamed : undefined, per: (per ?? null) as Period | null, cols: cols ? cols[0]! : null, where,
        measure: measure as Measure, top, skill: missing ?? null, since, until, client: viewOf(db, a.values.workspace).client,
      };
      if (exporting) {
        if (a.values.csv === a.values.json) die('usage: usage export --csv|--json [--turns] [--where D=V]… [--since WHEN] [--until WHEN] [--workspace W]');
        const what = a.values.turns ? 'turns' : 'calls';
        let recs: ReturnType<typeof usageExport> = [];
        try {
          recs = usageExport(db, query, what);
        } catch (e) {
          die((e as Error).message);
        }
        say(a.values.csv ? toCsv(what === 'turns' ? EXPORT_TURN_COLUMNS : EXPORT_CALL_COLUMNS, recs) : JSON.stringify(recs, null, 2));
        return;
      }
      if (a.values.csv || a.values.turns) die('--csv and --turns go with usage export');
      const err = queryError(query);
      if (err) die(err);
      if (missing !== undefined) {
        const r = missingReport(db, query, missing);
        say(a.values.json ? JSON.stringify(r, null, 2) : missingText(r));
        return;
      }
      const report = usageReport(db, query);
      say(a.values.json ? JSON.stringify(report, null, 2) : usageText(report));
      return;
    }
    case 'probe': {
      // Read-only: would Callboard deliver to this participant right now?
      const p = q.participant(db, rest[0] ?? '');
      if (!p) die(`no participant ${rest[0] ?? ''}`);
      const d = deliverable(c, p);
      const ev = eventState(db, p);
      say(`${p.id}: status ${p.status}, verified ${p.verified ? 'yes' : 'no'}, session ${p.harness_session ?? '-'}, hook state ${ev.state} (${ev.at ?? 'no events'})`);
      say(`deliverable now: ${d.ok ? 'yes' : 'no'} (${d.why})`);
      if (p.adapter_ref) say(`open it: ${c.adapter.attachCommand(p.adapter_ref)}`);
      return;
    }
    case 'attention': {
      const a = viewArgs('attention', rest, { workspace: { type: 'string' }, delegated: { type: 'boolean' } }, 'One task: callboard status <task>. One workspace\'s items: callboard attention --workspace W');
      say(attentionText(c, knownWorkspace(db, a.values.workspace), { delegated: a.values.delegated }));
      return;
    }
    case 'delegated': {
      if (rest[0] === 'take') {
        // A developer action (LANES; never delegated): the item is the developer's until its delegate posts again.
        const ref = rest[1];
        if (!ref || rest.length !== 2) die('usage: delegated take <task>|<item>; callboard delegated lists each item with what to pass');
        const r = takeBack(db, attention(c), ref);
        if (!r.ok) die(r.lines.join('\n'));
        r.lines.forEach((l) => say(l));
        return;
      }
      const a = viewArgs('delegated', rest, { workspace: { type: 'string' } }, 'One task: callboard status <task>. One workspace\'s items: callboard delegated --workspace W');
      say(attentionText(c, knownWorkspace(db, a.values.workspace), { delegated: true }));
      return;
    }
    case 'docs': {
      const [sub, id] = rest;
      const t = q.task(db, id ?? '');
      if (!sub || !['readers', 'show', 'helped'].includes(sub) || !id) die('usage: docs readers <task> --reader TEXT... | docs show <task> [--full] | docs helped <task> yes|partly|no [--note TEXT]');
      if (!t) die(`no task ${id}`);
      if (sub === 'readers') {
        if (process.env['CALLBOARD_PARTICIPANT']) die("a docs task's readers are the developer's call; a session Callboard launched cannot change them");
        const a = args(rest.slice(2), { reader: { type: 'string', multiple: true } });
        const readers = (a.values.reader ?? []).map((r) => r.trim()).filter(Boolean);
        if (!readers.length || a.positionals.length) die('usage: docs readers <task> --reader "<reader and goal>"... (each --reader is one reader and what they want to do)');
        setReaders(db, t.id, readers);
        logEvent(db, 'readers', `readers set: ${readers.join('; ')}`, { task: t.id });
        say(`${t.id} is written for ${readers.length} reader${readers.length === 1 ? '' : 's'}:`);
        for (const r of readers) say(`  - ${r}`);
        say(isDocsTask(db, t) ? 'A session started from now on gets them in its briefing.' : `${t.id} is not planned from a docs template, so its sessions do not use them; plan it with --template docs`);
        return;
      }
      if (sub === 'show') {
        const a = args(rest.slice(2), { full: { type: 'boolean' } });
        for (const l of docsShow(db, t, !!a.values.full)) say(l);
        return;
      }
      const a = args(rest.slice(2), { note: { type: 'string' } });
      const helped = a.positionals[0];
      if ((helped !== 'yes' && helped !== 'partly' && helped !== 'no') || a.positionals.length > 1) die('usage: docs helped <task> yes|partly|no [--note TEXT]');
      if (!isDocsTask(db, t)) die(`${t.id} is not a docs task`);
      const round = lastChecked(db, t.id);
      if (round === null) die(`${t.id} has not converged yet; read it once the editor converges`);
      say(recordRead(db, t, round, helped, a.values.note?.trim() || null));
      return;
    }
    case 'report': {
      const a = args(rest, { raw: { type: 'boolean' } });
      const [sub, id] = a.positionals;
      if (sub !== 'show' || !id || a.positionals.length > 2) die('usage: report show <task> [--raw]');
      const t = q.task(db, id);
      if (!t) die(`no task ${id}`);
      const r = one<ReportRow>(db, 'SELECT * FROM reports WHERE task_id = ? ORDER BY id DESC LIMIT 1', id);
      if (!r) die(`${id} has no report${isSolo(db, id) ? ': its worker has not signalled done' : '; only a solo task\'s worker reports with callboard done'}`);
      const by = q.participant(db, r.by_participant);
      const head = `Report R${r.id} on ${taskLabel(t)}${titleBeyond(t) ? ` ("${titleBeyond(t)}")` : ''} from ${by?.agent_name ?? r.by_participant}, ${clock(r.at)}; outcome ${r.outcome}; ${reportState(r)}`;
      // Scripts, agents, and --raw get the Markdown as written; a person at a terminal reads it rendered.
      if (a.values.raw || !process.stdout.isTTY) {
        say(head);
        say('-----');
        say(r.text.trimEnd());
        say('-----');
        return;
      }
      const width = process.stdout.columns || 80;
      const color = !process.env['NO_COLOR'];
      const lines = [...textLines(head, width, color, { d: true }), textLines('─'.repeat(width), width, color, { d: true })[0]!, '', ...terminalLines(r.text, width, color)];
      if (lines.length < (process.stdout.rows || 24) || !page(lines.join('\n') + '\n')) for (const l of lines) say(l);
      return;
    }
    case 'log': {
      const a = args(rest, { n: { type: 'string', short: 'n' } });
      const task = a.positionals[0];
      if (!task) die('usage: log <task>');
      const rows = all<{ at: string; kind: string; detail: string; participant_id: string | null }>(db,
        'SELECT * FROM (SELECT * FROM events WHERE task_id = ? ORDER BY id DESC LIMIT ?) ORDER BY id', task, Number(a.values.n ?? 40));
      // A discarded task's events stay, without its row: the header is then its ID alone.
      const t = q.task(db, task);
      say(t ? `${taskLabel(t)}${titleBeyond(t) ? `: ${titleBeyond(t)}` : ''}` : task);
      for (const r of rows) say(`${r.at}  ${r.kind.padEnd(20)} ${r.detail}`);
      return;
    }
    case 'derive': {
      const [sub, x] = rest;
      if (sub === 'list') {
        const a = args(rest.slice(1), { workspace: { type: 'string' } });
        const ws = knownWorkspace(db, a.values.workspace);
        const rows = all<DerivationRow & { client: string }>(db,
          `SELECT d.*, i.client FROM derivations d JOIN tasks t ON t.id = d.source_task JOIN initiatives i ON i.id = t.initiative_id
           ${ws !== undefined ? 'WHERE i.client = ?' : ''} ORDER BY d.id`, ...(ws !== undefined ? [ws] : []));
        for (const d of rows) say(`D${d.id} ${d.at} ${d.source_task} → ${d.branch} in ${d.remote ?? d.repo}: ${d.status}${d.task_id ? ` as ${d.task_id}` : ''}${d.reason ? ` (${d.reason})` : ''}`);
        if (!rows.length) say('no derived tasks');
        return;
      }
      const id = idNum(x, 'D');
      if (sub === 'accept') {
        const a = args(rest.slice(2), { 'add-scope': { type: 'string' } });
        const widen = a.values['add-scope'];
        if (widen !== undefined && widen !== 'owner' && widen !== 'repo') die('--add-scope takes owner or repo');
        // No tick lock, as with start: a tick never touches a proposed derivation.
        const dv = acceptDerivation(c, id, widen);
        say(`D${id} started as ${dv.task_id}`);
        return;
      }
      if (sub === 'reject') {
        const a = args(rest.slice(2), { reason: { type: 'string' } });
        rejectDerivation(db, id, a.values.reason ?? '');
        say(`D${id} rejected`);
        return;
      }
      die('usage: derive list | derive accept D<id> [--add-scope owner|repo] | derive reject D<id>');
    }
    case 'relay':
    case 'shadow': {
      // Relaying for a workstream with delivery off: relay show prints the
      // prompt Callboard would send, relay done records that you pasted it.
      // shadow prompt and shadow relayed are their old names; the review
      // commands that shared the shadow command are gone.
      const OLD: Record<string, string> = { prompt: 'show', relayed: 'done' };
      const REMOVED = ['list', 'mark', 'unmark', 'review', 'report'];
      let sub = rest[0];
      if (cmd === 'shadow') {
        if (sub && REMOVED.includes(sub)) die(`shadow ${sub} was removed with the shadow review: Callboard no longer asks you to judge its predictions. To relay a prompt with delivery off: callboard relay show <task>`);
        if (!sub || !OLD[sub]) die('usage: relay show <task> | relay done <task> <trigger> (shadow prompt and shadow relayed are their old names)');
        process.stderr.write(`callboard shadow ${sub} is now callboard relay ${OLD[sub]}\n`);
        sub = OLD[sub];
      }
      const x = rest[1];
      if (sub === 'show') {
        const t = q.task(db, x ?? '');
        if (!x) die('usage: relay show <task>');
        if (!t) die(`no task ${x}`);
        const w = wouldSend(c, t, { fresh: true });
        if (!w) {
          say('No prompt is due: nobody is to be prompted for this task right now.');
          return;
        }
        say(`Paste into ${w.to.agent_name} (${w.to.role}, ${w.to.harness}, profile ${w.to.profile}):`);
        say('-----');
        say(w.text);
        say('-----');
        say(`After pasting: callboard relay done ${t.id} ${w.trigger}`);
        return;
      }
      if (sub === 'done') {
        // The acknowledgement names the turn's trigger, printed by relay
        // show, and is checked against the live turn from the thread.
        const t = q.task(db, x ?? '');
        const named = rest[2];
        if (!x || !named) die('usage: relay done <task> <trigger>, as printed by callboard relay show');
        if (!t) die(`no task ${x}`);
        const w = wouldSend(c, t);
        if (!w) die(`${t.id} has no agent turn to relay right now; nothing recorded`);
        if (named !== w.trigger) {
          die(`the turn has moved on: you named ${named}, but the live turn is ${w.trigger} (${w.to.agent_name}, ${w.to.role}); nothing recorded. Run callboard relay show ${t.id} for the current prompt.`);
        }
        run(db, 'INSERT OR IGNORE INTO relays (task_id, trigger_key, at) VALUES (?, ?, ?)', t.id, w.trigger, now());
        logEvent(db, 'relayed', `relay of ${w.trigger} to ${w.to.agent_name} acknowledged by the developer`, { task: t.id, participant: w.to.id });
        say(`relay of ${w.trigger} to ${w.to.agent_name} (${w.to.role}) recorded`);
        return;
      }
      die('usage: relay show <task> | relay done <task> <trigger>');
    }
    case 'delegate': {
      const [sub, agent] = rest;
      if (sub === 'list') {
        const a = args(rest.slice(1), { workspace: { type: 'string' } });
        if (a.values.workspace !== undefined && !q.client(db, a.values.workspace)) die(`no workspace ${a.values.workspace}`);
        say(delegationsText(db, a.values.workspace));
        // Each delegate's standing instructions in force, counted: instruction list shows them.
        const pairs = all<{ client: string; agent: string }>(db, 'SELECT DISTINCT client, agent FROM delegations ORDER BY agent, client')
          .filter((d) => a.values.workspace === undefined || d.client === a.values.workspace);
        for (const d of pairs) {
          const n = inForceCount(db, d.client, d.agent);
          if (!n) continue;
          const several = delegateWorkspaces(db, d.agent).length > 1;
          say(`${d.agent}${several ? ` in workspace ${d.client}` : ''}: ${n} standing instruction${n === 1 ? '' : 's'} in force (callboard instruction list --agent ${d.agent}${several ? ` --workspace ${d.client}` : ''})`);
        }
        return;
      }
      if (sub === 'handoff') return delegateHandoff(c, rest.slice(1), say);
      if (sub !== 'add' && sub !== 'rm') die('usage: delegate add <agent> --what <kind>[,<kind>...] (--workspace W | --initiative I | --repo PATH) | delegate rm <agent> [--what ...] [scope] | delegate list [--workspace W]');
      if (!agent || agent.startsWith('-')) die(`delegate ${sub} needs the agent's name, for example claude-lead`);
      const a = args(rest.slice(2), { what: { type: 'string' }, workspace: { type: 'string' }, initiative: { type: 'string' }, repo: { type: 'string' } });
      const kinds = kindsOf(a.values.what, sub === 'add');
      const named = a.values.workspace !== undefined || a.values.initiative !== undefined || a.values.repo !== undefined;
      let scope = null;
      try {
        scope = sub === 'add' || named ? delegationScope(db, { ...a.values, repo: a.values.repo === undefined ? undefined : repoRoot(resolve(expandHome(a.values.repo))) }) : null;
      } catch (e) {
        die((e as Error).message);
      }
      const changed = (f: () => string): void => {
        try {
          say(f());
        } catch (e) {
          die((e as Error).message);
        }
      };
      if (sub === 'add') {
        // Decisions are recorded by name: a delegate of this one would read as the developer.
        if (agent.trim().toLowerCase() === 'developer') die('delegate add: Callboard records you by the name developer, so no delegate can have it; choose another');
        changed(() => addDelegation(db, agent, kinds!, scope!));
        for (const k of kinds!) say(`  ${k}: ${KIND_HELP[k]}`);
        say(`Never delegated: delivery on|off, workspace and profile settings, preferences, answers to a task's question, verdicts, and another workspace's work. ${agent} acts with --as ${agent}; from a session Callboard launched, under its own agent name.`);
      } else {
        changed(() => removeDelegation(db, agent, kinds, scope));
      }
      return;
    }
    case 'instruction':
      return instructionCmd(db, rest, say);
    case 'worknote':
      return worknoteCmd(db, rest, say);
    case 'note': {
      // checkDelegated has confirmed the task and the delegation.
      const task = rest[0]!;
      // --until is taken out by hand: the status's own words are left as written.
      const words = rest.slice(1);
      let until: string | null = null;
      const at = words.findIndex((w) => w === '--until' || w.startsWith('--until='));
      if (at >= 0) {
        const value = words[at]!.startsWith('--until=') ? words[at]!.slice('--until='.length) : words[at + 1];
        words.splice(at, words[at]!.startsWith('--until=') ? 1 : 2);
        until = value === undefined ? null : parseUntil(value, nowMs());
        if (!until) die(UNTIL_USAGE);
      }
      const text = words.join(' ').trim();
      if (!text) die(`usage: note <task> "<status>" [--until <time>] --as ${acting!.agent}`);
      if (text.length > 300) die('a status line is at most 300 characters');
      addNote(db, task, acting!.agent, text, until);
      say(`${task}: status from ${acting!.agent} recorded${until ? `, good until ${clock(until)}` : ''}; attention shows it on the items delegated to ${acting!.agent}`);
      return;
    }
    case 'say': {
      // checkDelegated has confirmed the participant and the delegation.
      const a = args(rest, { file: { type: 'string' } });
      const p0 = q.participant(db, a.positionals[0]!)!;
      const words = a.positionals.slice(1).join(' ');
      if (a.values.file !== undefined && words) die('give the text or --file, not both');
      let text = words;
      if (a.values.file !== undefined) {
        try {
          text = readFileSync(a.values.file, 'utf8');
        } catch (e) {
          die(`cannot read ${a.values.file}: ${(e as Error).message}`);
        }
      }
      if (!text.trim()) die(`usage: say <participant> --as ${acting!.agent} "<text>" | --file F`);
      // Under the tick lock: no pass types into the session while say does.
      // A pass that is running finishes first; the watcher lets say in before its next one.
      const lock = tickLock(db, 'callboard say', say, (h) => say(`waiting up to ${LOCK_WAIT_S}s for the tick lock, which ${holderText(h)} holds`));
      if ('heldBy' in lock) die(`say: nothing was typed. ${notTaken(db, lock.heldBy)}`);
      let r: ReturnType<typeof sayInto>;
      try {
        ingestSpool(c);
        refreshParticipants(c);
        r = sayInto(c, q.participant(db, p0.id)!, acting!.agent, text);
      } finally {
        lock.release();
      }
      if ('refuse' in r) die(`say: ${r.refuse}`);
      logDelegated(db, acting!, `say M${r.id} to ${p0.agent_name}: "${excerpt(text, 60)}"`, p0.task_id, p0.id);
      const got = awaitSay(c, p0, r.id, Math.min(receiptTimeout(db), 30) * 1000);
      const release = `callboard release ${p0.id} --as ${acting!.agent}`;
      if (!got.ok && r.unsure) {
        die(`M${r.id} may have been typed into ${p0.agent_name}: tmux stopped answering part way, and ${got.why}. Look before you say it again: ${c.adapter.attachCommand(p0.adapter_ref!)}. Delivery to it is held until: ${release}`);
      }
      if (!got.ok) {
        die(`M${r.id} was typed into ${p0.agent_name}, but ${got.why}. Look: ${c.adapter.attachCommand(p0.adapter_ref!)}. Delivery to it is held until: ${release}`);
      }
      say(`M${r.id} said to ${p0.agent_name} (${got.receipt}). It answers in its chat: read it with ${c.adapter.readCommand(p0.adapter_ref!)}`);
      say(`Delivery to ${p0.id} is held until you are done: ${release}`);
      return;
    }
    case 'message': {
      const [sub, ref] = rest;
      if (sub === 'list') {
        const a = args(rest.slice(1), { workspace: { type: 'string' }, all: { type: 'boolean' } });
        if (a.values.workspace !== undefined && !q.client(db, a.values.workspace)) die(`no workspace ${a.values.workspace}`);
        say(messagesText(db, a.values.workspace, a.values.all === true));
        return;
      }
      if (sub !== 'deliver' && sub !== 'decline') die('usage: message list [--workspace W] [--all] | message deliver X<n> [--file F|-] | message decline X<n> [--reason TEXT]');
      const id = parseMessageRef(ref);
      if (id === null) die(`usage: message ${sub} X<n>, as callboard attention names it`);
      const who = requester();
      const by = who.by === 'delegate' ? who.agent : 'developer';
      /** A delegate's decision, on both tasks. */
      const logBoth = (what: string) => {
        const a = acting as Acting | null;
        for (const task of a?.tasks ?? []) logDelegated(db, a!, what, task);
      };
      // Under the tick lock, as say: no pass types into the session while this does.
      const lock = tickLock(db, `callboard message ${sub}`, say, (h) => say(`waiting up to ${LOCK_WAIT_S}s for the tick lock, which ${holderText(h)} holds`));
      if ('heldBy' in lock) die(`message ${sub}: nothing was done. ${notTaken(db, lock.heldBy)}`);
      try {
        ingestSpool(c);
        refreshParticipants(c);
        if (sub === 'decline') {
          const a = args(rest.slice(2), { reason: { type: 'string' } });
          const r = declineMessage(c, id, by, a.values.reason ?? null);
          if ('refuse' in r) die(`message decline: ${r.refuse}`);
          logBoth(`decline of X${id} to ${messageOf(db, id)!.to_participant}`);
          say(`X${id} declined; ${r.told ? `Callboard tells ${r.told.agent_name} (${r.told.id}) at its next pass${a.values.reason ? ', with your reason' : ''}` : 'its sender\'s task is closed, so nobody is told'}`);
          return;
        }
        const a = args(rest.slice(2), { file: { type: 'string' } });
        let edited: string | null = null;
        if (a.values.file !== undefined) {
          try {
            edited = a.values.file === '-' ? stdinText() : readFileSync(a.values.file, 'utf8');
          } catch (e) {
            die(`cannot read ${a.values.file}: ${(e as Error).message}`);
          }
        }
        const r = deliverMessage(c, id, by, edited);
        if ('refuse' in r) die(`message deliver: ${r.refuse}`);
        const m = messageOf(db, id)!;
        const to = q.participant(db, m.to_participant)!;
        logBoth(`delivery of X${id} to ${to.id}${m.sent_text !== null ? ', edited,' : ''}`);
        if (r.waits === null) say(`X${id} typed into ${to.id} (${to.agent_name}) as H${r.handoff}${m.sent_text !== null ? ', with your edit' : ''}; Callboard tells the sender at its next pass`);
        else say(`X${id} waits for ${to.id}: ${r.waits}. Callboard types it once the session is idle; the sender is told then`);
      } finally {
        lock.release();
      }
      return;
    }
    case 'typing': {
      const p = q.participant(db, rest[0]!)!;
      claimTyping(db, p, acting!.agent);
      say(`${p.id}: the hold your typing causes in the next 10 min is yours to release, with: callboard release ${p.id} --as ${acting!.agent}`);
      return;
    }
    case 'tick': {
      const lock = tickLock(db, 'callboard tick', say);
      if ('heldBy' in lock) die(`no pass ran. ${notTaken(db, lock.heldBy)}`);
      try {
        tick(c);
        progress('sending notifications');
        notifyPass(c);
      } finally {
        lock.release();
      }
      return;
    }
    case 'console': {
      const a = args(rest, { port: { type: 'string' }, workspace: { type: 'string' }, 'new-token': { type: 'boolean' } });
      const o = consoleOpts(db, a.values);
      // No tick lock: the console only reads, and runs beside a watcher.
      startConsole(o).then((h) => {
        say(`Callboard console: ${h.url}`);
        say('Open it in a browser on this machine. It reads Callboard state and never takes the tick lock; run callboard watch for the reconciliation passes. Ctrl-C to stop.');
        say(o.newToken
          ? 'This is a new token: pages opened with the old URL no longer connect.'
          : 'The URL stays the same when you restart the console, so an open page reconnects by itself. callboard console --new-token replaces it.');
      }, (e: Error) => die(`console: ${e.message}`));
      return;
    }
    case 'watch': {
      const a = args(rest, { interval: { type: 'string' }, console: { type: 'boolean' }, port: { type: 'string' }, workspace: { type: 'string' }, 'new-token': { type: 'boolean' } });
      if (!a.values.console && (a.values.port !== undefined || a.values.workspace !== undefined || a.values['new-token'])) die('--port, --workspace, and --new-token go with --console');
      const ms = Number(a.values.interval ?? '3') * 1000;
      const o = a.values.console ? consoleOpts(db, a.values) : null;
      if (!(ms > 0)) die(`--interval is a number of seconds, not ${a.values.interval}`);
      // One watcher at a time, for its whole life. A watcher restarted in
      // place (tmux respawn-pane -k) starts while the old one is still exiting.
      const watching = acquireWaiting(WATCH_LOCK, 'callboard watch', LOCK_WAIT_S, { onWait: (h) => say(watcherWaitLine(h, LOCK_WAIT_S)) });
      if ('heldBy' in watching) die(watcherRefusal(watching.heldBy, LOCK_WAIT_S));
      // A watcher from before per-pass locks takes no watcher lock: it holds
      // the tick lock, without saying what for, for its whole life. Wait for
      // it as for any watcher; an older command's hold lets go in seconds.
      const end = nowMs() + LOCK_WAIT_S * 1000;
      for (let told = false; olderHolder() && nowMs() < end; told = true) {
        if (!told) say(`waiting up to ${LOCK_WAIT_S}s for callboard process ${olderHolder()?.pid}, a Callboard from before per-pass locks that holds the tick lock (its watcher holds it for its whole life), to exit`);
        sleepSync(500);
      }
      const older = olderHolder();
      if (older) {
        watching.release();
        die(`callboard process ${older.pid}, a Callboard from before per-pass locks, still holds the tick lock after ${LOCK_WAIT_S}s; it is most likely a watcher, which holds it for its whole life. If it is a watcher you meant to replace, stop it (kill ${older.pid}) and run callboard watch again; if it is a watcher you want, leave it running`);
      }
      setSetting(db, WATCH_INTERVAL, String(ms / 1000));
      logEvent(db, 'watch-started', `pid ${process.pid}, every ${ms / 1000}s`);
      say(`watching every ${ms / 1000}s (Ctrl-C to stop)`);
      // An event loop rather than a blocking wait, so the console can serve between passes.
      void (async () => {
        if (o) {
          try {
            say(`Callboard console: ${(await startConsole(o)).url}`);
          } catch (e) {
            die(`console: ${(e as Error).message}`);
          }
        }
        // The tick lock is held only while a pass runs, so say, park, close,
        // and tick take it between passes; one that is waiting goes first.
        for (;;) {
          const release = await acquireForPass({
            onStuck: (h) => {
              say(`${stuckLine(h)} To ${stuckAction(h)}`);
              logEvent(db, 'tick-lock', `held by ${holderText(h)}; no pass has run for ${Math.round((nowMs() - h.stuckSince) / 1000)}s; the watcher's passes wait`);
            },
            passes: () => passesOf(db),
          });
          try {
            tick(c);
            progress('sending notifications');
            notifyPass(c);
          } finally {
            release();
          }
          await sleep(ms);
        }
      })();
      return;
    }
    default:
      die(`unknown command "${cmd}"; run callboard help`);
  }
}

if (!existsSync(callboardHome())) {
  /* created on first database open */
}
/**
 * What a write to standard output or error does once its reader has gone
 * (`| head`, a pager that was quit): the rest of the output is dropped, and
 * the command goes on, so it does all of what it was asked, a check records
 * its result, and the exit status is the command's own. watch and console,
 * which have no end of their own, stop when standard output fails: the error
 * arrives between two turns of the event loop, so never inside a pass.
 */
function dropUnreadOutput(cmd: string | undefined): void {
  const unread = (e: NodeJS.ErrnoException) => {
    if (e.code !== 'EPIPE') throw e;
  };
  process.stderr.on('error', unread);
  process.stdout.on('error', (e: NodeJS.ErrnoException) => {
    unread(e);
    if (cmd === 'watch' || cmd === 'console') process.exit();
  });
}

// Run as the CLI, not when a test imports the lane table.
if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  dropUnreadOutput(process.argv[2]);
  main(process.argv.slice(2));
}

/** The task among those whose full check CI runs, as a pass listed it where a session can read it; undefined for any other. */
function ciTask(cwd: string, task: string): CiTasks[string] | undefined {
  const common = commonGitDir(cwd);
  return common ? readCiTasks(common)[task] : undefined;
}

/**
 * What callboard check runs in cwd: with --quick, the quick command and the
 * end-to-end files the change's scope against baseRef gives, refused when the scope needs
 * the full check, since nobody runs less than it gives, unless CI runs the
 * task's full check (readCiTasks), and then only the end-to-end files named,
 * or, where the declaration says so (picks), what the command picks itself;
 * without, the full
 * check, which also records a coverage map when the commit's code maps
 * coverage and has none recorded yet.
 */
function checkPlan(cwd: string, task: string, quick: boolean, baseRef: string, named: string[] = []): { quick?: CheckRun['quick']; map?: { fingerprint: string } } {
  if (quick) {
    const ci = ciTask(cwd, task);
    const sc = scopeFor(cwd, 'HEAD', baseRef, false, ci?.passed);
    if (ci && sc.kind !== 'scoped') die(`${sc.kind === 'unknown' ? `cannot tell what this commit's change needs (${sc.why})` : 'this repository declares no quick check (check-scope.json at its merge base)'}, so there is no quick check to record: run the tests your change affects, and give the command, the test files, and the result in --note or your round. CI runs the full check once the review converges`);
    if (sc.kind === 'undeclared') die(`this repository declares no quick check (check-scope.json at its merge base); run callboard check --task ${task}, the full check`);
    if (sc.kind === 'unknown') die(`cannot tell what this commit's change needs (${sc.why}), so it needs the full check: run callboard check --task ${task}`);
    const picks = ci && sc.decl.picks;
    const isE2e = (f: string) => classOf(f, sc.decl)?.check === 'self';
    const notE2e = named.find((f) => !(isE2e(f) || (picks && isUnit(f, sc.decl))) || !existsSync(join(cwd, f)));
    if (notE2e !== undefined && picks) die(`${notE2e} is not a test file here: --quick picks the files itself, and takes more by their paths from the top of the repository`);
    if (notE2e !== undefined) die(`${notE2e} is not an end-to-end file here: --quick takes those by their paths from the top of the repository, and runs the unit and CLI files by itself`);
    if (picks) return { quick: { command: sc.decl.quick, e2e: [...new Set(named.filter(isE2e))], named: [...new Set(named)], ci: true, picks: sc.scope.need, base: sc.base, baseRef } };
    if (sc.scope.need.kind === 'full' && ci) {
      return { quick: { command: sc.decl.quick, e2e: [...new Set(named)], left: sc.scope.left.flatMap((l) => l.files).sort(), ci: true, base: sc.base, baseRef } };
    }
    if (sc.scope.need.kind === 'full') {
      die(`this commit's change against ${sc.baseRef} needs the full check, which --quick does not cover: run callboard check --task ${task}. Why:\n${reasonLines(sc.scope.reasons).map((l) => `  ${l}`).join('\n')}`);
    }
    return { quick: { command: sc.decl.quick, e2e: [...new Set([...sc.scope.need.e2e, ...named])], left: sc.scope.need.left, base: sc.base, baseRef } };
  }
  const decl = scopeDeclAt(cwd, 'HEAD');
  if (!decl || 'error' in decl || !decl.classes.some((c) => c.check === 'map')) return {};
  const fp = fingerprint(cwd, 'HEAD', decl);
  const common = commonGitDir(cwd);
  return fp && common && !readCoverageMap(common, fp) ? { map: { fingerprint: fp } } : {};
}
