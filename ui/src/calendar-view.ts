import { addDays, addMonths, addWeeks, endOfMonth, endOfWeek, isSameWeek, isWithinInterval, startOfDay, startOfMonth, startOfWeek } from "date-fns";

export type CalendarView = "month" | "week" | "day";

/** Keep a selected date while it belongs to the visible calendar, including month overflow cells. */
export function calendarFocus(view: CalendarView, cursor: Date, selected: Date): Date {
  if (view === "day") return selected;
  const visible = view === "week"
    ? isSameWeek(cursor, selected, { weekStartsOn: 1 })
    : isWithinInterval(selected, { start: startOfWeek(startOfMonth(cursor)), end: endOfWeek(endOfMonth(cursor)) });
  return visible ? selected : cursor;
}

export function stepCalendar(view: CalendarView, cursor: Date, selected: Date, amount: number) {
  // Month navigation keeps its existing independently selected day.
  if (view === "month") return { cursor: addMonths(startOfMonth(cursor), amount), selected };
  const from = calendarFocus(view, cursor, selected);
  const next = startOfDay(view === "day" ? addDays(from, amount) : addWeeks(from, amount));
  return { cursor: next, selected: next };
}

/** The month both the side calendar and the main view are on; day view is built around `selected`. */
export const calendarMonth = (view: CalendarView, cursor: Date, selected: Date) => startOfMonth(view === "day" ? selected : cursor);

/** Month arrows: month view steps months as before; week and day views jump a month and keep their mode. */
export function shiftMonth(view: CalendarView, cursor: Date, selected: Date, amount: number) {
  if (view === "month") return stepCalendar(view, cursor, selected, amount);
  const next = startOfDay(addMonths(calendarFocus(view, cursor, selected), amount));
  return { cursor: next, selected: next };
}
