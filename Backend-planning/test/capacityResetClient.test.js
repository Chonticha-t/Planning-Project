const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { createRequire } = require("node:module");
const root = path.join(__dirname, "../../Frontend-planning");
const frontendRequire = createRequire(path.join(root, "package.json"));
const ts = frontendRequire("typescript");
const pageDirectory = path.join(root, "src/pages/Capacity_Leveling");

function harness() {
  const slots = [], effects = [], pending = [], requests = [], saves = [];
  let cursor = 0, dirty = true, tree;
  const same = (a, b) => a && b && a.length === b.length && a.every((value, i) => Object.is(value, b[i]));
  const react = {
    createElement: (type, props, ...children) => ({ type, props: { ...props, children } }),
    Fragment: "fragment",
    useState(initial) {
      const i = cursor++;
      if (!(i in slots)) slots[i] = typeof initial === "function" ? initial() : initial;
      return [slots[i], value => {
        const next = typeof value === "function" ? value(slots[i]) : value;
        if (!Object.is(next, slots[i])) { slots[i] = next; dirty = true; }
      }];
    },
    useRef(initial) { const i = cursor++; return slots[i] ?? (slots[i] = { current: initial }); },
    useMemo(callback, deps) {
      const i = cursor++;
      if (!slots[i] || !same(slots[i].deps, deps)) slots[i] = { value: callback(), deps };
      return slots[i].value;
    },
    useCallback(callback, deps) { return react.useMemo(() => callback, deps); },
    // Synchronous rendering: the deferred value is always the current value.
    useDeferredValue(value) { return value; },
    startTransition(callback) { callback(); },
    useEffect(callback, deps) {
      const i = cursor++;
      if (!effects[i] || !same(effects[i].deps, deps)) pending.push(() => {
        effects[i]?.cleanup?.();
        effects[i] = { deps, cleanup: callback() };
      });
    },
  };
  // The process group lives in the URL (?cat=).
  let query = new URLSearchParams();
  const setQuery = update => { query = update(query); dirty = true; };
  const modules = new Map();
  function evaluate(filename, custom = {}) {
    if (modules.has(filename)) return modules.get(filename);
    const module = { exports: {} };
    modules.set(filename, module.exports);
    const source = ts.transpileModule(fs.readFileSync(filename, "utf8"), { compilerOptions: {
      module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.React, esModuleInterop: true,
    } }).outputText;
    // The page registers beforeunload, keydown and mousedown listeners; the harness never dispatches them.
    const events = { addEventListener() {}, removeEventListener() {} };
    vm.runInNewContext(source, { module, exports: module.exports, AbortController, URLSearchParams, window: events, document: events,
      require(name) {
        if (name in custom) return custom[name];
        if (name.endsWith(".css")) return {};
        if (name === "react") return react;
        if (name === "react-router-dom") return { useSearchParams: () => [query, setQuery] };
        if (name === "react-hot-toast") return { success() {}, error() {} };
        if (name === "lucide-react") return { AlertTriangle: "icon", RefreshCw: "icon" };
        if (name === "@/context/AuthContext") return { useAuth: () => ({ user: { username: "planner" }, requirePlanner: async callback => callback() }) };
        if (name.endsWith("/hooks/api")) return {
          fetchLevelingData: (...args) => new Promise((resolve, reject) => requests.push({ args, resolve, reject })),
          saveGates: async (...args) => { saves.push(args); return { saved: args[0].map(entry => ({ gate: entry.gate, revision: entry.baseRevision + 1 })), unchanged: [] }; },
          toApiFailure: error => ({ message: error.message }),
        };
        if (name.endsWith("/hooks/useEditingPresence")) return { useEditingPresence: () => ({}) };
        if (name.endsWith("/hooks/useExtraMachines")) return { useExtraMachines: () => ({ machines: [], ready: true }) };
        if (name.endsWith("/hooks/useGateMachines")) return { useGateMachines: () => [] };
        if (name.endsWith("/components/BoardToast")) return { showBoardToast() {}, dismissBoardToast() {} };
        if (name.includes("/components/")) { const type = path.basename(name); return { [type]: type }; }
        if (name.startsWith(".")) {
          const target = path.resolve(path.dirname(filename), name);
          return evaluate(path.extname(target) ? target : `${target}.ts`);
        }
        return frontendRequire(name);
      },
    });
    return module.exports;
  }
  const utils = evaluate(path.join(pageDirectory, "utils/levelingCalculations.ts"));
  const component = evaluate(path.join(pageDirectory, "main/Capacity_Leveling.tsx"), {
    "../utils/levelingCalculations": {
      ...utils, buildGrid: () => [], buildBoardLots: (_data, lots) => lots,
      calculateKpis: () => ({ movedCount: 0, missingPlanningCards: 0, overloadCells: 0, movedLateCards: 0, unsetCapacityGates: [] }),
    },
    "../utils/boardShiftAllocation": { allocateBoardShifts: () => new Map(), mpDaysOn: () => new Map() },
  }).default;
  const find = (node, type) => {
    if (!node || typeof node !== "object") return undefined;
    if (node.type === type) return node.props;
    for (const child of (Array.isArray(node) ? node : node.props?.children ?? [])) {
      const match = find(child, type);
      if (match) return match;
    }
  };
  const render = () => {
    let iterations = 0;
    do {
      assert.ok(iterations++ < 20, "render must settle");
      cursor = 0; dirty = false;
      tree = component({});
      while (pending.length) pending.shift()();
    } while (dirty);
  };
  const flush = async () => { await new Promise(resolve => setImmediate(resolve)); render(); };
  render();
  return { requests, saves, flush, props: type => { render(); return find(tree, type); },
    async resolve(value) { requests.at(-1).resolve(value); await flush(); },
    unmount() { effects.forEach(effect => effect?.cleanup?.()); },
  };
}

