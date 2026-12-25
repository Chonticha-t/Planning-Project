const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const routesRoot = path.join(__dirname, "../routes");
const routePath = fs.readdirSync(routesRoot, { recursive: true })
  .find(name => path.basename(name) === "Planning Summary Gate.js");

// Exercise the actual frontend hook with synthetic HTTP and React lifecycle.
const frontendRoot = path.join(__dirname, "../../Frontend-planning");
const { createRequire } = require("node:module");
const frontendRequire = createRequire(path.join(frontendRoot, "package.json"));
const ts = frontendRequire("typescript");
const dayjs = frontendRequire("dayjs");
const { buildGateViewPayload } = require("../routes/10.17.87.244/Planning System/Planning Summary Gate/gateViewCalc");
const gateUnits = {};
const unitModule = ts.transpileModule(fs.readFileSync(path.join(frontendRoot, "src/pages/Planning_Summary_Gate/utils/gateUnits.ts"), "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
});
vm.runInNewContext(unitModule.outputText, { exports: gateUnits });

function hookHarness(today = "2026-01-01") {
  const slots = [];
  const effects = [];
  const pendingEffects = [];
  const requests = [];
  const timers = new Map();
  const listeners = new Map();
  const timerDelays = new Map();
  let clock = Date.now();
  let cursor = 0;
  let timerId = 0;
  // The process group lives in the URL (?cat=).
  let query = new URLSearchParams();
  const setQuery = update => { query = update(query); };
  const same = (a, b) => a && b && a.length === b.length && a.every((v, i) => Object.is(v, b[i]));
  const react = {
    useState(initial) {
      const i = cursor++;
      if (!(i in slots)) slots[i] = typeof initial === "function" ? initial() : initial;
      return [slots[i], value => { slots[i] = typeof value === "function" ? value(slots[i]) : value; }];
    },
    useRef(initial) {
      const i = cursor++;
      return slots[i] || (slots[i] = { current: initial });
    },
    useMemo(callback, deps) {
      const i = cursor++;
      if (!slots[i] || !same(slots[i].deps, deps)) slots[i] = { value: callback(), deps };
      return slots[i].value;
    },
    useDeferredValue(value) { cursor++; return value; },
    startTransition(callback) { callback(); },
    useCallback(callback, deps) {
      const i = cursor++;
      if (!slots[i] || !same(slots[i].deps, deps)) slots[i] = { callback, deps };
      return slots[i].callback;
    },
    useEffect(callback, deps) {
      const i = cursor++;
      if (!effects[i] || !same(effects[i].deps, deps)) {
        pendingEffects.push(() => {
          effects[i]?.cleanup?.();
          effects[i] = { deps, cleanup: callback() };
        });
      }
    },
  };
  const eventTarget = {
    addEventListener: (type, callback) => listeners.set(type, callback),
    removeEventListener: type => listeners.delete(type),
  };
  const context = {
    exports: {}, AbortController, URLSearchParams,
    Date: class extends Date { static now() { return clock; } },
    document: { ...eventTarget, visibilityState: "visible" },
    window: eventTarget, navigator: { onLine: true },
    setTimeout(callback, delay) { timers.set(++timerId, callback); timerDelays.set(timerId, delay); return timerId; },
    clearTimeout(id) { timers.delete(id); timerDelays.delete(id); },
    EventSource: class {
      constructor() { assert.fail("Gate polling must not open an event stream"); }
    },
    require(name) {
      if (name === "react") return react;
      if (name === "react-router-dom") return { useSearchParams: () => [query, setQuery] };
      if (name === "axios") return { get: (url, options) => new Promise((resolve, reject) => {
        requests.push({ url, options, resolve, reject });
      }) };
      if (name === "dayjs") return dayjs;
      if (name === "../utils/gateUnits") return gateUnits;
      if (name === "./useGateToday") return { useGateToday: () => today };
      if (name === "./api") return {
        PLANNING_SUMMARY_GATE_VIEW_API: "view", PLANNING_SUMMARY_GATE_CALENDAR_API: "calendar",
      };
      throw new Error("Unexpected hook dependency");
    },
  };
  const hookPath = path.join(frontendRoot, "src/pages/Planning_Summary_Gate/hooks/usePlanningSummaryGate.ts");
  const compiled = ts.transpileModule(fs.readFileSync(hookPath, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, esModuleInterop: true, target: ts.ScriptTarget.ES2020 },
  });
  vm.runInNewContext(compiled.outputText, context);
  const render = () => {
    cursor = 0;
    const value = context.exports.usePlanningSummaryGate();
    while (pendingEffects.length) pendingEffects.shift()();
    return value;
  };
  const flush = () => new Promise(resolve => setImmediate(resolve));
  const succeed = async (batch, tableRows = [], remainingTtl = {}) => {
    for (const request of batch) {
      request.settled = true;
      let data = [];
      if (request.url === "table") data = tableRows;
      if (request.url === "view") {
        const p = request.options?.params || {};
        data = buildGateViewPayload(tableRows, {
          ...p,
          skipHolidays: p.skip_holidays,
          currentProcessFilter: p.currentProcess,
          sortDirection: p.sortDir,
        });
      }
      if (request.url === "calendar") data = Array.from({ length: 29 }, (_, i) => ({
        date: dayjs(today).add(i, "day").format("YYYY-MM-DD"), is_working: true,
      }));
      request.resolve({ data: { status: "OK", data, cache_ttl_ms: remainingTtl[request.url] } });
    }
    await flush();
  };
  const resolveView = async (tableRows = [], remainingTtl = {}) => {
    render();
    const pending = requests.filter((r) => r.url === "view" && !r.settled);
    for (const r of pending) r.settled = true;
    await succeed(pending, tableRows, remainingTtl);
    return render();
  };
  return {
    render, requests, timers, timerDelays, listeners, succeed, resolveView, flush, context,
    setToday: value => { today = value; },
    advanceTime: milliseconds => { clock += milliseconds; },
    runTimer: delay => {
      const found = [...timers].find(([id]) => timerDelays.get(id) === delay);
      assert.ok(found, `Missing ${delay}ms timer`);
      const [id, callback] = found;
      timers.delete(id); timerDelays.delete(id); callback();
    },
    unmount: () => effects.forEach(effect => effect.cleanup?.()),
  };
}

