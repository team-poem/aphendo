import assert from "node:assert/strict";
import type { Capture, CaptureStatus } from "./api";
import { arrivedReviews, registrationItems, registrationProblem, reviewForm, sameReviewItems } from "./capture-review-state.ts";

const original = [
  { id: "first", selected: true, title: "  계획서 제출  ", due: null, sender: null, contact: null, method: null, detail: null, priority: 0, repeat: null },
  { id: "second", selected: false, title: "", due: "2026-12-31", detail: null, priority: 2, repeat: "monthly" as const },
];
const form = reviewForm(original);
assert.equal(form[0].due, null, "a missing deadline is kept empty, never replaced with today");
assert.equal(form[0].sender, "", "missing text is editable as an empty field");
assert.equal(registrationProblem(form), null, "missing optional fields and unchecked empty titles do not block registration");
assert.deepEqual(registrationItems(form).map((item) => item.id), ["first"], "only selected tasks are submitted");
assert.equal(registrationItems(form)[0].title, "계획서 제출");
assert.equal(registrationItems(form)[0].due, null, "registration keeps missing dates null");
form[0].title = "담당자 확인 후 제출";
form[0].due = "2027-01-08";
form[0].contact = "운영팀";
assert.equal(registrationItems(form)[0].contact, "운영팀", "edited values are used in the registration payload");
assert.equal(original[0].title, "  계획서 제출  ", "editing the form does not mutate the extracted source");
assert.equal(original[0].due, null);
assert.equal(registrationItems(form)[0].due, "2027-01-08");
form[1].selected = true;
assert.match(registrationProblem(form) ?? "", /업무내용/, "every selected task must have a title");
assert.match(registrationProblem(form.map((item) => ({ ...item, selected: false }))) ?? "", /하나 이상/, "an accidental empty submission cannot finalize the review");
assert.equal(reviewForm(form)[0].title, "담당자 확인 후 제출", "retry normalization retains the user's edits");
assert.ok(sameReviewItems(original, reviewForm(original)), "polling can recognize a saved attempt despite null/empty form normalization");
assert.ok(!sameReviewItems(original, form), "different user edits must not be mistaken for a confirmed prior save");
const pendingApproval = registrationItems(form.filter((item) => item.id === "first"));
const submittedTitle = pendingApproval[0].title;
form[0].title = "응답을 기다리는 동안 바뀐 제목";
assert.equal(pendingApproval[0].title, submittedTitle, "an ambiguous approval retries the immutable submitted values");

const timed = reviewForm([{ id: "timed", selected: true, title: "회의 참석", due: "2026-12-15", due_time: "14:00", detail: null, priority: 0, repeat: null }]);
assert.equal(timed[0].with_time, true, "시간 포함 starts checked");
assert.equal(registrationItems(timed)[0].due_time, "14:00", "the extracted time is registered");
assert.ok(!("with_time" in registrationItems(timed)[0]), "the checkbox itself is not sent");
assert.equal(registrationItems([{ ...timed[0], with_time: false }])[0].due_time, null, "unchecking registers without a time");
assert.equal(registrationItems([{ ...timed[0], due: null }])[0].due_time, null, "no date, no time");

const capture = (id: string, status: CaptureStatus): Capture => ({ id, image: `${id}.png`, status, created_at: "2026-12-11T00:00:00Z" });
const reviewing = (id: string) => capture(id, { kind: "awaiting_review" });
const start = arrivedReviews(null, [reviewing("old"), capture("done", { kind: "done", added: 1 })]);
assert.deepEqual(start.arrived, [], "reviews already waiting when the app starts are not opened");
const extracting = arrivedReviews(start.observed, [reviewing("old"), capture("new", { kind: "running" })]);
assert.deepEqual(extracting.arrived, [], "a capture still being read opens nothing");
const ready = arrivedReviews(extracting.observed, [reviewing("old"), reviewing("new")]);
assert.deepEqual(ready.arrived, ["new"], "the capture whose extraction just finished opens once");
const polled = arrivedReviews(ready.observed, [reviewing("old"), reviewing("new")]);
assert.deepEqual(polled.arrived, [], "later polls (including after the user closes the review) do not reopen it");
assert.deepEqual(arrivedReviews(null, []).arrived, [], "an empty first snapshot opens nothing");
assert.deepEqual(arrivedReviews(new Set(), [reviewing("fast")]).arrived, ["fast"], "a capture uploaded after an empty start opens when ready, even if its running phase was never polled");
const retried = arrivedReviews(arrivedReviews(polled.observed, [reviewing("old"), capture("new", { kind: "running" })]).observed, [reviewing("old"), reviewing("new")]);
assert.deepEqual(retried.arrived, ["new"], "a retried capture that reaches review again is a new result and opens again");
console.log("capture review form and arrival ok");
