import test from "node:test";
import assert from "node:assert/strict";
import { mcTypesLabel, mcTypesOf, sameMcTypes, sumMcTypes, withMcType } from "./mcTypes.ts";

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
