import type { Capture } from "./api";
import type { Reaction } from "./pet-rules";

const activePhase = (capture: Capture) => ["queued", "running", "awaiting_review"].includes(capture.status.kind);

/** A first snapshot may explain current work, but never celebrates historical registrations. */
export function captureReactions(prev: readonly Capture[] | null, next: readonly Capture[], seen: ReadonlySet<string>): Reaction[] {
  const previous = new Map(prev?.map((capture) => [capture.id, capture]) ?? []);
  const out: Reaction[] = [];
  for (const capture of next) {
    const phase = capture.status.kind;
    const key = `capture:${capture.id}:${phase}`;
    if (seen.has(key) || (!prev && !activePhase(capture)) || (!activePhase(capture) && previous.get(capture.id)?.status.kind === phase)) continue;
    let line: string;
    switch (capture.status.kind) {
      case "queued": line = "캡처를 받았어요. 읽을 차례를 기다리고 있어요."; break;
      case "running": line = "캡처를 읽고 업무를 정리하고 있어요."; break;
      case "awaiting_review": line = "읽은 내용을 확인해 주세요. 등록할 업무를 골라 주세요."; break;
      case "failed": line = "캡처를 읽지 못했어요. 눌러서 확인해 주세요."; break;
      case "done": {
        const { added, held = 0 } = capture.status;
        line = added > 0
          ? `업무 ${added}개를 등록했어요.${held > 0 ? ` 중복 후보 ${held}개는 확인을 기다리고 있어요.` : ""}`
          : held > 0
            ? `중복 후보 ${held}개를 확인해 주세요. 새로 등록한 업무는 없어요.`
            : "이번 캡처에서 등록한 업무는 없어요.";
        break;
      }
    }
    out.push({ character: "eaty", key, line, todoIds: [], captureId: capture.id, capturePhase: phase });
  }
  return out;
}

/** A newer capture phase (or deletion) invalidates both queued and currently visible older messages. */
export function currentCaptureReaction(reaction: Reaction, captures: readonly Capture[]): boolean {
  if (!reaction.captureId) return true;
  const capture = captures.find((item) => item.id === reaction.captureId);
  return !!capture && capture.status.kind === reaction.capturePhase;
}

export function reactionTarget(reaction: Reaction): { command: string; args: object } | null {
  if (reaction.action === "update") return { command: "open_update", args: {} };
  if (reaction.captureId) return { command: "open_capture_review", args: { captureId: reaction.captureId } };
  if (reaction.todoIds.length) return { command: "open_pet_todos", args: { todoIds: reaction.todoIds } };
  return null;
}
