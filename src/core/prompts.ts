// Exact text Callboard sends. Every handoff prompt starts with a nonce so the
// harness's own records can prove whether it arrived.
import { pushPolicy, renderPrefs, type Effective } from './prefs.ts';
import { docsSection, short, type DocsCtx } from './docs.ts';

export interface TaskCtx {
  taskId: string;
  title: string;
  initiative: string;
  goal: string;
  branch: string;
  base: string;
  brief: string;
  /** The developer's preferences in effect for this task. */
  prefs: Effective[];
  /** A docs task, or a task that tracks repositories: its charter, readers, tracked repositories, and skills. */
  docs?: DocsCtx | null;
}

/** The docs section of a briefing, with the blank line before it, or ''. */
const docsPart = (t: TaskCtx, p: PartCtx) => (t.docs ? `\n${docsSection(t.docs, p.role)}\n` : '');

export interface PartCtx {
  role: 'author' | 'reviewer' | 'worker';
  agentName: string;
  worktree: string;
  context: string[];
}

export function handoffNonce(id: number): string {
  return `[callboard handoff H${id}]`;
}

const SIGNALS = (t: TaskCtx) =>
  `If you need the developer's judgment (not the other agent's), run:\n` +
  `  callboard ask --task ${t.taskId} "<your question>"\n` +
  `then stop and wait. Callboard pauses this exchange until the developer answers.`;

/** How an author asks for the PR body's approval, and what it does with the answer. */
const PR_BODY = (t: TaskCtx) =>
  `When the review converges, ask the developer to approve the PR body before you open the PR. Write the body to a file and run:\n` +
  `  callboard ask --task ${t.taskId} --kind pr-body --file <path> "PR body ready for ${t.branch}: <one line on the change>"\n` +
  `Callboard keeps a copy of the file as it is when you ask; the developer reads and may edit that copy. ` +
  `An answer that starts with "open it" approves the body. Callboard's answer names the file that holds the approved body, which is the developer's version when they edited it: open the PR with that file's text exactly, without changes, even if your own file changed since you asked. ` +
  `Any other answer is a comment: revise the body as it says, starting from the file the answer names, and ask again the same way.\n` +
  `Before you push, grep the PR body, the diff, and the commit messages for the name of any client the work is for: a public repository must not name one.\n` +
  checkedAgainstLine(t);

/**
 * A docs task's PR body says what the docs were checked against: each
 * tracked repository at the revision it was pinned to, as status shows it
 * once the task converges.
 */
function checkedAgainstLine(t: TaskCtx): string {
  const pinned = (t.docs?.tracked ?? []).filter((x) => /^[0-9a-f]{40}$/.test(x.rev));
  if (!pinned.length) return '';
  return `The PR body of this docs task states what the docs were checked against, in one line: Checked against ${pinned.map((x) => `${x.name}@${short(x.rev)}`).join(', ')}.\n`;
}

/** Reports above this size are refused, by the done command and again when Callboard ingests the signal. */
export const REPORT_LIMIT = 64 * 1024;

/**
 * A solo task's worker: the chore, how to signal done or ask, and the
 * guardrails. Nobody reviews the work, so the report is what the developer
 * reads.
 */
