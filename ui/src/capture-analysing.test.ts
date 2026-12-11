import assert from "node:assert/strict";
import type { Capture, CaptureStatus } from "./api";
import { ANALYSING_LIMIT_MS, analysing, hideAnalysing } from "./capture-analysing.ts";

const capture = (id: string, status: CaptureStatus, created_at = "2026-12-11T00:00:00Z"): Capture => ({ id, image: `${id}.png`, status, created_at });
const running = (id: string, at?: string) => capture(id, { kind: "running" }, at);

const empty = analysing(new Map(), [capture("old", { kind: "done", added: 1 }), capture("review", { kind: "awaiting_review" })], 0);
assert.equal(empty.shown, null, "finished, failed or reviewable captures show nothing");

const queued = analysing(empty.tracked, [capture("a", { kind: "queued" })], 1000);
assert.equal(queued.shown, "a", "a just-uploaded capture waiting for the analyzer is already being 담기");
const started = analysing(queued.tracked, [running("a")], 5000);
assert.equal(started.shown, "a", "queued to running keeps the same overlay");
assert.equal(started.until, 1000 + ANALYSING_LIMIT_MS, "the time limit counts from when the capture was first seen");

for (const status of [{ kind: "awaiting_review" }, { kind: "done", added: 0 }, { kind: "failed", error: "x" }] as CaptureStatus[]) {
  assert.equal(analysing(started.tracked, [capture("a", status)], 6000).shown, null, `leaving the running phase for ${status.kind} hides the overlay`);
}

const two = analysing(new Map(), [running("first", "2026-12-11T00:00:00Z"), running("second", "2026-12-11T00:00:05Z")], 0);
assert.equal(two.shown, "second", "with several captures in flight the newest one is shown");

const late = analysing(started.tracked, [running("a")], 1000 + ANALYSING_LIMIT_MS);
assert.equal(late.shown, null, "an extraction that runs past the limit stops covering the window");

const hidden = hideAnalysing(started.tracked);
assert.equal(analysing(hidden, [running("a")], 7000).shown, null, "a dismissed capture stays in the background while it runs");
const next = analysing(hidden, [running("a"), running("b", "2026-12-11T00:01:00Z")], 8000);
assert.equal(next.shown, "b", "a capture started after the dismissal shows the overlay again");

const failed = analysing(hidden, [capture("a", { kind: "failed", error: "x" })], 9000);
const retried = analysing(failed.tracked, [capture("a", { kind: "queued" })], 20_000);
assert.equal(retried.shown, "a", "retrying a failed capture is a fresh extraction and shows the overlay again");
assert.equal(retried.until, 20_000 + ANALYSING_LIMIT_MS, "the retry gets its own time limit");
console.log("capture analysing overlay state ok");
