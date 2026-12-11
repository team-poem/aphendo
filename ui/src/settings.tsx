import { useEffect, useRef, useState } from "react";
import { X } from "lucide-react";
import { API } from "./api";
import { cn } from "@/lib/utils";
import { useLayer } from "./layer";
import { blob } from "./pet-art";
import { ACCESSORIES, type Accessory, CHARACTERS, DEFAULT_LOOKS, CHARACTER_LABEL, EYES, MOUTHS, readPet, writePet, type Character, type Extras, type Look } from "./pet-settings";
import { DiscardBar, useGuardedClose } from "./todo-detail";
import { applyColors, checkContrast, COLOR_LABEL, colorsOf, completionColorsOf, PRESETS, saveTheme, type Colors, type Preset, type ThemeChoice } from "./theme";

export type ConfigView = { has_token: boolean };
type Probe = { status: "ok"; tools: string[] } | { status: "unauthorized" } | { status: "unreachable"; error: string };
type Result = { tone: "ok" | "bad"; text: string } | null;

export const configured = (c: ConfigView | null) => !!c?.has_token;

type Tauri = { core: { invoke<T>(cmd: string): Promise<T> }; app: { getVersion(): Promise<string> } };
const tauri = (window as unknown as { __TAURI__?: Tauri }).__TAURI__;

/** Desktop only: current version, a manual check, and install of a newer release. */
function Update({ focus }: { focus: boolean }) {
  const [version, setVersion] = useState("");
  const [state, setState] = useState<{ kind: "idle" | "checking" | "latest" | "installing" } | { kind: "available"; next: string } | { kind: "error"; text: string }>({ kind: "idle" });
  useEffect(() => {
    tauri?.app.getVersion().then(setVersion);
  }, []);
  const check = async () => {
    if (!tauri) return;
    setState({ kind: "checking" });
    try {
      const next = await tauri.core.invoke<string | null>("check_update");
      setState(next ? { kind: "available", next } : { kind: "latest" });
    } catch (e) {
      setState({ kind: "error", text: `확인 실패: ${e}` });
    }
  };
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!focus) return;
    ref.current?.scrollIntoView({ block: "nearest" });
    void check();
  }, [focus]);
  if (!tauri) return null;

  const install = async () => {
    setState({ kind: "installing" });
    try {
      await tauri.core.invoke("install_update");
    } catch (e) {
      setState({ kind: "error", text: `업데이트 실패: ${e}` });
    }
  };

  const btn = "rounded-sm px-3 py-1.5 text-sm disabled:opacity-40";
  return (
    <div ref={ref} className="mb-3 flex items-center gap-2 border-b border-white/[0.06] pb-3 text-xs text-white/50">
      <span className="flex-1">
        버전 {version && `v${version}`}
        {state.kind === "latest" && <span className="ml-2 text-emerald-300 light:text-emerald-700">최신 버전입니다</span>}
        {state.kind === "available" && <span className="ml-2 text-orange-400">v{state.next} 사용 가능</span>}
        {state.kind === "error" && <span className="ml-2 break-words text-red-300 light:text-red-700">{state.text}</span>}
      </span>
      {state.kind === "available" || state.kind === "installing" ? (
        <button type="button" className={cn(btn, "bg-orange-500 font-medium text-[#fff] hover:bg-orange-600")} disabled={state.kind === "installing"} onClick={install}>
          {state.kind === "installing" ? "설치 중…" : "업데이트"}
        </button>
      ) : (
        <button type="button" className={cn(btn, "border border-white/[0.1] text-white/70 hover:bg-white/10 hover:text-white")} disabled={state.kind === "checking"} onClick={check}>
          {state.kind === "checking" ? "확인 중…" : "업데이트 확인"}
        </button>
      )}
    </div>
  );
}

