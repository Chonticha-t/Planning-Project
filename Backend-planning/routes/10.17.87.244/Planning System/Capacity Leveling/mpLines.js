// AT-FIN (LINE_MP_GATES): the Save check. Lots are laid on real lines: a line belongs to one STD MP group
// (the product's people per line) for one shift, a lot is never split, and lines open as long as the shift
// has the people for one more, up to the max lines entered (blank = no max, but 1 while an open shift has no
// people entered).
// Frontend Capacity_Leveling/utils/mpLines.ts has the same rules for the board: change both together
// (test/mpLines.test.js compares them).
const { LINE_MP_GATES, GATE_SHIFT_MIN, SHIFTS } = require("./capacityLeveling");
const { boardIdOf } = require("./capacityLevelingStore");

const units = (value) => Math.round(value * 100);
const round2 = (value) => Math.round(value * 100) / 100;
const isMpGate = (gate) => Object.hasOwn(LINE_MP_GATES, gate);

// Lines, people and minutes of a day's shifts, from dayCapacity(). `lines` is null when no max is entered.
const mpShifts = (gate, day) => {
  const byPeople = SHIFTS.every((code) => !day.shifts[code]?.open || typeof day.shifts[code].manpower === "number");
  return Object.fromEntries(SHIFTS.map((code) => {
    const shift = day.shifts[code];
    if (!shift?.open || day.off || shift.mc === 0) {
      return [code, { open: false, otOn: false, lines: 0, people: 0, lineMin: 0, fullMin: GATE_SHIFT_MIN[gate].normal }];
    }
    const lineMin = shift.capacityMin / shift.mc;
    return [code, { open: true, otOn: shift.otOn, lines: byPeople && shift.isDefaultMc ? null : Math.floor(shift.mc), people: shift.manpower ?? null, lineMin, fullMin: lineMin }];
  }));
};

// Lays `lots` ({ id, loadMin, mp, night }) in queue order: D/S first, then N/S; see planMpLines in mpLines.ts.
// overLots / overMin leave out lots longer than a shift with OT, which only warn.
const planMpLines = (gate, lots, shifts) => {
  const ratio = GATE_SHIFT_MIN[gate].ot / GATE_SHIFT_MIN[gate].normal;
  const used = Object.fromEntries(SHIFTS.map((code) => [code, { lines: [], people: 0 }]));
  const placed = new Map();
  const full = new Set();
  let overLots = 0;
  let overMin = 0;
  for (const lot of lots) {
    const need = units(lot.loadMin);
    const tried = (lot.night ? ["night"] : SHIFTS).filter((code) => shifts[code].open);
    let done = false;
    for (const code of tried) {
      const shift = shifts[code];
      const key = `${code}|${lot.mp}`;
      if (need > units(shift.lineMin) || full.has(key)) continue;
      const own = used[code].lines.filter((line) => line.mp === lot.mp);
      let line = own.find((item) => units(item.usedMin) + need <= units(shift.lineMin));
      if (!line) {
        if ((shift.lines !== null && used[code].lines.length >= shift.lines) || (shift.people !== null && used[code].people + lot.mp > shift.people)) {
          full.add(key);
          continue;
        }
        line = { mp: lot.mp, no: own.length + 1, usedMin: 0 };
        used[code].lines.push(line);
        used[code].people += lot.mp;
      }
      line.usedMin = round2(line.usedMin + lot.loadMin);
      placed.set(lot.id, { shift: code, mp: lot.mp, no: line.no });
      done = true;
      break;
    }
    if (done) continue;
    const tooLong = tried.length > 0 &&
      tried.every((code) => need > units(shifts[code].fullMin * (shifts[code].otOn ? 1 : ratio)));
    if (tooLong) continue;
    overLots += 1;
    overMin += lot.loadMin;
  }
  return { placed, overLots, overMin: round2(overMin) };
};

const nullsLast = (a, b) => (a === b ? 0 : a === null ? 1 : b === null ? -1 : a - b);
const priorityOf = (row, saved) => {
  const field = (name) => (saved && row[`saved_${name}`] !== undefined ? row[`saved_${name}`] : row[name]);
  const state = saved ? row.saved_gate_state ?? row.gate_state : row.gate_state;
  const process = field("proc_disp")?.trim().toUpperCase();
  const gate = field("current_gate")?.trim().toUpperCase();
  const remaining = field("rem_proc_in_gate");
  const pri = field("pri");
  return [
    state === "in_gate" ? 0 : state === "coming" ? 1 : state === "need_wip" ? 2 : 3,
    process && gate && process === gate ? 0 : 1,
    Number.isInteger(remaining) && remaining >= 0 ? -remaining : null,
    Number.isInteger(pri) && pri >= 0 ? pri : null,
  ];
};
const comparePriority = (a, b) => a[0] - b[0] || a[1] - b[1] || nullsLast(a[2], b[2]) || nullsLast(a[3], b[3]);
const best = (list) => list.reduce((first, next) => (comparePriority(next, first) < 0 ? next : first));

