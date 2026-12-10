export type CompletionStatus = "waiting" | "started" | "overdue" | "done";

export type CompletionState = {
  done: boolean;
  due?: string | null;
  started_at?: string | null;
};

export const COMPLETION_LABEL: Record<CompletionStatus, string> = {
  waiting: "대기",
  started: "진행 중",
  overdue: "기한 초과",
  done: "완료",
};

const localDay = (date: Date) =>
  `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;

/** A date-only deadline remains current for the entire local day. */
export function completionStatus(todo: CompletionState, now = new Date()): CompletionStatus {
  if (todo.done) return "done";
  const due = todo.due;
  if (due && /^\d{4}-\d{2}-\d{2}$/.test(due) && localDay(new Date(`${due}T00:00:00`)) === due && due < localDay(now)) return "overdue";
  return todo.started_at ? "started" : "waiting";
}
