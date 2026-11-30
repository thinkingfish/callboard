// The boundary between Callboard's workflow state and whatever runs sessions.
// Workflow state (SQLite) refers to sessions only by adapter name + ref + tag,
// so a different adapter can replace tmux without migrating that state.

export interface LaunchCommand {
  argv: string[];
  /** Variables to set. */
  env: Record<string, string>;
  /** Variables to remove from the inherited environment. */
  unset: string[];
  cwd: string;
}

export interface SessionInfo {
  /** Opaque value that changes if the same ref is reused by a new session. */
  tag: string;
  /** Launch ID the adapter stamped on the session, if any. */
  launchId: number | null;
  alive: boolean;
  exitStatus: number | null;
  /** Visible output without colours; used for failure causes and idle checks. */
  screen: string;
  /** Visible output with colour codes, to tell placeholders from drafts. */
  rawScreen: string;
  /** The terminal's width in columns, when the adapter knows it. */
  width?: number;
}

export interface DeliveryResult {
  accepted: boolean;
  detail: string;
}

export interface RuntimeAdapter {
  readonly name: string;
  launch(ref: string, launchId: number, cmd: LaunchCommand): string; // returns tag
  inspect(ref: string): SessionInfo | null;
  /** True when the visible screen shows no busy marker and no dialog. */
  screenLooksIdle(info: SessionInfo): { idle: boolean; why: string };
  deliver(ref: string, text: string): DeliveryResult;
  /** Shell command a person runs to open the session. */
  attachCommand(ref: string): string;
}
