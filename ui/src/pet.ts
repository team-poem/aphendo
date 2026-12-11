import { API, type Capture } from "./api";
import { CLICK_ACTION, clickNag, forEnabled, reactions, updateReaction, type Reaction } from "./pet-rules";
import { captureReactions, currentCaptureReaction, reactionTarget } from "./pet-capture";
import { blob } from "./pet-art";
import { CHARACTERS, PET_KEY, readPet, type Character } from "./pet-settings";
import type { Todo } from "./todo-detail";

type Rect = { position: { x: number; y: number }; size: { width: number; height: number } };
type Win = {
  setPosition(p: unknown): Promise<void>;
  outerPosition(): Promise<{ x: number; y: number }>;
  innerSize(): Promise<{ width: number; height: number }>;
  scaleFactor(): Promise<number>;
  startDragging(): Promise<void>;
  cursorPosition(): Promise<{ x: number; y: number }>;
  setIgnoreCursorEvents(ignore: boolean): Promise<void>;
};
type Tauri = {
  core: { invoke(cmd: string, args?: object): Promise<unknown> };
  window: { getCurrentWindow(): Win; currentMonitor(): Promise<(Rect & { workArea?: Rect }) | null>; PhysicalPosition: new (x: number, y: number) => unknown };
};
const tauri = (window as unknown as { __TAURI__: Tauri }).__TAURI__;
const win = tauri.window.getCurrentWindow();
const reduced = matchMedia("(prefers-reduced-motion: reduce)");

type Motion =
  | { kind: "idle"; until: number }
  | { kind: "walk"; from: { x: number; y: number }; to: { x: number; y: number }; start: number; dur: number }
  | { kind: "hop"; until: number }
  | { kind: "react"; until: number };

const SPRING = "cubic-bezier(.34,1.56,.64,1)";
const SETTLE = "cubic-bezier(.22,1,.36,1)";
const HOP_MS = 950;
const SHAKE_MS = 480;
const WALK_PX_PER_S = 55;

const row = document.getElementById("row")!;
const bubble = document.getElementById("bubble")! as HTMLButtonElement;
const bubbleText = document.getElementById("bubble-text")!;
const bubbleAction = document.getElementById("bubble-action")!;
const tail = document.getElementById("tail")!;
const petEl = (c: Character) => row.querySelector<HTMLElement>(`.pet[data-c="${c}"]`);

const CLICK_TITLE = { chat: "모찌와 대화하기", open: "Mozzi 열기", weekly: "주간업무보고 열기", nag: "남은 업무 듣기" } as const;

let settings = readPet();
function render() {
  settings = readPet();
  row.replaceChildren();
  const shown = CHARACTERS.filter((c) => settings.characters[c]);
  row.style.setProperty("--n", String(Math.max(1, shown.length)));
  shown.forEach((c, i) => {
    const el = document.createElement("div");
    el.className = "pet";
    el.dataset.c = c;
    el.title = `${CLICK_TITLE[CLICK_ACTION[c]]} · 드래그하여 이동`;
    el.style.setProperty("--i", String(i));
    el.innerHTML = `<div class="squash">${blob(c, settings.looks[c])}</div>`;
    row.append(el);
  });
}
render();
addEventListener("storage", (e) => e.key === PET_KEY && render());

const squashOf = (el: HTMLElement) => el.querySelector<HTMLElement>(".squash")!;
const eyesOf = (el: HTMLElement) => el.querySelector<SVGElement>(".eyes")!;

/** Crouch (anticipation), stretch up, fall, squash on landing, then a springy settle. The body
 *  rises on one easing and drifts sideways on another so the arc is not a straight line. */
