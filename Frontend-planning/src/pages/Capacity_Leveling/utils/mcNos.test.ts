import test from "node:test";
import assert from "node:assert/strict";
import { fitMcNos, machinesOfGate, mcSlotCount, sameMcNos, toggleMcNo } from "./mcNos.ts";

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

test("clicking a machine adds it while MC has room, and clicking a chosen one removes it", () => {
  assert.deepEqual(toggleMcNo(null, "V-01", 3), ["V-01"]);
  assert.deepEqual(toggleMcNo(["V-01"], "V-03", 3), ["V-01", "V-03"]);
  assert.deepEqual(toggleMcNo(["V-01", "V-02", "V-03"], "V-01", 3), ["V-02", "V-03"]);
  assert.equal(toggleMcNo(["V-01"], "V-01", 3), null);
  // Every MC already has a machine: another is not added.
  assert.deepEqual(toggleMcNo(["V-01", "V-02"], "V-09", 2), ["V-01", "V-02"]);
  assert.equal(toggleMcNo(null, "V-01", 0), null);
});

test("machine lists compare in order, with null and empty the same", () => {
  assert.ok(sameMcNos(null, []));
  assert.ok(sameMcNos(["V-01", "V-02"], ["V-01", "V-02"]));
  assert.ok(!sameMcNos(["V-01", "V-02"], ["V-02", "V-01"]));
});

test("each gate offers only its own machines", () => {
  const machines = [
    { mcNo: "V-01", mcType: "Q", gate: "AT-FVAC" },
    { mcNo: "A-01", mcType: null, gate: "FADL" },
  ];
  assert.deepEqual(machinesOfGate(machines, "AT-FVAC").map((m) => m.mcNo), ["V-01"]);
  assert.deepEqual(machinesOfGate(machines, "FIN"), []);
});
