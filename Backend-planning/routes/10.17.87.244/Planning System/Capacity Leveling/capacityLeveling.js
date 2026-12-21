// Pure capacity and gate-load rules for Capacity Leveling. No database access here.

// FFPC, MFPC, W/H and MW/H are intentionally not leveled. AT-FVAC, AT-FADL and AT-FIN are the
// FPC-AUTO line: Summary Gate names EFPC_AUTO work there, so GEN and AUTO are planned and saved apart.
// NON-FADL, NON-FBLK and NON-FIN are the FPC-NON line (NDB/NDN products): smartfactory
// prd_routing_master names their gates so, with FBLK as a gate of its own.
// The list runs in route order; hasPassedGate falls back to it when a row has no gate_order.
// Also hard-coded in Django capacity_leveling_v2.py and gate_output_log.py: change them together.
const LEVELING_GATES = [
  "FVAC", "AT-FVAC", "FADL", "AT-FADL", "NON-FADL", "NON-FBLK", "FIN", "AT-FIN", "NON-FIN",
  "MMOT", "MBLK", "MFIN",
];
const FPC_NON_GATES = new Set(["NON-FADL", "NON-FBLK", "NON-FIN"]);
const GATE_GROUP = {
  FVAC: "FPC", "AT-FVAC": "FPC", FADL: "FPC", "AT-FADL": "FPC", FIN: "FPC", "AT-FIN": "FPC",
  "NON-FADL": "FPC", "NON-FBLK": "FPC", "NON-FIN": "FPC",
  MMOT: "SMT", MBLK: "SMT", MFIN: "SMT",
};
// The Process Group filters of the board. Capacity is set per gate only, so every group reads the
// same grid (capacityGridsByGroup).
const CAPACITY_RESOURCE_GROUPS = ["EFPC_GEN", "EFPC_AUTO", "EFPC_NON", "SMT"];
const SHIFTS = ["day", "night"];
// A fixed 10 minutes off every shift, Day and Night, on top of its breaks (the user's rule, 2026-12-10).
// Not a setting. Frontend levelingCalculations.ts has the same rule.
const SHIFT_FIXED_MIN = Object.freeze({ day: 10, night: 10 });
// Gates whose MC is entered per machine type. MC (capacity_setting.mc) is the sum of the types and
// is still what capacity uses; the counts per type are kept in capacity_setting.mc_types.
// Frontend Capacity_Leveling/utils/mcTypes.ts lists the same gates and keys.
const MC_TYPE_GATES = Object.freeze({ "AT-FVAC": Object.freeze(["Q", "P"]) });
// Gates whose capacity also counts manpower: MC × manpower × minutes × efficiency. MC is the lines
// open and manpower the people per line (IE Man / Line), so MC × manpower is everyone working the
// shift; their UPH is per person (UPH PRD = UPH PCAP × Man Op). FPC-GEN FADL since 2026-12-09, AT-FADL
// (4 lines × 3 man) since 2026-12-18. A shift with no manpower entered uses MC alone. On every other
// gate manpower is for information only. Frontend levelingCalculations.ts lists the same gates.
const MANPOWER_GATES = new Set(["FADL", "AT-FADL"]);
// Gates whose people per line differ by product (the user's choice for AT-FIN, 2026-12-18): capacity is
// lines (MC) × minutes, manpower is for information only, and a lot's load counts the product's own
// people instead: pcs_lot / (uph × mp) × 60, uph being per person (UPH PCAP) and mp the IE sheet's MP
// in planning.prd_process_resource. A product without mp counts the value here.
// Frontend levelingCalculations.ts lists the same gates.
const LINE_MP_GATES = Object.freeze({ "AT-FIN": 4 });
// Gates whose capacity counts manpower instead of MC: manpower × minutes × efficiency (the user's
// choice for the FIN gates, 2026-12-16; AT-FIN left on 2026-12-18). MC and Daily MC are for information
// only there; no manpower entered counts 1. Frontend levelingCalculations.ts lists the same gates.
const MANPOWER_ONLY_GATES = new Set(["FIN", "NON-FIN", "MFIN"]);
const SPECIAL_ACTIONS = ["ot", "work", "off"];

// 540 regular minutes + 150 OT (180 until 2026-12-11, the user's change). Default baseline: 1 MC,
// 1 manpower, OT closed (Day and Night 465 min each after the fixed 10 minutes = 930 min/day; 615
// with OT open). Frontend capacityStandard.ts and smartfactory capacity_leveling_v2.py hold the
// same defaults.
const DEFAULT_SHIFT = Object.freeze({
  enabled: true, mcLines: 1, mcTypes: null, mcNos: null, manpower: 1, minPerShift: 540,
  otEnabled: false, otMinutes: 150, break1: true, break1Min: 10, break2: true, break2Min: 10,
  lunch: true, lunchMin: 45, efficiency: 1,
});

class ValidationError extends Error {
  constructor(message) {
    super(message);
    this.name = "ValidationError";
  }
}

const isDate = (value) => typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) &&
  Number.isFinite(Date.parse(`${value}T00:00:00Z`)) &&
  new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;

const dateRange = (start, end) => {
  const days = [];
  for (let time = Date.parse(`${start}T00:00:00Z`); time <= Date.parse(`${end}T00:00:00Z`); time += 86400000) {
    days.push(new Date(time).toISOString().slice(0, 10));
  }
  return days;
};

const round2 = (value) => Math.round(value * 100) / 100;

const positiveInt = (value, max = 10000) => {
  const num = Number(value);
  return Number.isInteger(num) && num > 0 && num <= max ? num : null;
};

// The routing master names some gates differently from Summary Gate.
const { ROUTE_GATE_ALIASES } = require("../Planning Summary Gate/routedGates");

// The people working one lot of a product at a LINE_MP_GATES gate: its mp when positive, else the gate's default.
const lineMp = (gate, mp) => {
  const value = mp != null && mp !== "" ? Number(mp) : NaN;
  return Number.isFinite(value) && value > 0 ? value : LINE_MP_GATES[gate];
};

// Product routing gates under Summary Gate names, with the gate process runtime (minutes/lot) and
// pcs_lot per (prd_name, gate_name). Routing aliases (MMOT1 -> MMOT) add up under one gate.
const buildRouteIndex = (routeRows) => {
  const products = new Set();
  const gates = new Map();
  const tf2Products = new Set();
  for (const route of routeRows) {
    if (typeof route.prd_name !== "string") continue;
    if (route.has_tf2 === true) tf2Products.add(route.prd_name);
    if (typeof route.gate_name !== "string") continue;
    products.add(route.prd_name);
    const key = JSON.stringify([route.prd_name, ROUTE_GATE_ALIASES[route.gate_name] ?? route.gate_name]);
    const rawHr = route.runtime_per_hr;
    const perPersonHr = rawHr != null && rawHr !== "" ? Number(rawHr) : null;
    // On a LINE_MP_GATES gate the lot is worked by the product's mp people at once.
    const hr = perPersonHr !== null && Object.hasOwn(LINE_MP_GATES, route.gate_name)
      ? perPersonHr / lineMp(route.gate_name, route.mp)
      : perPersonHr;
    const validHr = hr !== null && Number.isFinite(hr) && hr > 0;
    const rawPcsLot = route.pcs_lot;
    const pcsLotVal = rawPcsLot != null && rawPcsLot !== "" ? Number(rawPcsLot) : null;
    const validPcsLot = pcsLotVal !== null && Number.isFinite(pcsLotVal) && pcsLotVal > 0;
    const existing = gates.get(key);
    const totalHr = validHr ? (existing?.runtimeHr ?? 0) + hr : (existing?.runtimeHr ?? null);
    const pcsLot = validPcsLot ? Math.max(existing?.pcsLot ?? 0, pcsLotVal) : (existing?.pcsLot ?? null);
    gates.set(key, {
      runtimeHr: totalHr,
      runtimeMin: totalHr !== null ? round2(totalHr * 60) : null,
      pcsLot,
    });
  }
  return { products, gates, tf2Products };
};

// Summary Gate applies one route per category, so a product routed FFPC -> FIN still gets FVAC and
// FADL rows. A gate absent from a routed product's routing is never visited: it has no card.
const isUnroutedGate = (index, prdName, gate) =>
  index.products.has(prdName) && !index.gates.has(JSON.stringify([prdName, gate]));

