import test from "node:test";
import assert from "node:assert/strict";
import { fitMcNos, fitMcNosByType, machineTypeKey, machinesOfGate, mcLimit, mcLimitText, mcSlotCount, sameMcNos, toggleMcNoInGroup, pickMcNo, machineFieldLabel } from "./mcNos.ts";

test("a shift shows one machine slot per MC, and none without MC", () => {
  assert.equal(mcSlotCount(3), 3);
  assert.equal(mcSlotCount(0), 0);
  assert.equal(mcSlotCount(null), 0);
});

test("lowering MC drops the machines past it", () => {
  assert.deepEqual(fitMcNos(["V-01", "V-02", "V-03"], 2), ["V-01", "V-02"]);
  assert.equal(fitMcNos(["V-01"], 0), null);
  assert.equal(fitMcNos(null, 3), null);
});

test("machine lists compare in order, with null and empty the same", () => {
  assert.ok(sameMcNos(null, []));
  assert.ok(sameMcNos(["V-01", "V-02"], ["V-01", "V-02"]));
  assert.ok(!sameMcNos(["V-01", "V-02"], ["V-02", "V-01"]));
});

test("a Custom MC is at most the machines the gate really has", () => {
  const machine = (mcNo: string, gate: string, mcType: string | null = null) => ({ mcNo, mcType, gate });
  const machines = [
    machine("D-1", "AT-FVAC", "Q-CURE"), machine("D-2", "AT-FVAC", "Q-CURE"), machine("F-1", "AT-FVAC", "P-TYPE"),
    machine("L-1", "AT-FADL"), machine("L-2", "AT-FADL"), machine("N-1", "NON-FADL"),
  ];
  const [q, p] = [{ key: "Q", label: "Q-Cure" }, { key: "P", label: "P Type" }];
  assert.deepEqual(mcLimit(machines, ["AT-FVAC"], q), { gate: "AT-FVAC", count: 2, type: "Q-Cure" });
  assert.equal(mcLimit(machines, ["AT-FVAC"], p)?.count, 1);
  // A machine of no known type may run either.
  assert.equal(mcLimit([...machines, machine("X-1", "AT-FVAC")], ["AT-FVAC"], p)?.count, 2);
  assert.deepEqual(mcLimit(machines, ["AT-FADL"]), { gate: "AT-FADL", count: 2 });
  // One count for several gates follows the gate with the fewest; a gate with no machine listed has no limit.
  assert.deepEqual(mcLimit(machines, ["FVAC", "AT-FADL", "NON-FADL"]), { gate: "NON-FADL", count: 1 });
  assert.equal(mcLimit(machines, ["FVAC", "FIN"]), null);
  assert.equal(mcLimit([], ["AT-FVAC"], q), null);

  assert.equal(mcLimitText({ gate: "AT-FVAC", count: 4, type: "Q-Cure" }), "AT-FVAC has only 4 Q-Cure machines.");
  assert.equal(mcLimitText({ gate: "NON-FADL", count: 1 }), "NON-FADL has only 1 machine.");
});

test("each gate offers only its own machines", () => {
  const machines = [
    { mcNo: "V-01", mcType: "Q", gate: "AT-FVAC" },
    { mcNo: "A-01", mcType: null, gate: "FADL" },
  ];
  assert.deepEqual(machinesOfGate(machines, "AT-FVAC").map((m) => m.mcNo), ["V-01"]);
  assert.deepEqual(machinesOfGate(machines, "FIN"), []);
});

const typed = [
  { mcNo: "V-01", mcType: "Q", gate: "AT-FVAC" },
  { mcNo: "V-02", mcType: "q-cure", gate: "AT-FVAC" },
  { mcNo: "V-03", mcType: "P TYPE", gate: "AT-FVAC" },
  { mcNo: "V-04", mcType: "P", gate: "AT-FVAC" },
  { mcNo: "V-05", mcType: "X", gate: "AT-FVAC" },
];

test("a machine's mc_type maps to the type key it equals or starts with, ignoring case", () => {
  assert.equal(machineTypeKey("Q", ["Q", "P"]), "Q");
  assert.equal(machineTypeKey(" q-cure ", ["Q", "P"]), "Q");
  assert.equal(machineTypeKey("P TYPE", ["Q", "P"]), "P");
  assert.equal(machineTypeKey("X", ["Q", "P"]), null);
  assert.equal(machineTypeKey(null, ["Q", "P"]), null);
});

test("lowering a type's count drops that type's last machines only", () => {
  const list = ["V-01", "V-03", "V-02", "V-04"];
  assert.deepEqual(fitMcNosByType(list, 3, typed, { Q: 1, P: 2 }), ["V-01", "V-03", "V-04"]);
  assert.deepEqual(fitMcNosByType(list, 2, typed, { Q: 2, P: 0 }), ["V-01", "V-02"]);
  // A machine of no type, or one no longer listed, is kept while MC has room.
  assert.deepEqual(fitMcNosByType(["V-05", "Z-99", "V-01"], 2, typed, { Q: 1, P: 1 }), ["V-05", "Z-99"]);
  assert.equal(fitMcNosByType(["V-01"], 0, typed, { Q: 0, P: 0 }), null);
});

test("a type's picker adds while that type and MC both have room", () => {
  const q = ["V-01", "V-02"];
  assert.deepEqual(toggleMcNoInGroup(null, "V-01", 3, q, 1), ["V-01"]);
  // Q is full at 1, even though MC has room.
  assert.deepEqual(toggleMcNoInGroup(["V-01"], "V-02", 3, q, 1), ["V-01"]);
  // MC is full, even though Q has room.
  assert.deepEqual(toggleMcNoInGroup(["V-03", "V-01"], "V-02", 2, q, 2), ["V-03", "V-01"]);
  assert.deepEqual(toggleMcNoInGroup(["V-03", "V-01"], "V-01", 2, q, 2), ["V-03"]);
  assert.equal(toggleMcNoInGroup(["V-01"], "V-01", 2, q, 2), null);
});

test("where machines set MC, clicking adds or removes with no limit", () => {
  assert.deepEqual(pickMcNo(null, "V-01"), ["V-01"]);
  assert.deepEqual(pickMcNo(["V-01"], "V-02"), ["V-01", "V-02"]);
  assert.equal(pickMcNo(["V-01"], "V-01"), null);
});

test("the machine field names the count, and the MC when it differs", () => {
  assert.equal(machineFieldLabel(4, 4), "4 machines");
  assert.equal(machineFieldLabel(1, 1), "1 machine");
  assert.equal(machineFieldLabel(0, 0), "Choose machines…");
  assert.equal(machineFieldLabel(0, null), "Choose machines…");
  assert.equal(machineFieldLabel(0, 4), "4 MC · no machines chosen");
  assert.equal(machineFieldLabel(2, 4), "2 machines · 4 MC");
});
