import { useEffect, useRef, useState, type DragEvent, type KeyboardEvent, type ReactNode } from "react";
import { format } from "date-fns";
import { ArrowDown, ArrowUp, Check, ChevronRight, Ellipsis, GripVertical, ListChecks, MessageSquare, Paperclip, Plus, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { CompletionCheckbox } from "./brand-mark";
import { completionStatus } from "./completion-status";
import { useLayer } from "./layer";
import { placeTodo, send } from "./project-api";
import { DueChip, SuggestPanel } from "./project-suggest";
import type { Run, Work } from "./project-page";
import { currentStages, defaultDue, inPeriod, locate, periodOf, STAGE_LABEL, stageStates, step, summary, tasksOf, type DueSuggestion, type Period, type Project, type Stage, type StageState } from "./projects";
import type { Todo } from "./todo-detail";
import { actions, dueDate, evidenceOf, isOverdue } from "./todo-item";

type Spot = { stageId: string; index: number };

const quiet = "rounded-sm px-2 py-1 text-sm text-white/75 hover:bg-white/10 hover:text-white disabled:opacity-40";
const field = "w-full rounded-sm border border-white/[0.15] bg-white/[0.04] px-2 py-1.5 text-sm text-white outline-none focus:border-orange-500/70";

/** Stages in one vertical flow; a stage's tasks fold under it. Every change goes to the server and comes
 *  back through `run`, which offers 되돌리기 where the inverse is safe. */
export function ProjectEdit({ project, byId, work, setWork, run }: { project: Project; byId: Map<string, Todo>; work: Work; setWork: (f: (w: Work) => Work) => void; run: Run }) {
  const tasks = project.stages.map((s) => tasksOf(s, byId));
  const states = stageStates(tasks);
  const defaultOpen = currentStages(project, byId);
  const expanded = new Set(work.expanded ?? defaultOpen);
  const toggle = (id: string) =>
    setWork((w) => {
      const e = new Set(w.expanded ?? defaultOpen);
      if (!e.delete(id)) e.add(id);
      return { ...w, expanded: [...e] };
    });

  const [drag, setDrag] = useState<string | null>(null);
  const [over, setOver] = useState<Spot | null>(null);
  const refocus = useRef<string | null>(null);
  const root = useRef<HTMLDivElement>(null);

  // A task moved by keyboard is re-rendered in its new place; give its handle the focus back.
  useEffect(() => {
    const id = refocus.current;
    const handle = id && root.current?.querySelector<HTMLElement>(`[data-todo="${id}"] [data-handle]`);
    if (handle) {
      handle.focus();
      refocus.current = null;
    }
  });

  useEffect(() => {
    const r = work.reveal;
    if (!r) return;
    const el = root.current?.querySelector<HTMLElement>(r.todoId ? `[data-todo="${r.todoId}"]` : `[data-stage="${r.stageId}"]`);
    const smooth = !matchMedia("(prefers-reduced-motion: reduce)").matches;
    el?.scrollIntoView({ block: r.todoId ? "center" : "start", behavior: smooth ? "smooth" : "auto" });
    setWork((w) => ({ ...w, reveal: null }));
  }, [work.reveal]);

  /** `index` is the final position in the target stage. */
  const moveTo = (todoId: string, to: Spot) => {
    const at = locate([project], todoId);
    if (!at || (at.stage.id === to.stageId && at.index === to.index)) return;
    const name = project.stages.find((s) => s.id === to.stageId)?.name;
    setWork((w) => ({ ...w, focus: todoId, expanded: [...new Set([...(w.expanded ?? defaultOpen), to.stageId])] }));
    run(
      async () => {
        await placeTodo(project.id, todoId, to.stageId, to.index);
        return at.stage.id === to.stageId ? "순서를 바꿨습니다" : `‘${name}’ 구간으로 옮겼습니다`;
      },
      () => placeTodo(project.id, todoId, at.stage.id, at.index),
    );
  };

  /** Drop slots count positions before removal; the server wants the position after it. */
  const drop = (e: DragEvent) => {
    e.preventDefault();
    const at = drag ? locate([project], drag) : null;
    if (drag && at && over) moveTo(drag, { stageId: over.stageId, index: at.stage.id === over.stageId && at.index < over.index ? over.index - 1 : over.index });
    setDrag(null);
    setOver(null);
  };
  const hover = (e: DragEvent, spot: Spot) => {
    if (!drag) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    if (over?.stageId !== spot.stageId || over.index !== spot.index) setOver(spot);
  };

  const period = periodOf(project);
  const openDraft = (spot: Spot) =>
    setWork((w) => {
      const stage = project.stages.find((s) => s.id === spot.stageId);
      // Moving the box keeps what was typed, and the date if it is still inside the period.
      const kept = w.draft && period && inPeriod(period, w.draft.due) ? w.draft.due : "";
      return { ...w, draft: { ...spot, text: w.draft?.text ?? "", due: kept || (period && stage ? defaultDue(period, stage, byId) : "") } };
    });

  return (
    <div ref={root} onDragEnd={() => (setDrag(null), setOver(null))}>
      <ol className="space-y-1">
        {project.stages.map((stage, si) => {
          const list = tasks[si];
          const open = expanded.has(stage.id);
          const last = si === project.stages.length - 1;
          const onStage = drag && over?.stageId === stage.id && !open;
          const slot = (index: number, wide?: boolean) => {
            const draft = work.draft?.stageId === stage.id && work.draft.index === index ? work.draft : null;
            if (draft) return <DraftInput key={`draft-${index}`} stage={stage} index={index} project={project} work={work} setWork={setWork} run={run} />;
            return (
              <InsertSlot
                key={`slot-${index}`}
                wide={wide}
                dropping={!!drag && over?.stageId === stage.id && over.index === index}
                onDragOver={(e) => hover(e, { stageId: stage.id, index })}
                onDrop={drop}
                onAdd={() => openDraft({ stageId: stage.id, index })}
              />
            );
          };
          return (
            <li key={stage.id} data-stage={stage.id} className="relative">
              {!last && <span aria-hidden className="absolute bottom-0 left-[23px] top-8 w-px bg-white/[0.14]" />}
              <div
                className={cn("relative flex items-center gap-3 rounded-md bg-white/[0.05] py-1.5 pl-2 pr-1", onStage && "ring-2 ring-orange-500/70")}
                onDragOver={(e) => hover(e, { stageId: stage.id, index: list.length })}
                onDrop={drop}
              >
                <span className={cn("flex size-8 shrink-0 items-center justify-center rounded-full border text-xs font-semibold tabular-nums", states[si] === "done" ? "border-white/25 text-white/70" : states[si] === "current" ? "border-orange-500/70 bg-orange-500/15 text-orange-300 light:text-orange-700" : "border-white/20 bg-background text-white/60")}>
                  {states[si] === "done" ? <Check size={15} aria-label="완료" /> : String(si + 1).padStart(2, "0")}
                </span>
                <StageTitle project={project} stage={stage} index={si} list={list} state={states[si]} run={run} />
              </div>
              <div className="pb-2 pl-[42px]">
                <button
                  type="button"
                  aria-expanded={open}
                  className="flex w-full items-center gap-1.5 rounded-sm py-1.5 pr-2 text-left text-sm text-white/70 hover:text-white"
                  onClick={() => toggle(stage.id)}
                  onDragOver={(e) => hover(e, { stageId: stage.id, index: list.length })}
                  onDrop={drop}
                >
                  <ChevronRight size={15} aria-hidden className={cn("shrink-0 transition-transform duration-200 [transition-timing-function:var(--settle)] motion-reduce:transition-none", open && "rotate-90")} />
                  <span className="flex-1">{open ? `${stage.name} 다음 업무` : summary(list)}</span>
                  {open && <span className="text-xs text-white/55">{summary(list)} · 접기</span>}
                </button>
                {open && (
                  <ul>
                    {list.flatMap((t, i) => [
                      slot(i),
                      <TaskRow
                        key={t.id}
                        t={t}
                        i={i}
                        project={project}
                        stage={stage}
                        focused={work.focus === t.id}
                        dragging={drag === t.id}
                        onDragStart={() => setDrag(t.id)}
                        onDragOver={(e) => {
                          const r = e.currentTarget.getBoundingClientRect();
                          hover(e, { stageId: stage.id, index: e.clientY < r.top + r.height / 2 ? i : i + 1 });
                        }}
                        onDrop={drop}
                        onOpen={() => {
                          setWork((w) => ({ ...w, focus: t.id }));
                          actions.open(t.id);
                        }}
                        onMove={(to) => moveTo(t.id, to)}
                        onKeyMove={(dir) => {
                          const to = step(project, { stageId: stage.id, index: i }, dir);
                          if (!to) return;
                          refocus.current = t.id;
                          moveTo(t.id, to);
                        }}
                        run={run}
                        dueHint={work.suggest[stage.id]?.s === "ready" ? (work.suggest[stage.id] as { dues: DueSuggestion[] }).dues.find((d) => d.todo_id === t.id)?.due : undefined}
                        setWork={setWork}
                      />,
                    ])}
                    {slot(list.length, true)}
                    <SuggestPanel project={project} stage={stage} byId={byId} work={work} setWork={setWork} run={run} />
                  </ul>
                )}
              </div>
            </li>
          );
        })}
      </ol>
      <AddStage project={project} run={run} />
    </div>
  );
}

function InsertSlot({ dropping, wide, onAdd, onDragOver, onDrop }: { dropping: boolean; wide?: boolean; onAdd: () => void; onDragOver: (e: DragEvent) => void; onDrop: (e: DragEvent) => void }) {
  return (
    <li className={cn("group relative flex items-center", wide ? "h-9" : "h-4")} onDragOver={onDragOver} onDrop={onDrop}>
      <span aria-hidden className={cn("absolute inset-x-0 top-1/2 h-px -translate-y-1/2", dropping ? "anim-drop-line h-[3px] rounded-full bg-orange-500" : "bg-white/[0.06] group-hover:bg-white/[0.14]")} />
      <button
        type="button"
        onClick={onAdd}
        aria-label="여기에 업무 추가"
        title="여기에 업무 추가"
        className={cn(
          "press-squash relative mx-auto flex items-center gap-1 rounded-full bg-background px-2 text-white/45 hover:text-white focus-visible:text-white",
          wide ? "py-1 text-sm" : "py-0 text-xs opacity-60 group-hover:opacity-100 focus-visible:opacity-100",
          dropping && "invisible",
        )}
      >
        <Plus size={wide ? 14 : 12} aria-hidden />
        {wide && "업무 추가"}
      </button>
    </li>
  );
}

function DraftInput({ stage, index, project, work, setWork, run }: { stage: Stage; index: number; project: Project; work: Work; setWork: (f: (w: Work) => Work) => void; run: Run }) {
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const text = work.draft?.text ?? "";
  const due = work.draft?.due ?? "";
  const period = periodOf(project);
  const dated = !!period && !!due && inPeriod(period, due);
  useEffect(() => {
    input.current?.focus();
  }, []);
  const add = async () => {
    const title = text.trim();
    if (!title || !dated || busy) return;
    setBusy(true);
    let created = "";
    const ok = await run(
      async () => {
        const r = await send<{ todo: Todo; matches: { todo_id: string }[] }>(`/api/projects/${project.id}/stages/${stage.id}/todos`, "POST", { title, due, index });
        created = r.todo.id;
        return r.matches.length ? `추가했습니다 · 비슷한 업무가 이미 ${r.matches.length}개 있습니다. 확인해 보세요.` : "추가했습니다";
      },
      // Undoing an add leaves nothing behind, not even a trash entry.
      async () => {
        await send(`/api/todos/${created}`, "DELETE");
        await send(`/api/trash/purge`, "POST", { ids: [created], confirm: true });
      },
    );
    setBusy(false);
    // The next one goes right after the one just added, so a run of Enters keeps the typed order.
    if (ok) setWork((w) => ({ ...w, focus: created, draft: { stageId: stage.id, index: index + 1, text: "", due } }));
    input.current?.focus();
  };
  return (
    <li className="anim-rise my-1.5 rounded-md border border-orange-500/40 bg-orange-500/[0.06] p-2.5">
      <div className="mb-1.5 flex items-center text-xs text-white/65">
        <span className="flex-1">
          ‘{stage.name}’ 구간 {index + 1}번째에 추가 · Enter로 계속 입력
        </span>
        <button type="button" className="rounded p-0.5 hover:bg-white/10" aria-label="입력 닫기" title="닫기 (Esc)" onClick={() => setWork((w) => ({ ...w, draft: null }))}>
          <X size={14} />
        </button>
      </div>
      <div className="flex gap-2">
        <input
          ref={input}
          className={field}
          placeholder="업무명 입력 후 Enter"
          aria-label="새 업무 제목"
          value={text}
          onChange={(e) => {
            const v = e.target.value;
            setWork((w) => ({ ...w, draft: w.draft && { ...w.draft, text: v } }));
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.nativeEvent.isComposing) {
              e.preventDefault();
              add();
            }
            if (e.key === "Escape") {
              e.stopPropagation();
              setWork((w) => ({ ...w, draft: null }));
            }
          }}
        />
        <input
          type="date"
          required
          aria-label="새 업무 마감일"
          disabled={!period}
          min={period?.start}
          max={period?.end}
          value={due}
          title={period ? undefined : "프로젝트 기간을 먼저 정하세요"}
          className={cn(field, "w-40 shrink-0", !dated && "border-red-400/70")}
          onChange={(e) => {
            const v = e.target.value;
            setWork((w) => ({ ...w, draft: w.draft && { ...w.draft, due: v } }));
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.nativeEvent.isComposing) {
              e.preventDefault();
              add();
            }
            if (e.key === "Escape") {
              e.stopPropagation();
              setWork((w) => ({ ...w, draft: null }));
            }
          }}
        />
        <button type="button" disabled={!text.trim() || !dated || busy} onClick={add} className="press-squash shrink-0 rounded-sm bg-orange-500 px-3 text-sm font-medium text-[#fff] hover:bg-orange-600 disabled:opacity-40">
          추가
        </button>
      </div>
      {!dated && <p className="mt-1 text-xs text-red-300 light:text-red-700">{period ? `마감일을 ${period.start} ~ ${period.end} 안에서 정하세요` : "프로젝트 기간을 먼저 정하세요"}</p>}
    </li>
  );
}