// Attach the gate process runtime (minutes/lot) = pcs_lot / uph * 60 of the gate's own routing step
// (ROUTE_RUNTIME_SQL); the other steps of the gate add no load.
// Input WIP (Need WIP) rows do not count toward gate load, so their runtime and load reason stay null.
// Products without any routing keep every row with route_runtime_min = null.
const attachRouteRuntimes = (rows, routeRows) => {
  const index = buildRouteIndex(routeRows);
  return rows.filter((row) => !isUnroutedGate(index, row.prd_name, row.gate_name)).map((row) => {
    const route = index.gates.get(JSON.stringify([row.prd_name, row.gate_name]));
    const lotStr = typeof row.lot_no === "string" ? row.lot_no.trim() : "";
    const isNeed = row.gate_state === "need_wip" || lotStr.toUpperCase() === "NEED WIP" || lotStr.toUpperCase() === "INPUT WIP";
    return {
      ...row,
      route_runtime_min: isNeed ? null : (route ? route.runtimeMin : null),
      route_pcs_lot: route ? route.pcsLot : null,
      route_load_reason: isNeed ? null : (!route ? "not_in_routing" : route.runtimeMin !== null ? "runtime" : "missing_uph"),
      route_has_tf2: index.tf2Products.has(row.prd_name),
    };
  });
};

// Match a raw mc_type string (e.g. "Q-CURE", "P-TYPE") to its key in MC_TYPE_GATES (e.g. "Q", "P").
// Same prefix rule as frontend utils/mcNos.ts machineTypeKey.
const normalizeMcTypeKey = (gate, rawMcType) => {
  const keys = MC_TYPE_GATES[gate];
  if (!keys || typeof rawMcType !== "string") return null;
  const upper = rawMcType.trim().toUpperCase();
  if (!upper) return null;
  return keys.find((key) => upper.startsWith(key.toUpperCase())) ?? null;
};

// Attach per-product machine type (from planning.prd_process_resource, for gates in MC_TYPE_GATES)
// and fixed machine numbers (from planning.prd_process_machine) onto arrival rows.
const attachProductMachineMeta = (rows, resourceRows = [], fixedMachineRows = []) => {
  if (!Array.isArray(rows) || rows.length === 0) return Array.isArray(rows) ? rows : [];
  const mcTypeByPrdGate = new Map();
  for (const item of Array.isArray(resourceRows) ? resourceRows : []) {
    if (!item || typeof item.prd_name !== "string" || typeof item.gate_name !== "string") continue;
    const prd = item.prd_name.trim();
    const gate = item.gate_name.trim();
    const key = normalizeMcTypeKey(gate, item.mc_type);
    if (prd && gate && key) mcTypeByPrdGate.set(`${prd}\u0000${gate}`, key);
  }
  const fixedByPrdGate = new Map();
  for (const item of Array.isArray(fixedMachineRows) ? fixedMachineRows : []) {
    if (!item || typeof item.prd_name !== "string" || typeof item.gate_name !== "string") continue;
    const prd = item.prd_name.trim();
    const gate = item.gate_name.trim();
    const rawList = Array.isArray(item.mc_nos) ? item.mc_nos : [];
    const list = [...new Set(rawList.filter((v) => typeof v === "string" && v.trim()).map((v) => v.trim()))].sort();
    if (prd && gate && list.length) fixedByPrdGate.set(`${prd}\u0000${gate}`, list);
  }
  if (mcTypeByPrdGate.size === 0 && fixedByPrdGate.size === 0) return rows;
  return rows.map((row) => {
    const prd = typeof row.prd_name === "string" ? row.prd_name.trim() : "";
    const gate = typeof row.gate_name === "string" ? row.gate_name.trim() : "";
    const lookup = `${prd}\u0000${gate}`;
    const mcType = mcTypeByPrdGate.get(lookup) ?? null;
    const fixed = fixedByPrdGate.get(lookup) ?? null;
    if (!mcType && !fixed) return row;
    return {
      ...row,
      ...(mcType ? { route_mc_type: mcType } : {}),
      ...(fixed ? { fixed_mc_nos: fixed } : {}),
    };
  });
};

// The same rule for a saved plan opened with live status: never-visited gates leave the view.
const dropUnroutedFromSnapshot = (snapshotData, routeRows) => {
  if (!snapshotData || !Array.isArray(snapshotData.arrivalRows) || !Array.isArray(snapshotData.cards)) return snapshotData;
  const index = buildRouteIndex(routeRows);
  return {
    ...snapshotData,
    arrivalRows: snapshotData.arrivalRows
      .filter((row) => !isUnroutedGate(index, row.prd_name, row.gate_name))
      .map((row) => ({ ...row, route_has_tf2: index.tf2Products.has(row.prd_name) })),
    cards: snapshotData.cards
      .filter((card) => !isUnroutedGate(index, card.prdName, card.gate))
      .map((card) => ({ ...card, hasTf2: Boolean(card.hasTf2) || index.tf2Products.has(card.prdName) })),
  };
};

// Derive lot load (minutes/lot) from attached routing runtime.
// Missing UPH or missing routing returns 0 min with an explicit reason so the UI can flag it.
const routeRuntimeBasis = (rows) => {
  if (!rows.length) return { runtimeMin: 0, reason: "not_in_routing" };
  let best = null;
  let sawMissingUph = false;
  for (const row of rows) {
    const rt = row.route_runtime_min;
    if (typeof rt === "number" && Number.isFinite(rt) && rt > 0) {
      if (best === null || rt > best) best = rt;
    } else if (row.route_load_reason === "missing_uph") {
      sawMissingUph = true;
    }
  }
  if (best !== null) return { runtimeMin: round2(best), reason: "runtime" };
  return { runtimeMin: 0, reason: sawMissingUph ? "missing_uph" : "not_in_routing" };
};

// Breaks plus the fixed minutes that come off a shift's regular minutes.
const shiftDeductions = (shift, code) => (shift.break1 ? shift.break1Min : 0) +
  (shift.break2 ? shift.break2Min : 0) + (shift.lunch ? shift.lunchMin : 0) + (SHIFT_FIXED_MIN[code] ?? 0);

// Minutes one machine can run in the shift (day / night): regular - enabled breaks - fixed minutes
// (+ OT when open).
const shiftMinutesPerMachine = (shift, code, otOn = shift.otEnabled) =>
  Math.max(0, shift.minPerShift - shiftDeductions(shift, code) + (otOn ? shift.otMinutes : 0));

// What a shift's MC is multiplied by: its manpower on a gate in MANPOWER_GATES, else 1.
const manpowerFactor = (gate, shift) =>
  MANPOWER_GATES.has(gate) && shift.manpower !== null && shift.manpower !== undefined ? shift.manpower : 1;

// A special day replaces the calendar and the shift switch for that date and shift only.
// When includeOt is false (Required baseline), both default OT and Special-Day OT overrides are omitted.
const effectiveShift = (shift, { isWorkingDay, special, mcOverride, code, gate }, { includeOt = true } = {}) => {
  let open = shift.enabled && isWorkingDay;
  let otOn = includeOt ? shift.otEnabled : false;
  if (special === "off") open = false;
  if (special === "ot" && includeOt) { open = true; otOn = true; }
  if (special === "work") { open = true; otOn = false; }
  if (!open) return { open: false, otOn: false, capacityMin: 0, isDefaultMc: false };
  const hasMcOverride = mcOverride !== undefined && mcOverride !== null;
  const manpowerOnly = MANPOWER_ONLY_GATES.has(gate);
  // Unconfigured machine count defaults to 1 MC for calculation without persisting 1 to DB.
  const isDefaultMc = !manpowerOnly && !hasMcOverride && shift.mcLines === null;
  const mc = hasMcOverride ? mcOverride : isDefaultMc ? 1 : shift.mcLines;
  const units = manpowerOnly ? (shift.manpower ?? 1) : mc * manpowerFactor(gate, shift);
  const minPerMc = shiftMinutesPerMachine(shift, code, otOn);
  const capacityMin = round2(units * shift.efficiency * minPerMc);
  const typeKeys = !manpowerOnly && !hasMcOverride && shift.mcTypes ? MC_TYPE_GATES[gate] : null;
  const mcTypeCapacityMin = typeKeys
    ? Object.fromEntries(typeKeys.map((type) => [type, round2((shift.mcTypes[type] ?? 0) * shift.efficiency * minPerMc)]))
    : null;
  const mcNos = !hasMcOverride && Array.isArray(shift.mcNos) && shift.mcNos.length > 0 ? shift.mcNos : null;
  return {
    open: true,
    otOn,
    capacityMin,
    isDefaultMc,
    ...(mcTypeCapacityMin ? { mcTypeCapacityMin } : {}),
    ...(mcNos ? { mcNos } : {}),
  };
};

