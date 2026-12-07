export type DoneSource = { id: string; title: string };

/** Puts finished todos into 실시항목 once each. `placed` is undefined for a report saved before
 *  placement was tracked: if it already has sentences, its todos count as placed. Null when nothing changes. */
export function placeDone(lines: string[], placed: string[] | undefined, sources: DoneSource[]): { lines: string[]; placed: string[] } | null {
  if (placed === undefined && lines.some((l) => l.trim())) return { lines, placed: sources.map((s) => s.id) };
  const seen = new Set(placed ?? []);
  const fresh = sources.filter((s) => !seen.has(s.id));
  if (!fresh.length && placed !== undefined) return null;
  return { lines: [...lines.filter((l) => l.trim()), ...fresh.map((s) => s.title)], placed: [...seen, ...fresh.map((s) => s.id)] };
}
