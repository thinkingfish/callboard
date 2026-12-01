// Run by the behavior-change check in a child process: transpiles each pair of
// file versions with comments removed, using the typescript package of the
// repository named on the command line, and prints whether each pair's
// output is identical. Input on stdin: [{ name, before, after }]; output: [boolean].
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';

interface Ts {
  transpileModule: (text: string, o: { compilerOptions: Record<string, unknown>; fileName: string; reportDiagnostics: boolean }) => { outputText: string };
  ScriptTarget: { ESNext: number };
  ModuleKind: { ESNext: number };
  JsxEmit: { Preserve: number };
}

const root = process.argv[2];
if (!root) {
  process.stderr.write('usage: transpile.ts <repository root>\n');
  process.exit(2);
}
const ts = createRequire(join(root, 'package.json'))('typescript') as Ts;
const files = JSON.parse(readFileSync(0, 'utf8')) as { name: string; before: string; after: string }[];
const out = (name: string, text: string) => ts.transpileModule(text, {
  compilerOptions: { removeComments: true, target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.ESNext, jsx: ts.JsxEmit.Preserve, verbatimModuleSyntax: false },
  fileName: name,
  reportDiagnostics: false,
}).outputText;
process.stdout.write(JSON.stringify(files.map((f) => out(f.name, f.before) === out(f.name, f.after))));