// `working` is the calendar for this date: one boolean for both shifts, or tbl_date's own
// result per shift ({ day, night }), so a shift marked Holiday stays closed while the other runs.
const dayCapacity = (gateConfig, date, working, options) => {
  const shifts = {};
  for (const code of SHIFTS) {
    const shift = gateConfig.shifts[code];
    const isWorkingDay = typeof working === "boolean" ? working : working?.[code] === true;
    shifts[code] = effectiveShift(
      shift,
      { isWorkingDay, special: shift.specialDays?.[date], mcOverride: shift.specialMc?.[date], code, gate: gateConfig.gate },
      options
    );
  }
  const open = SHIFTS.map((code) => shifts[code]).filter((shift) => shift.open);
  const configured = open.every((shift) => shift.capacityMin !== null);
  const typeKeys = MC_TYPE_GATES[gateConfig.gate];
  const mcTypeCapacityMin = typeKeys && open.length > 0 && open.every((shift) => shift.mcTypeCapacityMin)
    ? Object.fromEntries(typeKeys.map((type) => [
      type,
      round2(open.reduce((sum, shift) => sum + (shift.mcTypeCapacityMin[type] ?? 0), 0)),
    ]))
    : null;
  return {
    off: open.length === 0,
    hasOt: open.some((shift) => shift.otOn),
    isDefaultMc: open.some((shift) => shift.isDefaultMc),
    capacityMin: open.length === 0 ? 0 : configured
      ? round2(open.reduce((sum, shift) => sum + shift.capacityMin, 0)) : null,
    ...(mcTypeCapacityMin ? { mcTypeCapacityMin } : {}),
    shifts,
  };
};

const capacityGrid = (config, days, options) => Object.fromEntries(config.map((gate) => [
  gate.gate,
  Object.fromEntries(days.map((day) => [day.date, dayCapacity(gate, day.date, day.shifts ?? day.isWorking, options)])),
]));

// The capacity grid for the whole board (combined) and per Process Group (byGroup). Capacity is set
// per gate only, so each group gets the same grid; byGroup keeps the response shape the frontend reads.
const capacityGridsByGroup = (config, days, options) => {
  const combined = capacityGrid(config, days, options);
  return { combined, byGroup: Object.fromEntries(CAPACITY_RESOURCE_GROUPS.map((group) => [group, combined])) };
};

// Green up to 80%, yellow up to 90%, red above.
const loadStatus = (pct) => (pct > 90 ? "red" : pct > 80 ? "yellow" : "green");

// MC per machine type of a gate listed in MC_TYPE_GATES, in its type order, or null.
const mcTypesFromRow = (row) => {
  const types = MC_TYPE_GATES[row.gate_name];
  const stored = row.mc_types;
  if (!types || !stored || typeof stored !== "object") return null;
  return Object.fromEntries(types.map((type) => [
    type, stored[type] === null || stored[type] === undefined ? null : Number(stored[type]),
  ]));
};

const countOrNull = (value) => (value === null || value === undefined ? null : Number(value));

// The machines chosen for a gate and shift (capacity_setting.mc_nos, a JSON array of
// machines_classify.mc_no), or null when none is chosen. For information only: capacity still
// counts MC (mcLines), and a gate with no machine in machines_classify never has any.
const mcNosFromRow = (row) => {
  const stored = row.mc_nos;
  if (!Array.isArray(stored)) return null;
  const list = stored.filter((value) => typeof value === "string" && value.trim()).map((value) => value.trim());
  return list.length ? list : null;
};

// One planning.capacity_setting row as the shift settings the board and the modal use.
const shiftFromRow = (row) => ({
  enabled: row.is_open,
  mcLines: countOrNull(row.mc),
  mcTypes: mcTypesFromRow(row),
  mcNos: mcNosFromRow(row),
  manpower: countOrNull(row.manpower),
  minPerShift: Number(row.shift_minutes),
  otEnabled: row.ot_on,
  otMinutes: Number(row.ot_minutes),
  break1: row.break1_on, break1Min: Number(row.break1_minutes),
  break2: row.break2_on, break2Min: Number(row.break2_minutes),
  lunch: row.lunch_on, lunchMin: Number(row.lunch_minutes),
  efficiency: Number(row.efficiency),
});

// The settings of every leveled gate and shift from planning.capacity_setting (one row each; a
// missing row is the default shift) and planning.capacity_special_day (one row per date: a day
// type, a machine count for that date, or both). Special days keep only the day type and MC, so a
// later change of breaks or OT also applies to them.
const buildCapacityConfig = (rows, specialRows = []) => LEVELING_GATES.map((gate) => {
  const shifts = {};
  for (const code of SHIFTS) {
    const row = rows.find((item) => item.gate_name === gate && item.shift_code === code);
    const specials = specialRows.filter((item) => item.gate_name === gate && item.shift_code === code);
    shifts[code] = {
      ...(row ? shiftFromRow(row) : DEFAULT_SHIFT),
      specialDays: Object.fromEntries(
        specials.filter((item) => SPECIAL_ACTIONS.includes(item.day_type)).map((item) => [item.special_date, item.day_type])
      ),
      specialMc: Object.fromEntries(
        specials.filter((item) => countOrNull(item.mc) !== null).map((item) => [item.special_date, Number(item.mc)])
      ),
    };
  }
  return { gate, group: GATE_GROUP[gate], shifts };
});

const minutes = (value, name) => {
  const number = Number(value);
  if (value === null || value === "" || !Number.isFinite(number) || number < 0 || number > 1440) {
    throw new ValidationError(`${name} must be between 0 and 1440 minutes.`);
  }
  return round2(number);
};

const optionalCount = (value, name) => {
  if (value === null || value === undefined || value === "") return null;
  const number = Number(value);
  if (!Number.isInteger(number) || number < 0 || number > 100000) {
    throw new ValidationError(`${name} must be a whole number of zero or more.`);
  }
  return number;
};

const flag = (value, name) => {
  if (typeof value !== "boolean") throw new ValidationError(`${name} must be true or false.`);
  return value;
};

// MC per machine type for a gate in MC_TYPE_GATES; null when no type is entered. Other gates
// take no types.
const parseMcTypes = (input, label, gate) => {
  if (input === undefined || input === null) return null;
  const types = MC_TYPE_GATES[gate];
  if (!types) throw new ValidationError(`${label} MC has no machine types.`);
  if (typeof input !== "object" || Array.isArray(input) || Object.keys(input).some((key) => !types.includes(key))) {
    throw new ValidationError(`${label} MC per machine type must name ${types.join(" and ")} only.`);
  }
  const counts = Object.fromEntries(types.map((type) => [type, optionalCount(input[type], `${label} ${type} Type MC`)]));
  return types.some((type) => counts[type] !== null) ? counts : null;
};

// The machines chosen for a shift: distinct machine numbers, at most one per MC. Undefined (a
// client that does not send them) keeps the stored list; null or [] clears it. Whether each
// machine belongs to the gate is checked against machines_classify by the router.
const MAX_MC_NO_LENGTH = 100;
const parseMcNos = (input, label, mcLines) => {
  if (input === undefined) return undefined;
  if (input === null) return null;
  if (!Array.isArray(input) || input.some((value) => typeof value !== "string" || !value.trim() ||
    value.trim().length > MAX_MC_NO_LENGTH)) {
    throw new ValidationError(`${label} machines must be a list of machine numbers.`);
  }
  const list = input.map((value) => value.trim());
  if (new Set(list).size !== list.length) throw new ValidationError(`${label} machines repeat a machine.`);
  if (list.length > (mcLines ?? 0)) {
    throw new ValidationError(`${label} has ${list.length} machines chosen but only ${mcLines ?? 0} MC.`);
  }
  return list.length ? list : null;
};

// A stored machine list cut to the MC count, for a save that did not send the machines.
const fitMcNos = (list, mcLines) => {
  const kept = (list ?? []).slice(0, Math.max(0, mcLines ?? 0));
  return kept.length ? kept : null;
};

const sameMcNos = (a, b) => {
  const left = a ?? [];
  const right = b ?? [];
  return left.length === right.length && left.every((value, index) => value === right[index]);
};

