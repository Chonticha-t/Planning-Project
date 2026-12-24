import React, { useCallback, useEffect, useId, useRef, useState } from "react";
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
  Copy,
  Info,
  Pencil,
  AlertTriangle,
  Loader2,
} from "lucide-react";

import { useAuth } from "@/context/AuthContext";
import { useConfirm } from "@/components/ConfirmDialog";
import { Skeleton, SkeletonRegion, SkeletonTable } from "@/components/Skeleton";
import type {
  CapacityResourceGroup,
  GateShiftConfig,
  ProcessCategory,
  Shift,
  ShiftConfig,
  SpecialDay,
} from "../types";
import { fetchCapacity, fetchCapacityMachines, fetchFactoryCalendar, saveCapacity, toApiFailure } from "../hooks/api";
import {
  fitMcNos,
  fitMcNosByType,
  machinesOfGate,
  machineTypeKey,
  mcSlotCount,
  sameMcNos,
  machineFieldLabel,
  pickMcNo,
  toggleMcNoInGroup,
  type CapacityMachine,
} from "../utils/mcNos";
import { calendarShiftOpen, monthRange, shiftRuns, type FactoryCalendar } from "../utils/capacityCalendar";
import { SHIFT_FIXED_MIN, GATE_SHIFT_MIN, MANPOWER_GATES, MANPOWER_ONLY_GATES, LINE_MP_GATES, formatMinutes, otText, shiftCapacityMin } from "../utils/levelingCalculations";
import { mcTypesLabel, mcTypesOf, sameMcTypes, withMcType } from "../utils/mcTypes";
import { hasStandard, resetGateToStandard, standardChanges, standardLabel } from "../utils/capacityStandard";
import { capacityFieldLabels, capacityFormula, formatHours, formulaLineMinutes } from "../utils/capacityFormula";
import { customMcError, otLinesError, otMpError, hasShiftErrors, shiftErrors, type ShiftErrors, type ShiftField } from "../utils/capacityValidation";
import type { EditingScope } from "../utils/editingPresence";
import { fpcLineOf, gateInCategory, SMT_GATES } from "../../Planning_Summary_Gate/utils/gateUnits";
import "./capacityModal.css";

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
  /** The MP groups (people per line) of the lots on the plan, per gate that has them. */
  mpGroups?: Record<string, number[]>;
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
type TabId = "standard" | "special" | "table";
type BreakFlag = "break1" | "break2" | "lunch";
type BreakMinKey = "break1Min" | "break2Min" | "lunchMin";
const BREAKS: readonly { label: string; flag: BreakFlag; minKey: BreakMinKey }[] = [
  { label: "Break 1", flag: "break1", minKey: "break1Min" },
  { label: "Break 2", flag: "break2", minKey: "break2Min" },
  { label: "Lunch", flag: "lunch", minKey: "lunchMin" },
];

/** Length of the close animation in capacityModal.css (cap-dialog-out / cap-backdrop-out). */
const CLOSE_ANIMATION_MS = 220;

const SPECIAL_LABEL: Record<SpecialDay, string> = { ot: "OT", work: "Normal", off: "Off" };
const SHIFT_NAME: Record<Shift, string> = { day: "Day", night: "Night" };
const SHIFTS: readonly Shift[] = ["day", "night"];

/** One status colour set, shared by the calendar, the legend, the action list and the tables. */
const STATUS_STYLE = {
  mc: { swatch: "bg-indigo-500", pill: "bg-indigo-50 text-indigo-700 ring-1 ring-inset ring-indigo-200", bar: "bg-indigo-500" },
  ot: { swatch: "bg-amber-500", pill: "bg-amber-50 text-amber-800 ring-1 ring-inset ring-amber-200", bar: "bg-amber-500" },
  work: { swatch: "bg-emerald-500", pill: "bg-emerald-50 text-emerald-700 ring-1 ring-inset ring-emerald-200", bar: "bg-emerald-500" },
  off: { swatch: "bg-slate-400", pill: "bg-slate-100 text-slate-600 ring-1 ring-inset ring-slate-200", bar: "bg-slate-400" },
  mix: { swatch: "border border-dashed border-slate-400 bg-white", pill: "bg-white text-slate-600 border border-dashed border-slate-300", bar: "bg-slate-300" },
} as const;

/** DaisyUI toggles inside the dialog follow the app's indigo instead of the page theme. */
const DIALOG_VARS = {
  "--color-primary": "#4f46e5",
  "--color-primary-content": "#ffffff",
} as React.CSSProperties;

const BTN_SECONDARY =
  "inline-flex h-8 items-center justify-center gap-1.5 rounded-md border border-slate-300 bg-white px-3 text-[13px] font-medium text-slate-700 shadow-xs transition-colors hover:bg-slate-50 hover:text-slate-900 disabled:cursor-not-allowed disabled:opacity-50 cursor-pointer";
const BTN_PRIMARY =
  "inline-flex h-8 items-center justify-center gap-1.5 rounded-md bg-indigo-600 px-3.5 text-[13px] font-medium text-white shadow-xs transition-colors hover:bg-indigo-500 disabled:cursor-not-allowed disabled:bg-indigo-300 cursor-pointer";

const segBtn = (active: boolean) =>
  `inline-flex items-center justify-center gap-1.5 rounded-[5px] px-3 py-1 text-[12.5px] font-medium transition-colors cursor-pointer ${
    active ? "bg-white text-slate-900 shadow-sm ring-1 ring-slate-200" : "text-slate-500 hover:text-slate-800"
  }`;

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
  const vals = SHIFTS.map((code) => shiftCapacityMin(cfg.shifts[code], code, cfg.gate, cfg.shifts[code].otEnabled));
  return vals.some((v) => v === null) ? null : Math.round(vals.reduce<number>((sum, v) => sum + (v ?? 0), 0));
};

const shortCap = (value: number | null) => (value === null ? "Set MC" : `${value.toLocaleString()}m`);

const breaksOf = (s: ShiftConfig) => (s.break1 ? s.break1Min : 0) + (s.break2 ? s.break2Min : 0) + (s.lunch ? s.lunchMin : 0);

// The two parsers keep what was typed (no silent clamping): a negative, fractional or too-large
// value stays in the draft, is shown as a field error (utils/capacityValidation.ts) and blocks Save.
const optionalInt = (raw: string): number | null => {
  if (raw.trim() === "") return null;
  const n = Number(raw);
  return Number.isFinite(n) ? n : null;
};

const nonNegMin = (raw: string): number | null => {
  if (raw.trim() === "") return 0;
  const n = Number(raw);
  return Number.isFinite(n) ? n : null;
};

/** Error text color, darker than the theme's `text-error`. */
const ERROR_TEXT = "text-red-600";

const toConfigMap = (stored: Record<CapacityResourceGroup, GateShiftConfig[]>): ConfigsByGroup => ({
  EFPC_GEN: Object.fromEntries(stored.EFPC_GEN.map((g) => [g.gate, g])),
  EFPC_AUTO: Object.fromEntries(stored.EFPC_AUTO.map((g) => [g.gate, g])),
  EFPC_NON: Object.fromEntries(stored.EFPC_NON.map((g) => [g.gate, g])),
  SMT: Object.fromEntries(stored.SMT.map((g) => [g.gate, g])),
});

