/** The time sent with a due date: none without a date, with 시간 포함 unchecked, or with the time left blank. */
export const savedDueTime = (due: string | null | undefined, time: string | null | undefined, include: boolean): string | null =>
  (due && include && time) || null;

/** "2026-12-15 14:00", or the date alone when it has no time. */
export const dueWithTime = (due: string, time: string | null | undefined) => (time ? `${due} ${time}` : due);