export function workerBriefing(t: TaskCtx, p: PartCtx): string {
  return (
    `You are the worker on Callboard task ${t.taskId} ("${t.title || t.branch}") in initiative ${t.initiative}.\n` +
    (t.goal ? `Initiative goal: ${t.goal}\n` : '') +
    `Branch: ${t.branch} (base ${t.base}). Your worktree: ${p.worktree}\n` +
    `Your Callboard name is ${p.agentName}. Pass --as ${p.agentName} to callboard done and callboard ask.\n` +
    (p.context.length ? `Context supplied for you:\n${p.context.map((c) => `- ${c}`).join('\n')}\n` : '') +
    `\nThis is a solo task: you do the chore by yourself, and nobody reviews it. The developer reads your report instead.\n` +
    (t.brief ? `\nTask:\n${t.brief}\n` : '') +
    docsPart(t, p) +
    `\n${renderPrefs(t.prefs)}\n` +
    `\nWhen you are done, write a report to a file and run:\n` +
    `  callboard done --task ${t.taskId} --note-file <file>\n` +
    `If you could not do the chore, report a no-go instead of leaving the task waiting:\n` +
    `  callboard done --task ${t.taskId} --outcome no-go --note-file <file>\n` +
    `A no-go is a result, not a failure to report: for example, the build fails and fixing it is outside the chore. ` +
    `If the developer's judgment or permission could unblock you, ask first (below).\n` +
    `\nThe report's first line states the result in one sentence; the developer sees it in attention. Then the report states:\n` +
    `- What you did, with the commits, paths, and hashes where they apply.\n` +
    `- The evidence, each item labeled. "Run": you ran it and observed the result yourself; give the command and what it showed. ` +
    `"Reported": someone or something else claims it, such as a reviewer's result, a tool's claim, or a log, and you did not observe it yourself.\n` +
    `- What you did not do, and why, and anything the developer should check.\n` +
    `- For a no-go: the mechanism, meaning what failed and why, and what would reopen the chore.\n` +
    `- Skills invoked: list only the skills you actually invoked, or say none. Mark a skill (beta) when its own text says it is beta. ` +
    `For each beta skill, give concrete friction (what was asked, which instruction misfired, what you did instead) or a confirmation (a default that held). ` +
    `Leave out friction you cannot state that concretely. The pr-guide skill is beta and asks for exactly this feedback.\n` +
    `The report must not be empty, and it is limited to ${REPORT_LIMIT / 1024} KiB. After signalling done, stop: the developer reads the report and closes the task.\n` +
    `If you need the developer's judgment or permission, run:\n` +
    `  callboard ask --task ${t.taskId} "<your question>"\n` +
    `then stop and wait. Callboard pauses the task until the developer answers, and the answer arrives here.\n` +
    `\nGuardrails:\n` +
    `- Never open a pull request, and never push to a branch someone else is using.\n` +
    (pushPolicy(t.prefs) === 'allowed'
      ? `- Anything else that leaves this machine (a publish, a message) needs callboard ask and the developer's answer first. Pushes follow the developer preferences above.\n`
      : `- Anything that leaves this machine (a push, a publish, a message) needs callboard ask and the developer's answer first.\n`) +
    `- Work in your own worktree, ${p.worktree}. The developer's other checkouts are theirs: do not edit them, and leave their uncommitted changes alone.\n` +
    `- Do not stop or kill processes this task did not start. Processes already running, such as servers other sessions use, belong to those sessions: ` +
    `install what the chore asks for, and say in the report when they pick it up (for example, when those sessions restart).\n` +
    `- There is no review: do not run callboard submit or callboard derive.`
  );
}

