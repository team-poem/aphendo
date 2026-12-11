import { useRef, useState } from "react";
import { format } from "date-fns";
import { Maximize2, Plus, X } from "lucide-react";
import { API, imageUrl, type CallNote, type TrashHistory } from "./api";
import { SplitTodo } from "./split-todo";
import { usePet } from "./use-pet";
import { LinkedCalls, ProgressToggle } from "./todo-activity";
import { Checklist, ProjectLine, Records } from "./todo-records";
import { cn } from "@/lib/utils";
import { useLayer } from "./layer";
import { CompletionMark, CompletionCheckbox } from "./brand-mark";
import { completionStatus } from "./completion-status";
import type { Change } from "./history";
import { locate, periodOf, type CheckItem, type Note, type Project } from "./projects";
import { dueWithTime, savedDueTime } from "./due-time";

export type Todo = {
  id: string;
  capture_id: string;
  title: string;
  due: string | null;
  /** "HH:MM" on `due`. Missing from servers before this field. */
  due_time?: string | null;
  sender: string | null;
  method: string | null;
  contact: string | null;
  detail: string | null;
  done: boolean;
  done_at: string | null;
  done_note: string | null;
  priority: number;
  repeat: Repeat | null;
  created_at: string;
  /** Captures linked later as more evidence. Missing from servers before this field. */
  extra_captures?: string[];
  /** The todo whose completion added this one as a follow-up. */
  parent_id?: string | null;
  /** Set while the todo is being worked on. Missing from servers before progress tracking. */
  started_at?: string | null;
  updated_at?: string | null;
  /** Oldest first. */
  history?: Change[];
  checklist?: CheckItem[];
  /** Comments, oldest first. */
  notes?: Note[];
};
export type Repeat = "weekly" | "monthly";
export const REPEAT_LABEL: Record<Repeat, string> = { weekly: "매주", monthly: "매월" };

type Text = "title" | "sender" | "method" | "contact" | "detail";
const TITLE_FIELD: { key: Text; label: string } = { key: "title", label: "제출내용 (업무내용)" };
const PAIRED_FIELDS: { key: Text; label: string }[] = [
  { key: "sender", label: "발신자 (업무지시자)" },
  { key: "contact", label: "담당자 (문의처)" },
  { key: "method", label: "제출방법 (보고방법)" },
];
const DETAIL_FIELD: { key: Text; label: string } = { key: "detail", label: "비고" };

/** The 시간 포함 checkbox and the time on the due date, under the date input. */
export function DueTimeRow({ include, time, disabled, inputClass, onChange }: { include: boolean; time: string; disabled?: boolean; inputClass: string; onChange: (include: boolean, time: string) => void }) {
  return (
    <div className="mt-1.5 flex items-center gap-2 text-xs text-white/50">
      <label className="flex shrink-0 items-center gap-1.5">
        <input type="checkbox" className="h-4 w-4 accent-orange-500 disabled:opacity-50" checked={include} disabled={disabled} onChange={(e) => onChange(e.target.checked, time)} />
        시간 포함
      </label>
      <input type="time" aria-label="마감 시간" className={cn(inputClass, "mt-0 disabled:opacity-50")} disabled={disabled || !include} value={time} onChange={(e) => onChange(include, e.target.value)} />
    </div>
  );
}

/** Asked before a popup with unsaved edits closes. */
export function DiscardBar({ onKeep, onDiscard }: { onKeep: () => void; onDiscard: () => void }) {
  return (
    <div role="alertdialog" aria-label="저장하지 않은 수정" className="flex flex-wrap items-center gap-2 border-b border-orange-500/40 bg-orange-500/10 px-4 py-2.5 text-sm">
      <span className="flex-1">저장하지 않은 수정 내용이 있습니다. 닫으면 사라집니다.</span>
      <button type="button" data-autofocus className="rounded-sm border border-white/[0.15] px-2.5 py-1 hover:bg-white/10" onClick={onKeep}>
        계속 편집
      </button>
      <button type="button" className="rounded-sm px-2.5 py-1 text-red-300 hover:bg-red-500/10 light:text-red-700" onClick={onDiscard}>
        버리고 닫기
      </button>
    </div>
  );
}

