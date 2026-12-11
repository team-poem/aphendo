import assert from "node:assert/strict";
import { reactionTarget } from "./pet-capture.ts";
import { updateReaction } from "./pet-rules.ts";

const TODAY = "2026-12-11";
const all = { eaty: true, norty: true, weaty: true, sophie: true };
const none = () => new Set<string>();

assert.equal(updateReaction(null, TODAY, none(), all), null, "no newer release, nothing to say");

const notice = updateReaction("0.2.40", TODAY, none(), all)!;
assert.deepEqual(notice, { character: "sophie", key: "update:0.2.40:2026-12-11", line: "새 버전 v0.2.40 나왔어요! 눌러서 업데이트", todoIds: [], action: "update" });
assert.deepEqual(reactionTarget(notice), { command: "open_update", args: {} }, "clicking opens the update section, not a task");

assert.equal(updateReaction("0.2.40", TODAY, new Set([notice.key]), all), null, "announced once per version per day");
assert.equal(updateReaction("0.2.40", "2026-12-12", new Set([notice.key]), all)?.key, "update:0.2.40:2026-12-12", "repeats the next day while still not installed");
assert.equal(updateReaction("0.2.41", TODAY, new Set([notice.key]), all)?.line, "새 버전 v0.2.41 나왔어요! 눌러서 업데이트", "a newer release is announced the same day");

assert.equal(updateReaction("0.2.40", TODAY, none(), { ...all, sophie: false })?.character, "eaty", "a hidden sophie hands the notice to the next shown character");
assert.equal(updateReaction("0.2.40", TODAY, none(), { eaty: false, norty: true, weaty: true, sophie: false })?.character, "weaty", "blunt norty speaks only when nobody else is shown");
assert.equal(updateReaction("0.2.40", TODAY, none(), { eaty: false, norty: true, weaty: false, sophie: false })?.character, "norty");
assert.equal(updateReaction("0.2.40", TODAY, none(), { eaty: false, norty: false, weaty: false, sophie: false }), null, "no shown character, no notice");
console.log("pet update notice ok");