export function briefing(t: TaskCtx, p: PartCtx): string {
  if (p.role === 'worker') return workerBriefing(t, p);
  const head =
    `You are the ${p.role} on Callboard task ${t.taskId} ("${t.title || t.branch}") in initiative ${t.initiative}.\n` +
    (t.goal ? `Initiative goal: ${t.goal}\n` : '') +
    `Branch: ${t.branch} (base ${t.base}). Your worktree: ${p.worktree}\n` +
    `Your review-exchange name is ${p.agentName}. Pass --as ${p.agentName} to every git review-note and git review-feedback command.\n`;
  const ctx = p.context.length ? `Context supplied for you:\n${p.context.map((c) => `- ${c}`).join('\n')}\n` : '';
  if (p.role === 'author') {
    return (
      head +
      ctx +
      (t.brief ? `\nTask:\n${t.brief}\n` : '') +
      docsPart(t, p) +
      `\n${renderPrefs(t.prefs)}\n` +
      `\nWhen a revision is ready for review, commit it and run:\n` +
      `  callboard submit --task ${t.taskId} --revision <commit> --input <path> [--input <path> ...]\n` +
      `Run it in your worktree: the revision is resolved there, so --revision HEAD means your worktree's HEAD.\n` +
      `Name exactly the files the reviewer should read besides the diff. Callboard forwards only those; nothing from this conversation reaches the reviewer.\n` +
      `When review findings arrive, Callboard will prompt you here. Answer them with git review-note --role author --replies-to <round>.\n` +
      `If the work has to continue in another repository, or on a branch other than ${t.branch}, do not move this session there. Hand it off:\n` +
      `  callboard derive --task ${t.taskId} --repo <path> --branch <name> --note-file <file> [--input <path> ...]\n` +
      `The note and the named files are all the new task's author receives. Callboard starts that task with new sessions when the repo is in the initiative's scope, and asks the developer otherwise. Keep working on ${t.taskId}.\n` +
      PR_BODY(t) +
      SIGNALS(t)
    );
  }
  return (
    head +
    ctx +
    docsPart(t, p) +
    `\n${renderPrefs(t.prefs)}\n\n` +
    `Your worktree has a detached HEAD, so pass --branch ${t.branch} to every bridge command.\n` +
    `Every reviewer round must carry a verdict: --verdict converged when the round has no findings and no open questions, otherwise --verdict findings.\n` +
    `Do not start reviewing yet. Callboard will send you a review request when the author submits. Reply only with the word ready.`
  );
}

export interface FirstReviewArgs {
  id: number;
  revision: string;
  commit: string;
  inputs: string[];
  note: string;
  verdictRule?: boolean;
}

function reviewerSteps(t: TaskCtx, p: PartCtx): string {
  return (
    `Write exactly one round:\n` +
    `  git review-note --as ${p.agentName} --role reviewer --branch ${t.branch} --verdict converged|findings -F <file>\n` +
    `Use --verdict converged only when the round has no findings and no open questions; otherwise use --verdict findings.\n` +
    `Questions for the author go in the round under Open questions. ` +
    SIGNALS(t)
  );
}

export function firstReviewPrompt(t: TaskCtx, p: PartCtx, a: FirstReviewArgs): string {
  return (
    `${handoffNonce(a.id)}\n` +
    `Review request for task ${t.taskId}: branch ${t.branch} at ${a.revision === a.commit ? `commit ${a.commit}` : `revision ${a.revision} (commit ${a.commit})`}, base ${t.base}.\n` +
    (a.inputs.length
      ? `The author supplied these inputs for review. They are the only context from the author:\n${a.inputs.map((i) => `- ${i}`).join('\n')}\n`
      : `The author supplied no inputs beyond the diff.\n`) +
    (a.note ? `Author's note: ${a.note}\n` : '') +
    `\nSteps:\n` +
    `1. In your worktree: git checkout --detach ${a.commit}\n` +
    `2. Review the changes since the merge base with ${t.base}, following the review-exchange skill.\n` +
    `3. ${reviewerSteps(t, p)}`
  );
}

export function reReviewPrompt(
  t: TaskCtx,
  p: PartCtx,
  a: { id: number; round: number; repliesTo: number | null; commit: string; priorRounds: number[]; author: string; inputs: string[] },
): string {
  return (
    `${handoffNonce(a.id)}\n` +
    `${a.author} answered in round ${a.round}${a.repliesTo ? ` (replying to round ${a.repliesTo})` : ''} on ${t.branch}, now at commit ${a.commit}.\n` +
    (a.inputs.length ? `Inputs the author named with this revision:\n${a.inputs.map((i) => `- ${i}`).join('\n')}\n` : '') +
    `\nSteps:\n` +
    `1. In your worktree: git checkout --detach ${a.commit}\n` +
    `2. Read the unread rounds: git review-feedback --as ${p.agentName} --branch ${t.branch}\n` +
    (a.priorRounds.length ? `   Your earlier findings are in round${a.priorRounds.length > 1 ? 's' : ''} ${a.priorRounds.join(', ')}.\n` : '') +
    `3. For each earlier finding, state whether it is resolved or still open, and why. Then review what changed.\n` +
    `4. ${reviewerSteps(t, p)}`
  );
}

