const DEFAULT_GATES_FPC = [
  "FFPC", "FVAC", "AT-FVAC", "FADL", "AT-FADL", "NON-FADL", "NON-FBLK", "FIN", "AT-FIN", "NON-FIN", "W/H",
];
const DEFAULT_GATES_SMT = ["MFPC", "MMOT", "MBLK", "MFIN", "MW/H"];

const FPC_GATES = new Set(DEFAULT_GATES_FPC);
const SMT_GATES = new Set(DEFAULT_GATES_SMT);
const FPC_AUTO_GATES = new Set(["AT-FVAC", "AT-FADL", "AT-FIN"]);
// The FPC-NON line (NDB/NDN products), named so by smartfactory prd_routing_master.
const FPC_NON_GATES = new Set(["NON-FADL", "NON-FBLK", "NON-FIN"]);
const FPC_SHARED_GATES = new Set(["FFPC", "W/H"]);

const GATE_LABELS = {
  FVAC: "VAC",
  "AT-FVAC": "VAC (AUTO)",
  FADL: "LAM",
  "AT-FADL": "LAM (AUTO)",
  "AT-FIN": "FIN (AUTO)",
  "NON-FADL": "LAM (NON)",
  "NON-FBLK": "FBLK (NON)",
  "NON-FIN": "FIN (NON)",
  MMOT: "MOT",
  MMOT1: "MOT",
  MBLK1: "MBLK",
};

const WEEKDAY_NAMES = ["SUN", "MON", "TUE", "WED", "THU", "FRI", "SAT"];
const VALID_CATEGORIES = new Set(["ALL", "EFPC_GEN", "EFPC_AUTO", "EFPC_NON", "SMT"]);
const VALID_ACTION_TABS = new Set(["all", "today", "in_gate", "need_wip"]);
const VALID_STATUS_FILTERS = new Set(["all", "in_gate", "coming", "need_wip"]);
const VALID_LOT_STATUSES = new Set(["ALL", "WIP", "PENDING"]);
const VALID_SORT_KEYS = new Set([
  "default",
  "prd_name",
  "due_date",
  "lot_no",
  "cal_net_required",
  "net_wip_qty",
  "proc_disp",
  "scan_in",
]);
const textCollator = new Intl.Collator("en", { numeric: true, sensitivity: "base" });

const formatGateName = (gate) => {
  const name = gate?.replace(/\u00a0/g, " ").trim() ?? "";
  return GATE_LABELS[name.toUpperCase()] ?? name;
};

const formatGateTransition = (gate, nextGate) => {
  const from = formatGateName(gate) || "ไม่ทราบต้นทาง";
  const to = formatGateName(nextGate) || "ไม่ทราบปลายทาง";
  return `${from} → ${to}`;
};

const formatDateFull = (dtStr) => {
  if (!dtStr || dtStr.length < 10) return "-";
  return `${dtStr.slice(8, 10)}/${dtStr.slice(5, 7)}/${dtStr.slice(0, 4)}`;
};

const addDaysIso = (isoDate, deltaDays) => {
  const ms = Date.parse(`${String(isoDate).slice(0, 10)}T00:00:00Z`);
  if (!Number.isFinite(ms)) return isoDate;
  return new Date(ms + deltaDays * 86400000).toISOString().slice(0, 10);
};

const isValidIsoDate = (value) => {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const ms = Date.parse(`${value}T00:00:00Z`);
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === value;
};

const buildCalendarDays = (todayStr, planWindow) => {
  const count = planWindow === "1m" ? 28 : 14;
  const baseMs = Date.parse(`${todayStr}T00:00:00Z`);
  const days = [];
  for (let i = 1; i <= count; i++) {
    const d = new Date(baseMs + i * 86400000);
    const dateStr = d.toISOString().slice(0, 10);
    days.push({
      dateStr,
      dayName: WEEKDAY_NAMES[d.getUTCDay()],
      dateDisplay: `${dateStr.slice(8, 10)}/${dateStr.slice(5, 7)}`,
      isToday: false,
      isHoliday: false,
    });
  }
  return days;
};

