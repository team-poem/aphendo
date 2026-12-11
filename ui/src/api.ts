// The Tauri webview serves the UI from its own origin; the browser and Vite dev share /api.
export const API =
  location.protocol === "tauri:" || location.hostname === "tauri.localhost" ? "http://127.0.0.1:47321" : "";

export type CaptureStatus = { kind: "queued" } | { kind: "running" } | { kind: "awaiting_review" } | { kind: "done"; added: number; held?: number } | { kind: "failed"; error: string };
export type CaptureReviewItem = { id: string; selected: boolean; title: string; due: string | null; due_time?: string | null; /** Form-only 시간 포함 checkbox; never sent. */ with_time?: boolean; sender?: string | null; contact?: string | null; method?: string | null; detail: string | null; priority: number; repeat: "weekly" | "monthly" | null };
export type CaptureReview = { revision: string; items: CaptureReviewItem[] };
export type CaptureRegistrationResult = { added: number; held: number; todo_ids: string[]; pending_ids: string[] };
export type Capture = { id: string; image: string; status: CaptureStatus; created_at: string; review?: CaptureReview | null };
export type TrashItem = {
  id: string;
  kind: "todo" | "capture" | "call";
  title: string;
  deleted_at: string;
  deleted_by: string;
  original_location: string;
  related_count: number;
};
export type TrashHistory = {
  entity_id: string;
  kind: "todo" | "capture" | "call";
  action: "deleted" | "restored";
  at: string;
  actor: string;
};
// Bypass images cached indefinitely by versions before permanent deletion existed.
export const imageUrl = (id: string) => `${API}/api/captures/${id}/image?v=trash-1`;
/** A project task that came back outside its project, because the project, its stage or its period no longer takes it. */
export type RestoreResult = { count: number; outside_project: { id: string; title: string; project: string }[] };

export type CallNote = { id: string; who: string; memo: string; created_at: string; /** The todo this memo was linked to. */ todo_id?: string | null };
