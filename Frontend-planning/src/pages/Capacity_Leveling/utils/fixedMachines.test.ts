import test from "node:test";
import assert from "node:assert/strict";
import type { CapacityDay } from "../types";
import { checkFixedMachineStatus } from "./fixedMachines.ts";

const capDay = (
  day: Partial<CapacityDay["shifts"]["day"]> = {},
  night: Partial<CapacityDay["shifts"]["night"]> = {},
  off = false
): CapacityDay => ({
  off,
  hasOt: false,
  capacityMin: off ? 0 : 930,
  shifts: {
    day: { open: !off, otOn: false, capacityMin: off ? 0 : 465, ...day },
    night: { open: !off, otOn: false, capacityMin: off ? 0 : 465, ...night },
  },
});

test("checkFixedMachineStatus returns null when a product has no fixed machines", () => {
  assert.equal(checkFixedMachineStatus(null, capDay()), null);
  assert.equal(checkFixedMachineStatus([], capDay()), null);
});

test("explicit open shift machines match fixed machines -> ok; missing on all open shifts -> closed", () => {
  const open = checkFixedMachineStatus(
    ["D-13-64", "D-13-65"],
    capDay({ mcNos: ["D-13-64", "F-49-35"] }, { mcNos: ["D-13-65"] }),
    "day"
  );
  assert.equal(open?.status, "ok");
  assert.deepEqual(open?.openMcNos, ["D-13-64", "D-13-65"]);

  const closed = checkFixedMachineStatus(
    ["D-13-64", "D-13-65"],
    capDay({ mcNos: ["F-49-35", "F-49-36"] }, { mcNos: ["F-49-35"] }),
    "day"
  );
  assert.equal(closed?.status, "closed");
  assert.deepEqual(closed?.openMcNos, []);
  assert.deepEqual(closed?.closedShifts, ["day", "night"]);
});

test("unconstrained shifts (mcNos: null) never raise false alarms; partial shift closure warns cleanly", () => {
  // Neither shift picked specific mc_nos -> unconstrained -> ok.
  const unconstrained = checkFixedMachineStatus(["D-13-64"], capDay({ mcNos: null }, { mcNos: null }), "day");
  assert.equal(unconstrained?.status, "ok");

  // Day picked machines without D-13-64; Night is unconstrained (mcNos: null).
  const dayCap = capDay({ mcNos: ["F-49-35"] }, { mcNos: null });
  assert.equal(checkFixedMachineStatus(["D-13-64"], dayCap, "day")?.status, "shift_closed");
  assert.equal(checkFixedMachineStatus(["D-13-64"], dayCap, "night")?.status, "partial");

  // Gate off day -> closed.
  assert.equal(checkFixedMachineStatus(["D-13-64"], capDay({}, {}, true), "day")?.status, "closed");
});
