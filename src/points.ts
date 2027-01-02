// The advisor's points go to the author before the developer is asked to
// approve the PR's text (docs/journal/2026-12-30-advisor-routing.md). The
// question waits for the advisor's read, at most 15 minutes; then for the
// author's answers to every point received by then, in one batch a task; then,
// when the author fixed some, for one check of the fixes, at most 15 minutes
// again. Nothing after that holds it, and nothing goes back a second time.
//
// Where a question stands is its row's advice. A fix is a claim until the
// question carries it: its commit has the commit the author named, or its text
// is another than the one the point was made on. src/core/points.ts holds the
// pure rules.
//
// What a look found too late for the author, as the check of the fixes always
// does, was never sent, so it has no row: it stands open. The author may answer
// it all the same, and it shows as a point like the others from then on, but
// marked late: no question waits for it, and the second read is not of it.
import { crashPoint } from './faults.ts';
import { type DB, logEvent, now, tx } from './db.ts';
import { nowMs } from './clock.ts';
import { all, one, q, type QuestionRow, run, type TaskRow } from './store.ts';
import { answerWords, type Carried, countsFixed, listItems, namedList, parseSettle, withoutPoints } from './core/points.ts';
import { firstClaim, pointsPrompt, sectionText } from './core/advisor.ts';
import { flagOf } from './core/digest.ts';
import { givesFigure } from './core/routing.ts';
import { advisorOn, authorOf, type BriefingRow, cancelOwn, type CheckRow, addHandoff, dropLook, adviceComes, latestBriefing, lookComes, lookOf } from './advisor.ts';
import { commentText, publicText, saysNothing } from './publishing/briefingpost.ts';
import { isAncestor, isIn, makesChange } from './followup.ts';
import { changedBetween, commitAt, commitsSince } from './scope.ts';
import { deferring } from './park.ts';
import { measuredFrom } from './stackwork.ts';
import { plural } from './view.ts';
import type { Ctx } from './engine.ts';

/** How long a question waits for one read of the advisor's, once neither a review nor CI holds it. */
export const READ_WAIT_MS = 15 * 60_000;

export interface PointRow {
  id: number;
  /** B<n>.<i>, an item of a briefing, or K<n>.<i>, a finding of a look. */
  name: string;
  task_id: string;
  question_id: number;
  commit_sha: string;
  /** null once the task closed. */
  text: string | null;
  sent_at: string;
  /** null until answered; 1: kept as it is; 0: the author says it is fixed, by fix_commit, by the text (fix_text), or both. */
  kept: number | null;
  fix_commit: string | null;
  fix_text: number;
  answer: string | null;
  answered_by: string | null;
  answered_at: string | null;
  /** When it first counted as fixed: beside a question that carried its fix. */
  fixed_at: string | null;
  /** 1: a finding that was never sent, which the author answered all the same; it holds nothing. */
  late: number;
}

const HOLDS: readonly (string | null)[] = ['advisor', 'author', 'check'];

/** Whether a question waits for the advisor or for the author's answers to it, not for a review or CI. */
export const heldByAdvice = (qn: Pick<QuestionRow, 'status' | 'advice'>): boolean => qn.status === 'waiting' && HOLDS.includes(qn.advice);

/** The points a question waits for: those the author was sent. */
const batchOf = (db: DB, taskId: string): PointRow[] => pointsOf(db, taskId).filter((p) => !p.late);

/** The points a task's author was sent, and the later findings they answered, in order. */
export const pointsOf = (db: DB, taskId: string): PointRow[] => all<PointRow>(db, 'SELECT * FROM advisor_points WHERE task_id = ? ORDER BY id', taskId);

/** Deletes what the points of closed tasks said, with the briefing they quote, and each copy: the comment offered with a question, and the prompts that gave the points to the author and their fixes to the advisor. Those of a briefing kept for the developer to read stay until it goes. */
export function dropPointTexts(db: DB): void {
  run(db, `UPDATE advisor_points SET text = NULL, answer = NULL WHERE text IS NOT NULL AND task_id IN (SELECT id FROM tasks WHERE closed_at IS NOT NULL)
    AND NOT EXISTS (SELECT 1 FROM briefings b WHERE b.task_id = advisor_points.task_id AND b.text IS NOT NULL AND advisor_points.name LIKE 'B' || b.id || '.%')`);
  run(db, `UPDATE questions SET offer_text = NULL WHERE offer_text IS NOT NULL AND task_id IN (SELECT id FROM tasks WHERE closed_at IS NOT NULL)
    AND NOT EXISTS (SELECT 1 FROM briefings b WHERE b.id = questions.offer_briefing AND b.text IS NOT NULL)`);
  // One prompt quotes the points of a briefing and of a look: it goes with the last of them.
  const gone = `IN (SELECT id FROM tasks WHERE closed_at IS NOT NULL AND id NOT IN (SELECT task_id FROM advisor_points WHERE text IS NOT NULL))`;
  run(db, `UPDATE handoffs SET prompt = ?1 WHERE kind = 'advisor-points' AND prompt != ?1 AND status != 'pending' AND task_id ${gone}`, DELETED_PROMPT);
  for (const k of all<{ id: number }>(db, `SELECT id FROM advisor_checks WHERE second = 1 AND task_id ${gone}`)) {
    run(db, "UPDATE handoffs SET prompt = ?1 WHERE kind = 'advisor-check' AND prompt != ?1 AND status != 'pending' AND (trigger_key = ?2 OR trigger_key LIKE ?2 || '#%')", DELETED_PROMPT, `check:K${k.id}`);
  }
}

