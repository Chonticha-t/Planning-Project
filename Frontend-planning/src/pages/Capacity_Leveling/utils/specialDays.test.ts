import test from "node:test";
import assert from "node:assert/strict";
import type { ShiftConfig } from "../types.ts";
import { dailyMcText, dateStatus, withSpecialDay } from "./specialDays.ts";

const DATE = "2026-12-25";
const shift = { mcLines: 13, mcTypes: { Q: 4, P: 9 }, specialDays: { "2026-12-24": "ot" } } as unknown as ShiftConfig;

test("a Daily MC per machine type is stored with its sum; other dates and the standard stay", () => {
  const next = withSpecialDay(shift, DATE, "work", { Q: 3, P: 9 });
  assert.deepEqual(next.specialDays, { "2026-12-24": "ot", [DATE]: "work" });
  assert.deepEqual(next.specialMc, { [DATE]: 12 });
  assert.deepEqual(next.specialMcTypes, { [DATE]: { Q: 3, P: 9 } });
  assert.deepEqual(next.mcTypes, { Q: 4, P: 9 });
  assert.deepEqual(shift.specialDays, { "2026-12-24": "ot" }, "the draft before the change is not touched");
});

test("a plain Daily MC stores only the count", () => {
  const next = withSpecialDay(shift, DATE, "ot", 5);
  assert.deepEqual([next.specialMc, next.specialMcTypes], [{ [DATE]: 5 }, {}]);
});

test("Open OT and Normal keep the date's machines; Day off and Clear drop them with their types", () => {
  const typed = withSpecialDay(shift, DATE, "work", { Q: 3, P: 9 });
  const ot = withSpecialDay(typed, DATE, "ot");
  assert.deepEqual([ot.specialDays[DATE], ot.specialMc, ot.specialMcTypes], ["ot", { [DATE]: 12 }, { [DATE]: { Q: 3, P: 9 } }]);
  for (const day of ["off", null] as const) {
    const next = withSpecialDay(typed, DATE, day);
    assert.equal(next.specialDays[DATE], day ?? undefined);
    assert.deepEqual([next.specialMc, next.specialMcTypes], [{}, {}]);
  }
});

test("the calendar names the count per type, so Q 3 · P 9 and Q 4 · P 8 are not the same 12 MC", () => {
  assert.equal(dailyMcText("AT-FVAC", withSpecialDay(shift, DATE, "work", { Q: 3, P: 9 }), DATE), "Q 3 · P 9");
  assert.equal(dailyMcText("AT-FVAC", withSpecialDay(shift, DATE, "work", { Q: 0, P: 0 }), DATE), "Q 0 · P 0");
  assert.equal(dailyMcText("AT-FADL", withSpecialDay(shift, DATE, "work", 5), DATE), "5 MC");
  assert.equal(dailyMcText("AT-FVAC", shift, DATE), undefined);
});

test("a date is mixed when Day and Night differ in the day type or in the machines", () => {
  assert.equal(dateStatus("mix", undefined), "mix");
  assert.equal(dateStatus("work", "mix"), "mix", "3 MC and 5 MC are both working days");
  assert.equal(dateStatus("mix", "3 MC"), "mix", "3 MC with and without OT");
  assert.deepEqual(
    [dateStatus("off", undefined), dateStatus("work", "3 MC"), dateStatus("ot", undefined), dateStatus(undefined, "3 MC"), dateStatus(undefined, undefined)],
    ["off", "mc", "ot", "mc", null]
  );
});