const parseShift = (input, label, gate, code) => {
  if (!input || typeof input !== "object") throw new ValidationError(`${label} settings are missing.`);
  const mcTypes = parseMcTypes(input.mcTypes, label, gate);
  // With machine types, MC is their sum whatever the client sent.
  const mcLines = mcTypes
    ? Object.values(mcTypes).reduce((sum, count) => sum + (count ?? 0), 0)
    : optionalCount(input.mcLines, `${label} MC`);
  const shift = {
    enabled: flag(input.enabled, `${label} shift active`),
    mcLines,
    mcTypes,
    mcNos: parseMcNos(input.mcNos, label, mcLines),
    manpower: optionalCount(input.manpower, `${label} manpower`),
    minPerShift: minutes(input.minPerShift, `${label} minutes per shift`),
    otEnabled: flag(input.otEnabled, `${label} OT`),
    otMinutes: minutes(input.otMinutes, `${label} OT minutes`),
    break1: flag(input.break1, `${label} break 1`), break1Min: minutes(input.break1Min, `${label} break 1`),
    break2: flag(input.break2, `${label} break 2`), break2Min: minutes(input.break2Min, `${label} break 2`),
    lunch: flag(input.lunch, `${label} lunch`), lunchMin: minutes(input.lunchMin, `${label} lunch`),
    efficiency: input.efficiency === undefined ? 1 : Number(input.efficiency),
  };
  if (!Number.isFinite(shift.efficiency) || shift.efficiency <= 0 || shift.efficiency > 1) {
    throw new ValidationError(`${label} efficiency must be above 0 and at most 1.`);
  }
  // Every shift also loses the fixed minutes.
  if (shiftDeductions(shift, code) > shift.minPerShift) {
    throw new ValidationError(`${label} breaks and the fixed ${SHIFT_FIXED_MIN[code]} minutes exceed the shift minutes.`);
  }
  if (shift.minPerShift + shift.otMinutes > 1440) {
    throw new ValidationError(`${label} shift minutes plus OT exceed one day.`);
  }
  // Optional: the complete set of special days for this shift within the editable window.
  if (input.specialDays !== undefined) {
    const entries = Object.entries(input.specialDays ?? {});
    if (input.specialDays === null || typeof input.specialDays !== "object" || entries.length > 400 ||
      entries.some(([date, action]) => !isDate(date) || !SPECIAL_ACTIONS.includes(action))) {
      throw new ValidationError(`${label} special days must be valid dates set to OT, normal or day off.`);
    }
    shift.specialDays = Object.fromEntries(entries);
  }
  // Optional: per-date MC overrides (whole number >= 0) for this shift.
  if (input.specialMc !== undefined) {
    const entries = Object.entries(input.specialMc ?? {});
    if (input.specialMc === null || typeof input.specialMc !== "object" || entries.length > 400) {
      throw new ValidationError(`${label} daily MC overrides must be valid dates with whole numbers of zero or more.`);
    }
    const parsedMc = {};
    for (const [date, value] of entries) {
      if (!isDate(date)) {
        throw new ValidationError(`${label} daily MC overrides must use valid YYYY-MM-DD dates.`);
      }
      const count = optionalCount(value, `${label} ${date} MC`);
      if (count !== null) parsedMc[date] = count;
    }
    shift.specialMc = parsedMc;
  }
  return shift;
};

const parseSettingsPayload = (body) => {
  if (!Array.isArray(body?.gates) || body.gates.length === 0) throw new ValidationError("No gate settings were sent.");
  const seen = new Set();
  return body.gates.map((gate) => {
    if (!LEVELING_GATES.includes(gate?.gate) || seen.has(gate.gate)) {
      throw new ValidationError("Gate settings contain an unknown or repeated gate.");
    }
    seen.add(gate.gate);
    return { gate: gate.gate, shifts: Object.fromEntries(SHIFTS.map((code) => [
      code, parseShift(gate.shifts?.[code], `${gate.gate} ${code}`, gate.gate, code),
    ])) };
  });
};

const SHIFT_FIELDS = ["enabled", "mcLines", "manpower", "minPerShift", "otEnabled", "otMinutes",
  "break1", "break1Min", "break2", "break2Min", "lunch", "lunchMin", "efficiency"];
const sameMcTypes = (a, b) => [...new Set([...Object.keys(a ?? {}), ...Object.keys(b ?? {})])]
  .every((type) => (a?.[type] ?? null) === (b?.[type] ?? null));
const sameShift = (a, b) => SHIFT_FIELDS.every((field) => a[field] === b[field]) && sameMcTypes(a.mcTypes, b.mcTypes) &&
  sameMcNos(a.mcNos, b.mcNos);

// Stable identity that survives the hourly rebuild; PRI and row order are never used.
const workKey = (row) => {
  const lot = typeof row.lot_no === "string" ? row.lot_no.trim() : "";
  return lot ? `LOT|${lot}|${row.due_date}` : `NEED|${row.prd_name}|${row.due_date}`;
};

// Match Summary Gate's reporting identity, with the source arrival date as the move scope.
// A physical lot split across multiple SO arrival dates keeps one card per (gate, lot, arrive_by).
// Readable card identity, stored as card_key in the v2 plan tables, for example
// LOT:2411-0234@2026-12-05. A row read back from a saved baseline keeps its stored key,
// so position-based keys of unidentified work stay stable after the rows are reordered.
const MAX_READABLE_KEY_LENGTH = 300;
const arrivalWorkKey = (row, index = 0) => {
  if (typeof row.card_key === "string" && row.card_key) return row.card_key;
  const lot = row.lot_no?.trim() || "";
  const need = row.gate_state === "need_wip" || lot.toUpperCase() === "NEED WIP";
  const part = (value) => (value === null || value === undefined ? "" : String(value).trim());
  const key = lot && !need ? `LOT:${lot}@${part(row.arrive_by)}`
    : `${need ? "NEED" : "UNID"}:${[row.prd_name, row.item, row.po_no, row.due_date, row.pri].map(part).join("|")}`
      + `@${part(row.arrive_by)}${need ? "" : `#${index}`}`;
  if (key.length <= MAX_READABLE_KEY_LENGTH) return key;
  // Very long product/item/PO text keeps a readable prefix and a hash for uniqueness.
  const hash = require("node:crypto").createHash("sha256").update(key).digest("hex").slice(0, 16);
  return `${key.slice(0, MAX_READABLE_KEY_LENGTH - 17)}~${hash}`;
};

const preferLiveRow = (current, candidate) => {
  if (!current) return candidate;
  const currentInGate = current.gate_state === "in_gate";
  const candidateInGate = candidate.gate_state === "in_gate";
  if (currentInGate !== candidateInGate) return candidateInGate ? candidate : current;
  const currentPri = Number.isInteger(current.pri) ? current.pri : Number.MAX_SAFE_INTEGER;
  const candidatePri = Number.isInteger(candidate.pri) ? candidate.pri : Number.MAX_SAFE_INTEGER;
  return candidatePri < currentPri ? candidate : current;
};

const hasPassedGate = (row, passedLive, liveLot) => {
  if (passedLive) return true;
  if (!liveLot) return false;
  if (liveLot.current_gate === "PRE_FFPC" || liveLot.current_gate === "FFPC") return false;
  if (Number.isFinite(row.gate_order) && Number.isFinite(liveLot.gate_order)) {
    return liveLot.gate_order > row.gate_order;
  }
  const rowIndex = LEVELING_GATES.indexOf(row.gate_name);
  const currentIndex = LEVELING_GATES.indexOf(liveLot.current_gate);
  if (rowIndex >= 0 && currentIndex >= 0) {
    return currentIndex > rowIndex;
  }
  const liveGateIndex = LEVELING_GATES.indexOf(liveLot.gate_name);
  return rowIndex >= 0 && liveGateIndex > rowIndex;
};