const DELETED_PROMPT = '(deleted once the task closed, with the advisor\'s points it quoted)';

/** What a written briefing holds against the change, item by item; one from before a list was asked for is one item. */
export function briefingItems(b: Pick<BriefingRow, 'text' | 'disagrees'>): string[] {
  const body = b.disagrees && b.text ? sectionText(b.text, 'disagree') : null;
  return body ? itemsOf(body) : [];
}

function itemsOf(list: string): string[] {
  const { items, problem } = listItems(list);
  return problem ? [list] : items;
}

/** What a look found that the author has not answered and was not sent: each finding by the name they may answer it by. None once its findings are points. */
export function openFindings(db: DB, k: CheckRow): { name: string; text: string }[] {
  if (k.purpose !== 'look' || k.status !== 'findings' || !k.findings || one(db, "SELECT 1 FROM advisor_points WHERE name LIKE ?", `K${k.id}.%`)) return [];
  return itemsOf(k.findings).map((text, i) => ({ name: `K${k.id}.${i + 1}`, text }));
}

/** Every finding on a task's texts that its author may still answer though it was never sent as a point: none before the batch of points closed, which takes in what came in time, nor once a text was approved. */
export function unsentFindings(db: DB, taskId: string): { name: string; text: string; look: CheckRow }[] {
  if ((!isClosed(db, taskId) && !isOver(db, taskId)) || isApproved(db, taskId)) return [];
  return all<CheckRow>(db, "SELECT * FROM advisor_checks WHERE task_id = ? AND purpose = 'look' AND status = 'findings' ORDER BY id", taskId)
    .flatMap((look) => openFindings(db, look).map((f) => ({ ...f, look })));
}

/** The PR-body question the advisor's points on a task stand beside: the one before the developer or on its way there, else the approved one, else the latest. */
export function questionBeside(db: DB, taskId: string): QuestionRow | undefined {
  return one<QuestionRow>(db, `SELECT * FROM questions WHERE task_id = ? AND kind = 'pr-body'
    ORDER BY status IN ('open', 'waiting') DESC, approved_doc IS NOT NULL DESC, id DESC LIMIT 1`, taskId);
}

/** The text a question was asked with. */
const textOf = (db: DB, question: number): string | undefined =>
  one<{ text: string }>(db, "SELECT text FROM documents WHERE question_id = ? AND by = 'agent' ORDER BY version DESC LIMIT 1", question)?.text;

/** What git said of a fix and a question's commit, which never changes: asked once. */
const inCommit = new Map<string, boolean>();

/**
 * Whether a question's commit has the fix a commit made: it has the commit,
 * or, where a rebase replaced that, one that makes the same change, or a
 * commit Callboard itself checked to keep an earlier one's changes, which has
 * it (src/carry.ts). Null when git does not say. That the commit went missing
 * is no sign of the fix: a rewrite can drop it. Nor is the change alone, when
 * the branch had made it before, on the commit the point was made on (`made`)
 * or on those under the fix: it must be there once more.
 */
function hasFix(db: DB, task: TaskRow, fix: string, commit: string, made: string): boolean | null {
  const key = `${task.repo} ${fix} ${commit} ${made}`;
  let has = inCommit.get(key) ?? isIn(task.repo, fix, commit);
  if (has === false && !inCommit.has(key)) {
    const series = (of: string, head = of) => ({ from: measuredFrom(db, task, of), head });
    has = makesChange(task.repo, fix, series(commit), [series(made), series(fix, `${fix}^`)]);
  }
  if (has !== null) inCommit.set(key, has);
  const from = has ? null : one<{ carry_from: string | null }>(db, 'SELECT carry_from FROM submissions WHERE task_id = ? AND commit_sha = ? AND carry IS NOT NULL AND carry_from != commit_sha ORDER BY id DESC LIMIT 1', task.id, commit)?.carry_from;
  return from ? hasFix(db, task, fix, from, made) : has;
}

/**
 * Whether a fix that a question lacks is no longer waited for: its commit has
 * gone from the branch, and the author submitted since they named it, so what
 * they submitted is what they have. Where git does not say, until the
 * question has waited as long as for a read. The point then stands open.
 */
function fixGone(db: DB, task: TaskRow, p: PointRow, qn: QuestionRow): boolean {
  if (p.kept !== 0 || !p.fix_commit || !qn.commit_sha || (p.fix_text && !carriedBy(db, p, qn).newText)) return false;
  const [has, there] = [hasFix(db, task, p.fix_commit, qn.commit_sha, p.commit_sha), isIn(task.repo, p.fix_commit, `refs/heads/${task.branch}`)];
  if (has === null || there === null) return nowMs() - Date.parse(qn.created_at) >= READ_WAIT_MS;
  return !has && !there && !!one(db, 'SELECT 1 FROM submissions WHERE task_id = ? AND commit_sha = ? AND created_at >= ?', task.id, qn.commit_sha, p.answered_at);
}

/** What a question carries of the fix a point's author named. A commit that counted once counts from then on, as a later rebase replaces the commit, not the fix; the wording is each text's own. */
function carriedBy(db: DB, p: PointRow, qn: QuestionRow | undefined): Carried {
  if (!qn) return { hasCommit: false, newText: false };
  const task = q.task(db, p.task_id)!;
  const [then, asked] = [textOf(db, p.question_id), textOf(db, qn.id)];
  return {
    hasCommit: !!p.fix_commit && (!!p.fixed_at || !!qn.commit_sha && hasFix(db, task, p.fix_commit, qn.commit_sha, p.commit_sha) === true),
    newText: qn.id > p.question_id && qn.created_at >= p.sent_at && then !== undefined && asked !== undefined && then !== asked,
  };
}

