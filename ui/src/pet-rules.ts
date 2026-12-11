import type { Character } from "./pet-settings";
import type { Todo } from "./todo-detail";

export type Reaction = {
  character: Character;
  key: string;
  line: string;
  todoIds: string[];
  /** A capture notification opens its saved original or review, rather than choosing an unrelated task. */
  captureId?: string;
  capturePhase?: "queued" | "running" | "awaiting_review" | "done" | "failed";
  /** Clicking opens the main window at the update section of settings. */
  action?: "update";
};

const OVERDUE_PER_POLL = 3;
const BUSY_THRESHOLD = 3;
const BUSY_WINDOW_DAYS = 7;
const SUGGEST_WINDOW_DAYS = 7;

const byDue = (a: Todo, b: Todo) => (a.due ?? "9999-99-99").localeCompare(b.due ?? "9999-99-99") || a.created_at.localeCompare(b.created_at);

const addDays = (day: string, n: number) => {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};

const isWeekend = (day: string) => [0, 6].includes(new Date(`${day}T00:00:00Z`).getUTCDay());
const isMonday = (day: string) => new Date(`${day}T00:00:00Z`).getUTCDay() === 1;
const md = (day: string) => day.slice(5).replace("-", "/");

/** The emptiest weekday in the coming week; the earliest one wins a tie. */
function lightestDay(open: Todo[], today: string): string {
  let best = "";
  let fewest = Infinity;
  for (let i = 1; i <= SUGGEST_WINDOW_DAYS; i++) {
    const day = addDays(today, i);
    if (isWeekend(day)) continue;
    const n = open.filter((t) => t.due === day).length;
    if (n < fewest) [best, fewest] = [day, n];
  }
  return best;
}

/** `seen` holds keys already shown; the caller adds each returned key to it. Day-scoped keys make a nag repeat tomorrow, not on every poll. */
export function reactions(prev: Todo[] | null, next: Todo[], today: string, seen: Set<string>): Reaction[] {
  const out: Reaction[] = [];
  const open = next.filter((t) => !t.done);

  const doing = open.filter((t) => t.started_at).sort((a, b) => b.started_at!.localeCompare(a.started_at!))[0];
  if (doing) {
    const key = `doing:${doing.id}:${today}`;
    if (!seen.has(key)) out.push({ character: "weaty", key, line: `지금은 "${doing.title}" 하는 중`, todoIds: [doing.id] });
  }

  if (prev) {
    const wasOpen = new Set(prev.filter((t) => !t.done).map((t) => t.id));
    for (const t of next) {
      if (!t.done || !wasOpen.has(t.id)) continue;
      const upNext = open.filter((o) => o.id !== t.id).sort(byDue)[0];
      out.push({ character: "weaty", key: `done:${t.id}`, line: upNext ? `좋아, 다음! "${upNext.title}"` : "좋아, 다음!", todoIds: upNext ? [upNext.id] : [] });
      out.push({ character: "sophie", key: `cheer:${t.id}`, line: `"${t.title}" 해냈다! 잘했어요!`, todoIds: [t.id] });
    }
  }

  open
    .filter((t) => !t.parent_id && t.due && t.due < today)
    .sort(byDue)
    .map((t) => ({ character: "norty" as const, key: `overdue:${t.id}:${today}`, line: `"${t.title}" 기한 지났다. 언제 할 거야?`, todoIds: [t.id] }))
    .filter((r) => !seen.has(r.key))
    .slice(0, OVERDUE_PER_POLL)
    .forEach((r) => out.push(r));

  for (let i = 0; i <= BUSY_WINDOW_DAYS; i++) {
    const day = addDays(today, i);
    const todos = open.filter((t) => t.due === day).sort(byDue);
    const n = todos.length;
    const key = `busy:${day}:${today}`;
    if (n >= BUSY_THRESHOLD && !seen.has(key)) {
      out.push({ character: "norty", key, line: `${day.slice(5).replace("-", "/")}에 ${n}개 몰렸다. 업무 집중!`, todoIds: todos.map((t) => t.id) });
    }
  }

  const undated = open.filter((t) => !t.parent_id && !t.due).sort(byDue);
  const ask = undated.find((t) => !seen.has(`date:${t.id}:${today}`));
  if (ask) out.push({ character: "weaty", key: `date:${ask.id}:${today}`, line: `"${ask.title}" 마감이 없네요. ${md(lightestDay(open, today))}쯤 어때요?`, todoIds: [ask.id] });

  const weekKey = `week:${today}`;
  if (isMonday(today) && !seen.has(weekKey)) {
    const todos = open.filter((t) => t.due && t.due >= today && t.due <= addDays(today, 6)).sort(byDue);
    if (todos.length > 0) out.push({ character: "weaty", key: weekKey, line: `이번 주 마감 ${todos.length}개`, todoIds: todos.map((t) => t.id) });
  }

  return out;
}

/** sophie, the assistant, announces a newer release; a hidden speaker hands it to the next shown one, blunt norty last. Once per version per day. */
const UPDATE_SPEAKERS: Character[] = ["sophie", "eaty", "weaty", "norty"];
export function updateReaction(version: string | null, today: string, seen: ReadonlySet<string>, enabled: Record<Character, boolean>): Reaction | null {
  const key = `update:${version}:${today}`;
  const character = UPDATE_SPEAKERS.find((c) => enabled[c]);
  if (!version || !character || seen.has(key)) return null;
  return { character, key, line: `새 버전 v${version} 나왔어요! 눌러서 업데이트`, todoIds: [], action: "update" };
}

export const forEnabled = (rs: Reaction[], enabled: Record<Character, boolean>) => rs.filter((r) => enabled[r.character]);

export type ClickAction = "chat" | "open" | "weekly" | "nag";
export const CLICK_ACTION: Record<Character, ClickAction> = { eaty: "open", norty: "nag", weaty: "weekly", sophie: "chat" };

const NAG_LINES = {
  open: [(t: string) => `"${t}" 아직이야? 빨리 해.`, (t: string) => `"${t}" 그거 언제 할 건데?`, (t: string) => `"${t}" 미루지 마. 지금 하자.`],
  overdue: (t: string) => `"${t}" 기한 지났잖아. 지금 당장!`,
  none: "남은 일이 없네. 인정.",
};

/** One random unfinished top-level todo, said in norty's blunt voice. `pick(n)` returns 0..n-1. */
export function clickNag(todos: Todo[], today: string, pick: (n: number) => number): Reaction {
  const open = todos.filter((t) => !t.done && !t.parent_id);
  const key = "click:norty";
  if (!open.length) return { character: "norty", key, line: NAG_LINES.none, todoIds: [] };
  const t = open[pick(open.length)];
  const line = t.due && t.due < today ? NAG_LINES.overdue(t.title) : NAG_LINES.open[pick(NAG_LINES.open.length)](t.title);
  return { character: "norty", key, line, todoIds: [t.id] };
}