// The FPC line a gate belongs to: AT- gates are FPC-AUTO, NON- gates FPC-NON, the rest FPC-GEN.
const fpcLineOf = (gate) => (FPC_AUTO_GATES.has(gate) ? "EFPC_AUTO" : FPC_NON_GATES.has(gate) ? "EFPC_NON" : "EFPC_GEN");

const gateInCategory = (gate, side, category) => {
  if (category === "ALL") return true;
  if (category === "SMT") return side === "SMT";
  if (side !== "FPC") return false;
  if (FPC_SHARED_GATES.has(gate)) return true;
  return fpcLineOf(gate) === category;
};

const resolveGateSide = (gateName) => {
  const gate = gateName?.trim() ?? "";
  if (!gate) return null;
  if (SMT_GATES.has(gate)) return "SMT";
  if (FPC_GATES.has(gate)) return "FPC";
  return null;
};

const matchesGateCategory = (gateName, processGroup, category) => {
  if (category === "ALL") return true;
  const side = resolveGateSide(gateName);
  if (category === "SMT") {
    return side === "SMT" || (side === null && processGroup === "SMT");
  }
  return side !== "SMT" && processGroup === category;
};

const nonNegative = (value) => {
  if (typeof value !== "number" && typeof value !== "string") return null;
  if (typeof value === "string" && value.trim() === "") return null;
  const num = Number(value);
  return Number.isFinite(num) && num >= 0 ? num : null;
};

const isGateNeedWip = (row) =>
  row.gate_state === "need_wip" || (row.lot_no?.trim().toUpperCase() === "NEED WIP");

const emptyValues = () => ({ piece: 0, sheet: 0, lot: 0 });
const sumNullable = (left, right) => {
  if (left === null || right === null) return null;
  const result = left + right;
  return Number.isFinite(result) ? result : null;
};

const summarizeGateQuantities = (rows) => {
  const result = {
    total: emptyValues(),
    in_gate: emptyValues(),
    coming: emptyValues(),
    need_wip: emptyValues(),
    other: emptyValues(),
    needCount: 0,
    unidentifiedCount: 0,
  };
  const groups = new Map();
  const rank = { in_gate: 3, coming: 2, other: 1, need_wip: 0 };

  for (let index = 0; index < rows.length; index++) {
    const row = rows[index];
    if (row.gate_state === "passed") continue;
    const need = isGateNeedWip(row);
    const lot = row.lot_no?.trim() ?? "";
    const product = row.prd_name?.trim() ?? "";
    const actualLot = !need && lot !== "";
    const state = need
      ? "need_wip"
      : row.gate_state === "in_gate" || row.gate_state === "coming"
        ? row.gate_state
        : "other";
    const identity = actualLot
      ? ["lot", row.gate_name, lot]
      : [need ? "need" : "unidentified", row.gate_name, row.prd_name, row.item, row.po_no, row.due_date, row.pri, row.arrive_by, need ? null : index];
    const key = JSON.stringify(identity);
    const piece = nonNegative(row.qty);
    const parsedRate = nonNegative(row.pcs_per_sheet);
    const rate = parsedRate !== null && parsedRate > 0 ? parsedRate : null;
    const existing = groups.get(key);
    if (existing) {
      existing.piece = existing.product !== product || existing.piece === null || piece === null
        ? null
        : Math.max(existing.piece, piece);
      if (existing.rate !== rate) existing.rate = null;
      if (rank[state] > rank[existing.state]) existing.state = state;
    } else {
      groups.set(key, { state, piece, rate, actualLot, product });
    }
  }

  for (const group of groups.values()) {
    const converted = group.piece === 0
      ? 0
      : group.piece !== null && group.rate !== null
        ? group.piece / group.rate
        : null;
    const sheet = converted !== null && Number.isFinite(converted) ? converted : null;
    const values = { piece: group.piece, sheet, lot: group.actualLot ? 1 : 0 };
    for (const target of [result[group.state], result.total]) {
      target.piece = sumNullable(target.piece, values.piece);
      target.sheet = sumNullable(target.sheet, values.sheet);
      target.lot += values.lot;
    }
    if (group.state === "need_wip") result.needCount++;
    else if (!group.actualLot) result.unidentifiedCount++;
  }
  return result;
};

