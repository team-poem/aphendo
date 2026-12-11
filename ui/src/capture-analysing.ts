import type { Capture } from "./api";

/** Extraction normally takes 10-20s; past this the overlay steps aside and the capture chip keeps the status. */
export const ANALYSING_LIMIT_MS = 3 * 60_000;

/** When this client first saw each capture in the queued/running phase, and whether the user sent it to the background. */
export type Analysing = ReadonlyMap<string, { since: number; hidden: boolean }>;

const reading = (c: Capture) => c.status.kind === "queued" || c.status.kind === "running";

/**
 * Folds a server snapshot into the tracked set and picks the capture the 담찌 overlay shows: the newest one still
 * being read, not hidden, seen for less than the limit. A capture that leaves the phase (review, done, failed) is
 * dropped, so a retry starts a fresh entry. `until` is when the shown capture times out.
 */
export function analysing(prev: Analysing, captures: readonly Capture[], now: number): { tracked: Analysing; shown: string | null; until: number | null } {
  const tracked = new Map(captures.filter(reading).map((c) => [c.id, prev.get(c.id) ?? { since: now, hidden: false }]));
  const live = captures
    .filter((c) => tracked.has(c.id))
    .map((c) => ({ c, ...tracked.get(c.id)! }))
    .filter(({ since, hidden }) => !hidden && now - since < ANALYSING_LIMIT_MS)
    .sort((a, b) => b.c.created_at.localeCompare(a.c.created_at));
  const top = live[0];
  return { tracked, shown: top?.c.id ?? null, until: top ? top.since + ANALYSING_LIMIT_MS : null };
}

/** The user dismissed the overlay: every capture currently being read stays in the background until it finishes. */
export function hideAnalysing(prev: Analysing): Analysing {
  return new Map([...prev].map(([id, entry]) => [id, { ...entry, hidden: true }]));
}