const mergeLiveStatusIntoLockedRows = (lockedRows, liveRows) => {
  if (!Array.isArray(lockedRows)) return [];
  const byAllocation = new Map();
  const byLotGate = new Map();
  const byLot = new Map();
  const passedByAllocation = new Map();
  const passedByLotGate = new Map();
  for (const row of Array.isArray(liveRows) ? liveRows : []) {
    if (!row) continue;
    const lot = typeof row.lot_no === "string" ? row.lot_no.trim() : "";
    const need = row.gate_state === "need_wip" || lot.toUpperCase() === "NEED WIP";
    if (!lot || need) continue;
    const allocationKey = JSON.stringify([row.gate_name, lot, row.prd_name ?? "", row.due_date ?? "", row.item ?? "", row.po_no ?? ""]);
    const lotGateKey = JSON.stringify([row.gate_name, lot]);
    if (row.gate_state === "passed") {
      passedByAllocation.set(allocationKey, row);
      passedByLotGate.set(lotGateKey, row);
      continue;
    }
    byAllocation.set(allocationKey, preferLiveRow(byAllocation.get(allocationKey), row));
    byLotGate.set(lotGateKey, preferLiveRow(byLotGate.get(lotGateKey), row));
    byLot.set(lot, preferLiveRow(byLot.get(lot), row));
  }
  return lockedRows.map((row) => {
    const savedFields = {
      saved_gate_state: row.saved_gate_state ?? row.gate_state,
      saved_current_gate: row.saved_current_gate !== undefined ? row.saved_current_gate : row.current_gate,
      saved_proc_disp: row.saved_proc_disp !== undefined ? row.saved_proc_disp : row.proc_disp,
      saved_rem_proc_in_gate: row.saved_rem_proc_in_gate !== undefined ? row.saved_rem_proc_in_gate : row.rem_proc_in_gate,
      saved_pri: row.saved_pri !== undefined ? row.saved_pri : row.pri,
    };
    const lot = typeof row.lot_no === "string" ? row.lot_no.trim() : "";
    const need = row.gate_state === "need_wip" || lot.toUpperCase() === "NEED WIP";
    if (!lot || need) return { ...row, ...savedFields, passed_gate: false };
    const allocationKey = JSON.stringify([row.gate_name, lot, row.prd_name ?? "", row.due_date ?? "", row.item ?? "", row.po_no ?? ""]);
    const lotGateKey = JSON.stringify([row.gate_name, lot]);
    const live = byAllocation.get(allocationKey) ?? byLotGate.get(lotGateKey);
    if (!live || !live.gate_state) {
      const passedLive = passedByAllocation.get(allocationKey) ?? passedByLotGate.get(lotGateKey);
      const liveLot = byLot.get(lot);
      if (hasPassedGate(row, passedLive, liveLot)) {
        const source = liveLot ?? passedLive;
        return {
          ...row,
          ...savedFields,
          current_gate: source?.current_gate !== undefined ? source.current_gate : row.current_gate,
          proc_disp: source?.proc_disp !== undefined ? source.proc_disp : row.proc_disp,
          is_hold: Boolean(source?.is_hold),
          passed_gate: true,
        };
      }
      return { ...row, ...savedFields, passed_gate: false };
    }
    return {
      ...row,
      ...savedFields,
      gate_state: live.gate_state,
      current_gate: live.current_gate,
      proc_disp: live.proc_disp,
      rem_proc_in_gate: live.rem_proc_in_gate,
      total_proc_in_gate: live.total_proc_in_gate ?? row.total_proc_in_gate,
      is_hold: Boolean(live.is_hold),
      status: live.status ?? row.status,
      pri: live.pri !== undefined ? live.pri : row.pri,
      qty: live.qty !== undefined && live.qty !== null ? live.qty : row.qty,
      sheets: live.sheets !== undefined && live.sheets !== null ? live.sheets : row.sheets,
      passed_gate: false,
    };
  });
};

// The 1st of the month before `today` (YYYY-MM-DD): the earliest planned date a sync or reset keeps a passed lot for.
const firstDayOfPreviousMonth = (today) => {
  const [year, month] = today.split("-").map(Number);
  return new Date(Date.UTC(year, month - 2, 1)).toISOString().slice(0, 10);
};

// Locked rows a sync or reset replaces with live rows, kept when their lot already passed the gate
// (no live row there, and passed evidence) and their card is planned on or after `since`.
const keepPassedLockedRows = (droppedRows, evidenceRows, plannedDateByCard, since) =>
  mergeLiveStatusIntoLockedRows(droppedRows, evidenceRows).filter((row) => row.passed_gate === true
    && (plannedDateByCard.get(`${row.card_key}|${row.gate_name}`) ?? row.arrive_by) >= since);

const buildArrivalCards = (rows, moves, today, config = buildCapacityConfig([])) => {
  const groups = new Map();
  let undated = 0;
  rows.forEach((row, index) => {
    if (row.gate_state === "passed") return;
    if (!isDate(row.arrive_by)) { undated++; return; }
    // The readable key does not name the gate: the same lot and arrive date at two gates are two cards.
    const key = arrivalWorkKey(row, index);
    const id = `${key}|${row.gate_name}`;
    const group = groups.get(id) || { key, allocations: [] };
    group.allocations.push(row);
    groups.set(id, group);
  });
  const byMove = new Map(moves.map((move) => [`${move.work_key}|${move.gate_name}`, move]));
  const used = new Set();
  const cards = [...groups].map(([id, { key, allocations }]) => {
    // When multiple SO due dates share one consolidated physical-lot card, order allocations by
    // earliest original arrival then earliest SO due so primary metadata (prev/next gate dates)
    // reflects the most urgent SO.
    if (allocations.length > 1) {
      allocations.sort((a, b) => {
        const arrA = (isDate(a.original_arrive_by) ? a.original_arrive_by : a.arrive_by) || "";
        const arrB = (isDate(b.original_arrive_by) ? b.original_arrive_by : b.arrive_by) || "";
        if (arrA !== arrB) return arrA.localeCompare(arrB);
        return String(a.due_date || "").localeCompare(String(b.due_date || ""));
      });
    }
    const row = allocations[0];
    const move = byMove.get(id);
    if (move) used.add(id);
    const need = row.gate_state === "need_wip" || row.lot_no?.trim().toUpperCase() === "NEED WIP";
    const kind = need ? "need" : row.lot_no?.trim() ? "lot" : "unidentified";
    const gate = config.find((item) => item.gate === row.gate_name);
    const standardShiftMin = Object.fromEntries(SHIFTS.map((code) => [code, gate ? shiftMinutesPerMachine(gate.shifts[code], code, false) : 0]));
    const durations = allocations.map((item) => Number(item.lead_days));
    const leadDays = durations.every((value) => Number.isInteger(value) && value > 0 && value <= 366) ? Math.max(...durations) : null;
    const procCounts = allocations.map((item) => positiveInt(item.total_proc_in_gate)).filter((v) => v !== null);
    const totalProcInGate = procCounts.length > 0 ? Math.max(...procCounts) : null;
    const route = kind === "lot" ? routeRuntimeBasis(allocations) : null;
    const loadMin = kind === "lot" ? route.runtimeMin : 0;
    const deadlines = allocations.map((item) => item.must_out).filter(isDate).sort();
    const dueDates = allocations.map((item) => item.due_date).filter(isDate).sort();
    const activeRow = allocations.find((item) => item.gate_state === "in_gate") || row;
    const savedGateState = allocations.some((item) => (item.saved_gate_state ?? item.gate_state) === "in_gate")
      ? "in_gate"
      : (row.saved_gate_state ?? row.gate_state);
    const mcType = allocations.find((item) => typeof item.route_mc_type === "string" && item.route_mc_type)?.route_mc_type ?? null;
    const fixedMcNos = allocations.find((item) => Array.isArray(item.fixed_mc_nos) && item.fixed_mc_nos.length)?.fixed_mc_nos ?? null;
    return {
      id, workKey: key, gate: row.gate_name, prdName: row.prd_name, item: row.item, lotNo: row.lot_no,
      qty: Number(row.qty) || 0, sheets: row.sheets == null ? null : Number(row.sheets),
      status: activeRow.status, gateState: activeRow.gate_state, savedGateState, processGroup: row.process_group,
      currentGate: activeRow.current_gate, currentProc: activeRow.proc_disp, isHold: allocations.some((item) => item.is_hold === true),
      passedGate: allocations.every((item) => item.passed_gate === true),
      dueDate: dueDates[0] || "", arriveBy: row.arrive_by, mustOut: deadlines[0] || "",
      baseDate: row.arrive_by, plannedDate: move?.planned_date || row.arrive_by, moved: Boolean(move),
      sourceChanged: Boolean(move) && move.original_date !== row.arrive_by, overdue: row.arrive_by < today,
      prevGate: row.prev_gate, prevDate: row.prev_must_out, nextGate: row.next_gate, nextDate: row.next_arrive_by,
      leadDays, totalProcInGate, standardShiftMin, loadMin,
      loadReason: route?.reason ?? null,
      routeRuntimeMin: route?.reason === "runtime" ? route.runtimeMin : null,
      hasTf2: allocations.some((item) => item.route_has_tf2 === true),
      ...(mcType ? { mcType } : {}),
      ...(fixedMcNos ? { fixedMcNos } : {}),
      kind, allocations, sourceIds: [id],
    };
  });
  const orphanMoves = moves.filter((move) => !used.has(`${move.work_key}|${move.gate_name}`)).map((move) => ({
    workKey: move.work_key, gate: move.gate_name, prdName: move.prd_name, lotNo: move.lot_no,
    dueDate: move.due_date, originalDate: move.original_date, plannedDate: move.planned_date,
  }));
  return { cards, orphanMoves, undated, duplicates: rows.filter((row) => row.gate_state !== "passed" && isDate(row.arrive_by)).length - cards.length };
};