/** Whether a point is fixed beside a question. */
export const isFixed = (db: DB, p: PointRow, qn: QuestionRow | undefined): boolean => p.kept === 0 && countsFixed(p, carriedBy(db, p, qn));

/** The task's wait for the advisor ended with a question put before the developer: nothing of it holds a later one. */
const isOver = (db: DB, taskId: string): boolean =>
  !!one(db, "SELECT 1 FROM questions WHERE task_id = ? AND advice IN ('answered', 'checked', 'unchecked', 'gone', 'skipped')", taskId);

const isClosed = (db: DB, taskId: string): boolean => !!one(db, 'SELECT 1 FROM questions WHERE task_id = ? AND advice_closed IS NOT NULL', taskId);

const isApproved = (db: DB, taskId: string): boolean => !!one(db, "SELECT 1 FROM questions WHERE task_id = ? AND kind = 'pr-body' AND approved_doc IS NOT NULL", taskId);

const set = (db: DB, qn: QuestionRow, to: Partial<QuestionRow>): void => {
  const cols = Object.keys(to);
  run(db, `UPDATE questions SET ${cols.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`, ...cols.map((k) => (to as Record<string, string | number | null>)[k]!), qn.id);
  Object.assign(qn, to);
};

/** Ends the question's wait: how, with each fix it carries counted from now on. */
function end(db: DB, qn: QuestionRow, advice: NonNullable<QuestionRow['advice']>): true {
  set(db, qn, { advice, advice_from: null });
  for (const p of pointsOf(db, qn.task_id!)) if (!p.fixed_at && isFixed(db, p, qn)) run(db, 'UPDATE advisor_points SET fixed_at = ? WHERE id = ?', now(), p.id);
  cancelPoints(db, qn.task_id!, 'the question went to the developer');
  // What the digest says the briefing left for the developer is what the author did not fix.
  const b = latestBriefing(db, qn.task_id!);
  if (b?.text && b.disagrees && pointsOf(db, b.task_id).some((p) => p.fixed_at && p.name.startsWith(`B${b.id}.`))) {
    const left = textLeft(db, b, qn);
    run(db, 'UPDATE briefings SET flagged = ? WHERE id = ?', left && flagOf(left), b.id);
  }
  return true;
}

/** Calls off the prompt that would give the author the points, while it waits. */
function cancelPoints(db: DB, taskId: string, why: string): void {
  const first = batchOf(db, taskId)[0];
  if (first) cancelOwn(db, pointsKey(first.question_id), why);
}

const pointsKey = (question: number) => `advisor-points:Q${question}`;

/** The task's first look, or its second read; one that was replaced does not count. */
const lookOfTask = (db: DB, taskId: string, second: 0 | 1): CheckRow | undefined =>
  one<CheckRow>(db, "SELECT * FROM advisor_checks WHERE task_id = ? AND purpose = 'look' AND second = ? AND status != 'replaced' ORDER BY id DESC LIMIT 1", taskId, second);

/** Asks for a look at a question's text: with the first read, or as the second. */
export function requestLook(db: DB, client: string, qn: QuestionRow, second: 0 | 1): CheckRow {
  const r = run(db, "INSERT INTO advisor_checks (client, question_id, task_id, version, status, requested_at, purpose, second) VALUES (?, ?, ?, 1, 'waiting', ?, 'look', ?)", client, qn.id, qn.task_id, now(), second);
  logEvent(db, 'advisor-look', second ? `K${r.lastId}: the advisor checks the author's fixes beside Q${qn.id}` : `K${r.lastId}: the advisor looks at the text of Q${qn.id}`, { task: qn.task_id });
  return one<CheckRow>(db, 'SELECT * FROM advisor_checks WHERE id = ?', r.lastId)!;
}

/** A look still under way at a text that another question replaced is asked for again, at the new one. */
function lookFor(db: DB, client: string, qn: QuestionRow, second: 0 | 1): CheckRow | undefined {
  const k = lookOfTask(db, qn.task_id!, second);
  if (!k || k.status !== 'waiting' || k.question_id === qn.id) return k;
  dropLook(db, k, `Q${qn.id} replaced the text it was for`);
  return requestLook(db, client, qn, second);
}

/** Why the author cannot answer now, or null. */
function unreachable(db: DB, task: TaskRow): string | null {
  const author = authorOf(db, task.id);
  if (!q.initiative(db, task.initiative_id)?.delivery) return 'delivery is off';
  if (deferring(task)) return 'the task is parked';
  if (!author) return 'the task has no author';
  return ['offline', 'ended', 'failed'].includes(author.status) || author.state === 'exited' ? `${author.agent_name}'s session is not running` : null;
}

/**
 * Whether nothing of the advisor's holds a PR body's question any more, for
 * one that neither a review nor CI holds: moves its wait on by what came in,
 * and asks for the look, the author's answers, or the second read when each is
 * due. The question's commit is the converged one by then.
 */
