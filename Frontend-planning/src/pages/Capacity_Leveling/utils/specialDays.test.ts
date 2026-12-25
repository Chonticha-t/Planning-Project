import test from "node:test";
import assert from "node:assert/strict";
import type { ShiftConfig } from "../types.ts";
import { dailyMcText, dateStatus, gatesOnDate, gatesOnDateText, withSpecialDay } from "./specialDays.ts";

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

test("a date is mixed when the gates or shifts differ in the day type or in the machines", () => {
  assert.equal(dateStatus("mix", undefined), "mix");
  assert.equal(dateStatus("work", "mix"), "mix", "3 MC and 5 MC are both working days");
  assert.equal(dateStatus("mix", "3 MC"), "mix", "3 MC with and without OT");
  assert.deepEqual(
    [dateStatus("off", undefined), dateStatus("work", "3 MC"), dateStatus("ot", undefined), dateStatus(undefined, "3 MC"), dateStatus(undefined, undefined)],
    ["off", "mc", "ot", "mc", null]
  );
});

test("a date the gates do not share counts the gates that have it set and names each one's value", () => {
  const plain = { mcLines: 6, specialDays: {} } as unknown as ShiftConfig;
  const both = (config: ShiftConfig) => ({ day: config, night: config });
  const gates = [
    { gate: "FVAC", shifts: both(withSpecialDay(plain, DATE, "ot", 3)) },
    { gate: "FADL", shifts: { day: withSpecialDay(plain, DATE, "off"), night: plain } },
    { gate: "FIN", shifts: both(plain) },
  ];
  const info = gatesOnDate(gates, ["day", "night"], DATE);
  assert.deepEqual(info, {
    text: "2 of 3 gates",
    set: [
      { gate: "FVAC", values: [{ shifts: ["day", "night"], text: "3 MC · OT", status: "mc" }] },
      { gate: "FADL", values: [{ shifts: ["day"], text: "Off", status: "off" }] },
    ],
    standardCount: 1,
  });
  assert.equal(gatesOnDateText(info), "FVAC: Day and Night 3 MC · OT; FADL: Day Off; Other gates (1): standard");
  const night = gatesOnDate(gates, ["night"], DATE);
  assert.deepEqual([night.text, night.set.map((g) => g.gate), night.standardCount], ["1 of 3 gates", ["FVAC"], 2]);
  const all = gatesOnDate(gates.slice(0, 2), ["day"], DATE);
  assert.deepEqual([all.text, all.standardCount], ["2 of 2 gates", 0]);
  assert.equal(gatesOnDateText(all), "FVAC: Day 3 MC · OT; FADL: Day Off");
});
