import React, { useCallback, useEffect, useRef, useState } from "react";
import dayjs from "dayjs";
import toast from "react-hot-toast";
import {
  X,
  ChevronLeft,
  ChevronRight,
  ChevronDown,
  Check,
  Sliders,
  Table2,
  Sun,
  Moon,
  Gauge,
  CalendarDays,
  RotateCcw,
} from "lucide-react";

import { useAuth } from "@/context/AuthContext";
import type {
  CapacityResourceGroup,
  GateShiftConfig,
  ProcessCategory,
  Shift,
  ShiftConfig,
  SpecialDay,
} from "../types";
import { fetchCapacity, fetchCapacityMachines, fetchFactoryCalendar, saveCapacity, toApiFailure } from "../hooks/api";
import { fitMcNos, machinesOfGate, mcSlotCount, sameMcNos, toggleMcNo, type CapacityMachine } from "../utils/mcNos";
import { calendarShiftOpen, monthRange, shiftRuns, type FactoryCalendar } from "../utils/capacityCalendar";
import { SHIFT_FIXED_MIN, MANPOWER_GATES, MANPOWER_ONLY_GATES, formatMinutes, shiftCapacityMin } from "../utils/levelingCalculations";
import { mcTypesLabel, mcTypesOf, sameMcTypes, withMcType } from "../utils/mcTypes";
import { hasStandard, resetGateToStandard, standardChanges, standardLabel } from "../utils/capacityStandard";
import type { EditingScope } from "../utils/editingPresence";
import { fpcLineOf, gateInCategory, SMT_GATES } from "../../Planning_Summary_Gate/utils/gateUnits";

interface CapacityModalProps {
  isOpen: boolean;
  onClose: () => void;
  /** Called after settings were stored, so the page can recalculate Load % */
  onSaved: () => void;
  onEditingChange?: (scopes: EditingScope[]) => void;
  initialGate?: string | null;
  initialCategory?: ProcessCategory;
  initialTab?: "standard" | "special" | "table";
  initialDate?: string | null;
}

const RESOURCE_GROUP_OPTIONS: { id: CapacityResourceGroup; label: string; gateGroup: "FPC" | "SMT" }[] = [
  { id: "EFPC_GEN", label: "FPC-GEN", gateGroup: "FPC" },
  { id: "EFPC_AUTO", label: "FPC-AUTO", gateGroup: "FPC" },
  { id: "EFPC_NON", label: "FPC-NON", gateGroup: "FPC" },
  { id: "SMT", label: "SMT", gateGroup: "SMT" },
];

const RESOURCE_GROUP_LABEL: Record<CapacityResourceGroup, string> = {
  EFPC_GEN: "FPC-GEN",
  EFPC_AUTO: "FPC-AUTO",
  EFPC_NON: "FPC-NON",
  SMT: "SMT",
};

type OverrideTarget = Shift | "both";
type SpecialAction = SpecialDay | "mc" | "clear";
type GateScope = "gate" | CapacityResourceGroup | "all";
type GateEntry = { resourceGroup: CapacityResourceGroup; gate: string };
type ConfigsByGroup = Record<CapacityResourceGroup, Record<string, GateShiftConfig>>;

const SPECIAL_LABEL: Record<SpecialDay, string> = { ot: "OT", work: "Normal", off: "Off" };

const SHIFT_THEME: Record<
  OverrideTarget,
  {
    solidBg: string;
    solidText: string;
    subText: string;
    accentText: string;
    accentDot: string;
    accentHex: string;
    focusBorder: string;
    cssVars: React.CSSProperties;
  }
> = {
  day: {
    solidBg: "bg-[#facc15]",
    solidText: "text-[#422006]",
    subText: "text-[#422006]/75",
    accentText: "text-[#a16207]",
    accentDot: "bg-[#eab308]",
    accentHex: "#ca8a04",
    focusBorder: "focus-within:border-[#eab308]",
    cssVars: {
      "--color-primary": "#facc15",
      "--color-primary-content": "#422006",
    } as React.CSSProperties,
  },
  night: {
    solidBg: "bg-[#4f46e5]",
    solidText: "text-white",
    subText: "text-white/85",
    accentText: "text-[#4f46e5]",
    accentDot: "bg-[#4f46e5]",
    accentHex: "#4f46e5",
    focusBorder: "focus-within:border-[#4f46e5]",
    cssVars: {
      "--color-primary": "#4f46e5",
      "--color-primary-content": "#ffffff",
    } as React.CSSProperties,
  },
  both: {
    solidBg: "bg-[#2563eb]",
    solidText: "text-white",
    subText: "text-white/85",
    accentText: "text-[#2563eb]",
    accentDot: "bg-[#2563eb]",
    accentHex: "#2563eb",
    focusBorder: "focus-within:border-[#2563eb]",
    cssVars: {
      "--color-primary": "#2563eb",
      "--color-primary-content": "#ffffff",
    } as React.CSSProperties,
  },
};

const splitByLine = (gates: GateShiftConfig[]): Record<CapacityResourceGroup, GateShiftConfig[]> => ({
  EFPC_GEN: gates.filter((g) => gateInCategory(g.gate, g.group, "EFPC_GEN")),
  EFPC_AUTO: gates.filter((g) => gateInCategory(g.gate, g.group, "EFPC_AUTO")),
  EFPC_NON: gates.filter((g) => gateInCategory(g.gate, g.group, "EFPC_NON")),
  SMT: gates.filter((g) => gateInCategory(g.gate, g.group, "SMT")),
});

const toResourceGroup = (category?: ProcessCategory, gate?: string | null): CapacityResourceGroup => {
  if (gate) return SMT_GATES.has(gate) ? "SMT" : fpcLineOf(gate);
  return category === "EFPC_AUTO" || category === "EFPC_NON" || category === "SMT" ? category : "EFPC_GEN";
};

const calcGateDayMin = (cfg: GateShiftConfig): number | null => {
  const vals = (["day", "night"] as const).map((code) => shiftCapacityMin(cfg.shifts[code], code, cfg.gate, cfg.shifts[code].otEnabled));
  return vals.some((v) => v === null) ? null : Math.round(vals.reduce<number>((sum, v) => sum + (v ?? 0), 0));
};

const shortCap = (value: number | null) => (value === null ? "Set MC" : `${value.toLocaleString()}m`);

const optionalInt = (raw: string): number | null => {
  if (raw.trim() === "") return null;
  const n = Number(raw);
  if (!Number.isFinite(n)) return null;
  return Math.max(0, Math.floor(n));
};

const nonNegMin = (raw: string): number | null => {
  if (raw.trim() === "") return 0;
  const n = Number(raw);
  if (!Number.isFinite(n)) return null;
  return Math.max(0, Math.min(1440, n));
};