/** Close for a popup that may hold edits: asks first when `dirty`, and a second Esc while asking closes for good. */
export function useGuardedClose(dirty: boolean, onClose: () => void) {
  const [asking, setAsking] = useState(false);
  const request = () => (dirty && !asking ? setAsking(true) : onClose());
  return { asking, request, keep: () => setAsking(false) };
}

/** Shows what the extractor read next to the capture so the user can check and correct every field.
 *  A todo with an empty id is a new one the user is typing in, with no capture behind it. */
export function TodoDetail({
  todo,
  captureIds,
  onClose,
  onChanged,
  onReopen,
  onFinish,
  onDraft,
  onOpenCapture,
  parent,
  draftNotice,
  calls = [],
  projects = [],
  onDeleted,
  history = [],
}: {
  todo: Todo;
  /** Evidence to show beside the form, first one largest. */
  captureIds: string[];
  onClose: () => void;
  onChanged: () => void;
  onReopen: (due: string | null) => void;
  /** Checking 완료 saves the edits and hands over to the completion dialog. */
  onFinish?: (t: Todo) => void;
  /** Hands the filled-in form back instead of saving it. */
  onDraft?: (d: TodoDraft) => void;
  onOpenCapture?: (id: string) => void;
  /** The todo whose completion added this one, when it still exists. */
  parent?: Todo;
  /** Explain a proposed new todo before the user approves it with the existing form. */
  draftNotice?: string;
  calls?: CallNote[];
  projects?: Project[];
  onDeleted?: (id: string) => void;
  history?: TrashHistory[];
}) {
  // A project's task keeps a date inside the project's period, so its date picker is limited to it and cannot be cleared.
  const period = periodOf(locate(projects, todo.id)?.project);
  const [initial] = useState(() => ({ ...todo, due: todo.due ?? "", due_time: todo.due_time ?? "", with_time: true }));
  const [form, setForm] = useState(initial);
  const [zoom, setZoom] = useState(false);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const sending = useRef(false);
  const splitOn = usePet().extras.split;
  const closeWhenIdle = () => { if (!sending.current) onClose(); };
  const guard = useGuardedClose(JSON.stringify(form) !== JSON.stringify(initial), closeWhenIdle);
  const ref = useRef<HTMLFormElement>(null);
  useLayer(guard.request, ref);
  const imageUrlOf = captureIds[0] ? imageUrl(captureIds[0]) : null;

  const isNew = !todo.id;
  async function send(init: RequestInit) {
    if (sending.current) return false;
    sending.current = true;
    setSaving(true);
    try {
      const r = await fetch(`${API}/api/todos${isNew ? "" : `/${todo.id}`}`, init).catch(() => null);
      onChanged();
      if (r?.ok) {
        if (init.method === "DELETE") onDeleted?.(todo.id);
        else if (todo.done && !form.done) onReopen(form.due || null);
        onClose();
        return true;
      }
      setError(r ? await r.text() : "로컬 서버에 연결할 수 없습니다.");
      return false;
    } finally {
      sending.current = false;
      setSaving(false);
    }
  }

  async function save(withDone = !isNew) {
    const draft: TodoDraft = {
      title: form.title,
      due: form.due || null,
      due_time: savedDueTime(form.due, form.due_time, form.with_time),
      sender: form.sender ?? "",
      method: form.method ?? "",
      contact: form.contact ?? "",
      detail: form.detail ?? "",
      priority: form.priority,
      repeat: form.repeat,
    };
    if (!onDraft)
      return send({
        method: isNew ? "POST" : "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...draft, ...(withDone && { done: form.done }) }),
      });
    if (!draft.title.trim()) {
      setError("업무내용은 비울 수 없습니다");
      return false;
    }
    onDraft(draft);
    onClose();
    return true;
  }

  const input = "mt-1 w-full rounded-sm border border-white/[0.12] bg-white/[0.03] px-2 py-1.5 text-sm text-white outline-none focus:border-orange-500/60";
  const btn = "rounded-sm px-3 py-1.5 text-sm";
  const textField = ({ key, label }: { key: Text; label: string }) => (
    <label key={key} className="block min-w-0 text-xs text-white/50">
      {label}
      <textarea
        rows={2}
        className={cn(input, "resize-y")}
        required={key === "title"}
        data-autofocus={(onDraft && key === "detail") || undefined}
        value={form[key] ?? ""}
        onChange={(e) => setForm({ ...form, [key]: e.target.value })}
      />
    </label>
  );
  return (
    <div className="absolute inset-0 z-40 flex items-start justify-center bg-black/60 p-4" onClick={guard.request}>
      <form
        ref={ref}
        role="dialog"
        aria-label={isNew ? "할일 추가" : "할일 상세"}
        className={cn("flex max-h-full w-full flex-col overflow-y-auto rounded-lg border border-white/[0.1] bg-popup shadow-2xl", imageUrlOf ? "max-w-4xl" : "max-w-2xl")}
        onClick={(e) => e.stopPropagation()}
        onSubmit={(e) => {
          e.preventDefault();
          save();
        }}
      >
        <div className="flex items-center border-b border-white/[0.06] px-4 py-2.5">
          <h2 className="flex-1 text-sm font-semibold">{isNew ? "할일 추가" : imageUrlOf ? "할일 상세 · 캡처와 비교해 고쳐 주세요" : "할일 상세"}</h2>
          <button type="button" disabled={saving} className="rounded p-1 text-white/50 hover:bg-white/10 hover:text-white disabled:opacity-50" title="닫기 (Esc)" aria-label="닫기" onClick={guard.request}>
            <X size={16} />
          </button>
        </div>
        {guard.asking && <DiscardBar onKeep={guard.keep} onDiscard={closeWhenIdle} />}
        {draftNotice && <p className="border-b border-white/[0.06] px-4 py-3 text-sm leading-relaxed text-white/70">{draftNotice}</p>}

        <div className="flex flex-col md:flex-row">
          {imageUrlOf && (
            <div className="max-h-[70vh] space-y-2 overflow-auto border-white/[0.06] bg-white/[0.02] p-3 md:w-1/2 md:border-r">
              <img
                src={imageUrlOf}
                alt="원본 캡처"
                title={zoom ? "축소" : "확대"}
                onClick={() => setZoom(!zoom)}
                className={cn(zoom ? "max-w-none cursor-zoom-out" : "w-full cursor-zoom-in")}
              />
              {onOpenCapture && (
                <div className="flex flex-wrap items-center gap-2">
                  {captureIds.map((id, i) => (
                    <button key={id} type="button" className="inline-flex items-center gap-1 rounded-sm border border-white/[0.12] px-2 py-1 text-xs text-white/70 hover:bg-white/10" onClick={() => onOpenCapture(id)}>
                      <Maximize2 size={12} aria-hidden />
                      {i === 0 ? "원본 크게 보기" : `추가 근거 ${i}`}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

          <div className={cn("space-y-3 p-4", imageUrlOf && "md:w-1/2")}>
            {parent && (
              <p className="break-words text-xs text-white/50">
                이전 할일 · <span className="text-white/80">{parent.title}</span>
              </p>
            )}
            {textField(TITLE_FIELD)}
            <div className={cn("grid gap-3", !imageUrlOf && "sm:grid-cols-2")}>
              {PAIRED_FIELDS.map(textField)}
              <div className="min-w-0">
                <label className="block text-xs text-white/50">
                  제출기한 (마감일자)
                  <div className="flex gap-2">
                    <input type="date" className={input} min={period?.start} max={period?.end} value={form.due} onChange={(e) => setForm({ ...form, due: e.target.value })} />
                    {form.due && !period && (
                      <button type="button" className={cn(btn, "mt-1 shrink-0 border border-white/[0.1] text-xs text-white/60 hover:bg-white/10")} onClick={() => setForm({ ...form, due: "" })}>
                        마감 없음
                      </button>
                    )}
                  </div>
                </label>
                <DueTimeRow inputClass={input} disabled={!form.due} include={form.with_time} time={form.due_time} onChange={(with_time, due_time) => setForm({ ...form, with_time, due_time })} />
              </div>
            </div>
            {textField(DETAIL_FIELD)}

            <label className="block text-xs text-white/50">
              반복
              <select
                className={input}
                value={form.repeat ?? ""}
                onChange={(e) => setForm({ ...form, repeat: (e.target.value || null) as Repeat | null })}
                title="완료하면 다음 주·다음 달 같은 날짜로 새 할일이 생깁니다"
              >
                <option value="">반복 안 함</option>
                <option value="weekly">매주 (완료하면 다음 주 할일 생성)</option>
                <option value="monthly">매월 (완료하면 다음 달 할일 생성)</option>
              </select>
            </label>

            <div className="flex items-center gap-4 text-xs text-white/50">
              <span className="flex items-center gap-1">
                중요도
                {[1, 2, 3].map((n) => (
                  <button
                    type="button"
                    key={n}
                    aria-label={`중요도 ${n}`}
                    className={cn("text-lg leading-none", n <= form.priority ? "text-amber-400" : "text-white/20 hover:text-amber-300/70")}
                    onClick={() => setForm({ ...form, priority: form.priority === n ? 0 : n })}
                  >
                    ★
                  </button>
                ))}
              </span>
              <label className={cn("flex items-center gap-1.5", isNew && "hidden")}>
                <CompletionCheckbox
                  size={20}
                  status={completionStatus({ ...form, started_at: todo.started_at })}
                  aria-label={`${form.title} ${form.done ? "완료 해제" : "완료"}`}
                  checked={form.done}
                  onChange={async (e) => {
                    if (!(e.target.checked && !todo.done && onFinish)) return setForm({ ...form, done: e.target.checked });
                    if (await save(false)) onFinish({ ...todo, title: form.title });
                  }}
                />
                완료
              </label>
            </div>

            {todo.done && todo.done_note && (
              <div className="text-xs text-white/50">
                완료 코멘트
                <p className="mt-1 whitespace-pre-wrap text-sm text-white/80">{todo.done_note}</p>
              </div>
            )}

            {!isNew && (
              <>
                <ProgressToggle todo={todo} onChanged={onChanged} onError={setError} />
                <LinkedCalls todo={todo} calls={calls} onChanged={onChanged} onError={setError} />
                {!todo.done && splitOn && <SplitTodo todo={todo} onChanged={onChanged} />}
                <ProjectLine todo={todo} projects={projects} onChanged={onChanged} onError={setError} />
                <Checklist todo={todo} onChanged={onChanged} onError={setError} />
                <Records todo={todo} onChanged={onChanged} onError={setError} />
              </>
            )}

            {history.length > 0 && (
              <details className="rounded-md border border-white/[0.1] p-2.5 text-sm">
                <summary className="cursor-pointer text-white/70">삭제·복구 이력 ({history.length})</summary>
                <ol className="mt-2 space-y-2 text-xs leading-relaxed text-white/60">
                  {history.map((h, i) => <li key={`${h.at}-${i}`}>
                    <time dateTime={h.at}>{new Date(h.at).toLocaleString("ko-KR")}</time>
                    {` · ${h.action === "deleted" ? "휴지통으로 이동" : "복구"} · ${h.actor === "local" ? "이 기기 사용자" : h.actor}`}
                  </li>)}
                </ol>
              </details>
            )}

            {error && <p className="break-words text-xs text-red-300 light:text-red-700">{error}</p>}

            <div className="flex gap-2 pt-1">
              {!isNew && (
                <button type="button" disabled={saving} className={cn(btn, "text-red-300 hover:bg-red-500/10 disabled:opacity-50 light:text-red-700")} onClick={() => send({ method: "DELETE" })}>
                  휴지통으로 이동
                </button>
              )}
              <span className="flex-1" />
              <button type="button" disabled={saving} className={cn(btn, "border border-white/[0.1] text-white/70 hover:bg-white/10 disabled:opacity-50")} onClick={guard.request}>
                취소
              </button>
              <button type="submit" disabled={saving} className={cn(btn, "bg-orange-500 font-medium text-[#fff] hover:bg-orange-600 disabled:opacity-50")}>
                {saving ? "저장 중…" : isNew ? "추가" : "저장"}
              </button>
            </div>
          </div>
        </div>
      </form>
    </div>
  );
}

export type TodoDraft = Pick<Todo, "title" | "due" | "due_time" | "priority" | "repeat"> & { sender: string; method: string; contact: string; detail: string };

/** Checking a todo off asks when and how it was finished and what it led to. The 추가 할일 drafts are created only on 완료. */
export function FinishTodo({ todo, captureIds, onClose, onChanged }: { todo: Todo; captureIds: string[]; onClose: () => void; onChanged: () => void }) {
  const [doneOn, setDoneOn] = useState(() => format(new Date(), "yyyy-MM-dd"));
  const [note, setNote] = useState("");
  const [followUps, setFollowUps] = useState<TodoDraft[]>([]);
  const [drafting, setDrafting] = useState(false);
  const [error, setError] = useState("");
  const guard = useGuardedClose(!!note.trim() || followUps.length > 0, onClose);
  const ref = useRef<HTMLFormElement>(null);
  useLayer(guard.request, ref);

  async function finish() {
    const r = await fetch(`${API}/api/todos/${todo.id}/finish`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ done_on: doneOn, note, follow_ups: followUps }),
    }).catch(() => null);
    onChanged();
    if (r?.ok) return onClose();
    setError(r ? await r.text() : "로컬 서버에 연결할 수 없습니다.");
  }

  const input = "mt-1 w-full rounded-sm border border-white/[0.1] bg-white/[0.03] px-2 py-1.5 text-sm text-white outline-none focus:border-orange-500/60";
  const btn = "rounded-sm px-3 py-1.5 text-sm";
  return (
    <>
    <div className="absolute inset-0 z-40 flex items-start justify-center bg-black/60 p-4" onClick={guard.request}>
      <form
        ref={ref}
        role="dialog"
        aria-label="할일 완료"
        className="flex max-h-full w-full max-w-md flex-col overflow-y-auto rounded-lg border border-white/[0.1] bg-popup shadow-2xl"
        onClick={(e) => e.stopPropagation()}
        onSubmit={(e) => {
          e.preventDefault();
          finish();
        }}
      >
        <div className="flex items-center gap-2 border-b border-white/[0.06] px-4 py-2.5">
          <CompletionMark size={20} decorative />
          <h2 className="min-w-0 flex-1 truncate text-sm font-semibold" title={todo.title}>
            완료 · {todo.title}
          </h2>
          <button type="button" className="rounded p-1 text-white/50 hover:bg-white/10 hover:text-white" title="닫기 (Esc)" aria-label="닫기" onClick={guard.request}>
            <X size={16} />
          </button>
        </div>
        {guard.asking && <DiscardBar onKeep={guard.keep} onDiscard={onClose} />}

        <div className="space-y-3 p-4">
          <label className="block text-xs text-white/50">
            완료 날짜
            <input type="date" required className={input} value={doneOn} onChange={(e) => setDoneOn(e.target.value)} />
          </label>
          <label className="block text-xs text-white/50">
            완료 코멘트
            <textarea
              rows={3}
              autoFocus
              className={cn(input, "resize-y")}
              placeholder="어떻게 마무리했는지, 이어서 처리할 일이 생겼다면 그 내용"
              value={note}
              onChange={(e) => setNote(e.target.value)}
            />
          </label>
          <div className="text-xs text-white/50">
            추가 할일
            {followUps.map((d, i) => (
              <div key={i} className="mt-1 flex items-center gap-2 rounded-sm border border-white/[0.1] bg-white/[0.03] px-2 py-1.5 text-sm text-white">
                <span className="min-w-0 flex-1 truncate">{d.title}</span>
                {d.due && <span className="text-xs text-white/50">{dueWithTime(d.due, d.due_time)}</span>}
                <button type="button" className="rounded p-0.5 text-white/50 hover:bg-white/10 hover:text-white" title="빼기" onClick={() => setFollowUps(followUps.filter((_, j) => j !== i))}>
                  <X size={14} />
                </button>
              </div>
            ))}
            <button type="button" className="mt-1 flex w-full items-center justify-center gap-1 rounded-sm border border-dashed border-white/[0.15] py-1.5 text-sm text-white/70 hover:bg-white/10" onClick={() => setDrafting(true)}>
              <Plus size={14} />
              추가 할일
            </button>
          </div>

          {error && <p className="break-words text-xs text-red-300 light:text-red-700">{error}</p>}

          <div className="flex justify-end gap-2 pt-1">
            <button type="button" className={cn(btn, "border border-white/[0.1] text-white/70 hover:bg-white/10")} onClick={guard.request}>
              취소
            </button>
            <button type="submit" className={cn(btn, "bg-orange-500 font-medium text-[#fff] hover:bg-orange-600")}>
              완료
            </button>
          </div>
        </div>
      </form>
    </div>
    {drafting && (
      <TodoDetail
        todo={{ ...todo, id: "", due: doneOn, due_time: null, detail: null, done: false, done_at: null, done_note: null, priority: 0, repeat: null }}
        captureIds={captureIds}
        onClose={() => setDrafting(false)}
        onChanged={() => {}}
        onReopen={() => {}}
        onDraft={(d) => setFollowUps([...followUps, d])}
      />
    )}
    </>
  );
}
