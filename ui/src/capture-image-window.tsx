import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { CaptureImage } from "./capture-image";
import { applyColors, colorsOf, readTheme } from "./theme";
import "./index.css";

applyColors(colorsOf(readTheme()));
const native = window.__TAURI__;
function ImageWindow() {
  const [id, setId] = useState<string | null>(new URLSearchParams(location.search).get("id"));
  const [error, setError] = useState("");
  const close = () => native ? void native.window.getCurrentWindow().close() : window.close();
  useEffect(() => {
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") close(); };
    window.addEventListener("keydown", esc);
    let stop: (() => void) | undefined;
    let disposed = false;
    let epoch = 0;
    if (native) void native.event.listen("capture-image", (e) => {
      if (typeof e.payload === "string") { epoch++; setId(e.payload); }
    }).then(async (off) => {
      if (disposed) { off(); return; }
      stop = off;
      const current = epoch;
      const pending = await native.core.invoke("current_capture_image");
      if (!disposed && epoch === current && typeof pending === "string") setId(pending);
    }).catch(() => setError("원본을 연결하지 못했습니다. 원본 창을 닫고 다시 열어 주세요."));
    return () => { disposed = true; stop?.(); window.removeEventListener("keydown", esc); };
  }, []);
  return <main className="flex h-screen flex-col bg-background text-white">{error ? <p role="alert" className="p-5">{error}</p> : id ? <CaptureImage key={id} id={id} onClose={close} /> : <p role="status" className="p-5">원본을 불러오는 중…</p>}</main>;
}
createRoot(document.getElementById("root")!).render(<ImageWindow />);
