// The review exchange: submit, done, handoff-note, derive, verdict, cap,
// handoff, relay, shadow, and report.
import { execFileSync } from '../spawn.ts';
import { readFileSync, realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { logEvent, now, tx } from '../db.ts';
import { expandHome } from '../paths.ts';
import { writeSpool } from '../spool.ts';
import { checkCommandAt } from '../check.ts';
import { submitCheckLine } from '../core/check.ts';
import { checkBase } from '../cut.ts';
import { needView, standingWith } from '../scope.ts';
import { terminalLines, textLines } from '../core/markdown.ts';
import { type DerivationRow, type HandoffRow, type ReportRow, all, one, q, run } from '../store.ts';
import { type Ctx, handoffText, isSolo, taskSnapshot, wouldSend } from '../engine.ts';
import { clock, reportState } from '../view.ts';
import { NOTE_LIMIT as HANDOFF_NOTE_LIMIT, REPORT_LIMIT } from '../core/prompts.ts';
import { requeueHandoff } from '../park.ts';
import { maxRoundsCommand, roundCapFor, roundCapSource } from '../prefs.ts';
import { REPORT_OUTCOMES, isReportOutcome } from '../core/predict.ts';
import { bridgeVersion, readThread, readThreadCounts } from '../core/thread.ts';
import { decideDocs } from '../docs.ts';
import { taskLabel, titleBeyond } from '../core/names.ts';
import { HANDOFF_LIMIT, acceptDerivation, rejectDerivation } from '../derive.ts';
import { args, die, idNum, knownWorkspace, page, say, stdinText } from './common.ts';
import { ciTask } from './checks.ts';

/** A revision resolved in the checkout at cwd: the full commit, and the repository's shared git directory. */
export function resolveRevision(cwd: string, revision: string): { commit: string; commonDir: string } {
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

/** callboard submit. */
export function submitCmd(rest: string[]): void {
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

/** callboard done. */
export function doneCmd(rest: string[]): void {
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

/** callboard handoff-note. */
export function handoffNoteCmd(rest: string[]): void {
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

/** callboard derive, as a session sends it. */
export function deriveSignal(rest: string[]): void {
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

/** callboard verdict. */
export function verdictCmd(c: Ctx, rest: string[]): void {
  const { db } = c;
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

/** callboard cap. */
export function capCmd(c: Ctx, rest: string[]): void {
  const { db } = c;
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

/** callboard handoff. */
export function handoffCmd(c: Ctx, rest: string[]): void {
  const { db } = c;
  const [sub, target] = rest;
  if (sub === 'list') {
    const rows = all<HandoffRow>(db, `SELECT * FROM handoffs ${target ? 'WHERE task_id = ?' : ''} ORDER BY id`, ...(target ? [target] : []));
    for (const h of rows) {
      const to = q.participant(db, h.to_participant);
      say(`H${h.id} ${h.task_id} ${h.kind} → ${to?.agent_name} [${h.status}]${h.round !== null ? ` round ${h.round}` : ''}${h.commit_sha ? ` @${h.commit_sha.slice(0, 10)}` : ''} trigger=${h.trigger_key} sent=${h.sent_at ?? '-'} received=${h.received_at ?? '-'} read=${h.read_at ?? '-'} acted=${h.acted_at ?? '-'}${h.hold_reason ? `\n    ${h.hold_reason}` : ''}`);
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

/** callboard report. */
export function reportCmd(c: Ctx, rest: string[]): void {
  const { db } = c;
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

/** callboard derive. */
export function deriveCmd(c: Ctx, rest: string[]): void {
  const { db } = c;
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

/** callboard shadow. */
export function shadowCmd(c: Ctx, rest: string[], cmd: string): void {
  const { db } = c;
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