function hop(el: HTMLElement, height: number, drift: number) {
  const o = { duration: HOP_MS, fill: "none" as const };
  el.animate(
    [
      { transform: "translateY(0)", offset: 0, easing: "cubic-bezier(.4,0,.2,1)" },
      { transform: "translateY(3px)", offset: 0.18, easing: "cubic-bezier(.2,.8,.3,1)" },
      { transform: `translateY(${-height}px)`, offset: 0.5, easing: "cubic-bezier(.6,0,.9,.5)" },
      { transform: "translateY(0)", offset: 0.72, easing: SETTLE },
      { transform: "translateY(0)", offset: 1 },
    ],
    o,
  );
  el.animate([{ translate: "0 0", easing: SETTLE }, { translate: `${drift}px 0`, offset: 0.5, easing: "cubic-bezier(.5,0,.2,1)" }, { translate: "0 0" }], o);
  squashOf(el).animate(
    [
      { transform: "scale(1,1)", offset: 0, easing: "cubic-bezier(.4,0,.2,1)" },
      { transform: "scale(1.04,.96)", offset: 0.18, easing: SETTLE },
      { transform: "scale(.94,1.1)", offset: 0.34, easing: "cubic-bezier(.4,0,.6,1)" },
      { transform: "scale(.97,1.04)", offset: 0.5, easing: "cubic-bezier(.6,0,.9,.5)" },
      { transform: "scale(1.14,.86)", offset: 0.72, easing: SPRING },
      { transform: "scale(1,1)", offset: 1 },
    ],
    o,
  );
  eyesOf(el).animate(
    [
      { transform: "translateY(0)", easing: SETTLE },
      { transform: "translateY(2px)", offset: 0.22, easing: SETTLE },
      { transform: "translateY(-3px)", offset: 0.55, easing: SPRING },
      { transform: "translateY(3px)", offset: 0.78, easing: SPRING },
      { transform: "translateY(0)" },
    ],
    { duration: HOP_MS, delay: 60 },
  );
}

/** A blunt flinch: the squash overshoots sideways and settles, the eyes trail it. */
function shake(el: HTMLElement) {
  squashOf(el).animate(
    [
      { transform: "translateX(0) scale(1,1)" },
      { transform: "translateX(-7px) scale(1.08,.94)", offset: 0.2 },
      { transform: "translateX(5px) scale(.96,1.04)", offset: 0.5 },
      { transform: "translateX(-2px) scale(1.02,.99)", offset: 0.78 },
      { transform: "translateX(0) scale(1,1)" },
    ],
    { duration: SHAKE_MS, easing: SPRING },
  );
  eyesOf(el).animate([{ transform: "translateX(0)" }, { transform: "translateX(-3px)", offset: 0.35 }, { transform: "translateX(0)" }], { duration: SHAKE_MS, delay: 70, easing: SPRING });
}

function blink() {
  petsEyes().forEach((e) => e.animate([{ transform: "scaleY(1)" }, { transform: "scaleY(.1)", offset: 0.45 }, { transform: "scaleY(1)" }], { duration: 160, easing: SETTLE }));
}
const petsEyes = () => [...row.querySelectorAll<HTMLElement>(".pet")].map(eyesOf);

const work = { x: 0, y: 0, w: 0, h: 0, winW: 0, winH: 0 };
async function measure() {
  const [m, size] = await Promise.all([tauri.window.currentMonitor(), win.innerSize()]);
  if (!m) return;
  const a = m.workArea ?? m;
  Object.assign(work, { x: a.position.x, y: a.position.y, w: a.size.width, h: a.size.height, winW: size.width, winH: size.height });
}

let motion: Motion = { kind: "idle", until: performance.now() + 2500 };
let dragging = false;
let moving = false;
const idleFor = (ms: number): Motion => ({ kind: "idle", until: performance.now() + ms });
const rand = (a: number, b: number) => a + Math.random() * (b - a);
const easeInOut = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);