export function adviceOpens(c: Ctx, task: TaskRow, qn: QuestionRow): boolean {
  const { db } = c;
  // Its wait ended before a newer revision's review took it back. With no read yet, a skipped change that grew may get its first now.
  if (qn.advice && qn.advice !== 'none' && !HOLDS.includes(qn.advice)) return end(db, qn, qn.advice);
  // Once a text was approved, no read starts by itself, and none holds the next.
  if (isApproved(db, task.id)) return end(db, qn, 'none');
  if (isOver(db, task.id)) return end(db, qn, 'none');
  if (!isClosed(db, task.id) && !firstRead(c, task, qn)) return false;
  return answersIn(c, task, qn);
}

/** Whether the first read is over, and its batch closed: sent to the author, or with nothing in it. */
function firstRead(c: Ctx, task: TaskRow, qn: QuestionRow): boolean {
  const { db } = c;
  const client = q.initiative(db, task.initiative_id)!.client;
  const b = latestBriefing(db, task.id);
  const alone = b?.status === 'skipped';
  const coming = !!b && adviceComes(db, b);
  let look = lookFor(db, client, qn, 0);
  if (!look && advisorOn(db, task) && (coming || b?.status === 'written' || (alone && givesFigure(textOf(db, qn.id) ?? '')))) look = requestLook(db, client, qn, 0);
  // A look follows the briefing: with none to come, it is not taken.
  if (look?.status === 'waiting' && !coming && b?.status !== 'written' && !alone) {
    dropLook(db, look, `no briefing: ${b?.reason ?? 'it is gone'}`);
    look = undefined;
  }
  const from = qn.advice === 'advisor' && qn.advice_from ? qn.advice_from : now();
  const ended = !coming && !lookComes(db, look);
  if (!ended && nowMs() - Date.parse(from) < READ_WAIT_MS) {
    if (qn.advice !== 'advisor' || !qn.advice_from) set(db, qn, { advice: 'advisor', advice_from: from });
    return false;
  }
  // What came after the limit goes to the developer beside the question, whenever a pass takes it in: it asks nothing of the author.
  const inTime = (at: string | null) => !!at && Date.parse(at) - Date.parse(from) < READ_WAIT_MS;
  const briefed = b?.status === 'written';
  const looked = look?.status === 'clean' || look?.status === 'findings';
  const late = !ended || (briefed && !inTime(b.written_at)) || (looked && !inTime(look!.done_at));
  const points = [
    ...(briefed && inTime(b.written_at) ? briefingItems(b).map((text, i) => ({ name: `B${b.id}.${i + 1}`, text, commit: b.commit_sha })) : []),
    ...(look?.status === 'findings' && look.findings && inTime(look.done_at) ? itemsOf(look.findings).map((text, i) => ({ name: `K${look!.id}.${i + 1}`, text, commit: qn.commit_sha ?? b!.commit_sha })) : []),
  ];
  // Skipped, with no look: there was no read, so a later convergence is judged anew.
  if (alone && !look) return end(db, qn, 'none');
  const why = points.length ? unreachable(db, task) : null;
  const author = authorOf(db, task.id)!;
  // At once: a batch that is closed with its points or its prompt not there would never be answered.
  return tx(db, () => {
    set(db, qn, { advice_closed: now() });
    crashPoint('advice-closed');
    if (!points.length) return end(db, qn, late ? 'late' : briefed || looked ? 'read' : 'none');
    if (why) {
      logEvent(db, 'advice-open', `Q${qn.id}: ${plural(points.length, 'point')} of the advisor's not sent to the author: ${why}`, { task: task.id });
      return end(db, qn, 'gone');
    }
    const at = now();
    for (const p of points) run(db, 'INSERT INTO advisor_points (name, task_id, question_id, commit_sha, text, sent_at) VALUES (?, ?, ?, ?, ?, ?)', p.name, task.id, qn.id, p.commit, p.text, at);
    set(db, qn, { advice: 'author', advice_from: null });
    logEvent(db, 'advice-points', `${points.map((p) => p.name).join(', ')} go to ${author.agent_name}; Q${qn.id} waits for the answers`, { task: task.id });
    crashPoint('advice-saved');
    const last = one<{ n: number | null }>(db, 'SELECT MAX(n) AS n FROM rounds WHERE task_id = ?', task.id)?.n ?? 0;
    addHandoff(db, task, pointsKey(qn.id), 'advisor-points', author, last, (id) => pointsPrompt({ id, taskId: task.id, question: qn.id, points }));
    return true;
  });
}

/** Whether the author answered every point, the question carries each fix they named, and the second read of the fixes is over. */
function answersIn(c: Ctx, task: TaskRow, qn: QuestionRow): boolean {
  const { db } = c;
  const points = batchOf(db, task.id);
  if (!points.length) return end(db, qn, qn.advice && !HOLDS.includes(qn.advice) ? qn.advice : 'none');
  // A fix that counted once holds no later text, even one that lacks it: its answer stands (settleRead), and the point shows as open.
  if (points.some((p) => p.kept === null || (p.kept === 0 && !p.fixed_at && !isFixed(db, p, qn) && !fixGone(db, task, p, qn)))) {
    const why = unreachable(db, task);
    if (!why) {
      if (qn.advice !== 'author') set(db, qn, { advice: 'author', advice_from: null });
      return false;
    }
    logEvent(db, 'advice-open', `Q${qn.id} goes to the developer with points open: ${why}`, { task: task.id });
    return end(db, qn, 'gone');
  }
  for (const p of points) if (!p.fixed_at && isFixed(db, p, qn)) run(db, 'UPDATE advisor_points SET fixed_at = ? WHERE id = ?', now(), p.id);
  const lost = points.filter((p) => p.kept === 0 && !p.fixed_at && !isFixed(db, p, qn));
  if (lost.length && qn.advice !== 'check') logEvent(db, 'advice-open', `Q${qn.id} waits no longer for ${lost.map((p) => p.name).join(', ')}: the commit named as the fix is not on ${task.branch} any more, and nothing shows that its change is`, { task: task.id });
  // Nothing to check where no fix is in.
  if (points.every((p) => p.kept || lost.includes(p))) return end(db, qn, lost.length ? 'gone' : 'answered');
  const client = q.initiative(db, task.initiative_id)!.client;
  const look = lookFor(db, client, qn, 1) ?? (advisorOn(db, task) ? requestLook(db, client, qn, 1) : undefined);
  if (look?.status !== 'waiting') return end(db, qn, look && look.status !== 'failed' ? 'checked' : 'unchecked');
  const from = qn.advice === 'check' && qn.advice_from ? qn.advice_from : now();
  if (!lookComes(db, look) || nowMs() - Date.parse(from) >= READ_WAIT_MS) return end(db, qn, 'unchecked');
  if (qn.advice !== 'check' || !qn.advice_from) set(db, qn, { advice: 'check', advice_from: from });
  return false;
}