// A card's key holds values Summary Gate recomputes every few minutes: a lot card's arrive_by
// (LOT:<lot>@<arrive_by>) and a Need WIP card's pri. When the key changes, the planner's saved date
// would no longer find its card. On the given gates, a move whose card is gone follows the card to its
// new key when they share an identity that does not change (the lot number; for Need WIP the product,
// item and SO due date), that identity had exactly one card on the gate before and has exactly one
// now, and the new card has no move of its own. A move that lands on the new arrive date is dropped,
// because the card already sits there. original_date stays the old source date, so the card reports
// sourceChanged. Returns the moves and the renamed card ids ([oldId, newId]).
const text = (value) => (value === null || value === undefined ? "" : String(value).trim());
const cardIdentity = (kind, lot, prdName, item, dueDate) => {
  if (kind === "lot") return text(lot) ? `lot|${text(lot)}` : "";
  if (kind === "need") return `need|${text(prdName)}|${text(item)}|${text(dueDate)}`;
  return "";
};
const rowKind = (row) => {
  const lot = text(row.lot_no);
  if (row.gate_state === "need_wip" || lot.toUpperCase() === "NEED WIP") return "need";
  return lot ? "lot" : "unidentified";
};

// Consolidate a physical lot split across multiple SO arrival dates on the same gate into one
// canonical arrival date: MIN(arrive_by) per (gate_name, TRIM(lot_no)).
// Each allocation retains its own due_date, must_out, and original_arrive_by so Lot Detail can
// list every SO due combined into the lot, while the board and load grid count the lot once.
const consolidateLotArrivals = (rows) => {
  if (!Array.isArray(rows) || rows.length === 0) return [];
  const earliestByGateLot = new Map();
  for (const row of rows) {
    if (!row || row.gate_state === "passed" || !isDate(row.arrive_by)) continue;
    if (rowKind(row) !== "lot") continue;
    const lot = text(row.lot_no);
    if (!lot) continue;
    const key = `${row.gate_name}\u0000${lot}`;
    const prev = earliestByGateLot.get(key);
    if (!prev || row.arrive_by < prev) earliestByGateLot.set(key, row.arrive_by);
  }
  if (earliestByGateLot.size === 0) return rows;
  return rows.map((row) => {
    if (!row || row.gate_state === "passed" || !isDate(row.arrive_by)) return row;
    if (rowKind(row) !== "lot") return row;
    const lot = text(row.lot_no);
    if (!lot) return row;
    const earliest = earliestByGateLot.get(`${row.gate_name}\u0000${lot}`);
    if (!earliest) return row;
    const originalArrive = isDate(row.original_arrive_by) ? row.original_arrive_by : row.arrive_by;
    const canonicalKey = `LOT:${lot}@${earliest}`;
    if (row.arrive_by === earliest && row.card_key === canonicalKey && row.original_arrive_by === originalArrive) {
      return row;
    }
    return {
      ...row,
      original_arrive_by: originalArrive,
      arrive_by: earliest,
      card_key: canonicalKey,
    };
  });
};

// Drop obsolete saved moves that belonged to secondary split-date cards of a physical lot after
// consolidation, while keeping every primary move and genuine orphan move intact.
const consolidateLotMoves = (moves, consolidatedRows) => {
  if (!Array.isArray(moves) || moves.length === 0) return [];
  const activeIds = new Set();
  const consolidatedGateLots = new Set();
  consolidatedRows.forEach((row, index) => {
    if (!row || row.gate_state === "passed" || !isDate(row.arrive_by)) return;
    activeIds.add(`${arrivalWorkKey(row, index)}|${row.gate_name}`);
    if (rowKind(row) === "lot") {
      const lot = text(row.lot_no);
      if (lot) consolidatedGateLots.add(`${row.gate_name}\u0000${lot}`);
    }
  });
  return moves.filter((move) => {
    if (activeIds.has(`${move.work_key}|${move.gate_name}`)) return true;
    const lot = text(move.lot_no);
    if (lot && consolidatedGateLots.has(`${move.gate_name}\u0000${lot}`)) return false;
    return true;
  });
};
const carryMovesToNewCards = (moves, previousCards, rows, gates) => {
  const previousById = new Map();
  const previousCount = new Map();
  for (const card of previousCards) {
    if (!gates.has(card.gate_name)) continue;
    const identity = cardIdentity(card.card_kind, card.lot_no, card.prd_name, card.item, card.due_date);
    previousById.set(`${card.card_key}|${card.gate_name}`, identity);
    if (!identity) continue;
    const id = `${card.gate_name}|${identity}`;
    previousCount.set(id, (previousCount.get(id) ?? 0) + 1);
  }
  const current = new Map();
  const currentIds = new Set();
  rows.forEach((row, index) => {
    if (row.gate_state === "passed" || !isDate(row.arrive_by)) return;
    const key = arrivalWorkKey(row, index);
    currentIds.add(`${key}|${row.gate_name}`);
    const identity = cardIdentity(rowKind(row), row.lot_no, row.prd_name, row.item, row.due_date);
    if (!identity || !gates.has(row.gate_name)) return;
    const id = `${row.gate_name}|${identity}`;
    const targets = current.get(id) ?? new Map();
    targets.set(key, row.arrive_by);
    current.set(id, targets);
  });
  const taken = new Set(moves.map((move) => `${move.work_key}|${move.gate_name}`).filter((id) => currentIds.has(id)));
  const renamed = [];
  const carried = moves.flatMap((move) => {
    const oldId = `${move.work_key}|${move.gate_name}`;
    if (currentIds.has(oldId) || !gates.has(move.gate_name)) return [move];
    // A saved move names its card; a move without one is a lot move by its lot number.
    const identity = previousById.get(oldId) ?? cardIdentity("lot", move.lot_no);
    const id = `${move.gate_name}|${identity}`;
    const targets = identity ? current.get(id) : null;
    if (!targets || targets.size !== 1 || previousCount.get(id) !== 1) return [move];
    const [[key, arriveBy]] = targets;
    const newId = `${key}|${move.gate_name}`;
    if (taken.has(newId)) return [move];
    taken.add(newId);
    renamed.push([oldId, newId]);
    return move.planned_date === arriveBy ? [] : [{ ...move, work_key: key }];
  });
  return { moves: carried, renamed };
};

// The card's saved history follows it to the renamed card id.
const renameMoveHistory = (history, renamed) => {
  if (!history || !renamed.length) return history;
  const next = Object.assign(Object.create(null), history);
  for (const [oldId, newId] of renamed) {
    if (!next[oldId] || next[newId]) continue;
    next[newId] = next[oldId];
    delete next[oldId];
  }
  return next;
};

const enrichSnapshotWithLiveStatus = (snapshotData, liveRows) => {
  if (!snapshotData || !Array.isArray(snapshotData.arrivalRows) || !Array.isArray(snapshotData.cards)) {
    return snapshotData;
  }
  const arrivalRows = mergeLiveStatusIntoLockedRows(snapshotData.arrivalRows, liveRows);
  const byCard = new Map();
  for (const row of arrivalRows) {
    if (row.gate_state === "passed") continue;
    const key = `${row.workKey}|${row.gate_name}`;
    const list = byCard.get(key) || [];
    list.push(row);
    byCard.set(key, list);
  }
  const cards = snapshotData.cards.map((card) => {
    const rows = byCard.get(`${card.workKey}|${card.gate}`);
    if (!rows || !rows.length) return card;
    const activeRow = rows.find((item) => item.gate_state === "in_gate") || rows[0];
    const savedGateState = rows.some((item) => (item.saved_gate_state ?? item.gate_state) === "in_gate")
      ? "in_gate"
      : (rows[0].saved_gate_state ?? card.savedGateState ?? card.gateState);
    return {
      ...card,
      status: activeRow.status ?? card.status,
      gateState: activeRow.gate_state ?? card.gateState,
      savedGateState,
      currentGate: activeRow.current_gate !== undefined ? activeRow.current_gate : card.currentGate,
      currentProc: activeRow.proc_disp !== undefined ? activeRow.proc_disp : card.currentProc,
      isHold: rows.some((item) => item.is_hold === true),
      passedGate: rows.every((item) => item.passed_gate === true),
    };
  });
  return { ...snapshotData, arrivalRows, cards };
};

