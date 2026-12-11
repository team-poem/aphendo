import { useEffect, useRef, useState } from "react";
import { Check, ChevronRight, LoaderCircle, Maximize2, Minus, Plus, RotateCcw, X } from "lucide-react";
import { API, imageUrl, type Capture, type CaptureRegistrationResult, type CaptureReview as CaptureReviewData, type CaptureReviewItem } from "./api";
import { cn } from "@/lib/utils";
import { useLayer } from "./layer";
import { registrationItems, registrationProblem, reviewForm, sameReviewItems, wireItem } from "./capture-review-state";
import { dueWithTime } from "./due-time";
import { DueTimeRow } from "./todo-detail";

const input = "mt-1 w-full rounded-md border border-white/[0.14] bg-white/[0.03] px-2.5 py-2 text-sm text-white outline-none focus:border-orange-500 focus:ring-1 focus:ring-orange-500/30 disabled:opacity-60";
const button = "rounded-md border border-white/[0.14] px-3 py-2 text-sm text-white/80 hover:bg-white/[0.07] disabled:cursor-not-allowed disabled:opacity-40";
type TextField = "title" | "sender" | "contact" | "method" | "detail";
const labels: { key: TextField; label: string; rows: number }[] = [
  { key: "title", label: "제출내용 (업무내용)", rows: 2 },
  { key: "sender", label: "발신자 (업무지시자)", rows: 1 },
  { key: "contact", label: "담당자 (문의처)", rows: 1 },
  { key: "method", label: "제출방법 (보고방법)", rows: 2 },
];

async function responseError(response: Response): Promise<string> {
  const raw = await response.text();
  try {
    const body = JSON.parse(raw);
    if (typeof body.error === "string") return body.error;
  } catch { /* The API also returns plain-text validation errors. */ }
  return raw || `요청을 처리하지 못했습니다. (${response.status})`;
}

