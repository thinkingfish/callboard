// callboard — command-line interface.
// First, so what Callboard prints reaches a pipe inside an agent's sandbox (src/stdio.ts).
import './stdio.ts';
import { existsSync, realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { callboardHome } from './paths.ts';
import { TmuxTimeout } from './adapters/tmux.ts';
import { runNotify } from './notify.ts';
import { USAGE } from './cli/help.ts';
import { type CliIo, begin, ctx, die, io, openOwn, say } from './cli/common.ts';
import { PR_SUBS, laneGate, noDelegate, renamedCommand, sameCommand } from './cli/access.ts';
import { assignCmd, lanesCmd, launchCmd, planCmd, probeCmd, retryCmd, startCmd, templateCmd } from './cli/launching.ts';
import { hookCommand, messageCmd, messageSignal, releaseCmd, sayCmd, signalCmd, typingCmd } from './cli/talking.ts';
import { ackCmd, answeredCmd, askCmd } from './cli/questions.ts';
import { closeCmd, parkCmd, reopenCmd, resumeCmd } from './cli/closing.ts';
import { agentsCmd, gcCmd, priceCmd, statuslineCmd, usageCmd } from './cli/using.ts';
import { capCmd, deriveCmd, deriveSignal, doneCmd, handoffCmd, handoffNoteCmd, reportCmd, shadowCmd, submitCmd, verdictCmd } from './cli/reviews.ts';
import { checkCmd, ciCmd } from './cli/checks.ts';
import { prCmd, prSignal, privateCheckCmd, privateNameCmd } from './cli/publishing.ts';
import { configCmd, finishRenameFirst, prefCmd, workspaceCmd } from './cli/preferences.ts';
import { deliveryCmd, initiativeCmd, journalCmd, taskCmd } from './cli/tasks.ts';
import { mergeCmd } from './cli/merging.ts';
import { ideaCmd, ideaCommand } from './cli/ideas.ts';
import { delegateCmd, instructionCmd, noteCmd, worknoteCmd } from './cli/standing.ts';
import { advisorCmd, advisorSignal, briefingCmd, stackCmd, stackSignal } from './cli/advisor.ts';
import { docsCmd, writerCmd, writerSignal } from './cli/writer.ts';
import { digestCmd, scheduleCommand } from './cli/schedules.ts';
import { attentionCmd, consoleCmd, delegatedCmd, logCmd, statusCmd } from './cli/views.ts';
import { cleanupCmd, resourcesCmd, testsCmd, tickCmd, watchCmd } from './cli/machine.ts';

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
  begin(given);
  noDelegate();
  const renamed = renamedCommand(argv);
  if (renamed.note) process.stderr.write(`callboard: ${renamed.note}\n`);
  argv = laneGate(sameCommand(renamed.argv));
  const [cmd, ...rest] = argv;
  if (!cmd || cmd === 'help' || cmd === '--help' || cmd === '-h') {
    process.stdout.write(USAGE);
    return;
  }
  if (cmd === 'hook') return hookCommand(rest);
  if (cmd === 'statusline') return statuslineCmd(rest);
  if (cmd === 'notify-run') return runNotify();

  // Agent signals go through the spool so a sandboxed agent never opens the database.
  if (cmd === 'submit') return submitCmd(rest);
  if (cmd === 'check') return checkCmd(rest);
  if (cmd === 'ask') return askCmd(rest);

  if (cmd === 'done') return doneCmd(rest);

  if (cmd === 'handoff-note') return handoffNoteCmd(rest);

  if (cmd === 'message' && rest[0] === 'send') return messageSignal(rest);

  // Run by agents before they push, possibly from a sandbox that may not write Callboard's home: it only reads.
  if (cmd === 'private-check') return privateCheckCmd(rest, argv);

  // Reads the repository's journal; in the developer's own shell, also the PR numbers Callboard recorded, when its database is there.
  if (cmd === 'journal') return journalCmd(rest);

  if (cmd === 'idea' && rest[0] === 'propose') return ideaCmd(rest);

  if (cmd === 'pr' && !PR_SUBS.includes(rest[0] ?? '')) return prSignal(rest);

  if (cmd === 'derive' && !['list', 'accept', 'reject'].includes(rest[0] ?? '')) return deriveSignal(rest);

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
  finishRenameFirst(db, argv);

  switch (cmd) {
    case 'workspace':
      return workspaceCmd(c, rest);
    case 'initiative':
      return initiativeCmd(c, rest);
    case 'delivery':
      return deliveryCmd(c, rest);
    case 'task':
      return taskCmd(c, rest);
    case 'schedule':
      return scheduleCommand(db, rest, say);
    case 'idea':
      return ideaCommand(db, rest, say);
    case 'template':
      return templateCmd(c, rest);
    case 'pref':
      return prefCmd(c, rest);
    case 'config':
      return configCmd(c, rest);
    case 'plan':
      return planCmd(c, rest);
    case 'start':
      return startCmd(c, rest);
    case 'retry':
      return retryCmd(c, rest);
    case 'lanes':
      return lanesCmd(c, rest);
    case 'advisor':
      return advisorCmd(c, rest);
    case 'writer':
      return writerCmd(c, rest);
    case 'digest':
      return digestCmd(c, rest);
    case 'stack':
      return stackCmd(c, rest);
    case 'briefing':
      return briefingCmd(c, rest);
    case 'resources':
      return resourcesCmd(c, rest);
    case 'cleanup':
      return cleanupCmd(c, rest);
    case 'gc':
      return gcCmd(c, rest);
    case 'tests':
      return testsCmd(c, rest);
    case 'launch':
      return launchCmd(c, rest);
    case 'assign':
      return assignCmd(c, rest);
    case 'release':
      return releaseCmd(c, rest);
    case 'answer':
    case 'answered':
      return answeredCmd(c, rest, cmd);
    case 'verdict':
      return verdictCmd(c, rest);
    case 'cap':
      return capCmd(c, rest);
    case 'ack':
      return ackCmd(c, rest);
    case 'close':
      return closeCmd(c, rest);
    case 'park':
      return parkCmd(c, rest);
    case 'resume':
      return resumeCmd(c, rest);
    case 'reopen':
      return reopenCmd(c, rest);
    case 'handoff':
      return handoffCmd(c, rest);
    case 'pr':
      return prCmd(c, rest);
    case 'merge':
      return mergeCmd(c, rest);
    case 'ci':
      return ciCmd(c, rest);
    case 'private-name':
      return privateNameCmd(c, rest);
    case 'price':
      return priceCmd(c, rest);
    case 'signal':
      return signalCmd(c, rest);
    case 'status':
      return statusCmd(c, rest);
    case 'agents':
      return agentsCmd(c, rest);
    case 'usage':
      return usageCmd(c, rest);
    case 'probe':
      return probeCmd(c, rest);
    case 'attention':
      return attentionCmd(c, rest);
    case 'delegated':
      return delegatedCmd(c, rest);
    case 'docs':
      return docsCmd(c, rest);
    case 'report':
      return reportCmd(c, rest);
    case 'log':
      return logCmd(c, rest);
    case 'derive':
      return deriveCmd(c, rest);
    case 'relay':
    case 'shadow':
      return shadowCmd(c, rest, cmd);
    case 'delegate':
      return delegateCmd(c, rest);
    case 'instruction':
      return instructionCmd(db, rest, say);
    case 'worknote':
      return worknoteCmd(db, rest, say);
    case 'note':
      return noteCmd(c, rest);
    case 'say':
      return sayCmd(c, rest);
    case 'message':
      return messageCmd(c, rest);
    case 'typing':
      return typingCmd(c, rest);
    case 'tick':
      return tickCmd(c);
    case 'console':
      return consoleCmd(c, rest);
    case 'watch':
      return watchCmd(c, rest);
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
