import type { Capture, CaptureReviewItem } from "./api";
import { savedDueTime } from "./due-time.ts";

/** Form values never infer a deadline from the capture date or the current day. */
export function reviewForm(items: CaptureReviewItem[]): CaptureReviewItem[] {
  return items.map((item) => ({
    ...item,
    due: item.due || null,
    due_time: item.due_time ?? null,
    with_time: item.with_time ?? true,
    sender: item.sender ?? "",
    contact: item.contact ?? "",
    method: item.method ?? "",
    detail: item.detail ?? "",
  }));
}

/** Compare persisted form content independently of optional-field and JSON property ordering. */
export function sameReviewItems(left: CaptureReviewItem[], right: CaptureReviewItem[]): boolean {
  const values = (items: CaptureReviewItem[]) => reviewForm(items).map((item) => [
    item.id, item.selected, item.title, item.due, item.due_time, item.sender, item.contact, item.method, item.detail, item.priority, item.repeat,
  ]);
  return JSON.stringify(values(left)) === JSON.stringify(values(right));
}

/** An item as the server stores it: the 시간 포함 choice is applied to `due_time` and not sent itself. */
export function wireItem({ with_time, ...item }: CaptureReviewItem): CaptureReviewItem {
  return { ...item, due: item.due || null, due_time: savedDueTime(item.due, item.due_time, with_time ?? true) };
}

/** Only checked drafts can become tasks; unselected drafts remain outside this request. */
export function registrationItems(items: CaptureReviewItem[]): CaptureReviewItem[] {
  return items.filter((item) => item.selected).map((item) => ({ ...wireItem(item), title: item.title.trim() }));
}

export function registrationProblem(items: CaptureReviewItem[]): string | null {
  const selected = registrationItems(items);
  if (!selected.length) return "등록할 업무를 하나 이상 선택해 주세요.";
  if (selected.some((item) => !item.title)) return "선택한 업무의 제출내용 (업무내용)을 입력해 주세요.";
  return null;
}

/**
 * Captures whose review became ready since the previous server snapshot. `observed` is null before the first
 * snapshot, which only records what already waits: starting the app never opens an old review.
 */
export function arrivedReviews(observed: ReadonlySet<string> | null, captures: readonly Capture[]): { observed: Set<string>; arrived: string[] } {
  const waiting = captures.filter((capture) => capture.status.kind === "awaiting_review").map((capture) => capture.id);
  return { observed: new Set(waiting), arrived: observed ? waiting.filter((id) => !observed.has(id)) : [] };
}