/** A capture stays a draft until the user explicitly registers the selected, edited items. */
export function CaptureReview({ capture, review, onClose, onChanged, onRegistered, onOpenImage }: {
  capture: Capture;
  review: CaptureReviewData | null;
  onClose: () => void;
  onChanged: () => void;
  onRegistered: (result: CaptureRegistrationResult) => void;
  onOpenImage?: (id: string) => void;
}) {
  const [items, setItems] = useState(() => reviewForm(review?.items ?? []));
  const [baseline, setBaseline] = useState(() => JSON.stringify(reviewForm(review?.items ?? [])));
  const revision = useRef(review?.revision ?? "");
  const [activeId, setActiveId] = useState(review?.items[0]?.id ?? "");
  const [busy, setBusy] = useState<"saving" | "registering" | "retrying" | "discarding" | null>(null);
  const sending = useRef(false);
  const pendingSave = useRef<CaptureReviewData | null>(null);
  const pendingApproval = useRef<CaptureReviewData | null>(null);
  const [approvalUncertain, setApprovalUncertain] = useState(false);
  const [error, setError] = useState("");
  const [askingClose, setAskingClose] = useState(false);
  const [askingDiscard, setAskingDiscard] = useState(false);
  const [zoom, setZoom] = useState(1);
  const [imageFailed, setImageFailed] = useState(false);
  const [imageAttempt, setImageAttempt] = useState(0);
  const ref = useRef<HTMLDivElement>(null);
  const dirty = JSON.stringify(items) !== baseline;
  const dirtyRef = useRef(dirty);
  dirtyRef.current = dirty;

  // Polling can deliver the initial extraction or a saved review. Never replace edits with a refresh.
  useEffect(() => {
    if (!review || review.revision === revision.current || sending.current || pendingApproval.current) return;
    const next = reviewForm(review.items);
    if (pendingSave.current && sameReviewItems(review.items, pendingSave.current.items)) {
      // The PATCH response was lost, but polling confirms that exact save. Keep edits made since it.
      revision.current = review.revision;
      pendingSave.current = null;
      setBaseline(JSON.stringify(next));
      return;
    }
    if (dirtyRef.current) return;
    revision.current = review.revision;
    setItems(next);
    setBaseline(JSON.stringify(next));
    setActiveId((id) => next.some((item) => item.id === id) ? id : next[0]?.id ?? "");
  }, [review]);

  const requestClose = () => {
    if (sending.current) return;
    if (dirty || pendingSave.current || pendingApproval.current) { setAskingDiscard(false); setAskingClose(true); }
    else onClose();
  };
  useLayer(requestClose, ref);

  const active = items.find((item) => item.id === activeId) ?? items[0];
  const selected = items.filter((item) => item.selected).length;
  const working = capture.status.kind === "queued" || capture.status.kind === "running";
  const locked = !!busy || approvalUncertain;
  const update = (id: string, patch: Partial<CaptureReviewItem>) => {
    if (sending.current || pendingApproval.current) return;
    setItems((old) => old.map((item) => item.id === id ? { ...item, ...patch } : item));
    setError("");
  };

  async function perform(kind: "saving" | "registering" | "retrying" | "discarding", action: () => Promise<void>) {
    // React state updates are not synchronous; the ref also blocks same-tick double clicks.
    if (sending.current) return;
    sending.current = true;
    setBusy(kind);
    setError("");
    try { await action(); }
    catch (e) { setError(e instanceof Error ? e.message : "로컬 서버에 연결할 수 없습니다. 입력한 내용은 유지됩니다."); }
    finally { sending.current = false; setBusy(null); }
  }

  async function persistDraft(attempt: CaptureReviewData) {
    pendingSave.current = attempt;
    const response = await fetch(`${API}/api/captures/${capture.id}/review`, {
      method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(attempt),
    });
    if (!response.ok) {
      pendingSave.current = null;
      throw new Error(await responseError(response));
    }
    const saved: CaptureReviewData = await response.json();
    revision.current = saved.revision;
    pendingSave.current = null;
    setBaseline(JSON.stringify(reviewForm(saved.items)));
  }

  async function saveForLater() {
    if (pendingApproval.current) return;
    if (!dirty && !pendingSave.current) { if (!sending.current) onClose(); return; }
    await perform("saving", async () => {
      // Resolve an earlier lost response first, even when the user has edited the form again.
      if (pendingSave.current) await persistDraft(pendingSave.current);
      await persistDraft({ revision: revision.current, items: items.map(wireItem) });
      onChanged();
      onClose();
    });
  }

  async function register() {
    const problem = pendingApproval.current ? null : registrationProblem(items);
    if (problem) {
      setError(problem);
      const blank = items.find((item) => item.selected && !item.title.trim());
      if (blank) setActiveId(blank.id);
      return;
    }
    await perform("registering", async () => {
      if (pendingSave.current) await persistDraft(pendingSave.current);
      // A network failure cannot tell us whether the server committed. Retain this exact request.
      const attempt = pendingApproval.current ?? { revision: revision.current, items: registrationItems(items) };
      pendingApproval.current = attempt;
      let result: CaptureRegistrationResult;
      try {
        const response = await fetch(`${API}/api/captures/${capture.id}/review`, {
          method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(attempt),
        });
        if (!response.ok) {
          pendingApproval.current = null;
          setApprovalUncertain(false);
          throw new Error(await responseError(response));
        }
        result = await response.json();
      } catch (error) {
        if (pendingApproval.current) setApprovalUncertain(true);
        throw error;
      }
      pendingApproval.current = null;
      setApprovalUncertain(false);
      onRegistered(result);
      onChanged();
      onClose();
    });
  }

  async function discard() {
    if (pendingApproval.current) return;
    await perform("discarding", async () => {
      if (pendingSave.current) await persistDraft(pendingSave.current);
      const response = await fetch(`${API}/api/captures/${capture.id}/review`, {
        method: "DELETE", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ revision: revision.current }),
      });
      if (!response.ok) throw new Error(await responseError(response));
      onChanged();
      onClose();
    });
  }

  async function retry() {
    await perform("retrying", async () => {
      const response = await fetch(`${API}/api/captures/${capture.id}/retry`, { method: "POST" });
      if (!response.ok) throw new Error(await responseError(response));
      onChanged();
    });
  }

  const field = ({ key, label, rows }: { key: TextField; label: string; rows: number }) => active && (
    <label key={key} className="block min-w-0 text-xs text-white/65">
      <span className="flex flex-wrap items-center gap-2">
        {label}
        {key === "title" && !active.title.trim() && <span className="text-orange-300 light:text-orange-700">확인 필요</span>}
      </span>
      <textarea rows={rows} className={cn(input, "resize-y")} value={active[key] ?? ""} disabled={locked}
        onChange={(event) => update(active.id, { [key]: event.target.value })} />
    </label>
  );

  return (
    <div className="absolute inset-0 z-40 flex items-start justify-center bg-black/60 p-2 sm:p-4" onClick={requestClose}>
      <div ref={ref} tabIndex={-1} role="dialog" aria-modal="true" aria-labelledby="capture-review-heading"
        className="flex max-h-full w-full max-w-6xl flex-col overflow-hidden rounded-xl border border-white/[0.12] bg-popup shadow-2xl outline-none"
        onClick={(event) => event.stopPropagation()}>
        <header className="flex shrink-0 items-start gap-3 border-b border-white/[0.08] px-4 py-3">
          <div className="min-w-0 flex-1">
            <h2 id="capture-review-heading" className="text-base font-semibold">캡처 내용 확인</h2>
            <p className="mt-1 text-xs leading-relaxed text-white/60">원본과 AI가 읽은 내용을 비교해 주세요. 선택한 업무는 확인 후 등록할 때 할일에 추가됩니다.</p>
          </div>
          <button type="button" disabled={!!busy} className="rounded-md p-1.5 text-white/60 hover:bg-white/10 disabled:opacity-40"
            aria-label="캡처 확인 닫기" title="닫기 (Esc)" onClick={requestClose}><X size={18} /></button>
        </header>

        {askingClose && <div role="alertdialog" aria-label="캡처 수정 내용 보관" className="shrink-0 border-b border-orange-500/30 bg-orange-500/10 px-4 py-3">
          <p className="text-sm">{approvalUncertain ? "등록 결과가 아직 확인되지 않았습니다. 요청이 이미 처리됐을 수 있습니다. 결과를 다시 확인하거나 닫은 뒤 할일 목록에서 확인해 주세요." : "수정한 내용이 있습니다. 임시 보관하면 나중에 이어서 확인할 수 있습니다."}</p>
          <div className="mt-2 flex flex-wrap gap-2">
            <button type="button" disabled={!!busy} className={button} onClick={() => setAskingClose(false)}>계속 확인</button>
            <button type="button" disabled={!!busy} className={cn(button, "border-orange-500/50")} onClick={approvalUncertain ? register : saveForLater}>{approvalUncertain ? "등록 결과 다시 확인" : "수정 내용 보관하고 닫기"}</button>
            <button type="button" disabled={!!busy} className="rounded-md px-3 py-2 text-xs text-white/55 hover:bg-white/10 disabled:opacity-40" onClick={onClose}>{approvalUncertain ? "닫고 목록에서 확인" : "수정 내용 버리고 닫기"}</button>
          </div>
        </div>}

        {askingDiscard && <div role="alertdialog" aria-label="추출 분석안 버리기 확인" className="shrink-0 border-b border-orange-500/30 bg-orange-500/10 px-4 py-3">
          <p className="text-sm">이 캡처에서 추출한 업무 {items.length}건을 모두 버릴까요? 할일은 추가되지 않으며 원본 캡처는 남습니다.</p>
          <div className="mt-2 flex flex-wrap gap-2">
            <button type="button" disabled={locked} className={button} onClick={() => setAskingDiscard(false)}>계속 확인</button>
            <button type="button" disabled={locked} className={cn(button, "border-orange-500/50")} onClick={discard}>{busy === "discarding" ? "버리는 중…" : "분석안 버리기"}</button>
          </div>
        </div>}

        <div className="min-h-0 flex-1 overflow-y-auto md:flex md:overflow-hidden">
          <section aria-label="원본 캡처" className="flex min-h-0 flex-col border-b border-white/[0.08] bg-white/[0.02] md:w-[48%] md:shrink-0 md:border-b-0 md:border-r">
            <div className="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-white/[0.06] px-3 py-2">
              <h3 className="mr-auto text-xs font-medium text-white/65">원본 캡처</h3>
              <button type="button" className="rounded p-1.5 hover:bg-white/10 disabled:opacity-30" disabled={zoom <= .5} title="축소" aria-label="원본 축소" onClick={() => setZoom((value) => Math.max(.5, value - .25))}><Minus size={14} /></button>
              <button type="button" className="rounded px-2 py-1 text-xs text-white/65 hover:bg-white/10" title="화면 너비에 맞추기" onClick={() => setZoom(1)}>{Math.round(zoom * 100)}%</button>
              <button type="button" className="rounded p-1.5 hover:bg-white/10 disabled:opacity-30" disabled={zoom >= 3} title="확대" aria-label="원본 확대" onClick={() => setZoom((value) => Math.min(3, value + .25))}><Plus size={14} /></button>
              {onOpenImage && <button type="button" className="inline-flex items-center gap-1 rounded px-2 py-1 text-xs text-white/65 hover:bg-white/10" onClick={() => onOpenImage(capture.id)}><Maximize2 size={13} />크게 보기</button>}
            </div>
            <div className="max-h-[34vh] min-h-32 flex-1 overflow-auto p-3 md:max-h-none" tabIndex={0} aria-label="확대된 원본 스크롤 영역">
              {imageFailed ? <div className="flex min-h-40 flex-col items-center justify-center gap-3 text-center text-sm text-white/60">
                <p>원본 이미지를 불러오지 못했습니다.</p>
                <button type="button" className={button} onClick={() => { setImageFailed(false); setImageAttempt((value) => value + 1); }}>이미지 다시 불러오기</button>
              </div> : <img src={`${imageUrl(capture.id)}&attempt=${imageAttempt}`} alt="AI가 읽은 내용을 확인할 원본 캡처" draggable={false}
                style={{ width: `${zoom * 100}%`, maxWidth: "none" }} onError={() => setImageFailed(true)} />}
            </div>
          </section>

          <section aria-label="AI 추출 내용 수정" className="min-w-0 flex-1 md:overflow-y-auto">
            <div className="space-y-4 p-4">
              <div className="rounded-md border border-orange-500/20 bg-orange-500/[0.08] px-3 py-2.5 text-xs leading-relaxed text-white/75">
                <span className="font-medium">AI 추출 · 확인 필요</span>
                <p className="mt-1">아래 항목은 모두 수정할 수 있습니다. AI가 잘못 읽거나 놓친 내용이 없는지 확인해 주세요.</p>
              </div>

              {working && <div role="status" className="flex items-center gap-2 py-5 text-sm text-white/65"><LoaderCircle size={18} className="animate-spin motion-reduce:animate-none" />{capture.status.kind === "queued" ? "AI 분석을 기다리고 있습니다…" : "캡처에서 업무를 읽고 있습니다…"}</div>}
              {capture.status.kind === "failed" && <div role="alert" className="space-y-3 rounded-md border border-red-500/25 bg-red-500/[0.06] p-3">
                <p className="text-sm text-red-300 light:text-red-700">캡처를 읽지 못했습니다.</p>
                <p className="break-words text-xs text-white/65">{capture.status.error}</p>
                <button type="button" disabled={!!busy} className={cn(button, "inline-flex items-center gap-1.5")} onClick={retry}><RotateCcw size={14} />{busy === "retrying" ? "다시 요청하는 중…" : "AI 분석 다시 시도"}</button>
              </div>}

              {items.length > 0 && <>
                <div>
                  <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-xs">
                    <h3 className="font-medium text-white/75">추출한 업무 {items.length}건 · {selected}건 선택</h3>
                    <button type="button" disabled={locked} className="text-white/55 underline-offset-4 hover:underline disabled:opacity-40"
                      onClick={() => setItems((old) => old.map((item) => ({ ...item, selected: selected !== items.length })))}>{selected === items.length ? "전체 선택 해제" : "전체 선택"}</button>
                  </div>
                  <div className="max-h-44 space-y-1.5 overflow-y-auto" aria-label="등록할 업무 선택">
                    {items.map((item, index) => <div key={item.id} className={cn("flex items-stretch gap-1 rounded-md border", active?.id === item.id ? "border-orange-500/60 bg-orange-500/10" : "border-white/[0.1] bg-white/[0.02]")}>
                      <label className="flex shrink-0 cursor-pointer items-center px-3" title="이 업무 등록 선택">
                        <input type="checkbox" checked={item.selected} disabled={locked} className="h-4 w-4 accent-orange-500" aria-label={`업무 ${index + 1} 등록 선택`} onChange={(event) => update(item.id, { selected: event.target.checked })} />
                      </label>
                      <button type="button" aria-pressed={active?.id === item.id} className="flex min-w-0 flex-1 items-center gap-2 py-2 pr-3 text-left" onClick={() => setActiveId(item.id)}>
                        <span className="min-w-0 flex-1"><span className="block truncate text-sm">{item.title || `업무 ${index + 1} · 내용 확인 필요`}</span>
                          <span className={cn("mt-0.5 block text-[11px]", item.due ? "text-white/45" : "text-orange-300 light:text-orange-700")}>{item.due ? `마감 ${dueWithTime(item.due, wireItem(item).due_time)}` : "마감일 확인 필요"}</span></span><ChevronRight size={14} className="shrink-0 text-white/35" />
                      </button>
                    </div>)}
                  </div>
                </div>

                {active && <div className="space-y-3 border-t border-white/[0.08] pt-4">
                  <div className="flex flex-wrap items-center gap-2 text-xs text-white/55"><span>업무 {items.findIndex((item) => item.id === active.id) + 1} 수정</span>{!active.selected && <span className="rounded bg-white/[0.06] px-2 py-0.5">등록 선택 안 됨</span>}</div>
                  {field(labels[0])}
                  <div className="grid gap-3 xl:grid-cols-2">{labels.slice(1, 3).map(field)}</div>
                  {field(labels[3])}
                  <label className="block text-xs text-white/65">
                    <span className="flex flex-wrap items-center gap-2">제출기한 (마감일자){!active.due && <span className="text-orange-300 light:text-orange-700">확인 필요</span>}</span>
                    <div className="flex gap-2"><input type="date" className={input} disabled={locked} value={active.due ?? ""} onChange={(event) => update(active.id, { due: event.target.value || null })} />
                      {active.due && <button type="button" disabled={locked} className={cn(button, "mt-1 shrink-0 text-xs")} onClick={() => update(active.id, { due: null })}>마감 없음</button>}</div>
                    {!active.due && <span className="mt-1.5 block text-[11px] leading-relaxed text-white/50">원본에서 기한을 확인해 주세요. 비워 두면 마감 없이 등록됩니다.</span>}
                  </label>
                  <DueTimeRow inputClass={input} disabled={locked || !active.due} include={active.with_time ?? true} time={active.due_time ?? ""}
                    onChange={(include, time) => update(active.id, { with_time: include, due_time: time || null })} />
                  {field({ key: "detail", label: "비고", rows: 3 })}
                  <div className="grid gap-3 sm:grid-cols-2">
                    <label className="block text-xs text-white/65">반복<select className={input} disabled={locked} value={active.repeat ?? ""} onChange={(event) => update(active.id, { repeat: (event.target.value || null) as CaptureReviewItem["repeat"] })}>
                      <option value="">반복 안 함</option><option value="weekly">매주</option><option value="monthly">매월</option>
                    </select></label>
                    <div className="text-xs text-white/65"><span>중요도</span><div className="mt-1 flex min-h-9 items-center gap-1">
                      {[1, 2, 3].map((value) => <button key={value} type="button" disabled={locked} aria-label={`중요도 ${value}`} aria-pressed={active.priority === value}
                        className={cn("rounded px-1.5 text-xl leading-none disabled:opacity-40", value <= active.priority ? "text-amber-400 light:text-amber-600" : "text-white/25 hover:text-amber-300")}
                        onClick={() => update(active.id, { priority: active.priority === value ? 0 : value })}>★</button>)}
                      <span className="ml-1 text-[11px] text-white/45">{active.priority ? `${active.priority}단계` : "없음"}</span>
                    </div></div>
                  </div>
                </div>}
              </>}

              {!working && capture.status.kind !== "failed" && items.length === 0 && <div className="py-6 text-sm leading-relaxed text-white/60">등록할 업무를 찾지 못했습니다. 원본 내용을 확인해 주세요.</div>}
            </div>
          </section>
        </div>

        <footer className="shrink-0 border-t border-white/[0.08] px-4 py-3">
          {error && <p role="alert" className="mb-3 break-words text-sm text-red-300 light:text-red-700">{error}<span className="mt-1 block text-xs text-white/60">{approvalUncertain ? "등록 결과를 다시 확인할 때까지 입력을 잠시 보관합니다. 같은 요청으로 결과를 확인하므로 업무가 중복 등록되지 않습니다." : "입력한 내용은 유지됩니다. 연결 상태를 확인한 뒤 다시 시도해 주세요."}</span></p>}
          <div className="flex flex-wrap items-center gap-2">
            <p className="mr-auto text-xs leading-relaxed text-white/50">{items.length ? `${selected}건 선택 · 선택하지 않은 업무는 등록하지 않습니다.` : "아직 할일에 등록되지 않았습니다."}</p>
            {capture.status.kind === "awaiting_review" && <button type="button" disabled={locked} className="rounded-md px-2 py-2 text-xs text-white/50 hover:bg-white/10 disabled:opacity-40" onClick={() => { setAskingClose(false); setAskingDiscard(true); }}>이 분석안 버리기</button>}
            <button type="button" disabled={locked} className={button} onClick={saveForLater}>{busy === "saving" ? "보관 중…" : "나중에 확인"}</button>
            <button type="button" disabled={!!busy || !selected || !revision.current || working || capture.status.kind === "failed"}
              className="inline-flex items-center justify-center gap-1.5 rounded-md bg-orange-500 px-4 py-2 text-sm font-medium text-[#fff] hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-40" onClick={register}>
              {busy === "registering" ? <LoaderCircle size={15} className="animate-spin motion-reduce:animate-none" /> : <Check size={15} />}{busy === "registering" ? "등록 중…" : approvalUncertain ? "등록 결과 다시 확인" : "확인 후 등록"}
            </button>
          </div>
        </footer>
      </div>
    </div>
  );
}