function TaskRow({
  t,
  i,
  project,
  stage,
  focused,
  dragging,
  onDragStart,
  onDragOver,
  onDrop,
  onOpen,
  onMove,
  onKeyMove,
  run,
  dueHint,
  setWork,
}: {
  t: Todo;
  i: number;
  project: Project;
  stage: Stage;
  focused: boolean;
  dragging: boolean;
  onDragStart: () => void;
  onDragOver: (e: DragEvent<HTMLLIElement>) => void;
  onDrop: (e: DragEvent) => void;
  onOpen: () => void;
  onMove: (to: Spot) => void;
  onKeyMove: (dir: -1 | 1) => void;
  run: Run;
  /** A date the AI suggests for this task while it has none. */
  dueHint?: string;
  setWork: (f: (w: Work) => Work) => void;
}) {
  const row = useRef<HTMLLIElement>(null);
  const period = periodOf(project);
  const checks = t.checklist ?? [];
  const notes = (t.notes ?? []).filter((n) => !n.deleted).length;
  const evidence = evidenceOf(t).length;
  const keys = (e: KeyboardEvent) => {
    if (!e.altKey || (e.key !== "ArrowUp" && e.key !== "ArrowDown")) return;
    e.preventDefault();
    onKeyMove(e.key === "ArrowUp" ? -1 : 1);
  };
  return (
    <li
      ref={row}
      data-todo={t.id}
      style={{ "--i": i } as React.CSSProperties}
      onDragOver={onDragOver}
      onDrop={onDrop}
      className={cn(
        "anim-rise relative flex items-start gap-2 rounded-md border bg-surface px-1.5 py-2 focus-within:z-20",
        focused ? "anim-flash border-orange-500/60" : "border-white/[0.1]",
        dragging && "opacity-40",
      )}
    >
      <button
        type="button"
        data-handle
        draggable
        onDragStart={(e) => {
          e.dataTransfer.effectAllowed = "move";
          e.dataTransfer.setData("text/plain", t.title);
          if (row.current) e.dataTransfer.setDragImage(row.current, 16, 16);
          onDragStart();
        }}
        onKeyDown={keys}
        aria-label={`${t.title} 이동 (끌기, 또는 Alt+위·아래 화살표)`}
        title="끌어서 옮기기 · Alt+↑↓로 한 칸씩"
        className="mt-0.5 shrink-0 cursor-grab rounded p-0.5 text-white/40 hover:bg-white/10 hover:text-white/80 active:cursor-grabbing"
      >
        <GripVertical size={16} aria-hidden />
      </button>
      <CompletionCheckbox size={20} status={completionStatus(t)} className="mt-0.5" aria-label={`${t.title} ${t.done ? "완료 해제" : "완료"}`} checked={t.done} onChange={(e) => actions.setDone(t, e.target.checked)} />
      <button type="button" className="min-w-0 flex-1 rounded-sm text-left outline-offset-2" onClick={onOpen} onKeyDown={keys}>
        <span className={cn("block break-keep text-[15px] leading-[1.5] [overflow-wrap:anywhere]", t.done ? "text-white/50 line-through" : "text-white/90")}>{t.title}</span>
        {(checks.length > 0 || notes > 0 || evidence > 0 || t.priority > 0) && (
          <span className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-white/65">
            {t.priority > 0 && <span className="text-amber-500 light:text-amber-600" aria-label={`중요도 ${t.priority}`}>{"★".repeat(t.priority)}</span>}
            {checks.length > 0 && (
              <span className="inline-flex items-center gap-1">
                <ListChecks size={13} aria-hidden />
                세부 {checks.filter((c) => c.done).length}/{checks.length}
              </span>
            )}
            {notes > 0 && (
              <span className="inline-flex items-center gap-1" title="댓글">
                <MessageSquare size={12} aria-hidden />
                {notes}
              </span>
            )}
            {evidence > 0 && (
              <span className="inline-flex items-center gap-1" title="연결된 캡처">
                <Paperclip size={12} aria-hidden />
                근거 {evidence}
              </span>
            )}
          </span>
        )}
      </button>
      <span className="mt-1 flex shrink-0 flex-col items-end gap-1">
        <DueInput t={t} period={period} run={run} setWork={setWork} />
        {!t.due && !t.done && dueHint && period && inPeriod(period, dueHint) && <DueChip todo={t} due={dueHint} setWork={setWork} run={run} />}
      </span>
      <TaskMenu t={t} project={project} stage={stage} index={i} onOpen={onOpen} onMove={onMove} run={run} />
    </li>
  );
}