async function chooseNext() {
  motion = idleFor(8000);
  try {
    if (reduced.matches) {
      motion = idleFor(rand(3000, 7000));
      return;
    }
    if (Math.random() < 0.35) {
      const pets = [...row.querySelectorAll<HTMLElement>(".pet")];
      pets.forEach((p, i) => setTimeout(() => hop(p, rand(32, 46), rand(-8, 8)), i * 110));
      motion = { kind: "hop", until: performance.now() + HOP_MS + pets.length * 110 + rand(600, 1800) };
      return;
    }
    await measure();
    const [pos, k] = await Promise.all([win.outerPosition(), win.scaleFactor()]);
    if (speaking || dragging) return;
    const minX = work.x, maxX = work.x + work.w - work.winW;
    const y = work.y + work.h - work.winH;
    const min = 90 * k;
    let x = pos.x;
    for (let i = 0; i < 6 && Math.abs(x - pos.x) < min; i++) x = rand(minX, maxX);
    const dir = x >= pos.x ? 1 : -1;
    row.style.setProperty("--dir", String(dir));
    row.classList.add("walking");
    const dur = Math.max(1400, (Math.abs(x - pos.x) / k / WALK_PX_PER_S) * 1000);
    motion = { kind: "walk", from: { x: pos.x, y: pos.y }, to: { x, y }, start: performance.now(), dur };
  } catch {
    motion = idleFor(5000);
  }
}

function frame(now: number) {
  requestAnimationFrame(frame);
  if (dragging || speaking) return;
  switch (motion.kind) {
    case "idle":
    case "hop":
    case "react":
      if (now >= motion.until) {
        row.classList.remove("walking");
        if (Math.random() < 0.5) blink();
        void chooseNext();
      }
      return;
    case "walk": {
      const t = Math.min(1, (now - motion.start) / motion.dur);
      const e = easeInOut(t);
      if (!moving) {
        moving = true;
        const { from, to } = motion;
        win
          .setPosition(new tauri.window.PhysicalPosition(Math.round(from.x + (to.x - from.x) * e), Math.round(from.y + (to.y - from.y) * e)))
          .catch(() => {})
          .finally(() => (moving = false));
      }
      if (t >= 1) {
        row.classList.remove("walking");
        motion = idleFor(rand(2500, 6000));
      }
    }
  }
}

const queue: Reaction[] = [];
let speaking = false;
let activeReaction: Reaction | null = null;
let bubbleTimer: ReturnType<typeof setTimeout> | undefined;
let bubbleHovered = false;
let bubbleFocused = false;
let opening = false;
let openFailed = false;

function hideBubble() {
  if (!activeReaction) return;
  clearTimeout(bubbleTimer);
  activeReaction = null;
  bubbleHovered = false;
  bubbleFocused = false;
  opening = false;
  openFailed = false;
  bubble.disabled = true;
  bubble.tabIndex = -1;
  bubble.setAttribute("aria-hidden", "true");
  bubble.classList.remove("on");
  tail.classList.remove("on");
  motion = idleFor(1500);
  setTimeout(() => {
    speaking = false;
    pump();
  }, 500);
}

function scheduleBubbleHide() {
  clearTimeout(bubbleTimer);
  if (!activeReaction || bubbleHovered || bubbleFocused || opening || openFailed) return;
  bubbleTimer = setTimeout(hideBubble, Math.min(7000, 2800 + activeReaction.line.length * 70));
}