const isPendingArrival = (row) =>
  row.gate_state === "coming" || row.gate_state === "need_wip";

const isDetailTableRow = (row, today) =>
  row.gate_state !== "passed" && (
    isPendingArrival(row) || row.gate_state === "in_gate" || (
      (!row.must_out || row.must_out >= today) &&
      (!row.arrive_by || row.arrive_by >= today)
    )
  );

const getCurrentProcess = (row) => {
  if (row.lot_no === "NEED WIP" || row.gate_state === "need_wip" || row.status === "need wip") return "";
  return row.proc_disp?.trim() || row.current_gate?.trim() || "";
};

const getSortValue = (row, key) => {
  if (key === "cal_net_required") {
    const raw = row[key];
    if (raw == null || String(raw).trim() === "") return null;
    const value = Math.abs(Number(raw));
    return Number.isFinite(value) ? value : null;
  }
  if (key === "net_wip_qty") {
    const raw = row[key];
    if (raw == null || String(raw).trim() === "") return null;
    const value = Number(raw);
    return Number.isFinite(value) ? value : null;
  }
  const isNeedWip = row.lot_no === "NEED WIP" || row.gate_state === "need_wip" || row.status === "need wip";
  if (key === "lot_no" && isNeedWip) return "NEED WIP";
  if (key === "proc_disp") {
    if (isNeedWip) return null;
    return [row.proc_disp?.trim(), row.current_gate?.trim()].filter(Boolean).join(" ") || null;
  }
  return row[key]?.trim() || null;
};

const sortActionRows = (rows, sortKey, sortDirection) => {
  if (sortKey === "default") return rows;
  const direction = sortDirection === "asc" ? 1 : -1;
  return [...rows].sort((a, b) => {
    const left = getSortValue(a, sortKey);
    const right = getSortValue(b, sortKey);
    if (left === null) return right === null ? 0 : 1;
    if (right === null) return -1;
    return direction * (typeof left === "number" && typeof right === "number"
      ? left - right
      : textCollator.compare(String(left), String(right)));
  });
};