/** A review or CI holds the question again, or its author has to renew its text: its wait for the advisor starts anew after that, and its comment is made anew. */
export function adviceTakenBack(db: DB, qn: QuestionRow): void {
  if (qn.advice === null && qn.offer_briefing === null) return;
  set(db, qn, { offer_briefing: null, offer_text: null, ...(HOLDS.includes(qn.advice) ? { advice: null, advice_from: null } : {}) });
}

/** A new text takes over how long the one it replaces has waited, so asking again wins no more time. */
export function inheritAdvice(db: DB, from: number, to: number): void {
  run(db, "UPDATE questions SET advice = x.advice, advice_from = x.advice_from FROM (SELECT advice, advice_from FROM questions WHERE id = ? AND advice IN ('advisor', 'check')) x WHERE questions.id = ?", from, to);
}

/** What the second read checks: the points that count as fixed, with how, and the commits the change moved between. */
export function secondRead(db: DB, k: CheckRow): { fixed: { name: string; text: string; words: string }[]; from: string; to: string } {
  const points = batchOf(db, k.task_id);
  const qn = one<QuestionRow>(db, 'SELECT * FROM questions WHERE id = ?', k.question_id);
  const to = qn?.commit_sha ?? points[0]!.commit_sha;
  return { fixed: points.filter((p) => p.fixed_at).map((p) => ({ name: p.name, text: p.text ?? '', words: standsAs(db, p, qn).words })), from: points[0]!.commit_sha, to };
}

// ---------------------------------------------------------------- the author's answers

/** An author's answer to one point: the row it is kept in, or, for a finding they were never sent, what its row is made of. */
interface Answered { id: number | null; name: string; text: string; look: CheckRow | null; kept: number; commit: string | null; fixText: number; why: string }

/**
 * What is wrong with an author's answers, in words; else the answers, each
 * commit in full. While a question waits for them, every point sent needs one.
 * After that any still open may be answered, or answered anew; so may what a
 * look found too late to be sent, all of one look's findings at once.
 */
export function settleRead(db: DB, taskId: string, text: string): { problems: string[]; answers: Answered[] } {
  const none = (why: string) => ({ problems: [why], answers: [] });
  const task = q.task(db, taskId);
  if (!task) return none(`no task ${taskId}`);
  if (isApproved(db, taskId)) return none(`the developer approved the text already, with the points as they were`);
  const points = pointsOf(db, taskId);
  const unsent = unsentFindings(db, taskId);
  if (!points.length && !unsent.length) return none(`the advisor has sent the author of ${taskId} no points`);
  const over = isOver(db, taskId);
  const { answers, problems } = parseSettle(text, [...points, ...unsent].map((p) => p.name), (said) => [
    ...(over ? [] : points.filter((p) => p.kept === null).map((p) => p.name)),
    ...unsent.filter((f) => unsent.some((x) => x.look.id === f.look.id && said.includes(x.name))).map((f) => f.name),
  ]);
  if (problems.length) return { problems, answers: [] };
  // The second read is of the fixes of the points sent: another claim now would go unread. A later commit goes through review as any does.
  const sent = points.filter((p) => !p.late);
  if (!over && sent.some((p) => p.fixed_at) && sent.some((p) => answers.some((a) => a.name === p.name))) return none('Callboard has your answers, and the advisor is checking the fixes you named: they stand as they are');
  const beside = questionBeside(db, taskId);
  const out = answers.map((a): Answered => {
    const p = points.find((x) => x.name === a.name);
    const f = unsent.find((x) => x.name === a.name);
    if (p && isFixed(db, p, beside)) problems.push(`${a.name} counts as fixed already: its answer stands`);
    const made = p?.commit_sha ?? madeOn(db, f!.look);
    const commit = a.commit ? commitAt(task.repo, a.commit) : null;
    if (a.commit && (!commit || !isAncestor(task.repo, commit, `refs/heads/${task.branch}`))) problems.push(`${a.name}: ${a.commit} is no commit of ${task.branch}`);
    else if (commit && isAncestor(task.repo, commit, made)) problems.push(`${a.name}: the point was made on ${made.slice(0, 10)}, which has ${a.commit} already; name the commit that fixes it`);
    return { id: p?.id ?? null, name: a.name, text: p?.text ?? f?.text ?? '', look: f?.look ?? null, kept: Number(a.kept), commit, fixText: Number(a.text), why: a.why };
  });
  return { problems, answers: problems.length ? [] : out };
}