// Pause both movement and dismissal while the user is aiming at or reading the button.
bubble.addEventListener("mouseenter", () => { bubbleHovered = true; scheduleBubbleHide(); });
bubble.addEventListener("mouseleave", () => { bubbleHovered = false; scheduleBubbleHide(); });
bubble.addEventListener("focus", () => { bubbleFocused = true; scheduleBubbleHide(); });
bubble.addEventListener("blur", () => { bubbleFocused = false; scheduleBubbleHide(); });
addEventListener("keydown", (event) => {
  if (event.key !== "Escape" || !activeReaction) return;
  event.preventDefault();
  hideBubble();
});
const subject = (r: Reaction) => (r.action === "update" ? "업데이트" : r.captureId ? "캡처" : "업무");
async function openActive() {
  const reaction = activeReaction;
  const target = reaction && reactionTarget(reaction);
  if (!reaction || !target || opening) return;
  opening = true;
  openFailed = false;
  bubble.dataset.failed = "false";
  bubble.disabled = true;
  bubbleAction.textContent = `${subject(reaction)}를 여는 중…`;
  scheduleBubbleHide();
  try {
    await tauri.core.invoke(target.command, target.args);
    if (activeReaction === reaction) hideBubble();
  } catch {
    if (activeReaction !== reaction) return;
    opening = false;
    openFailed = true;
    bubble.disabled = false;
    bubble.dataset.failed = "true";
    bubbleAction.textContent = "열지 못했어요. 눌러서 다시 시도";
    bubble.title = `${subject(reaction)} 열기 재시도 · Esc로 알림 닫기`;
    // Keep this exact target available for retry instead of silently losing the notification.
    scheduleBubbleHide();
  }
}
bubble.addEventListener("click", openActive);

function pump() {
  if (speaking) return;
  const r = queue.shift();
  if (!r) return;
  const el = petEl(r.character);
  if (!el) {
    pump();
    return;
  }
  speaking = true;
  activeReaction = r;
  opening = false;
  openFailed = false;
  row.classList.remove("walking");
  motion = { kind: "react", until: performance.now() + 1200 };
  if (!reduced.matches) {
    if (r.character === "norty") shake(el);
    else hop(el, 26, 0);
  }

  bubbleText.textContent = r.line;
  const openable = !!reactionTarget(r);
  bubbleAction.textContent = r.action === "update" ? ""
    : r.captureId
    ? (r.capturePhase === "awaiting_review" ? "검토하고 등록하기 →" : "캡처 보기 →")
    : openable ? (r.todoIds.length === 1 ? "업무 상세 보기 →" : `관련 업무 ${r.todoIds.length}개 보기 →`) : "";
  bubble.dataset.openable = String(openable);
  bubble.dataset.failed = "false";
  bubble.disabled = !openable;
  bubble.tabIndex = openable ? 0 : -1;
  bubble.setAttribute("aria-hidden", "false");
  bubble.title = openable ? `${r.line}\n눌러서 ${r.action === "update" ? "업데이트 열기" : r.captureId ? "캡처 확인" : "저장된 업무 보기"} · Esc로 닫기` : r.line;
  const cx = el.offsetLeft + el.offsetWidth / 2;
  const left = Math.max(8, Math.min(innerWidth - 8 - bubble.offsetWidth, cx - bubble.offsetWidth / 2));
  bubble.style.left = `${left}px`;
  bubble.style.setProperty("--tail", `${cx - left}px`);
  tail.style.left = `${cx}px`;
  bubble.classList.add("on");
  tail.classList.add("on");
  scheduleBubbleHide();
}

const seen = new Set<string>();
let prev: Todo[] | null = null;
let prevCaptures: Capture[] | null = null;
let polling = false;
const localDay = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};
async function poll() {
  if (polling) return;
  polling = true;
  try {
    const r = await fetch(`${API}/api/state`);
    if (!r.ok) return;
    const state = await r.json();
    const next: Todo[] = state.todos ?? [];
    const captures: Capture[] = state.captures ?? [];
    // Retire old phases before showing new ones, even if a hovered or failed-open bubble was being kept.
    queue.splice(0, queue.length, ...queue.filter((x) => settings.characters[x.character] && currentCaptureReaction(x, captures)));
    if (activeReaction && (!settings.characters[activeReaction.character] || !currentCaptureReaction(activeReaction, captures))) hideBubble();
    // Capture review is actionable now, so place its current notification before general reminders.
    const incoming = forEnabled(captureReactions(prevCaptures, captures, seen), settings.characters);
    for (const x of incoming.slice(0, 6).reverse()) {
      seen.add(x.key);
      queue.unshift(x);
      if (queue.length > 6) {
        const dropped = queue.pop()!;
        seen.delete(dropped.key);
      }
    }
    for (const x of forEnabled(reactions(prev, next, localDay(), seen), settings.characters)) {
      if (queue.length < 6) {
        seen.add(x.key);
        queue.push(x);
      }
    }
    prev = next;
    prevCaptures = captures;
    pump();
  } catch {} finally { polling = false; }
}
poll();
setInterval(poll, 5000);