test("overdue pending arrivals stay in details without changing schedule cards or chart", async () => {
  const h = hookHarness();
  h.render();
  const makeRow = (lot, state, arrival, departure, extra = {}) => ({
    prd_name: "SAMPLE", prd_category: "FPC", process_group: "EFPC_GEN", gate_name: "FFPC", gate_order: 1,
    lot_no: lot, gate_state: state, arrive_by: arrival, must_out: departure,
    qty: 10, pri: 1, ...extra,
  });
  const active = [
    makeRow("TODAY", "coming", "2026-01-01", "2026-01-02"),
    makeRow("FUTURE", "coming", "2026-01-03", "2026-01-04"),
    makeRow("IN-GATE", "in_gate", "2026-01-01", "2026-01-02"),
  ];
  await h.succeed(h.requests.slice(), active);
  const baseline = h.render();
  const schedule = JSON.stringify([baseline.gateFlowList, baseline.matrixRows, baseline.chartData]);
  baseline.refreshData();
  const allRows = [...active,
    makeRow("LATE-COMING", "coming", "2025-12-30", "2025-12-31", {
      prd_name: "OVERDUE-ONLY", proc_disp: "SAMPLE-PROCESS", is_coming_3d: true,
    }),
    makeRow("NEED WIP", "need_wip", "2025-12-31", "2025-12-31"),
    makeRow("OLD-IN-GATE", "in_gate", "2025-12-30", "2025-12-31"),
    makeRow("PASSED", "passed", "2026-01-01", "2026-01-02"),
    makeRow("NO-DATE", "need_wip", null, "2025-12-31"),
  ];
  await h.succeed(h.requests.slice(2), allRows);
  let value = h.render();
  const lots = () => Array.from(h.render().filteredTableRows, row => row.lot_no).sort();
  assert.deepEqual(lots(), ["FUTURE", "IN-GATE", "LATE-COMING", "NEED WIP", "NO-DATE", "OLD-IN-GATE", "TODAY"]);
  assert.equal(value.tableStats.totalLots, 5);
  assert.equal(value.tableStats.totalPcs, 70);
  assert.equal(value.tableStats.inGateLots, 2);
  assert.equal(value.tableStats.needWipLots, 2);
  assert.equal(JSON.stringify([value.gateFlowList, value.matrixRows, value.chartData]), schedule);
  assert.ok(value.availableProducts.includes("OVERDUE-ONLY"));
  assert.ok(value.availableCurrentProcesses.includes("SAMPLE-PROCESS"));

  value.setActionTab("today");
  await h.resolveView(allRows);
  assert.deepEqual(lots(), ["IN-GATE", "TODAY"]);
  h.render().setActionTab("need_wip");
  await h.resolveView(allRows);
  assert.deepEqual(lots(), ["NEED WIP", "NO-DATE"]);
  h.render().setActionTab("in_gate");
  await h.resolveView(allRows);
  assert.deepEqual(lots(), ["IN-GATE", "OLD-IN-GATE"]);
  h.render().setActionTab("all");
  h.render().selectDate("2026-01-03");
  await h.resolveView(allRows);
  assert.deepEqual(lots(), ["FUTURE"]);
  h.render().selectDate(null);
  h.render().setStatusFilter("coming");
  await h.resolveView(allRows);
  assert.deepEqual(lots(), ["FUTURE", "LATE-COMING", "TODAY"]);
  h.render().setStatusFilter("all");
  h.render().setCurrentProcessFilter("SAMPLE-PROCESS");
  await h.resolveView(allRows);
  assert.deepEqual(lots(), ["LATE-COMING"]);
  h.render().setCurrentProcessFilter("");
  h.render().setSelectedProduct("OVERDUE-ONLY");
  await h.resolveView(allRows);
  assert.deepEqual(lots(), ["LATE-COMING"]);
  h.render().setSelectedProduct("");
  h.render().setSearch("LATE-COMING");
  await h.resolveView(allRows);
  assert.deepEqual(lots(), ["LATE-COMING"]);
  h.unmount();
});

test("overview cards reconcile with schedule and trend across inclusive arrival windows and global filters", async () => {
  const h = hookHarness();
  try {
    h.render();
    const arrivals = ["2025-12-31", "2026-01-01", "2026-01-15", "2026-01-16", "2026-01-29", "2026-01-30", null];
    const rows = arrivals.flatMap((arrive_by, index) => ["in_gate", "coming", "need_wip"].map(gate_state => ({
      prd_name: "SAMPLE", prd_category: "FPC", process_group: "EFPC_GEN", gate_name: "FFPC", gate_order: 1,
      lot_no: `ROW-${index}-${gate_state}`, due_date: ["2025-12-31", "2026-02-01", null][index % 3], gate_state,
      arrive_by, must_out: "2026-01-01", qty: 10, pri: 1,
      is_coming_3d: false, is_hold: true,
    })));
    rows.push(
      { ...rows[3], lot_no: "PASSED", gate_state: "passed" },
      { ...rows[3], lot_no: "OVERDUE-EXIT", must_out: "2025-12-31" },
      { ...rows[4], lot_no: "STATE-TAKES-PRIORITY", status: "need wip" },
      { ...rows[3], lot_no: "OTHER-CATEGORY", prd_category: "SMT", process_group: "SMT" },
      { ...rows[3], lot_no: "OTHER-GATE", gate_name: "FIN" },
    );
    await h.succeed(h.requests.slice(), rows);
    assert.equal(h.requests.find(request => request.url === "view").options.params.startdate, undefined);
    let value = h.render();
    const card = () => h.render().gateFlowList.find(row => row.gate_name === "FFPC");
    const assertCard = expected => {
      const result = card();
      assert.equal(result.in_gate_count, expected + 1);
      assert.equal(result.in_gate_qty, (expected + 1) * 10);
      assert.equal(result.coming_count, expected + 1);
      assert.equal(result.need_wip_count, expected);
      assert.equal(result.hold_count, expected * 3 + 2);
      assert.equal(result.must_out_today_count, expected * 3 + 1);
    };
    const assertReconciled = () => {
      const current = h.render();
      for (const summary of current.gateFlowList) {
        const matrix = current.matrixRows.find(row => row.gate_name === summary.gate_name);
        const cells = [matrix.todayCell, ...matrix.days];
        assert.equal(summary.in_gate_count, cells.reduce((sum, cell) => sum + cell.quantities.in_gate.lot, 0));
        assert.equal(summary.coming_count, cells.reduce((sum, cell) => sum + cell.quantities.coming.lot, 0));
        assert.equal(summary.need_wip_count, cells.reduce((sum, cell) => sum + cell.needCount, 0));
      }
      const selected = current.gateFlowList.find(row => row.gate_name === current.filters.selectedGate);
      assert.equal(selected.in_gate_count, current.chartDataByUnit.lot.reduce((sum, day) => sum + day.in_gate, 0));
      assert.equal(selected.coming_count, current.chartDataByUnit.lot.reduce((sum, day) => sum + day.coming, 0));
      assert.equal(selected.need_wip_count, current.chartDataByUnit.lot.reduce((sum, day) => sum + day.needCount, 0));
    };
    assertCard(2);
    assertReconciled();
    const todayCell = JSON.stringify(value.matrixRows.find(row => row.gate_name === "FFPC").todayCell);
    assert.equal(value.matrixRows.find(row => row.gate_name === "FFPC").todayCell.lotsCount, 4);
    const details = JSON.stringify(value.filteredTableRows);
    value.setPlanWindow("1m");
    value = await h.resolveView(rows);
    assertCard(4);
    assertReconciled();
    assert.equal(JSON.stringify(value.matrixRows.find(row => row.gate_name === "FFPC").todayCell), todayCell);
    assert.equal(JSON.stringify(value.filteredTableRows), details);
    value.selectDate("2026-01-29");
    await h.resolveView(rows);
    assert.equal(h.render().filteredTableRows.length, 3);
    h.render().setPlanWindow("2w");
    await h.resolveView(rows);
    assert.equal(h.render().filters.selectedDate, null);
    assertCard(2);
    assertReconciled();
    h.render().setSearch("OVERDUE-EXIT");
    await h.resolveView(rows);
    assert.equal(card().in_gate_count, 1);
    assertReconciled();
    h.render().selectDate("2026-01-01");
    await h.resolveView(rows);
    assert.equal(h.render().filteredTableRows[0].lot_no, "OVERDUE-EXIT");
    h.render().selectDate(null);
    h.render().setSearch("NO-MATCH");
    await h.resolveView(rows);
    assert.equal(card().in_gate_count, 0);
    assertReconciled();
    h.render().setSearch("");
    h.render().setSelectedProduct("NO-MATCH");
    await h.resolveView(rows);
    assert.equal(card().in_gate_count, 0);
    assertReconciled();
    h.render().setSelectedProduct("");
    h.render().setCategory("ALL");
    await h.resolveView(rows);
    assert.equal(card().in_gate_count, 4);
    assertReconciled();
  } finally {
    h.unmount();
  }
});

