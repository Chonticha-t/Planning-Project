import test from "node:test";
import assert from "node:assert/strict";
import { groupRemovedNeedMoves } from "./removedNeedMoves.ts";

test("groups multiple destination due dates onto one row per SO / PO with quantities", () => {
  const result = groupRemovedNeedMoves(
    [
      { soNo: "2SG07044", poNo: "G4PO26120040", dueDate: "2026-12-22", poBal: 2548 },
      { soNo: "2SG07044", poNo: "G4PO26120040", dueDate: "2027-01-15", poBal: 6384 },
      { soNo: "2SG07045", poNo: "G4PO26120041", dueDate: "2027-01-15", poBal: 5016 },
      { soNo: "2SG07045", poNo: "G4PO26120041", dueDate: "2027-02-01", poBal: 4984 },
    ],
    ["2026-12-22", "2027-01-15", "2027-02-01"]
  );

  assert.deepEqual(result, [
    {
      soNo: "2SG07044",
      poNo: "G4PO26120040",
      targets: [
        { dueDate: "2026-12-22", poBal: 2548 },
        { dueDate: "2027-01-15", poBal: 6384 },
      ],
    },
    {
      soNo: "2SG07045",
      poNo: "G4PO26120041",
      targets: [
        { dueDate: "2027-01-15", poBal: 5016 },
        { dueDate: "2027-02-01", poBal: 4984 },
      ],
    },
  ]);
});

test("falls back to movedToDates when moves is absent", () => {
  const result = groupRemovedNeedMoves(undefined, ["2027-01-15", "2026-12-22"]);
  assert.deepEqual(result, [
    {
      soNo: "",
      poNo: "",
      targets: [{ dueDate: "2026-12-22" }, { dueDate: "2027-01-15" }],
    },
  ]);
});

test("sums duplicate due dates within the same SO / PO and orders groups by earliest target", () => {
  const result = groupRemovedNeedMoves(
    [
      { soNo: "2SG07045", poNo: "PO-B", dueDate: "2027-02-01", poBal: 100 },
      { soNo: "2SG07044", poNo: "PO-A", dueDate: "2027-01-10", poBal: 200 },
      { soNo: "2SG07044", poNo: "PO-A", dueDate: "2027-01-10", poBal: 50 },
    ],
    []
  );
  assert.deepEqual(result, [
    { soNo: "2SG07044", poNo: "PO-A", targets: [{ dueDate: "2027-01-10", poBal: 250 }] },
    { soNo: "2SG07045", poNo: "PO-B", targets: [{ dueDate: "2027-02-01", poBal: 100 }] },
  ]);
});
