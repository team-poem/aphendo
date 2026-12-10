import { CompletionMark } from "./brand-mark";
import { COMPLETION_LABEL, type CompletionStatus } from "./completion-status";
import { usePet } from "./use-pet";

const Glyph = ({ status }: { status: CompletionStatus }) => (
  <span
    title={COMPLETION_LABEL[status]}
    className="anim-pop pointer-events-none inline-block size-4 [&>svg]:size-full"
  ><CompletionMark size={16} status={status} /></span>
);

/** Optional corner status follows the same faceless shape and overdue precedence as the task checkbox. */
export function MiniGlyphs({ late, doing }: { late: boolean; doing: boolean }) {
  const { extras, characters } = usePet();
  if (!extras.miniGlyphs) return null;
  const showLate = late && characters.norty;
  const showDoing = !late && doing && characters.weaty;
  if (!showLate && !showDoing) return null;
  return (
    <span className="absolute bottom-0.5 right-1 flex gap-0.5">
      {showDoing && <Glyph status="started" />}
      {showLate && <Glyph status="overdue" />}
    </span>
  );
}