/** A task's date: a picker limited to the project's period. It can be changed but not cleared, and an older task
 *  without a date shows it empty until one is chosen. Saved once the input has rested, since typing a date
 *  passes through others on the way. */
function DueInput({ t, period, run, setWork }: { t: Todo; period: Period | null; run: Run; setWork: (f: (w: Work) => Work) => void }) {
  const [value, setValue] = useState(t.due ?? "");
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => setValue(t.due ?? ""), [t.due]);
  useEffect(() => () => clearTimeout(timer.current), []);
  const save = async (due: string) => {
    const was = t.due;
    const ok = await run(
      async () => {
        await send(`/api/todos/${t.id}`, "PATCH", { due });
        setWork((w) => ({ ...w, focus: t.id }));
        return `‘${t.title}’ 마감을 ${format(dueDate(due), "M/d")}로 바꿨습니다`;
      },
      was ? () => send(`/api/todos/${t.id}`, "PATCH", { due: was }) : undefined,
    );
    if (!ok) setValue(t.due ?? "");
  };
  return (
    <input
      type="date"
      required
      aria-label={`${t.title} 마감일`}
      disabled={!period}
      min={period?.start}
      max={period?.end}
      value={value}
      title={period ? "마감일 바꾸기 (프로젝트 기간 안에서만)" : "프로젝트 기간을 먼저 정하세요"}
      onBlur={() => !value && setValue(t.due ?? "")}
      onChange={(e) => {
        const v = e.target.value;
        setValue(v);
        clearTimeout(timer.current);
        if (v && period && v !== t.due && inPeriod(period, v)) timer.current = setTimeout(() => save(v), 500);
      }}
      className={cn("w-[8.75rem] rounded-sm border border-transparent bg-transparent px-1 py-0.5 text-xs tabular-nums outline-none hover:border-white/[0.15] focus:border-orange-500/70 disabled:opacity-60", isOverdue(t) ? "font-semibold text-red-300 light:text-red-700" : "text-white/70", !value && "border-red-400/50")}
    />
  );
}

