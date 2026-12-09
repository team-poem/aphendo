import { useEffect, useState } from "react";
import { addDays, addMonths, eachDayOfInterval, endOfMonth, endOfWeek, format, isSameDay, isSameMonth, isToday, startOfMonth, startOfWeek } from "date-fns";
import { ko } from "date-fns/locale";
import { ChevronLeft, ChevronRight, Plus } from "lucide-react";
import { cn } from "@/lib/utils";
import type { Todo } from "./todo-detail";
import { TodoRow } from "./todo-item";
import { CompletionMark } from "./brand-mark";
import { dayInfo, dayTone, TONE_TEXT } from "./holidays";
import "./calendar-agenda.css";

/** Todos shown in a month cell before the rest collapse into "N개 더 보기". */
const MONTH_ROWS = 3;
const key = (d: Date) => format(d, "yyyy-MM-dd");
type ByDay = Map<string, Todo[]>;

const monthDays = (month: Date) => eachDayOfInterval({ start: startOfWeek(startOfMonth(month)), end: endOfWeek(endOfMonth(month)) });
/** Monday to Friday of the week holding `d`. */
export const workWeek = (d: Date) => {
  const mon = startOfWeek(d, { weekStartsOn: 1 });
  return eachDayOfInterval({ start: mon, end: addDays(mon, 4) });
};

/** Weekend and holiday color for a date number; `plain` is used on ordinary days. */
const toneText = (day: Date, plain: string) => {
  const tone = dayTone(day);
  return tone ? TONE_TEXT[tone] : plain;
};

const dayNum = (day: Date, selected: Date) =>
  cn(
    "flex size-7 items-center justify-center rounded-full text-sm tabular-nums",
    isToday(day) ? "bg-orange-500 font-semibold text-[#fff]" : isSameDay(day, selected) ? "bg-white/15 font-semibold text-white" : toneText(day, "text-white/70"),
  );

/** Holiday name in red, or the school anniversary as a quiet muted label with a dot. Truncates; the full name is in the cell's title. */
function DayLabel({ info }: { info: NonNullable<ReturnType<typeof dayInfo>> }) {
  return info.kind === "anniversary" ? (
    <span className="flex min-w-0 items-center gap-1 text-xs text-white/55">
      <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-white/40" />
      <span className="truncate">{info.name}</span>
    </span>
  ) : (
    <span className={cn("min-w-0 truncate text-xs", TONE_TEXT.holiday)}>{info.name}</span>
  );
}

