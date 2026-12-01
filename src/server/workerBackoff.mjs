/**
 * JobFinder — worker backoff policy (pure, no I/O).
 *
 * The worker used to poll on a fixed interval (30 s) forever: with an empty
 * queue that is a pure CPU/disk leak (the forensic case: an orphan worker at
 * 113% CPU for 9 h). The tick interval is now dynamic:
 *
 *   - work found            -> base interval again (fast queue drain)
 *   - idle streak 1..2      -> base interval (grace: something may be due)
 *   - idle streak >= 3      -> exponential doubling, capped at MAX
 *                             (30 s -> 60 s -> 2 min -> 4 min -> 15 min)
 *
 * Idle here means "nothing was published/sent/skipped on the pass": with an
 * empty queue the pass is a no-op, so stretching it costs nothing and the
 * worker settles at ~0% CPU.
 */

/** Idle ticks after which the worker considers itself paused (long interval). */
export const IDLE_PAUSE_AFTER = 3;

/**
 * Next tick delay in ms.
 * @param {{ idleStreak?: number, base?: number, max?: number }} options
 * @returns {number} delay before the next tick
 */
export function nextDelayMs({ idleStreak = 0, base = 30_000, max = 15 * 60_000 } = {}) {
  const streak = Number.isFinite(Number(idleStreak)) ? Math.max(0, Number(idleStreak)) : 0;
  const baseMs = Math.max(1_000, Number(base) || 30_000);
  const maxMs = Math.max(baseMs, Number(max) || 15 * 60_000);
  if (streak < IDLE_PAUSE_AFTER) return baseMs;
  const doubling = streak - IDLE_PAUSE_AFTER + 1; // streak 3 -> 1x, 4 -> 2x, 5 -> 4x...
  return Math.min(baseMs * 2 ** doubling, maxMs);
}

/** True when the worker is in the "paused" (long interval) regime. */
export function isIdlePaused(idleStreak) {
  return (Number.isFinite(Number(idleStreak)) ? Number(idleStreak) : 0) >= IDLE_PAUSE_AFTER;
}