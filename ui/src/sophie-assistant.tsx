import { useEffect, useRef, useState, type ReactNode } from "react";
import { ArrowUp, Check, ChevronRight, Copy, LoaderCircle, Maximize2, RotateCcw, X } from "lucide-react";
import { API } from "./api";
import { useLayer } from "./layer";
import { blob } from "./pet-art";
import { usePet } from "./use-pet";
import type { Todo } from "./todo-detail";
import { conversationHistory, localToday, readSophieReply, type ConversationTurn, type SophieSuggestion } from "./sophie-state";
import "./sophie.css";

export type { SophieSuggestion } from "./sophie-state";
export type Suggestion = SophieSuggestion;
type Props = {
  open?: boolean;
  onClose: () => void;
  onOpenTodo: (id: string) => void | Promise<void>;
  onReviewSuggestion: (draft: SophieSuggestion) => void | Promise<void>;
  onExpand?: () => void;
  onDrag?: () => void;
};

function ActiveLayer({ onClose, children }: { onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayer(onClose, ref);
  return <div className="sophie-layout" ref={ref}>{children}</div>;
}

export function SophieAssistant({ open = true, onClose, onOpenTodo, onReviewSuggestion, onExpand, onDrag }: Props) {
  const { looks } = usePet();
  const [turns, setTurns] = useState<ConversationTurn[]>([]);
  const [draft, setDraft] = useState("");
  const [useAi, setUseAi] = useState(false);
  const [context, setContext] = useState<string[]>([]);
  const [todos, setTodos] = useState<Todo[]>([]);
  const [sourceError, setSourceError] = useState("");
  const [actionError, setActionError] = useState("");
  const [actionPending, setActionPending] = useState(false);
  const [copied, setCopied] = useState<number | null>(null);
  const nextId = useRef(0);
  const active = useRef<AbortController | null>(null);
  const generation = useRef(0);
  const sourceRequest = useRef(0);
  const actionBusy = useRef(false);
  const log = useRef<HTMLDivElement>(null);
  const composer = useRef<HTMLTextAreaElement>(null);
  const sending = turns.some((turn) => turn.status === "pending");

  async function refreshSources(signal?: AbortSignal) {
    const request = ++sourceRequest.current;
    try {
      const response = await fetch(`${API}/api/state`, { signal });
      if (!response.ok) throw new Error();
      const body = await response.json() as { todos: Todo[] };
      if (!Array.isArray(body.todos)) throw new Error();
      if (!signal?.aborted && request === sourceRequest.current) { setTodos(body.todos); setSourceError(""); }
    } catch {
      if (!signal?.aborted && request === sourceRequest.current) setSourceError("업무의 최신 상태를 불러오지 못했습니다. 다시 확인해주세요.");
    }
  }

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    void refreshSources(controller.signal);
    const focused = () => void refreshSources(controller.signal);
    window.addEventListener("focus", focused);
    return () => { controller.abort(); window.removeEventListener("focus", focused); };
  }, [open]);
  useEffect(() => () => active.current?.abort(), []);
  useEffect(() => { if (open) log.current?.scrollTo({ top: log.current.scrollHeight }); }, [turns, open]);

  async function send() {
    const message = draft.trim();
    if (!message || active.current) return;
    const id = nextId.current++;
    const run = generation.current;
    const controller = new AbortController();
    active.current = controller;
    const history = conversationHistory(turns);
    setTurns((current) => [...current, { id, message, status: "pending" }].slice(-50) as ConversationTurn[]);
    setDraft("");
    setActionError("");
    const timeout = window.setTimeout(() => controller.abort(), 120000);
    try {
      const response = await fetch(`${API}/api/assistant/sophie`, {
        method: "POST", headers: { "Content-Type": "application/json" }, signal: controller.signal,
        body: JSON.stringify({ message, history, todo_ids: context, use_ai: useAi, today: localToday() }),
      });
      if (!response.ok) throw new Error(response.status === 400 ? "입력 내용을 확인하고 다시 보내주세요." : "답변을 불러오지 못했습니다. 잠시 후 다시 시도해주세요.");
      const body = readSophieReply(await response.json());
      if (run !== generation.current) return;
      setTurns((current) => current.map((turn) => turn.id === id ? { ...turn, status: "ok", response: body } : turn));
      setContext(body.todo_ids);
      void refreshSources();
    } catch (e) {
      if (run !== generation.current) return;
      setTurns((current) => current.map((turn) => turn.id === id ? { ...turn, status: "error", error: controller.signal.aborted ? "응답 시간이 길어졌습니다. 다시 시도해주세요." : e instanceof Error ? e.message : "로컬 서버에 연결할 수 없습니다." } : turn));
    } finally {
      window.clearTimeout(timeout);
      if (active.current === controller) active.current = null;
    }
  }

  function clear() {
    generation.current++;
    active.current?.abort();
    active.current = null;
    setTurns([]); setContext([]); setDraft(""); setCopied(null); setActionError("");
    composer.current?.focus();
  }

  async function act(action: () => void | Promise<void>) {
    if (actionBusy.current) return;
    actionBusy.current = true; setActionPending(true); setActionError("");
    try { await action(); } catch (e) { setActionError(e instanceof Error ? e.message : "화면을 열지 못했습니다. 다시 시도해주세요."); }
    finally { actionBusy.current = false; setActionPending(false); }
  }

  async function copy(turn: ConversationTurn) {
    try { await navigator.clipboard.writeText(turn.response?.reply ?? ""); setCopied(turn.id); }
    catch { setActionError("복사하지 못했습니다. 답변을 선택해 직접 복사해주세요."); }
  }

  const byId = new Map(todos.map((todo) => [todo.id, todo]));
  return <section className="sophie-assistant" aria-label="모찌 대화형 비서" hidden={!open}>
    {open && <ActiveLayer onClose={onClose}>
      <header className="sophie-header">
        <div className="sophie-heading" onPointerDown={(event) => { if (event.button === 0 && onDrag) { event.preventDefault(); onDrag(); } }}>
          <span className="sophie-avatar" aria-hidden dangerouslySetInnerHTML={{ __html: blob("sophie", looks.sophie) }} />
          <div><h1>모찌</h1><p>내 업무를 함께 챙기는 비서</p></div>
        </div>
        <button type="button" className="sophie-icon" title="대화 지우고 새로 시작" aria-label="대화 지우고 새로 시작" onClick={clear}><RotateCcw size={16} /></button>
        {onExpand && <button type="button" className="sophie-icon" aria-label="대화창 크기 전환" onClick={onExpand}><Maximize2 size={16} /></button>}
        <button type="button" className="sophie-icon" title="닫기 (Esc)" aria-label="모찌 닫기" onClick={onClose}><X size={19} /></button>
      </header>

      <div className="sophie-scope">
        <label><input type="checkbox" checked={useAi} onChange={(event) => setUseAi(event.target.checked)} />AI 답변 사용</label>
        <p>{useAi ? "관련 업무·메모·프로젝트 기록과 최근 대화를 설정된 AI 서버로 보내 답변과 초안을 만듭니다." : "앱에 저장된 업무를 조회합니다. 추천·메일 초안은 AI 답변을 켜고 요청하세요."}</p>
        {context.length > 0 && <div className="sophie-context">현재 대화: 관련 업무 {context.length}개 <button type="button" onClick={() => setContext([])}>전체 업무에서 다시 찾기</button></div>}
      </div>

      <div ref={log} className="sophie-log" aria-live="polite" aria-busy={sending}>
        {!turns.length && <div className="sophie-welcome"><h2>어떤 일을 함께 살펴볼까요?</h2><p>찾은 업무를 열어 확인하고,<br />대화를 이어서 다음 할 일까지 정리해보세요.</p>
          <div className="sophie-examples">{["이번 주에 해야 할 일 알려줘", "브릿지교과목 어디까지 진행됐어?"].map((example) => <button key={example} type="button" onClick={() => { setDraft(example); composer.current?.focus(); }}>{example}<ChevronRight size={15} aria-hidden /></button>)}</div>
        </div>}
        {turns.map((turn) => <article key={turn.id} className="sophie-turn">
          <p className="sophie-user-message">{turn.message}</p>
          {turn.status === "pending" && <p className="sophie-thinking"><LoaderCircle size={15} className="sophie-spinner" aria-hidden />관련 업무를 살펴보고 있어요.</p>}
          {turn.status === "error" && <div className="sophie-error" role="alert"><p>{turn.error}</p><button type="button" onClick={() => { setDraft(turn.message); composer.current?.focus(); }}>질문 다시 입력</button></div>}
          {turn.status === "ok" && turn.response && <div className="sophie-answer">
            <div className="sophie-answer-label">모찌 <span>{turn.response.mode === "ai" ? "AI 답변" : "업무 조회"}</span><button type="button" className="sophie-icon" title="답변 복사" aria-label="답변 복사" onClick={() => void copy(turn)}>{copied === turn.id ? <Check size={14} /> : <Copy size={14} />}</button></div>
            <p className="sophie-reply">{turn.response.reply}</p>
            {turn.response.notice && <p className="sophie-notice">{turn.response.notice}</p>}
            {turn.response.todo_ids.length > 0 && <div className="sophie-sources"><h3>참고한 업무 · 현재 상태</h3>
              {turn.response.todo_ids.map((id) => {
                const todo = byId.get(id);
                return todo ? <button key={id} type="button" className="sophie-source" disabled={actionPending} onClick={() => void act(() => onOpenTodo(id))}><span><strong>{todo.title}</strong><small>{todo.done ? "완료" : todo.started_at ? "진행 중" : "미완료"}{todo.due ? ` · ${todo.due}` : " · 마감일 없음"}</small></span><ChevronRight size={16} aria-hidden /></button> : <p key={id} className="sophie-unavailable">삭제되었거나 현재 조회할 수 없는 업무입니다.</p>;
              })}
            </div>}
            {turn.response.suggestions.length > 0 && <div className="sophie-suggestions"><h3>추천 업무 <span>아직 등록되지 않았어요</span></h3>
              {turn.response.suggestions.map((suggestion, index) => <div key={index} className="sophie-suggestion"><strong>{suggestion.title}</strong>{suggestion.detail && <p>{suggestion.detail}</p>}{suggestion.due && <small>제안 마감일 {suggestion.due}</small>}<button type="button" disabled={actionPending} onClick={() => void act(() => onReviewSuggestion(suggestion))}>등록안 확인<ChevronRight size={14} aria-hidden /></button></div>)}
            </div>}
          </div>}
        </article>)}
      </div>

      {(sourceError || actionError) && <div className="sophie-footer-error" role="alert">{actionError || sourceError}{sourceError && !actionError && <button type="button" onClick={() => void refreshSources()}>업무 다시 확인</button>}</div>}
      <form className="sophie-compose" onSubmit={(event) => { event.preventDefault(); void send(); }}>
        <div className="sophie-compose-field"><textarea ref={composer} data-autofocus rows={2} maxLength={4000} aria-label="모찌에게 질문" placeholder="업무를 물어보거나, 이어서 질문하세요" value={draft} onChange={(event) => setDraft(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter" && (event.ctrlKey || event.metaKey) && !event.nativeEvent.isComposing) { event.preventDefault(); void send(); } }} /><button type="submit" aria-label="질문 보내기" disabled={sending || !draft.trim()}><ArrowUp size={19} /></button></div>
        <p>Ctrl+Enter로 보내기 · 업무는 등록안에서 저장해야 반영됩니다.</p>
      </form>
    </ActiveLayer>}
  </section>;
}
