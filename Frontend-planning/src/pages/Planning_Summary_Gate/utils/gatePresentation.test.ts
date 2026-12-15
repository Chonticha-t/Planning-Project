import test from "node:test";
import assert from "node:assert/strict";
import { formatGateName, formatGateTransition, formatLotLocation } from "./gatePresentation.ts";
import { FPC_AUTO_GATES, FPC_NON_GATES, fpcLineOf, gateInCategory, matchesGateCategory } from "./gateUnits.ts";

test("gate labels ignore case, surrounding spaces and non-breaking spaces", () => {
  assert.equal(formatGateName("FVAC"), "VAC");
  assert.equal(formatGateName(" fadl "), "LAM");
  assert.equal(formatGateName(" at-fvac "), "VAC (AUTO)");
  assert.equal(formatGateName("MMOT1"), "MOT");
  assert.equal(formatGateName("MBLK1"), "MBLK");
});

test("unknown gates keep their own name and empty values become an empty label", () => {
  assert.equal(formatGateName("FIN"), "FIN");
  assert.equal(formatGateName("NEW-GATE"), "NEW-GATE");
  for (const value of [null, undefined, "", "   "]) assert.equal(formatGateName(value), "");
});

test("every FPC-AUTO gate has an AUTO label that differs from its GEN twin", () => {
  for (const gate of FPC_AUTO_GATES) {
    const auto = formatGateName(gate);
    const gen = formatGateName(gate.replace(/^AT-/, ""));
    assert.match(auto, /\(AUTO\)$/, gate);
    assert.notEqual(auto, gen, gate);
  }
});

test("transitions name a missing end instead of showing an empty arrow", () => {
  assert.equal(formatGateTransition("FVAC", "AT-FADL"), "VAC → LAM (AUTO)");
  assert.equal(formatGateTransition(null, "FADL"), "ไม่ทราบต้นทาง → LAM");
  assert.equal(formatGateTransition("FIN", "  "), "FIN → ไม่ทราบปลายทาง");
});

test("lot locations handle Need WIP, unknown and the routing pseudo gates in any case", () => {
  assert.equal(formatLotLocation("FVAC", true), "ยังไม่มี Lot", "Need WIP wins over a gate");
  assert.equal(formatLotLocation(null, false), "ไม่ทราบตำแหน่ง");
  assert.equal(formatLotLocation("pre_ffpc", false), "ก่อนเข้า FFPC");
  assert.equal(formatLotLocation("AFTER_WH", false), "หลังคลังตาม routing");
  assert.equal(formatLotLocation("AT-FIN", false), "FIN (AUTO)");
});

test("GEN and AUTO gates never leak into each other's Process Group", () => {
  for (const gate of ["FVAC", "FADL", "FIN"]) {
    assert.equal(gateInCategory(gate, "FPC", "EFPC_GEN"), true, gate);
    assert.equal(gateInCategory(gate, "FPC", "EFPC_AUTO"), false, gate);
    assert.equal(gateInCategory(`AT-${gate}`, "FPC", "EFPC_GEN"), false, `AT-${gate}`);
    assert.equal(gateInCategory(`AT-${gate}`, "FPC", "EFPC_AUTO"), true, `AT-${gate}`);
  }
  for (const gate of ["FFPC", "W/H"]) {
    assert.equal(gateInCategory(gate, "FPC", "EFPC_GEN"), true, gate);
    assert.equal(gateInCategory(gate, "FPC", "EFPC_AUTO"), true, gate);
  }
  assert.equal(gateInCategory("MMOT", "SMT", "EFPC_GEN"), false);
  assert.equal(gateInCategory("FVAC", null, "EFPC_GEN"), false, "a gate with no side is hidden from FPC groups");
  assert.equal(gateInCategory("FVAC", null, "ALL"), true);
});

test("row matching trims gate names; a row with no gate falls back to its process group", () => {
  assert.equal(matchesGateCategory(" AT-FVAC ", "EFPC_AUTO", "EFPC_AUTO"), true);
  assert.equal(matchesGateCategory("", "EFPC_GEN", "EFPC_GEN"), true);
  assert.equal(matchesGateCategory("", "EFPC_GEN", "EFPC_AUTO"), false);
  assert.equal(matchesGateCategory(null, "SMT", "SMT"), true);
  assert.equal(matchesGateCategory(null, "EFPC_GEN", "SMT"), false);
  assert.equal(matchesGateCategory("MMOT", "EFPC_GEN", "EFPC_GEN"), false, "FULL work on an SMT gate stays out of FPC-GEN");
  assert.equal(matchesGateCategory("MMOT", "EFPC_GEN", "SMT"), true, "and shows under SMT");
});

test("every FPC-NON gate has a NON label that differs from its GEN twin", () => {
  for (const gate of FPC_NON_GATES) {
    const non = formatGateName(gate);
    assert.match(non, /\(NON\)$/, gate);
    assert.notEqual(non, formatGateName(gate.replace(/^NON-/, "")), gate);
  }
  assert.equal(formatGateName(" non-fblk "), "FBLK (NON)");
  assert.equal(formatGateTransition("NON-FADL", "NON-FBLK"), "LAM (NON) → FBLK (NON)");
});

test("FPC-NON gates show only under FPC-NON, which also keeps the shared FFPC and W/H", () => {
  for (const gate of FPC_NON_GATES) {
    assert.equal(fpcLineOf(gate), "EFPC_NON", gate);
    assert.equal(gateInCategory(gate, "FPC", "EFPC_NON"), true, gate);
    assert.equal(gateInCategory(gate, "FPC", "EFPC_GEN"), false, gate);
    assert.equal(gateInCategory(gate, "FPC", "EFPC_AUTO"), false, gate);
    assert.equal(gateInCategory(gate, "FPC", "SMT"), false, gate);
    assert.equal(gateInCategory(gate, "FPC", "ALL"), true, gate);
  }
  for (const gate of ["FVAC", "FADL", "FIN", "AT-FVAC", "AT-FADL", "AT-FIN"]) {
    assert.equal(gateInCategory(gate, "FPC", "EFPC_NON"), false, gate);
  }
  for (const gate of ["FFPC", "W/H"]) assert.equal(gateInCategory(gate, "FPC", "EFPC_NON"), true, gate);
  assert.equal(fpcLineOf("FADL"), "EFPC_GEN");
  assert.equal(fpcLineOf("AT-FADL"), "EFPC_AUTO");
});

test("FPC-NON rows match by process group on FPC gates and stay out of the other groups", () => {
  assert.equal(matchesGateCategory("NON-FBLK", "EFPC_NON", "EFPC_NON"), true);
  assert.equal(matchesGateCategory("FFPC", "EFPC_NON", "EFPC_NON"), true, "the shared FFPC row of NON work");
  assert.equal(matchesGateCategory("FFPC", "EFPC_NON", "EFPC_GEN"), false);
  assert.equal(matchesGateCategory("NON-FIN", "EFPC_NON", "SMT"), false);
});