test("overview cards never fall back to summary totals without arrival-date filtering", async () => {
  const h = hookHarness();
  try {
    h.render();
    assert.ok(!h.requests.some(request => request.url === "summary"));
    await h.succeed(h.requests.slice(), []);
    const card = h.render().gateFlowList.find(row => row.gate_name === "FFPC");
    assert.equal(card.in_gate_count, 0);
    assert.equal(card.in_gate_qty, 0);
  } finally {
    h.unmount();
  }
});

test("arrival dates keep a gate visible without a summary API request", async () => {
  const h = hookHarness();
  try {
    h.render();
    assert.ok(!h.requests.some(request => request.url === "summary"));
    const rows302 = [{
      prd_name: "SAMPLE", prd_category: "FPC", process_group: "EFPC_GEN", gate_name: "FVAC", gate_order: 2, lot_no: "SAMPLE-ARRIVAL",
      gate_state: "coming", arrive_by: "2026-01-02", must_out: "2025-12-31", qty: 10,
    }];
    await h.succeed(h.requests.slice(), rows302);
    let value = h.render();
    assert.ok(value.availableGates.includes("FVAC"));
    assert.equal(value.gateFlowList.find(row => row.gate_name === "FVAC").coming_count, 1);
    value.selectGate("FVAC");
    value = await h.resolveView(rows302);
    assert.equal(value.chartDataByUnit.lot.reduce((sum, day) => sum + day.coming, 0), 1);
    value.selectDate("2026-01-02");
    await h.resolveView(rows302);
    assert.equal(h.render().filteredTableRows.length, 1);
  } finally {
    h.unmount();
  }
});

test("date drilldown includes every counted arrival even with an unknown state and past exit date", async () => {
  const h = hookHarness();
  try {
    h.render();
    const rows323 = [{
      prd_name: "SAMPLE", prd_category: "FPC", process_group: "EFPC_GEN", gate_name: "FFPC", gate_order: 1, lot_no: "SAMPLE-UNKNOWN",
      gate_state: "unknown", arrive_by: "2026-01-01", must_out: "2025-12-31", qty: 10,
    }];
    await h.succeed(h.requests.slice(), rows323);
    const value = h.render();
    assert.equal(value.matrixRows.find(row => row.gate_name === "FFPC").todayCell.lotsCount, 1);
    value.selectDate("2026-01-01");
    await h.resolveView(rows323);
    assert.equal(h.render().filteredTableRows.length, 1);
  } finally {
    h.unmount();
  }
});

test("in-gate lots survive past plan dates until passed and remain discoverable", async () => {
  const h = hookHarness();
  h.render();
  const makeRow = (lot, arrival, departure) => ({
    prd_name: lot, prd_category: "FPC", process_group: "EFPC_GEN", gate_name: "FFPC", gate_order: 1,
    lot_no: lot, gate_state: "in_gate", arrive_by: arrival, must_out: departure,
    proc_disp: `PROCESS-${lot}`, qty: 10, pri: 1,
  });
  const rows = [
    makeRow("PAST-ARRIVAL", "2025-12-31", "2026-01-02"),
    makeRow("PAST-DEPARTURE", "2025-12-30", "2025-12-31"),
    makeRow("MISSING-DATES", null, null),
  ];
  await h.succeed(h.requests.slice(), rows);
  let value = h.render();
  assert.equal(value.filteredTableRows.length, 3);
  assert.equal(value.tableStats.inGateLots, 3);
  assert.ok(value.availableProducts.includes("PAST-DEPARTURE"));
  assert.ok(value.availableCurrentProcesses.includes("PROCESS-PAST-DEPARTURE"));
  value.setActionTab("in_gate");
  await h.resolveView(rows);
  assert.equal(h.render().filteredTableRows.length, 3);
  h.render().setSelectedProduct("PAST-DEPARTURE");
  await h.resolveView(rows);
  assert.equal(h.render().filteredTableRows[0].lot_no, "PAST-DEPARTURE");
  h.render().setSelectedProduct("");
  await h.resolveView(rows);
  h.render().refreshData();
  await h.succeed(h.requests.filter(r => !r.settled), rows.map(row => row.lot_no === "PAST-DEPARTURE"
    ? { ...row, gate_state: "passed" } : row));
  value = h.render();
  assert.equal(value.filteredTableRows.length, 2);
  assert.equal(value.tableStats.inGateLots, 2);
  assert.ok(!value.filteredTableRows.some(row => row.lot_no === "PAST-DEPARTURE"));
  h.unmount();
});

test("table loads immediately and schedules a refresh at the remaining cache lifetime", async () => {
  const h = hookHarness();
  try {
    h.render();
    assert.deepEqual(h.requests.map(request => request.url), ["calendar", "view"]);
    await h.succeed(h.requests, [], { view: 18000 });
    assert.equal(h.render().loading, false);
    h.advanceTime(17999);
    h.listeners.get("visibilitychange")();
    assert.equal(h.requests.length, 2);
    h.advanceTime(1);
    h.runTimer(18000);
    assert.deepEqual(h.requests.slice(2).map(request => request.url), ["view"]);
    assert.equal(h.requests[2].options.params.refresh, false);

    h.listeners.get("online")();
    h.listeners.get("visibilitychange")();
    assert.equal(h.requests.length, 3);
    await h.succeed(h.requests.slice(2), [], { view: null });
    assert.equal([...h.timerDelays.values()].filter(delay => delay === 60000).length, 2);
  } finally { h.unmount(); }
});

test("scheduled refresh failure preserves rows and Updated, and retries without an overlap", async () => {
  const h = hookHarness();
  try {
    h.render();
    const rows = [{ prd_name: "SAMPLE", process_group: "EFPC_GEN", gate_name: "FFPC", gate_state: "in_gate" }];
    await h.succeed(h.requests, rows, { view: 20000 });
    const updated = h.render().lastUpdated;
    h.advanceTime(20000);
    h.runTimer(20000);
    assert.equal(h.render().loading, false);
    h.requests[2].reject(new Error("Synthetic timeout"));
    await h.flush();
    assert.equal(h.render().rows[0].prd_name, "SAMPLE");
    assert.equal(h.render().lastUpdated, updated);
    assert.match(h.render().refreshWarning, /out of date/);
    h.advanceTime(4999);
    h.listeners.get("online")();
    assert.equal(h.requests.length, 3);
    h.advanceTime(1);
    h.runTimer(5000);
    await h.succeed(h.requests.slice(3), [{ prd_name: "FRESH", process_group: "EFPC_GEN", gate_name: "FFPC", gate_state: "in_gate" }]);
    assert.equal(h.requests.length, 4);
    assert.equal(h.render().rows[0].prd_name, "FRESH");
    assert.equal(h.render().refreshWarning, null);
  } finally { h.unmount(); }
});

