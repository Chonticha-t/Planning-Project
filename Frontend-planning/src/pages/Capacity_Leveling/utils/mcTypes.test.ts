import test from "node:test";
import assert from "node:assert/strict";
import { mcTypesLabel, mcTypesOf, sameMcTypes, shiftUse, sumMcTypes, withMcType } from "./mcTypes.ts";

test("only AT-FVAC takes MC per machine type", () => {
  assert.deepEqual(mcTypesOf("AT-FVAC")?.map((type) => type.key), ["Q", "P"]);
  assert.equal(mcTypesOf("FVAC"), null);
});

test("editing a type count sets MC to the sum of the types", () => {
  const q = withMcType("AT-FVAC", null, "Q", 4);
  assert.deepEqual(q, { mcTypes: { Q: 4, P: null }, mcLines: 4 });
  const both = withMcType("AT-FVAC", q.mcTypes, "P", 9);
  assert.deepEqual(both, { mcTypes: { Q: 4, P: 9 }, mcLines: 13 });
  // Clearing every type leaves MC unset.
  assert.deepEqual(withMcType("AT-FVAC", { Q: 4, P: null }, "Q", null), { mcTypes: null, mcLines: null });
});

test("type counts compare and print in type order whatever the stored key order", () => {
  assert.equal(sumMcTypes({ P: 9, Q: 4 }), 13);
  assert.equal(sumMcTypes(null), null);
  assert.equal(sameMcTypes({ P: 9, Q: 4 }, { Q: 4, P: 9 }), true);
  assert.equal(sameMcTypes({ Q: 4, P: 9 }, { Q: 4, P: 8 }), false);
  assert.equal(sameMcTypes(null, undefined), true);
  assert.equal(mcTypesLabel("AT-FVAC", { P: 9, Q: 4 }), "Q 4 · P 9");
  assert.equal(mcTypesLabel("AT-FVAC", null), null);
  assert.equal(mcTypesLabel("FADL", { Q: 1 }), null);
});

test("a shift is as full as its fullest machine type, and a dropped lot has only its own type's time", () => {
  const typed = { open: true, otOn: false, capacityMin: 5785, mcTypeCapacityMin: { Q: 1780, P: 4005 } };
  const q = (min: number) => ({ mcType: "Q", min });
  assert.equal(shiftUse(typed, [q(1187.63)]).pct, 67);
  // Lots of no type count only toward the whole shift.
  assert.equal(shiftUse(typed, [q(178), { mcType: null, min: 5000 }]).pct, 90);
  const drop = shiftUse(typed, [q(1700)], [q(505)]);
  assert.deepEqual([drop.leftMin, drop.overMin, drop.pct], [80, 425, 124]);
  assert.equal(shiftUse(typed, [q(1700)], [{ mcType: "P", min: 505 }]).overMin, 0);
  // A type with no machine in the shift has no time at all.
  assert.equal(shiftUse({ ...typed, mcTypeCapacityMin: { Q: 0, P: 5785 } }, [], [q(100)]).overMin, 100);
});

test("a gate without machine types keeps one % for the whole shift", () => {
  const whole = { open: true, otOn: false, capacityMin: 1000 };
  const use = shiftUse(whole, [{ min: 400 }], [{ min: 700 }]);
  assert.deepEqual([use.pct, use.leftMin, use.overMin], [110, 600, 100]);
  assert.equal(shiftUse({ ...whole, capacityMin: 0 }, []).pct, null);
  assert.equal(shiftUse(undefined, []).pct, null);
});
