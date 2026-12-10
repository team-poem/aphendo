import { useEffect, useRef, useState } from "react";
import { Minus, Plus, X } from "lucide-react";
import { imageUrl } from "./api";

/** Readable at open: fills the available width; tall originals scroll vertically. */
export function CaptureImage({ id, onClose }: { id: string; onClose?: () => void }) {
  const viewport = useRef<HTMLDivElement>(null);
  const [natural, setNatural] = useState({ width: 0, height: 0 });
  const [area, setArea] = useState({ width: 1, height: 1 });
  const [mode, setMode] = useState<"width" | "fit" | "zoom">("width");
  const [zoom, setZoom] = useState(1);
  const [error, setError] = useState(false);
  const drag = useRef<{ x: number; y: number; left: number; top: number } | null>(null);
  useEffect(() => {
    const el = viewport.current!;
    const resize = new ResizeObserver(() => setArea({ width: Math.max(1, el.clientWidth - 32), height: Math.max(1, el.clientHeight - 32) }));
    resize.observe(el);
    return () => resize.disconnect();
  }, []);
  const widthScale = natural.width ? area.width / natural.width : 1;
  const scale = mode === "width" ? widthScale : mode === "fit" ? Math.min(widthScale, area.height / (natural.height || 1)) : zoom;
  const adjust = (factor: number) => { setZoom(Math.min(8, Math.max(0.05, scale * factor))); setMode("zoom"); };
  useEffect(() => {
    const el = viewport.current!;
    const wheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      setZoom(Math.min(8, Math.max(0.05, scale * (e.deltaY < 0 ? 1.1 : 1 / 1.1))));
      setMode("zoom");
    };
    el.addEventListener("wheel", wheel, { passive: false });
    return () => el.removeEventListener("wheel", wheel);
  }, [scale]);
  return <>
    <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-white/10 px-3 py-2 text-sm">
      <h2 className="mr-auto font-semibold">캡처 원본</h2>
      <button type="button" className="rounded border border-white/15 px-2 py-1" onClick={() => setMode("width")}>너비 맞춤</button>
      <button type="button" className="rounded border border-white/15 px-2 py-1" onClick={() => setMode("fit")}>전체 보기</button>
      <button type="button" className="rounded p-1.5 hover:bg-white/10" aria-label="원본 축소" onClick={() => adjust(0.8)}><Minus size={17} /></button>
      <span className="w-12 text-center tabular-nums">{Math.round(scale * 100)}%</span>
      <button type="button" className="rounded p-1.5 hover:bg-white/10" aria-label="원본 확대" onClick={() => adjust(1.25)}><Plus size={17} /></button>
      {onClose && <button type="button" className="rounded p-1.5 hover:bg-white/10" aria-label="원본 창 닫기" title="원본 창 닫기 (Esc)" onClick={onClose}><X size={19} /></button>}
    </div>
    <div ref={viewport} className="min-h-0 flex-1 touch-none overflow-auto bg-black/[0.08] p-4" onPointerDown={(e) => {
      if (e.button !== 0 || error) return;
      const el = e.currentTarget;
      drag.current = { x: e.clientX, y: e.clientY, left: el.scrollLeft, top: el.scrollTop };
      el.setPointerCapture(e.pointerId);
    }} onPointerMove={(e) => {
      if (!drag.current) return;
      e.currentTarget.scrollLeft = drag.current.left - e.clientX + drag.current.x;
      e.currentTarget.scrollTop = drag.current.top - e.clientY + drag.current.y;
    }} onPointerUp={() => { drag.current = null; }} onPointerCancel={() => { drag.current = null; }}>
      {error ? <p role="alert" className="p-4">캡처 이미지를 불러올 수 없습니다. 삭제 여부나 연결을 확인해 주세요.</p> : <img draggable={false} src={imageUrl(id)} alt="캡처 원본 이미지" className="mx-auto block max-w-none select-none bg-white" style={natural.width ? { width: natural.width * scale, height: natural.height * scale, cursor: "grab" } : { maxWidth: "100%" }} onLoad={(e) => setNatural({ width: e.currentTarget.naturalWidth, height: e.currentTarget.naturalHeight })} onError={() => setError(true)} />}
    </div>
  </>;
}