test("table refresh pauses offline and resumes once when overdue", async () => {
  const h = hookHarness();
  try {
    h.render();
    await h.succeed(h.requests, [], { view: 20000 });
    h.context.navigator.onLine = false;
    h.advanceTime(20000);
    h.runTimer(20000);
    assert.equal(h.requests.length, 2);
    h.context.navigator.onLine = true;
    h.listeners.get("online")();
    h.listeners.get("online")();
    assert.deepEqual(h.requests.slice(2).map(request => request.url), ["view"]);
  } finally { h.unmount(); }
});

test("manual refresh replaces an older read and preserves displayed rows until it succeeds", async () => {
  const h = hookHarness();
  try {
    h.render();
    await h.succeed(h.requests, [{ prd_name: "CURRENT", process_group: "EFPC_GEN", gate_name: "FFPC", gate_state: "in_gate" }], { view: 20000 });
    h.advanceTime(20000);
    h.runTimer(20000);
    const background = h.requests.at(-1);
    const start = h.requests.length;
    h.render().refreshData();
    assert.equal(background.options.signal.aborted, true);
    assert.equal(h.render().loading, false);
    assert.equal(h.render().refreshing, true);
    assert.equal(h.render().rows[0].prd_name, "CURRENT");
    const manual = h.requests.slice(start);
    assert.equal(manual[0].options.params.refresh, true);
    await h.succeed([background], [{ prd_name: "STALE", process_group: "EFPC_GEN", gate_name: "FFPC", gate_state: "in_gate" }]);
    assert.equal(h.render().rows[0].prd_name, "CURRENT");
    await h.succeed(manual, [{ prd_name: "MANUAL", process_group: "EFPC_GEN", gate_name: "FFPC", gate_state: "in_gate" }]);
    assert.equal(h.render().rows[0].prd_name, "MANUAL");
    assert.equal(h.render().refreshing, false);
  } finally { h.unmount(); }
});

test("calendar expires independently and manual refresh bypasses its cache", async () => {
  const h = hookHarness();
  try {
    h.render();
    await h.succeed(h.requests.slice(), [], { view: 20000 });
    h.advanceTime(20000);
    h.runTimer(20000);
    await h.succeed(h.requests.slice(2));
    assert.equal(h.requests.filter(request => request.url === "calendar").length, 1);
    h.advanceTime(40000);
    h.runTimer(60000);
    assert.equal(h.requests.at(-1).url, "calendar");
    assert.equal(h.requests.filter(request => request.url === "view").length, 2);
    await h.succeed([h.requests.at(-1)]);
    const start = h.requests.length;
    h.render().refreshData();
    const batch = h.requests.slice(start);
    assert.deepEqual(batch.map(request => request.url), ["view", "calendar"]);
    assert.equal(batch[0].options.params.refresh, true);
    assert.equal(batch[1].options.params.refresh, true);
    await h.succeed(batch);
    assert.equal(h.render().refreshWarning, null);
  } finally { h.unmount(); }
});

test("calendar failures retain validated holidays while gate data continues to refresh", async () => {
  const h = hookHarness();
  try {
    h.render();
    const initial = h.requests.slice();
    const calendar = initial.find(request => request.url === "calendar");
    calendar.resolve({ data: { status: "OK", data: Array.from({ length: 29 }, (_, i) => ({
      date: dayjs("2026-01-01").add(i, "day").format("YYYY-MM-DD"), is_working: i !== 1,
    })) } });
    await h.succeed(initial.filter(request => request !== calendar));
    assert.equal(h.render().calendarDays[0].isHoliday, true);
    h.render().refreshData();
    const batch = h.requests.slice(2);
    batch.find(request => request.url === "calendar").reject(new Error("Synthetic calendar outage"));
    await h.succeed(batch.filter(request => request.url === "view"), [{ prd_name: "NEW", process_group: "EFPC_GEN", gate_name: "FFPC", gate_state: "in_gate" }]);
    assert.equal(h.render().rows[0].prd_name, "NEW");
    assert.equal(h.render().error, null);
    assert.equal(h.render().calendarDays[0].isHoliday, true);
    assert.match(h.render().refreshWarning, /calendar refresh failed/);
    h.runTimer(5000);
    assert.equal(h.requests.at(-1).url, "calendar");
    await h.succeed([h.requests.at(-1)]);
    assert.equal(h.render().refreshWarning, null);
    assert.equal(h.render().calendarDays[0].isHoliday, false);
  } finally { h.unmount(); }
});

test("invalid initial calendars block presentation and retry without refetching gate rows", async () => {
  for (const malformed of [[], Array(29).fill({ date: "2026-01-01", is_working: true })]) {
    const h = hookHarness();
    try {
      h.render();
      h.requests.find(request => request.url === "calendar").resolve({ data: { status: "OK", data: malformed } });
      await h.succeed(h.requests.filter(request => request.url === "view"));
      assert.match(h.render().error, /working-day calendar/);
      h.runTimer(5000);
      assert.equal(h.requests.length, 3);
      assert.equal(h.requests.at(-1).url, "calendar");
      await h.succeed([h.requests.at(-1)]);
      assert.equal(h.render().error, null);
      assert.equal(h.render().loading, false);
    } finally { h.unmount(); }
  }
});

test("calendar revalidation pauses while hidden and resumes when visible", async () => {
  const h = hookHarness();
  try {
    h.render();
    await h.succeed(h.requests.slice());
    h.context.document.visibilityState = "hidden";
    h.advanceTime(60000);
    h.runTimer(60000);
    assert.equal(h.requests.length, 2);
    h.context.document.visibilityState = "visible";
    h.listeners.get("visibilitychange")();
    assert.deepEqual(h.requests.slice(2).map(request => request.url), ["view", "calendar"]);
    await h.succeed(h.requests.slice(2));
    assert.equal(h.render().error, null);
  } finally { h.unmount(); }
});

test("day rollover cancels old requests and loads the new calendar range", async () => {
  const h = hookHarness();
  try {
    h.render();
    const old = h.requests.slice();
    h.setToday("2026-01-02");
    h.render();
    assert.ok(old.every(request => request.options.signal.aborted));
    const fresh = h.requests.slice(2);
    assert.equal(fresh.find(request => request.url === "calendar").options.params.startdate, "2026-01-02");
    await h.succeed(fresh, [{ prd_name: "NEW", process_group: "EFPC_GEN", gate_name: "FFPC", gate_state: "in_gate" }]);
    await h.succeed(old, [{ prd_name: "STALE", process_group: "EFPC_GEN", gate_name: "FFPC", gate_state: "in_gate" }]);
    assert.equal(h.render().rows[0].prd_name, "NEW");
    assert.equal(h.render().todayStr, "2026-01-02");
    assert.equal(h.render().error, null);
  } finally { h.unmount(); }
});

test("unmount aborts pending reads and leaves no retries or listeners", async () => {
  const h = hookHarness();
  h.render();
  const pending = h.requests.slice();
  h.unmount();
  assert.ok(pending.every(request => request.options.signal.aborted));
  await h.succeed(pending);
  assert.equal(h.requests.length, 2);
  assert.equal(h.timers.size, 0);
  assert.equal(h.listeners.size, 0);
});