const UPDATE_CHECK_MS = 3 * 60 * 60_000;
async function checkUpdate() {
  try {
    const version = (await tauri.core.invoke("check_update")) as string | null;
    const r = updateReaction(version, localDay(), seen, settings.characters);
    if (!r) return;
    seen.add(r.key);
    queue.unshift(r);
    if (queue.length > 6) seen.delete(queue.pop()!.key);
    pump();
  } catch {}
}
checkUpdate();
setInterval(checkUpdate, UPDATE_CHECK_MS);

let press: { x: number; y: number; el: HTMLElement } | null = null;
row.addEventListener("pointerdown", (e) => {
  const el = (e.target as HTMLElement).closest<HTMLElement>(".pet");
  if (!el || e.button !== 0) return;
  press = { x: e.clientX, y: e.clientY, el };
  el.setPointerCapture(e.pointerId);
  if (!reduced.matches) el.classList.add("pressed");
});
row.addEventListener("pointermove", (e) => {
  if (!press || dragging || Math.hypot(e.clientX - press.x, e.clientY - press.y) < 5) return;
  press.el.classList.remove("pressed");
  press = null;
  dragging = true;
  row.classList.remove("walking");
  win.startDragging().catch(() => {});
  setTimeout(() => {
    dragging = false;
    motion = idleFor(1500);
  }, 1200);
});
function clicked(c: Character) {
  if (activeReaction?.action === "update" && activeReaction.character === c) return void openActive();
  const action = CLICK_ACTION[c];
  if (action === "chat") return void tauri.core.invoke("open_sophie").catch(() => {});
  if (action === "open") return void tauri.core.invoke("show_main").catch(() => {});
  if (action === "weekly") return void tauri.core.invoke("open_weekly").catch(() => {});
  queue.unshift(clickNag(prev ?? [], localDay(), (n) => Math.floor(Math.random() * n)));
  if (activeReaction) hideBubble();
  else pump();
}
const release = (e: PointerEvent) => {
  if (!press) return;
  press.el.classList.remove("pressed");
  if (e.type === "pointerup") clicked(press.el.dataset.c as Character);
  press = null;
};
row.addEventListener("pointerup", release);
row.addEventListener("pointercancel", release);
requestAnimationFrame(frame);

// The window is a transparent box around the pets. Clicks on its empty parts must reach whatever is
// underneath, but an ignoring window gets no pointer events, so the cursor is polled to know when to stop.
let passing: boolean | null = null;
const pass = (v: boolean) => {
  if (passing === v) return;
  passing = v;
  win.setIgnoreCursorEvents(v).catch(() => (passing = null));
};
setInterval(async () => {
  if (press || dragging) return pass(false);
  try {
    const [c, pos, k] = await Promise.all([win.cursorPosition(), win.outerPosition(), win.scaleFactor()]);
    const x = (c.x - pos.x) / k, y = (c.y - pos.y) / k;
    const targets: Element[] = [...row.querySelectorAll(".pet")];
    if (activeReaction && reactionTarget(activeReaction) && bubble.classList.contains("on")) targets.push(bubble);
    const over = targets.some((el) => {
      const r = el.getBoundingClientRect();
      return x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;
    });
    pass(!over);
  } catch {}
}, 100);