// The board's cards of one gate per planned date, in the board's own order (buildBoardLots).
const boardDays = (cards) => {
  const groups = new Map();
  for (const card of cards) {
    const id = boardIdOf(card.gate, card.plannedDate, card.kind, card.lotNo, card.workKey);
    const group = groups.get(id);
    if (group) group.push(card);
    else groups.set(id, [card]);
  }
  const days = new Map();
  for (const [id, group] of groups) {
    const rows = group.flatMap((card) => card.allocations ?? []);
    if (!rows.length) continue;
    const source = group.find((card) => card.plannedDate !== card.baseDate) ?? group[0];
    const inGate = rows.some((row) => row.gate_state === "in_gate");
    const hasSaved = rows.some((row) => row.saved_gate_state !== undefined);
    const wasInGate = rows.some((row) => (row.saved_gate_state ?? row.gate_state) === "in_gate");
    const live = inGate ? "in_gate" : rows[0].gate_state;
    const saved = wasInGate ? "in_gate" : rows[0].saved_gate_state ?? rows[0].gate_state;
    const promoted = hasSaved && !wasInGate && inGate;
    const mps = rows.map((row) => Number(row.route_mp)).filter((mp) => Number.isFinite(mp) && mp > 0);
    const entry = {
      id, kind: source.kind, label: String(source.lotNo ?? "").trim(),
      loadMin: source.loadMin, mp: mps.length ? Math.max(...mps) : LINE_MP_GATES[source.gate],
      passed: rows.every((row) => row.passed_gate === true), inGate, promoted,
      rank: inGate ? (promoted ? 1 : 0) : 2,
      priority: best(rows.map((row) => priorityOf(row, hasSaved && saved === live))),
    };
    const day = days.get(source.plannedDate);
    if (day) day.push(entry);
    else days.set(source.plannedDate, [entry]);
  }
  for (const day of days.values()) {
    day.sort((a, b) => a.rank - b.rank || comparePriority(a.priority, b.priority)
      || Number(a.kind !== "lot") - Number(b.kind !== "lot") || a.label.localeCompare(b.label) || a.id.localeCompare(b.id));
  }
  return days;
};

// A saved or sent day order (applyBoardCardOrder). In a saved order, lots that reached the gate since join
// the end of its in-gate block; an order sent by the client already has them in place (`manual`).
const inOrder = (day, ids, manual) => {
  if (!ids) return day;
  const ranks = new Map(ids.map((id, index) => [id, index]));
  const byRank = (a, b) => (ranks.get(a.id) ?? ids.length) - (ranks.get(b.id) ?? ids.length);
  const promote = (entry) => !entry.passed && entry.inGate && (!ranks.has(entry.id) || (!manual && entry.promoted));
  const rest = day.filter((entry) => !promote(entry)).sort(byRank);
  let at = 0;
  for (let index = 0; index < rest.length; index += 1) {
    if (!rest[index].passed && !rest[index].inGate) break;
    at = index + 1;
  }
  return [...rest.slice(0, at), ...day.filter(promote), ...rest.slice(at)];
};

const lotsOf = (day, nightIds) => day
  .filter((entry) => entry.kind === "lot" && !entry.passed && entry.loadMin > 0)
  .map((entry) => ({ id: entry.id, loadMin: entry.loadMin, mp: entry.mp, night: nightIds.has(entry.id) }));

/**
 * Days from `today` on where the planner's changes add work over capacity on one gate. `before` and `after` are
 * { cards, order }: the plan without and with the changes of this save. A day the planner did not touch is not
 * checked, so lots that moved in the factory since the board was loaded never stop a save.
 */
const worseMpDays = (gate, before, after, today, capacityOf) => {
  const read = ({ cards, order }) => ({
    days: boardDays(cards.filter((card) => card.gate === gate)),
    order: new Map(order.filter((group) => group.gate === gate).map((group) => [group.date, group])),
  });
  const was = read(before);
  const now = read(after);
  const worse = [];
  for (const [date, cards] of now.days) {
    if (date < today) continue;
    const day = inOrder(cards, now.order.get(date)?.cardIds, true);
    const old = inOrder(was.days.get(date) ?? [], was.order.get(date)?.cardIds, false);
    const night = new Set(now.order.get(date)?.nightCardIds ?? []);
    const oldNight = new Set(was.order.get(date)?.nightCardIds ?? []);
    const sequence = (list) => list.filter((entry) => !entry.promoted).map((entry) => `${entry.id}${"\u0000"}`).join("");
    const known = new Set(old.map((entry) => entry.id));
    const touched = old.length !== day.length || day.some((entry) => !known.has(entry.id))
      || day.some((entry) => night.has(entry.id) !== oldNight.has(entry.id)) || sequence(old) !== sequence(day);
    if (!touched) continue;
    const shifts = mpShifts(gate, capacityOf(date));
    const oldPlan = planMpLines(gate, lotsOf(old, oldNight), shifts);
    const plan = planMpLines(gate, lotsOf(day, night), shifts);
    if (plan.overMin > oldPlan.overMin + 0.01) {
      worse.push({ gate, date, overLots: plan.overLots, overMin: plan.overMin, overLotsBefore: oldPlan.overLots });
    }
  }
  return worse.sort((a, b) => (a.date < b.date ? -1 : 1));
};

module.exports = { isMpGate, mpShifts, planMpLines, boardDays, inOrder, worseMpDays };
