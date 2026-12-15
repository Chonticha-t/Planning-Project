import test from "node:test";
import assert from "node:assert/strict";
import type { LotRouting } from "../hooks/useLotRouting.ts";
import { routeBadge } from "./routeBadge.ts";

const base: LotRouting = { key: "k", status: "no_wip", current: null, observed: null, steps: [] };

test("a lot still before the displayed routing shows where it is", () => {
  const route = { ...base, status: "outside_displayed_routing", observed: { process: "SCHS2", factory: "K1", enteredAt: null } };
  assert.deepEqual(routeBadge(route, false, false), { tone: "before", label: "SCHS2", prefix: "K1" });
  assert.deepEqual(routeBadge({ ...route, observed: { process: null, enteredAt: null } }, false, false), { tone: "before", label: "Before route" });
});

test("matched, data conflicts and missing positions get their own labels", () => {
  const matched = { ...base, status: "matched", current: { seq: 1, process: "FSTH2", gate: "FVAC", stepInGate: 1, totalInGate: 2, enteredAt: null } };
  assert.deepEqual(routeBadge(matched, false, false), { tone: "at", label: "FSTH2" });
  assert.deepEqual(routeBadge({ ...base, status: "ambiguous" }, false, false), { tone: "check", label: "Check position" });
  assert.deepEqual(routeBadge(base, false, false), { tone: "none", label: "Not in WIP" });
  assert.deepEqual(routeBadge(undefined, false, false), { tone: "none", label: "Position unknown" });
  assert.equal(routeBadge(undefined, true, false).label, "Loading…");
  assert.equal(routeBadge(undefined, false, true).label, "Routing unavailable");
});