export function catchUpPrompt(
  t: TaskCtx,
  p: PartCtx,
  a: { id: number; round: number; reviewed: string; tip: string },
): string {
  return (
    `${handoffNonce(a.id)}\n` +
    `Your round ${a.round} on ${t.branch} has verdict converged for commit ${a.reviewed}, but the branch was at ${a.tip} when you signed it, so the bridge recorded ${a.tip}. ` +
    `The commits in between have not been reviewed.\n` +
    `\nSteps:\n` +
    `1. In your worktree: git checkout --detach ${a.tip}\n` +
    `2. Review what changed since the commit you reviewed: git log --oneline ${a.reviewed}..${a.tip} and git diff ${a.reviewed} ${a.tip}\n` +
    `3. ${reviewerSteps(t, p)}`
  );
}

export function findingsPrompt(
  t: TaskCtx,
  p: PartCtx,
  a: { id: number; round: number; commit: string; reviewer: string },
): string {
  return (
    `${handoffNonce(a.id)}\n` +
    `${a.reviewer} signed review round ${a.round} on ${t.branch} (commit ${a.commit}) with verdict findings.\n` +
    `\nSteps:\n` +
    `1. Read it: git review-feedback --as ${p.agentName} --branch ${t.branch}\n` +
    `2. Follow the review-exchange skill: give every finding one disposition (fixed with the commit, disputed with evidence, or deferred with what would reopen it) and answer the open questions.\n` +
    `3. Commit your fixes, then sign one round:\n` +
    `   git review-note --as ${p.agentName} --role author --branch ${t.branch} --replies-to ${a.round} -F <file>\n` +
    `Signing the round returns the work to the same reviewer.\n` +
    SIGNALS(t)
  );
}

/**
 * body: for a PR-body question, Callboard's copy of the body the developer
 * answered about: their edited version when they changed it, otherwise the
 * copy kept when the question was raised. The asker's own file may have
 * changed since, so the PR uses this one.
 */
export function answerPrompt(t: TaskCtx, a: { id: number; qid: number; question: string; answer: string; kind?: string | null; body?: string | null }): string {
  return (
    `${handoffNonce(a.id)}\n` +
    `The developer answered your question Q${a.qid} on task ${t.taskId}.\n` +
    `Question: ${a.question}\n` +
    `Answer: ${a.answer}\n` +
    (a.kind === 'pr-body'
      ? `This question asked the developer to approve a PR body. ` +
        (a.body ? `The body the developer answered about is Callboard's copy at ${a.body}; your own file may differ from it.\n` : '') +
        `An answer that starts with "open it" approves it: open the PR with ${a.body ? `the text of ${a.body}` : 'the approved body'} exactly, without changes. ` +
        `Any other answer is a comment: revise the body as it says${a.body ? `, starting from ${a.body}` : ''}, and ask again with callboard ask --task ${t.taskId} --kind pr-body --file <path>.\n` +
        `Before you push, grep the PR body, the diff, and the commit messages for the name of any client the work is for: a public repository must not name one.`
      : `Continue the work that was waiting on this answer.`)
  );
}

export interface DerivedFrom {
  taskId: string;
  repo: string;
  branch: string;
  by: string;
}

/** The brief of a derived task: the handoff note and inputs, nothing else. */
export function derivedBrief(src: DerivedFrom, note: string, inputs: { path: string; text: string }[]): string {
  const files = inputs.length
    ? `\nFiles the author named for you, copied when this task was created:\n` +
      inputs.map((i) => `\n--- ${i.path} ---\n${i.text.endsWith('\n') ? i.text : `${i.text}\n`}`).join('')
    : '';
  return (
    `This task continues work from Callboard task ${src.taskId} (${src.repo}, branch ${src.branch}). ` +
    `Its author, ${src.by}, wrote this handoff note:\n\n${note.trim()}\n` +
    files +
    `\nNothing else from that session carries over. If the note leaves out something you need, ask the developer with callboard ask.`
  );
}