test("calendar cache shares reads, expires, forces refresh and does not cache failures", async () => {
  const { createGateCalendarCache } = require("../routes/10.17.87.244/Planning System/WorkingDayCalendar/gateCalendarCache");
  let calls = 0;
  let clock = 0;
  let fail = false;
  const load = createGateCalendarCache(async (start, end) => {
    calls++;
    if (fail) throw new Error("Synthetic calendar outage");
    return { start, end, revision: calls };
  }, { now: () => clock });
  const [first, concurrent] = await Promise.all([
    load("2026-01-01", "2026-01-29"), load("2026-01-01", "2026-01-29", { force: true }),
  ]);
  assert.equal(first.calendar, concurrent.calendar);
  assert.equal(first.maxAgeMs, 60000);
  assert.equal(calls, 1);
  clock = 20000;
  const cached = await load("2026-01-01", "2026-01-29");
  assert.equal(cached.calendar, first.calendar);
  assert.equal(cached.maxAgeMs, 40000);
  assert.equal(calls, 1);
  clock = 60000;
  assert.equal((await load("2026-01-01", "2026-01-29")).calendar.revision, 2);
  assert.equal((await load("2026-01-01", "2026-01-29", { force: true })).calendar.revision, 3);
  fail = true;
  await assert.rejects(load("2026-01-01", "2026-01-29", { force: true }), /Synthetic calendar outage/);
  fail = false;
  assert.equal((await load("2026-01-01", "2026-01-29")).calendar.revision, 5);
});

test("calendar cache bounds range entries without reviving evicted pending reads", async () => {
  const { createGateCalendarCache } = require("../routes/10.17.87.244/Planning System/WorkingDayCalendar/gateCalendarCache");
  let calls = 0;
  const resolvers = [];
  const load = createGateCalendarCache(() => {
    calls++;
    return new Promise(resolve => resolvers.push(resolve));
  }, { maxEntries: 1 });
  const first = load("2026-01-01", "2026-01-29");
  const second = load("2026-01-02", "2026-01-30");
  await Promise.resolve();
  resolvers[0]({ revision: 1 });
  resolvers[1]({ revision: 2 });
  await Promise.all([first, second]);
  assert.equal((await load("2026-01-02", "2026-01-30")).calendar.revision, 2);
  const third = load("2026-01-01", "2026-01-29");
  await Promise.resolve();
  assert.equal(calls, 3);
  resolvers[2]({ revision: 3 });
  await third;
});

test("frontend honors the server's remaining calendar lifetime", async () => {
  const h = hookHarness();
  try {
    h.render();
    const calendar = h.requests.find(request => request.url === "calendar");
    calendar.resolve({ data: { status: "OK", cache_ttl_ms: 10000, data: Array.from({ length: 29 }, (_, i) => ({
      date: dayjs("2026-01-01").add(i, "day").format("YYYY-MM-DD"), is_working: true,
    })) } });
    await h.succeed(h.requests.filter(request => request !== calendar));
    h.advanceTime(10000);
    h.runTimer(10000);
    assert.equal(h.requests.length, 3);
    assert.equal(h.requests.at(-1).url, "calendar");
  } finally { h.unmount(); }
});

test("calendar endpoint shares cached ranges, supports forced reads and rejects invalid dates", async () => {
  const routes = new Map();
  let reads = 0;
  let holiday = false;
  let fail = false;
  const context = {
    module: { exports: {} },
    process: { env: {} },
    require(name) {
      if (name === "express") return { Router: () => ({ get: (url, handler) => routes.set(url, handler) }) };
      if (name.endsWith("/config")) return {};
      if (name.endsWith("/gateCalendarCache")) return require("../routes/10.17.87.244/Planning System/WorkingDayCalendar/gateCalendarCache");
      if (name.endsWith("/gateTableCache")) return require("../routes/10.17.87.244/Planning System/Planning Summary Gate/gateTableCache");
      if (name.endsWith("/routedGates")) return require("../routes/10.17.87.244/Planning System/Planning Summary Gate/routedGates");
      if (name.endsWith("/gateViewCalc")) return require("../routes/10.17.87.244/Planning System/Planning Summary Gate/gateViewCalc");
      if (name.endsWith("/gateTablePerformance")) return {
        createGateTableProfiler: pool => require("../routes/10.17.87.244/Planning System/Planning Summary Gate/gateTablePerformance").createGateTableProfiler(pool, { enabled: false }),
      };
      if (name.endsWith("/workingCalendar")) return {
        createCalendarIndex: require("../routes/10.17.87.244/Planning System/WorkingDayCalendar/workingCalendar").createCalendarIndex,
        loadCalendar: async () => {
          reads++;
          if (fail) throw new Error("Synthetic calendar outage");
          const working = !holiday;
          return { isWorking: () => working, shiftsOpen: () => ({ day: working, night: working }) };
        },
      };
      throw new Error("Unexpected dependency");
    },
  };
  vm.runInNewContext(fs.readFileSync(path.join(routesRoot, routePath), "utf8"), context);
  const get = async query => {
    const response = { statusCode: 200, set() {}, status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; } };
    await routes.get("/calendar")({ query }, response);
    return response;
  };
  const query = { startdate: "2026-01-01", stopdate: "2026-01-29" };
  const [first, second] = await Promise.all([get(query), get(query)]);
  assert.equal(reads, 1);
  assert.equal(first.body.data.length, 29);
  assert.equal(second.body.data[0].is_working, true);
  assert.ok(first.body.cache_ttl_ms > 0 && first.body.cache_ttl_ms <= 60000);
  holiday = true;
  assert.equal((await get(query)).body.data[0].is_working, true);
  assert.equal((await get({ ...query, refresh: "true" })).body.data[0].is_working, false);
  assert.equal(reads, 2);
  fail = true;
  assert.equal((await get({ ...query, refresh: "true" })).statusCode, 503);
  fail = false;
  assert.equal((await get(query)).statusCode, 200);
  assert.equal(reads, 4);
  assert.equal((await get({ ...query, startdate: "invalid" })).statusCode, 400);
  assert.equal((await get({ ...query, startdate: "2026-02-30", stopdate: "2026-03-01" })).statusCode, 400);
  assert.equal(reads, 4);
});


test("actual lots deduplicate SO allocations and exclude Need WIP and missing lot identifiers", () => {
  const base = { prd_name: "SAMPLE-A", gate_name: "FFPC", gate_state: "coming", lot_no: "LOT-A", qty: 900, pcs_per_sheet: 30, pri: 1 };
  const result = gateUnits.summarizeGateQuantities([
    base, { ...base, due_date: "2026-02-01", allocated_qty: 100 },
    { ...base, lot_no: "LOT-B", qty: 125, pcs_per_sheet: 20 },
    { ...base, prd_name: "SAMPLE-B", lot_no: "LOT-C", qty: 80, pcs_per_sheet: 8 },
    { ...base, lot_no: "NEED WIP", gate_state: "need_wip", qty: 60 },
    { ...base, lot_no: " ", qty: 30 },
    { ...base, gate_state: "passed", lot_no: "PASSED" },
  ]);
  assert.equal(result.total.lot, 3);
  assert.equal(result.coming.lot, 3);
  assert.equal(result.need_wip.lot, 0);
  assert.equal(result.needCount, 1);
  assert.equal(result.unidentifiedCount, 1);
  assert.equal(result.total.piece, 1195);
  assert.equal(result.total.sheet, 49.25);
});

test("one physical lot cannot be counted twice through conflicting product labels", () => {
  const base = { prd_name: "SAMPLE-A", gate_name: "FFPC", gate_state: "coming", lot_no: " LOT-A ", qty: 900, pcs_per_sheet: 30 };
  const result = gateUnits.summarizeGateQuantities([base, { ...base, lot_no: "LOT-A", prd_name: "SAMPLE-B" }]);
  assert.equal(result.total.lot, 1);
  assert.equal(result.total.piece, null);
  assert.equal(result.total.sheet, null);
});

