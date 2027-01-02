// The text of callboard help.
import { DEFAULT_MAX_ROUNDS, PREF_KEYS } from '../core/prefs.ts';

export const USAGE = `callboard — coordinate local agent sessions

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
  workspace forget <old>                free a workspace's former name: --workspace <old> stops working.
                                        Both list the schedules whose saved brief still has <old>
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
  answer Q<id> --approve [--briefing B<n>] [--body F|-] [--comment TEXT] [--anyway] [--ready | --draft] [--commit SHA]
                                        approve a PR-body question ("open it"). --body: your edited body, which the
                                        advisor checks first (advisor check Q<id>); --anyway: approve without the check
                                        (- reads it from stdin), saved as a new version the asker must use.
                                        --briefing: post that briefing on the PR as a comment, where anyone who can
                                        read the repository sees it; without it, none is posted.
                                        A PR Callboard opens, or its draft with no approved text yet, is marked ready
                                        for review; --draft keeps it a draft. An approved draft stays one: --ready
                                        marks it ready. --commit: refuse unless the question is still for that commit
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
  merge [--workspace W]                 the merge line of each repository's base branch: the PRs whose title and body you
                                        approved, in the order they are to merge, and what each still needs. First
                                        approved first. Callboard merges none of them from it but a schedule's auto-merge runs
  merge first <task>                    move a task's PR to the front of its line, with those it is stacked on before it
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
  delegate handoff <agent> [--workspace W] | delegate handoff --as <agent> [--peek] [--answers]
                                        everything a fresh session of any harness resumes from: its
                                        delegations, instructions, notes, held items, open questions
                                        and answers since its last handoff, and the tasks it follows.
                                        A delegate's run is recorded, unless --peek; yours never is.
                                        --answers lists every answer to its questions instead, old and
                                        new, and records nothing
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
                                        keep the rest. pref show with no scope shows each layer's.
                                        add looks for them, once, in PRs that are merged or of closed tasks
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
