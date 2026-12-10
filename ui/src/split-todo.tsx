import { useRef, useState } from "react";
import { Scissors } from "lucide-react";
import { API } from "./api";
import { cn } from "@/lib/utils";
import type { Todo } from "./todo-detail";

type Step = { key: number; title: string; due: string; on: boolean };
type Split =
  | { s: "idle" }
  | { s: "loading" }
  | { s: "error"; msg: string }
  | { s: "review"; steps: Step[]; note?: string }
  | { s: "adopting"; steps: Step[] }
  | { s: "done"; added: number; held: number };

const NETWORK = "로컬 서버에 연결할 수 없습니다.";
const post = (url: string, body?: object) =>
  fetch(`${API}${url}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: body && JSON.stringify(body) }).catch(() => null);

/** 노티 proposes steps; nothing is saved until 채택. The backend's error text is shown as it came. */
export function SplitTodo({ todo, onChanged }: { todo: Todo; onChanged: () => void }) {
  const [st, setSt] = useState<Split>({ s: "idle" });
  const inFlight = useRef(false);
  const input = "min-w-0 rounded-sm border border-white/[0.12] bg-white/[0.03] px-2 py-1.5 text-sm text-white outline-none focus:border-orange-500/60";

  async function ask() {
    if (inFlight.current) return;
    inFlight.current = true;
    setSt({ s: "loading" });
    const r = await post(`/api/todos/${todo.id}/split`);
    inFlight.current = false;
    if (!r?.ok) return setSt({ s: "error", msg: r ? await r.text() : NETWORK });
    const body = (await r.json().catch(() => null)) as { steps?: { title: string; due: string | null }[] } | null;
    const steps = (body?.steps ?? []).map((x, key) => ({ key, title: x.title, due: x.due ?? "", on: true }));
    setSt(steps.length ? { s: "review", steps } : { s: "error", msg: "나눌 단계를 찾지 못했습니다." });
  }

  /** Steps are added one by one. A failure stops there and keeps the rest, so retrying never duplicates. */
  async function adopt(steps: Step[]) {
    if (inFlight.current) return;
    const chosen = steps.filter((x) => x.on && x.title.trim());
    if (!chosen.length) return;
    inFlight.current = true;
    setSt({ s: "adopting", steps });
    let added = 0;
    let held = 0;
    let left = steps;
    for (const x of chosen) {
      const r = await post("/api/todos", { title: x.title.trim(), due: x.due || null, parent_id: todo.id });
      if (!r?.ok) {
        inFlight.current = false;
        onChanged();
        const why = r ? await r.text() : NETWORK;
        return setSt({ s: "review", steps: left, note: `${added}개 추가 후 멈췄습니다. ${why}` });
      }
      if (r.status === 202) held++;
      else added++;
      left = left.filter((y) => y.key !== x.key);
    }
    inFlight.current = false;
    onChanged();
    setSt({ s: "done", added, held });
  }

  if (st.s === "idle" || st.s === "loading" || st.s === "error" || st.s === "done") {
    return (
      <div className="text-xs text-white/50">
        <button
          type="button"
          disabled={st.s === "loading"}
          className="press-squash inline-flex items-center gap-1 rounded-sm border border-white/[0.12] px-2 py-1 text-xs text-white/70 hover:bg-white/10 disabled:opacity-40"
          onClick={ask}
        >
          <Scissors size={12} aria-hidden />
          {st.s === "loading" ? "마찌가 생각하는 중…" : "마찌에게 쪼개 달라기"}
        </button>
        {st.s === "error" && (
          <p role="alert" className="mt-1 break-words text-red-300 light:text-red-700">
            {st.msg}
          </p>
        )}
        {st.s === "done" && (
          <p role="status" className="mt-1 break-words text-white/70">
            하위 할일 {st.added}개를 추가했습니다.{st.held > 0 && ` 이미 있는 할일과 비슷한 ${st.held}개는 중복 확인 목록에 보류됐습니다.`}
          </p>
        )}
      </div>
    );
  }

  const adopting = st.s === "adopting";
  const steps = st.steps;
  const edit = (key: number, patch: Partial<Step>) => setSt({ s: "review", steps: steps.map((x) => (x.key === key ? { ...x, ...patch } : x)), note: st.s === "review" ? st.note : undefined });
  const picked = steps.filter((x) => x.on && x.title.trim()).length;
  return (
    <div className="text-xs text-white/50">
      마찌의 제안 · AI가 만든 초안이라 틀릴 수 있어요. 고치거나 빼고 채택하세요.
      <ul className="mt-1 space-y-1.5">
        {steps.map((x, i) => (
          <li key={x.key} style={{ "--i": i } as React.CSSProperties} className="anim-rise flex flex-wrap items-center gap-2">
            <input type="checkbox" aria-label="이 단계 채택" checked={x.on} disabled={adopting} onChange={(e) => edit(x.key, { on: e.target.checked })} />
            <input className={cn(input, "flex-1 basis-40", !x.on && "opacity-50")} aria-label="단계 제목" value={x.title} disabled={adopting} onChange={(e) => edit(x.key, { title: e.target.value })} />
            <input type="date" className={cn(input, !x.on && "opacity-50")} aria-label="단계 마감" value={x.due} disabled={adopting} onChange={(e) => edit(x.key, { due: e.target.value })} />
          </li>
        ))}
      </ul>
      {st.s === "review" && st.note && (
        <p role="alert" className="mt-1 break-words text-red-300 light:text-red-700">
          {st.note}
        </p>
      )}
      <div className="mt-2 flex gap-2">
        <button type="button" disabled={adopting} className="press-squash rounded-sm border border-white/[0.12] px-2.5 py-1 text-sm text-white/70 hover:bg-white/10 disabled:opacity-40" onClick={() => setSt({ s: "idle" })}>
          버리기
        </button>
        <button
          type="button"
          disabled={adopting || picked === 0}
          className="press-squash rounded-sm bg-orange-500 px-2.5 py-1 text-sm font-medium text-[#fff] hover:bg-orange-600 disabled:opacity-40"
          onClick={() => adopt(steps)}
        >
          {adopting ? "추가하는 중…" : `채택 ${picked}개`}
        </button>
      </div>
    </div>
  );
}
