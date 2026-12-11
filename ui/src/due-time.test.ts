import assert from "node:assert/strict";
import { dueWithTime, savedDueTime } from "./due-time.ts";

assert.equal(savedDueTime("2026-12-15", "14:00", true), "14:00", "a checked time on a dated todo is saved");
assert.equal(savedDueTime("2026-12-15", "14:00", false), null, "unchecking 시간 포함 saves without a time");
assert.equal(savedDueTime("2026-12-15", "", true), null, "a checked but empty time saves without a time");
assert.equal(savedDueTime("", "14:00", true), null, "a time without a date is not saved");
assert.equal(savedDueTime(null, "14:00", true), null);
assert.equal(dueWithTime("2026-12-15", "14:00"), "2026-12-15 14:00");
assert.equal(dueWithTime("2026-12-15", null), "2026-12-15");
console.log("due time ok");