/** Desktop only. Applies at once through the OS login entry, so there is nothing to 저장. */
function AutoStart() {
  const [on, setOn] = useState<boolean | null>(null);
  useEffect(() => {
    tauri?.core.invoke<boolean>("plugin:autostart|is_enabled").then(setOn, () => {});
  }, []);
  if (on === null) return null;

  const toggle = async (next: boolean) => {
    setOn(next);
    await tauri!.core.invoke(next ? "plugin:autostart|enable" : "plugin:autostart|disable").catch(() => setOn(!next));
  };
  return (
    <label className="mb-3 flex items-center gap-2 border-b border-white/[0.06] pb-3 text-sm">
      <input type="checkbox" checked={on} onChange={(e) => toggle(e.target.checked)} />
      Windows 시작 시 자동 실행
    </label>
  );
}

export async function fetchConfig(): Promise<ConfigView | null> {
  const r = await fetch(`${API}/api/config`).catch(() => null);
  return r?.ok ? r.json() : null;
}

const json = (method: string, body: object): RequestInit => ({
  method,
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body),
});

function describe(p: Probe): Result {
  if (p.status === "ok")
    return p.tools.includes("extract_todos")
      ? { tone: "ok", text: "연결됨 · extract_todos 사용 가능" }
      : { tone: "bad", text: `연결은 됐지만 extract_todos 도구가 없습니다 (${p.tools.join(", ") || "도구 없음"})` };
  if (p.status === "unauthorized") return { tone: "bad", text: "401 · 토큰이 맞지 않습니다" };
  return { tone: "bad", text: `서버에 연결할 수 없습니다 · ${p.error}` };
}

/** A preset as a tiny window: side, body and a card in its own colors. */
function Swatch({ c }: { c: Colors }) {
  const completion = completionColorsOf(c);
  return (
    <span className="flex h-12 w-full overflow-hidden rounded border border-black/10" aria-hidden>
      <span className="w-1/3" style={{ background: c.side }} />
      <span className="flex flex-1 flex-col gap-1 p-1.5" style={{ background: c.body }}>
        <span className="h-1.5 w-3/4 rounded-sm" style={{ background: c.text, opacity: 0.8 }} />
        <span className="flex h-4 items-center gap-1 rounded-sm px-1" style={{ background: c.card, boxShadow: "0 0 0 1px rgb(0 0 0 / 0.08)" }}>
          <span className="size-2 rounded-[2px] border-2" style={{ background: completion.check, borderColor: completion.frame }} />
          <span className="h-1 flex-1 rounded-sm" style={{ background: c.text, opacity: 0.5 }} />
          <span className="h-1 w-2 rounded-sm" style={{ background: c.accent }} />
        </span>
      </span>
    </span>
  );
}

/** Pick a preset, then override any of its six colors. Every change shows on the app behind at once;
 *  only 저장 keeps it. */
function ThemePicker({ value, onChange }: { value: ThemeChoice; onChange: (t: ThemeChoice) => void }) {
  const colors = colorsOf(value);
  const { issues, fixed } = checkContrast(colors);
  return (
    <fieldset className="mb-4 border-b border-white/[0.08] pb-4">
      <legend className="mb-1 text-sm font-semibold">화면 테마</legend>
      <p className="mb-3 text-xs text-white/60">Mozzi 테마는 차분한 보라색과 세이지 라임을 사용합니다.</p>
      <div className="grid grid-cols-3 gap-2 sm:grid-cols-5">
        {(Object.keys(PRESETS) as Preset[]).map((p) => (
          <button
            key={p}
            type="button"
            aria-pressed={value.preset === p}
            onClick={() => onChange({ preset: p, custom: {} })}
            className={cn("rounded-md border p-1.5 text-left text-xs", value.preset === p ? "border-orange-500 ring-1 ring-orange-500" : "border-white/[0.12] hover:border-white/30")}
          >
            <Swatch c={PRESETS[p].colors} />
            <span className="mt-1 block font-medium">{PRESETS[p].label}</span>
          </button>
        ))}
      </div>
      <p className="mb-1.5 mt-3 text-xs text-white/55">색 직접 지정 · {PRESETS[value.preset].label} 기준</p>
      <div className="grid grid-cols-2 gap-x-3 gap-y-1.5 sm:grid-cols-3">
        {(Object.keys(COLOR_LABEL) as (keyof Colors)[]).map((k) => (
          <label key={k} className="flex items-center gap-2 text-sm">
            <input type="color" className="h-7 w-9 cursor-pointer rounded border border-white/[0.15] bg-transparent" value={colors[k]} onChange={(e) => onChange({ ...value, custom: { ...value.custom, [k]: e.target.value } })} />
            {COLOR_LABEL[k]}
            {value.custom[k] && <span className="text-xs text-orange-300 light:text-orange-700">변경됨</span>}
          </label>
        ))}
      </div>
      {issues.length > 0 && (
        <div role="status" className="mt-2 rounded border border-red-500/40 bg-red-500/10 p-2 text-xs text-red-300 light:text-red-700">
          {issues.map((i) => (
            <p key={i}>{i}</p>
          ))}
          <button type="button" className="mt-1.5 rounded-sm border border-current px-2 py-0.5 font-medium" onClick={() => onChange({ ...value, custom: { ...value.custom, text: fixed.text, accent: fixed.accent } })}>
            읽기 쉽게 자동 보정
          </button>
        </div>
      )}
      <button
        type="button"
        disabled={!Object.keys(value.custom).length}
        className="mt-2 rounded-sm border border-white/[0.12] px-2.5 py-1 text-xs text-white/70 hover:bg-white/10 disabled:opacity-40"
        onClick={() => onChange({ ...value, custom: {} })}
      >
        {PRESETS[value.preset].label} 기본값으로 되돌리기
      </button>
    </fieldset>
  );
}