const applyCapacityConfigToSnapshot = (snapshotData, config, extraCalendarDays = []) => {
  if (!snapshotData || !Array.isArray(snapshotData.cards) || !snapshotData.capacity || typeof snapshotData.capacity !== "object") {
    return snapshotData;
  }
  const isWorkingByDate = new Map();
  for (const source of [snapshotData.calendarDays, snapshotData.days, extraCalendarDays]) {
    if (!Array.isArray(source)) continue;
    for (const entry of source) {
      if (entry && isDate(entry.date) && typeof entry.isWorking === "boolean") {
        isWorkingByDate.set(entry.date, entry);
      }
    }
  }
  const dateSet = new Set();
  for (const day of snapshotData.days ?? []) {
    if (day && isDate(day.date)) dateSet.add(day.date);
  }
  for (const gateCap of Object.values(snapshotData.capacity)) {
    if (!gateCap || typeof gateCap !== "object") continue;
    for (const date of Object.keys(gateCap)) {
      if (isDate(date)) dateSet.add(date);
    }
  }
  for (const card of snapshotData.cards) {
    if (card && isDate(card.plannedDate)) dateSet.add(card.plannedDate);
  }
  const daysForCapacity = [...dateSet]
    .filter((date) => isWorkingByDate.has(date))
    .sort()
    .map((date) => {
      const { isWorking, shifts } = isWorkingByDate.get(date);
      return { date, isWorking, ...(shifts ? { shifts } : {}) };
    });

  const configByGate = new Map(config.map((item) => [item.gate, item]));
  const gates = Array.isArray(snapshotData.gates)
    ? snapshotData.gates.map((item) => {
        const cfg = configByGate.get(item.gate);
        if (!cfg) return item;
        return {
          ...item,
          standardShiftMin: Object.fromEntries(
            SHIFTS.map((code) => [code, shiftMinutesPerMachine(cfg.shifts[code], code, false)])
          ),
        };
      })
    : snapshotData.gates;

  const updateGrid = (existingGrid, options) => {
    const freshGrid = capacityGrid(config, daysForCapacity, options);
    const next = { ...existingGrid };
    for (const cfg of config) {
      next[cfg.gate] = { ...(existingGrid[cfg.gate] ?? {}), ...freshGrid[cfg.gate] };
    }
    return next;
  };
  const capacity = updateGrid(snapshotData.capacity);
  const requiredCapacity = snapshotData.requiredCapacity && typeof snapshotData.requiredCapacity === "object"
    ? updateGrid(snapshotData.requiredCapacity, { includeOt: false })
    : snapshotData.requiredCapacity;
  // Every Process Group reads the gate's own capacity (capacityGridsByGroup).
  const byGroup = (grid) => Object.fromEntries(CAPACITY_RESOURCE_GROUPS.map((group) => [group, grid]));
  const capacityByGroup = snapshotData.capacityByGroup ? byGroup(capacity) : undefined;
  const requiredCapacityByGroup = snapshotData.requiredCapacityByGroup && requiredCapacity
    ? byGroup(requiredCapacity) : undefined;

  const cards = snapshotData.cards.map((card) => {
    const gateCfg = configByGate.get(card.gate);
    if (!gateCfg) return card;
    const standardShiftMin = Object.fromEntries(
      SHIFTS.map((code) => [code, shiftMinutesPerMachine(gateCfg.shifts[code], code, false)])
    );
    let loadMin;
    if (card.kind !== "lot") {
      loadMin = 0;
    } else if (card.loadReason === "missing_uph" || card.loadReason === "not_in_routing") {
      loadMin = 0;
    } else if (typeof card.routeRuntimeMin === "number" && Number.isFinite(card.routeRuntimeMin)) {
      loadMin = round2(card.routeRuntimeMin);
    } else {
      loadMin = typeof card.loadMin === "number" && Number.isFinite(card.loadMin) ? round2(card.loadMin) : 0;
    }
    return card.kind === "need"
      ? { ...card, standardShiftMin, loadMin: 0, loadReason: null, routeRuntimeMin: null }
      : { ...card, standardShiftMin, loadMin };
  });

  let calendarDays = snapshotData.calendarDays;
  if (Array.isArray(snapshotData.calendarDays) && Array.isArray(extraCalendarDays) && extraCalendarDays.length > 0) {
    const merged = new Map();
    for (const entry of [...snapshotData.calendarDays, ...extraCalendarDays]) {
      if (entry && isDate(entry.date) && typeof entry.isWorking === "boolean") {
        merged.set(entry.date, { date: entry.date, isWorking: entry.isWorking });
      }
    }
    calendarDays = [...merged.keys()].sort().map((date) => merged.get(date));
  }

  return {
    ...snapshotData,
    gates,
    capacity,
    requiredCapacity,
    ...(capacityByGroup ? { capacityByGroup } : {}),
    ...(requiredCapacityByGroup ? { requiredCapacityByGroup } : {}),
    cards,
    calendarDays,
  };
};

// Summary Gate uses arrival as the boundary: completion is leadDays working days later.
const arrivalEndDate = (arrival, leadDays, calendar) => {
  if (!isDate(arrival) || !Number.isInteger(leadDays) || leadDays < 1 || leadDays > 366) return null;
  let remaining = leadDays;
  let time = Date.parse(`${arrival}T00:00:00Z`);
  for (let step = 0; step <= leadDays * 7 + 14; step++, time += 86400000) {
    const date = new Date(time).toISOString().slice(0, 10);
    if (step > 0 && calendar.isWorking(date)) remaining--;
    if (remaining === 0) return date;
  }
  return null;
};

// A bounded calendar also covers cards released after the visible range whose occupancy overlaps it.
const occupancyCalendarRange = (cards, start, end) => {
  const maxLead = cards.reduce((longest, card) => Math.max(longest, card.leadDays ?? 1), 1);
  const calendarStart = new Date(Date.parse(`${start}T00:00:00Z`) - (maxLead * 7 + 14) * 86400000)
    .toISOString().slice(0, 10);
  let calendarEnd = end;
  for (const card of cards) {
    if (card.leadDays !== null && isDate(card.plannedDate) && card.plannedDate > calendarEnd) calendarEnd = card.plannedDate;
    if (card.leadDays !== null && card.baseDate > calendarEnd) calendarEnd = card.baseDate;
  }
  if (Date.parse(`${calendarEnd}T00:00:00Z`) - Date.parse(`${calendarStart}T00:00:00Z`) > 3660 * 86400000) {
    throw new ValidationError("The planning dates exceed the supported ten-year calendar range.");
  }
  return { start: calendarStart, end: calendarEnd };
};

