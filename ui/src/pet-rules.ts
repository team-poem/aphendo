import type { Character } from "./pet-settings";
import type { Todo } from "./todo-detail";

export type Reaction = { character: Character; key: string; line: string; todoIds: string[] };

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
    if (!seen.has(key)) out.push({ character: "eaty", key, line: `지금은 "${doing.title}" 하는 중`, todoIds: [doing.id] });
  }

  if (prev) {
    const wasOpen = new Set(prev.filter((t) => !t.done).map((t) => t.id));
    for (const t of next) {
      if (!t.done || !wasOpen.has(t.id)) continue;
      const upNext = open.filter((o) => o.id !== t.id).sort(byDue)[0];
      out.push({ character: "eaty", key: `done:${t.id}`, line: upNext ? `좋아, 다음! "${upNext.title}"` : "좋아, 다음!", todoIds: upNext ? [upNext.id] : [] });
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

export const forEnabled = (rs: Reaction[], enabled: Record<Character, boolean>) => rs.filter((r) => enabled[r.character]);

export type ClickAction = "chat" | "open" | "nag";
export const CLICK_ACTION: Record<Character, ClickAction> = { eaty: "open", norty: "nag", weaty: "nag", sophie: "chat" };

const NAG_LINES: Record<"norty" | "weaty", { open: ((title: string) => string)[]; overdue: (title: string) => string; none: string }> = {
  norty: {
    open: [(t) => `"${t}" 아직이야? 빨리 해.`, (t) => `"${t}" 그거 언제 할 건데?`, (t) => `"${t}" 미루지 마. 지금 하자.`],
    overdue: (t) => `"${t}" 기한 지났잖아. 지금 당장!`,
    none: "남은 일이 없네. 인정.",
  },
  weaty: {
    open: [(t) => `"${t}" 아직 남아 있어요. 같이 해 볼까요?`, (t) => `"${t}" 오늘 조금만 해 두면 어때요?`, (t) => `"${t}" 잊지 않으셨죠? 천천히 시작해요.`],
    overdue: (t) => `"${t}" 기한이 지났어요. 지금 같이 정리해요.`,
    none: "남은 업무가 없어요. 오늘도 수고했어요!",
  },
};

/** One random unfinished top-level todo, said in the clicked pet's own voice. `pick(n)` returns 0..n-1. */
export function clickNag(character: "norty" | "weaty", todos: Todo[], today: string, pick: (n: number) => number): Reaction {
  const voice = NAG_LINES[character];
  const open = todos.filter((t) => !t.done && !t.parent_id);
  const key = `click:${character}`;
  if (!open.length) return { character, key, line: voice.none, todoIds: [] };
  const t = open[pick(open.length)];
  const line = t.due && t.due < today ? voice.overdue(t.title) : voice.open[pick(voice.open.length)](t.title);
  return { character, key, line, todoIds: [t.id] };
}