/** The commit a look's findings were made on: its question's. */
const madeOn = (db: DB, k: CheckRow): string => one<{ commit: string | null }>(db, 'SELECT commit_sha AS "commit" FROM questions WHERE id = ?', k.question_id)?.commit ?? '';

/** callboard advisor settle: the author's answers, each of which may be given again until it counts as fixed or the text is approved. */
export function ingestSettle(c: Ctx, d: Record<string, unknown>): void {
  const taskId = String(d['task'] ?? '');
  const p = d['participant'] ? q.participant(c.db, String(d['participant'])) : undefined;
  if (!p || p.task_id !== taskId || p.id !== authorOf(c.db, taskId)?.id) throw new Error(`advisor settle for ${taskId}: only its author answers the advisor's points`);
  const { problems, answers } = settleRead(c.db, taskId, String(d['text'] ?? ''));
  if (problems.length) throw new Error(`advisor settle for ${taskId}: ${problems.join('; ')}`);
  const at = String(d['at'] ?? now());
  tx(c.db, () => {
    for (const a of answers) {
      const id = a.id ?? run(c.db, 'INSERT INTO advisor_points (name, task_id, question_id, commit_sha, text, sent_at, late) VALUES (?, ?, ?, ?, ?, ?, 1)',
        a.name, taskId, a.look!.question_id, madeOn(c.db, a.look!), a.text, a.look!.done_at ?? at).lastId;
      run(c.db, 'UPDATE advisor_points SET kept = ?, fix_commit = ?, fix_text = ?, answer = ?, answered_by = ?, answered_at = ?, fixed_at = NULL WHERE id = ?',
        a.kept, a.commit, a.fixText, a.why, p.id, at, id);
    }
    const kept = answers.filter((a) => a.kept).length;
    logEvent(c.db, 'advice-settled', `${p.agent_name} answered the advisor's ${plural(answers.length, 'point')}: ${answers.length - kept} fixed, ${kept} kept`, { task: taskId, participant: p.id });
  });
}

// ---------------------------------------------------------------- what the developer reads

/** callboard briefing skip, for a question that waits for the advisor or for the author's answers: it is before the developer now. Null when none does. */
export function skipWait(db: DB, taskId: string): string | null {
  const qn = one<QuestionRow>(db, "SELECT * FROM questions WHERE task_id = ? AND kind = 'pr-body' AND status = 'waiting' ORDER BY id DESC LIMIT 1", taskId);
  if (!qn || !heldByAdvice(qn)) return null;
  tx(db, () => {
    set(db, qn, { advice_closed: qn.advice_closed ?? now(), status: 'open' });
    end(db, qn, 'skipped');
    offer(db, qn);
    logEvent(db, 'question-raised', `Q${qn.id} raised: the developer called off its wait for the advisor`, { task: taskId });
  });
  return `Q${qn.id} is before you`;
}

/** A briefing's text without its points that count as fixed; null when nothing is left. */
export function textLeft(db: DB, b: BriefingRow, qn: QuestionRow | undefined = questionBeside(db, b.task_id)): string | null {
  const fixed = pointsOf(db, b.task_id).filter((p) => p.name.startsWith(`B${b.id}.`) && isFixed(db, p, qn)).map((p) => Number(p.name.split('.')[1]));
  return b.text ? withoutPoints(b.text, fixed) || null : null;
}

/** Keeps, with a question before the developer, the briefing its approval may name and the comment as they see it: at the opening, or when a later briefing comes. */
export function offer(db: DB, qn: QuestionRow): void {
  if (qn.advice === null) return;
  const b = latestBriefing(db, qn.task_id!);
  if (!b || b.id === qn.offer_briefing || b.status !== 'written' || b.deleted_at || b.posted_url || b.audience !== 'pr' || saysNothing(b)) return;
  const text = textLeft(db, b, qn);
  if (publicText(text)) set(db, qn, { offer_briefing: b.id, offer_text: commentText(db, { ...b, text }) });
}

/** What a waiting question waits for, for the developer, and how to have it now. */
export function adviceWait(db: DB, qn: QuestionRow): string {
  const by = qn.advice_from ? `, for at most ${plural(Math.max(1, Math.ceil((Date.parse(qn.advice_from) + READ_WAIT_MS - nowMs()) / 60_000)), 'more minute')}` : '';
  const now = `; callboard briefing skip ${qn.task_id} brings it to you now`;
  if (qn.advice === 'advisor') return `the advisor is reading the change${by}${now}`;
  if (qn.advice === 'check') return `the advisor is checking the author's fixes of its points${by}${now}`;
  const points = batchOf(db, qn.task_id!);
  const open = points.filter((p) => p.kept === null).length;
  const owed = points.filter((p) => p.kept === 0 && !isFixed(db, p, qn));
  return `${open ? `the author has ${plural(open, 'point')} of the advisor's to answer` : `the author said that they fixed ${owed.map((p) => p.name).join(', ')}, and the commit or the text that does is still to come`}${now}`;
}

/** The task's points as the developer reads them: each with what became of it beside the question it stands beside, and for one still open from before that question, what it was made on. */
export function pointViews(db: DB, taskId: string): { name: string; text: string; words: string; standing: 'fixed' | 'kept' | 'open'; on: string | null }[] {
  const qn = questionBeside(db, taskId);
  return pointsOf(db, taskId).map((p) => {
    const { fixed, words } = standsAs(db, p, qn);
    const standing = fixed ? 'fixed' : p.kept ? 'kept' : 'open';
    return { name: p.name, text: p.text ?? '', words, standing, on: standing === 'open' ? madeBefore(db, p, qn) : null };
  });
}

