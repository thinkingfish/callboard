// The child that opens a PR, edits one's title and body, or marks one ready for a pass
// (src/github.ts starts it): it reads what the write depends on, writes down
// what it read, checks it, and only then writes, in one process, so no pass
// interval falls between the check and the write however slow GitHub is.
// Usage: node src/ghwrite.ts <dir>
//   reads <dir>/spec.json (WriteSpec), writes <dir>/read.json (WriteRead),
//   and exits as gh did, with its output; or with STOPPED, having written
//   nothing.
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { STOPPED, textAmong, type PrText, type WriteRead, type WriteSpec } from './core/ghwrites.ts';
import { spawnSync } from './spawn.ts';

const dir = process.argv[2]!;
const spec = JSON.parse(readFileSync(join(dir, 'spec.json'), 'utf8')) as WriteSpec;
const read: WriteRead = {};

function save(): void {
  writeFileSync(join(dir, 'read.json.tmp'), JSON.stringify(read));
  renameSync(join(dir, 'read.json.tmp'), join(dir, 'read.json'));
}

function stop(at: NonNullable<WriteRead['stop']>['at'], error = ''): never {
  read.stop = { at, error };
  save();
  process.exit(STOPPED);
}

function call(file: string, args: string[]): { ok: boolean; out: string; err: string } {
  const r = spawnSync(file, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024 });
  const missing = (r.error as NodeJS.ErrnoException | undefined)?.code === 'ENOENT';
  return { ok: r.status === 0, out: r.stdout ?? '', err: missing ? `${file} is not installed or not on PATH` : r.stderr || r.error?.message || '' };
}

let args: string[];
if (spec.kind === 'open') {
  const pushed = call('git', spec.push);
  if (!pushed.ok) stop('push', pushed.err);
  const head = call('gh', spec.head);
  if (!head.ok && !/\b404\b|Not Found/i.test(head.err)) stop('head', head.err);
  read.head = head.ok ? head.out.trim() || null : null;
  if (read.head !== spec.commit) stop('moved');
  const list = call('gh', spec.list);
  if (!list.ok) stop('list', list.err);
  read.newest = Math.max(0, ...(JSON.parse(list.out) as { number: number }[]).map((p) => p.number));
  if (spec.after !== null && read.newest > spec.after) stop('newer');
  args = spec.create;
} else if (spec.kind === 'ready') {
  // One read answers all it depends on: an open draft, on the reviewed commit, with the approved title and body.
  const view = call('gh', spec.view);
  if (!view.ok) stop('view', view.err);
  const p = JSON.parse(view.out) as Partial<PrText> & { state?: string; isDraft?: boolean; headRefOid?: string };
  read.text = { title: p.title ?? '', body: p.body ?? '' };
  read.head = p.headRefOid ?? null;
  if (p.state !== 'OPEN') stop('closed');
  if (p.isDraft === false) stop('ready');
  if (read.head !== spec.commit) stop('moved');
  if (!textAmong(read.text, [spec.text])) stop('changed');
  args = spec.ready;
} else {
  const view = call('gh', spec.view);
  if (!view.ok) stop('view', view.err);
  const t = JSON.parse(view.out) as Partial<PrText>;
  read.text = { title: t.title ?? '', body: t.body ?? '' };
  if (spec.allow && !textAmong(read.text, spec.allow)) stop('changed');
  args = spec.edit;
}
save();
const wrote = call('gh', args);
process.stdout.write(wrote.out);
process.stderr.write(wrote.err);
process.exitCode = wrote.ok ? 0 : 1;