const EXTRAS: [keyof Extras, string][] = [
  ["miniGlyphs", "할일 옆에 작은 표시 (기한 초과는 마찌, 진행 중은 해찌)"],
  ["chat", "캐릭터와 대화 패널 (고른 할일의 내용이 AI 서버로 전송됩니다)"],
  ["split", "마찌에게 할일 쪼개기 (할일 내용이 AI 서버로 전송됩니다)"],
];

/** Applies at once: the pet window listens for the storage change, so there is nothing to 저장. */
function PetCharacters() {
  const [pet, setPet] = useState(readPet);
  return (
    <fieldset className="mb-4 border-b border-white/[0.08] pb-4">
      <legend className="mb-1 text-sm font-semibold">Pet 캐릭터</legend>
      <div className="flex flex-wrap gap-x-4 gap-y-1.5">
        {CHARACTERS.map((c) => (
          <label key={c} className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={pet.characters[c]}
              onChange={(e) => {
                const next = { ...readPet(), characters: { ...pet.characters, [c]: e.target.checked } };
                writePet(next);
                setPet(next);
              }}
            />
            {CHARACTER_LABEL[c]}
          </label>
        ))}
      </div>
      <p className="mb-1 mt-3 text-xs text-white/50">더 해보기 (기본은 꺼짐)</p>
      {EXTRAS.map(([key, label]) => (
        <label key={key} className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={pet.extras[key]}
            onChange={(e) => {
              const now = readPet();
              const next = { ...now, extras: { ...now.extras, [key]: e.target.checked } };
              writePet(next);
              setPet(next);
            }}
          />
          {label}
        </label>
      ))}
    </fieldset>
  );
}

const SWATCHES = ["#f4a340", "#e5675f", "#5dbfc9", "#f08bb4", "#8fc46a", "#8f7bd6", "#e9c84a", "#7a8aa0"];
const PART_LABEL = {
  eyes: { round: "동그란 눈", sleepy: "졸린 눈", happy: "웃는 눈" },
  mouth: { smile: "미소", flat: "일자", open: "활짝" },
} as const;
const PARTS = [
  ["eyes", "눈", EYES],
  ["mouth", "입", MOUTHS],
] as const;
const ACCESSORY_LABEL: Record<Accessory, string> = { glasses: "안경", hat: "모자", ribbon: "리본" };

