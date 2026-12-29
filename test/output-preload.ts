// Loaded first (node --import) into each test file's process that test/run.ts
// starts: it records where the file's output goes (the socket or pipe behind
// its standard output and error) in the directory CALLBOARD_TEST_OUTPUTS
// names, so that the runner can tell a process that still holds it once the
// file has ended (test/left-output.ts). The file records it itself because
// it may start and end between two of the runner's looks. The directory is
// taken out of the environment, so a process the file starts records
// nothing, and node --test's own process, which runs no file, has no
// NODE_TEST_CONTEXT. Without /proc, or where the record cannot be written,
// nothing is recorded, and the file runs all the same.
import { readFileSync, readlinkSync, renameSync, writeFileSync } from 'node:fs';

const dir = process.env['CALLBOARD_TEST_OUTPUTS'];
if (dir && process.env['NODE_TEST_CONTEXT']) {
  delete process.env['CALLBOARD_TEST_OUTPUTS'];
  try {
    const stat = readFileSync('/proc/self/stat', 'utf8');
    // The 22nd field, as processes() in test/file-budget.ts reads it: with the pid, it names one process.
    const start = Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19]);
    const outputs = [1, 2].map((fd) => readlinkSync(`/proc/self/fd/${fd}`)).filter((l) => /^(socket|pipe):/.test(l));
    const at = `${dir}/${process.pid}-${start}`;
    writeFileSync(`${at}.tmp`, JSON.stringify({ pid: process.pid, ppid: process.ppid, start, file: process.argv[1], outputs }));
    renameSync(`${at}.tmp`, `${at}.json`);
  } catch {
    /* the runner cannot follow this file's output */
  }
}