/** What became of a point beside a question, in words. */
function standsAs(db: DB, p: PointRow, qn: QuestionRow | undefined): { fixed: boolean; words: string } {
  const at = carriedBy(db, p, qn);
  const fixed = p.kept === 0 && countsFixed(p, at);
  return { fixed, words: answerWords({ ...p, fixed_at: fixed ? p.fixed_at ?? 'now' : null }, at) };
}

/** The looks at a text that the question replaced whose findings nobody answered: they stay before the developer, read or not, until the author does. */
export function passedLooks(db: DB, qn: QuestionRow): CheckRow[] {
  if (qn.advice === null) return [];
  return all<CheckRow>(db, "SELECT * FROM advisor_checks WHERE task_id = ? AND purpose = 'look' AND status = 'findings' AND question_id < ? ORDER BY id", qn.task_id, qn.id)
    .filter((k) => openFindings(db, k).length);
}

/** How many commits came after the one a point was made on, as of a question, in words. */
function cameAfter(db: DB, taskId: string, made: string, qn: QuestionRow): string {
  const n = made && qn.commit_sha ? since(commitsSince, q.task(db, taskId)!.repo, made, qn.commit_sha) : null;
  return n === null ? 'the change may have moved on' : n ? `${plural(n, 'commit')} came after it` : 'no commit came after it';
}

/** What a point still open was made on, for one from before the question it stands beside: the text and commit, or for a briefing's the change's commit, and what came after. Null where nothing replaced it, and for one that is settled. */
function madeBefore(db: DB, p: PointRow, qn: QuestionRow | undefined): string | null {
  if (!qn || qn.id <= p.question_id) return null;
  const at = p.commit_sha ? ` at commit ${p.commit_sha.slice(0, 10)}` : '';
  return `${p.name[0] === 'K' ? `on the text of Q${p.question_id}${at}, which Q${qn.id} replaced` : `on the change${at}`}; ${cameAfter(db, p.task_id, p.commit_sha, qn)}`;
}

/** Where a look's findings stand, for one at a text that another replaced: the text and commit it was made on, and what came after, as of a question: the one the points stand beside, unless given. Null for a look at that question's own text. */
export function passedText(db: DB, k: CheckRow, qn: QuestionRow | undefined = questionBeside(db, k.task_id)): { on: string; by: number; since: string } | null {
  if (!qn || qn.id <= k.question_id) return null;
  const made = madeOn(db, k);
  const came = cameAfter(db, k.task_id, made, qn);
  const open = openFindings(db, k).length;
  return { on: `the text of Q${k.question_id}${made ? ` at commit ${made.slice(0, 10)}` : ''}`, by: qn.id, since: `${came}${open ? `, and the author has not answered ${(k.count ?? open) > 1 ? 'them' : 'it'}` : ''}` };
}

/** The heading over a look's findings at a text that another replaced. */
export const passedTitle = (p: NonNullable<ReturnType<typeof passedText>>, k: CheckRow): string => `what it found on ${p.on}, which Q${p.by} replaced; ${p.since} (K${k.id})`;

/** A look's unanswered findings as a list, each by its name; null when the author answered them, or it found none. */
export const findingsText = (db: DB, k: CheckRow | undefined): string | null => (k && namedList(openFindings(db, k))) || null;

/** A briefing's text without the points the author fixed or kept, which show below what is open; null when nothing is left. */
export function textOpen(db: DB, b: BriefingRow): string | null {
  const settled = pointViews(db, b.task_id).filter((v) => v.standing !== 'open' && v.name.startsWith(`B${b.id}.`)).map((v) => Number(v.name.split('.')[1]));
  return b.text ? withoutPoints(b.text, settled) || null : null;
}

/** How everything the advisor holds against a task's change and texts stands: what is still open, by name, whether the author was asked or not; and how many they settled, in words. Null when it holds nothing. */
export function pointsStand(db: DB, taskId: string, besides: readonly BriefingRow[] = []): { open: number; top: string; settled: string } | null {
  const views = pointViews(db, taskId);
  const qn = questionBeside(db, taskId);
  const b = latestBriefing(db, taskId);
  const [look, known] = [qn && lookOf(db, qn.id), new Set(views.map((v) => v.name))];
  const open = new Set([
    ...views.filter((v) => v.standing === 'open').map((v) => v.name),
    ...[...(b?.status === 'written' && !b.deleted_at ? [b] : []), ...besides].flatMap((x) => briefingItems(x).map((_, i) => `B${x.id}.${i + 1}`)).filter((n) => !known.has(n)),
    ...[...(look ? [look] : []), ...(qn ? passedLooks(db, qn) : [])].flatMap((k) => openFindings(db, k).map((f) => f.name)),
  ]).size;
  const n = (s: string) => views.filter((v) => v.standing === s).length;
  const settled = n('fixed') + n('kept');
  if (!open && !settled) return null;
  const how = settled ? `${settled} settled (${n('fixed')} fixed, ${n('kept')} kept)` : '0 settled';
  return { open, top: open ? `Of what the advisor said, ${open} open, ${settled} settled.` : `Nothing the advisor said is still open: ${settled} settled.`, settled: `${how}, ${open} open` };
}

