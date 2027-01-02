// The boundary between Callboard's workflow state and whatever runs sessions.
// Workflow state (SQLite) refers to sessions only by adapter name + ref + tag,
// so a different adapter can replace tmux without migrating that state.

/**
 * How long a harness's terminal UI takes, in real milliseconds: to show a
 * screen that has stopped changing (Callboard looks twice, settleMs apart,
 * before it types), and to take in a paste before the Enter that submits it.
 */
export interface Pace {
  settleMs: number;
  pasteMs: number;
}

export interface LaunchCommand {
  argv: string[];
  /** Variables to set. */
  env: Record<string, string>;
  /** Variables to remove from the inherited environment. */
  unset: string[];
  cwd: string;
  /** The harness's own pace, when it differs from the adapter's default (DEFAULT_PACE in tmux.ts). */
  pace?: Pace;
  /**
   * A directory the session's lane provides, read-only at `at`, holding these
   * files (path within it, text): agy's hooks, which the lane carries so no
   * profile of the developer's changes.
   */
  provides?: { at: string; files: Record<string, string> };
  /** The harness reads its login from the keyring over D-Bus: its lane reaches the secret service through a proxy that passes nothing else. */
  keyring?: boolean;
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
  /** Where the adapter found it, opaque to all but the adapter: a session is looked for there too before it counts as gone (StartedSession). */
  place?: string;
  /** The pace the session was launched with, when it has one of its own. */
  pace?: Pace;
}

/** A session Callboard started and has not seen end, and the place it was found at (SessionInfo.place). */
export interface StartedSession {
  ref: string;
  place: string;
}

export interface DeliveryResult {
  accepted: boolean;
  detail: string;
  /** Not accepted, yet the text may have arrived, or may still: the runtime stopped answering part way. Never a reason to type it again. */
  unsure?: boolean;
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