const buildLotRouteSteps = (row, productRows, selectedGateName) => {
  const isNeedWip =
    row.lot_no === "NEED WIP" || row.gate_state === "need_wip" || row.status === "need wip";
  const lotTrimmed = row.lot_no?.trim() ?? "";

  let candidates;
  if (!isNeedWip && lotTrimmed) {
    candidates = productRows.filter(
      (r) => r.prd_name === row.prd_name && (r.lot_no?.trim() ?? "") === lotTrimmed
    );
  } else {
    candidates = productRows.filter(
      (r) =>
        r.prd_name === row.prd_name &&
        (r.lot_no === "NEED WIP" || r.gate_state === "need_wip" || r.status === "need wip") &&
        r.due_date === row.due_date
    );
  }
  if (candidates.length === 0) candidates = [row];

  const byGate = new Map();
  for (const c of candidates) {
    const existing = byGate.get(c.gate_name);
    if (!existing) {
      byGate.set(c.gate_name, c);
      continue;
    }
    const cSameDue = c.due_date === row.due_date ? 1 : 0;
    const exSameDue = existing.due_date === row.due_date ? 1 : 0;
    if (cSameDue !== exSameDue) {
      if (cSameDue > exSameDue) byGate.set(c.gate_name, c);
      continue;
    }
    const cSameQty = c.qty === row.qty ? 1 : 0;
    const exSameQty = existing.qty === row.qty ? 1 : 0;
    if (cSameQty !== exSameQty) {
      if (cSameQty > exSameQty) byGate.set(c.gate_name, c);
      continue;
    }
    if (Math.abs((c.pri || 0) - (row.pri || 0)) < Math.abs((existing.pri || 0) - (row.pri || 0))) {
      byGate.set(c.gate_name, c);
    }
  }

  const productRouteRows = productRows.filter(
    (r) =>
      r.prd_name === row.prd_name &&
      (!row.routing_case || !r.routing_case || r.routing_case === row.routing_case)
  );
  const templateByGate = new Map();
  for (const pr of productRouteRows) {
    const ex = templateByGate.get(pr.gate_name);
    if (!ex || (pr.gate_order || 999) < (ex.gate_order || 999)) {
      templateByGate.set(pr.gate_name, pr);
    }
  }

  for (const [gName, tmpl] of templateByGate.entries()) {
    if (!byGate.has(gName)) {
      byGate.set(gName, {
        ...row,
        gate_name: gName,
        gate_order: tmpl.gate_order,
        next_gate: tmpl.next_gate,
        lead_days: tmpl.lead_days,
        arrive_by: gName === row.first_gate ? (row.start_by ?? null) : null,
        start_by: gName === row.first_gate ? (row.start_by ?? null) : null,
        must_out: "",
      });
    }
  }

  const sortedGates = Array.from(byGate.values()).sort(
    (a, b) => (a.gate_order || 0) - (b.gate_order || 0)
  );

  const rawDates = sortedGates.map((g) => g.arrive_by || g.start_by || g.must_out || null);
  for (let i = rawDates.length - 2; i >= 0; i--) {
    if (!rawDates[i] && rawDates[i + 1]) {
      const lead = Number(sortedGates[i].lead_days) || 0;
      rawDates[i] = addDaysIso(rawDates[i + 1], -lead);
    }
  }
  for (let i = 1; i < rawDates.length; i++) {
    if (!rawDates[i] && rawDates[i - 1]) {
      const lead = Number(sortedGates[i - 1].lead_days) || 0;
      rawDates[i] = addDaysIso(rawDates[i - 1], lead);
    }
  }

  return sortedGates.map((g, idx) => ({
    gateRaw: g.gate_name,
    gateLabel: formatGateName(g.gate_name) || g.gate_name,
    dateFull: formatDateFull(rawDates[idx]),
    leadDays: g.lead_days != null ? Number(g.lead_days) : null,
    isCurrentGate: !isNeedWip && Boolean(row.current_gate && row.current_gate === g.gate_name),
    isSelectedGate: g.gate_name === selectedGateName,
  }));
};

const toTableDisplayRow = (row, routeSteps) => ({
  pri: row.pri,
  prd_name: row.prd_name,
  due_date: row.due_date,
  status: row.status,
  lot_no: row.lot_no,
  qty: row.qty,
  pcs_per_sheet: row.pcs_per_sheet,
  cal_net_required: row.cal_net_required,
  net_wip_qty: row.net_wip_qty,
  process_group: row.process_group,
  routing_case: row.routing_case,
  first_gate: row.first_gate,
  current_gate: row.current_gate,
  proc_disp: row.proc_disp,
  scan_in: row.scan_in,
  lot_status: row.lot_status,
  gate_name: row.gate_name,
  gate_order: row.gate_order,
  next_gate: row.next_gate,
  lead_days: row.lead_days,
  gate_state: row.gate_state,
  start_by: row.start_by,
  arrive_by: row.arrive_by,
  must_out: row.must_out,
  is_hold: row.is_hold,
  is_late: row.is_late,
  on_time: row.on_time,
  route_steps: routeSteps,
});

const bangkokTodayIso = (now = new Date()) =>
  new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Bangkok",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);

