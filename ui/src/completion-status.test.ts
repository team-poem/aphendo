import assert from "node:assert/strict";
import { completionStatus } from "./completion-status.ts";

const originalTimezone = process.env.TZ;
try {
  // Date-only due dates must use the user's local day, including near midnight on either side of UTC.
  for (const timezone of ["UTC", "Asia/Seoul", "America/Los_Angeles"]) {
    process.env.TZ = timezone;
    for (const hour of [0, 23]) {
      const now = new Date(2026, 11, 9, hour, 59);
      for (const started_at of [null, "2026-12-08T10:00:00Z"]) {
        for (const due of [null, "2026-12-08", "2026-12-09", "2026-12-10"]) {
          assert.equal(completionStatus({ done: true, due, started_at }, now), "done", "completion wins over a passed deadline and progress");
          assert.equal(completionStatus({ done: false, due, started_at }, now), due === "2026-12-08" ? "overdue" : started_at ? "started" : "waiting", `${timezone}: local ${hour}:59, due ${due}, started ${!!started_at}`);
        }
      }
    }
  }
  const yearBoundary = new Date(2027, 0, 1, 0, 1);
  assert.equal(completionStatus({ done: false, due: "2026-12-31" }, yearBoundary), "overdue", "previous-year deadlines become overdue at local midnight");
  for (const due of ["", "invalid", "2026-02-30", "2026-1-1"]) {
    assert.equal(completionStatus({ done: false, due }, yearBoundary), "waiting", "invalid deadlines cannot fabricate an overdue state");
  }
  assert.equal(completionStatus({ done: false, started_at: "" }, yearBoundary), "waiting", "an empty progress timestamp means not started");
} finally {
  if (originalTimezone === undefined) delete process.env.TZ;
  else process.env.TZ = originalTimezone;
}
console.log("completion status precedence and local dates ok");