/** Sunday-first month with the weekend. Each cell lists its first few todos (open first) and links to the full day. */
export function MonthGrid({ month, byDay, selected, onDay }: { month: Date; byDay: ByDay; selected: Date; onDay: (d: Date) => void }) {
  const days = monthDays(month);
  return (
    <div className="flex min-h-full flex-col">
      <div className="sticky top-0 z-10 grid grid-cols-7 border-b border-white/[0.08] bg-background text-center text-xs font-medium text-white/50">
        {["일", "월", "화", "수", "목", "금", "토"].map((d, i) => (
          <div key={d} className={cn("py-2", i === 0 && TONE_TEXT.sunday, i === 6 && TONE_TEXT.saturday)}>
            {d}
          </div>
        ))}
      </div>
      {/* Wide: titles in each cell. Narrow: dots, and the day list on tap. */}
      <div className="hidden flex-1 auto-rows-[minmax(7.5rem,auto)] grid-cols-7 md:grid">
        {days.map((day) => {
          const todos = byDay.get(key(day)) ?? [];
          const more = todos.length - MONTH_ROWS;
          const info = dayInfo(day);
          return (
            <div
              key={key(day)}
              title={info?.name}
              onClick={() => onDay(day)}
              className={cn(
                "flex min-w-0 cursor-pointer flex-col border-b border-r border-white/[0.06] p-1 hover:bg-white/[0.02]",
                !isSameMonth(day, month) && "opacity-45",
                isSameDay(day, selected) && "bg-orange-500/[0.05]",
              )}
            >
              <div className="flex items-center gap-1 p-0.5">
                <time dateTime={key(day)} className={dayNum(day, selected)}>
                  {format(day, "d")}
                </time>
                {isToday(day) && <span className="text-xs font-semibold text-orange-500">오늘</span>}
                {info && <DayLabel info={info} />}
              </div>
              <ul className="min-w-0 space-y-0.5">
                {todos.slice(0, MONTH_ROWS).map((t) => (
                  <TodoRow key={t.id} t={t} variant="dense" />
                ))}
              </ul>
              {more > 0 && (
                <button
                  type="button"
                  className="mt-auto self-start rounded px-1 py-0.5 text-xs font-medium text-orange-300 hover:bg-orange-500/10 light:text-orange-700"
                  onClick={(e) => {
                    e.stopPropagation();
                    onDay(day);
                  }}
                >
                  {more}개 더 보기
                </button>
              )}
            </div>
          );
        })}
      </div>
      <div className="grid grid-cols-7 md:hidden">
        {days.map((day) => {
          const todos = byDay.get(key(day)) ?? [];
          const open = todos.filter((t) => !t.done).length;
          const info = dayInfo(day);
          return (
            <button
              key={key(day)}
              type="button"
              onClick={() => onDay(day)}
              title={info?.name}
              aria-label={`${format(day, "M월 d일", { locale: ko })}${info ? ` ${info.name}` : ""} 할일 ${todos.length}개${todos.length > 0 ? open > 0 ? ` · 미완료 ${open}개` : " · 모두 완료" : ""}`}
              className={cn("flex h-16 flex-col items-center gap-1 border-b border-r border-white/[0.06] pt-1.5", !isSameMonth(day, month) && "opacity-45")}
            >
              <span className={dayNum(day, selected)}>{format(day, "d")}</span>
              {todos.length > 0 && (
                <span className="inline-flex h-4 items-center text-xs font-semibold tabular-nums text-orange-300 light:text-orange-700">
                  {open > 0 ? open : <CompletionMark size={16} />}
                </span>
              )}
            </button>
          );
        })}
      </div>
    </div>
  );
}

/** Both agenda views use the existing task row and actions; grouping never changes task data or order. */
function AgendaTasks({ todos }: { todos: Todo[] }) {
  const open = todos.filter((todo) => !todo.done);
  const done = todos.filter((todo) => todo.done);
  if (!todos.length) return <p className="agenda-empty">등록된 할일이 없습니다.</p>;
  return <>
    {open.length > 0 && <div className="agenda-task-group" data-task-group="open">
      <p className="agenda-group-label">미완료 <span>{open.length}</span></p>
      <ul>{open.map((todo) => <TodoRow key={todo.id} t={todo} variant="agenda" />)}</ul>
    </div>}
    {done.length > 0 && <div className="agenda-task-group agenda-completed" data-task-group="done">
      <p className="agenda-group-label">완료 <span>{done.length}</span></p>
      <ul>{done.map((todo) => <TodoRow key={todo.id} t={todo} variant="agenda" />)}</ul>
    </div>}
  </>;
}

function AddDayTask({ day, onAdd }: { day: Date; onAdd?: (day: Date) => void }) {
  if (!onAdd) return null;
  return <button type="button" className="agenda-add" onClick={() => onAdd(day)} aria-label={`${format(day, "M월 d일", { locale: ko })} 할일 추가`} title="이 날짜에 할일 추가"><Plus size={15} aria-hidden /></button>;
}

