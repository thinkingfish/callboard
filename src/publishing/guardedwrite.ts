// What the child that writes to GitHub does (src/publishing/ghwrite.ts): it reads what
// the write depends on, writes down what it read, checks it, and only then
// writes. How it runs gh and git is the caller's, so a test can give it
// GitHub's answers in its own process (test/gh-here.ts).
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { STOPPED, textAmong, type PrText, type WriteRead, type WriteSpec } from '../core/ghwrites.ts';

/** Runs gh or git, and says whether it ended well, with its output; err says why when it could not start. */
export type RunCommand = (file: string, args: string[]) => { ok: boolean; out: string; err: string };

/**
 * Reads <dir>/spec.json (WriteSpec), writes <dir>/read.json (WriteRead), and
 * returns gh's output with its outcome as a status; or STOPPED, having
 * written nothing to GitHub.
 */
export function guardedWrite(dir: string, call: RunCommand): { status: number; out: string; err: string } {
  const spec = JSON.parse(readFileSync(join(dir, 'spec.json'), 'utf8')) as WriteSpec;
  const read: WriteRead = {};
  const save = () => {
    writeFileSync(join(dir, 'read.json.tmp'), JSON.stringify(read));
    renameSync(join(dir, 'read.json.tmp'), join(dir, 'read.json'));
  };
  const stop = (at: NonNullable<WriteRead['stop']>['at'], error = '') => {
    read.stop = { at, error };
    save();
    return { status: STOPPED, out: '', err: '' };
  };
  let args: string[];
  if (spec.kind === 'open') {
    const pushed = call('git', spec.push);
    if (!pushed.ok) return stop('push', pushed.err);
    const head = call('gh', spec.head);
    if (!head.ok && !/\b404\b|Not Found/i.test(head.err)) return stop('head', head.err);
    read.head = head.ok ? head.out.trim() || null : null;
    if (read.head !== spec.commit) return stop('moved');
    const list = call('gh', spec.list);
    if (!list.ok) return stop('list', list.err);
    read.newest = Math.max(0, ...(JSON.parse(list.out) as { number: number }[]).map((p) => p.number));
    if (spec.after !== null && read.newest > spec.after) return stop('newer');
    args = spec.create;
  } else if (spec.kind === 'ready') {
    // One read answers all it depends on: an open draft, on the reviewed commit, with the approved title and body.
    const view = call('gh', spec.view);
    if (!view.ok) return stop('view', view.err);
    const p = JSON.parse(view.out) as Partial<PrText> & { state?: string; isDraft?: boolean; headRefOid?: string };
    read.text = { title: p.title ?? '', body: p.body ?? '' };
    read.head = p.headRefOid ?? null;
    if (p.state !== 'OPEN') return stop('closed');
    if (p.isDraft === false) return stop('ready');
    if (read.head !== spec.commit) return stop('moved');
    if (!textAmong(read.text, [spec.text])) return stop('changed');
    args = spec.ready;
  } else if (spec.kind === 'base') {
    const view = call('gh', spec.view);
    if (!view.ok) return stop('view', view.err);
    const p = JSON.parse(view.out) as { baseRefName?: string; isDraft?: boolean };
    read.base = p.baseRefName ?? '';
    // GitHub moves a PR itself when its base branch is deleted after a merge.
    if (read.base === spec.to) return stop('ready');
    if (!spec.from.includes(read.base)) return stop('changed');
    if (spec.draft && p.isDraft !== true) return stop('not a draft');
    args = spec.edit;
  } else {
    const view = call('gh', spec.view);
    if (!view.ok) return stop('view', view.err);
    const t = JSON.parse(view.out) as Partial<PrText>;
    read.text = { title: t.title ?? '', body: t.body ?? '' };
    if (spec.allow && !textAmong(read.text, spec.allow)) return stop('changed');
    args = spec.edit;
  }
  save();
  const wrote = call('gh', args);
  return { status: wrote.ok ? 0 : 1, out: wrote.out, err: wrote.err };
}
