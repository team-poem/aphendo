import assert from "node:assert/strict";
import { placeDone } from "./weekly-done.ts";

const a = { id: "a", title: "예산 보고" }, b = { id: "b", title: "교육 이수" };
assert.deepEqual(placeDone([], [], [a, b]), { lines: ["예산 보고", "교육 이수"], placed: ["a", "b"] });
assert.deepEqual(placeDone(["예산 보고 완료함"], ["a"], [a, b]), { lines: ["예산 보고 완료함", "교육 이수"], placed: ["a", "b"] }, "a reworded line stays and is not added again");
assert.equal(placeDone([], ["a", "b"], [a, b]), null, "a line the user deleted does not come back");
assert.deepEqual(placeDone(["AI가 쓴 문장"], undefined, [a]), { lines: ["AI가 쓴 문장"], placed: ["a"] }, "an older report keeps its sentences");
assert.deepEqual(placeDone([], undefined, [a]), { lines: ["예산 보고"], placed: ["a"] });
console.log("weekly done ok");