/** A full-width list per weekday, with completed tasks following the remaining ones. */
export function WeekBoard({ anchor, byDay, selected, onDay, onAdd }: { anchor: Date; byDay: ByDay; selected: Date; onDay: (d: Date) => void; onAdd?: (d: Date) => void }) {
  const days = workWeek(anchor);
  const weekend = [addDays(days[4], 1), addDays(days[4], 2)].map((d) => ({ d, n: byDay.get(key(d))?.length ?? 0 })).filter((w) => w.n > 0);
  return (
    <div className="calendar-agenda agenda-week" data-calendar-view="week" aria-label="주간 업무 보기">
      {weekend.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 border-b border-white/[0.08] bg-orange-500/[0.06] px-4 py-2 text-sm text-white/80">
          <span>주말에도 마감인 할일이 있습니다.</span>
          {weekend.map(({ d, n }) => (
            <button key={key(d)} type="button" className="rounded border border-orange-500/40 px-2 py-0.5 font-medium text-orange-300 hover:bg-orange-500/10 light:text-orange-700" onClick={() => onDay(d)}>
              {format(d, "M/d (EEE)", { locale: ko })} {n}개 보기
            </button>
          ))}
        </div>
      )}
      <div className="agenda-week-days">
        {days.map((day) => {
          const todos = byDay.get(key(day)) ?? [];
          const today = isToday(day);
          const info = dayInfo(day);
          return (
            <section key={key(day)} data-date={key(day)} className={cn("agenda-day", today && "agenda-today")} aria-label={format(day, "M월 d일 EEEE", { locale: ko })}>
              <div className="agenda-date-column">
                <button type="button" className="agenda-date-button" onClick={() => onDay(day)} aria-label={`${format(day, "M월 d일 EEEE", { locale: ko })} 일간 보기`} aria-current={isSameDay(day, selected) ? "date" : undefined} title={info ? `${info.name} · 일간 보기` : "일간 보기"}>
                  <span className={cn("agenda-weekday", toneText(day, "text-white/60"))}>{format(day, "EEEE", { locale: ko })}</span>
                  <time dateTime={key(day)} className={cn("agenda-date-number", toneText(day, today ? "text-orange-300 light:text-orange-700" : "text-white/90"))}>{format(day, "d")}</time>
                  {today && <span className="agenda-today-label">오늘</span>}
                  {info && <DayLabel info={info} />}
                </button>
                <AddDayTask day={day} onAdd={onAdd} />
              </div>
              <div className="agenda-day-tasks"><AgendaTasks todos={todos} /></div>
            </section>
          );
        })}
      </div>
    </div>
  );
}

/** Selected-day focus. Weekends with tasks (and a selected weekend) stay reachable in the date rail. */
export function DayBoard({ selected, byDay, onDay, onAdd }: { selected: Date; byDay: ByDay; onDay: (d: Date) => void; onAdd?: (d: Date) => void }) {
  const days = workWeek(selected);
  const weekend = [addDays(days[4], 1), addDays(days[4], 2)].filter((day) => isSameDay(day, selected) || (byDay.get(key(day))?.length ?? 0) > 0);
  const choices = [...days, ...weekend];
  const todos = byDay.get(key(selected)) ?? [];
  const remaining = todos.filter((todo) => !todo.done).length;
  const info = dayInfo(selected);
  return <div className="calendar-agenda agenda-daily" data-calendar-view="day" aria-label="일간 업무 보기">
    <nav className="agenda-date-rail" aria-label="날짜 선택">
      <p className="agenda-rail-label"><span>날짜</span><span>미완료</span></p>
      <div className="agenda-date-choices">
        {choices.map((day) => {
          const open = (byDay.get(key(day)) ?? []).filter((todo) => !todo.done).length;
          const active = isSameDay(day, selected);
          const holiday = dayInfo(day);
          return <button key={key(day)} type="button" className={cn("agenda-date-choice", active && "is-selected")} aria-current={active ? "date" : undefined} aria-label={`${format(day, "M월 d일 EEEE", { locale: ko })}${isToday(day) ? " 오늘" : ""}${holiday ? ` ${holiday.name}` : ""} · 미완료 ${open}개`} title={holiday?.name} onClick={() => onDay(day)}>
            <span className={cn("agenda-choice-weekday", toneText(day, "text-white/65"))}>{format(day, "EEE", { locale: ko })}</span>
            <time dateTime={key(day)} className={cn("agenda-choice-date", toneText(day, active ? "text-orange-300 light:text-orange-700" : "text-white/90"))}>{format(day, "d")}</time>
            <span className={cn("agenda-remaining", open === 0 && "is-empty")}>{open}</span>
            {isToday(day) && <span className="agenda-choice-today">오늘</span>}
          </button>;
        })}
      </div>
    </nav>
    <section className="agenda-daily-content" data-date={key(selected)} aria-label={format(selected, "M월 d일 EEEE", { locale: ko })}>
      <header className="agenda-daily-heading">
        <div className="min-w-0">
          <h2 className={cn("text-lg font-semibold", toneText(selected, "text-white/90"))}>{format(selected, "M월 d일 EEEE", { locale: ko })}{isToday(selected) && <span className="agenda-heading-today"> · 오늘</span>}</h2>
          {info && <DayLabel info={info} />}
        </div>
        <span className="agenda-day-counts">미완료 {remaining} · 완료 {todos.length - remaining}</span>
        <AddDayTask day={selected} onAdd={onAdd} />
      </header>
      <div className="agenda-day-tasks"><AgendaTasks todos={todos} /></div>
    </section>
  </div>;
}