const revision = (gate, number) => ({ gate, revision: number, saveMode: "normal", restoredFrom: null, baselineRevision: 1, note: null,
  savedBy: "planner", savedByName: "Planner", savedAt: "2026-11-12 08:00", cardCount: 1, movedCount: 1, hasSnapshot: true });
const data = (arrival = "2026-11-12", revisions = [revision("FADL", 5), revision("MMOT", 2)]) => ({
  today: "2026-11-12", days: [], calendarDays: [], gates: [], capacity: {}, arrivalRows: [],
  cards: ["EFPC_GEN", "SMT"].map((processGroup, index) => ({ id: String(index), workKey: String(index),
    gate: index ? "MMOT" : "FADL", processGroup, baseDate: arrival, plannedDate: "2026-11-20",
    prdName: "SYNTHETIC", lotNo: `L${index}` })),
  boardCardOrder: [{ gate: "FADL", date: "2026-11-20", cardIds: ["0"] }],
  revisions,
});
// Values built inside the page's VM context have that context's prototypes; compare them as plain data.
const plain = (value) => JSON.parse(JSON.stringify(value));
const dateOf = (h, gate) => h.props("LotDetailSidePanel").allLots.find(lot => lot.gate === gate).plannedDate;

test("reset requires confirmation, loads the chosen gates fresh, survives reload and saves each gate's empty overrides", async () => {
  const h = harness();
  try {
    await h.resolve(data());
    h.props("LevelingHeader").onResetRequired();
    assert.equal(h.requests.length, 1);
    h.props("ResetRequiredModal").onCancel();
    assert.equal(h.props("ResetRequiredModal"), undefined);
    h.props("LevelingHeader").onResetRequired();
    h.props("ResetRequiredModal").onConfirm(["FADL", "MMOT"]);
    assert.equal(h.requests.at(-1).args[3], true, "reset must bypass backend cache");
    assert.deepEqual(plain(h.requests.at(-1).args[4]), { days: 28, reset: ["FADL", "MMOT"], sync: [], syncLots: {} }, "only the chosen gates load live");
    await h.resolve(data("2026-11-13"));
    assert.equal(h.saves.length, 0, "reset must never auto-save");
    const lots = h.props("LotDetailSidePanel").allLots;
    assert.ok(lots.every(lot => lot.plannedDate === "2026-11-13"));
    assert.ok(lots.every(lot => lot.savedDate === "2026-11-20"));
    assert.equal(h.props("LevelingHeader").canSave, true);
    assert.equal(h.props("LevelingHeader").isDraftModified, true);
    h.props("LevelingHeader").onReload();
    assert.deepEqual(plain(h.requests.at(-1).args[4].reset), ["FADL", "MMOT"], "a reload keeps the reset gates live");
    await h.resolve(data("2026-11-14"));
    assert.ok(h.props("LotDetailSidePanel").allLots.every(lot => lot.plannedDate === "2026-11-14"));
    h.props("LevelingHeader").onSavePlan();
    assert.deepEqual(plain(h.props("SavePlanModal").gateDrafts.map(item => [item.gate, item.mode])), [["FADL", "reset"], ["MMOT", "reset"]]);
    h.props("SavePlanModal").onConfirmSave("Reset to Required", ["FADL", "MMOT"]);
    await h.flush();
    const [entries, note] = h.saves[0];
    assert.equal(note, "Reset to Required");
    assert.deepEqual(plain(entries.map(entry => [entry.gate, entry.baseRevision, entry.mode, entry.moves.length])),
      [["FADL", 5, "reset", 0], ["MMOT", 2, "reset", 0]]);
    assert.ok(entries.every(entry => entry.boardCardOrder.length === 0), "saved ordering must be explicitly cleared");
    assert.deepEqual(plain(h.requests.at(-1).args[4]), { days: 28, reset: [], sync: [], syncLots: {} }, "saved gates go back to their revision");
    const saved = data("2026-11-14", [revision("FADL", 6), revision("MMOT", 3)]);
    saved.cards.forEach(card => { card.plannedDate = card.baseDate; });
    saved.boardCardOrder = [];
    await h.resolve(saved);
    assert.equal(h.props("LevelingHeader").isDraftModified, false);
  } finally { h.unmount(); }
});

test("a failed reset preserves existing dates and permits retry; only the chosen gate is reset", async () => {
  const h = harness();
  try {
    await h.resolve(data());
    h.props("LevelingHeader").onResetRequired();
    h.props("ResetRequiredModal").onConfirm(["FADL"]);
    h.requests.at(-1).reject(new Error("Synthetic outage"));
    await h.flush();
    assert.ok(h.props("LotDetailSidePanel").allLots.every(lot => lot.plannedDate === "2026-11-20"));
    assert.equal(h.props("ResetRequiredModal").error, "Synthetic outage");
    assert.equal(h.saves.length, 0);
    h.props("ResetRequiredModal").onConfirm(["FADL"]);
    await h.resolve(data());
    assert.equal(h.props("ResetRequiredModal"), undefined);
    assert.equal(dateOf(h, "FADL"), "2026-11-12");
    assert.equal(dateOf(h, "MMOT"), "2026-11-20", "MMOT was not chosen and keeps its saved date");
    h.props("LevelingHeader").onSavePlan();
    assert.deepEqual(plain(h.props("SavePlanModal").gateDrafts.map(item => [item.gate, item.mode])), [["FADL", "reset"]]);
  } finally { h.unmount(); }
});
