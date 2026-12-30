// How old the board a console page shows may get before the page says so, and
// how long the console waits between two builds of it. src/console.ts keeps
// one BoardAge for its board and tells it of each build.
//
// The notice depends on the age of the board shown, counted from when its
// build began to read, never on how long a build runs: a build that is only
// slow shows nothing. Once the notice shows, it stays until a board comes
// that will not be old again before the next one can come, so it does not
// come and go with each build where every build is that slow.

/** A board older than this makes the page say so. */
export const OLD_MS = 30_000;
/** The longest pause after a build. */
export const PAUSE_MAX_MS = 5_000;

/**
 * How long to wait after a build that took ms before the next starts by
 * itself: as long as it took, so an open page keeps the build's thread busy
 * half the time at most, up to PAUSE_MAX_MS, so that a change still shows
 * soon after a slow one.
 */
export const pauseAfter = (ms: number): number => Math.min(ms, PAUSE_MAX_MS);

export interface BoardAge {
  /** A build that began at since gave a board at now. */
  built(since: number, now: number): void;
  /** A build that began at since failed at now: the board stays as old as it was. */
  failed(since: number, now: number): void;
  /** Whether the last build's pause is over. */
  rested(now: number): boolean;
  /** The board's age in ms while the page should say it is old; else null. */
  old(now: number): number | null;
  /** The board's age in ms; null before the first. */
  age(now: number): number | null;
}

export function boardAge(): BoardAge {
  let at: number | null = null;
  let restsUntil = 0;
  let showing = false;
  const age = (now: number) => (at === null ? null : now - at);
  return {
    built: (since, now) => {
      const took = now - since;
      const pause = pauseAfter(took);
      at = since;
      restsUntil = now + pause;
      // How old this board will be when the next, as slow to build, can replace it.
      if (took + pause + took <= OLD_MS) showing = false;
    },
    failed: (since, now) => {
      restsUntil = now + pauseAfter(now - since);
    },
    rested: (now) => now >= restsUntil,
    old: (now) => {
      const a = age(now);
      if (a !== null && a > OLD_MS) showing = true;
      return showing ? a : null;
    },
    age,
  };
}