const buildGateViewPayload = (sourceRows, options = {}) => {
  const todayStr = isValidIsoDate(options.today)
    ? options.today
    : bangkokTodayIso();
  const category = VALID_CATEGORIES.has(options.category) ? options.category : "EFPC_GEN";
  const planWindow = options.planWindow === "1m" ? "1m" : "2w";
  const skipHolidays = options.skipHolidays !== false;
  const selectedProduct = String(options.selectedProduct || "").trim();
  const search = String(options.search || "");
  const selectedDate = options.selectedDate ? String(options.selectedDate).trim() : null;
  const actionTab = VALID_ACTION_TABS.has(options.actionTab) ? options.actionTab : "all";
  const statusFilter = VALID_STATUS_FILTERS.has(options.statusFilter) ? options.statusFilter : "all";
  const lotStatusFilter = VALID_LOT_STATUSES.has(options.lotStatusFilter) ? options.lotStatusFilter : "ALL";
  const currentProcessFilter = String(options.currentProcessFilter || "");
  const sortKey = VALID_SORT_KEYS.has(options.sortKey) ? options.sortKey : "default";
  const sortDirection = options.sortDirection === "asc" ? "asc" : "desc";
  const parsedPage = Number.parseInt(options.page, 10);
  const parsedPageSize = Number.parseInt(options.pageSize, 10);
  const pageSize = Number.isFinite(parsedPageSize) ? Math.min(200, Math.max(1, parsedPageSize)) : 50;

  const availableGates = category === "ALL"
    ? [...DEFAULT_GATES_FPC, ...DEFAULT_GATES_SMT]
    : category === "SMT"
      ? DEFAULT_GATES_SMT
      : DEFAULT_GATES_FPC.filter((gate) => gateInCategory(gate, "FPC", category));

  const selectedGate = availableGates.includes(options.selectedGate)
    ? options.selectedGate
    : availableGates[0] || "";

  const baseRows = skipHolidays
    ? sourceRows
    : sourceRows.map((row) => ({
      ...row,
      start_by: row.start_by_no_skip ?? row.start_by,
      arrive_by: row.arrive_by_no_skip ?? row.arrive_by,
      must_out: row.must_out_no_skip ?? row.must_out,
    }));

  const categoryRows = category === "ALL"
    ? baseRows
    : baseRows.filter((r) => matchesGateCategory(r.gate_name, r.process_group, category));

  const productSet = new Set();
  for (let i = 0; i < categoryRows.length; i++) {
    const r = categoryRows[i];
    if (r.must_out && r.must_out < todayStr && !isPendingArrival(r) && r.gate_state !== "in_gate") continue;
    const p = r.prd_name?.trim();
    if (p) productSet.add(p);
  }
  const availableProducts = Array.from(productSet).sort((a, b) => a.localeCompare(b));

  const q = search.toLowerCase().trim();
  const normalizedQ = q.replace(/\s*(?:->|\u2192)\s*/g, " \u2192 ");
  const globallyFilteredRows = (!selectedProduct && !q && lotStatusFilter === "ALL")
    ? categoryRows
    : categoryRows.filter((r) => {
      if (lotStatusFilter !== "ALL" && r.lot_status?.trim().toUpperCase() !== lotStatusFilter) {
        return false;
      }
      if (selectedProduct && r.prd_name !== selectedProduct) {
        return false;
      }
      if (q) {
        const matchesText =
          (r.prd_name && r.prd_name.toLowerCase().includes(q)) ||
          (r.lot_no && r.lot_no.toLowerCase().includes(q)) ||
          (r.item && r.item.toLowerCase().includes(q)) ||
          (r.po_no && r.po_no.toLowerCase().includes(q)) ||
          (r.status && r.status.toLowerCase().includes(q)) ||
          [
            r.current_gate,
            r.gate_name,
            r.next_gate,
            formatGateName(r.current_gate),
            formatGateTransition(r.gate_name, r.next_gate),
          ].some((value) => value?.toLowerCase().includes(normalizedQ));
        if (!matchesText) return false;
      }
      return true;
    });

  const calendarDays = buildCalendarDays(todayStr, planWindow);
  const visibleDates = new Set([todayStr, ...calendarDays.map((day) => day.dateStr)]);
  const rowsByGate = new Map();
  for (let i = 0; i < globallyFilteredRows.length; i++) {
    const r = globallyFilteredRows[i];
    if (r.gate_state === "passed") continue;
    if (!r.arrive_by || !visibleDates.has(r.arrive_by)) continue;
    let arr = rowsByGate.get(r.gate_name);
    if (!arr) {
      arr = [];
      rowsByGate.set(r.gate_name, arr);
    }
    arr.push(r);
  }

  const detailRowsByGate = new Map();
  for (const row of globallyFilteredRows) {
    if (!isDetailTableRow(row, todayStr)) continue;
    const gateRows = detailRowsByGate.get(row.gate_name);
    if (gateRows) gateRows.push(row);
    else detailRowsByGate.set(row.gate_name, [row]);
  }

  const gateFlowList = availableGates.map((gate, index) => {
    const rows = rowsByGate.get(gate) || [];
    const quantities = summarizeGateQuantities(rows);
    return {
      gate_name: gate,
      gate_order: index + 1,
      quantities,
      in_gate_count: quantities.in_gate.lot,
      in_gate_qty: quantities.in_gate.piece ?? 0,
      coming_count: quantities.coming.lot,
      need_wip_count: quantities.needCount,
      must_out_today_count: rows.filter((row) => row.must_out === todayStr).length,
      on_schedule_today_count: rows.filter(
        (row) => row.must_out === todayStr && row.on_time === true && !row.is_late && !row.is_hold && row.lot_status !== "HOLD"
      ).length,
      hold_count: rows.filter((row) => row.is_hold || row.lot_status === "HOLD").length,
      late_count: 0,
    };
  });

  const todayDisplay = `${todayStr.slice(8, 10)}/${todayStr.slice(5, 7)}`;
  const matrixRows = availableGates.map((gate, index) => {
    const buckets = new Map();
    for (const row of rowsByGate.get(gate) || []) {
      if (!row.arrive_by) continue;
      const bucket = buckets.get(row.arrive_by);
      if (bucket) bucket.push(row);
      else buckets.set(row.arrive_by, [row]);
    }
    const makeCell = (date) => {
      const quantities = summarizeGateQuantities(buckets.get(date.dateStr) || []);
      return {
        ...date,
        isLate: false,
        quantities,
        lotsCount: quantities.total.lot,
        needCount: quantities.needCount,
        inGateCount: quantities.in_gate.lot,
        comingCount: quantities.coming.lot,
      };
    };
    return {
      gate_name: gate,
      gate_order: index + 1,
      lateCell: {
        ...makeCell({ dateStr: "late", dayName: "LATE", dateDisplay: "Overdue", isToday: false, isHoliday: false }),
        isLate: true,
      },
      todayCell: makeCell({
        dateStr: todayStr,
        dayName: "TODAY",
        dateDisplay: todayDisplay,
        isToday: true,
        isHoliday: false,
      }),
      days: calendarDays.map(makeCell),
    };
  });

  const selectedMatrix = matrixRows.find((row) => row.gate_name === selectedGate);
  const selectedCells = selectedMatrix ? [selectedMatrix.todayCell, ...selectedMatrix.days] : [];
  const chartForUnit = (unit) => selectedCells.map((cell) => ({
    dateLabel: cell.isToday ? "Today" : cell.dateDisplay,
    fullDate: cell.dateStr,
    in_gate: cell.quantities.in_gate[unit],
    coming: cell.quantities.coming[unit],
    need_wip: cell.quantities.need_wip[unit],
    other: cell.quantities.other[unit],
    total: cell.quantities.total[unit],
    needCount: cell.needCount,
    isHoliday: cell.isHoliday,
    isToday: cell.isToday,
  }));
  const chartDataByUnit = {
    piece: chartForUnit("piece"),
    sheet: chartForUnit("sheet"),
    lot: chartForUnit("lot"),
  };

  const gateDetailRows = detailRowsByGate.get(selectedGate) || [];
  const processSet = new Set();
  for (const row of gateDetailRows) {
    const process = getCurrentProcess(row);
    if (process) processSet.add(process);
  }
  const availableCurrentProcesses = [...processSet].sort((a, b) => a.localeCompare(b));

  let filteredTableRows = gateDetailRows;
  if (selectedDate) {
    filteredTableRows = (rowsByGate.get(selectedGate) || []).filter((r) => r.arrive_by === selectedDate);
  } else if (actionTab === "today") {
    filteredTableRows = filteredTableRows.filter((r) => r.arrive_by === todayStr);
  } else if (actionTab === "in_gate") {
    filteredTableRows = filteredTableRows.filter((r) => r.gate_state === "in_gate");
  } else if (actionTab === "need_wip") {
    filteredTableRows = filteredTableRows.filter((r) => r.gate_state === "need_wip");
  }
  if (statusFilter !== "all") {
    filteredTableRows = filteredTableRows.filter((r) => r.gate_state === statusFilter);
  }
  if (currentProcessFilter) {
    filteredTableRows = filteredTableRows.filter((r) => getCurrentProcess(r) === currentProcessFilter);
  }
  filteredTableRows = [...filteredTableRows].sort((a, b) => (a.pri || 9999) - (b.pri || 9999));

  const tableQuantities = summarizeGateQuantities(filteredTableRows);
  const tableStats = {
    quantities: tableQuantities,
    inGateLots: tableQuantities.in_gate.lot,
    comingLots: tableQuantities.coming.lot,
    needWipLots: tableQuantities.needCount,
    totalLots: tableQuantities.total.lot,
    totalPcs: tableQuantities.total.piece,
  };

  const sortedRows = sortActionRows(filteredTableRows, sortKey, sortDirection);
  const totalRows = sortedRows.length;
  const totalPages = Math.max(1, Math.ceil(totalRows / pageSize));
  const safePage = Number.isFinite(parsedPage) ? Math.min(Math.max(1, parsedPage), totalPages) : 1;
  const startIdx = (safePage - 1) * pageSize;
  const slicedRows = sortedRows.slice(startIdx, startIdx + pageSize);

  // Index the full snapshot by prd_name once so route timeline reconstruction stays O(pageSize)
  const rowsByProduct = new Map();
  for (let i = 0; i < baseRows.length; i++) {
    const r = baseRows[i];
    if (!r.prd_name) continue;
    let arr = rowsByProduct.get(r.prd_name);
    if (!arr) {
      arr = [];
      rowsByProduct.set(r.prd_name, arr);
    }
    arr.push(r);
  }

  const rows = slicedRows.map((row) =>
    toTableDisplayRow(
      row,
      buildLotRouteSteps(row, rowsByProduct.get(row.prd_name) || [], selectedGate)
    )
  );

  return {
    hasData: baseRows.length > 0,
    todayStr,
    availableGates,
    selectedGate,
    availableProducts,
    availableCurrentProcesses,
    calendarDays,
    gateFlowList,
    matrixRows,
    chartDataByUnit,
    tableStats,
    rows,
    totalRows,
    totalPages,
    page: safePage,
    pageSize,
  };
};

module.exports = {
  DEFAULT_GATES_FPC,
  DEFAULT_GATES_SMT,
  buildGateViewPayload,
  buildLotRouteSteps,
  formatGateName,
  formatGateTransition,
  gateInCategory,
  isValidIsoDate,
  matchesGateCategory,
  sortActionRows,
  summarizeGateQuantities,
};
