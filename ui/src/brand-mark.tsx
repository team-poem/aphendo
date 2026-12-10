import type { InputHTMLAttributes } from "react";
import { cn } from "@/lib/utils";
import { MOCHI_BODY, MOCHI_CHECK, MOCHI_CHECK_COLOR, MOCHI_COLORS } from "./brand-geometry";
import { COMPLETION_LABEL, type CompletionStatus } from "./completion-status";

/** App branding uses the approved pink Sophie artwork, separately from task status. */
export function BrandMark({ size = 24, className }: { size?: number; className?: string }) {
  return <img src="/aphendo.svg" width={size} height={size} className={cn("shrink-0", className)} alt="" aria-hidden="true" draggable={false} />;
}

export function CompletionMark({ size = 20, status = "done", className, decorative = false }: {
  size?: number;
  status?: CompletionStatus;
  className?: string;
  decorative?: boolean;
}) {
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" fill="none" className={cn("shrink-0", className)}
      role={decorative ? undefined : "img"} aria-hidden={decorative || undefined} aria-label={decorative ? undefined : COMPLETION_LABEL[status]} focusable="false">
      {!decorative && <title>{COMPLETION_LABEL[status]}</title>}
      <path d={MOCHI_BODY} fill={MOCHI_COLORS[status]} />
      {status === "done" && <path d={MOCHI_CHECK} stroke={MOCHI_CHECK_COLOR} strokeWidth="4.3" strokeLinecap="round" strokeLinejoin="round" />}
    </svg>
  );
}

type CompletionCheckboxProps = Omit<InputHTMLAttributes<HTMLInputElement>, "type" | "size"> & {
  size?: number;
  status?: CompletionStatus;
};

/** Keep the native checkbox for Space, focus, form behavior and checked-state announcements. */
export function CompletionCheckbox({ size = 20, status = "waiting", className, disabled, ...props }: CompletionCheckboxProps) {
  const openStatus = status === "done" ? "waiting" : status;
  const current = (props.checked ?? props.defaultChecked) ? "done" : openStatus;
  const label = props["aria-label"] ?? (current === "done" ? "완료 해제" : "완료");
  const description = `상태: ${COMPLETION_LABEL[current]}`;
  return (
    <span className={cn("relative inline-flex shrink-0 align-middle", disabled && "opacity-40", className)} style={{ width: size, height: size }}>
      <input {...props} aria-label={`${label} · ${description}`} title={props.title ? `${props.title} · ${description}` : description} disabled={disabled} type="checkbox" className="peer absolute inset-0 z-10 m-0 h-full w-full cursor-pointer opacity-0 disabled:cursor-not-allowed" />
      <span className="pointer-events-none peer-checked:hidden"><CompletionMark size={size} status={openStatus} decorative /></span>
      <span className="pointer-events-none hidden peer-checked:block"><CompletionMark size={size} status="done" decorative /></span>
      <span aria-hidden="true" className="pointer-events-none absolute -inset-1 rounded-md peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-orange-500" />
    </span>
  );
}