test("sheet equivalents preserve fractions and missing factors never become false zero totals", () => {
  const base = { prd_name: "SAMPLE", gate_name: "FFPC", gate_state: "in_gate", lot_no: "LOT-A", qty: 1, pcs_per_sheet: 3 };
  assert.equal(gateUnits.summarizeGateQuantities([base]).total.sheet, 1 / 3);
  assert.equal(gateUnits.formatGateQuantity(0.001, "sheet"), "1");
  for (const rate of [null, undefined, 0, -2, "", "invalid", Infinity]) {
    const result = gateUnits.summarizeGateQuantities([base, { ...base, lot_no: "LOT-B", pcs_per_sheet: rate }]);
    assert.equal(result.total.sheet, null);
    assert.equal(result.total.piece, 2);
    assert.equal(result.total.lot, 2);
  }
  assert.equal(gateUnits.summarizeGateQuantities([{ ...base, qty: "90", pcs_per_sheet: "30" }]).total.sheet, 3);
  assert.equal(gateUnits.summarizeGateQuantities([{ ...base, qty: -1 }]).total.piece, null);
  assert.equal(gateUnits.summarizeGateQuantities([base, { ...base, pcs_per_sheet: 4 }]).total.sheet, null);
});

test("sheet display rounds up without rounding lot quantities or changing raw totals", () => {
  const base = { prd_name: "SAMPLE", gate_name: "FFPC", gate_state: "coming", lot_no: "LOT-A", qty: 1, pcs_per_sheet: 4 };
  const result = gateUnits.summarizeGateQuantities([base, { ...base, lot_no: "LOT-B", pcs_per_sheet: 2 }]);
  assert.equal(result.total.sheet, 0.75);
  assert.equal(gateUnits.formatGateQuantity(result.total.sheet, "sheet"), "1");
  assert.equal(result.total.sheet, 0.75);
  assert.equal(result.total.piece, 2);
  assert.equal(result.total.lot, 2);
  for (const [value, expected] of [[0, "0"], [12, "12"], [12.01, "13"], [12.99, "13"], [1234.1, "1,235"], [null, "N/A"], [NaN, "N/A"], [Infinity, "N/A"]]) {
    assert.equal(gateUnits.formatGateQuantity(value, "sheet"), expected);
  }
  assert.equal(gateUnits.formatGateQuantity(12.34, "piece"), "12.34");
  assert.equal(gateUnits.formatGateQuantity(0.001, "piece"), "<0.01");
});

test("unit switching uses cached quantities, keeps drilldown, and survives periodic refresh", async () => {
  const h = hookHarness();
  try {
    h.render();
    const base = { prd_name: "SAMPLE", prd_category: "FPC", process_group: "EFPC_GEN", gate_name: "FFPC", gate_order: 1, gate_state: "coming", lot_no: "LOT-A", qty: 900, pcs_per_sheet: 30, pri: 1, arrive_by: "2026-01-01", must_out: "2026-01-02" };
    const rows = [base, { ...base, due_date: "2026-02-01" }, { ...base, lot_no: "NEED WIP", gate_state: "need_wip", qty: 60 }];
    await h.succeed(h.requests.slice(), rows);
    let value = h.render();
    // Gate Arrival Schedule opens in lots (5076a2c).
    assert.equal(value.unitMode, "lot");
    assert.equal(value.summaryUnit, "lot");
    assert.equal(value.chartData[0].total, 1);
    assert.equal(value.chartDataByUnit.piece[0].total, 960);
    assert.equal(value.chartDataByUnit.sheet[0].total, 32);
    assert.equal(value.chartDataByUnit.lot[0].total, 1);
    assert.equal(value.chartDataByUnit.lot[0].need_wip, 0);
    value.selectDate("2026-01-01");
    await h.resolveView(rows);
    const afterDrilldownCount = h.requests.length;
    for (const [mode, unit, total] of [["piece", "piece", 960], ["sheet", "sheet", 32], ["lot", "lot", 1], ["all", "piece", 960]]) {
      h.render().setUnitMode(mode);
      value = h.render();
      assert.equal(value.summaryUnit, unit);
      assert.equal(value.chartData[0].total, total);
      assert.equal(value.tableStats.quantities.total[unit], total);
      assert.equal(value.filters.selectedDate, "2026-01-01");
      assert.equal(value.filteredTableRows.length, 3);
      assert.equal(h.requests.length, afterDrilldownCount);
    }
    value.setUnitMode("sheet");
    h.advanceTime(60000);
    h.listeners.get("visibilitychange")();
    await h.succeed(h.requests.filter(r => !r.settled), rows.map(row => ({ ...row, qty: row.qty * 2 })));
    value = h.render();
    assert.equal(value.unitMode, "sheet");
    assert.equal(value.chartData[0].total, 64);
    assert.equal(value.tableStats.totalLots, 1);
  } finally { h.unmount(); }
});


test("lot status filters all sections, composes with other filters and survives periodic refresh", async () => {
  const h = hookHarness();
  try {
    h.render();
    const base = {
      prd_name: "SAMPLE", process_group: "EFPC_GEN", gate_name: "FFPC", gate_order: 1,
      gate_state: "coming", arrive_by: "2026-01-01", must_out: "2026-01-02",
      pcs_per_sheet: 10, pri: 1,
    };
    const rows = [
      { ...base, lot_no: "LOT-W", lot_status: " wip ", qty: 10 },
      { ...base, lot_no: "LOT-P", lot_status: " pending ", qty: 20 },
      { ...base, lot_no: "LOT-N", lot_status: null, qty: 30 },
      { ...base, lot_no: "LOT-U", lot_status: "HOLD", qty: 40 },
      { ...base, lot_no: "NEED WIP", lot_status: null, gate_state: "need_wip", qty: 50 },
    ];
    await h.succeed(h.requests.slice(), rows);
    const check = (total, count) => {
      const value = h.render();
      assert.equal(value.gateFlowList.find(row => row.gate_name === "FFPC").quantities.total.piece, total);
      assert.equal(value.matrixRows.find(row => row.gate_name === "FFPC").todayCell.quantities.total.piece, total);
      assert.equal(value.chartDataByUnit.piece[0].total, total);
      assert.equal(value.tableStats.quantities.total.piece, total);
      assert.equal(value.filteredTableRows.length, count);
    };
    assert.equal(h.render().lotStatusFilter, "ALL");
    check(150, 5);
    h.render().setLotStatusFilter("WIP");
    await h.resolveView(rows);
    check(10, 1);
    h.render().setLotStatusFilter("PENDING");
    await h.resolveView(rows);
    check(20, 1);
    h.render().setSelectedProduct("NO-MATCH");
    await h.resolveView(rows);
    check(0, 0);
    h.render().setSelectedProduct("");
    h.render().setSearch("LOT-W");
    await h.resolveView(rows);
    check(0, 0);
    h.render().setSearch("");
    h.render().setStatusFilter("in_gate");
    await h.resolveView(rows);
    assert.equal(h.render().filteredTableRows.length, 0);
    assert.equal(h.render().chartDataByUnit.piece[0].total, 20);
    h.render().setStatusFilter("all");
    await h.resolveView(rows);
    h.advanceTime(60000);
    h.listeners.get("visibilitychange")();
    const doubledRows = rows.map(row => ({ ...row, qty: row.qty * 2 }));
    await h.succeed(h.requests.filter(r => !r.settled), doubledRows);
    assert.equal(h.render().lotStatusFilter, "PENDING");
    check(40, 1);
    h.render().setLotStatusFilter("ALL");
    await h.resolveView(doubledRows);
    check(300, 5);
  } finally { h.unmount(); }
});

