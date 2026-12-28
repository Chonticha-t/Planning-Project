const test = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const { createLotStatusRouter, buildLotStatus } = require("../routes/10.17.87.244/Planning System/Capacity Leveling/capacityLevelingLotStatus");
const { ValidationError } = require("../routes/10.17.87.244/Planning System/Capacity Leveling/capacityLeveling");

const SO = { open_dues: 2, short_dues: 1, so_bal: 30996, stock: 32704, needs_wip: false };

test("a lot that Summary Gate knows shows its gate and process", () => {
  const status = buildLotStatus({
    wip: { proc_disp: "AT-FPIC2" }, summary: { current_gate: "AT-FIN", proc_disp: "AT-FPIC2", in_gate: true }, so: SO,
  });
  assert.deepEqual(status, { inWip: true, procDisp: "AT-FPIC2", gate: "AT-FIN", inGate: true, summaryAt: null, notNeeded: null });
});

test("a lot that has just moved keeps its WIP process and says where Summary Gate still has it", () => {
  const status = buildLotStatus({
    wip: { proc_disp: "AT-FPIC2" }, summary: { current_gate: "AT-FADL", proc_disp: "FADL-1", in_gate: true }, so: SO,
  });
  assert.deepEqual(status, { inWip: true, procDisp: "AT-FPIC2", gate: null, inGate: false, summaryAt: "AT-FADL", notNeeded: null });
});

test("a lot in WIP without a Summary Gate row says why no SO due uses it", () => {
  const reason = (so) => buildLotStatus({ wip: { proc_disp: "FFPC" }, so }).notNeeded.reason;
  assert.equal(reason({ ...SO, open_dues: 0, short_dues: 0 }), "no_so");
  assert.equal(reason(undefined), "no_so");
  assert.equal(reason({ ...SO, short_dues: 0 }), "stock");
  assert.equal(reason(SO), "other_lots");
  // A due still waits for WIP, so the reason cannot be named.
  assert.equal(reason({ ...SO, needs_wip: true }), "unknown");
  assert.deepEqual(buildLotStatus({ wip: { proc_disp: "FFPC" }, so: { ...SO, short_dues: 0 } }).notNeeded, { reason: "stock", soBal: 30996, stock: 32704 });
});

test("a lot that left WIP has no place and no reason", () => {
  assert.deepEqual(buildLotStatus({ so: SO }), { inWip: false, procDisp: null, gate: null, inGate: false, summaryAt: null, notNeeded: null });
});

test("GET /lot-status reads the lot and its product, and refuses a request without them", async () => {
  const seen = [];
  const pool = {
    query: async (sql, params) => {
      seen.push(params);
      if (/wip_in_process/.test(sql)) return { rows: [{ proc_disp: "FFPC" }] };
      if (/planning_summary_gate/.test(sql)) return { rows: [] };
      return { rows: [{ ...SO, short_dues: 0 }] };
    },
  };
  const fail = (res, error, message) =>
    res.status(error instanceof ValidationError ? 400 : 500).json({ status: "ERROR", message: error instanceof ValidationError ? error.message : message });
  const server = express().use(createLotStatusRouter({ pool, fail })).listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  const get = async (query) => {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/lot-status?${new URLSearchParams(query)}`);
    return { status: response.status, cache: response.headers.get("cache-control"), body: await response.json() };
  };
  try {
    const ok = await get({ lot_no: " 260941264 ", prd_name: "OPR-046W-0B", due_date: "2026-12-30" });
    assert.equal(ok.status, 200);
    assert.equal(ok.cache, "no-store");
    assert.deepEqual(ok.body.data, {
      lotNo: "260941264", inWip: true, procDisp: "FFPC", gate: null, inGate: false, summaryAt: null,
      notNeeded: { reason: "stock", soBal: 30996, stock: 32704 },
    });
    assert.deepEqual(seen, [["260941264"], ["260941264"], ["OPR-046W-0B", "2026-12-30"]]);

    // A card without a due date still gets an answer.
    assert.equal((await get({ lot_no: "1", prd_name: "A" })).status, 200);
    assert.deepEqual(seen.at(-1), ["A", null]);

    const reads = seen.length;
    assert.equal((await get({ prd_name: "A" })).status, 400);
    assert.equal((await get({ lot_no: "1" })).status, 400);
    assert.equal((await get({ lot_no: "1", prd_name: "A", due_date: "30/12/2026" })).status, 400);
    assert.equal(seen.length, reads, "a refused request reads nothing");
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
