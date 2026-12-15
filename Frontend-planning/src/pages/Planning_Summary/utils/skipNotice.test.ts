/// <reference types="node" />
import test from "node:test";
import assert from "node:assert/strict";
import { assignRemovalNotice, skipSuccessMessage } from "./skipNotice.ts";

test("assignRemovalNotice warns only when the lot has an Assign Due", () => {
  assert.equal(assignRemovalNotice("2026-11-25"), "This also removes Assign Due to 25/11/2026.");
  assert.equal(assignRemovalNotice(null), null);
  assert.equal(assignRemovalNotice(undefined), null);
  assert.equal(assignRemovalNotice(""), null);
});

test("skipSuccessMessage names the new due date and a removed Assign Due", () => {
  assert.equal(
    skipSuccessMessage("LOT-1", "2026-11-20", "2026-11-25", null),
    "Skipped Lot LOT-1 from 20/11/2026 to Due Date 25/11/2026",
  );
  assert.equal(
    skipSuccessMessage("LOT-1", "2026-11-20", null, null),
    "Skipped Lot LOT-1 (20/11/2026) — waiting for next Due Date",
  );
  assert.equal(
    skipSuccessMessage("LOT-1", "2026-11-20", "2026-11-25", "2026-11-20"),
    "Skipped Lot LOT-1 from 20/11/2026 to Due Date 25/11/2026. Assign Due to 20/11/2026 removed.",
  );
});
