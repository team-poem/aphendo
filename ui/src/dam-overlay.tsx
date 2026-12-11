import { useEffect, useState, type CSSProperties } from "react";
import "./dam-overlay.css";
import { blob } from "./pet-art";
import { useLayer } from "./layer";
import { usePet } from "./use-pet";

/** Matches the dam-leave animation in dam-overlay.css. */
const EXIT_MS = 240;

const BASKET_BACK = `<svg viewBox="0 0 100 56" aria-hidden="true">
  <path d="M34 14 L38 2 L52 4 L49 15Z" fill="#fffaf0" stroke="#b9a88c" stroke-width="1.4" stroke-linejoin="round"/>
  <path d="M52 14 L58 3 L70 7 L64 16Z" fill="#fffaf0" stroke="#b9a88c" stroke-width="1.4" stroke-linejoin="round"/>
  <ellipse cx="50" cy="14" rx="44" ry="9" fill="#6e4520"/>
</svg>`;
const basketFront = (paw: string) => `<svg viewBox="0 0 100 56" overflow="visible" aria-hidden="true">
  <path d="M6 14 Q50 30 94 14 L86 48 Q50 60 14 48Z" fill="#c38a45"/>
  <path d="M10 26 Q50 40 90 26 M12 37 Q50 51 88 37" fill="none" stroke="#8a5a26" stroke-width="2.4" stroke-linecap="round"/>
  <path d="M30 21 L28 52 M50 24 L50 55 M70 21 L72 52" stroke="#8a5a26" stroke-width="2" stroke-linecap="round" opacity=".7"/>
  <path d="M6 14 Q50 30 94 14" fill="none" stroke="#e0a960" stroke-width="5" stroke-linecap="round"/>
  <ellipse cx="9" cy="16" rx="7" ry="5.5" fill="${paw}"/><ellipse cx="91" cy="16" rx="7" ry="5.5" fill="${paw}"/>
</svg>`;
const SLIP = `<svg viewBox="0 0 30 36" aria-hidden="true">
  <rect x="1.5" y="1.5" width="27" height="33" rx="3" fill="#fffaf0" stroke="#b9a88c" stroke-width="1.6"/>
  <rect x="6" y="8" width="6" height="6" rx="1.4" fill="none" stroke="#f4a340" stroke-width="1.8"/>
  <path d="M7.4 11 L8.8 12.6 L11.6 9" fill="none" stroke="#d97a12" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>
  <path d="M15 11 H24 M6 20 H24 M6 26 H19" stroke="#cdbfa8" stroke-width="2" stroke-linecap="round"/>
</svg>`;

/**
 * 담찌 catching todo slips in a basket while a capture is read. Stays mounted for the exit motion after `open`
 * turns false; click or Esc sends the capture to the background.
 */
export function DamOverlay({ open, onDismiss }: { open: boolean; onDismiss: () => void }) {
  const [mounted, setMounted] = useState(open);
  useEffect(() => {
    if (open) return setMounted(true);
    const timer = window.setTimeout(() => setMounted(false), EXIT_MS);
    return () => window.clearTimeout(timer);
  }, [open]);
  const look = usePet().looks.eaty;
  if (!open && !mounted) return null;
  return (
    <div className="dam-overlay" data-leaving={!open || undefined} role="status" aria-live="polite" onClick={onDismiss}>
      {open && <EscapeLayer onClose={onDismiss} />}
      <div className="dam-stage" aria-hidden="true">
        <div className="dam-shadow" />
        <div className="dam-body" dangerouslySetInnerHTML={{ __html: blob("eaty", look) }} />
        <div className="dam-basket" dangerouslySetInnerHTML={{ __html: BASKET_BACK }} />
        {[-1, 1].map((dir) => (
          <div key={dir} className="dam-slip" style={{ "--dir": dir } as CSSProperties}>
            <div className="dam-slip-y">
              <div className="dam-slip-card" dangerouslySetInnerHTML={{ __html: SLIP }} />
            </div>
          </div>
        ))}
        <div className="dam-basket" dangerouslySetInnerHTML={{ __html: basketFront(look.body) }} />
      </div>
      <p className="dam-label">
        할 일을 담는 중
        <span className="dam-dots" aria-hidden="true">{[0, 1, 2].map((i) => <span key={i} style={{ "--i": i } as CSSProperties}>.</span>)}</span>
      </p>
    </div>
  );
}

function EscapeLayer({ onClose }: { onClose: () => void }) {
  useLayer(onClose);
  return null;
}
