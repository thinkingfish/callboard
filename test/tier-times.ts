// A node --test reporter that test/run.ts adds beside the usual one: for
// each test file, when it ended, how long it took (its import included), and
// whether it failed, with the tests that did, which the runner names in CI's
// error annotations. The runner reads it to say how long each tier took when
// unit and CLI files run in one node --test process. Its name does not end
// in .test.ts, so the suite itself does not pick it up.
import { relative, resolve } from 'node:path';

interface Event {
  type: string;
  data: { file?: string; name?: string; nesting?: number; success?: boolean; skip?: string | boolean; details?: { duration_ms?: number; passed?: boolean; error?: { failureType?: string; message?: string; cause?: { message?: string } } } };
}

/** One test file's result: its path, when it ended (ms since the epoch), its own duration, and whether it failed. */
export interface FileTime {
  file: string;
  end: number;
  ms: number;
  failed: boolean;
  /** It skipped a test, so what it ran is not all it runs. */
  skipped?: true;
  /** The tests of it that failed, and the first lines of why; absent when none is named. */
  failures?: { name: string; message: string }[];
}

/** The most errors one step may annotate on GitHub. */
const MOST = 10;
/** The longest message kept of a failure: enough to tell what it was. */
const MESSAGE = 500;

/**
 * The workflow commands that name each failing test in an error annotation,
 * which Callboard's PR poll reads for the author's prompt (errorsOf in
 * src/core/ci.ts). A test's text is escaped as GitHub's own toolkit does, so
 * none of it is read as a command.
 */
export function errorAnnotations(times: FileTime[], root: string): string[] {
  const data = (s: string) => s.replaceAll('%', '%25').replaceAll('\r', '%0D').replaceAll('\n', '%0A');
  const property = (s: string) => data(s).replaceAll(':', '%3A').replaceAll(',', '%2C');
  const error = (title: string, message: string) => `::error title=${property(title)}::${data(message)}`;
  const all = times.filter((f) => f.failed).flatMap((f) => {
    const file = relative(root, f.file);
    return f.failures?.length ? f.failures.map((x) => error(`${file}: ${x.name}`, x.message || 'failed')) : [error(file, 'the file failed, and no test of it is named')];
  });
  return all.length <= MOST ? all : [...all.slice(0, MOST - 1), error(`${all.length - MOST + 1} more failing tests`, 'the log names them')];
}

export default async function* tierTimes(source: AsyncIterable<Event>): AsyncGenerator<string> {
  const files = new Map<string, FileTime>();
  // Kept apart until the end: a test a helper declares names the helper, which is no file of the run.
  const failures = new Map<string, NonNullable<FileTime['failures']>>();
  const skipped = new Set<string>();
  const of = (file: string) => {
    const f = files.get(file) ?? { file, end: 0, ms: 0, failed: false };
    files.set(file, f);
    f.end = Date.now();
    return f;
  };
  for await (const { type, data } of source) {
    const file = data.file;
    if (!file) continue;
    // Only the events that name the file run, not the one a test was written in (a helper's test() names the helper):
    // node --test reports each file, run in a process of its own, as a top-level test named by its path as given,
    // and sums it up with a summary of its own.
    if (type === 'test:summary') {
      if (data.success === false) of(file).failed = true;
    } else if ((type === 'test:complete' || type === 'test:fail') && data.nesting === 0 && data.name !== undefined && resolve(data.name) === file) {
      const f = of(file);
      if (type === 'test:fail' || data.details?.passed === false) f.failed = true;
      if (data.details?.duration_ms !== undefined) f.ms = data.details.duration_ms;
    } else if (type === 'test:pass' && data.skip !== undefined && data.skip !== false) {
      skipped.add(file);
    } else if (type === 'test:fail' && data.name !== undefined && data.details?.error?.failureType !== 'subtestsFailed') {
      const error = data.details?.error;
      failures.set(file, [...(failures.get(file) ?? []), { name: data.name, message: (error?.cause?.message ?? error?.message ?? '').slice(0, MESSAGE) }]);
    }
  }
  for (const f of files.values()) if (failures.has(f.file)) f.failures = failures.get(f.file)!;
  for (const f of files.values()) if (skipped.has(f.file)) f.skipped = true;
  yield `${JSON.stringify([...files.values()])}\n`;
}