export const CapacityModal: React.FC<CapacityModalProps> = ({
  isOpen,
  onClose,
  onSaved,
  onEditingChange,
  initialGate,
  initialCategory,
  initialTab,
  initialDate,
}) => {
  const { requirePlanner } = useAuth();
  const [activeTab, setActiveTab] = useState<"standard" | "special" | "table">(initialTab || "standard");
  const [resourceGroup, setResourceGroup] = useState<CapacityResourceGroup>(() => toResourceGroup(initialCategory, initialGate));
  const [selectedGate, setSelectedGate] = useState(initialGate || "FVAC");
  const [selectedShift, setSelectedShift] = useState<OverrideTarget>("day");
  const [editingShiftMin, setEditingShiftMin] = useState(false);
  const [resetOpen, setResetOpen] = useState(false);

  // Special days & Daily MC paint state
  const [gateScope, setGateScope] = useState<GateScope>("gate");
  const [overrideTarget, setOverrideTarget] = useState<OverrideTarget>("day");
  const [specialAction, setSpecialAction] = useState<SpecialAction>("mc");
  const [customMcValue, setCustomMcValue] = useState<number>(1);
  const [customMcWithOt, setCustomMcWithOt] = useState<boolean>(false);
  const [monthOffset, setMonthOffset] = useState(0);
  const [summaryMode, setSummaryMode] = useState<"standard" | "overrides">("standard");
  const [gateMenuOpen, setGateMenuOpen] = useState(false);
  const gateMenuRef = useRef<HTMLDivElement>(null);
  const paintModeRef = useRef<"set" | "clear" | null>(null);
  // The factory calendar (tbl_date) of the month shown; null while loading or when it failed.
  const [factoryCalendar, setFactoryCalendar] = useState<FactoryCalendar | null>(null);
  const [calendarFailed, setCalendarFailed] = useState(false);
  // Machines per gate (machines_classify). Empty while loading or when it failed: gates then show only MC.
  const [machines, setMachines] = useState<CapacityMachine[]>([]);

  // Config & save state
  const [configsByGroup, setConfigsByGroup] = useState<ConfigsByGroup | null>(null);
  const [originalByGroup, setOriginalByGroup] = useState<Record<CapacityResourceGroup, GateShiftConfig[]> | null>(null);
  const [revision, setRevision] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [isDirty, setIsDirty] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [conflict, setConflict] = useState(false);

  useEffect(() => {
    const stop = () => {
      paintModeRef.current = null;
    };
    window.addEventListener("mouseup", stop);
    return () => window.removeEventListener("mouseup", stop);
  }, []);

  useEffect(() => {
    if (!gateMenuOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      if (gateMenuRef.current && !gateMenuRef.current.contains(e.target as Node)) {
        setGateMenuOpen(false);
      }
    };
    document.addEventListener("mousedown", onPointerDown);
    return () => document.removeEventListener("mousedown", onPointerDown);
  }, [gateMenuOpen]);

  useEffect(() => {
    if (!isOpen || !isDirty || !configsByGroup || !originalByGroup) {
      onEditingChange?.([]);
      return;
    }
    const scopes: EditingScope[] = [];
    const seen = new Set<string>();
    for (const opt of RESOURCE_GROUP_OPTIONS) {
      for (const gate of originalByGroup[opt.id]) {
        if (gate.group !== opt.gateGroup) continue;
        if (JSON.stringify(gate) !== JSON.stringify(configsByGroup[opt.id][gate.gate]) && !seen.has(gate.gate)) {
          seen.add(gate.gate);
          scopes.push({ kind: "capacity", gate: gate.gate, date: null });
        }
      }
    }
    onEditingChange?.(scopes);
  }, [isOpen, isDirty, configsByGroup, originalByGroup, onEditingChange]);
  useEffect(() => () => onEditingChange?.([]), [onEditingChange]);

  const loadAllConfigs = useCallback(async (signal?: AbortSignal) => {
    setLoadError(null);
    try {
      const all = await fetchCapacity(signal, "ALL");
      if (signal?.aborted) return;
      const orig = splitByLine(all.gates);
      const mapByGroup: ConfigsByGroup = {
        EFPC_GEN: Object.fromEntries(orig.EFPC_GEN.map((g) => [g.gate, g])),
        EFPC_AUTO: Object.fromEntries(orig.EFPC_AUTO.map((g) => [g.gate, g])),
        EFPC_NON: Object.fromEntries(orig.EFPC_NON.map((g) => [g.gate, g])),
        SMT: Object.fromEntries(orig.SMT.map((g) => [g.gate, g])),
      };
      setOriginalByGroup(orig);
      setRevision(all.revision);
      setConflict(false);
      setConfigsByGroup(mapByGroup);
      setIsDirty(false);
    } catch (error) {
      if (signal?.aborted) return;
      setLoadError(toApiFailure(error).message);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void loadAllConfigs(controller.signal);
    return () => controller.abort();
  }, [loadAllConfigs]);

  useEffect(() => {
    if (!isOpen) return;
    const nextGroup = toResourceGroup(initialCategory, initialGate);
    setResourceGroup(nextGroup);
    const controller = new AbortController();
    setOriginalByGroup((stored) => {
      if (stored) {
        setConfigsByGroup({
          EFPC_GEN: Object.fromEntries(stored.EFPC_GEN.map((g) => [g.gate, g])),
          EFPC_AUTO: Object.fromEntries(stored.EFPC_AUTO.map((g) => [g.gate, g])),
          EFPC_NON: Object.fromEntries(stored.EFPC_NON.map((g) => [g.gate, g])),
          SMT: Object.fromEntries(stored.SMT.map((g) => [g.gate, g])),
        });
      }
      return stored;
    });
    setIsDirty(false);
    setConflict(false);
    setEditingShiftMin(false);
    setResetOpen(false);
    if (initialGate) setSelectedGate(initialGate);
    if (initialTab) setActiveTab(initialTab);
    if (initialDate) {
      const targetMonth = dayjs(initialDate).startOf("month");
      const currentMonth = dayjs().startOf("month");
      setMonthOffset(targetMonth.diff(currentMonth, "month"));
    } else {
      setMonthOffset(0);
    }
    void loadAllConfigs(controller.signal);
    return () => controller.abort();
  }, [isOpen, initialGate, initialCategory, initialTab, initialDate, loadAllConfigs]);

  useEffect(() => {
    if (!isOpen) return;
    const controller = new AbortController();
    fetchCapacityMachines(controller.signal)
      .then((list) => setMachines(list))
      .catch(() => {
        if (!controller.signal.aborted) setMachines([]);
      });
    return () => controller.abort();
  }, [isOpen]);

  // Load the factory calendar of the month shown, so holidays match what the board uses.
  useEffect(() => {
    if (!isOpen || activeTab !== "special") return;
    const controller = new AbortController();
    const { start, end } = monthRange(dayjs().startOf("month").add(monthOffset, "month").format("YYYY-MM-DD"));
    setFactoryCalendar(null);
    setCalendarFailed(false);
    fetchFactoryCalendar(start, end, controller.signal)
      .then((calendar) => setFactoryCalendar(calendar))
      .catch(() => {
        if (!controller.signal.aborted) setCalendarFailed(true);
      });
    return () => controller.abort();
  }, [isOpen, activeTab, monthOffset]);

  if (!isOpen) return null;

  if (!configsByGroup) {
    return (
      <div className="planning-summary-gate fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 p-4">
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Capacity Configuration"
          className="bg-white rounded-2xl shadow-2xl border border-slate-200 w-full max-w-[440px] p-6 text-slate-800 flex flex-col gap-4"
        >
          <div className="text-sm font-bold">Capacity Configuration</div>
          <div className={`text-sm ${loadError ? "text-rose-700" : "text-slate-500"}`} role={loadError ? "alert" : "status"}>
            {loadError ?? "Loading capacity settings..."}
          </div>
          <div className="flex justify-end gap-2">
            {loadError && (
              <button
                type="button"
                onClick={() => void loadAllConfigs()}
                className="btn btn-sm h-8 px-4 bg-[#4f46e5] text-white border-0 text-xs font-semibold rounded-lg"
              >
                Try again
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              className="btn btn-sm h-8 px-4 bg-white border border-slate-200 hover:bg-slate-50 text-slate-700 text-xs font-semibold rounded-lg"
            >
              Close
            </button>
          </div>
        </div>
      </div>
    );
  }

  const allEntries: GateEntry[] = RESOURCE_GROUP_OPTIONS.flatMap((opt) =>
    Object.values(configsByGroup[opt.id])
      .filter((g) => g.group === opt.gateGroup)
      .map((g) => ({ resourceGroup: opt.id, gate: g.gate }))
  );

  const activeGroupConfigs = configsByGroup[resourceGroup];
  const activeGateGroup: "FPC" | "SMT" = resourceGroup === "SMT" ? "SMT" : "FPC";
  const activeGroupGateNames = Object.keys(activeGroupConfigs).filter((g) => activeGroupConfigs[g].group === activeGateGroup);
  const gateCfg =
    (activeGroupConfigs[selectedGate]?.group === activeGateGroup ? activeGroupConfigs[selectedGate] : null) ||
    activeGroupConfigs[activeGroupGateNames[0]] ||
    Object.values(activeGroupConfigs)[0];
  const activeGate = gateCfg.gate;
  const cfgCode: Shift = selectedShift === "night" ? "night" : "day";
  const cfg = gateCfg.shifts[cfgCode];
  const dayNightDiffer =
    gateCfg.shifts.day.enabled !== gateCfg.shifts.night.enabled ||
    gateCfg.shifts.day.mcLines !== gateCfg.shifts.night.mcLines ||
    !sameMcTypes(gateCfg.shifts.day.mcTypes, gateCfg.shifts.night.mcTypes) ||
    !sameMcNos(gateCfg.shifts.day.mcNos, gateCfg.shifts.night.mcNos) ||
    gateCfg.shifts.day.manpower !== gateCfg.shifts.night.manpower ||
    gateCfg.shifts.day.minPerShift !== gateCfg.shifts.night.minPerShift ||
    gateCfg.shifts.day.otEnabled !== gateCfg.shifts.night.otEnabled ||
    gateCfg.shifts.day.otMinutes !== gateCfg.shifts.night.otMinutes ||
    gateCfg.shifts.day.break1 !== gateCfg.shifts.night.break1 ||
    gateCfg.shifts.day.break1Min !== gateCfg.shifts.night.break1Min ||
    gateCfg.shifts.day.break2 !== gateCfg.shifts.night.break2 ||
    gateCfg.shifts.day.break2Min !== gateCfg.shifts.night.break2Min ||
    gateCfg.shifts.day.lunch !== gateCfg.shifts.night.lunch ||
    gateCfg.shifts.day.lunchMin !== gateCfg.shifts.night.lunchMin;
  const shiftCapMin = shiftCapacityMin(cfg, cfgCode, activeGate, cfg.otEnabled);
  const activeCapMin = calcGateDayMin(gateCfg);
  const activeMcTypes = mcTypesOf(activeGate);
  const usesManpower = MANPOWER_GATES.has(activeGate);
  const manpowerOnly = MANPOWER_ONLY_GATES.has(activeGate);
  const mcText = (shift: ShiftConfig) => {
    if (manpowerOnly) return `${shift.manpower ?? 1} man`;
    const types = mcTypesLabel(activeGate, shift.mcTypes);
    const man = usesManpower && shift.manpower !== null ? ` × ${shift.manpower} man` : "";
    return `${shift.mcLines ?? 1} MC${types ? ` (${types})` : ""}${man}`;
  };

  const activeMachines = machinesOfGate(machines, activeGate);
  const chosenMcNos = cfg.mcNos ?? [];

  const updateCurrentShift = (patch: Partial<ShiftConfig>) => {
    setConfigsByGroup((prev) => {
      if (!prev) return prev;
      const curShifts = prev[resourceGroup][activeGate].shifts;
      // Chosen machines never outnumber MC: lowering MC drops the last ones.
      const apply = (shift: ShiftConfig): ShiftConfig => {
        const next = { ...shift, ...patch };
        return { ...next, mcNos: fitMcNos(next.mcNos, next.mcLines) };
      };
      const nextShifts =
        selectedShift === "both"
          ? {
              day: apply(curShifts.day),
              night: apply(curShifts.night),
            }
          : {
              ...curShifts,
              [selectedShift]: apply(curShifts[selectedShift]),
            };
      return {
        ...prev,
        [resourceGroup]: {
          ...prev[resourceGroup],
          [activeGate]: {
            ...prev[resourceGroup][activeGate],
            shifts: nextShifts,
          },
        },
      };
    });
    setIsDirty(true);
  };

  // ---- Reset to Standard Machines (utils/capacityStandard.ts) ----
  // A reset only changes the draft: Day and Night of the gate go back to their standard, Special Days
  // & Daily MC are kept, and nothing is stored until Save.
  const activeStandard = standardLabel(activeGate);
  const activeChanges = standardChanges(gateCfg);
  const gatesOffStandard = [
    ...new Set(
      allEntries
        .filter(({ resourceGroup: rg, gate: g }) => standardChanges(configsByGroup[rg][g]).length > 0)
        .map(({ gate: g }) => g)
    ),
  ];
  const resetToStandard = (gates: readonly string[]) => {
    const targets = new Set(gates.filter(hasStandard));
    if (targets.size === 0) return;
    setConfigsByGroup((prev) => {
      if (!prev) return prev;
      const next = { ...prev };
      for (const opt of RESOURCE_GROUP_OPTIONS) {
        next[opt.id] = Object.fromEntries(
          Object.entries(prev[opt.id]).map(([g, gateConfig]) => [g, targets.has(g) ? resetGateToStandard(gateConfig) : gateConfig])
        );
      }
      return next;
    });
    setIsDirty(true);
    setResetOpen(false);
    toast.success(
      `${targets.size === 1 ? [...targets][0] : `${targets.size} gates`} reset to Standard — remember to Save`
    );
  };

  // ---- Monthly Calendar paint logic ----
  const currentMonth = dayjs().startOf("month").add(monthOffset, "month");
  const daysInMonth = currentMonth.daysInMonth();
  const firstDayDow = currentMonth.day();
  const leadingEmptySlots = firstDayDow === 0 ? 6 : firstDayDow - 1;

  const targetShifts: Shift[] = overrideTarget === "both" ? ["day", "night"] : [overrideTarget];
  const targetEntries: GateEntry[] =
    gateScope === "gate"
      ? [{ resourceGroup, gate: activeGate }]
      : gateScope === "all"
      ? allEntries
      : allEntries.filter((entry) => entry.resourceGroup === gateScope);
  const isMultiGate = targetEntries.length > 1;
  const scopeLabel =
    gateScope === "gate"
      ? `${activeGate} (${RESOURCE_GROUP_LABEL[resourceGroup]})`
      : gateScope === "all"
      ? `All groups (${targetEntries.length})`
      : `All ${RESOURCE_GROUP_LABEL[gateScope]} (${targetEntries.length})`;

  const overrideCapMin = (otOn: boolean, mcOverride?: number): number | null => {
    const values = targetShifts.map((s) => shiftCapacityMin({ ...gateCfg.shifts[s], enabled: true }, s, activeGate, otOn, mcOverride));
    return values.some((v) => v === null) ? null : values.reduce<number>((sum, v) => sum + (v ?? 0), 0);
  };

  const overrideFor = (date: string): SpecialDay | undefined | "mix" => {
    const values = targetEntries.flatMap(({ resourceGroup: rg, gate: g }) =>
      targetShifts.map((s) => configsByGroup[rg][g].shifts[s].specialDays[date])
    );
    return values.every((v) => v === values[0]) ? values[0] : "mix";
  };

  const mcOverrideFor = (date: string): number | undefined | "mix" => {
    const values = targetEntries.flatMap(({ resourceGroup: rg, gate: g }) =>
      targetShifts.map((s) => configsByGroup[rg][g].shifts[s].specialMc?.[date])
    );
    return values.every((v) => v === values[0]) ? values[0] : "mix";
  };

  const writeOverride = (date: string, mode: "set" | "clear") => {
    setConfigsByGroup((prev) => {
      if (!prev) return prev;
      const next: ConfigsByGroup = {
        EFPC_GEN: { ...prev.EFPC_GEN },
        EFPC_AUTO: { ...prev.EFPC_AUTO },
        EFPC_NON: { ...prev.EFPC_NON },
        SMT: { ...prev.SMT },
      };
      for (const { resourceGroup: rg, gate: g } of targetEntries) {
        const gate = next[rg][g];
        const shifts = { ...gate.shifts };
        for (const s of targetShifts) {
          const special = { ...shifts[s].specialDays };
          const specialMc = { ...(shifts[s].specialMc || {}) };
          if (mode === "clear") {
            delete special[date];
            delete specialMc[date];
          } else if (specialAction === "mc") {
            special[date] = customMcWithOt ? "ot" : "work";
            specialMc[date] = Math.max(0, Math.floor(customMcValue));
          } else if (specialAction !== "clear") {
            special[date] = specialAction;
            if (specialAction === "off") delete specialMc[date];
          }
          shifts[s] = { ...shifts[s], specialDays: special, specialMc };
        }
        next[rg][g] = { ...gate, shifts };
      }
      return next;
    });
    setIsDirty(true);
  };

  const startPaint = (date: string) => {
    const curDay = overrideFor(date);
    const curMc = mcOverrideFor(date);
    const already =
      specialAction === "mc"
        ? curMc === Math.max(0, Math.floor(customMcValue)) && curDay === (customMcWithOt ? "ot" : "work")
        : specialAction !== "clear" && curDay === specialAction && curMc === undefined;
    const mode = specialAction === "clear" || already ? "clear" : "set";
    paintModeRef.current = mode;
    writeOverride(date, mode);
  };

  const continuePaint = (date: string) => {
    if (paintModeRef.current) writeOverride(date, paintModeRef.current);
  };

  const totalOverrideCount = (() => {
    let total = 0;
    for (const { resourceGroup: rg, gate } of allEntries) {
      for (const s of ["day", "night"] as const) {
        const sh = configsByGroup[rg][gate].shifts[s];
        total += new Set([...Object.keys(sh.specialDays || {}), ...Object.keys(sh.specialMc || {})]).size;
      }
    }
    return total;
  })();

  const monthOverrideCount = Array.from({ length: daysInMonth }, (_, i) => {
    const d = currentMonth.date(i + 1).format("YYYY-MM-DD");
    return Boolean(overrideFor(d) || mcOverrideFor(d) !== undefined);
  }).filter(Boolean).length;

  const offTargets = targetEntries.flatMap(({ resourceGroup: rg, gate: g }) =>
    targetShifts
      .filter((s) => !configsByGroup[rg][g].shifts[s].enabled)
      .map((s) =>
        isMultiGate
          ? `${g} (${RESOURCE_GROUP_LABEL[rg]}) ${s === "day" ? "Day" : "Night"}`
          : s === "day"
          ? "Day Shift"
          : "Night Shift"
      )
  );

  const handleSave = async () => {
    if (isSaving || !revision || !originalByGroup) return;
    await requirePlanner(async () => {
      setIsSaving(true);
      try {
        const gates = RESOURCE_GROUP_OPTIONS.flatMap((opt) => Object.values(configsByGroup[opt.id]));
        await saveCapacity(gates, revision, "ALL");
        toast.success("Capacity saved");
        onSaved();
        onClose();
      } catch (error) {
        if (toApiFailure(error).code === "CAPACITY_VERSION_CONFLICT") setConflict(true);
        toast.error(toApiFailure(error).message, { duration: 6000 });
      } finally {
        setIsSaving(false);
      }
    });
  };

  const stdTheme = SHIFT_THEME[selectedShift];
  const dailyTheme = SHIFT_THEME[overrideTarget];

  const segBtn = (active: boolean) =>
    `rounded-md px-2 py-1 text-[11px] font-semibold transition-colors cursor-pointer ${
      active ? `${dailyTheme.solidBg} ${dailyTheme.solidText}` : "text-slate-600 hover:bg-slate-200/70 hover:text-slate-900"
    }`;

  return (
    <div className="planning-summary-gate fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 p-3 sm:p-4 overflow-y-auto">
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Capacity Configuration"
        className="bg-white rounded-2xl shadow-2xl border border-slate-200 w-full max-w-[1040px] min-h-[640px] flex flex-col max-h-[92vh] overflow-hidden text-slate-800"
      >
        {conflict && (
          <div role="alert" className="flex items-center justify-between gap-3 border-b border-amber-300 bg-amber-50 px-5 py-2.5 text-xs text-amber-900">
            <span>มีผู้ใช้บันทึก Capacity ใหม่แล้ว กรุณาโหลดค่าล่าสุดก่อนแก้ไขอีกครั้ง</span>
            <button type="button" disabled={isSaving} className="btn btn-xs shrink-0" onClick={() => void loadAllConfigs()}>
              โหลดค่าล่าสุด
            </button>
          </div>
        )}

        {/* Header */}
        <div className="flex items-center justify-between gap-3 px-5 pt-4 border-b border-slate-200 bg-white">
          <div className="flex min-w-0 flex-col gap-3">
            <div className="flex items-center gap-2.5">
              <div className="w-8 h-8 rounded-lg bg-[#eef2ff] flex items-center justify-center text-[#4f46e5]">
                <Sliders size={15} />
              </div>
              <div className="text-sm font-bold text-slate-900">Capacity Configuration</div>
            </div>
            <div role="tablist" className="flex gap-1">
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === "standard"}
                onClick={() => setActiveTab("standard")}
                className={`-mb-px flex items-center gap-1.5 border-b-2 px-3 pb-2.5 pt-1 text-xs font-semibold transition-colors cursor-pointer ${
                  activeTab === "standard"
                    ? "border-[#4f46e5] text-[#4f46e5]"
                    : "border-transparent text-slate-500 hover:text-slate-800"
                }`}
              >
                <Gauge size={13} />
                Standard Capacity
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === "special"}
                onClick={() => setActiveTab("special")}
                className={`-mb-px flex items-center gap-1.5 border-b-2 px-3 pb-2.5 pt-1 text-xs font-semibold transition-colors cursor-pointer ${
                  activeTab === "special"
                    ? "border-[#4f46e5] text-[#4f46e5]"
                    : "border-transparent text-slate-500 hover:text-slate-800"
                }`}
              >
                <CalendarDays size={13} />
                Special Days & Daily MC
                {totalOverrideCount > 0 && (
                  <span className="ml-0.5 rounded-full bg-[#eef2ff] px-1.5 py-0.5 text-[10px] font-bold text-[#4f46e5] tabular-nums">
                    {totalOverrideCount}
                  </span>
                )}
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === "table"}
                onClick={() => setActiveTab("table")}
                className={`-mb-px flex items-center gap-1.5 border-b-2 px-3 pb-2.5 pt-1 text-xs font-semibold transition-colors cursor-pointer ${
                  activeTab === "table"
                    ? "border-[#4f46e5] text-[#4f46e5]"
                    : "border-transparent text-slate-500 hover:text-slate-800"
                }`}
              >
                <Table2 size={13} />
                All Gates
              </button>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="self-start inline-flex h-8 w-8 items-center justify-center rounded-lg text-slate-400 hover:bg-slate-100 hover:text-slate-700 cursor-pointer"
          >
            <X size={16} />
          </button>
        </div>

        {/* =========================================================
            TAB 1: STANDARD CAPACITY — Clean gate sidebar + uncluttered flat form
           ========================================================= */}
        {activeTab === "standard" && (
          <div className="flex flex-1 min-h-0 overflow-hidden bg-slate-50/70 tabular-nums" style={stdTheme.cssVars}>
            {/* Left Gate Sidebar */}
            <aside className="w-[206px] shrink-0 overflow-y-auto border-r border-slate-200 bg-white p-3.5 space-y-3.5">
              {RESOURCE_GROUP_OPTIONS.map((opt) => {
                const groupMap = configsByGroup[opt.id];
                const gatesInGroup = Object.keys(groupMap).filter((g) => groupMap[g].group === opt.gateGroup);
                return (
                  <div key={opt.id}>
                    <div className="px-2.5 mb-1 text-[10px] font-bold uppercase tracking-wider text-slate-400">
                      {opt.label}
                    </div>
                    <div className="space-y-0.5">
                      {gatesInGroup.map((g) => {
                        const isActive = resourceGroup === opt.id && activeGate === g;
                        return (
                          <button
                            key={`${opt.id}-${g}`}
                            type="button"
                            onClick={() => {
                              setResourceGroup(opt.id);
                              setSelectedGate(g);
                            }}
                            className={`w-full flex items-center justify-between px-2.5 py-2 rounded-lg text-xs transition-colors cursor-pointer ${
                              isActive
                                ? `${stdTheme.solidBg} ${stdTheme.solidText} font-bold shadow-xs`
                                : "text-slate-700 font-medium hover:bg-slate-100"
                            }`}
                          >
                            <span>{g}</span>
                            <span className={`text-[11px] ${isActive ? `${stdTheme.subText} font-semibold` : "text-slate-400"}`}>
                              {shortCap(calcGateDayMin(groupMap[g]))}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </aside>

            {/* Right Gate Form */}
            <div className="flex-1 overflow-y-auto p-6 space-y-6">
              {/* Top Bar: Gate title + Shift Switch + Capacity Summary */}
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-2.5">
                  <h2 className="text-xl font-bold text-slate-900">{activeGate}</h2>
                  <span className="rounded-md bg-slate-200/70 px-2.5 py-0.5 text-xs font-semibold text-slate-600">
                    {RESOURCE_GROUP_LABEL[resourceGroup]}
                  </span>
                  <div role="group" aria-label="Shift selection" className="inline-flex items-center gap-0.5 rounded-lg border border-slate-200 bg-white p-0.5">
                    {(
                      [
                        { id: "day" as OverrideTarget, label: "Day", Icon: Sun, activeCls: "bg-[#facc15] text-[#422006]" },
                        { id: "night" as OverrideTarget, label: "Night", Icon: Moon, activeCls: "bg-[#4f46e5] text-white" },
                        { id: "both" as OverrideTarget, label: "Both", Icon: null, activeCls: "bg-[#2563eb] text-white" },
                      ] as const
                    ).map(({ id, label, Icon, activeCls }) => (
                      <button
                        key={id}
                        type="button"
                        aria-pressed={selectedShift === id}
                        onClick={() => setSelectedShift(id)}
                        className={`inline-flex items-center gap-1.5 rounded-md px-3.5 py-1.5 text-xs font-semibold transition-colors cursor-pointer ${
                          selectedShift === id
                            ? activeCls
                            : "text-slate-600 hover:text-slate-900"
                        }`}
                      >
                        {Icon && <Icon size={13} />}
                        {label}
                      </button>
                    ))}
                  </div>
                </div>

                {/* Clean summary numbers */}
                <div className="flex items-center gap-5 text-right">
                  {selectedShift !== "both" && (
                    <>
                      <div>
                        <div className="text-[10.5px] font-semibold uppercase tracking-wide text-slate-400">
                          {selectedShift === "day" ? "Day shift" : "Night shift"}
                        </div>
                        <div className="text-base font-bold text-slate-800">
                          {cfg.enabled ? formatMinutes(shiftCapMin) : "Off"}
                        </div>
                      </div>
                      <div className="h-8 w-px bg-slate-200" />
                    </>
                  )}
                  <div>
                    <div className="text-[10.5px] font-semibold uppercase tracking-wide text-slate-400">Gate / day</div>
                    <div className={`text-base font-bold ${stdTheme.accentText}`}>{formatMinutes(activeCapMin)}</div>
                  </div>
                </div>
              </div>

              {/* Unified Clean Settings Card (no nested box-in-box clutter) */}
              {/* No overflow-hidden: the machine dropdown opens over the rows below. */}
              <div className="rounded-xl border border-slate-200 bg-white divide-y divide-slate-100">
                {selectedShift === "both" && dayNightDiffer && (
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-t-xl bg-slate-50/90 px-5 py-2.5 text-[11px]">
                    <div className="flex flex-wrap items-center gap-2 text-slate-600">
                      <span className={`h-1.5 w-1.5 rounded-full ${stdTheme.accentDot}`} />
                      <span className="font-semibold text-slate-700">
                        Day: {gateCfg.shifts.day.enabled ? `${mcText(gateCfg.shifts.day)}${gateCfg.shifts.day.otEnabled ? " + OT" : ""}` : "Off"}
                      </span>
                      <span className="text-slate-300">·</span>
                      <span className="font-semibold text-slate-700">
                        Night: {gateCfg.shifts.night.enabled ? `${mcText(gateCfg.shifts.night)}${gateCfg.shifts.night.otEnabled ? " + OT" : ""}` : "Off"}
                      </span>
                      <span className="text-slate-400">— edits below apply to both</span>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        const d = gateCfg.shifts.day;
                        updateCurrentShift({
                          enabled: d.enabled,
                          mcLines: d.mcLines,
                          mcTypes: d.mcTypes ?? null,
                          mcNos: d.mcNos ?? null,
                          manpower: d.manpower,
                          minPerShift: d.minPerShift,
                          otEnabled: d.otEnabled,
                          otMinutes: d.otMinutes,
                          break1: d.break1,
                          break1Min: d.break1Min,
                          break2: d.break2,
                          break2Min: d.break2Min,
                          lunch: d.lunch,
                          lunchMin: d.lunchMin,
                        });
                      }}
                      className={`font-semibold ${stdTheme.accentText} hover:underline cursor-pointer whitespace-nowrap`}
                    >
                      Match Night to Day
                    </button>
                  </div>
                )}
                {/* Row 1: Machines & Manpower */}
                <div className="p-5 space-y-4">
                  <div className="flex items-center justify-between">
                    <div className="text-[13px] font-bold text-slate-900">Machines & Manpower</div>
                    <label className="inline-flex items-center gap-2 text-xs font-semibold text-slate-600 cursor-pointer">
                      <input
                        type="checkbox"
                        aria-label="Enable selected shift"
                        checked={cfg.enabled}
                        onChange={(e) => updateCurrentShift({ enabled: e.target.checked })}
                        className="toggle toggle-sm toggle-primary"
                      />
                      {cfg.enabled ? "Active" : "Off"}
                    </label>
                  </div>

                  {/* With machines, MC · Manpower · Machines share one line (Machines takes two columns);
                      AT-FVAC's Q/P fields fill the first line, so its Machines take the whole next one. */}
                  <div
                    className={`grid grid-cols-1 gap-4 ${activeMachines.length > 0 ? "sm:grid-cols-4" : "sm:grid-cols-2"} ${
                      cfg.enabled ? "" : "opacity-45 pointer-events-none"
                    }`}
                  >
                    {/* A gate with machine types (AT-FVAC: Q, P) takes a count per type; MC is their sum. */}
                    {activeMcTypes?.map((type) => (
                      <CleanField
                        key={type.key}
                        label={type.label}
                        value={cfg.mcTypes?.[type.key] ?? null}
                        placeholder="0"
                        focusBorder={stdTheme.focusBorder}
                        onChange={(v) => updateCurrentShift(withMcType(activeGate, cfg.mcTypes, type.key, optionalInt(v)))}
                        suffix="MC"
                      />
                    ))}
                    <CleanField
                      label="MC (lines)"
                      value={cfg.mcLines}
                      placeholder="1"
                      focusBorder={stdTheme.focusBorder}
                      readOnly={Boolean(activeMcTypes)}
                      onChange={(v) => updateCurrentShift({ mcLines: optionalInt(v) })}
                      suffix="MC"
                    />
                    <CleanField
                      label="Manpower"
                      hint={manpowerOnly ? "capacity (MC ref only)" : usesManpower ? "× MC in capacity" : "ref only"}
                      value={cfg.manpower}
                      placeholder="-"
                      focusBorder={stdTheme.focusBorder}
                      onChange={(v) => updateCurrentShift({ manpower: optionalInt(v) })}
                      suffix="ppl"
                    />

                    {/* Machines of this gate in machines_classify, at most one per MC. A gate without any
                        shows only its MC count. For information only: capacity still counts MC. */}
                    {activeMachines.length > 0 && (
                      <div className={`space-y-1.5 ${activeMcTypes ? "sm:col-span-4" : "sm:col-span-2"}`}>
                        <div className="flex items-baseline justify-between text-[11.5px]">
                          <span className="font-semibold text-slate-600">Machines</span>
                          <span className="text-[10.5px] text-slate-400">
                            {mcSlotCount(cfg.mcLines) === 0
                              ? "enter MC first"
                              : `${chosenMcNos.length} / ${mcSlotCount(cfg.mcLines)} · ref only`}
                          </span>
                        </div>
                        <MachinePicker
                          machines={activeMachines}
                          value={chosenMcNos}
                          limit={mcSlotCount(cfg.mcLines)}
                          focusBorder={stdTheme.focusBorder}
                          checkedClass={`${stdTheme.solidBg} ${stdTheme.solidText} border-transparent`}
                          onToggle={(mcNo) => updateCurrentShift({ mcNos: toggleMcNo(cfg.mcNos, mcNo, cfg.mcLines) })}
                          onClear={() => updateCurrentShift({ mcNos: null })}
                        />
                      </div>
                    )}
                  </div>
                </div>

                {/* Row 2: Overtime */}
                <div className={`p-5 flex flex-wrap items-center justify-between gap-4 ${cfg.enabled ? "" : "opacity-45 pointer-events-none"}`}>
                  <div>
                    <div className="text-[13px] font-bold text-slate-900">Default Overtime (OT)</div>
                    <div className="text-[11px] text-slate-400 mt-0.5">
                      Applies every day · for single dates, use{" "}
                      <button
                        type="button"
                        onClick={() => setActiveTab("special")}
                        className={`font-semibold ${stdTheme.accentText} hover:underline cursor-pointer`}
                      >
                        Special Days & Daily MC
                      </button>
                    </div>
                  </div>
                  <div className="flex items-center gap-3">
                    <label className="inline-flex items-center gap-2 text-xs font-semibold text-slate-600 cursor-pointer">
                      <input
                        type="checkbox"
                        aria-label="Enable Daily OT"
                        checked={cfg.otEnabled}
                        onChange={(e) => updateCurrentShift({ otEnabled: e.target.checked })}
                        className="toggle toggle-sm toggle-primary"
                      />
                      {cfg.otEnabled ? "Open" : "Closed"}
                    </label>
                    <div className={`flex items-center rounded-lg border border-slate-200 bg-white px-3 py-2 ${stdTheme.focusBorder} ${cfg.otEnabled ? "" : "opacity-50"}`}>
                      <input
                        type="number"
                        min={0}
                        max={1440}
                        aria-label="OT minutes"
                        value={cfg.otMinutes}
                        onChange={(e) => {
                          const n = nonNegMin(e.target.value);
                          if (n !== null) updateCurrentShift({ otMinutes: n });
                        }}
                        className="w-14 bg-transparent text-right text-sm font-bold text-slate-800 outline-none"
                      />
                      <span className="ml-1.5 text-[11px] text-slate-400">min</span>
                    </div>
                  </div>
                </div>

                {/* Row 3: Breaks & Shift Time */}
                <div className={`p-5 space-y-3.5 ${cfg.enabled ? "" : "opacity-45 pointer-events-none"}`}>
                  {(() => {
                    const breaksOf = (s: ShiftConfig) =>
                      (s.break1 ? s.break1Min : 0) + (s.break2 ? s.break2Min : 0) + (s.lunch ? s.lunchMin : 0);
                    const totalBreaks = breaksOf(cfg);
                    const fixedMin = SHIFT_FIXED_MIN[cfgCode];
                    const netPerMc = Math.max(0, cfg.minPerShift - totalBreaks - fixedMin);
                    // "Both" edits show the Day values; show Night's own figure only when it differs.
                    const night = gateCfg.shifts.night;
                    const nightNet = Math.max(0, night.minPerShift - breaksOf(night) - SHIFT_FIXED_MIN.night);
                    const nightNetPerMc =
                      selectedShift === "both" && night.enabled && nightNet !== netPerMc ? nightNet : null;
                    return (
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="text-[13px] font-bold text-slate-900">Breaks</div>
                        {editingShiftMin ? (
                          <div className="inline-flex items-center gap-2 text-xs">
                            <span className="text-slate-500">Shift time:</span>
                            <div className={`inline-flex items-center rounded-lg border border-slate-200 bg-white px-2 py-0.5 ${stdTheme.focusBorder}`}>
                              <input
                                type="number"
                                min={0}
                                max={1440}
                                aria-label="Minutes per shift"
                                value={cfg.minPerShift}
                                onChange={(e) => {
                                  const n = nonNegMin(e.target.value);
                                  if (n !== null) updateCurrentShift({ minPerShift: n });
                                }}
                                className="w-12 bg-transparent text-right text-xs font-bold text-slate-900 outline-none"
                              />
                              <span className="ml-1 text-[10.5px] text-slate-400">min</span>
                            </div>
                            <button
                              type="button"
                              onClick={() => setEditingShiftMin(false)}
                              className={`text-[11px] font-semibold ${stdTheme.accentText} hover:underline cursor-pointer`}
                            >
                              Done
                            </button>
                          </div>
                        ) : (
                          <div className="inline-flex items-center gap-2 text-[11.5px] text-slate-500">
                            <span>
                              Shift <strong className="font-semibold text-slate-700">{cfg.minPerShift}m</strong> − {totalBreaks}m
                              {fixedMin > 0 && (
                                <span title="A fixed deduction on every shift, on top of its breaks">
                                  {" "}− {fixedMin}m fixed
                                </span>
                              )}{" "}
                              ={" "}
                              <strong className="font-semibold text-slate-800">{netPerMc} min/shift</strong>
                              {nightNetPerMc !== null && (
                                <>
                                  {" "}· Night <strong className="font-semibold text-slate-800">{nightNetPerMc}</strong>
                                </>
                              )}
                            </span>
                            <button
                              type="button"
                              onClick={() => setEditingShiftMin(true)}
                              className={`text-[11px] font-semibold ${stdTheme.accentText} hover:underline cursor-pointer`}
                            >
                              Edit
                            </button>
                          </div>
                        )}
                      </div>
                    );
                  })()}
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <BreakField
                      label="Break 1"
                      checked={cfg.break1}
                      focusBorder={stdTheme.focusBorder}
                      onToggle={(c) => updateCurrentShift({ break1: c })}
                      value={cfg.break1Min}
                      onChange={(v) => updateCurrentShift({ break1Min: v })}
                    />
                    <BreakField
                      label="Break 2"
                      checked={cfg.break2}
                      focusBorder={stdTheme.focusBorder}
                      onToggle={(c) => updateCurrentShift({ break2: c })}
                      value={cfg.break2Min}
                      onChange={(v) => updateCurrentShift({ break2Min: v })}
                    />
                    <BreakField
                      label="Lunch"
                      checked={cfg.lunch}
                      focusBorder={stdTheme.focusBorder}
                      onToggle={(c) => updateCurrentShift({ lunch: c })}
                      value={cfg.lunchMin}
                      onChange={(v) => updateCurrentShift({ lunchMin: v })}
                    />
                  </div>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* =========================================================
            TAB 2: SPECIAL DAYS & DAILY MC — Airy left controls + custom dropdown + clean monthly calendar
           ========================================================= */}
        {activeTab === "special" && (
          <div className="flex-1 min-h-0 flex flex-col md:flex-row overflow-hidden bg-white tabular-nums" style={dailyTheme.cssVars}>
            {/* Left Controls */}
            <aside className="w-full md:w-[290px] shrink-0 overflow-y-auto border-b md:border-b-0 md:border-r border-slate-200 bg-slate-50/50 p-5 space-y-5">
              {/* Gate scope + custom dropdown */}
              <div className="space-y-2">
                <div className="text-[10.5px] font-bold uppercase tracking-wider text-slate-400">Gate</div>
                <div role="group" aria-label="Override target gates" className="flex items-center gap-0.5 rounded-lg border border-slate-200/80 bg-white p-0.5">
                  {(
                    [
                      { id: "gate", label: "One" },
                      { id: "EFPC_GEN", label: "GEN" },
                      { id: "EFPC_AUTO", label: "AUTO" },
                      { id: "EFPC_NON", label: "NON" },
                      { id: "SMT", label: "SMT" },
                      { id: "all", label: "All" },
                    ] as const
                  ).map((t) => (
                    <button
                      key={t.id}
                      type="button"
                      aria-pressed={gateScope === t.id}
                      onClick={() => setGateScope(t.id)}
                      className={`${segBtn(gateScope === t.id)} flex-1 whitespace-nowrap`}
                    >
                      {t.label}
                    </button>
                  ))}
                </div>

                {gateScope === "gate" ? (
                  <div className="relative" ref={gateMenuRef}>
                    <button
                      type="button"
                      aria-haspopup="listbox"
                      aria-expanded={gateMenuOpen}
                      onClick={() => setGateMenuOpen((v) => !v)}
                      className="w-full flex items-center justify-between gap-2 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-800 hover:border-slate-300 transition-colors cursor-pointer"
                    >
                      <span className="flex items-center gap-2 truncate">
                        <span className="font-bold text-slate-900">{activeGate}</span>
                        <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-semibold text-slate-500">
                          {RESOURCE_GROUP_LABEL[resourceGroup]}
                        </span>
                      </span>
                      <ChevronDown size={14} className={`text-slate-400 transition-transform ${gateMenuOpen ? "rotate-180" : ""}`} />
                    </button>

                    {gateMenuOpen && (
                      <div
                        role="listbox"
                        className="absolute left-0 right-0 top-full mt-1.5 max-h-64 overflow-y-auto rounded-xl border border-slate-200 bg-white p-1.5 shadow-lg z-50 space-y-2"
                      >
                        {RESOURCE_GROUP_OPTIONS.map((opt) => {
                          const gatesInGroup = Object.keys(configsByGroup[opt.id]).filter(
                            (g) => configsByGroup[opt.id][g].group === opt.gateGroup
                          );
                          if (gatesInGroup.length === 0) return null;
                          return (
                            <div key={opt.id}>
                              <div className="px-2.5 py-1 text-[10px] font-bold uppercase tracking-wider text-slate-400">
                                {opt.label}
                              </div>
                              <div className="space-y-0.5">
                                {gatesInGroup.map((g) => {
                                  const selected = resourceGroup === opt.id && activeGate === g;
                                  return (
                                    <button
                                      key={`${opt.id}|${g}`}
                                      type="button"
                                      role="option"
                                      aria-selected={selected}
                                      onClick={() => {
                                        setResourceGroup(opt.id);
                                        setSelectedGate(g);
                                        const nextBase =
                                          configsByGroup[opt.id][g]?.shifts[overrideTarget === "night" ? "night" : "day"]?.mcLines ?? 1;
                                        setCustomMcValue(nextBase);
                                        setGateMenuOpen(false);
                                      }}
                                      className={`w-full flex items-center justify-between rounded-lg px-2.5 py-1.5 text-xs transition-colors cursor-pointer ${
                                        selected
                                          ? `${dailyTheme.solidBg} ${dailyTheme.solidText} font-bold`
                                          : "text-slate-700 font-medium hover:bg-slate-100"
                                      }`}
                                    >
                                      <span>{g}</span>
                                      {selected && <Check size={13} />}
                                    </button>
                                  );
                                })}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                ) : (
                  <div className="px-1 text-[11px] leading-relaxed text-slate-500">
                    {targetEntries.map((e) => e.gate).join(", ")}
                  </div>
                )}
              </div>

              {/* Target Shift */}
              <div className="space-y-2">
                <div className="text-[10.5px] font-bold uppercase tracking-wider text-slate-400">Shift</div>
                <div role="group" aria-label="Override target shift" className="grid grid-cols-3 gap-0.5 rounded-lg border border-slate-200/80 bg-white p-0.5">
                  {(
                    [
                      { id: "day" as OverrideTarget, label: "Day", Icon: Sun, activeCls: "bg-[#facc15] text-[#422006]" },
                      { id: "night" as OverrideTarget, label: "Night", Icon: Moon, activeCls: "bg-[#4f46e5] text-white" },
                      { id: "both" as OverrideTarget, label: "Both", Icon: null, activeCls: "bg-[#2563eb] text-white" },
                    ] as const
                  ).map((t) => (
                    <button
                      key={t.id}
                      type="button"
                      aria-pressed={overrideTarget === t.id}
                      onClick={() => setOverrideTarget(t.id)}
                      className={`inline-flex items-center justify-center gap-1 rounded-md px-2 py-1.5 text-[11px] font-semibold transition-colors cursor-pointer ${
                        overrideTarget === t.id
                          ? t.activeCls
                          : "text-slate-600 hover:bg-slate-100 hover:text-slate-900"
                      }`}
                    >
                      {t.Icon && <t.Icon size={11} />}
                      {t.label}
                    </button>
                  ))}
                </div>
                {offTargets.length > 0 && specialAction !== "off" && specialAction !== "clear" && (
                  <div className="text-[11px] leading-snug text-amber-700">
                    {offTargets.join(", ")} {offTargets.length === 1 ? "is" : "are"} off by default — opens on selected dates only.
                  </div>
                )}
              </div>

              {/* Clean Airy Action List */}
              <div className="space-y-2">
                <div className="text-[10.5px] font-bold uppercase tracking-wider text-slate-400">Action</div>
                <div className="space-y-1.5">
                  {/* Custom MC row */}
                  <div
                    onClick={() => {
                      if (specialAction !== "mc") {
                        const base = gateCfg.shifts[overrideTarget === "night" ? "night" : "day"].mcLines ?? 1;
                        setCustomMcValue(base);
                        setSpecialAction("mc");
                      }
                    }}
                    className={`rounded-xl border transition-all cursor-pointer ${
                      specialAction === "mc"
                        ? "border-[#4f46e5] bg-white shadow-xs"
                        : "border-slate-200/80 bg-white/70 hover:bg-white hover:border-slate-300"
                    }`}
                  >
                    <div className="flex items-center justify-between px-3 py-2.5">
                      <span className="inline-flex items-center gap-2 text-xs font-semibold text-slate-800">
                        <span className="h-2 w-2 rounded-full bg-[#4f46e5]" />
                        Custom MC
                      </span>
                      <span className="text-[11px] font-medium text-slate-400">
                        {isMultiGate
                          ? `${targetEntries.length} gates`
                          : formatMinutes(overrideCapMin(customMcWithOt, customMcValue))}
                      </span>
                    </div>
                    {specialAction === "mc" && (
                      <div
                        className="flex items-center justify-between gap-2 border-t border-slate-100 px-3 py-2 bg-slate-50/70 rounded-b-xl"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <div className="flex items-center rounded-lg border border-slate-200 bg-white px-2 py-1 focus-within:border-[#4f46e5]">
                          <input
                            type="number"
                            min={0}
                            aria-label="Custom MC count"
                            value={customMcValue}
                            onChange={(e) => {
                              const n = Number(e.target.value);
                              if (Number.isFinite(n)) setCustomMcValue(Math.max(0, Math.floor(n)));
                            }}
                            className="w-12 bg-transparent text-right text-xs font-bold text-slate-900 outline-none"
                          />
                          <span className="ml-1 text-[10.5px] font-medium text-slate-400">MC</span>
                        </div>
                        <label className="inline-flex items-center gap-1.5 text-[11px] font-medium text-slate-600 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={customMcWithOt}
                            onChange={(e) => setCustomMcWithOt(e.target.checked)}
                            className="toggle toggle-xs toggle-primary"
                          />
                          With OT
                        </label>
                      </div>
                    )}
                  </div>

                  {/* Quick actions */}
                  {(
                    [
                      { id: "ot", label: "Open OT", dot: "bg-amber-400", sub: isMultiGate ? `${targetEntries.length} gates` : formatMinutes(overrideCapMin(true)) },
                      { id: "work", label: "Normal", dot: "bg-emerald-500", sub: isMultiGate ? `${targetEntries.length} gates` : formatMinutes(overrideCapMin(false)) },
                      { id: "off", label: "Day Off", dot: "bg-slate-400", sub: "0 min" },
                      { id: "clear", label: "Clear", dot: "", sub: "Reset to base" },
                    ] as const
                  ).map((item) => {
                    const active = specialAction === item.id;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        aria-pressed={active}
                        onClick={() => setSpecialAction(item.id)}
                        className={`w-full flex items-center justify-between rounded-xl border px-3 py-2.5 text-left transition-all cursor-pointer ${
                          active
                            ? "border-[#4f46e5] bg-white shadow-xs"
                            : "border-slate-200/80 bg-white/70 hover:bg-white hover:border-slate-300"
                        }`}
                      >
                        <span className="inline-flex items-center gap-2 text-xs font-semibold text-slate-800">
                          {item.dot ? (
                            <span className={`h-2 w-2 rounded-full ${item.dot}`} />
                          ) : (
                            <RotateCcw size={11} className="text-slate-400" />
                          )}
                          {item.label}
                        </span>
                        <span className="text-[11px] font-medium text-slate-400">{item.sub}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
            </aside>

            {/* Right Airy Monthly Calendar */}
            <div className="flex-1 min-h-0 overflow-y-auto p-6 flex flex-col bg-white">
              <div className="mb-5 flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2.5">
                  <span className="text-base font-bold text-slate-900">{scopeLabel}</span>
                  <span className="text-xs text-slate-400">· Click or drag dates</span>
                  {calendarFailed ? (
                    <span className="text-xs text-amber-600" title="Could not load tbl_date for this month.">
                      · Factory calendar unavailable: only Sundays shown as holidays
                    </span>
                  ) : factoryCalendar === null ? (
                    <span className="text-xs text-slate-400">· Loading factory calendar…</span>
                  ) : null}
                </div>
                <div className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-1 py-0.5">
                  <button
                    type="button"
                    onClick={() => setMonthOffset((m) => m - 1)}
                    title="Previous month"
                    className="inline-flex h-7 w-7 items-center justify-center rounded-md text-slate-500 hover:bg-slate-100 hover:text-slate-900 cursor-pointer"
                  >
                    <ChevronLeft size={15} />
                  </button>
                  <span className="min-w-[122px] text-center text-xs font-bold text-slate-800">
                    {currentMonth.format("MMMM YYYY")}
                  </span>
                  <button
                    type="button"
                    onClick={() => setMonthOffset((m) => m + 1)}
                    title="Next month"
                    className="inline-flex h-7 w-7 items-center justify-center rounded-md text-slate-500 hover:bg-slate-100 hover:text-slate-900 cursor-pointer"
                  >
                    <ChevronRight size={15} />
                  </button>
                </div>
              </div>

              <div className="select-none">
                <div className="grid grid-cols-7 gap-2 text-center text-[11px] font-semibold text-slate-400 mb-2">
                  {["Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].map((d) => (
                    <span key={d}>{d}</span>
                  ))}
                  <span className="text-rose-400">Sun</span>
                </div>
                <div className="grid grid-cols-7 gap-2 text-center text-xs" onMouseLeave={() => (paintModeRef.current = null)}>
                  {Array.from({ length: leadingEmptySlots }).map((_, i) => (
                    <div key={`empty-${i}`} />
                  ))}
                  {Array.from({ length: daysInMonth }, (_, i) => i + 1).map((d) => {
                    const dateObj = currentMonth.date(d);
                    const date = dateObj.format("YYYY-MM-DD");
                    const calOpen = {
                      day: calendarShiftOpen(factoryCalendar, date, "day"),
                      night: calendarShiftOpen(factoryCalendar, date, "night"),
                    };
                    // Holiday for every shift being edited (tbl_date, or Sunday while it is not loaded).
                    const isHoliday = targetShifts.every((s) => !calOpen[s]);
                    const holidayLabel = (["day", "night"] as const)
                      .map((s) => `${s === "day" ? "Day" : "Night"} ${calOpen[s] ? "working" : "holiday"}`)
                      .join(", ");
                    const isToday = date === dayjs().format("YYYY-MM-DD");
                    const ov = overrideFor(date);
                    const mcOv = mcOverrideFor(date);
                    const hasCustomMc = mcOv !== undefined;
                    const dayOv = isMultiGate ? undefined : gateCfg.shifts.day.specialDays[date];
                    const nightOv = isMultiGate ? undefined : gateCfg.shifts.night.specialDays[date];
                    const dayMc = isMultiGate ? undefined : gateCfg.shifts.day.specialMc?.[date];
                    const nightMc = isMultiGate ? undefined : gateCfg.shifts.night.specialMc?.[date];

                    const tileClass =
                      ov === "off"
                        ? "bg-slate-100/90 text-slate-400 border border-slate-200/80"
                        : hasCustomMc && mcOv !== "mix"
                        ? "bg-[#eef2ff] text-[#3730a3] border border-[#c7d2fe]"
                        : ov === "ot"
                        ? "bg-amber-50 text-amber-900 border border-amber-200"
                        : ov === "work"
                        ? "bg-emerald-50 text-emerald-800 border border-emerald-200"
                        : ov === "mix" || mcOv === "mix"
                        ? "bg-white text-slate-700 border border-dashed border-slate-300"
                        : isHoliday
                        ? "bg-rose-100/70 text-rose-600 hover:bg-rose-100"
                        : "bg-slate-100 hover:bg-slate-200/70 text-slate-700";

                    const badgeText = (() => {
                      if (ov === "off") return "Off";
                      if (hasCustomMc && mcOv !== "mix") return `${mcOv} MC${ov === "ot" ? " · OT" : ""}`;
                      if (ov === "mix" || mcOv === "mix") {
                        // Single gate in Both mode: show exact Day / Night values instead of "MIX MC"
                        if (!isMultiGate && overrideTarget === "both") {
                          const dSh = gateCfg.shifts.day;
                          const nSh = gateCfg.shifts.night;
                          const fmtSide = (sh: ShiftConfig, s: Shift, dType: SpecialDay | undefined, mcVal: number | undefined) => {
                            if (!shiftRuns(sh.enabled, calOpen[s], dType)) return "Off";
                            if (mcVal !== undefined) return `${mcVal}${dType === "ot" ? "+OT" : ""}`;
                            if (dType === "ot") return `${sh.mcLines ?? 1}+OT`;
                            return `${sh.mcLines ?? 1}`;
                          };
                          return `D:${fmtSide(dSh, "day", dayOv, dayMc)} · N:${fmtSide(nSh, "night", nightOv, nightMc)}`;
                        }
                        return "Mixed";
                      }
                      return ov ? SPECIAL_LABEL[ov] : null;
                    })();

                    // Subtle base label for normal (non-overridden) days when viewing a single gate
                    const baseSubText = (() => {
                      if (badgeText || isMultiGate) return null;
                      if (overrideTarget === "both") {
                        const dSh = gateCfg.shifts.day;
                        const nSh = gateCfg.shifts.night;
                        const dRuns = shiftRuns(dSh.enabled, calOpen.day);
                        const nRuns = shiftRuns(nSh.enabled, calOpen.night);
                        if (!dRuns && !nRuns) return "Off";
                        const dMc = dSh.mcLines ?? 1;
                        const nMc = nSh.mcLines ?? 1;
                        if (dRuns && nRuns && dMc === nMc && dSh.otEnabled === nSh.otEnabled) {
                          return `${dMc} MC${dSh.otEnabled ? " · OT" : ""}`;
                        }
                        return `D:${dRuns ? dMc : "Off"} · N:${nRuns ? nMc : "Off"}`;
                      }
                      const sh = gateCfg.shifts[overrideTarget];
                      if (!shiftRuns(sh.enabled, calOpen[overrideTarget])) return "Off";
                      return `${sh.mcLines ?? 1} MC${sh.otEnabled ? " · OT" : ""}`;
                    })();

                    return (
                      <button
                        key={d}
                        type="button"
                        aria-label={`${date}${badgeText ? ` · ${badgeText}` : baseSubText ? ` · base ${baseSubText}` : ""}`}
                        title={
                          isMultiGate
                            ? `${dateObj.format("ddd DD/MM")} · Calendar: ${holidayLabel}`
                            : `${dateObj.format("ddd DD/MM")} · Calendar: ${holidayLabel} · Day: ${dayMc !== undefined ? `${dayMc} MC ` : ""}${dayOv ? SPECIAL_LABEL[dayOv] : "normal"} · Night: ${nightMc !== undefined ? `${nightMc} MC ` : ""}${nightOv ? SPECIAL_LABEL[nightOv] : "normal"}`
                        }
                        onMouseDown={(e) => {
                          if (e.button !== 0) return;
                          e.preventDefault();
                          startPaint(date);
                        }}
                        onMouseEnter={() => continuePaint(date)}
                        onClick={(e) => {
                          if (e.detail === 0) startPaint(date);
                        }}
                        className={`relative h-14 rounded-xl font-semibold text-xs transition-colors cursor-pointer flex flex-col items-center justify-center gap-0.5 ${tileClass} ${
                          isToday ? "ring-1 ring-slate-400" : ""
                        }`}
                      >
                        {isHoliday && badgeText && ov !== "off" && (
                          // A special day set on a factory holiday: the date would otherwise be off.
                          <span aria-hidden className="absolute right-1.5 top-1.5 h-1.5 w-1.5 rounded-full bg-rose-400" />
                        )}
                        <span className={ov === "off" ? "line-through" : ""}>{d}</span>
                        {badgeText ? (
                          <span className="text-[9.5px] uppercase leading-none font-bold">{badgeText}</span>
                        ) : baseSubText ? (
                          <span className={`text-[9.5px] leading-none font-medium ${isHoliday ? "text-rose-400/80" : "text-slate-400"}`}>
                            {baseSubText}
                          </span>
                        ) : null}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="mt-auto pt-4 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-400">
                <div className="flex flex-wrap gap-x-4 gap-y-1">
                  <span className="inline-flex items-center gap-1.5"><span className="h-2 w-2 rounded-full bg-[#4f46e5]" />Custom MC</span>
                  <span className="inline-flex items-center gap-1.5"><span className="h-2 w-2 rounded-full bg-amber-400" />OT</span>
                  <span className="inline-flex items-center gap-1.5"><span className="h-2 w-2 rounded-full bg-emerald-500" />Normal</span>
                  <span className="inline-flex items-center gap-1.5"><span className="h-2 w-2 rounded-full bg-slate-300" />Off</span>
                  <span className="inline-flex items-center gap-1.5" title="Holiday in the factory calendar (tbl_date). A dot marks a holiday opened by a special day.">
                    <span className="h-2 w-2 rounded-full bg-rose-400" />Holiday
                  </span>
                  {(overrideTarget === "both" || isMultiGate) && (
                    <span className="inline-flex items-center gap-1.5"><span className="h-2 w-2 rounded-full border border-dashed border-slate-400" />Mix</span>
                  )}
                </div>
                <span>
                  {overrideTarget === "both" ? "Both shifts" : `${overrideTarget} shift`} · {monthOverrideCount} special date(s)
                </span>
              </div>
            </div>
          </div>
        )}

        {/* =========================================================
            TAB 3: ALL GATES SUMMARY — Standard overview + Special Dates breakdown
           ========================================================= */}
        {activeTab === "table" && (() => {
          type OverrideItem = {
            resourceGroup: CapacityResourceGroup;
            gate: string;
            date: string;
            shift: Shift;
            dayType?: SpecialDay;
            mc?: number;
            effectiveMin: number | null;
          };

          const allOverrides: OverrideItem[] = [];
          for (const { resourceGroup: rg, gate } of allEntries) {
            const gCfg = configsByGroup[rg][gate];
            for (const s of ["day", "night"] as const) {
              const sh = gCfg.shifts[s];
              const dates = new Set([...Object.keys(sh.specialDays || {}), ...Object.keys(sh.specialMc || {})]);
              for (const date of dates) {
                const dayType = sh.specialDays?.[date];
                const mc = sh.specialMc?.[date];
                const effectiveMin =
                  dayType === "off"
                    ? 0
                    : shiftCapacityMin(
                        { ...sh, enabled: true },
                        s,
                        gate,
                        dayType === "ot" ? true : dayType === "work" ? false : sh.otEnabled,
                        mc
                      );
                allOverrides.push({ resourceGroup: rg, gate, date, shift: s, dayType, mc, effectiveMin });
              }
            }
          }
          allOverrides.sort((a, b) => a.date.localeCompare(b.date) || a.gate.localeCompare(b.gate) || a.shift.localeCompare(b.shift));

          const clearSingleOverride = (item: OverrideItem) => {
            setConfigsByGroup((prev) => {
              if (!prev) return prev;
              const curGate = prev[item.resourceGroup][item.gate];
              const curShift = curGate.shifts[item.shift];
              const nextDays = { ...curShift.specialDays };
              const nextMc = { ...(curShift.specialMc || {}) };
              delete nextDays[item.date];
              delete nextMc[item.date];
              return {
                ...prev,
                [item.resourceGroup]: {
                  ...prev[item.resourceGroup],
                  [item.gate]: {
                    ...curGate,
                    shifts: {
                      ...curGate.shifts,
                      [item.shift]: { ...curShift, specialDays: nextDays, specialMc: nextMc },
                    },
                  },
                },
              };
            });
            setIsDirty(true);
          };

          return (
            <div className="flex-1 min-h-0 overflow-y-auto bg-slate-50/70 p-5 tabular-nums space-y-4">
              {/* Top bar: View switcher + summary metrics */}
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="inline-flex items-center gap-0.5 rounded-lg border border-slate-200 bg-white p-0.5">
                  <button
                    type="button"
                    onClick={() => setSummaryMode("standard")}
                    className={`rounded-md px-3 py-1.5 text-xs font-semibold transition-colors cursor-pointer ${
                      summaryMode === "standard"
                        ? "bg-[#4f46e5] text-white"
                        : "text-slate-600 hover:text-slate-900"
                    }`}
                  >
                    Standard ({allEntries.length})
                  </button>
                  <button
                    type="button"
                    onClick={() => setSummaryMode("overrides")}
                    className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-semibold transition-colors cursor-pointer ${
                      summaryMode === "overrides"
                        ? "bg-[#4f46e5] text-white"
                        : "text-slate-600 hover:text-slate-900"
                    }`}
                  >
                    Special Dates
                    <span
                      className={`rounded-full px-1.5 py-0.5 text-[10px] font-bold leading-none ${
                        summaryMode === "overrides"
                          ? "bg-white/20 text-white"
                          : allOverrides.length > 0
                          ? "bg-[#eef2ff] text-[#4f46e5]"
                          : "bg-slate-100 text-slate-400"
                      }`}
                    >
                      {allOverrides.length}
                    </span>
                  </button>
                </div>

                <div className="flex items-center gap-3 text-xs text-slate-500">
                  <span>
                    Base Day MC:{" "}
                    <strong className="font-bold text-slate-800">
                      {allEntries.reduce((sum, { resourceGroup: rg, gate }) => {
                        const s = configsByGroup[rg][gate].shifts.day;
                        return sum + (s.enabled ? (s.mcLines ?? 1) : 0);
                      }, 0)}
                    </strong>
                  </span>
                  <span className="text-slate-300">·</span>
                  <span>
                    Base Night MC:{" "}
                    <strong className="font-bold text-slate-800">
                      {allEntries.reduce((sum, { resourceGroup: rg, gate }) => {
                        const s = configsByGroup[rg][gate].shifts.night;
                        return sum + (s.enabled ? (s.mcLines ?? 1) : 0);
                      }, 0)}
                    </strong>
                  </span>
                </div>
              </div>

              {/* VIEW 1: STANDARD OVERVIEW (Clean 2-row grouped table — razor-sharp column alignment) */}
              {summaryMode === "standard" && (
                <div className="rounded-xl border border-slate-200 bg-white overflow-x-auto">
                  <table className="w-full text-xs border-collapse">
                    <thead>
                      <tr className="border-b border-slate-200 text-[11px] font-bold text-slate-600 bg-slate-50/80">
                        <th rowSpan={2} className="py-2 pl-4 pr-3 text-left w-[135px]">
                          Gate
                        </th>
                        <th colSpan={4} className="py-1.5 px-3 text-center border-l border-slate-200 text-slate-700">
                          <span className="inline-flex items-center gap-1">
                            <Sun size={11} className="text-amber-500" /> Day Shift
                          </span>
                        </th>
                        <th colSpan={4} className="py-1.5 px-3 text-center border-l border-slate-200 text-slate-700">
                          <span className="inline-flex items-center gap-1">
                            <Moon size={11} className="text-[#4f46e5]" /> Night Shift
                          </span>
                        </th>
                        <th rowSpan={2} className="py-2 px-3 text-right border-l border-slate-200 w-[115px]">
                          Base / Day
                        </th>
                        <th rowSpan={2} className="py-2 pl-3 pr-4 text-left border-l border-slate-200 min-w-[140px]">
                          Special Dates
                        </th>
                      </tr>
                      <tr className="border-b border-slate-200 text-[10.5px] font-semibold text-slate-400 bg-slate-50/80">
                        <th className="py-1.5 px-2.5 text-right border-l border-slate-200 w-[56px]">MC</th>
                        <th className="py-1.5 px-2 text-right w-[44px]" title="Manpower">MP</th>
                        <th className="py-1.5 px-2 text-center w-[54px]">OT</th>
                        <th className="py-1.5 px-2.5 text-right w-[96px]">Cap</th>
                        <th className="py-1.5 px-2.5 text-right border-l border-slate-200 w-[56px]">MC</th>
                        <th className="py-1.5 px-2 text-right w-[44px]" title="Manpower">MP</th>
                        <th className="py-1.5 px-2 text-center w-[54px]">OT</th>
                        <th className="py-1.5 px-2.5 text-right w-[96px]">Cap</th>
                      </tr>
                    </thead>
                    <tbody>
                      {RESOURCE_GROUP_OPTIONS.map((opt) => {
                        const groupMap = configsByGroup[opt.id];
                        const gatesInGroup = Object.keys(groupMap).filter((g) => groupMap[g].group === opt.gateGroup);
                        if (gatesInGroup.length === 0) return null;
                        return (
                          <React.Fragment key={opt.id}>
                            <tr className="bg-slate-50/80 border-b border-slate-100">
                              <td colSpan={11} className="py-1.5 px-4 text-[10px] font-bold uppercase tracking-wider text-slate-400">
                                {opt.label}
                              </td>
                            </tr>
                            {gatesInGroup.map((gateName) => {
                              const g = groupMap[gateName];
                              const d = g.shifts.day;
                              const n = g.shifts.night;
                              const gateItems = allOverrides.filter((it) => it.resourceGroup === opt.id && it.gate === gateName);

                              return (
                                <tr
                                  key={`${opt.id}-${gateName}`}
                                  onClick={() => {
                                    setResourceGroup(opt.id);
                                    setSelectedGate(gateName);
                                    setActiveTab("standard");
                                  }}
                                  className="group border-b border-slate-100 last:border-b-0 hover:bg-[#eef2ff]/35 cursor-pointer transition-colors"
                                >
                                  <td className="py-2.5 pl-4 pr-3 font-bold text-slate-900 group-hover:text-[#4f46e5] whitespace-nowrap">
                                    {gateName}
                                  </td>

                                  {/* Day Shift: MC | OT | Cap */}
                                  <td className="py-2.5 px-2.5 text-right font-bold text-slate-800 border-l border-slate-100 whitespace-nowrap">
                                    {d.enabled ? <McCount gate={gateName} shift={d} /> : <span className="font-normal text-slate-300">Off</span>}
                                  </td>
                                  <td className="py-2.5 px-2 text-right text-slate-700 whitespace-nowrap">
                                    <Manpower gate={gateName} shift={d} />
                                  </td>
                                  <td className="py-2.5 px-2 text-center whitespace-nowrap">
                                    {d.enabled && d.otEnabled ? (
                                      <span className="inline-block rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-bold text-amber-800 leading-none">
                                        OT
                                      </span>
                                    ) : (
                                      <span className="text-slate-300">—</span>
                                    )}
                                  </td>
                                  <td className="py-2.5 px-2.5 text-right text-slate-600 whitespace-nowrap">
                                    {d.enabled ? formatMinutes(shiftCapacityMin(d, "day", gateName, d.otEnabled)) : <span className="text-slate-300">0 min</span>}
                                  </td>

                                  {/* Night Shift: MC | OT | Cap */}
                                  <td className="py-2.5 px-2.5 text-right font-bold text-slate-800 border-l border-slate-100 whitespace-nowrap">
                                    {n.enabled ? <McCount gate={gateName} shift={n} /> : <span className="font-normal text-slate-300">Off</span>}
                                  </td>
                                  <td className="py-2.5 px-2 text-right text-slate-700 whitespace-nowrap">
                                    <Manpower gate={gateName} shift={n} />
                                  </td>
                                  <td className="py-2.5 px-2 text-center whitespace-nowrap">
                                    {n.enabled && n.otEnabled ? (
                                      <span className="inline-block rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-bold text-amber-800 leading-none">
                                        OT
                                      </span>
                                    ) : (
                                      <span className="text-slate-300">—</span>
                                    )}
                                  </td>
                                  <td className="py-2.5 px-2.5 text-right text-slate-600 whitespace-nowrap">
                                    {n.enabled ? formatMinutes(shiftCapacityMin(n, "night", gateName, n.otEnabled)) : <span className="text-slate-300">0 min</span>}
                                  </td>

                                  {/* Base / Day */}
                                  <td className="py-2.5 px-3 text-right font-bold text-[#4f46e5] border-l border-slate-100 whitespace-nowrap">
                                    {formatMinutes(calcGateDayMin(g))}
                                  </td>

                                  {/* Special Dates */}
                                  <td className="py-2.5 pl-3 pr-4 border-l border-slate-100" onClick={(e) => e.stopPropagation()}>
                                    {gateItems.length === 0 ? (
                                      <span className="text-slate-300">—</span>
                                    ) : (
                                      <div className="flex flex-wrap items-center gap-1">
                                        {gateItems.slice(0, 2).map((it) => {
                                          const label =
                                            it.dayType === "off"
                                              ? "Off"
                                              : it.mc !== undefined
                                              ? `${it.mc} MC${it.dayType === "ot" ? "·OT" : ""}`
                                              : it.dayType
                                              ? SPECIAL_LABEL[it.dayType]
                                              : "";
                                          const chipCls =
                                            it.dayType === "off"
                                              ? "bg-slate-100 text-slate-500"
                                              : it.mc !== undefined
                                              ? "bg-[#eef2ff] text-[#4f46e5]"
                                              : it.dayType === "ot"
                                              ? "bg-amber-50 text-amber-800"
                                              : "bg-emerald-50 text-emerald-700";
                                          return (
                                            <button
                                              key={`${it.date}-${it.shift}`}
                                              type="button"
                                              onClick={() => {
                                                setResourceGroup(opt.id);
                                                setSelectedGate(gateName);
                                                setOverrideTarget(it.shift);
                                                setMonthOffset(dayjs(it.date).startOf("month").diff(dayjs().startOf("month"), "month"));
                                                setActiveTab("special");
                                              }}
                                              className={`inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[10.5px] font-semibold cursor-pointer hover:opacity-80 ${chipCls}`}
                                            >
                                              <span>{dayjs(it.date).format("DD/MM")}</span>
                                              <span className="opacity-70">{it.shift === "day" ? "D" : "N"}</span>
                                              <span>{label}</span>
                                            </button>
                                          );
                                        })}
                                        {gateItems.length > 2 && (
                                          <button
                                            type="button"
                                            onClick={() => setSummaryMode("overrides")}
                                            className="rounded-md bg-slate-100 px-1.5 py-0.5 text-[10.5px] font-semibold text-slate-600 hover:bg-slate-200 cursor-pointer"
                                          >
                                            +{gateItems.length - 2}
                                          </button>
                                        )}
                                      </div>
                                    )}
                                  </td>
                                </tr>
                              );
                            })}
                          </React.Fragment>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}

              {/* VIEW 2: SPECIAL DATES LIST (Every per-date override broken down clearly) */}
              {summaryMode === "overrides" && (
                allOverrides.length === 0 ? (
                  <div className="rounded-xl border border-slate-200 bg-white py-12 text-center space-y-2">
                    <div className="text-sm font-semibold text-slate-600">No special dates configured</div>
                    <div className="text-xs text-slate-400">
                      All dates are currently using each gate&apos;s standard capacity.
                    </div>
                    <button
                      type="button"
                      onClick={() => setActiveTab("special")}
                      className="mt-2 inline-flex items-center gap-1.5 rounded-lg bg-[#4f46e5] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#4338ca] cursor-pointer"
                    >
                      <CalendarDays size={13} />
                      Set Special Days & Daily MC
                    </button>
                  </div>
                ) : (
                  <div className="rounded-xl border border-slate-200 bg-white overflow-x-auto">
                    <table className="w-full text-xs border-collapse">
                      <thead>
                        <tr className="border-b border-slate-200 bg-slate-50/80 text-[11px] font-semibold text-slate-500">
                          <th className="py-2.5 pl-4 pr-3 text-left">Date</th>
                          <th className="py-2.5 px-3 text-left">Gate</th>
                          <th className="py-2.5 px-3 text-left">Shift</th>
                          <th className="py-2.5 px-3 text-left">Override</th>
                          <th className="py-2.5 px-3 text-right">Shift Capacity</th>
                          <th className="py-2.5 pl-3 pr-4 text-right w-24">Action</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {allOverrides.map((it) => {
                          const badgeText =
                            it.dayType === "off"
                              ? "Day Off"
                              : it.mc !== undefined
                              ? `${it.mc} MC${it.dayType === "ot" ? " · OT" : ""}`
                              : it.dayType
                              ? SPECIAL_LABEL[it.dayType]
                              : "Custom";
                          const badgeCls =
                            it.dayType === "off"
                              ? "bg-slate-100 text-slate-500"
                              : it.mc !== undefined
                              ? "bg-[#eef2ff] text-[#4f46e5]"
                              : it.dayType === "ot"
                              ? "bg-amber-50 text-amber-800"
                              : "bg-emerald-50 text-emerald-700";

                          return (
                            <tr key={`${it.resourceGroup}-${it.gate}-${it.date}-${it.shift}`} className="hover:bg-slate-50/70">
                              <td className="py-2.5 pl-4 pr-3 font-semibold text-slate-800 whitespace-nowrap">
                                {dayjs(it.date).format("DD MMM YYYY")}{" "}
                                <span className="font-normal text-slate-400">{dayjs(it.date).format("ddd")}</span>
                              </td>
                              <td className="py-2.5 px-3 whitespace-nowrap">
                                <span className="font-bold text-slate-900">{it.gate}</span>
                                <span className="ml-1.5 text-[10.5px] text-slate-400">{RESOURCE_GROUP_LABEL[it.resourceGroup]}</span>
                              </td>
                              <td className="py-2.5 px-3 whitespace-nowrap">
                                <span
                                  className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] font-semibold ${
                                    it.shift === "day"
                                      ? "bg-[#fef9c3] text-[#854d0e]"
                                      : "bg-[#eef2ff] text-[#4f46e5]"
                                  }`}
                                >
                                  {it.shift === "day" ? <Sun size={10} /> : <Moon size={10} />}
                                  {it.shift === "day" ? "Day" : "Night"}
                                </span>
                              </td>
                              <td className="py-2.5 px-3 whitespace-nowrap">
                                <span className={`inline-block rounded-md px-2 py-0.5 text-[11px] font-bold ${badgeCls}`}>
                                  {badgeText}
                                </span>
                              </td>
                              <td className="py-2.5 px-3 text-right font-bold text-slate-800 whitespace-nowrap">
                                {it.dayType === "off" ? "0 min" : formatMinutes(it.effectiveMin)}
                              </td>
                              <td className="py-2.5 pl-3 pr-4 text-right whitespace-nowrap">
                                <div className="inline-flex items-center gap-2">
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setResourceGroup(it.resourceGroup);
                                      setSelectedGate(it.gate);
                                      setOverrideTarget(it.shift);
                                      setMonthOffset(dayjs(it.date).startOf("month").diff(dayjs().startOf("month"), "month"));
                                      setActiveTab("special");
                                    }}
                                    className="text-[11px] font-semibold text-[#4f46e5] hover:underline cursor-pointer"
                                  >
                                    Edit
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => clearSingleOverride(it)}
                                    title="Remove override"
                                    className="text-[11px] font-medium text-slate-400 hover:text-rose-600 cursor-pointer"
                                  >
                                    Clear
                                  </button>
                                </div>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )
              )}
            </div>
          );
        })()}

        {/* Footer */}
        <div className="flex items-center justify-between px-5 py-3 border-t border-slate-200 bg-white">
          <div className="flex items-center gap-3">
            {/* Resets the gate chosen in the Standard tab, so it shows there only. */}
            {activeTab === "standard" && (
              <button
                type="button"
                onClick={() => setResetOpen(true)}
                disabled={!activeStandard}
                title={
                  activeStandard
                    ? `${activeGate} standard: ${activeStandard}, Day and Night`
                    : "No Standard Machines are set for this gate yet"
                }
                className="btn btn-sm h-8 px-3 bg-white border border-slate-200 hover:bg-slate-50 text-slate-700 text-xs font-semibold rounded-lg cursor-pointer gap-1.5"
              >
                <RotateCcw size={13} />
                Reset to Standard
              </button>
            )}
            <span className={`text-xs ${isDirty ? "font-semibold text-amber-700" : "text-slate-400"}`}>
              {isDirty ? "Unsaved changes" : "No changes"}
            </span>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="btn btn-sm h-8 px-4 bg-white border border-slate-200 hover:bg-slate-50 text-slate-700 text-xs font-semibold rounded-lg cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={() => void handleSave()}
              disabled={!isDirty || isSaving}
              className="btn btn-sm h-8 px-5 border-0 bg-[#4f46e5] hover:bg-[#4338ca] text-white text-xs font-semibold rounded-lg cursor-pointer"
            >
              {isSaving ? "Saving..." : "Save"}
            </button>
          </div>
        </div>
      </div>

      {resetOpen && activeStandard && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-slate-900/30 p-4">
          <div
            role="dialog"
            aria-modal="true"
            aria-label={`Reset ${activeGate} to Standard Machines`}
            className="w-full max-w-[520px] rounded-2xl border border-slate-200 bg-white p-5 text-slate-800 shadow-2xl flex flex-col gap-4 tabular-nums"
          >
            <div className="flex items-start gap-2.5">
              <div className="w-8 h-8 shrink-0 rounded-lg bg-[#eef2ff] flex items-center justify-center text-[#4f46e5]">
                <RotateCcw size={15} />
              </div>
              <div>
                <div className="text-sm font-bold text-slate-900">Reset {activeGate} to Standard Machines?</div>
                <div className="mt-0.5 text-xs text-slate-500">
                  Day and Night: {activeStandard}, 540 min shift, breaks 10 + 10 + lunch 45 min, OT closed, efficiency 100%.
                </div>
              </div>
            </div>

            {activeChanges.length === 0 ? (
              <div className="rounded-lg bg-slate-50 px-3 py-2.5 text-xs text-slate-500">
                {activeGate} is already at its standard.
              </div>
            ) : (
              <div className="max-h-[260px] overflow-y-auto rounded-lg border border-slate-200">
                <table className="w-full text-xs">
                  <thead className="sticky top-0 bg-slate-50 text-[10.5px] uppercase tracking-wide text-slate-400">
                    <tr>
                      <th className="px-3 py-1.5 text-left font-semibold">Shift</th>
                      <th className="px-3 py-1.5 text-left font-semibold">Setting</th>
                      <th className="px-3 py-1.5 text-right font-semibold">Now</th>
                      <th className="px-3 py-1.5 text-right font-semibold">Standard</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {activeChanges.map((change) => (
                      <tr key={`${change.shift}-${change.label}`}>
                        <td className="px-3 py-1.5 text-slate-500">{change.shift === "day" ? "Day" : "Night"}</td>
                        <td className="px-3 py-1.5 font-semibold text-slate-700">{change.label}</td>
                        <td className="px-3 py-1.5 text-right text-slate-400 line-through">{change.from}</td>
                        <td className="px-3 py-1.5 text-right font-semibold text-slate-900">{change.to}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {activeChanges.length > 0 && (
              <div className="flex items-center justify-between rounded-lg bg-slate-50 px-3 py-2 text-xs">
                <span className="font-semibold text-slate-600">Gate / day</span>
                <span>
                  <span className="text-slate-400">{formatMinutes(activeCapMin)}</span>
                  <span className="mx-1.5 text-slate-300">→</span>
                  <span className="font-bold text-[#4f46e5]">{formatMinutes(calcGateDayMin(resetGateToStandard(gateCfg)))}</span>
                </span>
              </div>
            )}

            <div className="text-[11px] text-slate-400">
              Special Days & Daily MC stay as they are. Nothing is stored until you press Save; Cancel discards it.
            </div>

            <div className="flex flex-wrap items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setResetOpen(false)}
                className="btn btn-sm h-8 px-4 bg-white border border-slate-200 hover:bg-slate-50 text-slate-700 text-xs font-semibold rounded-lg cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => resetToStandard(gatesOffStandard)}
                disabled={gatesOffStandard.length === 0}
                title={gatesOffStandard.length ? `Resets every gate not at its standard: ${gatesOffStandard.join(", ")}` : "Every gate is at its standard"}
                className="btn btn-sm h-8 px-4 bg-white border border-slate-200 hover:bg-slate-50 text-slate-700 text-xs font-semibold rounded-lg cursor-pointer"
              >
                Reset all gates ({gatesOffStandard.length})
              </button>
              <button
                type="button"
                onClick={() => resetToStandard([activeGate])}
                disabled={activeChanges.length === 0}
                className="btn btn-sm h-8 px-5 border-0 bg-[#4f46e5] hover:bg-[#4338ca] text-white text-xs font-semibold rounded-lg cursor-pointer"
              >
                Reset {activeGate}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

/** MC of a shift in the All Gates table, with the count per machine type where the gate has types. */
const McCount: React.FC<{ gate: string; shift: ShiftConfig }> = ({ gate, shift }) => {
  const types = mcTypesLabel(gate, shift.mcTypes);
  return (
    <>
      {shift.mcLines ?? 1}
      {types && <span className="ml-1 text-[10px] font-medium text-slate-400">({types})</span>}
    </>
  );
};

/** Manpower of a shift in the All Gates table: bold where capacity counts it (MANPOWER_GATES, MANPOWER_ONLY_GATES), muted
 *  where it is for information only. */
const Manpower: React.FC<{ gate: string; shift: ShiftConfig }> = ({ gate, shift }) => {
  if (!shift.enabled || shift.manpower === null) return <span className="text-slate-300">—</span>;
  return MANPOWER_GATES.has(gate) || MANPOWER_ONLY_GATES.has(gate) ? <span className="font-bold text-slate-800">{shift.manpower}</span> : <>{shift.manpower}</>;
};

/** Clean flat numeric input field with label and unit suffix */
const CleanField: React.FC<{
  label: string;
  hint?: string;
  value: number | null;
  placeholder?: string;
  suffix?: string;
  focusBorder?: string;
  /** Shown but computed elsewhere, e.g. MC as the sum of machine types. */
  readOnly?: boolean;
  onChange: (value: string) => void;
}> = ({ label, hint, value, placeholder, suffix, focusBorder = "focus-within:border-[#4f46e5]", readOnly = false, onChange }) => (
  <label className="block space-y-1.5">
    <div className="flex items-baseline justify-between text-[11.5px]">
      <span className="font-semibold text-slate-600">{label}</span>
      {hint && <span className="text-[10.5px] text-slate-400">{hint}</span>}
    </div>
    <div className={`flex items-center rounded-lg border border-slate-200 px-3 py-2 ${readOnly ? "bg-slate-50" : `bg-white ${focusBorder}`}`}>
      <input
        type="number"
        min={0}
        aria-label={label}
        placeholder={placeholder}
        value={value ?? ""}
        readOnly={readOnly}
        tabIndex={readOnly ? -1 : undefined}
        onChange={(e) => onChange(e.target.value)}
        className="w-full bg-transparent text-sm font-bold text-slate-900 outline-none"
      />
      {suffix && <span className="ml-1.5 text-[11px] font-medium text-slate-400">{suffix}</span>}
    </div>
  </label>
);

/**
 * One dropdown for the machines of a shift: a one-line field naming the chosen machines, and a list
 * that ticks machines on and off with their MC type on the right. At most `limit` (MC) machines.
 */
const MachinePicker: React.FC<{
  machines: CapacityMachine[];
  value: string[];
  limit: number;
  focusBorder: string;
  /** Classes of a ticked box, in the shift's colour. */
  checkedClass: string;
  onToggle: (mcNo: string) => void;
  onClear: () => void;
}> = ({ machines, value, limit, focusBorder, checkedClass, onToggle, onClear }) => {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const typeOf = (mcNo: string) => machines.find((m) => m.mcNo === mcNo);
  const unknown = value.filter((mcNo) => !typeOf(mcNo));
  const full = value.length >= limit;
  const disabled = limit === 0;

  return (
    <div ref={rootRef} className="relative">
      <div
        role="button"
        tabIndex={disabled ? -1 : 0}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-disabled={disabled}
        aria-label="Choose machines"
        onClick={() => !disabled && setOpen((o) => !o)}
        onKeyDown={(e) => {
          if (!disabled && (e.key === "Enter" || e.key === " ")) {
            e.preventDefault();
            setOpen((o) => !o);
          }
        }}
        title={value.map((mcNo) => `${mcNo}${typeOf(mcNo)?.mcType ? ` · ${typeOf(mcNo)?.mcType}` : ""}`).join("\n") || undefined}
        // Always one line, the height of the MC and Manpower fields beside it: the machine numbers
        // are cut with "…" when they do not fit, and the list below shows them in full with their type.
        className={`flex h-[38px] w-full items-center gap-2 rounded-lg border bg-white px-3 outline-none transition-colors ${
          open ? "border-slate-400" : "border-slate-200"
        } ${disabled ? "cursor-not-allowed bg-slate-50" : `cursor-pointer hover:border-slate-300 ${focusBorder} focus:border-slate-400`}`}
      >
        <span className={`min-w-0 flex-1 truncate text-sm ${value.length ? "font-bold text-slate-900" : "text-slate-400"}`}>
          {value.length === 0 ? (disabled ? "Enter MC first" : "Choose machines…") : value.join(", ")}
        </span>
        {unknown.length > 0 && (
          <span
            className="shrink-0 rounded bg-amber-50 px-1.5 py-0.5 text-[10.5px] font-semibold text-amber-700"
            title="Not in machines_classify for this gate"
          >
            {unknown.length} not in list
          </span>
        )}
        <ChevronDown size={16} className={`shrink-0 text-slate-400 transition-transform ${open ? "rotate-180" : ""}`} />
      </div>

      {open && (
        <div
          role="listbox"
          aria-multiselectable="true"
          className="absolute left-0 right-0 z-30 mt-1 overflow-hidden rounded-lg border border-slate-200 bg-white shadow-lg"
        >
          <div className="flex items-center justify-between border-b border-slate-100 bg-slate-50/80 px-3 py-1.5 text-[11px]">
            <span className="font-semibold text-slate-500">
              {value.length} of {limit} MC chosen
            </span>
            {value.length > 0 && (
              <button type="button" onClick={onClear} className="font-semibold text-slate-500 hover:text-slate-900 hover:underline cursor-pointer">
                Clear
              </button>
            )}
          </div>
          <div className="max-h-60 overflow-auto p-1">
            {/* Chosen machines no longer listed for the gate, so they can still be taken off. */}
            {unknown.map((mcNo) => (
              <button
                key={mcNo}
                type="button"
                role="option"
                aria-selected
                onClick={() => onToggle(mcNo)}
                className="flex w-full items-center gap-2.5 rounded-md px-2 py-1.5 text-left text-[13px] cursor-pointer hover:bg-slate-100"
              >
                <span className={`flex h-4 w-4 shrink-0 items-center justify-center rounded border ${checkedClass}`}>
                  <Check size={11} strokeWidth={3} />
                </span>
                <span className="font-semibold text-slate-900">{mcNo}</span>
                <span className="ml-auto text-[11.5px] text-amber-700">not in list</span>
              </button>
            ))}
            {machines.map((m) => {
              const selected = value.includes(m.mcNo);
              const blocked = !selected && full;
              return (
                <button
                  key={m.mcNo}
                  type="button"
                  role="option"
                  aria-selected={selected}
                  disabled={blocked}
                  onClick={() => onToggle(m.mcNo)}
                  className={`flex w-full items-center gap-2.5 rounded-md px-2 py-1.5 text-left text-[13px] ${
                    blocked ? "cursor-not-allowed opacity-40" : "cursor-pointer hover:bg-slate-100"
                  }`}
                >
                  <span
                    className={`flex h-4 w-4 shrink-0 items-center justify-center rounded border ${
                      selected ? checkedClass : "border-slate-300 bg-white"
                    }`}
                  >
                    {selected && <Check size={11} strokeWidth={3} />}
                  </span>
                  <span className={`font-semibold ${selected ? "text-slate-900" : "text-slate-700"}`}>{m.mcNo}</span>
                  <span className="ml-auto text-[11.5px] text-slate-500">{m.mcType ?? "-"}</span>
                </button>
              );
            })}
          </div>
          {full && (
            <div className="border-t border-slate-100 px-3 py-1.5 text-[11px] text-slate-400">
              All {limit} MC have a machine. Remove one or raise MC to choose another.
            </div>
          )}
        </div>
      )}
    </div>
  );
};

/** Sleek inline break tile: toggle + label on left, compact minute input on right */
const BreakField: React.FC<{
  label: string;
  checked: boolean;
  focusBorder?: string;
  onToggle: (checked: boolean) => void;
  value: number;
  onChange: (value: number) => void;
}> = ({ label, checked, focusBorder = "focus-within:border-[#4f46e5]", onToggle, value, onChange }) => (
  <div
    className={`flex items-center justify-between gap-2 rounded-xl border border-slate-200/90 bg-slate-50/70 px-3 py-2 transition-opacity ${
      checked ? "" : "opacity-50"
    }`}
  >
    <label className="inline-flex items-center gap-2 text-xs font-semibold text-slate-700 cursor-pointer select-none">
      <input
        type="checkbox"
        aria-label={`Enable ${label}`}
        checked={checked}
        onChange={(e) => onToggle(e.target.checked)}
        className="toggle toggle-xs toggle-primary"
      />
      <span>{label}</span>
    </label>
    <div className={`flex items-center rounded-lg border border-slate-200 bg-white px-2 py-1 ${focusBorder}`}>
      <input
        type="number"
        min={0}
        max={1440}
        disabled={!checked}
        aria-label={`${label} minutes`}
        value={value}
        onChange={(e) => {
          const n = nonNegMin(e.target.value);
          if (n !== null) onChange(n);
        }}
        className="w-10 bg-transparent text-right text-xs font-bold text-slate-900 outline-none"
      />
      <span className="ml-1 text-[10.5px] text-slate-400">m</span>
    </div>
  </div>
);
