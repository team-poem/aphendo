import assert from "node:assert/strict";
import type { Capture, CaptureStatus } from "./api";
import { captureReactions, currentCaptureReaction, reactionTarget } from "./pet-capture.ts";
import { forEnabled, type Reaction } from "./pet-rules.ts";

const capture = (id: string, status: CaptureStatus): Capture => ({ id, image: `${id}.png`, status, created_at: "2026-12-09T00:00:00Z" });
const queued = capture("one", { kind: "queued" });
const running = capture("one", { kind: "running" });
const review = capture("one", { kind: "awaiting_review" });
const done = capture("one", { kind: "done", added: 2, held: 0 });
const failed = capture("one", { kind: "failed", error: "failed" });
const none = () => new Set<string>();

assert.deepEqual(captureReactions(null, [done, capture("old-failed", { kind: "failed", error: "old" })], none()), [], "opening the app cannot replay historical success or failure");
for (const current of [queued, running, review]) {
  const [reaction] = captureReactions(null, [current], none());
  assert.equal(reaction.character, "eaty", "orange dam-jji owns capture processing and review");
  assert.equal(reaction.captureId, "one");
  assert.equal(reaction.capturePhase, current.status.kind);
  assert.deepEqual(reaction.todoIds, [], "a capture message never invents a task target");
  assert.deepEqual(reactionTarget(reaction), { command: "open_capture_review", args: { captureId: "one" } });
  assert.deepEqual(captureReactions([current], [current], new Set([reaction.key])), [], "an accepted phase is announced once");
  assert.equal(captureReactions([current], [current], none()).length, 1, "a current phase not yet accepted into the bounded queue remains eligible");
}

const [waiting] = captureReactions([running], [review], none());
assert.match(waiting.line, /확인.*등록할 업무/);
assert.doesNotMatch(waiting.line, /등록했|등록 완료/, "AI extraction finishing is not task registration");
const [success] = captureReactions([review], [done], none());
assert.match(success.line, /업무 2개를 등록했어요/);
assert.equal(success.capturePhase, "done");
assert.deepEqual(captureReactions([done], [done], none()), [], "registration does not repeat on the next poll");
assert.equal(captureReactions([running], [done], none()).length, 1, "a fast review between polls still reports only the server's actual registration result");
assert.equal(captureReactions([running], [failed], none()).length, 1, "a newly failed capture can open its saved original and retry controls");

const held = capture("one", { kind: "done", added: 0, held: 3 });
const [duplicates] = captureReactions([review], [held], none());
assert.match(duplicates.line, /중복 후보 3개/);
assert.match(duplicates.line, /새로 등록한 업무는 없어요/);
assert.doesNotMatch(duplicates.line, /등록했|등록 완료/, "held duplicates are never presented as newly saved tasks");
const [mixed] = captureReactions([review], [capture("one", { kind: "done", added: 1, held: 2 })], none());
assert.match(mixed.line, /업무 1개.*중복 후보 2개/);
assert.match(captureReactions([review], [capture("one", { kind: "done", added: 0 })], none())[0].line, /등록한 업무는 없어요/);

const [processing] = captureReactions(null, [running], none());
const todoReaction: Reaction = { character: "weaty", key: "doing:todo", line: "진행 중", todoIds: ["original"] };
assert.deepEqual([processing, waiting, todoReaction].filter((item) => currentCaptureReaction(item, [review])), [waiting, todoReaction], "a queued running message is removed as soon as review is ready");
assert.equal(currentCaptureReaction(waiting, [done]), false, "a currently visible review prompt is retired after registration");
assert.equal(currentCaptureReaction(success, [running]), false, "retrying a capture invalidates an old successful stage");
assert.equal(currentCaptureReaction(waiting, []), false, "deleted captures cannot keep an active or queued notification");
assert.deepEqual(reactionTarget(todoReaction), { command: "open_pet_todos", args: { todoIds: ["original"] } }, "existing task notifications retain their exact navigation route");
assert.equal(reactionTarget({ ...todoReaction, todoIds: [] }), null, "generic messages have no arbitrary destination");
assert.deepEqual(forEnabled([waiting], { eaty: false, norty: true, weaty: true, sophie: true }), [], "disabling dam-jji silences capture notifications");
console.log("pet capture lifecycle and navigation ok");
