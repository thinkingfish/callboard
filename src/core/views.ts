// The console's views, in the order they are numbered on its tabs and opened
// by :1, :2, and so on. The page (src/console.html) gets this list put in by
// the server, and the CLI's text names a view through viewKey, so a reorder
// here changes every number shown.

export const CONSOLE_VIEWS = [
  { mode: 'streams', label: 'workstreams' },
  { mode: 'attention', label: 'attention' },
  { mode: 'delegated', label: 'delegated' },
  { mode: 'repos', label: 'repositories' },
  { mode: 'ideas', label: 'ideas' },
  { mode: 'agents', label: 'agents' },
  { mode: 'health', label: 'console health' },
] as const;

export type ConsoleMode = (typeof CONSOLE_VIEWS)[number]['mode'];

/** The command that opens a view, for text that sends you there: ":5". */
export function viewKey(mode: ConsoleMode): string {
  return `:${CONSOLE_VIEWS.findIndex((v) => v.mode === mode) + 1}`;
}