/** Gates (as "group|gate") whose draft differs from what was loaded. */
const changedGateKeys = (configs: ConfigsByGroup, original: Record<CapacityResourceGroup, GateShiftConfig[]>): Set<string> => {
  const keys = new Set<string>();
  for (const opt of RESOURCE_GROUP_OPTIONS) {
    for (const gate of original[opt.id]) {
      if (gate.group !== opt.gateGroup) continue;
      if (JSON.stringify(gate) !== JSON.stringify(configs[opt.id][gate.gate])) keys.add(`${opt.id}|${gate.gate}`);
    }
  }
  return keys;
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
  mpGroups,
}) => {
  const { requirePlanner } = useAuth();
  const confirm = useConfirm();
  // True while the "discard changes?" dialog is open, so a second close request does not open another
  const discardAskingRef = useRef(false);
  const [activeTab, setActiveTab] = useState<TabId>(initialTab || "standard");
  const [resourceGroup, setResourceGroup] = useState<CapacityResourceGroup>(() => toResourceGroup(initialCategory, initialGate));
  const [selectedGate, setSelectedGate] = useState(initialGate || "FVAC");
  const [resetOpen, setResetOpen] = useState(false);
  // "Shift time" note on the Working time heading: shift length, fixed deduction, net time per MC.
  const [shiftInfoOpen, setShiftInfoOpen] = useState(false);
  const shiftInfoRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!shiftInfoOpen) return;
    // The note opens below its button, near the bottom of the scrolling area: bring all of it into view.
    shiftInfoRef.current?.querySelector('[role="dialog"]')?.scrollIntoView({ block: "nearest", behavior: "smooth" });
    const onPointerDown = (e: MouseEvent) => {
      if (shiftInfoRef.current && !shiftInfoRef.current.contains(e.target as Node)) setShiftInfoOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        // Closes only the note, not the dialog around it.
        e.preventDefault();
        setShiftInfoOpen(false);
      }
    };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [shiftInfoOpen]);
  // Plays the close animation (capacityModal.css), then tells the page to close. `afterClose` (the
  // page reload after a save) waits until the dialog is gone, so it cannot stutter the animation.
  const [closing, setClosing] = useState(false);
  const closeTimerRef = useRef<number | null>(null);
  const closeAnimated = (afterClose?: () => void) => {
    if (closeTimerRef.current !== null) return;
    setClosing(true);
    closeTimerRef.current = window.setTimeout(() => {
      closeTimerRef.current = null;
      setClosing(false);
      onClose();
      afterClose?.();
    }, CLOSE_ANIMATION_MS);
  };
  useEffect(
    () => () => {
      if (closeTimerRef.current !== null) window.clearTimeout(closeTimerRef.current);
    },
    []
  );

  // Special days & Daily MC paint state
  const [gateScope, setGateScope] = useState<GateScope>("gate");
  const [overrideTarget, setOverrideTarget] = useState<OverrideTarget>("day");
  const [specialAction, setSpecialAction] = useState<SpecialAction>("mc");
  const [customMcValue, setCustomMcValue] = useState<number>(1);
  const [customMcWithOt, setCustomMcWithOt] = useState<boolean>(false);
  // AT-FIN: OT on every line, or on some of them only (when the database has the ot_lines column).
  const [otLinesReady, setOtLinesReady] = useState(false);
  const [otOnSomeLines, setOtOnSomeLines] = useState(false);
  const [otLineCount, setOtLineCount] = useState(1);
  const [otMpReady, setOtMpReady] = useState(false);
  const [otByGroup, setOtByGroup] = useState(false);
  const [otGroupLines, setOtGroupLines] = useState<Record<string, number>>({});
  const [monthOffset, setMonthOffset] = useState(0);
  const [summaryMode, setSummaryMode] = useState<"standard" | "overrides">("standard");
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

  // Keyboard shortcuts read the latest handlers through this ref (they are defined after the early returns).
  const keysRef = useRef<{ save: () => void; close: () => void; resetOpen: boolean }>({
    save: () => {},
    close: () => {},
    resetOpen: false,
  });

  useEffect(() => {
    const stop = () => {
      paintModeRef.current = null;
    };
    window.addEventListener("mouseup", stop);
    return () => window.removeEventListener("mouseup", stop);
  }, []);

  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
        e.preventDefault();
        keysRef.current.save();
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        if (keysRef.current.resetOpen) setResetOpen(false);
        else keysRef.current.close();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen || !isDirty || !configsByGroup || !originalByGroup) {
      onEditingChange?.([]);
      return;
    }
    const scopes: EditingScope[] = [];
    const seen = new Set<string>();
    for (const key of changedGateKeys(configsByGroup, originalByGroup)) {
      const gate = key.split("|")[1];
      if (seen.has(gate)) continue;
      seen.add(gate);
      scopes.push({ kind: "capacity", gate, date: null });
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
      setOriginalByGroup(orig);
      setRevision(all.revision);
      setOtLinesReady(all.otLinesReady === true);
      setOtMpReady(all.otMpReady === true);
      setConflict(false);
      setConfigsByGroup(toConfigMap(orig));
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
      if (stored) setConfigsByGroup(toConfigMap(stored));
      return stored;
    });
    setIsDirty(false);
    setConflict(false);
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
    keysRef.current = { save: () => {}, close: () => closeAnimated(), resetOpen: false };
    if (!loadError) {
      // First load: the full-size dialog with placeholders for its tabs, gate list and settings table.
      return (
        <div
          className={`planning-summary-gate fixed inset-0 z-50 flex items-center justify-center bg-slate-950/40 p-3 sm:p-6 ${closing ? "cap-backdrop-out" : "cap-backdrop-in"}`}
          style={DIALOG_VARS}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Capacity Configuration"
            className={`flex h-[min(860px,94vh)] w-full max-w-[1240px] flex-col overflow-hidden rounded-xl border border-slate-200 bg-white text-slate-800 shadow-2xl ${closing ? "cap-dialog-out" : "cap-dialog-in"}`}
          >
            <header className="shrink-0 border-b border-slate-200 bg-white">
              <div className="flex items-center justify-between gap-3 px-5 pt-4">
                <div className="flex min-w-0 items-center gap-3">
                  <div className="flex h-9 w-9 items-center justify-center rounded-lg border border-slate-200 bg-slate-50 text-slate-600">
                    <Sliders size={16} />
                  </div>
                  <h1 className="min-w-0 text-[18px] font-semibold leading-tight text-slate-900">Capacity Configuration</h1>
                </div>
                <button
                  type="button"
                  onClick={() => closeAnimated()}
                  aria-label="Close"
                  title="Close (Esc)"
                  className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-slate-400 hover:bg-slate-100 hover:text-slate-700 cursor-pointer"
                >
                  <X size={17} />
                </button>
              </div>
              <div aria-hidden className="mt-3 flex gap-5 px-5 pb-2.5 pt-1">
                {Array.from({ length: 3 }, (_, i) => <Skeleton key={i} className="h-4 w-28" />)}
              </div>
            </header>
            <SkeletonRegion label="Loading capacity settings…" className="flex min-h-0 flex-1 overflow-hidden">
              <div className="w-[220px] shrink-0 space-y-4 border-r border-slate-200 bg-slate-50/60 px-4 py-3">
                {Array.from({ length: 3 }, (_, g) => (
                  <div key={g} className="space-y-2">
                    <Skeleton className="h-3 w-16" />
                    {Array.from({ length: 3 }, (_, i) => <Skeleton key={i} className="h-7 w-full" />)}
                  </div>
                ))}
              </div>
              <div className="flex min-w-0 flex-1 flex-col gap-4 p-5">
                <div className="flex items-center gap-3">
                  <Skeleton className="h-5 w-32" />
                  <Skeleton className="ml-auto h-8 w-36" />
                </div>
                <SkeletonTable rows={8} cols={3} label="" rowHeight="h-11" />
              </div>
            </SkeletonRegion>
          </div>
        </div>
      );
    }
    return (
      <div className={`planning-summary-gate fixed inset-0 z-50 flex items-center justify-center bg-slate-950/40 p-4 ${closing ? "cap-backdrop-out" : "cap-backdrop-in"}`}>
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Capacity Configuration"
          className={`flex w-full max-w-[420px] flex-col gap-4 rounded-xl border border-slate-200 bg-white p-5 text-slate-800 shadow-xl ${closing ? "cap-dialog-out" : "cap-dialog-in"}`}
        >
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-md border border-slate-200 bg-slate-50 text-slate-600">
              <Sliders size={15} />
            </div>
            <div className="text-[18px] font-semibold text-slate-900">Capacity Configuration</div>
          </div>
          <div className="flex items-center gap-2 text-[13px] text-rose-700" role="alert">
            <AlertTriangle size={15} className="shrink-0" />
            {loadError}
          </div>
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => closeAnimated()} className={BTN_SECONDARY}>
              Close
            </button>
            <button type="button" onClick={() => void loadAllConfigs()} className={BTN_PRIMARY}>
              Try again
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
  const gatesOfGroup = (rg: CapacityResourceGroup) => {
    const gateGroup = RESOURCE_GROUP_OPTIONS.find((o) => o.id === rg)?.gateGroup;
    return Object.keys(configsByGroup[rg]).filter((g) => configsByGroup[rg][g].group === gateGroup);
  };
  const changedKeys = originalByGroup ? changedGateKeys(configsByGroup, originalByGroup) : new Set<string>();

  // Field errors of every gate and shift (Save sends them all), keyed `${resourceGroup}|${gate}`.
  const errorsByGate = new Map<string, Record<Shift, ShiftErrors>>();
  for (const opt of RESOURCE_GROUP_OPTIONS) {
    for (const g of Object.values(configsByGroup[opt.id])) {
      const day = shiftErrors(g.shifts.day, "day");
      const night = shiftErrors(g.shifts.night, "night");
      if (hasShiftErrors(day) || hasShiftErrors(night)) errorsByGate.set(`${opt.id}|${g.gate}`, { day, night });
    }
  }
  const gatesWithErrors = [...errorsByGate.keys()].map((key) => key.split("|")[1]);

  const activeGroupConfigs = configsByGroup[resourceGroup];
  const activeGroupGateNames = gatesOfGroup(resourceGroup);
  const activeGateGroup: "FPC" | "SMT" = resourceGroup === "SMT" ? "SMT" : "FPC";
  const gateCfg =
    (activeGroupConfigs[selectedGate]?.group === activeGateGroup ? activeGroupConfigs[selectedGate] : null) ||
    activeGroupConfigs[activeGroupGateNames[0]] ||
    Object.values(activeGroupConfigs)[0];
  const activeGate = gateCfg.gate;
  const activeErrors = errorsByGate.get(`${resourceGroup}|${activeGate}`);
  /** The error of one field of the active gate's shift, or null. */
  const fieldError = (code: Shift, field: ShiftField): string | null => activeErrors?.[code][field] ?? null;
  /** True when any of these fields has an error on either shift (to color the row label). */
  const rowHasError = (...fields: ShiftField[]) => SHIFTS.some((code) => fields.some((f) => fieldError(code, f)));
  const workingTimeHasError = rowHasError("minPerShift", "break1Min", "break2Min", "lunchMin", "otMinutes");
  const customMcErr = customMcError(customMcValue);
  const dayCfg = gateCfg.shifts.day;
  const nightCfg = gateCfg.shifts.night;
  /** AT-FIN works fixed minutes a shift, so its breaks and shift times are not shown. */
  const fixedShiftMin = GATE_SHIFT_MIN[activeGate] ?? null;
  const shiftsDiffer =
    dayCfg.enabled !== nightCfg.enabled ||
    dayCfg.mcLines !== nightCfg.mcLines ||
    !sameMcTypes(dayCfg.mcTypes, nightCfg.mcTypes) ||
    !sameMcNos(dayCfg.mcNos, nightCfg.mcNos) ||
    dayCfg.manpower !== nightCfg.manpower ||
    dayCfg.minPerShift !== nightCfg.minPerShift ||
    dayCfg.otEnabled !== nightCfg.otEnabled ||
    dayCfg.otMinutes !== nightCfg.otMinutes ||
    dayCfg.break1 !== nightCfg.break1 ||
    dayCfg.break1Min !== nightCfg.break1Min ||
    dayCfg.break2 !== nightCfg.break2 ||
    dayCfg.break2Min !== nightCfg.break2Min ||
    dayCfg.lunch !== nightCfg.lunch ||
    dayCfg.lunchMin !== nightCfg.lunchMin;
  const shiftCap = (code: Shift) => shiftCapacityMin(gateCfg.shifts[code], code, activeGate, gateCfg.shifts[code].otEnabled);
  const activeCapMin = calcGateDayMin(gateCfg);
  const fieldLabels = capacityFieldLabels(activeGate);
  const activeMcTypes = mcTypesOf(activeGate);
  const activeMachines = machinesOfGate(machines, activeGate);
  // A gate with machine types lists each type's machines in its own row; machines whose mc_type
  // names no type go to an "Other" row.
  const typeKeys = activeMcTypes?.map((type) => type.key) ?? [];
  const machinesOfType = (key: string | null) =>
    activeMachines.filter((machine) => machineTypeKey(machine.mcType, typeKeys) === key);
  const otherMachines = activeMcTypes ? machinesOfType(null) : [];
  /** Chosen machines that belong to no type: of no type, or no longer listed for the gate. */
  const otherChosen = (list: readonly string[] | null | undefined) =>
    (list ?? []).filter((mcNo) => !typeKeys.some((key) => machinesOfType(key).some((m) => m.mcNo === mcNo)));

  const selectGate = (rg: CapacityResourceGroup, gate: string) => {
    setResourceGroup(rg);
    setSelectedGate(gate);
  };

  const updateShift = (code: Shift, patch: Partial<ShiftConfig>) => {
    setConfigsByGroup((prev) => {
      if (!prev) return prev;
      const cur = prev[resourceGroup][activeGate];
      const next = { ...cur.shifts[code], ...patch };
      // Chosen machines never outnumber MC, nor a type its count: lowering one drops the last ones.
      const mcNos = activeMcTypes
        ? fitMcNosByType(next.mcNos, next.mcLines, activeMachines, next.mcTypes ?? Object.fromEntries(typeKeys.map((key) => [key, 0])))
        : fitMcNos(next.mcNos, next.mcLines);
      const fitted = { ...next, mcNos };
      return {
        ...prev,
        [resourceGroup]: {
          ...prev[resourceGroup],
          [activeGate]: { ...cur, shifts: { ...cur.shifts, [code]: fitted } },
        },
      };
    });
    setIsDirty(true);
  };

  const copyDayToNight = () => {
    const d = gateCfg.shifts.day;
    updateShift("night", {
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
    toast.success(`${activeGate}: Night now matches Day`);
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
    toast.success(`${targets.size === 1 ? [...targets][0] : `${targets.size} gates`} reset to Standard — remember to Save`);
  };

  // ---- Monthly Calendar paint logic ----
  const currentMonth = dayjs().startOf("month").add(monthOffset, "month");
  const daysInMonth = currentMonth.daysInMonth();
  const firstDayDow = currentMonth.day();
  const leadingEmptySlots = firstDayDow === 0 ? 6 : firstDayDow - 1;
  const trailingEmptySlots = (7 - ((leadingEmptySlots + daysInMonth) % 7)) % 7;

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
      ? activeGate
      : gateScope === "all"
      ? `All gates (${targetEntries.length})`
      : `All ${RESOURCE_GROUP_LABEL[gateScope]} (${targetEntries.length})`;

  /** AT-FIN counts lines: its Custom MC is a number of lines, and OT can be opened on some of them. */
  const countsLines = !isMultiGate && Object.prototype.hasOwnProperty.call(LINE_MP_GATES, activeGate);
  const countUnit = (n: number) => (countsLines ? (n === 1 ? "line" : "lines") : "MC");
  const actionWithOt = specialAction === "ot" || (specialAction === "mc" && customMcWithOt);
  /** Lines the chosen action gives the dates; the larger shift when both are edited (the other gets OT on all its lines). */
  const actionLines = specialAction === "mc" ? Math.max(0, Math.floor(customMcValue)) : Math.max(...targetShifts.map((s) => gateCfg.shifts[s].mcLines ?? 1));
  /** With one line, "all" and "some" are the same, so there is nothing to choose. */
  const canPickOtLines = countsLines && otLinesReady && actionWithOt && actionLines > 1;
  const someOt = canPickOtLines && otOnSomeLines;
  /** The MP groups OT lines can be given to: those of the plan, and those already stored. */
  const otGroups = !countsLines ? [] : [...new Set([
    ...(mpGroups?.[activeGate] ?? []),
    ...SHIFTS.flatMap((s) => Object.values(gateCfg.shifts[s].specialOtMp ?? {}).flatMap((groups) => Object.keys(groups).map(Number))),
  ])].sort((a, b) => a - b);
  const canPickOtMp = someOt && otMpReady && otGroups.length > 0;
  /** Lines per MP group as chosen, without the groups that get none; null leaves the groups to the plan (Auto). */
  const chosenOtMp = canPickOtMp && otByGroup
    ? Object.fromEntries(otGroups.map((mp) => [String(mp), otGroupLines[mp] ?? 0]).filter(([, lines]) => lines !== 0)) as Record<string, number>
    : null;
  const otLineTotal = chosenOtMp ? Object.values(chosenOtMp).reduce((sum, lines) => sum + lines, 0) : otLineCount;
  const otLinesErr = !someOt ? null : chosenOtMp ? otMpError(chosenOtMp, actionLines) : otLinesError(otLineCount, actionLines);
  /** What is stored for the OT lines of a shift with this many lines; nothing means every line. */
  const otToStore = (lines: number): { lines?: number; mp?: Record<string, number> } =>
    (someOt && otLineTotal < lines ? { lines: otLineTotal, ...(chosenOtMp ? { mp: chosenOtMp } : {}) } : {});

  const overrideCapMin = (otOn: boolean, mcOverride?: number): number | null => {
    const values = targetShifts.map((s) => shiftCapacityMin({ ...gateCfg.shifts[s], enabled: true }, s, activeGate, otOn, mcOverride, someOt && !otLinesErr ? otLineTotal : null));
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

  const otLinesFor = (date: string): { lines?: number; mp?: Record<string, number> } | "mix" => {
    const values = targetEntries.flatMap(({ resourceGroup: rg, gate: g }) =>
      targetShifts.map((s) => {
        const { specialOtLines, specialOtMp } = configsByGroup[rg][g].shifts[s];
        return { lines: specialOtLines?.[date], mp: specialOtMp?.[date] };
      })
    );
    return values.every((v) => otText(v.lines, v.mp) === otText(values[0].lines, values[0].mp)) ? values[0] : "mix";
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
          const specialOtLines = { ...(shifts[s].specialOtLines || {}) };
          const specialOtMp = { ...(shifts[s].specialOtMp || {}) };
          delete specialOtLines[date];
          delete specialOtMp[date];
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
          const ot = mode === "set" && special[date] === "ot" ? otToStore(specialMc[date] ?? shifts[s].mcLines ?? 1) : {};
          if (ot.lines !== undefined) specialOtLines[date] = ot.lines;
          if (ot.mp) specialOtMp[date] = ot.mp;
          shifts[s] = {
            ...shifts[s], specialDays: special, specialMc,
            specialOtLines: Object.keys(specialOtLines).length ? specialOtLines : undefined,
            specialOtMp: Object.keys(specialOtMp).length ? specialOtMp : undefined,
          };
        }
        next[rg][g] = { ...gate, shifts };
      }
      return next;
    });
    setIsDirty(true);
  };

  const startPaint = (date: string) => {
    // An invalid Custom MC count is shown under its field and is never painted
    if (specialAction === "mc" && customMcErr) return;
    if (otLinesErr) return;
    const curDay = overrideFor(date);
    const curMc = mcOverrideFor(date);
    const sameOtLines = !actionWithOt || targetEntries.every(({ resourceGroup: rg, gate: g }) => targetShifts.every((s) => {
      const shift = configsByGroup[rg][g].shifts[s];
      const ot = otToStore(specialAction === "mc" ? actionLines : shift.mcLines ?? 1);
      return otText(shift.specialOtLines?.[date], shift.specialOtMp?.[date]) === otText(ot.lines, ot.mp);
    }));
    const already = sameOtLines && (
      specialAction === "mc"
        ? curMc === Math.max(0, Math.floor(customMcValue)) && curDay === (customMcWithOt ? "ot" : "work")
        : specialAction !== "clear" && curDay === specialAction && curMc === undefined);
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
      for (const s of SHIFTS) {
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
      .map((s) => (isMultiGate ? `${g} ${SHIFT_NAME[s]}` : `${SHIFT_NAME[s]} shift`))
  );

  const handleSave = async () => {
    if (isSaving || !isDirty || !revision || !originalByGroup) return;
    // Field errors are shown in the dialog; the backend would refuse the same values
    if (errorsByGate.size > 0) return;
    await requirePlanner(async () => {
      setIsSaving(true);
      try {
        const gates = RESOURCE_GROUP_OPTIONS.flatMap((opt) => Object.values(configsByGroup[opt.id]));
        await saveCapacity(gates, revision, "ALL");
        toast.success("Capacity saved");
        closeAnimated(onSaved);
      } catch (error) {
        if (toApiFailure(error).code === "CAPACITY_VERSION_CONFLICT") setConflict(true);
        toast.error(toApiFailure(error).message, { duration: 6000 });
      } finally {
        setIsSaving(false);
      }
    });
  };

  const requestClose = async () => {
    if (isSaving || discardAskingRef.current) return;
    if (isDirty) {
      discardAskingRef.current = true;
      try {
        const ok = await confirm({
          variant: "delete",
          title: "Discard unsaved changes?",
          description: "The capacity changes you made will be lost. Nothing has been saved yet.",
          confirmText: "Discard",
          cancelText: "Keep editing",
        });
        if (!ok) return;
      } finally {
        discardAskingRef.current = false;
      }
    }
    closeAnimated();
  };

  keysRef.current = { save: () => void handleSave(), close: () => void requestClose(), resetOpen };

  const tabs: { id: TabId; label: string; Icon: typeof Gauge; count?: number }[] = [
    { id: "standard", label: "Standard Capacity", Icon: Gauge },
    { id: "special", label: "Special Days & Daily MC", Icon: CalendarDays, count: totalOverrideCount },
    { id: "table", label: "All Gates", Icon: Table2 },
  ];

  /* ---------------------------------------------------------------------------------------------
     Standard tab: one row per setting, Day and Night side by side.
     --------------------------------------------------------------------------------------------- */
  const settingRow = (
    label: string,
    cell: (code: Shift, shift: ShiftConfig) => React.ReactNode,
    opts: { keepActive?: boolean; error?: boolean } = {}
  ) => (
    <tr key={label} className="border-t border-slate-100">
      <th scope="row" className={`w-[34%] py-2.5 pl-5 pr-4 text-left align-middle text-[13px] font-medium ${opts.error ? ERROR_TEXT : "text-slate-800"}`}>
        {label}
      </th>
      {SHIFTS.map((code) => {
        const shift = gateCfg.shifts[code];
        const dim = !shift.enabled && !opts.keepActive;
        return (
          <td
            key={code}
            className={`border-l ${code === "night" ? "border-slate-300" : "border-slate-100"} px-4 py-2.5 align-middle transition-opacity ${dim ? "pointer-events-none opacity-40" : ""}`}
          >
            {cell(code, shift)}
          </td>
        );
      })}
    </tr>
  );

  const sectionRow = (title: string, extra?: React.ReactNode) => (
    <tr key={`section-${title}`} className="border-t border-slate-200 bg-slate-50/70">
      <th scope="colgroup" className="px-5 py-2 text-left text-[11px] font-semibold uppercase tracking-wider text-slate-500">
        {title}
      </th>
      <td className="border-l border-slate-100" />
      <td className="border-l border-slate-300 px-4 py-1.5 text-right">{extra}</td>
    </tr>
  );

  // The note behind the Working time heading. Shift length stays editable here.
  const shiftInfoNote = (
    <div ref={shiftInfoRef} className="relative inline-flex items-center gap-2 normal-case tracking-normal">
      {/* Shift length is edited only in the note, so its error is pointed out here */}
      {rowHasError("minPerShift") && !shiftInfoOpen && (
        <span className={`text-[11.5px] font-medium ${ERROR_TEXT}`}>Check shift length</span>
      )}
      <button
        type="button"
        aria-expanded={shiftInfoOpen}
        aria-haspopup="dialog"
        onClick={() => setShiftInfoOpen((o) => !o)}
        className={`inline-flex h-6 items-center gap-1 rounded-md px-2 text-[12px] font-medium transition-colors cursor-pointer ${
          workingTimeHasError
            ? `${ERROR_TEXT} ring-1 ring-red-600 hover:bg-red-50`
            : shiftInfoOpen
              ? "bg-indigo-50 text-indigo-700"
              : "text-slate-500 hover:bg-slate-200/70 hover:text-slate-800"
        }`}
      >
        <Pencil size={12} />
        Shift time
      </button>
      {shiftInfoOpen && (
        <div
          role="dialog"
          aria-label="Shift time"
          className="absolute right-0 top-full z-30 mt-1.5 w-[380px] rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-left font-normal shadow-lg"
        >
          <table className="w-full text-[12px] tabular-nums">
            <thead>
              <tr className="text-[11.5px] text-slate-500">
                <th className="pb-1 text-left font-medium" />
                {SHIFTS.map((code) => (
                  <th key={code} className="pb-1 text-left font-medium">
                    {SHIFT_NAME[code]}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              <tr>
                <td className={`py-1 pr-3 font-medium whitespace-nowrap align-top pt-2 ${rowHasError("minPerShift") ? ERROR_TEXT : "text-slate-700"}`}>Shift length</td>
                {SHIFTS.map((code) => (
                  <td key={code} className="py-1 pr-1.5 align-top">
                    <NumberInput
                      ariaLabel={`${SHIFT_NAME[code]} minutes per shift`}
                      value={gateCfg.shifts[code].minPerShift}
                      suffix="min"
                          compact
                      max={1440}
                      error={fieldError(code, "minPerShift")}
                      disabled={!gateCfg.shifts[code].enabled}
                      onChange={(raw) => {
                        const n = nonNegMin(raw);
                        if (n !== null) updateShift(code, { minPerShift: n });
                      }}
                    />
                  </td>
                ))}
              </tr>
              {BREAKS.map(({ label, flag, minKey }) => (
                <tr key={flag}>
                  <td className={`py-1 pr-3 font-medium whitespace-nowrap align-top pt-2 ${rowHasError(minKey) ? ERROR_TEXT : "text-slate-700"}`}>{label}</td>
                  {SHIFTS.map((code) => {
                    const shift = gateCfg.shifts[code];
                    return (
                      <td key={code} className="py-1 pr-1.5 align-top">
                        <div className={shift.enabled ? "" : "pointer-events-none opacity-40"}>
                          <NumberInput
                            ariaLabel={`${SHIFT_NAME[code]} ${label} minutes`}
                            value={shift[minKey]}
                            suffix="min"
                          compact
                            disabled={!shift[flag]}
                            error={fieldError(code, minKey)}
                            max={1440}
                            onChange={(raw) => {
                              const n = nonNegMin(raw);
                              if (n !== null) updateShift(code, { [minKey]: n } as Partial<ShiftConfig>);
                            }}
                          />
                        </div>
                      </td>
                    );
                  })}
                </tr>
              ))}
              <tr>
                <td className={`py-1 pr-3 font-medium whitespace-nowrap align-top pt-2 ${rowHasError("otMinutes") ? ERROR_TEXT : "text-slate-700"}`}>Default OT</td>
                {SHIFTS.map((code) => {
                  const shift = gateCfg.shifts[code];
                  return (
                    <td key={code} className="py-1 pr-1.5 align-top">
                      <div className={shift.enabled ? "" : "pointer-events-none opacity-40"}>
                        <NumberInput
                          ariaLabel={`${SHIFT_NAME[code]} OT minutes`}
                          value={shift.otMinutes}
                          suffix="min"
                          compact
                          error={fieldError(code, "otMinutes")}
                          disabled={!shift.otEnabled}
                          max={1440}
                          onChange={(raw) => {
                            const n = nonNegMin(raw);
                            if (n !== null) updateShift(code, { otMinutes: n });
                          }}
                        />
                      </div>
                    </td>
                  );
                })}
              </tr>
              <tr>
                <td className="py-1 pr-3 font-medium text-slate-700 whitespace-nowrap">Fixed deduction</td>
                {SHIFTS.map((code) => (
                  <td key={code} className="py-1 pr-1.5 text-slate-500">
                    − {SHIFT_FIXED_MIN[code]} min
                  </td>
                ))}
              </tr>
              <tr>
                <td className="py-1 pr-3 font-medium text-slate-700 whitespace-nowrap">{fieldLabels.netTime}</td>
                {SHIFTS.map((code) => {
                  const shift = gateCfg.shifts[code];
                  return (
                    <td key={code} className="py-1 pr-1.5 font-semibold text-slate-900">
                      {Math.max(0, shift.minPerShift - breaksOf(shift) - SHIFT_FIXED_MIN[code])} min
                    </td>
                  );
                })}
              </tr>
            </tbody>
          </table>
        </div>
      )}
    </div>
  );

  // A break is switched on/off in the table; its minutes are edited in the Shift time note.
  const breakRow = (label: string, flag: BreakFlag, minKey: BreakMinKey) =>
    settingRow(label, (code, shift) => (
      <div className="flex items-center gap-3">
        <input
          type="checkbox"
          aria-label={`${SHIFT_NAME[code]} ${label}`}
          checked={shift[flag]}
          onChange={(e) => updateShift(code, { [flag]: e.target.checked } as Partial<ShiftConfig>)}
          className="toggle toggle-sm toggle-primary"
        />
        <MinutesValue on={shift[flag]} minutes={shift[minKey]} error={fieldError(code, minKey)} />
      </div>
    ), { error: rowHasError(minKey) });

  const renderStandard = () => (
    <div className="flex min-h-0 flex-1 overflow-hidden tabular-nums">
      {/* Gate list */}
      <nav aria-label="Gates" className="w-[220px] shrink-0 overflow-y-auto border-r border-slate-200 bg-slate-50/60 py-3">
        {RESOURCE_GROUP_OPTIONS.map((opt) => {
          const gatesInGroup = gatesOfGroup(opt.id);
          if (gatesInGroup.length === 0) return null;
          return (
            <div key={opt.id} className="mb-3 last:mb-0">
              <div className="px-4 pb-1 text-[11px] font-semibold uppercase tracking-wider text-slate-600">{opt.label}</div>
              <ul className="space-y-px px-2">
                {gatesInGroup.map((g) => {
                  const isActive = resourceGroup === opt.id && activeGate === g;
                  const changed = changedKeys.has(`${opt.id}|${g}`);
                  const invalid = errorsByGate.has(`${opt.id}|${g}`);
                  return (
                    <li key={`${opt.id}-${g}`}>
                      <button
                        type="button"
                        aria-current={isActive ? "page" : undefined}
                        onClick={() => selectGate(opt.id, g)}
                        title={invalid ? "This gate has fields to fix" : undefined}
                        className={`group relative flex w-full items-center justify-between rounded-md px-2.5 py-1.5 text-[13px] transition-colors cursor-pointer ${
                          isActive
                            ? "bg-indigo-600 font-semibold text-white shadow-sm"
                            : `font-medium ${invalid ? ERROR_TEXT : "text-slate-900"} hover:bg-slate-200/70`
                        }`}
                      >
                        <span className="flex items-center gap-1.5">
                          {g}
                          {changed && (
                            <span title="Unsaved changes" className={`h-1.5 w-1.5 rounded-full ${isActive ? "bg-amber-300" : "bg-amber-500"}`} />
                          )}
                        </span>
                        <span className={`text-[11.5px] ${isActive ? "font-medium text-white/80" : "font-medium text-slate-600"}`}>
                          {shortCap(calcGateDayMin(configsByGroup[opt.id][g]))}
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            </div>
          );
        })}
      </nav>

      {/* Gate settings */}
      <div className="min-w-0 flex-1 overflow-y-auto bg-white">
        <div className="mx-auto max-w-[920px] space-y-5 px-6 py-5">
          {/* Gate header */}
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div>
              <div className="flex items-center gap-2">
                <h2 className="text-lg font-semibold text-slate-900">{activeGate}</h2>
                <span className="rounded-md bg-slate-100 px-1.5 py-0.5 text-[11px] font-medium text-slate-600">
                  {RESOURCE_GROUP_LABEL[resourceGroup]}
                </span>
                {changedKeys.has(`${resourceGroup}|${activeGate}`) && (
                  <span className="text-[12px] text-slate-500">
                    Edited
                  </span>
                )}
              </div>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={copyDayToNight}
                disabled={!shiftsDiffer}
                title={shiftsDiffer ? "Copy every Day setting to Night" : "Day and Night are already the same"}
                className={BTN_SECONDARY}
              >
                <Copy size={14} />
                Copy Day to Night
              </button>
            </div>
          </div>

          {/* KPIs: the same columns as the table below (Setting 34% | Day | Night). */}
          <dl className="grid grid-cols-[34%_1fr_1fr] divide-x divide-slate-200 rounded-lg border border-slate-200">
            {(
              [
                { label: "Capacity per day", Icon: Gauge, iconCls: "text-slate-400", minutes: activeCapMin, open: true, strong: true, pad: "px-5" },
                { label: "Day shift", Icon: Sun, iconCls: "text-amber-500", minutes: shiftCap("day"), open: dayCfg.enabled, strong: false, pad: "px-4" },
                { label: "Night shift", Icon: Moon, iconCls: "text-indigo-500", minutes: shiftCap("night"), open: nightCfg.enabled, strong: false, pad: "px-4" },
              ] as const
            ).map(({ label, Icon, iconCls, minutes, open, strong, pad }) => {
              const value = open ? formatMinutes(minutes) : "Off";
              // The same capacity in hours, small, next to the minutes.
              const hours = (min: number | null) =>
                open && min !== null ? <span className="ml-1.5 text-[11px] font-normal text-slate-400">{formatHours(min)}</span> : null;
              return (
                <div key={label} className={`${pad} py-3`}>
                  <dt className="flex items-center gap-1.5 text-[12px] text-slate-500">
                    <Icon size={13} className={iconCls} />
                    {label}
                  </dt>
                  <dd className={`mt-1 text-xl font-semibold tracking-tight ${strong ? "text-indigo-600" : "text-slate-900"}`}>{value}{hours(minutes)}</dd>
                </div>
              );
            })}
          </dl>

          {/* Settings table. No overflow-hidden: the machine dropdown opens over the rows below. */}
          <div className="rounded-lg border border-slate-200">
            <table className="w-full table-fixed text-[13px]">
              <thead>
                <tr className="bg-slate-50/70">
                  <th scope="col" className="w-[34%] rounded-tl-lg py-2.5 pl-5 pr-4 text-left text-[12px] font-medium text-slate-500">
                    Setting
                  </th>
                  {SHIFTS.map((code) => {
                    const shift = gateCfg.shifts[code];
                    const Icon = code === "day" ? Sun : Moon;
                    return (
                      <th key={code} scope="col" className={`border-l ${code === "night" ? "border-slate-300" : "border-slate-200"} px-4 py-2 text-left font-normal last:rounded-tr-lg`}>
                        <div className="flex items-center justify-between gap-2">
                          <span className="inline-flex items-center gap-1.5 text-[13px] font-semibold text-slate-800">
                            <Icon size={14} className={code === "day" ? "text-amber-500" : "text-indigo-500"} />
                            {SHIFT_NAME[code]} shift
                          </span>
                          <label className="inline-flex items-center gap-2 text-[12px] font-medium text-slate-600 cursor-pointer">
                            {shift.enabled ? "OPEN" : "OFF"}
                            <input
                              type="checkbox"
                              aria-label={`${SHIFT_NAME[code]} shift open`}
                              checked={shift.enabled}
                              onChange={(e) => updateShift(code, { enabled: e.target.checked })}
                              className="toggle toggle-sm toggle-primary"
                            />
                          </label>
                        </div>
                      </th>
                    );
                  })}
                </tr>
              </thead>
              <tbody>
                {sectionRow("Machines & manpower")}
                {/* A gate with machine types (AT-FVAC: Q, P) takes a count per type, and MC is their sum.
                    A type with machines in machines_classify takes its count from the machines chosen;
                    a type without any takes a typed count. */}
                {activeMcTypes?.map((type) => {
                  const typeMachines = machinesOfType(type.key);
                  const group = typeMachines.map((m) => m.mcNo);
                  if (typeMachines.length === 0) {
                    return settingRow(type.label, (code, shift) => (
                      <NumberInput
                        ariaLabel={`${SHIFT_NAME[code]} ${type.label}`}
                        value={shift.mcTypes?.[type.key] ?? null}
                        placeholder="0"
                        suffix="MC"
                        error={fieldError(code, `mcType:${type.key}`)}
                        onChange={(raw) => updateShift(code, withMcType(activeGate, shift.mcTypes, type.key, optionalInt(raw)))}
                      />
                    ), { error: rowHasError(`mcType:${type.key}`) });
                  }
                  // Sets the type's count to the machines of that type in the new list.
                  const pickType = (code: Shift, shift: ShiftConfig, mcNos: string[] | null) => {
                    const count = (mcNos ?? []).filter((mcNo) => group.includes(mcNo)).length;
                    const typed = withMcType(activeGate, shift.mcTypes, type.key, count);
                    updateShift(code, { ...typed, mcNos });
                  };
                  return settingRow(type.label, (code, shift) => (
                    <MachinePicker
                      machines={typeMachines}
                      value={(shift.mcNos ?? []).filter((mcNo) => group.includes(mcNo))}
                      mc={shift.mcTypes?.[type.key] ?? null}
                      onToggle={(mcNo) => pickType(code, shift, pickMcNo(shift.mcNos, mcNo))}
                      onClear={() => pickType(code, shift, (shift.mcNos ?? []).filter((mcNo) => !group.includes(mcNo)))}
                    />
                  ));
                })}
                {/* Machines whose type is neither, or chosen ones no longer listed: they take what is left of MC. */}
                {activeMcTypes &&
                  (otherMachines.length > 0 || SHIFTS.some((code) => otherChosen(gateCfg.shifts[code].mcNos).length > 0)) &&
                  settingRow("Other machines", (code, shift) => {
                    const chosen = otherChosen(shift.mcNos);
                    const room = mcSlotCount(shift.mcLines) - (shift.mcNos ?? []).length;
                    return (
                      <MachinePicker
                        machines={otherMachines}
                        value={chosen}
                        limit={chosen.length + Math.max(0, room)}
                        onToggle={(mcNo) =>
                          updateShift(code, { mcNos: toggleMcNoInGroup(shift.mcNos, mcNo, shift.mcLines, chosen, Infinity) })
                        }
                        onClear={() => updateShift(code, { mcNos: (shift.mcNos ?? []).filter((mcNo) => !chosen.includes(mcNo)) })}
                      />
                    );
                  })}
                {/* A gate without types: MC is the machines chosen, or a typed count when the gate has no machines. */}
                {!activeMcTypes &&
                  settingRow(fieldLabels.mc, (code, shift) =>
                    activeMachines.length > 0 ? (
                      <MachinePicker
                        machines={activeMachines}
                        value={shift.mcNos ?? []}
                        mc={shift.mcLines}
                        onToggle={(mcNo) => {
                          const mcNos = pickMcNo(shift.mcNos, mcNo);
                          updateShift(code, { mcNos, mcLines: (mcNos ?? []).length });
                        }}
                        onClear={() => updateShift(code, { mcNos: null, mcLines: 0 })}
                      />
                    ) : (
                      <NumberInput
                        ariaLabel={`${SHIFT_NAME[code]} MC`}
                        value={shift.mcLines}
                        placeholder="1"
                        suffix={fieldLabels.mcSuffix}
                        error={fieldError(code, "mcLines")}
                        onChange={(raw) => updateShift(code, { mcLines: optionalInt(raw) })}
                      />
                    ),
                    { error: activeMachines.length === 0 && rowHasError("mcLines") }
                  )}
                {fieldLabels.showManpower && settingRow(
                  fieldLabels.manpower,
                  (code, shift) => (
                    <NumberInput
                      ariaLabel={`${SHIFT_NAME[code]} manpower`}
                      value={shift.manpower}
                      placeholder="–"
                      suffix={fieldLabels.manpowerSuffix}
                      error={fieldError(code, "manpower")}
                      onChange={(raw) => updateShift(code, { manpower: optionalInt(raw) })}
                    />
                  ),
                  { error: rowHasError("manpower") }
                )}
                {/* The shift's capacity written out as the formula this gate uses (utils/capacityFormula.ts). */}
                {settingRow("Capacity per shift", (code, shift) => {
                  const line = capacityFormula(activeGate, shift, code);
                  const minutes = formulaLineMinutes(line);
                  return (
                    <span className="text-[12.5px] font-medium text-slate-700">
                      {line}
                      {minutes !== null && <span className="ml-1 text-[11px] font-normal text-slate-400">({formatHours(minutes)})</span>}
                    </span>
                  );
                })}

                {fixedShiftMin ? <>
                  {sectionRow("Working time")}
                  {settingRow("Time per line", () => (
                    <span className="text-[12.5px] font-medium text-slate-700">{fixedShiftMin.normal} min (OT {fixedShiftMin.ot} min)</span>
                  ))}
                </> : <>
                  {sectionRow("Working time", shiftInfoNote)}
                  {breakRow("Break 1", "break1", "break1Min")}
                  {breakRow("Break 2", "break2", "break2Min")}
                  {breakRow("Lunch", "lunch", "lunchMin")}
                </>}

                {sectionRow("Overtime")}
                {settingRow("Default OT", (code, shift) => (
                  <div className="flex items-center gap-3">
                    <input
                      type="checkbox"
                      aria-label={`${SHIFT_NAME[code]} default OT`}
                      checked={shift.otEnabled}
                      onChange={(e) => updateShift(code, { otEnabled: e.target.checked })}
                      className="toggle toggle-sm toggle-primary"
                    />
                    {/* OT minutes are edited in the Shift time note; AT-FIN's shift times are fixed. */}
                    {!fixedShiftMin && <MinutesValue on={shift.otEnabled} minutes={shift.otMinutes} error={fieldError(code, "otMinutes")} />}
                  </div>
                ), { error: rowHasError("otMinutes") })}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </div>
  );

  /* ---------------------------------------------------------------------------------------------
     Special Days & Daily MC tab: choose what to apply on the left, click or drag dates on the right.
     --------------------------------------------------------------------------------------------- */
  const actionItems: { id: SpecialAction; label: string; swatch: string | null; sub: string }[] = [
    { id: "mc", label: countsLines ? "Custom lines" : "Custom MC", swatch: STATUS_STYLE.mc.swatch, sub: isMultiGate ? `${targetEntries.length} gates` : formatMinutes(overrideCapMin(customMcWithOt, customMcValue)) },
    { id: "ot", label: "Open OT", swatch: STATUS_STYLE.ot.swatch, sub: isMultiGate ? `${targetEntries.length} gates` : formatMinutes(overrideCapMin(true)) },
    { id: "work", label: "Normal working day", swatch: STATUS_STYLE.work.swatch, sub: isMultiGate ? `${targetEntries.length} gates` : formatMinutes(overrideCapMin(false)) },
    { id: "off", label: "Day off", swatch: STATUS_STYLE.off.swatch, sub: "0 min" },
    { id: "clear", label: "Clear", swatch: null, sub: "Back to standard" },
  ];

  /** AT-FIN: which of the lines work OT on the dates. */
  const renderOtLines = () => canPickOtLines && (
    <div role="radiogroup" aria-label="Which lines work OT" className="space-y-1 px-3 pb-2.5 pl-[34px] text-[12px] text-slate-600">
      <label className="flex h-7 cursor-pointer items-center gap-2">
        <input type="radio" name="cap-ot-lines" checked={!otOnSomeLines} onChange={() => setOtOnSomeLines(false)} className="radio radio-xs radio-primary" />
        OT on all lines
      </label>
      <div className="flex min-h-8 items-start gap-2">
        <label className="flex h-8 cursor-pointer items-center gap-2 whitespace-nowrap">
          <input type="radio" name="cap-ot-lines" checked={otOnSomeLines} onChange={() => setOtOnSomeLines(true)} className="radio radio-xs radio-primary" />
          Some lines
        </label>
        {someOt && !canPickOtMp && (
          <NumberInput
            ariaLabel="Lines with OT"
            value={otLineCount}
            suffix={`of ${actionLines}`}
            error={otLinesErr}
            onChange={(raw) => {
              const n = Number(raw);
              if (Number.isFinite(n)) setOtLineCount(n);
            }}
          />
        )}
      </div>
      {canPickOtMp && (
        <div role="radiogroup" aria-label="Which MP groups work OT" className="space-y-1 pl-6">
          <div className="flex min-h-8 items-start gap-2">
            <label className="flex h-8 cursor-pointer items-center gap-2 whitespace-nowrap">
              <input type="radio" name="cap-ot-mp" checked={!otByGroup} onChange={() => setOtByGroup(false)} className="radio radio-xs radio-primary" />
              Auto
            </label>
            {!otByGroup && (
              <NumberInput
                ariaLabel="Lines with OT"
                value={otLineCount}
                suffix={`of ${actionLines}`}
                error={otLinesErr}
                onChange={(raw) => {
                  const n = Number(raw);
                  if (Number.isFinite(n)) setOtLineCount(n);
                }}
              />
            )}
          </div>
          <label className="flex h-7 cursor-pointer items-center gap-2">
            <input type="radio" name="cap-ot-mp" checked={otByGroup} onChange={() => setOtByGroup(true)} className="radio radio-xs radio-primary" />
            Choose MP group
          </label>
          {otByGroup && (
            <div className="space-y-1 pl-6">
              {otGroups.map((mp) => (
                <div key={mp} className="flex items-center gap-2">
                  <span className="w-10 font-semibold text-slate-700">MP {mp}</span>
                  <NumberInput
                    ariaLabel={`Lines with OT for MP ${mp}`}
                    value={otGroupLines[mp] ?? 0}
                    suffix={otGroupLines[mp] === 1 ? "line" : "lines"}
                    onChange={(raw) => {
                      const n = Number(raw);
                      if (Number.isFinite(n)) setOtGroupLines((prev) => ({ ...prev, [mp]: n }));
                    }}
                  />
                </div>
              ))}
              <p className={`leading-snug ${otLinesErr ? "font-semibold text-rose-600" : "text-slate-500"}`}>
                {otLinesErr ?? (otLineTotal === actionLines ? "That is every line, so all lines work OT." : `${otLineTotal} of ${actionLines} lines work OT.`)}
              </p>
            </div>
          )}
        </div>
      )}
      {someOt && !chosenOtMp && (
        <p className="leading-snug text-slate-500">
          OT goes to the lots longer than {GATE_SHIFT_MIN[activeGate]?.normal} min first. See which line in the day card.
        </p>
      )}
    </div>
  );

  const renderSpecial = () => (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden tabular-nums md:flex-row">
      {/* Controls */}
      <aside className="w-full shrink-0 space-y-5 overflow-y-auto border-b border-slate-200 bg-slate-50/60 p-5 md:w-[300px] md:border-b-0 md:border-r">
        <div className="space-y-1.5">
          <div className="text-[12px] font-medium text-slate-700">Apply to</div>
          <Dropdown
            ariaLabel="Apply to"
            value={gateScope}
            onChange={(v) => setGateScope(v as GateScope)}
            options={[
              { value: "gate", label: "One gate", hint: "1 gate" },
              ...RESOURCE_GROUP_OPTIONS.map((opt) => ({
                value: opt.id,
                label: `All ${opt.label}`,
                hint: `${gatesOfGroup(opt.id).length} gates`,
              })),
              { value: "all", label: "All gates", hint: `${allEntries.length} gates` },
            ]}
          />
          {gateScope === "gate" ? (
            <Dropdown
              ariaLabel="Gate"
              value={`${resourceGroup}|${activeGate}`}
              onChange={(v) => {
                const [rg, g] = v.split("|") as [CapacityResourceGroup, string];
                selectGate(rg, g);
                setCustomMcValue(configsByGroup[rg][g]?.shifts[overrideTarget === "night" ? "night" : "day"]?.mcLines ?? 1);
              }}
              options={RESOURCE_GROUP_OPTIONS.flatMap((opt) =>
                gatesOfGroup(opt.id).map((g) => ({
                  value: `${opt.id}|${g}`,
                  label: g,
                  group: opt.label,
                  hint: shortCap(calcGateDayMin(configsByGroup[opt.id][g])),
                }))
              )}
            />
          ) : (
            <p className="text-[12px] leading-relaxed text-slate-500">{targetEntries.map((e) => e.gate).join(", ")}</p>
          )}
        </div>

        <div className="space-y-1.5">
          <div className="text-[12px] font-medium text-slate-700">Shift</div>
          <div role="group" aria-label="Override target shift" className="grid grid-cols-3 gap-0.5 rounded-md bg-slate-200/60 p-0.5">
            {(
              [
                { id: "day" as OverrideTarget, label: "Day", Icon: Sun, iconCls: "text-amber-500" },
                { id: "night" as OverrideTarget, label: "Night", Icon: Moon, iconCls: "text-indigo-500" },
                { id: "both" as OverrideTarget, label: "Both", Icon: null, iconCls: "" },
              ] as const
            ).map((t) => (
              <button key={t.id} type="button" aria-pressed={overrideTarget === t.id} onClick={() => setOverrideTarget(t.id)} className={segBtn(overrideTarget === t.id)}>
                {t.Icon && <t.Icon size={13} className={t.iconCls} />}
                {t.label}
              </button>
            ))}
          </div>
          {offTargets.length > 0 && specialAction !== "off" && specialAction !== "clear" && (
            <p className="flex gap-1.5 text-[12px] leading-snug text-amber-700">
              <Info size={13} className="mt-px shrink-0" />
              <span>
                {offTargets.join(", ")} {offTargets.length === 1 ? "is" : "are"} off by default — opens on the chosen dates only.
              </span>
            </p>
          )}
        </div>

        <fieldset className="space-y-1.5">
          <legend className="mb-1.5 text-[12px] font-medium text-slate-700">Set dates to</legend>
          <div className="overflow-hidden rounded-md border border-slate-200 bg-white">
            {actionItems.map((item) => {
              const active = specialAction === item.id;
              return (
                <div key={item.id} className={`border-b border-slate-100 last:border-b-0 ${active ? "bg-indigo-50/60" : ""}`}>
                  <label className="flex cursor-pointer items-center gap-2.5 px-3 py-2.5 hover:bg-slate-50">
                    <input
                      type="radio"
                      name="cap-special-action"
                      checked={active}
                      onChange={() => {
                        if (item.id === "mc" && specialAction !== "mc") {
                          setCustomMcValue(gateCfg.shifts[overrideTarget === "night" ? "night" : "day"].mcLines ?? 1);
                        }
                        setSpecialAction(item.id);
                      }}
                      className="radio radio-xs radio-primary"
                    />
                    {item.swatch ? (
                      <span className={`h-2.5 w-2.5 shrink-0 rounded-sm ${item.swatch}`} />
                    ) : (
                      <RotateCcw size={11} className="shrink-0 text-slate-400" />
                    )}
                    <span className={`flex-1 text-[13px] ${active ? "font-semibold text-slate-900" : "text-slate-700"}`}>{item.label}</span>
                    <span className="text-[11.5px] text-slate-400">{item.sub}</span>
                  </label>
                  {item.id === "mc" && active && (
                    <div className="flex items-start justify-between gap-2 px-3 pb-2.5 pl-[34px]">
                      <NumberInput
                        ariaLabel={countsLines ? "Custom line count" : "Custom MC count"}
                        value={customMcValue}
                        suffix={countsLines ? "lines" : "MC"}
                        error={customMcErr}
                        onChange={(raw) => {
                          const n = Number(raw);
                          if (Number.isFinite(n)) setCustomMcValue(n);
                        }}
                      />
                      <label className="inline-flex h-8 cursor-pointer items-center gap-1.5 text-[12px] text-slate-600">
                        <input
                          type="checkbox"
                          checked={customMcWithOt}
                          onChange={(e) => setCustomMcWithOt(e.target.checked)}
                          className="checkbox checkbox-xs checkbox-primary"
                        />
                        With OT
                      </label>
                    </div>
                  )}
                  {active && renderOtLines()}
                </div>
              );
            })}
          </div>
        </fieldset>

        <p className="flex gap-1.5 rounded-md border border-slate-200 bg-white px-3 py-2.5 text-[12px] leading-relaxed text-slate-500">
          <Info size={13} className="mt-0.5 shrink-0 text-slate-400" />
          <span>
            Click a date to apply. Drag across dates to apply to a range. Click a date that already has it to remove it.
          </span>
        </p>
      </aside>

      {/* Calendar */}
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto bg-white p-5">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <button type="button" onClick={() => setMonthOffset(0)} disabled={monthOffset === 0} className={BTN_SECONDARY}>
              Today
            </button>
            <div className="flex items-center">
              <button
                type="button"
                onClick={() => setMonthOffset((m) => m - 1)}
                aria-label="Previous month"
                className="inline-flex h-8 w-8 items-center justify-center rounded-md text-slate-500 hover:bg-slate-100 hover:text-slate-900 cursor-pointer"
              >
                <ChevronLeft size={17} />
              </button>
              <button
                type="button"
                onClick={() => setMonthOffset((m) => m + 1)}
                aria-label="Next month"
                className="inline-flex h-8 w-8 items-center justify-center rounded-md text-slate-500 hover:bg-slate-100 hover:text-slate-900 cursor-pointer"
              >
                <ChevronRight size={17} />
              </button>
            </div>
            <h3 className="text-[17px] font-semibold text-slate-900">{currentMonth.format("MMMM YYYY")}</h3>
          </div>
          <div className="flex items-center gap-2 text-[12.5px] text-slate-500">
            <span className="font-semibold text-slate-800">{scopeLabel}</span>
            <span className="text-slate-300">·</span>
            <span>{overrideTarget === "both" ? "Both shifts" : `${SHIFT_NAME[overrideTarget]} shift`}</span>
            <span className="text-slate-300">·</span>
            <span>
              {monthOverrideCount} special date{monthOverrideCount === 1 ? "" : "s"}
            </span>
          </div>
        </div>

        {(calendarFailed || factoryCalendar === null) && (
          <div
            className={`mb-3 flex items-center gap-2 rounded-md px-3 py-2 text-[12px] ${
              calendarFailed ? "border border-amber-200 bg-amber-50 text-amber-800" : "text-slate-500"
            }`}
            title={calendarFailed ? "Could not load tbl_date for this month." : undefined}
          >
            {calendarFailed ? <AlertTriangle size={13} /> : <Loader2 size={13} className="animate-spin" />}
            {calendarFailed ? "Factory calendar unavailable — only Sundays are shown as holidays." : "Loading factory calendar…"}
          </div>
        )}

        <div className="select-none overflow-hidden rounded-lg border border-slate-200">
          <div className="grid grid-cols-7 border-b border-slate-200 bg-slate-50/70">
            {["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map((d) => (
              <span key={d} className={`px-2.5 py-2 text-[11.5px] font-medium ${d === "Sun" ? "text-rose-500" : "text-slate-500"}`}>
                {d}
              </span>
            ))}
          </div>
          <div className="grid grid-cols-7" onMouseLeave={() => (paintModeRef.current = null)}>
            {Array.from({ length: leadingEmptySlots }).map((_, i) => (
              <div key={`lead-${i}`} className="border-b border-r border-slate-100 bg-slate-50/50 [&:nth-child(7n)]:border-r-0" />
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
              const holidayLabel = SHIFTS.map((s) => `${SHIFT_NAME[s]} ${calOpen[s] ? "working" : "holiday"}`).join(", ");
              const isToday = date === dayjs().format("YYYY-MM-DD");
              const ov = overrideFor(date);
              const mcOv = mcOverrideFor(date);
              const hasCustomMc = mcOv !== undefined;
              const otOv = ov === "ot" ? otLinesFor(date) : {};
              const dayOv = isMultiGate ? undefined : dayCfg.specialDays[date];
              const nightOv = isMultiGate ? undefined : nightCfg.specialDays[date];
              const dayMc = isMultiGate ? undefined : dayCfg.specialMc?.[date];
              const nightMc = isMultiGate ? undefined : nightCfg.specialMc?.[date];

              const status: keyof typeof STATUS_STYLE | null =
                ov === "off"
                  ? "off"
                  : otOv === "mix"
                  ? "mix"
                  : hasCustomMc && mcOv !== "mix"
                  ? "mc"
                  : ov === "ot"
                  ? "ot"
                  : ov === "work"
                  ? "work"
                  : ov === "mix" || mcOv === "mix"
                  ? "mix"
                  : null;

              const badgeText = (() => {
                if (ov === "off") return "Off";
                if (hasCustomMc && mcOv !== "mix" && otOv !== "mix") {
                  return `${mcOv} ${countUnit(mcOv)}${ov === "ot" ? ` · OT${otOv.lines ? ` ${otOv.lines}` : ""}` : ""}`;
                }
                if (ov === "mix" || mcOv === "mix" || otOv === "mix") {
                  // Single gate in Both mode: show exact Day / Night values instead of "Mixed"
                  if (!isMultiGate && overrideTarget === "both") {
                    const fmtSide = (sh: ShiftConfig, s: Shift, dType: SpecialDay | undefined, mcVal: number | undefined) => {
                      if (!shiftRuns(sh.enabled, calOpen[s], dType)) return "Off";
                      const ot = dType === "ot" ? `+OT${sh.specialOtLines?.[date] ? ` ${sh.specialOtLines[date]}` : ""}` : "";
                      if (mcVal !== undefined) return `${mcVal}${ot}`;
                      if (ot) return `${sh.mcLines ?? 1}${ot}`;
                      return `${sh.mcLines ?? 1}`;
                    };
                    return `D ${fmtSide(dayCfg, "day", dayOv, dayMc)} · N ${fmtSide(nightCfg, "night", nightOv, nightMc)}`;
                  }
                  return "Mixed";
                }
                return ov === "ot" ? otText(otOv.lines, otOv.mp) : ov ? SPECIAL_LABEL[ov] : null;
              })();

              // Muted standard value on dates without a special day, when viewing a single gate
              const baseSubText = (() => {
                if (badgeText || isMultiGate) return null;
                if (overrideTarget === "both") {
                  const dRuns = shiftRuns(dayCfg.enabled, calOpen.day);
                  const nRuns = shiftRuns(nightCfg.enabled, calOpen.night);
                  if (!dRuns && !nRuns) return "Off";
                  const dMc = dayCfg.mcLines ?? 1;
                  const nMc = nightCfg.mcLines ?? 1;
                  if (dRuns && nRuns && dMc === nMc && dayCfg.otEnabled === nightCfg.otEnabled) {
                    return `${dMc} ${countUnit(dMc)}${dayCfg.otEnabled ? " · OT" : ""}`;
                  }
                  return `D ${dRuns ? dMc : "Off"} · N ${nRuns ? nMc : "Off"}`;
                }
                const sh = gateCfg.shifts[overrideTarget];
                if (!shiftRuns(sh.enabled, calOpen[overrideTarget])) return "Off";
                return `${sh.mcLines ?? 1} ${countUnit(sh.mcLines ?? 1)}${sh.otEnabled ? " · OT" : ""}`;
              })();

              return (
                <button
                  key={d}
                  type="button"
                  aria-label={`${date}${badgeText ? ` · ${badgeText}` : baseSubText ? ` · standard ${baseSubText}` : ""}${isHoliday ? " · holiday" : ""}`}
                  title={
                    isMultiGate
                      ? `${dateObj.format("ddd DD/MM")} · Calendar: ${holidayLabel}`
                      : `${dateObj.format("ddd DD/MM")} · Calendar: ${holidayLabel} · Day: ${dayMc !== undefined ? `${dayMc} ${countUnit(dayMc)} ` : ""}${dayOv === "ot" ? otText(dayCfg.specialOtLines?.[date], dayCfg.specialOtMp?.[date]) : dayOv ? SPECIAL_LABEL[dayOv] : "standard"} · Night: ${nightMc !== undefined ? `${nightMc} ${countUnit(nightMc)} ` : ""}${nightOv === "ot" ? otText(nightCfg.specialOtLines?.[date], nightCfg.specialOtMp?.[date]) : nightOv ? SPECIAL_LABEL[nightOv] : "standard"}`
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
                  className={`relative flex h-[78px] flex-col justify-between border-b border-r border-slate-100 p-2 text-left transition-colors cursor-pointer focus-visible:z-10 focus-visible:outline-2 focus-visible:outline-indigo-500 [&:nth-child(7n)]:border-r-0 ${
                    status === "off" ? "bg-slate-50" : isHoliday && !status ? "bg-rose-50/40 hover:bg-rose-50" : "bg-white hover:bg-slate-50"
                  }`}
                >
                  {status && <span aria-hidden className={`absolute inset-y-0 left-0 w-[3px] ${STATUS_STYLE[status].bar}`} />}
                  <span className="flex items-start justify-between gap-1">
                    <span
                      className={`inline-flex h-6 min-w-6 items-center justify-center rounded-full px-1 text-[12.5px] font-medium ${
                        isToday
                          ? "bg-indigo-600 text-white"
                          : status === "off"
                          ? "text-slate-400 line-through"
                          : isHoliday
                          ? "text-rose-600"
                          : "text-slate-800"
                      }`}
                    >
                      {d}
                    </span>
                    {isHoliday && (
                      // On a holiday with a special day, the date is opened by it (except Off).
                      <span className="mt-1 text-[10px] font-medium text-rose-500">{badgeText && status !== "off" ? "Holiday · opened" : "Holiday"}</span>
                    )}
                  </span>
                  {badgeText && status ? (
                    <span className={`max-w-full self-start truncate rounded px-1.5 py-0.5 text-[11px] font-semibold leading-tight ${STATUS_STYLE[status].pill}`}>
                      {badgeText}
                    </span>
                  ) : baseSubText ? (
                    <span className={`truncate text-[11px] ${isHoliday ? "text-rose-400" : "text-slate-400"}`}>{baseSubText}</span>
                  ) : (
                    <span />
                  )}
                </button>
              );
            })}
            {Array.from({ length: trailingEmptySlots }).map((_, i) => (
              <div key={`trail-${i}`} className="border-b border-r border-slate-100 bg-slate-50/50 [&:nth-child(7n)]:border-r-0" />
            ))}
          </div>
        </div>

        <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-[12px] text-slate-500">
          {(
            [
              { key: "mc", label: countsLines ? "Custom lines" : "Custom MC" },
              { key: "ot", label: "OT" },
              { key: "work", label: "Normal" },
              { key: "off", label: "Off" },
            ] as const
          ).map(({ key, label }) => (
            <span key={key} className="inline-flex items-center gap-1.5">
              <span className={`h-2.5 w-2.5 rounded-sm ${STATUS_STYLE[key].swatch}`} />
              {label}
            </span>
          ))}
          <span className="inline-flex items-center gap-1.5" title="Holiday in the factory calendar (tbl_date)">
            <span className="h-2.5 w-2.5 rounded-sm bg-rose-200" />
            Holiday
          </span>
          {(overrideTarget === "both" || isMultiGate) && (
            <span className="inline-flex items-center gap-1.5">
              <span className={`h-2.5 w-2.5 rounded-sm ${STATUS_STYLE.mix.swatch}`} />
              Mixed
            </span>
          )}
        </div>
      </div>
    </div>
  );

  /* ---------------------------------------------------------------------------------------------
     All Gates tab: standard overview + every special date.
     --------------------------------------------------------------------------------------------- */
  const renderTable = () => {
    type OverrideItem = {
      resourceGroup: CapacityResourceGroup;
      gate: string;
      date: string;
      shift: Shift;
      dayType?: SpecialDay;
      mc?: number;
      otLines?: number;
      otMp?: Record<string, number>;
      effectiveMin: number | null;
    };

    const allOverrides: OverrideItem[] = [];
    for (const { resourceGroup: rg, gate } of allEntries) {
      const gCfg = configsByGroup[rg][gate];
      for (const s of SHIFTS) {
        const sh = gCfg.shifts[s];
        const dates = new Set([...Object.keys(sh.specialDays || {}), ...Object.keys(sh.specialMc || {})]);
        for (const date of dates) {
          const dayType = sh.specialDays?.[date];
          const mc = sh.specialMc?.[date];
          const otLines = sh.specialOtLines?.[date];
          const effectiveMin =
            dayType === "off"
              ? 0
              : shiftCapacityMin({ ...sh, enabled: true }, s, gate, dayType === "ot" ? true : dayType === "work" ? false : sh.otEnabled, mc, otLines);
          allOverrides.push({ resourceGroup: rg, gate, date, shift: s, dayType, mc, otLines, otMp: sh.specialOtMp?.[date], effectiveMin });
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
        const nextOtLines = { ...(curShift.specialOtLines || {}) };
        const nextOtMp = { ...(curShift.specialOtMp || {}) };
        delete nextOtLines[item.date];
        delete nextOtMp[item.date];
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
                [item.shift]: {
                  ...curShift, specialDays: nextDays, specialMc: nextMc,
                  specialOtLines: Object.keys(nextOtLines).length ? nextOtLines : undefined,
                  specialOtMp: Object.keys(nextOtMp).length ? nextOtMp : undefined,
                },
              },
            },
          },
        };
      });
      setIsDirty(true);
    };

    const openOnCalendar = (it: OverrideItem) => {
      selectGate(it.resourceGroup, it.gate);
      setGateScope("gate");
      setOverrideTarget(it.shift);
      setMonthOffset(dayjs(it.date).startOf("month").diff(dayjs().startOf("month"), "month"));
      setActiveTab("special");
    };

    const itemStatus = (it: OverrideItem): keyof typeof STATUS_STYLE =>
      it.dayType === "off" ? "off" : it.mc !== undefined ? "mc" : it.dayType === "ot" ? "ot" : "work";
    const itemLabel = (it: OverrideItem) =>
      it.dayType === "off" ? "Day off" : it.mc !== undefined ? `${it.mc} MC${it.dayType === "ot" ? ` · ${otText(it.otLines, it.otMp)}` : ""}`
        : it.dayType === "ot" ? otText(it.otLines, it.otMp) : it.dayType ? SPECIAL_LABEL[it.dayType] : "Custom";

    const baseMc = (code: Shift) =>
      allEntries.reduce((sum, { resourceGroup: rg, gate }) => {
        const s = configsByGroup[rg][gate].shifts[code];
        return sum + (s.enabled ? (s.mcLines ?? 1) : 0);
      }, 0);

    const th = "px-3 py-2 text-[11.5px] font-medium text-slate-500";
    const otBadge = (shift: ShiftConfig) =>
      shift.enabled && shift.otEnabled ? (
        <span className={`inline-block rounded px-1.5 py-0.5 text-[10.5px] font-semibold leading-none ${STATUS_STYLE.ot.pill}`}>OT</span>
      ) : (
        <span className="text-slate-300">—</span>
      );

    return (
      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-hidden p-5 tabular-nums">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="inline-flex items-center gap-0.5 rounded-md bg-slate-100 p-0.5">
            <button type="button" aria-pressed={summaryMode === "standard"} onClick={() => setSummaryMode("standard")} className={segBtn(summaryMode === "standard")}>
              Standard
              <span className="text-slate-400">{allEntries.length}</span>
            </button>
            <button type="button" aria-pressed={summaryMode === "overrides"} onClick={() => setSummaryMode("overrides")} className={segBtn(summaryMode === "overrides")}>
              Special dates
              <span className={allOverrides.length > 0 ? "text-indigo-600" : "text-slate-400"}>{allOverrides.length}</span>
            </button>
          </div>
          <div className="flex items-center gap-4 text-[12.5px] text-slate-500">
            <span className="inline-flex items-center gap-1.5">
              <Sun size={13} className="text-amber-500" /> Day MC <strong className="font-semibold text-slate-900">{baseMc("day")}</strong>
            </span>
            <span className="inline-flex items-center gap-1.5">
              <Moon size={13} className="text-indigo-500" /> Night MC <strong className="font-semibold text-slate-900">{baseMc("night")}</strong>
            </span>
          </div>
        </div>

        {summaryMode === "standard" && (
          <div className="min-h-0 flex-1 overflow-auto rounded-lg border border-slate-200">
            <table className="w-full border-collapse text-[13px]">
              <thead className="sticky top-0 z-10 bg-slate-50">
                <tr className="border-b border-slate-200">
                  <th rowSpan={2} className={`${th} w-[130px] pl-4 text-left`}>
                    Gate
                  </th>
                  <th colSpan={4} className={`${th} border-l border-slate-200 text-center`}>
                    <span className="inline-flex items-center gap-1 font-semibold text-slate-700">
                      <Sun size={12} className="text-amber-500" /> Day shift
                    </span>
                  </th>
                  <th colSpan={4} className={`${th} border-l border-slate-200 text-center`}>
                    <span className="inline-flex items-center gap-1 font-semibold text-slate-700">
                      <Moon size={12} className="text-indigo-500" /> Night shift
                    </span>
                  </th>
                  <th rowSpan={2} className={`${th} w-[120px] border-l border-slate-200 text-right`}>
                    Capacity / day
                  </th>
                  <th rowSpan={2} className={`${th} min-w-[170px] border-l border-slate-200 pr-4 text-left`}>
                    Special dates
                  </th>
                </tr>
                <tr className="border-b border-slate-200">
                  {SHIFTS.map((code) => (
                    <React.Fragment key={code}>
                      <th className={`${th} w-[60px] border-l border-slate-200 text-right`}>MC</th>
                      <th className={`${th} w-[48px] text-right`} title="Manpower">
                        MP
                      </th>
                      <th className={`${th} w-[52px] text-center`}>OT</th>
                      <th className={`${th} w-[96px] text-right`}>Capacity</th>
                    </React.Fragment>
                  ))}
                </tr>
              </thead>
              <tbody>
                {RESOURCE_GROUP_OPTIONS.map((opt) => {
                  const gatesInGroup = gatesOfGroup(opt.id);
                  if (gatesInGroup.length === 0) return null;
                  return (
                    <React.Fragment key={opt.id}>
                      <tr className="border-b border-slate-200 bg-slate-50/60">
                        <td colSpan={11} className="px-4 py-1.5 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                          {opt.label}
                        </td>
                      </tr>
                      {gatesInGroup.map((gateName) => {
                        const g = configsByGroup[opt.id][gateName];
                        const gateItems = allOverrides.filter((it) => it.resourceGroup === opt.id && it.gate === gateName);
                        const changed = changedKeys.has(`${opt.id}|${gateName}`);
                        return (
                          <tr
                            key={`${opt.id}-${gateName}`}
                            onClick={() => {
                              selectGate(opt.id, gateName);
                              setActiveTab("standard");
                            }}
                            title="Open in Standard Capacity"
                            className="group cursor-pointer border-b border-slate-100 transition-colors last:border-b-0 hover:bg-slate-50"
                          >
                            <td className="whitespace-nowrap py-2.5 pl-4 pr-3 font-semibold text-slate-900 group-hover:text-indigo-600">
                              <span className="inline-flex items-center gap-1.5">
                                {gateName}
                                {changed && <span title="Unsaved changes" className="h-1.5 w-1.5 rounded-full bg-amber-500" />}
                              </span>
                            </td>
                            {SHIFTS.map((code) => {
                              const s = g.shifts[code];
                              return (
                                <React.Fragment key={code}>
                                  <td className="whitespace-nowrap border-l border-slate-100 px-3 py-2.5 text-right font-semibold text-slate-800">
                                    {s.enabled ? <McCount gate={gateName} shift={s} /> : <span className="font-normal text-slate-400">Off</span>}
                                  </td>
                                  <td className="whitespace-nowrap px-3 py-2.5 text-right text-slate-700">
                                    <Manpower gate={gateName} shift={s} />
                                  </td>
                                  <td className="whitespace-nowrap px-3 py-2.5 text-center">{otBadge(s)}</td>
                                  <td className="whitespace-nowrap px-3 py-2.5 text-right text-slate-600">
                                    {s.enabled ? formatMinutes(shiftCapacityMin(s, code, gateName, s.otEnabled)) : <span className="text-slate-300">0 min</span>}
                                  </td>
                                </React.Fragment>
                              );
                            })}
                            <td className="whitespace-nowrap border-l border-slate-100 px-3 py-2.5 text-right font-semibold text-indigo-600">
                              {formatMinutes(calcGateDayMin(g))}
                            </td>
                            <td className="border-l border-slate-100 py-2 pl-3 pr-4" onClick={(e) => e.stopPropagation()}>
                              {gateItems.length === 0 ? (
                                <span className="text-slate-300">—</span>
                              ) : (
                                <div className="flex flex-wrap items-center gap-1">
                                  {gateItems.slice(0, 2).map((it) => (
                                    <button
                                      key={`${it.date}-${it.shift}`}
                                      type="button"
                                      onClick={() => openOnCalendar(it)}
                                      className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-medium hover:opacity-80 cursor-pointer ${STATUS_STYLE[itemStatus(it)].pill}`}
                                    >
                                      <span>{dayjs(it.date).format("DD/MM")}</span>
                                      <span className="opacity-60">{it.shift === "day" ? "D" : "N"}</span>
                                      <span>{itemLabel(it)}</span>
                                    </button>
                                  ))}
                                  {gateItems.length > 2 && (
                                    <button
                                      type="button"
                                      onClick={() => setSummaryMode("overrides")}
                                      className="rounded px-1.5 py-0.5 text-[11px] font-medium text-slate-500 hover:bg-slate-100 hover:text-slate-900 cursor-pointer"
                                    >
                                      +{gateItems.length - 2} more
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

        {summaryMode === "overrides" &&
          (allOverrides.length === 0 ? (
            <div className="flex flex-1 flex-col items-center justify-center rounded-lg border border-dashed border-slate-300 py-12 text-center">
              <CalendarDays size={22} className="text-slate-300" />
              <div className="mt-2 text-[14px] font-semibold text-slate-700">No special dates</div>
              <div className="mt-1 text-[12.5px] text-slate-500">Every date uses each gate&apos;s standard capacity.</div>
              <button type="button" onClick={() => setActiveTab("special")} className={`${BTN_PRIMARY} mt-4`}>
                <CalendarDays size={14} />
                Set Special Days & Daily MC
              </button>
            </div>
          ) : (
            <div className="min-h-0 flex-1 overflow-auto rounded-lg border border-slate-200">
              <table className="w-full border-collapse text-[13px]">
                <thead className="sticky top-0 z-10 bg-slate-50">
                  <tr className="border-b border-slate-200">
                    <th className={`${th} pl-4 text-left`}>Date</th>
                    <th className={`${th} text-left`}>Gate</th>
                    <th className={`${th} text-left`}>Shift</th>
                    <th className={`${th} text-left`}>Setting</th>
                    <th className={`${th} text-right`}>Shift capacity</th>
                    <th className={`${th} w-28 pr-4 text-right`}>
                      <span className="sr-only">Actions</span>
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {allOverrides.map((it) => (
                    <tr key={`${it.resourceGroup}-${it.gate}-${it.date}-${it.shift}`} className="group hover:bg-slate-50">
                      <td className="whitespace-nowrap py-2.5 pl-4 pr-3 font-medium text-slate-800">
                        {dayjs(it.date).format("DD MMM YYYY")} <span className="font-normal text-slate-400">{dayjs(it.date).format("ddd")}</span>
                      </td>
                      <td className="whitespace-nowrap px-3 py-2.5">
                        <span className="font-semibold text-slate-900">{it.gate}</span>
                        <span className="ml-1.5 text-[11.5px] text-slate-400">{RESOURCE_GROUP_LABEL[it.resourceGroup]}</span>
                      </td>
                      <td className="whitespace-nowrap px-3 py-2.5 text-slate-700">
                        <span className="inline-flex items-center gap-1.5">
                          {it.shift === "day" ? <Sun size={13} className="text-amber-500" /> : <Moon size={13} className="text-indigo-500" />}
                          {SHIFT_NAME[it.shift]}
                        </span>
                      </td>
                      <td className="whitespace-nowrap px-3 py-2.5">
                        <span className={`inline-block rounded px-1.5 py-0.5 text-[11.5px] font-semibold ${STATUS_STYLE[itemStatus(it)].pill}`}>{itemLabel(it)}</span>
                      </td>
                      <td className="whitespace-nowrap px-3 py-2.5 text-right font-semibold text-slate-800">
                        {it.dayType === "off" ? "0 min" : formatMinutes(it.effectiveMin)}
                      </td>
                      <td className="whitespace-nowrap py-2.5 pl-3 pr-4 text-right">
                        <div className="inline-flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => openOnCalendar(it)}
                            className="rounded px-2 py-1 text-[12px] font-medium text-slate-600 hover:bg-slate-100 hover:text-slate-900 cursor-pointer"
                          >
                            Edit
                          </button>
                          <button
                            type="button"
                            onClick={() => clearSingleOverride(it)}
                            title="Remove this special date"
                            className="rounded px-2 py-1 text-[12px] font-medium text-slate-500 hover:bg-rose-50 hover:text-rose-700 cursor-pointer"
                          >
                            Remove
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ))}
      </div>
    );
  };

  return (
    <div
      className={`planning-summary-gate fixed inset-0 z-50 flex items-center justify-center bg-slate-950/40 p-3 sm:p-6 ${closing ? "cap-backdrop-out" : "cap-backdrop-in"}`}
      style={DIALOG_VARS}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) void requestClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Capacity Configuration"
        className={`flex h-[min(860px,94vh)] w-full max-w-[1240px] flex-col overflow-hidden rounded-xl border border-slate-200 bg-white text-slate-800 shadow-2xl ${closing ? "cap-dialog-out" : "cap-dialog-in"}`}
      >
        {/* Header */}
        <header className="shrink-0 border-b border-slate-200 bg-white">
          <div className="flex items-center justify-between gap-3 px-5 pt-4">
            <div className="flex min-w-0 items-center gap-3">
              <div className="flex h-9 w-9 items-center justify-center rounded-lg border border-slate-200 bg-slate-50 text-slate-600">
                <Sliders size={16} />
              </div>
              <h1 className="min-w-0 text-[18px] font-semibold leading-tight text-slate-900">Capacity Configuration</h1>
            </div>
            <button
              type="button"
              onClick={() => void requestClose()}
              aria-label="Close"
              title="Close (Esc)"
              className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-slate-400 hover:bg-slate-100 hover:text-slate-700 cursor-pointer"
            >
              <X size={17} />
            </button>
          </div>
          <div role="tablist" aria-label="Capacity sections" className="mt-3 flex gap-5 px-5">
            {tabs.map(({ id, label, Icon, count }) => {
              const active = activeTab === id;
              return (
                <button
                  key={id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setActiveTab(id)}
                  className={`-mb-px inline-flex items-center gap-1.5 border-b-2 pb-2.5 pt-1 text-[13px] font-medium transition-colors cursor-pointer ${
                    active ? "border-indigo-600 text-slate-900" : "border-transparent text-slate-500 hover:border-slate-300 hover:text-slate-800"
                  }`}
                >
                  <Icon size={14} className={active ? "text-indigo-600" : ""} />
                  {label}
                  {count !== undefined && count > 0 && (
                    <span className="rounded-full bg-slate-100 px-1.5 py-px text-[11px] font-medium text-slate-600 tabular-nums">{count}</span>
                  )}
                </button>
              );
            })}
          </div>
        </header>

        {conflict && (
          <div role="alert" className="flex shrink-0 items-center justify-between gap-3 border-b border-amber-200 bg-amber-50 px-5 py-2.5 text-[12.5px] text-amber-900">
            <span className="inline-flex items-center gap-2">
              <AlertTriangle size={14} className="shrink-0" />
              มีผู้ใช้บันทึก Capacity ใหม่แล้ว กรุณาโหลดค่าล่าสุดก่อนแก้ไขอีกครั้ง
            </span>
            <button type="button" disabled={isSaving} className={BTN_SECONDARY} onClick={() => void loadAllConfigs()}>
              โหลดค่าล่าสุด
            </button>
          </div>
        )}

        {activeTab === "standard" && renderStandard()}
        {activeTab === "special" && renderSpecial()}
        {activeTab === "table" && renderTable()}

        {/* Footer */}
        <footer className="flex shrink-0 items-center justify-between gap-3 border-t border-slate-200 bg-slate-50/70 px-5 py-3">
          <div className="flex items-center gap-3">
            {/* Resets the gate chosen in the Standard tab, so it shows there only. */}
            {activeTab === "standard" && (
              <button
                type="button"
                onClick={() => setResetOpen(true)}
                disabled={!activeStandard}
                title={activeStandard ? `${activeGate} standard: ${activeStandard}, Day and Night` : "No Standard Machines are set for this gate yet"}
                className={BTN_SECONDARY}
              >
                <RotateCcw size={14} />
                Reset to Standard
              </button>
            )}
            {/* Field errors block Save; the gate list marks the gates in red. */}
            {gatesWithErrors.length > 0 ? (
              <span role="alert" className={`text-[12.5px] font-medium ${ERROR_TEXT}`}>
                Fix the fields in red before saving: {gatesWithErrors.join(", ")}
              </span>
            ) : isDirty && (
              <span className="text-[12.5px] text-slate-500">
                Unsaved changes
                {changedKeys.size > 0 && ` · ${changedKeys.size} gate${changedKeys.size === 1 ? "" : "s"}`}
              </span>
            )}
          </div>
          <div className="flex items-center gap-2">
            <button type="button" onClick={() => void requestClose()} disabled={isSaving} className={BTN_SECONDARY}>
              Cancel
            </button>
            <button type="button" onClick={() => void handleSave()} disabled={!isDirty || isSaving || errorsByGate.size > 0} title="Save (Ctrl+S)" className={BTN_PRIMARY}>
              {isSaving && <Loader2 size={14} className="animate-spin" />}
              {isSaving ? "Saving…" : "Save changes"}
            </button>
          </div>
        </footer>
      </div>

      {resetOpen && activeStandard && (
        <div
          className="cap-backdrop-in fixed inset-0 z-[60] flex items-center justify-center bg-slate-950/30 p-4"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setResetOpen(false);
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label={`Reset ${activeGate} to Standard Machines`}
            className="cap-dialog-in flex w-full max-w-[520px] flex-col gap-4 rounded-xl border border-slate-200 bg-white p-5 text-slate-800 shadow-2xl tabular-nums"
          >
            <div className="flex items-start gap-3">
              <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-slate-200 bg-slate-50 text-slate-600">
                <RotateCcw size={16} />
              </div>
              <div>
                <div className="text-[15px] font-semibold text-slate-900">Reset {activeGate} to Standard Machines?</div>
                <div className="mt-1 text-[12.5px] text-slate-500">
                  Day and Night: {activeStandard}, {fixedShiftMin ? `${fixedShiftMin.normal} min a line` : "540 min shift, breaks 10 + 10 + lunch 45 min"}, OT closed.
                </div>
              </div>
            </div>

            {activeChanges.length === 0 ? (
              <div className="rounded-md bg-slate-50 px-3 py-2.5 text-[12.5px] text-slate-500">{activeGate} is already at its standard.</div>
            ) : (
              <div className="max-h-[260px] overflow-y-auto rounded-md border border-slate-200">
                <table className="w-full text-[12.5px]">
                  <thead className="sticky top-0 bg-slate-50 text-[11.5px] text-slate-500">
                    <tr>
                      <th className="px-3 py-1.5 text-left font-medium">Shift</th>
                      <th className="px-3 py-1.5 text-left font-medium">Setting</th>
                      <th className="px-3 py-1.5 text-right font-medium">Now</th>
                      <th className="px-3 py-1.5 text-right font-medium">Standard</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {activeChanges.map((change) => (
                      <tr key={`${change.shift}-${change.label}`}>
                        <td className="px-3 py-1.5 text-slate-500">{change.shift === "day" ? "Day" : "Night"}</td>
                        <td className="px-3 py-1.5 font-medium text-slate-700">{change.label}</td>
                        <td className="px-3 py-1.5 text-right text-slate-400 line-through">{change.from}</td>
                        <td className="px-3 py-1.5 text-right font-semibold text-slate-900">{change.to}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {activeChanges.length > 0 && (
              <div className="flex items-center justify-between rounded-md bg-slate-50 px-3 py-2 text-[12.5px]">
                <span className="font-medium text-slate-600">Capacity per day</span>
                <span>
                  <span className="text-slate-400">{formatMinutes(activeCapMin)}</span>
                  <span className="mx-1.5 text-slate-300">→</span>
                  <span className="font-semibold text-indigo-600">{formatMinutes(calcGateDayMin(resetGateToStandard(gateCfg)))}</span>
                </span>
              </div>
            )}

            <div className="text-[12px] text-slate-500">
              Special Days & Daily MC stay as they are. Nothing is stored until you press Save; Cancel discards it.
            </div>

            <div className="flex flex-wrap items-center justify-end gap-2">
              <button type="button" onClick={() => setResetOpen(false)} className={BTN_SECONDARY}>
                Cancel
              </button>
              <button
                type="button"
                onClick={() => resetToStandard(gatesOffStandard)}
                disabled={gatesOffStandard.length === 0}
                title={gatesOffStandard.length ? `Resets every gate not at its standard: ${gatesOffStandard.join(", ")}` : "Every gate is at its standard"}
                className={BTN_SECONDARY}
              >
                Reset all gates ({gatesOffStandard.length})
              </button>
              <button type="button" onClick={() => resetToStandard([activeGate])} disabled={activeChanges.length === 0} className={BTN_PRIMARY}>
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
      {types && <span className="ml-1 text-[11px] font-normal text-slate-400">({types})</span>}
    </>
  );
};

/** Manpower of a shift in the All Gates table: bold where capacity counts it (MANPOWER_GATES, MANPOWER_ONLY_GATES), muted
 *  where it is for information only. */
const Manpower: React.FC<{ gate: string; shift: ShiftConfig }> = ({ gate, shift }) => {
  if (!shift.enabled || shift.manpower === null) return <span className="text-slate-300">—</span>;
  // AT-FIN (LINE_MP_GATES) counts its people as the limit on the lines a shift opens.
  return MANPOWER_GATES.has(gate) || MANPOWER_ONLY_GATES.has(gate) || Object.prototype.hasOwnProperty.call(LINE_MP_GATES, gate) ? (
    <span className="font-semibold text-slate-800">{shift.manpower}</span>
  ) : (
    <span className="text-slate-500">{shift.manpower}</span>
  );
};

/** Compact numeric input with a unit suffix, the same height as the other controls. */
const NumberInput: React.FC<{
  ariaLabel: string;
  value: number | null;
  placeholder?: string;
  suffix?: string;
  max?: number;
  /** Shown but computed elsewhere, e.g. MC as the sum of machine types. */
  readOnly?: boolean;
  disabled?: boolean;
  /** Smaller field, for the Shift time note. */
  compact?: boolean;
  onChange: (value: string) => void;
  /** Shown in red under the field, with a red border (utils/capacityValidation.ts). */
  error?: string | null;
}> = ({ ariaLabel, value, placeholder, suffix, max, readOnly = false, disabled = false, compact = false, onChange, error = null }) => {
  const errorId = useId();
  return (
    <span className="inline-flex flex-col items-start gap-0.5 align-middle">
      <span
        className={`inline-flex shrink-0 items-center rounded-md border transition-colors ${compact ? "h-7 w-[96px] px-2" : "h-8 w-[112px] px-2.5"} ${
          readOnly || disabled
            ? "border-slate-200 bg-slate-50"
            : error
              ? "border-red-600 bg-white shadow-xs focus-within:ring-2 focus-within:ring-red-600/20"
              : "border-slate-300 bg-white shadow-xs focus-within:border-indigo-500 focus-within:ring-2 focus-within:ring-indigo-500/20 hover:border-slate-400"
        } ${disabled ? "opacity-50" : ""}`}
      >
        <input
          type="number"
          min={0}
          max={max}
          aria-label={ariaLabel}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? errorId : undefined}
          placeholder={placeholder}
          value={value ?? ""}
          readOnly={readOnly}
          disabled={disabled}
          tabIndex={readOnly ? -1 : undefined}
          // A click selects the number, so typing replaces it; a cleared field shows 0, which must not leave "01".
          onFocus={(e) => e.target.select()}
          onChange={(e) => {
            e.target.value = e.target.value.replace(/^0+(?=\d)/, "");
            onChange(e.target.value);
          }}
          className="w-full min-w-0 bg-transparent text-right text-[13px] font-medium text-slate-900 outline-none placeholder:text-slate-400 disabled:cursor-not-allowed"
        />
        {suffix && <span className="ml-1.5 shrink-0 text-[12px] text-slate-400">{suffix}</span>}
      </span>
      {error && (
        <span id={errorId} role="alert" className={`${compact ? "max-w-[120px]" : "max-w-[200px]"} text-[11px] font-medium leading-tight ${ERROR_TEXT}`}>
          {error}
        </span>
      )}
    </span>
  );
};

/** Minutes shown (not edited) in the settings table; edited in the Shift time note. Red with its error. */
const MinutesValue: React.FC<{ on: boolean; minutes: number; error: string | null }> = ({ on, minutes, error }) => (
  <span className="inline-flex flex-col">
    <span className={error ? `font-medium ${ERROR_TEXT}` : on ? "font-medium text-slate-900" : "text-slate-400"}>{minutes} min</span>
    {error && <span className={`text-[11px] font-medium leading-tight ${ERROR_TEXT}`}>{error} Edit in Shift time.</span>}
  </span>
);

type DropdownOption = { value: string; label: string; hint?: string; group?: string };

/**
 * A single-choice dropdown in the dialog's style (the native <select> list cannot be styled).
 * Options with a `group` are listed under that group's heading. Keyboard: ↑/↓ to move,
 * Enter or Space to choose, Esc to close the list only, Home/End to jump.
 */
const Dropdown: React.FC<{
  ariaLabel: string;
  value: string;
  options: DropdownOption[];
  onChange: (value: string) => void;
}> = ({ ariaLabel, value, options, onChange }) => {
  const [open, setOpen] = useState(false);
  const [highlight, setHighlight] = useState(0);
  const rootRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const selectedIndex = Math.max(0, options.findIndex((o) => o.value === value));
  const selected = options[selectedIndex];

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onPointerDown);
    return () => document.removeEventListener("mousedown", onPointerDown);
  }, [open]);

  // Keep the highlighted option in view while moving with the keyboard.
  useEffect(() => {
    if (!open) return;
    listRef.current?.querySelector<HTMLElement>(`[data-index="${highlight}"]`)?.scrollIntoView({ block: "nearest" });
  }, [open, highlight]);

  const openList = () => {
    setHighlight(selectedIndex);
    setOpen(true);
  };
  const choose = (index: number) => {
    const option = options[index];
    if (option && option.value !== value) onChange(option.value);
    setOpen(false);
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") {
      if (open) {
        // Closes only the list, not the dialog around it.
        e.preventDefault();
        setOpen(false);
      }
      return;
    }
    if (e.key === "Tab") {
      setOpen(false);
      return;
    }
    const keys = ["ArrowDown", "ArrowUp", "Home", "End", "Enter", " "];
    if (!keys.includes(e.key)) return;
    e.preventDefault();
    if (!open) {
      openList();
      return;
    }
    if (e.key === "ArrowDown") setHighlight((i) => Math.min(options.length - 1, i + 1));
    else if (e.key === "ArrowUp") setHighlight((i) => Math.max(0, i - 1));
    else if (e.key === "Home") setHighlight(0);
    else if (e.key === "End") setHighlight(options.length - 1);
    else choose(highlight);
  };

  return (
    <div ref={rootRef} className="relative">
      <button
        type="button"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={`${ariaLabel}: ${selected?.label ?? ""}`}
        onClick={() => (open ? setOpen(false) : openList())}
        onKeyDown={onKeyDown}
        className={`flex h-9 w-full items-center gap-2 rounded-md border bg-white px-3 text-left text-[13px] shadow-xs outline-none transition-colors cursor-pointer ${
          open ? "border-indigo-500 ring-2 ring-indigo-500/20" : "border-slate-300 hover:border-slate-400 focus-visible:border-indigo-500 focus-visible:ring-2 focus-visible:ring-indigo-500/20"
        }`}
      >
        <span className="min-w-0 flex-1 truncate font-medium text-slate-900">{selected?.label}</span>
        {selected?.group && <span className="shrink-0 rounded bg-slate-100 px-1.5 py-0.5 text-[11px] font-medium text-slate-500">{selected.group}</span>}
        <ChevronDown size={15} className={`shrink-0 text-slate-400 transition-transform ${open ? "rotate-180" : ""}`} />
      </button>

      {open && (
        <div
          ref={listRef}
          role="listbox"
          aria-label={ariaLabel}
          className="absolute left-0 right-0 z-40 mt-1 max-h-72 overflow-y-auto rounded-lg border border-slate-200 bg-white p-1 shadow-lg ring-1 ring-black/5"
        >
          {options.map((option, index) => {
            const isSelected = index === selectedIndex;
            const isHighlighted = index === highlight;
            const showGroup = option.group && option.group !== options[index - 1]?.group;
            return (
              <React.Fragment key={option.value}>
                {showGroup && (
                  <div
                    className={`px-2.5 pb-1 pt-2 text-[10.5px] font-semibold uppercase tracking-wider text-slate-400 ${
                      index > 0 ? "mt-1 border-t border-slate-100" : ""
                    }`}
                  >
                    {option.group}
                  </div>
                )}
                <button
                  type="button"
                  role="option"
                  data-index={index}
                  aria-selected={isSelected}
                  tabIndex={-1}
                  onMouseEnter={() => setHighlight(index)}
                  onClick={() => choose(index)}
                  className={`flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-[13px] cursor-pointer ${
                    isHighlighted ? "bg-slate-100" : ""
                  } ${isSelected ? "font-medium text-indigo-700" : "text-slate-700"}`}
                >
                  <span className="flex w-4 shrink-0 justify-center">{isSelected && <Check size={14} className="text-indigo-600" />}</span>
                  <span className="min-w-0 flex-1 truncate">{option.label}</span>
                  {option.hint && <span className="shrink-0 text-[11.5px] font-normal text-slate-400">{option.hint}</span>}
                </button>
              </React.Fragment>
            );
          })}
        </div>
      )}
    </div>
  );
};

/**
 * One dropdown for the machines of a shift: a one-line field naming the chosen machines, and a list
 * that ticks machines on and off with their MC type on the right. At most `limit` (MC) machines.
 */
const MachinePicker: React.FC<{
  machines: CapacityMachine[];
  value: string[];
  /** At most this many machines; leave out where the choice sets MC. */
  limit?: number;
  onToggle: (mcNo: string) => void;
  onClear: () => void;
  /**
   * Given when the machines chosen set MC (then there is no limit): the shift's current MC, shown
   * in the field when it differs from the machines chosen.
   */
  mc?: number | null;
}> = ({ machines, value, limit: maxChosen = Infinity, onToggle, onClear, mc }) => {
  const setsMc = mc !== undefined;
  const limit = setsMc ? Infinity : maxChosen;
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        // Closes only the list, not the dialog around it.
        e.preventDefault();
        setOpen(false);
      }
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
  const checkedBox = "border-indigo-600 bg-indigo-600 text-white";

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
        // The field shows only how many machines are chosen; the list (and the tooltip) names them.
        className={`flex h-8 w-full items-center gap-2 rounded-md border px-2.5 outline-none transition-colors ${
          open ? "border-indigo-500 ring-2 ring-indigo-500/20" : "border-slate-300"
        } ${disabled ? "cursor-not-allowed border-slate-200 bg-slate-50" : "cursor-pointer bg-white shadow-xs hover:border-slate-400 focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20"}`}
      >
        <span className={`min-w-0 flex-1 truncate text-[13px] ${value.length ? "font-medium text-slate-900" : setsMc && mc ? "text-slate-600" : "text-slate-400"}`}>
          {setsMc
            ? machineFieldLabel(value.length, mc)
            : value.length === 0
              ? (disabled ? "Enter MC first" : "Choose machines…")
              : `${value.length} machine${value.length === 1 ? "" : "s"}`}
        </span>
        {!setsMc && (
          <span className="shrink-0 text-[11.5px] text-slate-400">
            {value.length}/{limit}
          </span>
        )}
        {unknown.length > 0 && (
          <span className="shrink-0 rounded bg-amber-50 px-1.5 py-0.5 text-[11px] font-medium text-amber-700" title="Not in machines_classify for this gate">
            {unknown.length} not in list
          </span>
        )}
        <ChevronDown size={15} className={`shrink-0 text-slate-400 transition-transform ${open ? "rotate-180" : ""}`} />
      </div>

      {open && (
        <div role="listbox" aria-multiselectable="true" className="absolute left-0 right-0 z-30 mt-1 overflow-hidden rounded-lg border border-slate-200 bg-white shadow-lg ring-1 ring-black/5">
          <div className="flex items-center justify-between border-b border-slate-100 bg-slate-50 px-3 py-1.5 text-[11.5px]">
            <span className="font-medium text-slate-500">
              {setsMc ? `${value.length} chosen = ${value.length} MC` : `${value.length} of ${limit} MC chosen`}
            </span>
            {value.length > 0 && (
              <button type="button" onClick={onClear} className="font-medium text-slate-500 hover:text-slate-900 cursor-pointer">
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
                className="flex w-full items-center gap-2.5 rounded px-2 py-1.5 text-left text-[13px] hover:bg-slate-100 cursor-pointer"
              >
                <span className={`flex h-4 w-4 shrink-0 items-center justify-center rounded border ${checkedBox}`}>
                  <Check size={11} strokeWidth={3} />
                </span>
                <span className="font-medium text-slate-900">{mcNo}</span>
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
                  className={`flex w-full items-center gap-2.5 rounded px-2 py-1.5 text-left text-[13px] ${
                    blocked ? "cursor-not-allowed opacity-40" : "cursor-pointer hover:bg-slate-100"
                  }`}
                >
                  <span className={`flex h-4 w-4 shrink-0 items-center justify-center rounded border ${selected ? checkedBox : "border-slate-300 bg-white"}`}>
                    {selected && <Check size={11} strokeWidth={3} />}
                  </span>
                  <span className={selected ? "font-medium text-slate-900" : "text-slate-700"}>{m.mcNo}</span>
                  <span className="ml-auto text-[11.5px] text-slate-500">{m.mcType ?? "-"}</span>
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
};
