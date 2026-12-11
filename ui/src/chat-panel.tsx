import { useEffect, useRef, useState } from "react";
import { MessageCircle, Send, X } from "lucide-react";
import { API } from "./api";
import { cn } from "@/lib/utils";
import { usePet } from "./use-pet";
import { useLayer } from "./layer";
import { isSendKey } from "./send-key";
import { blob } from "./pet-art";
import { CHARACTERS, CHARACTER_LABEL, type Character } from "./pet-settings";
import type { Todo } from "./todo-detail";

type Turn =
  | { id: number; character: Character; message: string; s: "pending" }
  | { id: number; character: Character; message: string; s: "error"; msg: string }
  | { id: number; character: Character; message: string; s: "ok"; reply: string; sent: unknown };

/** Mounted only while open so Esc closes it, and so focus moves in and back out. */
function Esc({ onClose, children }: { onClose: () => void; children: React.ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayer(onClose, ref);
  return (
    <div ref={ref} className="flex min-h-0 flex-1 flex-col">
      {children}
    </div>
  );
}

/** Talk to a character about the todos you pick. The server sees only those todos, and the reply is AI text, not a record.
 *  The component stays mounted while closed so a half-written message is still there on reopening. */
export function ChatPanel({ open, onClose, todos, selectedId }: { open: boolean; onClose: () => void; todos: Todo[]; selectedId?: string }) {
  const { looks } = usePet();
  const [character, setCharacter] = useState<Character>("norty");
  const [ids, setIds] = useState<string[]>([]);
  const [draft, setDraft] = useState("");
  const [turns, setTurns] = useState<Turn[]>([]);
  const sending = useRef(false);
  const nextId = useRef(0);
  const logEnd = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (open && selectedId) setIds((cur) => (cur.includes(selectedId) ? cur : [...cur, selectedId]));
  }, [open, selectedId]);
  useEffect(() => {
    logEnd.current?.scrollIntoView({ block: "end" });
  }, [turns]);

  const scope = ids.map((id) => todos.find((t) => t.id === id)).filter((t): t is Todo => !!t);
  const addable = todos.filter((t) => !t.done && !ids.includes(t.id));

  async function send() {
    const message = draft.trim();
    if (!message || sending.current) return;
    sending.current = true;
    const id = nextId.current++;
    const base = { id, character, message };
    setTurns((t) => [...t, { ...base, s: "pending" }]);
    setDraft("");
    const set = (turn: Turn) => setTurns((t) => t.map((x) => (x.id === id ? turn : x)));
    const r = await fetch(`${API}/api/assistant/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ character, message, todo_ids: scope.map((t) => t.id) }),
    }).catch(() => null);
    sending.current = false;
    if (!r?.ok) return set({ ...base, s: "error", msg: r ? await r.text() : "로컬 서버에 연결할 수 없습니다." });
    const body = (await r.json().catch(() => null)) as { reply?: string; sent?: unknown } | null;
    set({ ...base, s: "ok", reply: body?.reply ?? "", sent: body?.sent });
  }

  const field = "rounded-sm border border-white/[0.12] bg-white/[0.03] px-2 py-1.5 text-sm text-white outline-none focus:border-orange-500/60";
  return (
    <aside
      role="complementary"
      aria-label="캐릭터 대화"
      data-open={open}
      inert={!open}
      className="chat-panel side-panel absolute inset-y-0 right-0 z-[45] flex w-[min(400px,100%)] flex-col border-l border-white/[0.1] shadow-2xl"
    >
      {open && (
        <Esc onClose={onClose}>
          <header className="flex items-center gap-2 border-b border-white/[0.08] px-3 py-2.5">
            <MessageCircle size={16} aria-hidden />
            <h2 className="flex-1 text-sm font-semibold">캐릭터 대화</h2>
            <button type="button" className="rounded p-1 text-white/50 hover:bg-white/10 hover:text-white" title="닫기 (Esc)" aria-label="대화 닫기" onClick={onClose}>
              <X size={16} />
            </button>
          </header>

          <div className="space-y-2 border-b border-white/[0.08] px-3 py-2.5">
            <div role="radiogroup" aria-label="대화할 캐릭터" className="flex flex-wrap gap-1.5">
              {CHARACTERS.map((c) => (
                <button
                  key={c}
                  type="button"
                  role="radio"
                  aria-checked={character === c}
                  className={cn(
                    "press-squash inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs",
                    character === c ? "border-orange-500/60 bg-orange-500/15 text-orange-300 light:text-orange-700" : "border-white/[0.12] text-white/70 hover:bg-white/10",
                  )}
                  onClick={() => setCharacter(c)}
                >
                  <span className="inline-block size-4 [&>svg]:size-full" dangerouslySetInnerHTML={{ __html: blob(c, looks[c]) }} />
                  {CHARACTER_LABEL[c]}
                </button>
              ))}
            </div>
            <div className="text-xs text-white/50">
              보낼 할일 {scope.length}개 · 고른 할일의 제목·상세·이력만 서버로 보냅니다
              <ul className="mt-1 flex flex-wrap gap-1.5">
                {scope.map((t) => (
                  <li key={t.id} className="anim-pop inline-flex max-w-full items-center gap-1 rounded-full border border-white/[0.12] bg-white/[0.04] py-0.5 pl-2 pr-1 text-xs text-white/80">
                    <span className="truncate">{t.title}</span>
                    <button type="button" className="shrink-0 rounded-full p-0.5 hover:bg-white/10" aria-label={`${t.title} 빼기`} onClick={() => setIds(ids.filter((i) => i !== t.id))}>
                      <X size={11} />
                    </button>
                  </li>
                ))}
              </ul>
              {addable.length > 0 && (
                <select
                  className={cn(field, "mt-1.5 w-full text-xs")}
                  aria-label="대화에 할일 추가"
                  value=""
                  onChange={(e) => e.target.value && setIds([...ids, e.target.value])}
                >
                  <option value="">할일 추가…</option>
                  {addable.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.title}
                    </option>
                  ))}
                </select>
              )}
            </div>
          </div>

          <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-3 py-3" aria-live="polite">
            {turns.length === 0 && <p className="text-sm text-white/45">할일을 고르고 물어보세요. 아무것도 고르지 않으면 할일 없이 대화만 보냅니다. 대화로 할일이 바뀌지는 않습니다.</p>}
            {turns.map((t) => (
              <div key={t.id} className="anim-rise space-y-1.5">
                <p className="ml-6 whitespace-pre-wrap break-words rounded-lg bg-orange-500/15 px-2.5 py-1.5 text-sm">{t.message}</p>
                {t.s === "pending" && <p className="text-xs text-white/50">{CHARACTER_LABEL[t.character]}가 생각하는 중…</p>}
                {t.s === "error" && (
                  <p role="alert" className="break-words text-xs text-red-300 light:text-red-700">
                    {t.msg}
                  </p>
                )}
                {t.s === "ok" && (
                  <div className="mr-6 rounded-lg border border-white/[0.1] bg-white/[0.03] px-2.5 py-1.5">
                    <p className="mb-0.5 text-[11px] text-white/50">AI 답변 · {CHARACTER_LABEL[t.character]} · 사실과 다를 수 있어요</p>
                    <p className="whitespace-pre-wrap break-words text-sm">{t.reply || "(빈 답변)"}</p>
                    <details className="mt-1 text-xs text-white/50">
                      <summary className="cursor-pointer select-none">보낸 내용</summary>
                      <pre className="mt-1 max-h-48 overflow-auto whitespace-pre-wrap break-all rounded-sm bg-black/20 p-2 text-[11px] text-white/70">{JSON.stringify(t.sent, null, 2)}</pre>
                    </details>
                  </div>
                )}
              </div>
            ))}
            <div ref={logEnd} />
          </div>

          <form
            className="flex gap-2 border-t border-white/[0.08] p-3"
            onSubmit={(e) => {
              e.preventDefault();
              send();
            }}
          >
            <textarea
              rows={2}
              className={cn(field, "min-w-0 flex-1 resize-none")}
              aria-label="캐릭터에게 보낼 말"
              placeholder="메시지"
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => isSendKey(e) && (e.preventDefault(), send())}
            />
            <button type="submit" disabled={!draft.trim()} className="press-squash shrink-0 self-end rounded-sm bg-orange-500 p-2 text-[#fff] hover:bg-orange-600 disabled:opacity-40" title="보내기" aria-label="보내기">
              <Send size={15} />
            </button>
          </form>
        </Esc>
      )}
    </aside>
  );
}