/** A small popup anchored under its button; Esc or a click outside closes it. */
function Popover({ onClose, children, className }: { onClose: () => void; children: ReactNode; className?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayer(onClose, ref);
  useEffect(() => {
    // The toggle button sits beside the popup; a press on it is left to its own click.
    const away = (e: PointerEvent) => !ref.current?.parentElement?.contains(e.target as Node) && onClose();
    document.addEventListener("pointerdown", away, true);
    return () => document.removeEventListener("pointerdown", away, true);
  }, []);
  return (
    <div ref={ref} tabIndex={-1} role="menu" className={cn("anim-pop absolute right-0 top-full z-30 mt-1 w-72 origin-top-right rounded-md border border-white/[0.12] bg-popup p-1.5 text-sm shadow-xl outline-none", className)}>
      {children}
    </div>
  );
}

const item = "flex w-full items-center rounded-sm px-2.5 py-1.5 text-left hover:bg-white/10 disabled:opacity-40 disabled:hover:bg-transparent";

function TaskMenu({ t, project, stage, index, onOpen, onMove, run }: { t: Todo; project: Project; stage: Stage; index: number; onOpen: () => void; onMove: (to: Spot) => void; run: Run }) {
  const [mode, setMode] = useState<"menu" | "move" | "delete" | null>(null);
  const [target, setTarget] = useState(stage.id);
  const close = () => setMode(null);
  const up = step(project, { stageId: stage.id, index }, -1);
  const down = step(project, { stageId: stage.id, index }, 1);
  const go = (to: Spot | null) => {
    if (to) onMove(to);
    close();
  };
  return (
    <div className="relative shrink-0">
      <button type="button" aria-label={`${t.title} 메뉴`} aria-expanded={!!mode} className="rounded p-1 text-white/50 hover:bg-white/10 hover:text-white" onClick={() => setMode(mode ? null : "menu")}>
        <Ellipsis size={16} />
      </button>
      {mode && (
        <Popover onClose={close}>
          {mode === "menu" && (
            <>
              <button type="button" role="menuitem" className={item} onClick={() => (close(), onOpen())}>
                상세 열기
              </button>
              <button type="button" role="menuitem" className={item} data-autofocus onClick={() => setMode("move")}>
                이동…
              </button>
              <div className="my-1 h-px bg-white/[0.08]" />
              <button
                type="button"
                role="menuitem"
                className={cn(item, "flex-col items-start")}
                onClick={() => {
                  close();
                  run(
                    async () => {
                      await send(`/api/projects/${project.id}/todos/${t.id}`, "DELETE");
                      return "프로젝트에서 뺐습니다 · 할 일 목록과 캘린더에는 남아 있습니다";
                    },
                    () => placeTodo(project.id, t.id, stage.id, index),
                  );
                }}
              >
                프로젝트에서 빼기
                <span className="text-xs text-white/55">할 일 목록·캘린더·댓글·기록은 그대로</span>
              </button>
              <button type="button" role="menuitem" className={cn(item, "flex-col items-start text-red-300 light:text-red-700")} onClick={() => setMode("delete")}>
                업무 삭제…
                <span className="text-xs opacity-75">할 일 목록과 캘린더에서도 사라짐</span>
              </button>
            </>
          )}
          {mode === "move" && (
            <div className="space-y-2 p-1.5">
              <p className="text-xs text-white/60">한 칸씩 옮기거나 다른 구간을 고르세요.</p>
              <div className="flex gap-1.5">
                <button type="button" disabled={!up} className={cn(quiet, "inline-flex flex-1 items-center justify-center gap-1 border border-white/[0.12]")} onClick={() => go(up)}>
                  <ArrowUp size={14} aria-hidden /> 위로
                </button>
                <button type="button" disabled={!down} className={cn(quiet, "inline-flex flex-1 items-center justify-center gap-1 border border-white/[0.12]")} onClick={() => go(down)}>
                  <ArrowDown size={14} aria-hidden /> 아래로
                </button>
              </div>
              <select className={field} aria-label="옮길 구간" value={target} onChange={(e) => setTarget(e.target.value)}>
                {project.stages.map((s, i) => (
                  <option key={s.id} value={s.id}>
                    {i + 1}. {s.name}
                    {s.id === stage.id ? " (지금)" : ""}
                  </option>
                ))}
              </select>
              <button
                type="button"
                disabled={target === stage.id}
                className="press-squash w-full rounded-sm bg-orange-500 py-1.5 text-sm font-medium text-[#fff] hover:bg-orange-600 disabled:opacity-40"
                onClick={() => go({ stageId: target, index: project.stages.find((s) => s.id === target)!.todo_ids.length })}
              >
                이 구간 끝으로 옮기기
              </button>
            </div>
          )}
          {mode === "delete" && (
            <div className="space-y-2 p-1.5">
              <p className="break-keep text-sm text-white/85">
                ‘{t.title}’ 업무를 휴지통으로 옮길까요? 프로젝트뿐 아니라 할 일 목록과 캘린더에서도 사라집니다. 휴지통에서 복구하면 세부 체크리스트·댓글·변경 이력과 함께 이 단계로 돌아옵니다.
              </p>
              <p className="text-xs text-white/60">프로젝트에서만 빼려면 ‘프로젝트에서 빼기’를 쓰세요.</p>
              <div className="flex justify-end gap-1.5">
                <button type="button" data-autofocus className={cn(quiet, "border border-white/[0.12]")} onClick={close}>
                  취소
                </button>
                <button
                  type="button"
                  className="rounded-sm bg-red-600 px-2.5 py-1 text-sm font-medium text-[#fff] hover:bg-red-700"
                  onClick={() => {
                    close();
                    run(async () => {
                      await send(`/api/todos/${t.id}`, "DELETE");
                      return "업무를 휴지통으로 옮겼습니다";
                    });
                  }}
                >
                  업무 삭제
                </button>
              </div>
            </div>
          )}
        </Popover>
      )}
    </div>
  );
}

function StageTitle({ project, stage, index, list, state, run }: { project: Project; stage: Stage; index: number; list: Todo[]; state: StageState; run: Run }) {
  const [mode, setMode] = useState<"menu" | "rename" | "delete" | null>(null);
  const [name, setName] = useState(stage.name);
  const others = project.stages.filter((s) => s.id !== stage.id);
  const [target, setTarget] = useState(others[Math.max(0, index - 1)]?.id ?? "");
  const base = `/api/projects/${project.id}/stages/${stage.id}`;
  const reorder = (to: number) => {
    setMode(null);
    run(async () => {
      await send(base, "PATCH", { index: to });
      return "단계 순서를 바꿨습니다";
    }, () => send(base, "PATCH", { index }));
  };
  if (mode === "rename")
    return (
      <input
        autoFocus
        className={cn(field, "flex-1 font-semibold")}
        aria-label="단계 이름"
        value={name}
        onChange={(e) => setName(e.target.value)}
        onBlur={() => setMode(null)}
        onKeyDown={(e) => {
          if (e.key === "Escape") return e.stopPropagation(), setName(stage.name), setMode(null);
          if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
          setMode(null);
          if (name.trim() && name.trim() !== stage.name) run(async () => (await send(base, "PATCH", { name }), "단계 이름을 바꿨습니다"));
        }}
      />
    );
  return (
    <>
      <h3 className="min-w-0 flex-1 break-keep font-semibold">{stage.name}</h3>
      <span className="shrink-0 text-xs text-white/60">{list.length ? STAGE_LABEL[state] : "업무 없음"}</span>
      <div className="relative shrink-0">
        <button type="button" aria-label={`${stage.name} 단계 메뉴`} aria-expanded={!!mode} className="rounded p-1 text-white/50 hover:bg-white/10 hover:text-white" onClick={() => setMode(mode ? null : "menu")}>
          <Ellipsis size={16} />
        </button>
        {mode && (
          <Popover onClose={() => setMode(null)}>
            {mode === "menu" && (
              <>
                <button type="button" role="menuitem" className={item} onClick={() => (setName(stage.name), setMode("rename"))}>
                  이름 변경
                </button>
                <button type="button" role="menuitem" className={item} disabled={index === 0} onClick={() => reorder(index - 1)}>
                  단계를 위로
                </button>
                <button type="button" role="menuitem" className={item} disabled={index === project.stages.length - 1} onClick={() => reorder(index + 1)}>
                  단계를 아래로
                </button>
                <div className="my-1 h-px bg-white/[0.08]" />
                <button type="button" role="menuitem" className={cn(item, "text-red-300 light:text-red-700")} onClick={() => setMode("delete")}>
                  단계 삭제…
                </button>
              </>
            )}
            {mode === "delete" && (
              <div className="space-y-2 p-1.5">
                {!list.length ? (
                  <p className="text-sm text-white/85">‘{stage.name}’ 단계를 지울까요? 들어 있는 업무가 없습니다.</p>
                ) : others.length ? (
                  <>
                    <p className="break-keep text-sm text-white/85">
                      ‘{stage.name}’에 업무 {list.length}개가 있습니다. 업무는 지우지 않고 아래 단계로 옮긴 뒤 단계만 지웁니다.
                    </p>
                    <select className={field} aria-label="업무를 옮길 단계" value={target} onChange={(e) => setTarget(e.target.value)}>
                      {others.map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.name}
                        </option>
                      ))}
                    </select>
                  </>
                ) : (
                  <p className="break-keep text-sm text-white/85">업무를 옮길 다른 단계가 없어 지울 수 없습니다. 단계를 먼저 추가하거나 업무를 빼 주세요.</p>
                )}
                <div className="flex justify-end gap-1.5">
                  <button type="button" data-autofocus className={cn(quiet, "border border-white/[0.12]")} onClick={() => setMode(null)}>
                    취소
                  </button>
                  <button
                    type="button"
                    disabled={!!list.length && !others.length}
                    className="rounded-sm bg-red-600 px-2.5 py-1 text-sm font-medium text-[#fff] hover:bg-red-700 disabled:opacity-40"
                    onClick={() => {
                      setMode(null);
                      run(async () => {
                        await send(`${base}${list.length ? `?move_to=${target}` : ""}`, "DELETE");
                        return list.length ? `단계를 지우고 업무 ${list.length}개를 옮겼습니다` : "단계를 지웠습니다";
                      });
                    }}
                  >
                    {list.length ? "옮기고 삭제" : "단계 삭제"}
                  </button>
                </div>
              </div>
            )}
          </Popover>
        )}
      </div>
    </>
  );
}

function AddStage({ project, run }: { project: Project; run: Run }) {
  const [name, setName] = useState<string | null>(null);
  if (name === null)
    return (
      <button type="button" className="press-squash mt-2 inline-flex items-center gap-1 rounded-sm px-2 py-1 text-sm text-white/65 hover:bg-white/[0.06] hover:text-white" onClick={() => setName("")}>
        <Plus size={14} aria-hidden /> 큰 단계 추가
      </button>
    );
  const add = async () => {
    if (!name.trim()) return;
    if (await run(async () => (await send(`/api/projects/${project.id}/stages`, "POST", { name }), `‘${name.trim()}’ 단계를 추가했습니다`))) setName("");
  };
  return (
    <div className="mt-2 flex gap-2">
      <input
        autoFocus
        className={field}
        placeholder="새 단계 이름 입력 후 Enter"
        aria-label="새 단계 이름"
        value={name}
        onChange={(e) => setName(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.nativeEvent.isComposing) add();
          if (e.key === "Escape") e.stopPropagation(), setName(null);
        }}
      />
      <button type="button" className={cn(quiet, "shrink-0 border border-white/[0.12]")} onClick={() => setName(null)}>
        닫기
      </button>
    </div>
  );
}
