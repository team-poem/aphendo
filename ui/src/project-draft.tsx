import { useEffect, useRef, useState } from "react";
import { ArrowDown, ArrowUp, FileText, Plus, Trash2, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { API } from "./api";
import { CompletionCheckbox } from "./brand-mark";
import { completionStatus } from "./completion-status";
import { dateProblem, edit, fromWire, hasDone, problem, taskCount, toWire, type Draft, type DraftSource } from "./draft";
import { useLayer } from "./layer";
import { send } from "./project-api";
import type { Project } from "./projects";

type Phase = { kind: "reading" } | { kind: "failed"; error: string } | { kind: "editing"; draft: Draft; source: DraftSource };

const field = "w-full rounded-sm border border-white/[0.15] bg-white/[0.04] px-2 py-1 text-sm text-white outline-none focus:border-orange-500/70";
const iconBtn = "rounded p-1 text-white/55 hover:bg-white/10 hover:text-white disabled:opacity-30 disabled:hover:bg-transparent";

const base64Of = (file: File) =>
  new Promise<string>((ok, fail) => {
    const r = new FileReader();
    r.onload = () => ok(String(r.result).slice(String(r.result).indexOf(",") + 1));
    r.onerror = () => fail(new Error("문서를 다시 읽지 못했습니다."));
    r.readAsDataURL(file);
  });

/** Reads `file` into a suggested project the user edits; nothing is stored until 프로젝트 만들기. */
export function ProjectDraftDialog({ file, onClose, onCreated }: { file: File; onClose: () => void; onCreated: (p: Project, tasks: number) => void }) {
  const [phase, setPhase] = useState<Phase>({ kind: "reading" });
  const [elapsed, setElapsed] = useState(0);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const savingNow = useRef(false);
  const abort = useRef<AbortController | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  useLayer(() => close(), ref);

  const close = () => {
    abort.current?.abort();
    if (!savingNow.current) onClose();
  };

  useEffect(() => {
    const ctl = new AbortController();
    abort.current = ctl;
    const started = Date.now();
    const timer = setInterval(() => setElapsed(Math.floor((Date.now() - started) / 1000)), 1000);
    (async () => {
      const r = await fetch(`${API}/api/projects/draft?filename=${encodeURIComponent(file.name)}`, {
        method: "POST",
        headers: { "Content-Type": "application/octet-stream" },
        body: file,
        signal: ctl.signal,
      }).catch(() => null);
      if (ctl.signal.aborted) return;
      if (!r) return setPhase({ kind: "failed", error: "로컬 서버에 연결할 수 없습니다." });
      if (!r.ok) return setPhase({ kind: "failed", error: (await r.text()) || `초안을 만들지 못했습니다 (${r.status})` });
      const body = await r.json();
      const d = fromWire(body.draft);
      setStartedDone(hasDone(d));
      setPhase({ kind: "editing", draft: d, source: body.source });
    })().finally(() => clearInterval(timer));
    return () => (ctl.abort(), clearInterval(timer));
  }, [file]);

  const create = async (draft: Draft) => {
    // A ref, not state: a double click lands both clicks before the re-render that would disable the button.
    if (savingNow.current) return;
    savingNow.current = true;
    setSaving(true);
    setError("");
    try {
      const data_base64 = await base64Of(file);
      const p = await send<Project>("/api/projects/import", "POST", { draft: toWire(draft), source: { filename: file.name, data_base64 } });
      savingNow.current = false;
      onCreated(p, taskCount(draft));
    } catch (e) {
      savingNow.current = false;
      setSaving(false);
      setError((e as Error).message);
    }
  };

  const update = (f: (d: Draft) => Draft) => setPhase((p) => (p.kind === "editing" ? { ...p, draft: f(p.draft) } : p));
  const draft = phase.kind === "editing" ? phase.draft : null;
  const blocked = draft && problem(draft);
  // Fixed when the draft arrives: unticking the last one must not make the note disappear under the cursor.
  const [startedDone, setStartedDone] = useState(false);

  return (
    <div className="fixed inset-0 z-40 flex items-start justify-center bg-black/60 p-4">
      <div ref={ref} tabIndex={-1} role="dialog" aria-label="문서로 프로젝트 만들기" className="anim-rise flex max-h-full w-full max-w-2xl flex-col overflow-hidden rounded-lg border border-white/[0.1] bg-popup shadow-2xl outline-none">
        <div className="flex items-center gap-2 border-b border-white/[0.06] px-4 py-2.5">
          <h2 className="flex-1 text-sm font-semibold">문서로 프로젝트 만들기</h2>
          <button type="button" className={iconBtn} title="닫기 (Esc)" aria-label="닫기" onClick={close} disabled={saving}>
            <X size={16} />
          </button>
        </div>
        <p className="flex items-center gap-1.5 border-b border-white/[0.06] px-4 py-2 text-xs text-white/70">
          <FileText size={14} aria-hidden className="shrink-0" />
          <span className="truncate" title={file.name}>
            {file.name}
          </span>
          {phase.kind === "editing" && <span className="shrink-0 text-white/50">· {phase.source.chars.toLocaleString()}자{phase.source.truncated && " 중 앞 60,000자만 읽음"}</span>}
        </p>

        {phase.kind === "reading" && (
          <div role="status" className="space-y-1 p-6 text-sm text-white/80">
            <p>문서를 읽고 프로젝트 초안을 만드는 중입니다… {elapsed}초</p>
            <p className="text-xs text-white/55">AI가 단계와 업무를 고르는 데 2분까지 걸릴 수 있습니다. 만들기 전까지는 아무것도 저장하지 않습니다.</p>
          </div>
        )}
        {phase.kind === "failed" && (
          <p role="alert" className="break-keep p-6 text-sm text-red-300 light:text-red-700">
            {phase.error}
          </p>
        )}
        {draft && (
          <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-4">
            <label className="block text-xs text-white/65">
              프로젝트 이름
              <input className={cn(field, "mt-1 text-base font-semibold")} value={draft.name} onChange={(e) => update((d) => edit.name(d, e.target.value))} />
            </label>
            <fieldset className="rounded-md border border-white/[0.12] p-2.5">
              <legend className="px-1 text-xs text-white/65">프로젝트 기간 (업무 날짜는 이 안에서만 정할 수 있습니다)</legend>
              <div className="flex flex-wrap items-center gap-2">
                <input aria-label="시작일" type="date" required className={cn(field, "w-40", !draft.start && "border-red-400/70")} value={draft.start ?? ""} max={draft.end ?? undefined} onChange={(e) => update((d) => edit.period(d, { start: e.target.value || null }))} />
                <span aria-hidden className="text-white/50">~</span>
                <input aria-label="종료일" type="date" required className={cn(field, "w-40", !draft.end && "border-red-400/70")} value={draft.end ?? ""} min={draft.start ?? undefined} onChange={(e) => update((d) => edit.period(d, { end: e.target.value || null }))} />
              </div>
              {draft.periodFromTasks && <p className="mt-1.5 text-xs text-white/55">문서에서 기간을 읽지 못한 쪽은 업무 날짜의 가장 이른 날·늦은 날로 채웠습니다. 맞는지 확인하세요.</p>}
            </fieldset>
            <p className="text-xs text-white/55">AI가 제안한 초안입니다. 고친 뒤 ‘프로젝트 만들기’를 눌러야 저장됩니다. 업무는 할 일 목록·캘린더에 마감일로 보입니다.</p>
            {startedDone && <p className="text-xs text-white/55">마감이 지난 업무는 완료로 표시해 두었습니다. 아니면 체크를 풀어 주세요.</p>}
            <ol className="space-y-2.5">
              {draft.stages.map((s, si) => (
                <li key={s.key} data-draft-stage className="rounded-md border border-white/[0.12] bg-surface p-2.5">
                  <div className="flex items-center gap-1">
                    <span className="w-5 shrink-0 text-center text-xs text-white/50">{si + 1}</span>
                    <input aria-label={`${si + 1}단계 이름`} className={cn(field, "font-semibold")} value={s.name} placeholder="단계 이름" onChange={(e) => update((d) => edit.renameStage(d, si, e.target.value))} />
                    <button type="button" className={iconBtn} aria-label="단계 위로" disabled={si === 0} onClick={() => update((d) => edit.moveStage(d, si, -1))}>
                      <ArrowUp size={15} />
                    </button>
                    <button type="button" className={iconBtn} aria-label="단계 아래로" disabled={si === draft.stages.length - 1} onClick={() => update((d) => edit.moveStage(d, si, 1))}>
                      <ArrowDown size={15} />
                    </button>
                    <button type="button" className={iconBtn} aria-label="단계 삭제" title={s.tasks.length ? `단계와 업무 ${s.tasks.length}개를 초안에서 뺍니다` : "단계를 초안에서 뺍니다"} onClick={() => update((d) => edit.removeStage(d, si))}>
                      <Trash2 size={15} />
                    </button>
                  </div>
                  <ul className="mt-1.5 space-y-1 pl-6">
                    {s.tasks.map((t, ti) => {
                      const bad = dateProblem(draft, t);
                      return (
                        <li key={t.key} data-draft-task data-done={t.done || undefined} data-date-problem={bad ?? undefined} className={cn("flex flex-wrap items-center gap-1 rounded-sm sm:flex-nowrap", t.done && "opacity-60", bad && "bg-red-500/[0.08] ring-1 ring-red-400/50")}>
                          <CompletionCheckbox size={16} status={completionStatus(t)} aria-label={`${t.title.trim() || "업무"} ${t.done ? "완료 해제" : "완료"}`} checked={t.done} onChange={(e) => update((d) => edit.task(d, si, ti, { done: e.target.checked }))} />
                          <input aria-label="업무 내용" className={cn(field, "min-w-0 flex-1 basis-48", t.done && "line-through")} value={t.title} placeholder="업무 내용" title={t.detail ?? undefined} onChange={(e) => update((d) => edit.task(d, si, ti, { title: e.target.value }))} />
                          <input aria-label="마감일" type="date" required min={draft.start ?? undefined} max={draft.end ?? undefined} aria-invalid={!!bad} title={bad === "missing" ? "날짜를 정하세요" : bad === "outside" ? "프로젝트 기간 밖입니다" : undefined} className={cn(field, "w-36 shrink-0", bad && "border-red-400/70")} value={t.due ?? ""} onChange={(e) => update((d) => edit.task(d, si, ti, { due: e.target.value || null }))} />
                          {draft.stages.length > 1 && (
                            <select aria-label="단계 옮기기" className={cn(field, "w-28 shrink-0")} value={si} onChange={(e) => update((d) => edit.moveTask(d, si, ti, Number(e.target.value)))}>
                              {draft.stages.map((o, oi) => (
                                <option key={o.key} value={oi}>
                                  {oi === si ? "단계 이동…" : `→ ${o.name || `${oi + 1}단계`}`}
                                </option>
                              ))}
                            </select>
                          )}
                          <button type="button" className={iconBtn} aria-label="업무 삭제" onClick={() => update((d) => edit.removeTask(d, si, ti))}>
                            <Trash2 size={14} />
                          </button>
                        </li>
                      );
                    })}
                    <li>
                      <button type="button" className="inline-flex items-center gap-1 rounded-sm px-1.5 py-1 text-xs text-white/60 hover:bg-white/[0.06] hover:text-white" onClick={() => update((d) => edit.addTask(d, si))}>
                        <Plus size={13} aria-hidden /> 업무 추가
                      </button>
                    </li>
                  </ul>
                </li>
              ))}
            </ol>
            <button type="button" className="inline-flex items-center gap-1 rounded-sm border border-dashed border-white/25 px-2.5 py-1 text-sm text-white/75 hover:bg-white/[0.06]" onClick={() => update(edit.addStage)}>
              <Plus size={14} aria-hidden /> 단계 추가
            </button>
          </div>
        )}

        <div className="flex items-center justify-end gap-2 border-t border-white/[0.06] p-3">
          {(error || blocked) && (
            <p role={error ? "alert" : undefined} className={cn("mr-auto break-keep text-xs", error ? "text-red-300 light:text-red-700" : "text-white/60")}>
              {error || blocked}
            </p>
          )}
          <button type="button" className="rounded-sm border border-white/[0.12] px-3 py-1.5 text-sm hover:bg-white/10 disabled:opacity-40" onClick={close} disabled={saving}>
            취소
          </button>
          {draft && (
            <button type="button" className="press-squash rounded-sm bg-orange-500 px-3 py-1.5 text-sm font-medium text-[#fff] hover:bg-orange-600 disabled:opacity-50" disabled={!!blocked || saving} onClick={() => create(draft)}>
              {saving ? "만드는 중…" : `프로젝트 만들기 · 업무 ${taskCount(draft)}개`}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