test("process groups filter all gate sections using stored classification without summary API fallback", async () => {
  const h = hookHarness();
  try {
    h.render();
    const base = {
      prd_name: "SAMPLE", prd_category: "FULL", gate_name: "FFPC", gate_order: 1,
      gate_state: "coming", arrive_by: "2026-01-01", must_out: "2026-01-02",
      pcs_per_sheet: 10, pri: 1,
    };
    const rows = [
      { ...base, lot_no: "GEN", process_group: "EFPC_GEN", proc_disp: "AT-SYNTHETIC", qty: 10 },
      { ...base, lot_no: "AUTO", process_group: "EFPC_AUTO", proc_disp: "SYNTHETIC", qty: 20 },
      { ...base, gate_name: "MFPC", lot_no: "SMT", process_group: "SMT", proc_disp: "SYNTHETIC", qty: 30 },
      { ...base, lot_no: "NULL", process_group: null, qty: 40 },
      { ...base, lot_no: "MISSING", qty: 50 },
      { ...base, lot_no: "UNRECOGNIZED", process_group: "UNKNOWN", qty: 60 },
    ];
    await h.succeed(h.requests.slice(), rows);
    assert.equal(h.render().filters.category, "EFPC_GEN");
    assert.ok(!h.requests.some(request => request.url === "summary"));
    for (const [group, total, lots] of [["EFPC_GEN", 10, 1], ["EFPC_AUTO", 20, 1], ["SMT", 30, 1], ["ALL", 180, 5]]) {
      h.render().setCategory(group);
      const value = await h.resolveView(rows);
      const gate = group === "SMT" ? "MFPC" : "FFPC";
      assert.equal(value.gateFlowList.find(row => row.gate_name === gate).quantities.total.piece, total);
      assert.equal(value.matrixRows.find(row => row.gate_name === gate).todayCell.quantities.total.piece, total);
      assert.equal(value.chartDataByUnit.piece[0].total, total);
      assert.equal(value.tableStats.quantities.total.piece, total);
      assert.equal(value.filteredTableRows.length, lots);
    }
    h.render().setCategory("EFPC_AUTO");
    h.render().setSelectedProduct("NO-MATCH");
    await h.resolveView(rows);
    assert.equal(h.render().filteredTableRows.length, 0);
    h.render().setSelectedProduct("");
    h.render().setSearch("GEN");
    await h.resolveView(rows);
    assert.equal(h.render().tableStats.quantities.total.piece, 0);
    h.render().setSearch("");
    h.render().selectDate("2026-01-02");
    h.render().setCurrentProcessFilter("SYNTHETIC");
    h.render().setSelectedProduct("SAMPLE");
    h.render().setCategory("EFPC_GEN");
    let value = await h.resolveView(rows);
    assert.equal(value.filters.selectedDate, null);
    assert.equal(value.filters.selectedProduct, "");
    assert.equal(value.currentProcessFilter, "");
    assert.deepEqual(Array.from(value.availableProducts), ["SAMPLE"]);
    h.advanceTime(60000);
    h.listeners.get("visibilitychange")();
    await h.succeed(h.requests.filter(r => !r.settled), rows.map(row => ({ ...row, qty: row.qty * 2 })));
    value = h.render();
    assert.equal(value.filters.category, "EFPC_GEN");
    assert.equal(value.tableStats.quantities.total.piece, 20);
  } finally { h.unmount(); }
});

test("overview and schedule share the same established gate list in every group", async () => {
  const h = hookHarness();
  try {
    h.render();
    const rows907 = [
      { gate_name: "FFPC", gate_order: 1, process_group: "EFPC_GEN" },
      { gate_name: "FVAC", gate_order: 2, process_group: "EFPC_AUTO" },
      { gate_name: "SMT", gate_order: 3, process_group: "SMT" },
    ];
    await h.succeed(h.requests.slice(), rows907);
    const fpcGen = ["FFPC", "FVAC", "FADL", "FIN", "W/H"];
    const fpcAuto = ["FFPC", "AT-FVAC", "AT-FADL", "AT-FIN", "W/H"];
    const fpcNon = ["FFPC", "NON-FADL", "NON-FBLK", "NON-FIN", "W/H"];
    const fpcAll = ["FFPC", "FVAC", "AT-FVAC", "FADL", "AT-FADL", "NON-FADL", "NON-FBLK", "FIN", "AT-FIN", "NON-FIN", "W/H"];
    const smt = ["MFPC", "MMOT", "MBLK", "MFIN", "MW/H"];
    for (const [group, gates] of [["EFPC_GEN", fpcGen], ["EFPC_AUTO", fpcAuto], ["EFPC_NON", fpcNon], ["SMT", smt], ["ALL", [...fpcAll, ...smt]]]) {
      h.render().setCategory(group);
      const value = await h.resolveView(rows907);
      assert.deepEqual(Array.from(value.availableGates), gates);
      assert.deepEqual(Array.from(value.gateFlowList, row => row.gate_name), gates);
      assert.deepEqual(Array.from(value.matrixRows, row => row.gate_name), gates);
      assert.ok(gates.includes(value.filters.selectedGate));
    }
  } finally { h.unmount(); }
});

test("arrival schedule keeps the established FPC and SMT rows in every group", async () => {
  const h = hookHarness();
  try {
    h.render();
    const base = { prd_name: "SAMPLE", prd_category: "FPC", gate_order: 1, gate_state: "coming", arrive_by: "2026-01-01", must_out: "2026-01-02", qty: 10 };
    const rows933 = [
      { ...base, gate_name: "SHIP", process_group: "EFPC_GEN", lot_no: "EXTRA-GATE" },
      { ...base, gate_name: "FFPC", process_group: "EFPC_AUTO", lot_no: "AUTO" },
      { ...base, prd_category: "SMT", gate_name: "MMOT", process_group: "SMT", lot_no: "SMT" },
    ];
    await h.succeed(h.requests.slice(), rows933);
    const fpcGen = ["FFPC", "FVAC", "FADL", "FIN", "W/H"];
    const fpcAuto = ["FFPC", "AT-FVAC", "AT-FADL", "AT-FIN", "W/H"];
    const fpcNon = ["FFPC", "NON-FADL", "NON-FBLK", "NON-FIN", "W/H"];
    const fpcAll = ["FFPC", "FVAC", "AT-FVAC", "FADL", "AT-FADL", "NON-FADL", "NON-FBLK", "FIN", "AT-FIN", "NON-FIN", "W/H"];
    const smt = ["MFPC", "MMOT", "MBLK", "MFIN", "MW/H"];
    for (const [group, expected] of [["EFPC_GEN", fpcGen], ["EFPC_AUTO", fpcAuto], ["EFPC_NON", fpcNon], ["SMT", smt], ["ALL", [...fpcAll, ...smt]]]) {
      h.render().setCategory(group);
      let value = await h.resolveView(rows933);
      assert.deepEqual(Array.from(value.matrixRows, row => row.gate_name), expected);
      assert.equal(value.filters.selectedGate, group === "SMT" ? "MFPC" : "FFPC");
      assert.equal(value.matrixRows[0].todayCell.quantities.total.piece, group === "EFPC_AUTO" || group === "ALL" ? 10 : 0);
      assert.ok(value.matrixRows.every(row => row.days.length === 14));
      value.selectGate(expected.at(-1));
      value = await h.resolveView(rows933);
      assert.equal(value.filters.selectedGate, expected.at(-1));
      assert.equal(value.chartDataByUnit.piece.length, 15);
      assert.ok(value.chartDataByUnit.piece.every(day => day.total === 0));
      assert.equal(value.filteredTableRows.length, 0);
    }
    h.render().setCategory("EFPC_GEN");
    h.render().selectGate("SHIP");
    await h.resolveView(rows933);
    assert.equal(h.render().filters.selectedGate, "FFPC");
    assert.equal(h.render().chartDataByUnit.piece[0].total, 0);
    h.render().setSearch("NO-MATCH");
    await h.resolveView(rows933);
    assert.deepEqual(Array.from(h.render().matrixRows, row => row.gate_name), fpcGen);
    assert.ok(h.render().matrixRows.every(row => row.todayCell.quantities.total.piece === 0));
  } finally { h.unmount(); }
});