/** The small month in the side panel. Pages on its own and follows the main view when that moves. */
export function MiniCalendar({ anchor, byDay, onPick }: { anchor: Date; byDay: ByDay; onPick: (d: Date) => void }) {
  const [month, setMonth] = useState(() => startOfMonth(anchor));
  useEffect(() => setMonth(startOfMonth(anchor)), [anchor.getTime()]);
  const btn = "rounded p-1 text-white/60 hover:bg-white/10 hover:text-white";
  return (
    <div className="px-3 pt-3">
      <div className="mb-1 flex items-center">
        <h2 className="flex-1 text-base font-semibold">{format(month, "yyyy년 M월")}</h2>
        <button type="button" className={btn} aria-label="이전 달" onClick={() => setMonth(addMonths(month, -1))}>
          <ChevronLeft size={16} />
        </button>
        <button type="button" className={btn} aria-label="다음 달" onClick={() => setMonth(addMonths(month, 1))}>
          <ChevronRight size={16} />
        </button>
      </div>
      <div className="grid grid-cols-7 text-center text-xs">
        {["일", "월", "화", "수", "목", "금", "토"].map((d, i) => (
          <span key={d} className={cn("py-1", i === 0 ? TONE_TEXT.sunday : i === 6 ? TONE_TEXT.saturday : "text-white/45")}>
            {d}
          </span>
        ))}
        {monthDays(month).map((day) => {
          const open = (byDay.get(key(day)) ?? []).some((t) => !t.done);
          const info = dayInfo(day);
          return (
            <button
              key={key(day)}
              type="button"
              onClick={() => onPick(day)}
              title={info?.name}
              aria-label={format(day, "M월 d일", { locale: ko }) + (info ? ` ${info.name}` : "") + (open ? " · 할일 있음" : "")}
              className={cn(
                "relative mx-auto flex size-7 items-center justify-center rounded-full tabular-nums hover:bg-white/10",
                !isSameMonth(day, month) && "opacity-40",
                isToday(day) ? "bg-orange-500 font-semibold text-[#fff] hover:bg-orange-600" : isSameDay(day, anchor) ? "bg-white/15 font-semibold" : toneText(day, "text-white/80"),
              )}
            >
              {format(day, "d")}
              {open && <span className={cn("absolute bottom-0.5 size-1 rounded-full", isToday(day) ? "bg-[#fff]" : "bg-orange-500")} />}
            </button>
          );
        })}
      </div>
    </div>
  );
}