/** Applies at once, like the toggles above. The preview bounces on each change so the click feels answered. */
function PetLooks() {
  const [pet, setPet] = useState(readPet);
  const [who, setWho] = useState<Character>("eaty");
  const [bump, setBump] = useState(0);
  const look = pet.looks[who];
  const change = (patch: Partial<Look>) => {
    const now = readPet();
    const next = { ...now, looks: { ...now.looks, [who]: { ...now.looks[who], ...patch } } };
    writePet(next);
    setPet(next);
    setBump(bump + 1);
  };
  const seg = (on: boolean) => cn("press-squash rounded-sm border px-2 py-1 text-xs", on ? "border-orange-500/60 bg-orange-500/15 text-orange-300 light:text-orange-700" : "border-white/[0.12] text-white/70 hover:bg-white/10");
  return (
    <fieldset className="mb-4 border-b border-white/[0.08] pb-4">
      <legend className="mb-1 text-sm font-semibold">캐릭터 꾸미기</legend>
      <div role="radiogroup" aria-label="꾸밀 캐릭터" className="mb-2 flex flex-wrap gap-1.5">
        {CHARACTERS.map((c) => (
          <button key={c} type="button" role="radio" aria-checked={who === c} className={seg(who === c)} onClick={() => setWho(c)}>
            {CHARACTER_LABEL[c]}
          </button>
        ))}
      </div>
      <div className="flex flex-wrap items-start gap-4">
        <div key={bump} aria-label={`${CHARACTER_LABEL[who]} 미리보기`} role="img" className="anim-nudge mt-3 size-20 shrink-0 [&>svg]:size-full" dangerouslySetInnerHTML={{ __html: blob(who, look) }} />
        <div className="min-w-0 flex-1 space-y-2">
          <div className="flex flex-wrap items-center gap-1.5" role="radiogroup" aria-label="몸 색">
            <span className="w-8 text-xs text-white/50">색</span>
            {SWATCHES.map((c) => (
              <button
                key={c}
                type="button"
                role="radio"
                aria-checked={look.body === c}
                aria-label={`몸 색 ${c}`}
                className={cn("press-squash size-6 rounded-full border-2", look.body === c ? "border-white" : "border-transparent")}
                style={{ background: c }}
                onClick={() => change({ body: c })}
              />
            ))}
          </div>
          {PARTS.map(([key, label, options]) => (
            <div key={key} className="flex flex-wrap items-center gap-1.5" role="radiogroup" aria-label={label}>
              <span className="w-8 text-xs text-white/50">{label}</span>
              {options.map((o) => (
                <button key={o} type="button" role="radio" aria-checked={look[key] === o} className={seg(look[key] === o)} onClick={() => change({ [key]: o })}>
                  {(PART_LABEL[key] as Record<string, string>)[o]}
                </button>
              ))}
            </div>
          ))}
          <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="장식 (여러 개 선택)">
            <span className="w-8 text-xs text-white/50">장식</span>
            <button type="button" aria-pressed={!look.accessories.length} className={seg(!look.accessories.length)} onClick={() => change({ accessories: [] })}>
              없음
            </button>
            {ACCESSORIES.map((a) => {
              const on = look.accessories.includes(a);
              return (
                <button key={a} type="button" aria-pressed={on} className={seg(on)} onClick={() => change({ accessories: ACCESSORIES.filter((x) => (x === a ? !on : look.accessories.includes(x))) })}>
                  {ACCESSORY_LABEL[a]}
                </button>
              );
            })}
          </div>
          <button type="button" className="rounded-sm px-1 text-xs text-white/50 underline hover:text-white" onClick={() => change(DEFAULT_LOOKS[who])}>
            {CHARACTER_LABEL[who]} 기본 모습으로
          </button>
        </div>
      </div>
    </fieldset>
  );
}

