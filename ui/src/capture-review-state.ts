import type { CaptureReviewItem } from "./api";

/** Form values never infer a deadline from the capture date or the current day. */
export function reviewForm(items: CaptureReviewItem[]): CaptureReviewItem[] {
  return items.map((item) => ({
    ...item,
    due: item.due || null,
    sender: item.sender ?? "",
    contact: item.contact ?? "",
    method: item.method ?? "",
    detail: item.detail ?? "",
  }));
}

/** Compare persisted form content independently of optional-field and JSON property ordering. */
export function sameReviewItems(left: CaptureReviewItem[], right: CaptureReviewItem[]): boolean {
  const values = (items: CaptureReviewItem[]) => reviewForm(items).map((item) => [
    item.id, item.selected, item.title, item.due, item.sender, item.contact, item.method, item.detail, item.priority, item.repeat,
  ]);
  return JSON.stringify(values(left)) === JSON.stringify(values(right));
}

/** Only checked drafts can become tasks; unselected drafts remain outside this request. */
export function registrationItems(items: CaptureReviewItem[]): CaptureReviewItem[] {
  return items.filter((item) => item.selected).map((item) => ({ ...item, title: item.title.trim(), due: item.due || null }));
}

export function registrationProblem(items: CaptureReviewItem[]): string | null {
  const selected = registrationItems(items);
  if (!selected.length) return "등록할 업무를 하나 이상 선택해 주세요.";
  if (selected.some((item) => !item.title)) return "선택한 업무의 제출내용 (업무내용)을 입력해 주세요.";
  return null;
}