test("table API returns the stored process group including null values", async () => {
  const routes = new Map();
  const expectedRows = [{ process_group: "EFPC_GEN" }, { process_group: "EFPC_AUTO" }, { process_group: "SMT" }, { process_group: null }];
  let queryText;
  const context = {
    module: { exports: {} },
    process: { env: {} },
    require(name) {
      if (name === "express") return { Router: () => ({ get: (url, handler) => routes.set(url, handler) }) };
      if (name.endsWith("/config")) return { pool_smart: { query: async (sql, params) => {
        queryText = sql;
        assert.deepEqual(Array.from(params), []);
        return { rows: expectedRows };
      } } };
      if (name.endsWith("/workingCalendar")) return {};
      if (name.endsWith("/gateCalendarCache")) return require("../routes/10.17.87.244/Planning System/WorkingDayCalendar/gateCalendarCache");
      if (name.endsWith("/gateTableCache")) return require("../routes/10.17.87.244/Planning System/Planning Summary Gate/gateTableCache");
      if (name.endsWith("/routedGates")) return require("../routes/10.17.87.244/Planning System/Planning Summary Gate/routedGates");
      if (name.endsWith("/gateViewCalc")) return require("../routes/10.17.87.244/Planning System/Planning Summary Gate/gateViewCalc");
      if (name.endsWith("/gateTablePerformance")) return {
        createGateTableProfiler: pool => require("../routes/10.17.87.244/Planning System/Planning Summary Gate/gateTablePerformance").createGateTableProfiler(pool, { enabled: false }),
      };
      throw new Error("Unexpected dependency");
    },
  };
  vm.runInNewContext(fs.readFileSync(path.join(routesRoot, routePath), "utf8"), context);
  const res = { set() {}, json(body) { this.body = body; } };
  await routes.get("/table")({ query: {} }, res);
  assert.match(queryText, /proc_disp,\s+process_group,\s+seq,/);
  // Gates outside the product routing (e.g. FVAC for an FFPC -> FIN product) are left out.
  assert.match(queryText, /FROM \(\s+SELECT g\.\*\s+FROM planning\.planning_summary_gate g\s+LEFT JOIN \(/);
  assert.match(queryText, /WHERE rt\.prd_name IS NULL OR g\.gate_name = ANY\(rt\.gates\)\) planning_summary_gate/);
  assert.match(queryText, /WHEN 'MBLK1' THEN 'MBLK'/);
  assert.doesNotMatch(queryText, /WHEN 'AT-/);
  assert.equal(res.body.status, "OK");
  assert.deepEqual(res.body.data, expectedRows);
});

test("period counts deduplicate a physical lot across dates without changing daily drilldown", async () => {
  const h = hookHarness();
  try {
    h.render();
    const base = { prd_name: "SAMPLE", prd_category: "FPC", process_group: "EFPC_GEN", gate_name: "FFPC", gate_order: 1, gate_state: "coming", lot_no: "LOT-A", qty: 90, pcs_per_sheet: 30, pri: 1, arrive_by: "2026-01-01", must_out: "2026-01-03" };
    const rows1011 = [base, { ...base, arrive_by: "2026-01-02", due_date: "2026-02-01" }];
    await h.succeed(h.requests.slice(), rows1011);
    const value = h.render();
    assert.equal(value.gateFlowList[0].quantities.total.lot, 1);
    assert.equal(value.gateFlowList[0].quantities.total.piece, 90);
    assert.equal(value.chartDataByUnit.lot[0].total, 1);
    assert.equal(value.chartDataByUnit.lot[1].total, 1);
    value.selectDate("2026-01-02");
    await h.resolveView(rows1011);
    assert.equal(h.render().tableStats.totalLots, 1);
    assert.equal(h.render().filteredTableRows.length, 1);
  } finally { h.unmount(); }
});

test("SMT filter includes FULL products at SMT gates and keeps them out of FPC-GEN/FPC-AUTO product lists", async () => {
  const h = hookHarness();
  try {
    h.render();
    const base = {
      gate_order: 6, gate_state: "coming", arrive_by: "2026-01-01", must_out: "2026-01-02",
      pcs_per_sheet: 10, pri: 1, qty: 100,
    };
    const rows1032 = [
      { ...base, prd_name: "PRD-FPC", prd_category: "FPC", gate_name: "FFPC", gate_order: 1, lot_no: "LOT-FPC", process_group: "EFPC_GEN" },
      { ...base, prd_name: "PRD-FULL-SMT-ONLY", prd_category: "FULL", gate_name: "MMOT", lot_no: "LOT-FULL-GEN", process_group: "EFPC_GEN" },
      { ...base, prd_name: "PRD-FULL-AUTO", prd_category: "FULL", gate_name: "MMOT", lot_no: "LOT-FULL-AUTO", process_group: "EFPC_AUTO" },
      { ...base, prd_name: "PRD-SMT", prd_category: "SMT", gate_name: "MMOT", lot_no: "LOT-SMT", process_group: "SMT" },
    ];
    await h.succeed(h.requests.slice(), rows1032);

    // In FPC-GEN, SMT-gate FULL products must not appear in availableProducts or FPC gates.
    assert.deepEqual(Array.from(h.render().availableProducts), ["PRD-FPC"]);

    // In SMT, all 3 lots visiting MMOT (FULL GEN, FULL AUTO, and SMT) must appear.
    h.render().setCategory("SMT");
    h.render().selectGate("MMOT");
    const smt = await h.resolveView(rows1032);
    assert.equal(smt.gateFlowList.find(g => g.gate_name === "MMOT").quantities.total.lot, 3);
    assert.equal(smt.tableStats.totalLots, 3);
    assert.deepEqual(Array.from(smt.availableProducts), ["PRD-FULL-AUTO", "PRD-FULL-SMT-ONLY", "PRD-SMT"]);

    // ALL and SMT must agree on MMOT total lots.
    h.render().setCategory("ALL");
    h.render().selectGate("MMOT");
    const all = await h.resolveView(rows1032);
    assert.equal(all.gateFlowList.find(g => g.gate_name === "MMOT").quantities.total.lot, 3);
  } finally { h.unmount(); }
});