/**
 * Whether the author changed the code for one of a briefing's points: yes,
 * once their answers stand and a question carries the commit; open, while that
 * may still come; else no. It stays open while the points' batch is, while the
 * author may still answer or answer otherwise (settleRead), and until each
 * commit named came, unless the task closed or its text was approved first.
 */
export function codeChange(db: DB, b: BriefingRow): 'yes' | 'open' | 'no' {
  if (!b.disagrees) return 'no';
  const qn = questionBeside(db, b.task_id);
  const points = batchOf(db, b.task_id);
  const own = points.filter((p) => p.name.startsWith(`B${b.id}.`));
  const done = !!q.task(db, b.task_id)!.closed_at || !!qn?.approved_doc;
  if (!done && !isOver(db, b.task_id)) {
    if (!isClosed(db, b.task_id)) return 'open';
    if (own.length && !points.some((p) => p.fixed_at)) return 'open';
  }
  const inCode = own.filter((p) => p.kept === 0 && p.fix_commit);
  if (inCode.some((p) => carriedBy(db, p, qn).hasCommit)) return 'yes';
  return inCode.length && !done ? 'open' : 'no';
}

/** The looks whose findings are among the task's points. */
export const pointLooks = (db: DB, taskId: string): number[] =>
  [...new Set(pointsOf(db, taskId).map((p) => /^K(\d+)\./.exec(p.name)?.[1]).filter((x) => x !== undefined).map(Number))];

const counted = new Map<string, number | null>();

/** A count git makes between two commits, which never changes: made once. */
function since(count: (repo: string, from: string, to: string) => number | null, repo: string, from: string, to: string): number | null {
  const key = `${count.name} ${from} ${to}`;
  if (!counted.has(key)) counted.set(key, count(repo, from, to));
  return counted.get(key)!;
}

const filesSince = (repo: string, from: string, to: string): number | null => changedBetween(repo, from, to)?.length ?? null;

/** How the points and the change stand beside a question before the developer, in sentences; none when there is nothing to say. */
export function adviceStands(db: DB, qn: QuestionRow): string[] {
  const out: string[] = [];
  const views = pointViews(db, qn.task_id!);
  const n = (s: string) => views.filter((v) => v.standing === s).length;
  if (views.length) {
    out.push(`The author answered its ${plural(views.length, 'point')} first: ${n('fixed')} fixed, ${n('kept')} kept, ${n('open')} open.`);
    // The advisor did not read this text for them.
    out.push(...views.filter((v) => v.on).map((v) => `${v.name} is ${v.on}.`));
    if (n('fixed')) {
      const k = lookOfTask(db, qn.task_id!, 1);
      // Its one check is of the fixes that stood when it was asked for.
      const fixed = new Set(views.filter((v) => v.standing === 'fixed').map((v) => v.name));
      const later = pointsOf(db, qn.task_id!).filter((p) => fixed.has(p.name) && !(k && !p.late && p.fixed_at && p.fixed_at <= k.requested_at)).map((p) => p.name);
      out.push(k && ['clean', 'findings'].includes(k.status) ? `It checked the fixes${later.length ? `, but not ${later.length > 1 ? 'those' : 'that'} of ${later.join(', ')}` : ''}.` : k?.status === 'waiting' ? 'Its check of the fixes has not ended.' : 'Nobody checked the fixes.');
    }
  }
  const read = lastRead(db, qn.task_id!);
  if (read && qn.commit_sha && read.commit !== qn.commit_sha) {
    const files = since(filesSince, q.task(db, qn.task_id!)!.repo, read.commit, qn.commit_sha);
    out.push(`It read ${read.round ? `round ${read.round}` : `commit ${read.commit.slice(0, 10)}`}; ${files == null ? 'the change moved on' : `${plural(files, 'file')} ${files === 1 ? 'has' : 'have'} changed`} since.`);
  }
  return out;
}

/** The commit the advisor read last on a task, and its review round. */
function lastRead(db: DB, taskId: string): { commit: string; round: number | null } | null {
  const k = one<{ commit: string | null }>(db, `SELECT x.commit_sha AS "commit" FROM advisor_checks k JOIN questions x ON x.id = k.question_id
    WHERE k.task_id = ? AND k.purpose = 'look' AND k.status IN ('clean', 'findings') AND (k.second = 1 OR NOT EXISTS (SELECT 1 FROM briefings b WHERE b.task_id = k.task_id AND b.written_at IS NOT NULL)) ORDER BY k.id DESC LIMIT 1`, taskId);
  const b = one<{ commit: string; round: number }>(db, 'SELECT commit_sha AS "commit", round FROM briefings WHERE task_id = ? AND written_at IS NOT NULL ORDER BY round DESC, id DESC LIMIT 1', taskId);
  if (!k?.commit) return b ?? null;
  const round = one<{ n: number | null }>(db, "SELECT MAX(n) AS n FROM rounds WHERE task_id = ? AND commit_sha = ? AND verdict = 'converged'", taskId, k.commit)?.n ?? null;
  // A briefing the developer asked for since read a later round.
  return b && round !== null && b.round > round ? b : { commit: k.commit, round };
}

/** A look's findings that do not count as fixed, first claim and count, for [advisor]; null when none is left. */
export function findingsLeft(db: DB, k: CheckRow): { first: string; n: number } | null {
  const fixed = new Set(pointViews(db, k.task_id).filter((v) => v.standing === 'fixed').map((v) => v.name));
  const left = itemsOf(k.findings ?? '').filter((_, i) => !fixed.has(`K${k.id}.${i + 1}`));
  return left.length ? { first: firstClaim(left[0]!), n: left.length } : null;
}
