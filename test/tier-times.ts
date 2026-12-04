// A node --test reporter that test/run.ts adds beside the usual one: for
// each test file, when it ended, how long it took (its import included), and
// whether it failed. The runner reads it to say how long each tier took when
// unit and CLI files run in one node --test process. Its name does not end
// in .test.ts, so the suite itself does not pick it up.
import { resolve } from 'node:path';

interface Event {
  type: string;
  data: { file?: string; name?: string; nesting?: number; success?: boolean; details?: { duration_ms?: number; passed?: boolean } };
}

/** One test file's result: its path, when it ended (ms since the epoch), its own duration, and whether it failed. */
export interface FileTime {
  file: string;
  end: number;
  ms: number;
  failed: boolean;
}

export default async function* tierTimes(source: AsyncIterable<Event>): AsyncGenerator<string> {
  const files = new Map<string, FileTime>();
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
    }
  }
  yield `${JSON.stringify([...files.values()])}\n`;
}