const parsePlanPayload = (body, today) => {
  const baseVersion = body?.baseVersion ?? 0;
  if (!Number.isInteger(baseVersion) || baseVersion < 0) throw new ValidationError("Plan version is invalid.");
  if (!Array.isArray(body?.moves) || body.moves.length > 5000) throw new ValidationError("Plan moves are invalid.");
  const note = typeof body.note === "string" ? body.note.trim().slice(0, 500) : "";
  const seen = new Set();
  const moves = body.moves.map((move) => {
    const key = `${move?.workKey}|${move?.gate}`;
    if (typeof move?.workKey !== "string" || !move.workKey.trim() || !LEVELING_GATES.includes(move.gate) || seen.has(key)) {
      throw new ValidationError("A moved card is invalid or repeated.");
    }
    if (!isDate(move.plannedDate) || move.plannedDate < today) {
      throw new ValidationError("A card cannot be planned on a past or invalid date.");
    }
    seen.add(key);
    return { workKey: move.workKey, gate: move.gate, plannedDate: move.plannedDate };
  });
  let boardCardOrder;
  if (body.boardCardOrder !== undefined) {
    if (!Array.isArray(body.boardCardOrder) || body.boardCardOrder.length > 5000) {
      throw new ValidationError("Board card order is invalid.");
    }
    const seenGroups = new Set();
    const seenCards = new Set();
    boardCardOrder = body.boardCardOrder.map((group) => {
      const key = JSON.stringify([group?.gate, group?.date]);
      if (!LEVELING_GATES.includes(group?.gate) || !isDate(group?.date) || group.date < today ||
        seenGroups.has(key) || !Array.isArray(group.cardIds) || group.cardIds.length === 0 || group.cardIds.length > 5000) {
        throw new ValidationError("Board order contains an invalid or repeated gate/day.");
      }
      seenGroups.add(key);
      const groupCardSet = new Set();
      const cardIds = group.cardIds.map((id) => {
        if (typeof id !== "string" || !id || id.length > 2048 || seenCards.has(id) || seenCards.size >= 50000) {
          throw new ValidationError("Board order contains an invalid or repeated card.");
        }
        seenCards.add(id);
        groupCardSet.add(id);
        return id;
      });
      let nightCardIds;
      if (group.nightCardIds !== undefined) {
        if (!Array.isArray(group.nightCardIds) || group.nightCardIds.length > 5000) {
          throw new ValidationError("Board night shift order is invalid.");
        }
        const seenNight = new Set();
        nightCardIds = [];
        for (const id of group.nightCardIds) {
          if (typeof id !== "string" || !groupCardSet.has(id)) {
            throw new ValidationError("Board night shift order contains an invalid card.");
          }
          if (!seenNight.has(id)) {
            seenNight.add(id);
            nightCardIds.push(id);
          }
        }
      }
      return {
        gate: group.gate,
        date: group.date,
        cardIds,
        ...(nightCardIds && nightCardIds.length > 0 ? { nightCardIds } : {}),
      };
    });
  }
  return { baseVersion, note, moves, boardCardOrder };
};

const GATE_SAVE_MODES = ["normal", "sync", "reset"];

const parseSyncLotList = (raw) => {
  if (raw === undefined || raw === null) return undefined;
  if (!Array.isArray(raw) || raw.length > 2000) throw new ValidationError("Selected lots to update are invalid.");
  const seen = new Set();
  const list = [];
  for (const item of raw) {
    if (typeof item !== "string") throw new ValidationError("Selected lots to update are invalid.");
    const trimmed = item.trim();
    if (!trimmed || trimmed.length > 200) throw new ValidationError("Selected lots to update are invalid.");
    if (!seen.has(trimmed)) {
      seen.add(trimmed);
      list.push(trimmed);
    }
  }
  return list.length ? list : undefined;
};

/**
 * One save request may save several gates; each gate is checked and written on its own.
 * Every entry names the revision it was edited from (0 = never saved) and how it was edited:
 * normal (on its saved baseline), sync (after Update Lots, optionally scoped to syncLots) or reset (after Reset to Required).
 */
const parseGateSavePayload = (body, today) => {
  if (!Array.isArray(body?.gates) || body.gates.length === 0 || body.gates.length > LEVELING_GATES.length) {
    throw new ValidationError("Choose at least one gate to save.");
  }
  const note = typeof body.note === "string" ? body.note.trim().slice(0, 500) : "";
  const seen = new Set();
  let total = 0;
  const gates = body.gates.map((entry) => {
    if (!LEVELING_GATES.includes(entry?.gate) || seen.has(entry.gate)) {
      throw new ValidationError("A gate to save is invalid or repeated.");
    }
    seen.add(entry.gate);
    const baseRevision = entry.baseRevision ?? 0;
    if (!Number.isSafeInteger(baseRevision) || baseRevision < 0) throw new ValidationError("The gate revision is invalid.");
    const mode = entry.mode ?? "normal";
    if (!GATE_SAVE_MODES.includes(mode)) throw new ValidationError("The save mode is invalid.");
    const syncLots = mode === "sync" ? parseSyncLotList(entry.syncLots) : undefined;
    let releasedThroughDate;
    if (entry.releasedThroughDate !== undefined) {
      if (entry.releasedThroughDate === null || entry.releasedThroughDate === "") {
        releasedThroughDate = null;
      } else if (isDate(entry.releasedThroughDate)) {
        releasedThroughDate = entry.releasedThroughDate;
      } else {
        throw new ValidationError("The Planning In Gate release date must be a valid YYYY-MM-DD date or empty.");
      }
    }
    const { moves, boardCardOrder } = parsePlanPayload({ moves: entry.moves ?? [], boardCardOrder: entry.boardCardOrder ?? [] }, today);
    if (moves.some((move) => move.gate !== entry.gate) || boardCardOrder.some((group) => group.gate !== entry.gate)) {
      throw new ValidationError("A moved card or ordered day belongs to another gate.");
    }
    total += moves.length + boardCardOrder.length;
    if (total > 5000) throw new ValidationError("Too many changes in one save.");
    return {
      gate: entry.gate, baseRevision, mode,
      ...(syncLots ? { syncLots } : {}),
      ...(releasedThroughDate !== undefined ? { releasedThroughDate } : {}),
      moves, boardCardOrder,
    };
  });
  return { note, gates };
};

/** Match the frontend's physical-lot buckets; stale saved identities fall back to source priority. */
const resolveBoardCardOrder = (groups, cards, today, strict = false, { includePast = false } = {}) => {
  const allowed = new Set(cards.map((card) => JSON.stringify([
    card.gate, card.plannedDate, card.kind, card.kind === "lot" ? card.lotNo.trim() : card.workKey,
  ])));
  if (!Array.isArray(groups)) return [];
  return groups.flatMap((group) => {
    if (!group || !Array.isArray(group.cardIds) || (!includePast && group.date < today)) return [];
    const cardIds = group.cardIds.filter((id) => {
      let identity;
      try {
        identity = JSON.parse(id);
      } catch {
        if (strict) {
          throw new ValidationError("Board cards or arrival dates changed. Reload before saving their order.");
        }
        return false;
      }
      const matchesGroup =
        Array.isArray(identity) &&
        identity.length === 4 &&
        identity[0] === group.gate &&
        identity[1] === group.date &&
        typeof identity[2] === "string" &&
        typeof identity[3] === "string" &&
        identity[3].length > 0;
      if (!matchesGroup) {
        if (strict) {
          throw new ValidationError("Board cards or arrival dates changed. Reload before saving their order.");
        }
        return false;
      }
      return allowed.has(id);
    });
    if (strict === true && cardIds.length !== group.cardIds.length) {
      throw new ValidationError("Board cards or arrival dates changed. Reload before saving their order.");
    }
    const cardIdSet = new Set(cardIds);
    let nightCardIds = [];
    if (Array.isArray(group.nightCardIds)) {
      const seenNight = new Set();
      for (const id of group.nightCardIds) {
        if (typeof id === "string" && cardIdSet.has(id) && !seenNight.has(id)) {
          seenNight.add(id);
          nightCardIds.push(id);
        } else if (strict === true && !seenNight.has(id)) {
          throw new ValidationError("Board cards or arrival dates changed. Reload before saving their order.");
        }
      }
    }
    return cardIds.length
      ? [{ gate: group.gate, date: group.date, cardIds, ...(nightCardIds.length ? { nightCardIds } : {}) }]
      : [];
  });
};

module.exports = {
  LEVELING_GATES, FPC_NON_GATES, GATE_GROUP, CAPACITY_RESOURCE_GROUPS, SHIFTS, SHIFT_FIXED_MIN, MC_TYPE_GATES, MANPOWER_GATES, MANPOWER_ONLY_GATES, LINE_MP_GATES, SPECIAL_ACTIONS, DEFAULT_SHIFT,
  ValidationError, isDate, dateRange, shiftMinutesPerMachine, manpowerFactor, effectiveShift, dayCapacity, capacityGrid, capacityGridsByGroup,
  loadStatus, buildCapacityConfig, parseSettingsPayload, sameShift, fitMcNos,
  workKey, occupancyCalendarRange, parsePlanPayload, parseGateSavePayload, arrivalWorkKey, buildArrivalCards, arrivalEndDate, resolveBoardCardOrder,
  carryMovesToNewCards, renameMoveHistory, consolidateLotArrivals, consolidateLotMoves,
  mergeLiveStatusIntoLockedRows, firstDayOfPreviousMonth, keepPassedLockedRows, enrichSnapshotWithLiveStatus, applyCapacityConfigToSnapshot,
  ROUTE_GATE_ALIASES, attachRouteRuntimes, normalizeMcTypeKey, attachProductMachineMeta, routeRuntimeBasis, dropUnroutedFromSnapshot,
};