export function Settings({
  config,
  theme,
  onTheme,
  onClose,
  onSaved,
  focusUpdate = false,
}: {
  config: ConfigView | null;
  theme: ThemeChoice;
  onTheme: (t: ThemeChoice) => void;
  onClose: () => void;
  onSaved: (c: ConfigView) => void;
  focusUpdate?: boolean;
}) {
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<Result>(null);
  const [draft, setDraft] = useState(theme);
  // The app behind is the preview; leaving without 저장 puts the saved theme back.
  useEffect(() => applyColors(colorsOf(draft)), [draft]);
  const close = () => {
    applyColors(colorsOf(theme));
    onClose();
  };
  const guard = useGuardedClose(!!token.trim() || JSON.stringify(draft) !== JSON.stringify(theme), close);
  const ref = useRef<HTMLFormElement>(null);
  useLayer(guard.request, ref);

  const body = () => (token.trim() ? { mcp_token: token.trim() } : {});

  async function run(path: string, init: RequestInit, done: (r: Response) => Promise<Result>) {
    setBusy(true);
    setResult(null);
    const r = await fetch(`${API}${path}`, init).catch(() => null);
    setResult(!r ? { tone: "bad", text: "로컬 서버에 연결할 수 없습니다." } : r.ok ? await done(r) : { tone: "bad", text: await r.text() });
    setBusy(false);
  }

  const test = () => run("/api/config/test", json("POST", body()), async (r) => describe(await r.json()));
  const saveThemeOnly = () => {
    saveTheme(draft);
    onTheme(draft);
  };
  // Closes straight away on success; not through `close`, which would put the old theme back.
  const save = async () => {
    saveThemeOnly();
    // Nothing typed: the token stays as it is, so there is nothing to send.
    if (!token.trim()) return onClose();
    setBusy(true);
    setResult(null);
    const r = await fetch(`${API}/api/config`, json("PUT", body())).catch(() => null);
    setBusy(false);
    if (!r?.ok) return setResult({ tone: "bad", text: r ? await r.text() : "로컬 서버에 연결할 수 없습니다." });
    onSaved(await r.json());
    onClose();
  };

  const field = "w-full rounded-sm border border-white/[0.1] bg-white/[0.03] px-2 py-1.5 text-sm outline-none focus:border-orange-500/60";
  const btn = "rounded-sm px-3 py-1.5 text-sm disabled:opacity-40";
  return (
    <div className="absolute inset-0 z-40 flex items-start justify-center bg-black/60 p-4" onClick={guard.request}>
      <form
        ref={ref}
        role="dialog"
        aria-label="설정"
        className="max-h-full w-full max-w-xl overflow-y-auto rounded-lg border border-white/[0.1] bg-popup p-4 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
        onSubmit={(e) => {
          e.preventDefault();
          save();
        }}
      >
        <div className="mb-3 flex items-center">
          <h2 className="flex-1 text-sm font-semibold">설정</h2>
          <button type="button" className="rounded p-1 text-white/50 hover:bg-white/10 hover:text-white" title="닫기 (Esc)" aria-label="닫기" onClick={guard.request}>
            <X size={16} />
          </button>
        </div>
        {guard.asking && (
          <div className="-mx-4 mb-3">
            <DiscardBar onKeep={guard.keep} onDiscard={close} />
          </div>
        )}
        <ThemePicker value={draft} onChange={setDraft} />
        <PetCharacters />
        <PetLooks />
        <AutoStart />
        <Update focus={focusUpdate} />
        <label className="mb-3 block text-xs text-white/50">
          토큰
          <input
            className={cn(field, "mt-1")}
            type="password"
            autoComplete="off"
            placeholder={config?.has_token ? "저장됨 · 바꿀 때만 입력" : "관리자에게 받은 접속 토큰"}
            value={token}
            onChange={(e) => setToken(e.target.value)}
          />
        </label>
        {result && (
          <p role="status" className={cn("mb-3 break-words text-xs", result.tone === "ok" ? "text-emerald-300 light:text-emerald-700" : "text-red-300 light:text-red-700")}>
            {result.text}
          </p>
        )}
        <div className="flex justify-end gap-2">
          <button type="button" className={cn(btn, "border border-white/[0.1] text-white/70 hover:bg-white/10 hover:text-white")} disabled={busy || (!token.trim() && !config?.has_token)} onClick={test}>
            {busy ? "확인 중…" : "연결 확인"}
          </button>
          <button type="submit" className={cn(btn, "bg-orange-500 font-medium text-[#fff] hover:bg-orange-600")} disabled={busy}>
            {busy ? "저장 중…" : "저장하고 닫기"}
          </button>
        </div>
      </form>
    </div>
  );
}
