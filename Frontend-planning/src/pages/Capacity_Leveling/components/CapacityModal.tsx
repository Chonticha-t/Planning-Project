import React, { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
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
  Pencil,
  Factory,
  ClockPlus,
  CalendarCheck,
  CalendarOff,
  Eraser,
  Minus,
  Plus,
  AlertTriangle,
  Loader2,
  Users,
  Power,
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
import { AdjustmentDialogs, AdjustmentList } from "./CapacityAdjustments";
import { Dropdown } from "./Dropdown";
import { fetchCapacity, fetchCapacityMachines, fetchFactoryCalendar, saveCapacity, toApiFailure } from "../hooks/api";
import { useAdjustments, type AdjustmentsSource } from "../hooks/useAdjustments";
import {
  fitMcNos,
  fitMcNosByType,
  machinesOfGate,
  mcLimit,
  mcLimitText,
  type McLimit,
  machineTypeKey,
  mcSlotCount,
  sameMcNos,
  machineFieldLabel,
  pickMcNo,
  toggleMcNoInGroup,
  type CapacityMachine,
} from "../utils/mcNos";
import { calendarShiftOpen, monthRange, shiftRuns, type FactoryCalendar } from "../utils/capacityCalendar";
import { SHIFT_FIXED_MIN, GATE_SHIFT_MIN, MANPOWER_GATES, MANPOWER_ONLY_GATES, LINE_MP_GATES, formatMinutes, shiftCapacityMin } from "../utils/levelingCalculations";
import { mcTypesLabel, mcTypesOf, sameMcTypes, sumMcTypes, withMcType, type McTypes } from "../utils/mcTypes";
import { changesOnDate, peopleGateReason } from "../utils/capacityChanges";
import { dailyMcText, dateStatus, gatesOnDate, gatesOnDateText, SPECIAL_LABEL, withSpecialDay, type GatesOnDate } from "../utils/specialDays";
import { hasStandard, resetGateToStandard, standardChanges, standardLabel } from "../utils/capacityStandard";
import { capacityBasis, capacityFieldLabels, capacityFormula, formatHours, formulaLineMinutes, gatePeople, lineLimitText, mcText } from "../utils/capacityFormula";
import { customMcError, hasShiftErrors, shiftErrors, type ShiftErrors, type ShiftField } from "../utils/capacityValidation";
import { BTN_PRIMARY, BTN_SECONDARY } from "../utils/dialogStyles";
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
  /** Machines added or stopped on one date, shared with Planning In Gate (By date, Some hours). */
  adjustments: AdjustmentsSource;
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

/** How many days ahead a machine can be added or stopped (the backend refuses later dates). */
const HOURS_DAYS_AHEAD = 90;

/** Length of the close animation in capacityModal.css (cap-dialog-out / cap-backdrop-out). */
const CLOSE_ANIMATION_MS = 220;

const SHIFT_NAME: Record<Shift, string> = { day: "Day", night: "Night" };
const SHIFTS: readonly Shift[] = ["day", "night"];

/** One status colour set, shared by the calendar and the tables. */
const STATUS_STYLE = {
  mc: { pill: "bg-indigo-50 text-indigo-700 ring-1 ring-inset ring-indigo-200", tile: "border-indigo-300 bg-indigo-100", text: "text-indigo-700" },
  ot: { pill: "bg-amber-50 text-amber-800 ring-1 ring-inset ring-amber-200", tile: "border-amber-300 bg-amber-100", text: "text-amber-800" },
  work: { pill: "bg-emerald-50 text-emerald-700 ring-1 ring-inset ring-emerald-200", tile: "border-emerald-300 bg-emerald-100", text: "text-emerald-800" },
  off: { pill: "bg-slate-100 text-slate-600 ring-1 ring-inset ring-slate-200", tile: "border-slate-300 bg-slate-200", text: "text-slate-700" },
  mix: { pill: "bg-white text-slate-600 border border-dashed border-slate-300", tile: "border-dashed border-slate-400 bg-white", text: "text-slate-700" },
} as const;

/**
 * Each whole-shift action of the By date tab: its icon, its card when chosen (also the line above the
 * calendar), the icon's square when chosen and not, and the ring on the date under the pointer.
 */
const ACTION_STYLE: Record<SpecialAction, { Icon: typeof Gauge; card: string; solid: string; soft: string; text: string; hover: string }> = {
  mc: { Icon: Factory, card: "border-indigo-300 bg-indigo-50", solid: "bg-indigo-600 text-white", soft: "bg-indigo-50 text-indigo-600", text: "text-indigo-600", hover: "hover:ring-indigo-300" },
  ot: { Icon: ClockPlus, card: "border-amber-300 bg-amber-50", solid: "bg-amber-600 text-white", soft: "bg-amber-50 text-amber-600", text: "text-amber-600", hover: "hover:ring-amber-300" },
  work: { Icon: CalendarCheck, card: "border-emerald-300 bg-emerald-50", solid: "bg-emerald-600 text-white", soft: "bg-emerald-50 text-emerald-600", text: "text-emerald-600", hover: "hover:ring-emerald-300" },
  off: { Icon: CalendarOff, card: "border-slate-400 bg-slate-100", solid: "bg-slate-700 text-white", soft: "bg-slate-100 text-slate-600", text: "text-slate-600", hover: "hover:ring-slate-400" },
  clear: { Icon: Eraser, card: "border-rose-300 bg-rose-50", solid: "bg-rose-600 text-white", soft: "bg-rose-50 text-rose-600", text: "text-rose-600", hover: "hover:ring-rose-300" },
};

/** DaisyUI toggles inside the dialog follow the app's indigo instead of the page theme. */
const DIALOG_VARS = {
  "--color-primary": "#4f46e5",
  "--color-primary-content": "#ffffff",
} as React.CSSProperties;

/** One of a row of choices; the chosen one is solid. */
const segBtn = (active: boolean) =>
  `inline-flex h-8 items-center justify-center gap-1.5 rounded-lg border px-2.5 text-[13px] transition-colors cursor-pointer focus-visible:outline-2 focus-visible:outline-indigo-500 ${
    active
      ? "border-indigo-600 bg-indigo-600 font-semibold text-white"
      : "border-slate-200 bg-white font-medium text-slate-700 hover:border-slate-300 hover:text-slate-900"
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

/** People of the day where the gate's % counts them (AT-FIN); null where its capacity is minutes. */
const gateDayPeople = (cfg: GateShiftConfig) => gatePeople(cfg.gate, SHIFTS.map((code) => cfg.shifts[code]));

/** A gate's capacity per day: "47 PPL" or "5,340 min". */
const dayCapacityText = (cfg: GateShiftConfig) => {
  const people = gateDayPeople(cfg);
  return people !== null ? `${people} PPL` : formatMinutes(calcGateDayMin(cfg));
};

/** The same, short, next to a gate's name: "47 PPL" or "5,340m". */
const shortCap = (cfg: GateShiftConfig) => dayCapacityText(cfg).replace(/ min$/, "m");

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
  adjustments,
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
  // Some hours is chosen instead of a whole-shift action: a click on a date then opens the Adjust capacity dialog.
  const [someHours, setSomeHours] = useState(false);
  const adjust = useAdjustments(adjustments, isOpen);
  // Custom MC, as one count and per machine type (AT-FVAC: Q, P); null until edited: the shift's own MC is then used.
  const [customMcInput, setCustomMcInput] = useState<number | null>(null);
  const [customMcTypes, setCustomMcTypes] = useState<McTypes | null>(null);
  const [customMcWithOt, setCustomMcWithOt] = useState<boolean>(false);
  const [monthOffset, setMonthOffset] = useState(0);
  const [summaryMode, setSummaryMode] = useState<"standard" | "overrides" | "hours">("standard");
  /** Special dates list: the gate it is filtered to ("" = every gate), and the months opened or folded by hand. */
  const [listGate, setListGate] = useState("");
  const [monthsOpen, setMonthsOpen] = useState<Record<string, boolean>>({});
  const paintModeRef = useRef<"set" | "clear" | null>(null);
  /** The date whose gates card is open ("2 of 3 gates" under the pointer), and where its tile is. */
  const [gatesCard, setGatesCard] = useState<{ date: string; anchor: DOMRect } | null>(null);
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
    // The dialog stays mounted while closed: start again from one gate at its own MC, so an "All gates"
    // scope, a typed MC or With OT left from the last time is not applied by mistake.
    setGateScope("gate");
    setCustomMcInput(null);
    setCustomMcTypes(null);
    setCustomMcWithOt(false);
    setSomeHours(false);
    setGatesCard(null);
    setListGate("");
    setMonthsOpen({});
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
          className={`planning-summary-gate leveling-theme fixed inset-0 z-50 flex items-center justify-center bg-slate-950/40 p-3 sm:p-6 ${closing ? "cap-backdrop-out" : "cap-backdrop-in"}`}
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
      <div className={`planning-summary-gate leveling-theme fixed inset-0 z-50 flex items-center justify-center bg-slate-950/40 p-4 ${closing ? "cap-backdrop-out" : "cap-backdrop-in"}`}>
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
  const activePeople = gateDayPeople(gateCfg);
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
    setCustomMcInput(null);
    setCustomMcTypes(null);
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

  // Some hours has its own From and Until, so its calendar shows both shifts.
  const shownTarget: OverrideTarget = someHours ? "both" : overrideTarget;
  const shiftsOf = (target: OverrideTarget): Shift[] => (target === "both" ? ["day", "night"] : [target]);
  const targetShifts = shiftsOf(shownTarget);
  const scopeEntries: GateEntry[] =
    gateScope === "gate"
      ? [{ resourceGroup, gate: activeGate }]
      : gateScope === "all"
      ? allEntries
      : allEntries.filter((entry) => entry.resourceGroup === gateScope);
  // One count for several gates cannot say how many machines of each type (AT-FVAC: Q, P) run, so such a gate is left out.
  const unsplitGates =
    gateScope !== "gate" && !someHours && specialAction === "mc" ? scopeEntries.filter((entry) => mcTypesOf(entry.gate)).map((entry) => entry.gate) : [];
  const targetEntries = scopeEntries.filter((entry) => !unsplitGates.includes(entry.gate));
  const isMultiGate = targetEntries.length > 1;
  const scopeLabel =
    gateScope === "gate"
      ? activeGate
      : gateScope === "all"
      ? `All gates (${targetEntries.length})`
      : `All ${RESOURCE_GROUP_LABEL[gateScope]} (${targetEntries.length})`;

  const overrideCapMin = (otOn: boolean, mcOverride?: number): number | null => {
    const values = shiftsOf(overrideTarget).map((s) => shiftCapacityMin({ ...gateCfg.shifts[s], enabled: true }, s, activeGate, otOn, mcOverride));
    return values.some((v) => v === null) ? null : values.reduce<number>((sum, v) => sum + (v ?? 0), 0);
  };
  /** What a date would run with, next to each action: AT-FIN's limits, minutes on every other gate. */
  const overrideText = (otOn: boolean, mcOverride?: number): string =>
    capacityBasis(activeGate) === "lineMp"
      ? lineLimitText(activeGate, shiftsOf(overrideTarget).map((s) => gateCfg.shifts[s]), otOn, mcOverride)
      : formatMinutes(overrideCapMin(otOn, mcOverride));

  const overrideFor= (date: string): SpecialDay | undefined | "mix" => {
    const values = targetEntries.flatMap(({ resourceGroup: rg, gate: g }) =>
      targetShifts.map((s) => configsByGroup[rg][g].shifts[s].specialDays[date])
    );
    return values.every((v) => v === values[0]) ? values[0] : "mix";
  };

  /** The date's Daily MC as text ("12 MC", "Q 3 · P 9"), "mix" when the chosen gates or shifts differ. */
  const mcOverrideFor = (date: string): string | undefined => {
    const values = targetEntries.flatMap(({ resourceGroup: rg, gate: g }) =>
      targetShifts.map((s) => dailyMcText(g, configsByGroup[rg][g].shifts[s], date))
    );
    return values.every((v) => v === values[0]) ? values[0] : "mix";
  };

  /** Why Some hours cannot be used for the gate chosen. */
  const hoursBlocked = isMultiGate ? "Choose one gate" : peopleGateReason(activeGate) ?? adjust.blocked;
  /** Why no machine can be added or stopped on a date. */
  const hoursBlockedOn = (date: string): string | null =>
    date < adjust.today ? "This date has passed"
      : date > dayjs(adjust.today).add(HOURS_DAYS_AHEAD, "day").format("YYYY-MM-DD") ? `At most ${HOURS_DAYS_AHEAD} days ahead` : null;

  /** The machines added or stopped on a date, from today on. */
  const machineChangesOn = (date: string) =>
    changesOnDate(adjust.changes, targetEntries.map((entry) => entry.gate), targetShifts, date, (gate) => adjust.clockOf(gate, date));

  /** Several gates that differ on a date: what each one has. Null when they are all the same. */
  const gatesMixOn = (date: string): GatesOnDate | null =>
    isMultiGate && dateStatus(overrideFor(date), mcOverrideFor(date)) === "mix"
      ? gatesOnDate(targetEntries.map(({ resourceGroup: rg, gate: g }) => ({ gate: g, shifts: configsByGroup[rg][g].shifts })), targetShifts, date)
      : null;

  // What Custom MC sets: a count, or on a gate with machine types a count per type. Never more than
  // the machines the gate really has; a gate with no machine listed has no limit.
  const { mcTypes: standardMcTypes, mcLines: standardMc } = gateCfg.shifts[overrideTarget === "night" ? "night" : "day"];
  const customMcLimit = mcLimit(machines, targetEntries.map((entry) => entry.gate));
  const customTypeLimit = (key: string) => mcLimit(machines, [activeGate], activeMcTypes?.find((type) => type.key === key));
  const customMcValue = customMcInput ?? Math.min(standardMc ?? 1, customMcLimit?.count ?? Infinity);
  const customTypes: McTypes | null =
    gateScope === "gate" && activeMcTypes
      ? customMcTypes ?? Object.fromEntries(typeKeys.map((key) => [key, Math.min(standardMcTypes?.[key] ?? 0, customTypeLimit(key)?.count ?? Infinity)]))
      : null;
  const customMc = customTypes ?? customMcValue;
  const customMcCount = customTypes ? sumMcTypes(customTypes) ?? 0 : customMcValue;
  const customMcText = mcTypesLabel(activeGate, customTypes) ?? `${customMcValue} MC`;
  const customMcInvalid = customTypes
    ? Object.entries(customTypes).some(([key, count]) => customMcError(count ?? 0, customTypeLimit(key)))
    : Boolean(customMcError(customMcValue, customMcLimit));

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
          shifts[s] =
            mode === "clear" || specialAction === "clear"
              ? withSpecialDay(shifts[s], date, null)
              : specialAction === "mc"
              ? withSpecialDay(shifts[s], date, customMcWithOt ? "ot" : "work", customMc)
              : withSpecialDay(shifts[s], date, specialAction);
        }
        next[rg][g] = { ...gate, shifts };
      }
      return next;
    });
    setIsDirty(true);
  };

  const startPaint = (date: string) => {
    // An invalid Custom MC count is shown under its field and is never painted
    if (specialAction === "mc" && customMcInvalid) return;
    const curDay = overrideFor(date);
    const curMc = mcOverrideFor(date);
    const already =
      specialAction === "mc"
        ? curMc === customMcText && curDay === (customMcWithOt ? "ot" : "work")
        : specialAction !== "clear" && curDay === specialAction && curMc === undefined;
    const mode = specialAction === "clear" || already ? "clear" : "set";
    paintModeRef.current = mode;
    writeOverride(date, mode);
  };

  const continuePaint = (date: string) => {
    if (paintModeRef.current) writeOverride(date, paintModeRef.current);
  };

  const monthChangedCount = Array.from({ length: daysInMonth }, (_, i) => {
    const d = currentMonth.date(i + 1).format("YYYY-MM-DD");
    return Boolean(overrideFor(d) || mcOverrideFor(d) !== undefined || machineChangesOn(d));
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

  const tabs: { id: TabId; label: string; Icon: typeof Gauge }[] = [
    { id: "standard", label: "Every day", Icon: Gauge },
    { id: "special", label: "By date", Icon: CalendarDays },
    { id: "table", label: "All Gates", Icon: Table2 },
  ];

  /* ---------------------------------------------------------------------------------------------
     Every day tab: one row per setting, Day and Night side by side.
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
                          {shortCap(configsByGroup[opt.id][g])}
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
                { label: activePeople === null ? "Capacity per day" : "People per day", Icon: activePeople === null ? Gauge : Users, iconCls: "text-slate-400", minutes: activeCapMin, people: activePeople, open: true, strong: true, pad: "px-5" },
                { label: "Day shift", Icon: Sun, iconCls: "text-amber-500", minutes: shiftCap("day"), people: gatePeople(activeGate, [dayCfg]), open: dayCfg.enabled, strong: false, pad: "px-4" },
                { label: "Night shift", Icon: Moon, iconCls: "text-indigo-500", minutes: shiftCap("night"), people: gatePeople(activeGate, [nightCfg]), open: nightCfg.enabled, strong: false, pad: "px-4" },
              ] as const
            ).map(({ label, Icon, iconCls, minutes, people, open, strong, pad }) => {
              // Minutes on every card while the day is not counted by people (a shift's people still blank).
              const byPeople = activePeople !== null && people !== null;
              const value = !open ? "Off" : byPeople ? `${people} PPL` : formatMinutes(minutes);
              // The same capacity in hours, small, next to the minutes.
              const hours = (min: number | null) =>
                open && !byPeople && min !== null ? <span className="ml-1.5 text-[11px] font-normal text-slate-400">{formatHours(min)}</span> : null;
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
                        placeholder={mcText(activeGate, { ...shift, mcLines: null })}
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
                {/* The shift's capacity written out as the formula this gate uses (utils/capacityFormula.ts). A gate counted
                    by its people has none: the fields above are its limits. */}
                {activePeople === null && settingRow("Capacity per shift", (code, shift) => {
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
     By date tab: choose what to do on the left, then the dates on the right. A whole-shift action (special
     day, Daily MC) paints the dates and waits for Save; Some hours opens the Adjust capacity dialog.
     --------------------------------------------------------------------------------------------- */
  const actionItems: { id: SpecialAction; label: string; sub: string }[] = [
    { id: "mc", label: "Custom MC", sub: isMultiGate ? `${targetEntries.length} gates` : overrideText(customMcWithOt, customMcCount) },
    { id: "ot", label: "Open OT", sub: isMultiGate ? `${targetEntries.length} gates` : overrideText(true) },
    { id: "work", label: "Normal day", sub: isMultiGate ? `${targetEntries.length} gates` : overrideText(false) },
    { id: "off", label: "Day off", sub: "0 min" },
    { id: "clear", label: "Clear", sub: "Back to standard" },
  ];
  const brush = ACTION_STYLE[specialAction];
  /** What a click on a date does now, for the line above the calendar: "Click or drag dates to …". */
  const brushText: Record<SpecialAction, React.ReactNode> = {
    mc: <>set <b className="font-semibold text-slate-900">{customMcText}{customMcWithOt ? " with OT" : ""}</b></>,
    ot: <>open <b className="font-semibold text-slate-900">OT</b></>,
    work: <>set a <b className="font-semibold text-slate-900">normal working day</b></>,
    off: <>set a <b className="font-semibold text-slate-900">day off</b></>,
    clear: <>go <b className="font-semibold text-slate-900">back to standard</b></>,
  };
  const brushBlocked = !someHours && specialAction === "mc" && customMcInvalid;

  const renderSpecial = () => (
    // A phone scrolls the controls and the calendar as one page; a wider screen scrolls each on its own.
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto tabular-nums md:flex-row md:overflow-hidden">
      {/* Controls. On a short screen the rows are lower and Some hours stays at the bottom while the rest scrolls. */}
      <aside className="w-full shrink-0 space-y-4 border-b border-slate-200 bg-white px-5 pt-4 md:w-[300px] md:overflow-y-auto md:border-b-0 md:border-r [@media(max-height:760px)]:space-y-3 [@media(max-height:760px)]:pt-3">
        <div className="space-y-2">
          <div className="text-[13px] font-semibold text-slate-900">Apply to</div>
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
              }}
              options={RESOURCE_GROUP_OPTIONS.flatMap((opt) =>
                gatesOfGroup(opt.id).map((g) => ({
                  value: `${opt.id}|${g}`,
                  label: g,
                  group: opt.label,
                  hint: shortCap(configsByGroup[opt.id][g]),
                }))
              )}
            />
          ) : (
            // "All gates" needs no list; only a gate it leaves out is named below.
            gateScope !== "all" && <p className="text-[12px] leading-snug text-slate-600">{targetEntries.map((e) => e.gate).join(", ")}</p>
          )}
          {unsplitGates.length > 0 && (
            <p className="text-[12px] leading-snug text-slate-600">
              <span className="font-medium text-amber-700">Except {unsplitGates.join(", ")}</span> (set Q/P under One gate)
            </p>
          )}
        </div>

        {!someHours && <div className="space-y-2">
          <div className="text-[13px] font-semibold text-slate-900">Shift</div>
          <div role="group" aria-label="Override target shift" className="grid grid-cols-3 gap-1.5">
            {(
              [
                { id: "day", label: "Day" },
                { id: "night", label: "Night" },
                { id: "both", label: "Both" },
              ] as const
            ).map((t) => {
              const active = overrideTarget === t.id;
              return (
                <button key={t.id} type="button" aria-pressed={active} onClick={() => setOverrideTarget(t.id)} className={segBtn(active)}>
                  {t.id !== "night" && <Sun size={14} className={`shrink-0 ${active ? "" : "text-amber-500"}`} />}
                  {t.id !== "day" && <Moon size={14} className={`shrink-0 ${active ? "" : "text-indigo-500"}`} />}
                  {t.label}
                </button>
              );
            })}
          </div>
          {offTargets.length > 0 && specialAction !== "off" && specialAction !== "clear" && (
            <p className="text-[12px] leading-snug text-slate-600">Opens {offTargets.join(", ")} (normally off)</p>
          )}
        </div>}

        <fieldset>
          <legend className="mb-2 text-[13px] font-semibold text-slate-900">Whole shift</legend>
          <div className="space-y-1">
            {actionItems.map((item) => {
              const active = !someHours && specialAction === item.id;
              const style = ACTION_STYLE[item.id];
              return (
                <div
                  key={item.id}
                  className={`rounded-lg border transition-colors has-[input[type=radio]:focus-visible]:ring-2 has-[input[type=radio]:focus-visible]:ring-indigo-500 ${
                    active ? style.card : "border-transparent hover:bg-slate-50"
                  }`}
                >
                  <label className="relative flex cursor-pointer items-center gap-2.5 px-2.5 py-2 [@media(max-height:760px)]:py-0.5">
                    <input
                      type="radio"
                      name="cap-special-action"
                      checked={active}
                      onChange={() => {
                        if (item.id === "mc") {
                          setCustomMcInput(null);
                          setCustomMcTypes(null);
                        }
                        setSpecialAction(item.id);
                        setSomeHours(false);
                      }}
                      className="sr-only"
                    />
                    <span className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-md ${active ? style.solid : style.soft}`}>
                      <style.Icon size={15} />
                    </span>
                    {/* AT-FIN's longer text goes under the label when it does not fit beside it. */}
                    <span className="flex min-w-0 flex-1 flex-wrap items-baseline justify-between gap-x-2">
                      <span className={`text-[13px] leading-tight ${active ? "font-semibold text-slate-900" : "font-medium text-slate-700"}`}>{item.label}</span>
                      <span className={`text-[12px] ${active ? "font-semibold text-slate-800" : "text-slate-500"}`}>{item.sub}</span>
                    </span>
                  </label>
                  {item.id === "mc" && active && (
                    <div className="space-y-1.5 px-2.5 pb-2">
                      {customTypes ? (
                        // A lot runs only on machines of its own type, so the date's MC is entered per type.
                        activeMcTypes?.map((type) => (
                          <McStepper
                            key={type.key}
                            label={type.label}
                            ariaLabel={`Custom MC ${type.label}`}
                            value={customTypes[type.key] ?? 0}
                            limit={customTypeLimit(type.key)}
                            onChange={(n) => setCustomMcTypes({ ...customTypes, [type.key]: n })}
                          />
                        ))
                      ) : (
                        <McStepper label="Machines" ariaLabel="Custom MC count" value={customMcValue} limit={customMcLimit} onChange={setCustomMcInput} />
                      )}
                      <label className="flex h-7 cursor-pointer items-center justify-between text-[12.5px] font-medium text-slate-700">
                        With OT
                        <input
                          type="checkbox"
                          checked={customMcWithOt}
                          onChange={(e) => setCustomMcWithOt(e.target.checked)}
                          className="toggle toggle-sm toggle-primary"
                        />
                      </label>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </fieldset>

        <fieldset className={`-mx-5 border-t border-slate-200 bg-white px-5 pb-4 pt-3 [@media(max-height:760px)]:pb-2 [@media(max-height:760px)]:pt-2 ${hoursBlocked ? "" : "md:sticky md:bottom-0"}`}>
          <legend className="sr-only">Some hours</legend>
          <div aria-hidden className="mb-2 text-[13px] font-semibold text-slate-900 [@media(max-height:760px)]:mb-1">Some hours</div>
          <label
            className={`relative flex items-center gap-2.5 rounded-lg border px-2.5 py-2 transition-colors has-[input:focus-visible]:ring-2 has-[input:focus-visible]:ring-indigo-500 ${
              someHours ? ACTION_STYLE.mc.card : "border-transparent"
            } ${hoursBlocked ? "cursor-not-allowed" : `cursor-pointer ${someHours ? "" : "hover:bg-slate-50"}`}`}
          >
            <input
              type="radio"
              name="cap-special-action"
              checked={someHours}
              disabled={Boolean(hoursBlocked)}
              onChange={() => setSomeHours(true)}
              className="sr-only"
            />
            <span className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-md ${hoursBlocked ? "bg-slate-100 text-slate-400" : someHours ? ACTION_STYLE.mc.solid : ACTION_STYLE.mc.soft}`}>
              <Power size={15} />
            </span>
            <span className="min-w-0">
              <span className={`block text-[13px] leading-tight ${hoursBlocked ? "font-medium text-slate-500" : someHours ? "font-semibold text-slate-900" : "font-medium text-slate-700"}`}>Add or stop a machine</span>
              <span className="mt-0.5 block text-[12px] leading-snug text-slate-500">{hoursBlocked ?? "Saved at once"}</span>
            </span>
          </label>
        </fieldset>
      </aside>

      {/* Calendar */}
      <div className="flex shrink-0 flex-col bg-white px-4 py-4 md:min-h-0 md:flex-1 md:shrink md:overflow-y-auto md:px-6" onScroll={() => setGatesCard(null)}>
        <div className="mb-2 flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
          <div className="flex items-center gap-2.5">
            <div className="flex items-center overflow-hidden rounded-lg border border-slate-300 bg-white shadow-xs">
              <button
                type="button"
                onClick={() => setMonthOffset((m) => m - 1)}
                aria-label="Previous month"
                className="inline-flex h-8 w-8 items-center justify-center border-r border-slate-200 text-slate-600 hover:bg-indigo-50 hover:text-indigo-700 cursor-pointer"
              >
                <ChevronLeft size={17} />
              </button>
              <button
                type="button"
                onClick={() => setMonthOffset((m) => m + 1)}
                aria-label="Next month"
                className="inline-flex h-8 w-8 items-center justify-center text-slate-600 hover:bg-indigo-50 hover:text-indigo-700 cursor-pointer"
              >
                <ChevronRight size={17} />
              </button>
            </div>
            <h3 className="text-[18px] font-semibold text-slate-900">{currentMonth.format("MMMM YYYY")}</h3>
            {monthOffset !== 0 && (
              <button type="button" onClick={() => setMonthOffset(0)} className={BTN_SECONDARY}>
                Today
              </button>
            )}
            {!calendarFailed && factoryCalendar === null && (
              <span role="status" className="inline-flex items-center gap-1.5 text-[12px] text-slate-500">
                <Loader2 size={13} className="animate-spin" />
                Loading holidays…
              </span>
            )}
          </div>
          <span className="text-[12.5px] text-slate-600">
            {monthChangedCount} date{monthChangedCount === 1 ? "" : "s"} changed
          </span>
        </div>

        {calendarFailed && (
          <div
            className="mb-3 flex items-center gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-[12px] text-amber-800"
            title="Could not load tbl_date for this month."
          >
            <AlertTriangle size={13} />
            Factory calendar unavailable — only Sundays are shown as holidays.
          </div>
        )}

        {adjust.store.error && !adjust.store.ready && (
          <div className="mb-3 flex items-center gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-[12px] text-amber-800">
            <AlertTriangle size={13} />
            Machines added or stopped could not be loaded, so the dates do not show them.
            <button type="button" className="font-semibold underline cursor-pointer" onClick={adjust.store.reload}>Retry</button>
          </div>
        )}

        {/* What a click on a date does now. */}
        <div className="mb-5 flex items-center gap-2 text-[13px]">
          {someHours ? <Power size={15} className="shrink-0 text-indigo-600" /> : <brush.Icon size={15} className={`shrink-0 ${brush.text}`} />}
          {someHours ? (
            <span className="min-w-0 text-slate-600">
              {hoursBlocked ?? <>Click a date to <b className="font-semibold text-slate-900">add or stop a machine</b> at {activeGate}</>}
            </span>
          ) : brushBlocked ? (
            <span className={`font-medium ${ERROR_TEXT}`}>Correct the MC count before choosing dates.</span>
          ) : (
            <span className="min-w-0 text-slate-600" title={specialAction === "clear" ? undefined : "Click a date that already has it to remove it."}>
              Click or drag dates to {brushText[specialAction]} for {scopeLabel}, {overrideTarget === "both" ? "both shifts" : `${SHIFT_NAME[overrideTarget]} shift`}
            </span>
          )}
        </div>

        <div className="mb-2 grid grid-cols-7 gap-2">
          {["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map((d) => (
            <span key={d} className={`px-2.5 text-[12px] font-medium ${d === "Sun" ? "text-rose-600" : "text-slate-600"}`}>
              {d}
            </span>
          ))}
        </div>
        {/* The weeks share the height left, up to a comfortable size. */}
        <div className="grid max-h-[520px] flex-1 select-none auto-rows-[1fr] grid-cols-7 gap-2" onMouseLeave={() => (paintModeRef.current = null)}>
          {Array.from({ length: leadingEmptySlots }).map((_, i) => (
            <div key={`lead-${i}`} aria-hidden />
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
            const dayOv = isMultiGate ? undefined : dayCfg.specialDays[date];
            const nightOv = isMultiGate ? undefined : nightCfg.specialDays[date];
            const dayMc = isMultiGate ? undefined : dailyMcText(activeGate, dayCfg, date);
            const nightMc = isMultiGate ? undefined : dailyMcText(activeGate, nightCfg, date);

            const status = dateStatus(ov, mcOv);
            const machineChanges = machineChangesOn(date);
            // Several gates that differ on this date: the tile counts them, a card beside it names each value.
            const gatesMix = gatesMixOn(date);
            const openGatesCard = (tile: HTMLElement) => {
              if (gatesMix && !paintModeRef.current) setGatesCard({ date, anchor: tile.getBoundingClientRect() });
            };

            // One gate in Both mode whose shifts differ: the exact Day and Night values, a line each.
            const sides = ((): Record<Shift, string> | null => {
              if (isMultiGate || shownTarget !== "both") return null;
              if (status === "mix") {
                const fmtSide = (sh: ShiftConfig, s: Shift, dType: SpecialDay | undefined, mcVal: string | undefined) => {
                  if (!shiftRuns(sh.enabled, calOpen[s], dType)) return "Off";
                  return `${mcVal ?? `${mcText(activeGate, sh)} MC`}${dType === "ot" ? " · OT" : ""}`;
                };
                return { day: fmtSide(dayCfg, "day", dayOv, dayMc), night: fmtSide(nightCfg, "night", nightOv, nightMc) };
              }
              if (status) return null;
              const standard = (sh: ShiftConfig, s: Shift) =>
                shiftRuns(sh.enabled, calOpen[s]) ? `${mcText(activeGate, sh)} MC${sh.otEnabled ? " · OT" : ""}` : "Off";
              const both = { day: standard(dayCfg, "day"), night: standard(nightCfg, "night") };
              return both.day === both.night ? null : both;
            })();
            const sidesText = sides && `D ${sides.day}, N ${sides.night}`;

            const badgeText = (() => {
              if (status === "mix") return gatesMix?.text ?? sidesText;
              if (status === "mc") return `${mcOv}${ov === "ot" ? " · OT" : ""}`;
              return status && SPECIAL_LABEL[status];
            })();

            // Standard value on dates without a special day, when viewing a single gate
            const baseSubText = (() => {
              if (badgeText || isMultiGate) return null;
              if (sidesText) return sidesText;
              const s = shownTarget === "night" ? "night" : "day";
              const sh = gateCfg.shifts[s];
              if (!shiftRuns(sh.enabled, calOpen[s])) return "Off";
              return `${mcText(activeGate, sh)} MC${sh.otEnabled ? " · OT" : ""}`;
            })();

            const StatusIcon = status && status !== "mix" ? ACTION_STYLE[status].Icon : null;
            const noHours = someHours ? hoursBlocked ?? hoursBlockedOn(date) : null;
            const dateBlocked = brushBlocked || Boolean(noHours);

            return (
              <button
                key={d}
                type="button"
                aria-disabled={dateBlocked || undefined}
                aria-label={`${date}${badgeText ? ` · ${badgeText}` : baseSubText ? ` · standard ${baseSubText}` : ""}${isHoliday ? " · holiday" : ""}`}
                aria-description={[gatesMix && gatesOnDateText(gatesMix), ...(machineChanges?.details ?? [])].filter(Boolean).join(". ") || undefined}
                title={
                  gatesMix
                    ? undefined
                    : isMultiGate
                    ? [`${dateObj.format("ddd DD/MM")} · Calendar: ${holidayLabel}`, ...(machineChanges?.details ?? [])].join("\n")
                    : [`${dateObj.format("ddd DD/MM")} · Calendar: ${holidayLabel} · Day: ${dayMc !== undefined ? `${dayMc} ` : ""}${dayOv ? SPECIAL_LABEL[dayOv] : "standard"} · Night: ${nightMc !== undefined ? `${nightMc} ` : ""}${nightOv ? SPECIAL_LABEL[nightOv] : "standard"}`, ...(machineChanges?.details ?? [])].join("\n")
                }
                onMouseDown={(e) => {
                  if (e.button !== 0 || someHours) return;
                  e.preventDefault();
                  setGatesCard(null);
                  startPaint(date);
                }}
                onMouseEnter={(e) => {
                  continuePaint(date);
                  openGatesCard(e.currentTarget);
                }}
                onMouseLeave={() => setGatesCard(null)}
                onFocus={(e) => {
                  if (e.currentTarget.matches(":focus-visible")) openGatesCard(e.currentTarget);
                }}
                onBlur={() => setGatesCard(null)}
                onClick={(e) => {
                  if (someHours) {
                    if (!noHours) void requirePlanner(() => adjust.open(activeGate, date));
                  } else if (e.detail === 0) startPaint(date);
                }}
                className={`flex min-w-0 flex-col justify-between gap-1 rounded-lg border px-2 py-1.5 text-left transition-colors focus-visible:outline-2 focus-visible:outline-indigo-500 ${
                  status ? STATUS_STYLE[status].tile : isHoliday ? "border-transparent bg-rose-50" : "border-slate-200 bg-white"
                } ${noHours ? "cursor-not-allowed opacity-60" : brushBlocked ? "cursor-not-allowed" : `cursor-pointer hover:ring-2 ${someHours ? ACTION_STYLE.mc.hover : brush.hover}`}`}
              >
                <span className="flex w-full items-center justify-between gap-1">
                  <span
                    className={`inline-flex h-6 min-w-6 items-center justify-center rounded-full px-1 text-[13.5px] font-medium ${
                      isToday ? "bg-indigo-600 text-white" : isHoliday ? "text-rose-600" : "text-slate-900"
                    }`}
                  >
                    {d}
                  </span>
                  {isHoliday && badgeText && (
                    // On a holiday with a special day, the date is opened by it (except Off).
                    <span className="text-right text-[10.5px] font-medium leading-[12px] text-rose-600">
                      Holiday
                      {status !== "off" && <span className="block">opened</span>}
                    </span>
                  )}
                </span>
                {machineChanges && (
                  <span className="w-full px-1 text-[11.5px] font-semibold leading-tight">
                    {machineChanges.marks.map(({ text, action }) => (
                      <span key={text} className={`block truncate ${action === "open" ? "text-blue-700" : "text-slate-600"}`}>{text}</span>
                    ))}
                  </span>
                )}
                {sides ? (
                  <span className={`flex w-full flex-col gap-0.5 px-1 text-[12px] font-medium leading-tight ${status ? "text-slate-900" : "text-slate-600"}`}>
                    <span className="flex items-center gap-1">
                      <Sun size={12} className="shrink-0 text-amber-500" />
                      <span className="truncate">{sides.day}</span>
                    </span>
                    <span className="flex items-center gap-1">
                      <Moon size={12} className="shrink-0 text-indigo-500" />
                      <span className="truncate">{sides.night}</span>
                    </span>
                  </span>
                ) : badgeText && status ? (
                  <span className={`flex w-full items-center gap-1.5 px-1 text-[13px] font-semibold ${STATUS_STYLE[status].text}`}>
                    {StatusIcon && <StatusIcon size={14} className="shrink-0" />}
                    <span className="truncate">{badgeText}</span>
                  </span>
                ) : (
                  (baseSubText || isHoliday) && (
                    <span className={`w-full truncate px-1 text-[12px] ${isHoliday ? "text-rose-600" : "text-slate-500"}`}>{isHoliday && (!baseSubText || baseSubText === "Off") ? "Holiday" : baseSubText}</span>
                  )
                )}
              </button>
            );
          })}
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
      /** The Daily MC as text ("12 MC", "Q 3 · P 9"). */
      mc?: string;
      /** The shift's capacity on that date: minutes, or AT-FIN's limits. */
      capacity: string;
    };

    const allOverrides: OverrideItem[] = [];
    for (const { resourceGroup: rg, gate } of allEntries) {
      const gCfg = configsByGroup[rg][gate];
      for (const s of SHIFTS) {
        const sh = gCfg.shifts[s];
        const dates = new Set([...Object.keys(sh.specialDays || {}), ...Object.keys(sh.specialMc || {})]);
        for (const date of dates) {
          const dayType = sh.specialDays?.[date];
          const mc = dailyMcText(gate, sh, date);
          const otOn = dayType === "ot" ? true : dayType === "work" ? false : sh.otEnabled;
          const capacity =
            dayType === "off"
              ? "0 min"
              : capacityBasis(gate) === "lineMp"
              ? lineLimitText(gate, [sh], otOn, sh.specialMc?.[date])
              : formatMinutes(shiftCapacityMin({ ...sh, enabled: true }, s, gate, otOn, sh.specialMc?.[date]));
          allOverrides.push({ resourceGroup: rg, gate, date, shift: s, dayType, mc, capacity });
        }
      }
    }
    allOverrides.sort((a, b) => a.date.localeCompare(b.date) || a.gate.localeCompare(b.gate) || a.shift.localeCompare(b.shift));

    const gateKeyOf = (it: OverrideItem) => `${it.resourceGroup}|${it.gate}`;
    const rowsPerGate = new Map<string, number>();
    for (const it of allOverrides) rowsPerGate.set(gateKeyOf(it), (rowsPerGate.get(gateKeyOf(it)) ?? 0) + 1);
    // Every gate again once the filtered gate has no special date left.
    const gateFilter = rowsPerGate.has(listGate) ? listGate : "";
    // Already in date order, so the months are too. Past months start folded.
    const thisMonth = dayjs().format("YYYY-MM");
    const overridesByMonth = new Map<string, OverrideItem[]>();
    for (const it of allOverrides) {
      if (gateFilter && gateKeyOf(it) !== gateFilter) continue;
      const month = it.date.slice(0, 7);
      overridesByMonth.set(month, [...(overridesByMonth.get(month) ?? []), it]);
    }

    const clearSingleOverride = (item: OverrideItem) => {
      setConfigsByGroup((prev) => {
        if (!prev) return prev;
        const curGate = prev[item.resourceGroup][item.gate];
        const curShift = curGate.shifts[item.shift];
        return {
          ...prev,
          [item.resourceGroup]: {
            ...prev[item.resourceGroup],
            [item.gate]: {
              ...curGate,
              shifts: { ...curGate.shifts, [item.shift]: withSpecialDay(curShift, item.date, null) },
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
      setSomeHours(false);
      setMonthOffset(dayjs(it.date).startOf("month").diff(dayjs().startOf("month"), "month"));
      setActiveTab("special");
    };

    const itemStatus = (it: OverrideItem): keyof typeof STATUS_STYLE =>
      it.dayType === "off" ? "off" : it.mc !== undefined ? "mc" : it.dayType === "ot" ? "ot" : "work";
    const itemLabel = (it: OverrideItem) =>
      it.dayType === "off" ? "Day off" : it.mc !== undefined ? `${it.mc}${it.dayType === "ot" ? " · OT" : ""}` : it.dayType ? SPECIAL_LABEL[it.dayType] : "Custom";

    const baseMc = (code: Shift) =>
      allEntries.reduce((sum, { resourceGroup: rg, gate }) => {
        const s = configsByGroup[rg][gate].shifts[code];
        return sum + (s.enabled ? (s.mcLines ?? 1) : 0);
      }, 0);

    const th = "px-3 py-1.5 text-[12px] font-semibold text-slate-700";
    // The header names the unit, so a capacity is only its number ("Set MC" while it has none).
    const capText = (min: number | null) => (min === null ? "Set MC" : Math.round(min).toLocaleString());

    return (
      <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-hidden px-5 py-4 tabular-nums">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="inline-flex items-center gap-1.5">
            <button type="button" aria-pressed={summaryMode === "standard"} onClick={() => setSummaryMode("standard")} className={segBtn(summaryMode === "standard")}>
              Standard
              <span className="font-normal">{allEntries.length}</span>
            </button>
            <button type="button" aria-pressed={summaryMode === "overrides"} onClick={() => setSummaryMode("overrides")} className={segBtn(summaryMode === "overrides")}>
              Special dates
              <span className="font-normal">{allOverrides.length}</span>
            </button>
            <button type="button" aria-pressed={summaryMode === "hours"} onClick={() => setSummaryMode("hours")} className={segBtn(summaryMode === "hours")}>
              Added / stopped
              <span className="font-normal">{adjust.changes.length}</span>
            </button>
            {summaryMode === "overrides" && rowsPerGate.size > 1 && (
              <div className="ml-2 w-[210px]">
                <Dropdown
                  ariaLabel="Show gate"
                  value={gateFilter}
                  onChange={setListGate}
                  options={[
                    { value: "", label: "All gates", hint: String(allOverrides.length) },
                    ...allEntries
                      .filter((e) => rowsPerGate.has(`${e.resourceGroup}|${e.gate}`))
                      .map((e) => ({
                        value: `${e.resourceGroup}|${e.gate}`,
                        label: e.gate,
                        group: RESOURCE_GROUP_LABEL[e.resourceGroup],
                        hint: String(rowsPerGate.get(`${e.resourceGroup}|${e.gate}`)),
                      })),
                  ]}
                />
              </div>
            )}
          </div>
          {summaryMode !== "hours" && <div className="flex items-center gap-5 text-[13px] text-slate-700">
            <span className="inline-flex items-center gap-1.5">
              <Sun size={14} className="text-amber-500" /> Day <strong className="font-semibold text-slate-900">{baseMc("day")} MC</strong>
            </span>
            <span className="inline-flex items-center gap-1.5">
              <Moon size={14} className="text-indigo-500" /> Night <strong className="font-semibold text-slate-900">{baseMc("night")} MC</strong>
            </span>
          </div>}
        </div>

        {summaryMode === "standard" && (
          <div className="min-h-0 flex-1 overflow-auto rounded-lg border border-slate-200">
            <table className="w-full border-collapse text-[13px]">
              <thead className="sticky top-0 z-10 bg-white">
                <tr>
                  <th rowSpan={2} className={`${th} w-[130px] border-b border-slate-300 pl-4 text-left align-bottom`}>
                    Gate
                  </th>
                  {SHIFTS.map((code) => (
                    <th key={code} colSpan={4} className={`${th} border-l border-slate-200 pt-2 text-center`}>
                      <span className="inline-flex items-center gap-1.5 text-[13px] text-slate-900">
                        {code === "day" ? <Sun size={14} className="text-amber-500" /> : <Moon size={14} className="text-indigo-500" />} {SHIFT_NAME[code]} shift
                      </span>
                    </th>
                  ))}
                  <th rowSpan={2} className={`${th} w-[130px] border-b border-l border-b-slate-300 border-l-slate-200 text-right align-bottom`}>
                    Per day (min)
                  </th>
                  <th rowSpan={2} className={`${th} min-w-[170px] border-b border-l border-b-slate-300 border-l-slate-200 pr-4 text-left align-bottom`}>
                    Special dates
                  </th>
                </tr>
                <tr>
                  {SHIFTS.map((code) => (
                    <React.Fragment key={code}>
                      <th className={`${th} w-[60px] border-b border-l border-b-slate-300 border-l-slate-200 text-right`}>MC</th>
                      <th className={`${th} w-[52px] border-b border-slate-300 text-right`} title="Manpower">
                        MP
                      </th>
                      <th className={`${th} w-[52px] border-b border-slate-300 text-center`}>OT</th>
                      <th className={`${th} w-[116px] whitespace-nowrap border-b border-slate-300 text-right`}>Capacity (min)</th>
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
                      <tr className="border-b border-indigo-100 bg-indigo-50">
                        <th scope="rowgroup" colSpan={11} className="px-4 py-1 text-left text-[12.5px] font-semibold text-indigo-800">
                          {opt.label}
                        </th>
                      </tr>
                      {gatesInGroup.map((gateName) => {
                        const g = configsByGroup[opt.id][gateName];
                        // AT-FIN's capacity is its people, already in the MP columns.
                        const byPeople = gateDayPeople(g) !== null;
                        const gateItems = allOverrides.filter((it) => it.resourceGroup === opt.id && it.gate === gateName);
                        const changed = changedKeys.has(`${opt.id}|${gateName}`);
                        return (
                          <tr
                            key={`${opt.id}-${gateName}`}
                            onClick={() => {
                              selectGate(opt.id, gateName);
                              setActiveTab("standard");
                            }}
                            title="Open in Every day"
                            className="group cursor-pointer border-b border-slate-200 transition-colors hover:bg-indigo-50"
                          >
                            <td className="whitespace-nowrap py-[7px] pl-4 pr-3 font-semibold text-slate-900 group-hover:text-indigo-700">
                              <span className="inline-flex items-center gap-1.5">
                                {gateName}
                                {changed && <span title="Unsaved changes" className="h-1.5 w-1.5 rounded-full bg-amber-500" />}
                              </span>
                            </td>
                            {SHIFTS.map((code) => {
                              const s = g.shifts[code];
                              if (!s.enabled) {
                                return (
                                  <td key={code} colSpan={4} className="whitespace-nowrap border-l border-slate-200 px-3 py-[7px] text-center text-slate-600">
                                    Shift off
                                  </td>
                                );
                              }
                              return (
                                <React.Fragment key={code}>
                                  <td className="whitespace-nowrap border-l border-slate-200 px-3 py-[7px] text-right font-semibold text-slate-900">
                                    <McCount gate={gateName} shift={s} />
                                  </td>
                                  <td className="whitespace-nowrap px-3 py-[7px] text-right">
                                    <Manpower gate={gateName} shift={s} />
                                  </td>
                                  <td className="whitespace-nowrap px-3 py-[7px] text-center">
                                    {s.otEnabled && <span className={`inline-block rounded px-1.5 py-0.5 text-[11px] font-semibold leading-none ${STATUS_STYLE.ot.pill}`}>OT</span>}
                                  </td>
                                  <td className="whitespace-nowrap px-3 py-[7px] text-right text-slate-800">{byPeople ? "—" : capText(shiftCapacityMin(s, code, gateName, s.otEnabled))}</td>
                                </React.Fragment>
                              );
                            })}
                            <td className="whitespace-nowrap border-l border-slate-200 px-3 py-[7px] text-right font-semibold text-indigo-700">
                              {byPeople ? "—" : capText(calcGateDayMin(g))}
                            </td>
                            <td className="border-l border-slate-200 py-1 pl-3 pr-4" onClick={(e) => e.stopPropagation()}>
                              {gateItems.length > 0 && (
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
                                      className="rounded px-1.5 py-0.5 text-[12px] font-medium text-indigo-700 hover:underline cursor-pointer"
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

        {summaryMode === "hours" && (
          <AdjustmentList
            model={adjust}
            onAdd={() => {
              setGateScope("gate");
              setSomeHours(true);
              setMonthOffset(0);
              setActiveTab("special");
            }}
          />
        )}

        {summaryMode === "overrides" &&
          (allOverrides.length === 0 ? (
            <div className="flex flex-1 flex-col items-center justify-center rounded-lg border border-dashed border-slate-300 py-12 text-center">
              <CalendarDays size={22} className="text-slate-300" />
              <div className="mt-2 text-[14px] font-semibold text-slate-700">No special dates</div>
              <div className="mt-1 text-[12.5px] text-slate-500">Every date uses each gate&apos;s standard capacity.</div>
              <button type="button" onClick={() => setActiveTab("special")} className={`${BTN_PRIMARY} mt-4`}>
                <CalendarDays size={14} />
                Set dates
              </button>
            </div>
          ) : (
            <div className="min-h-0 flex-1 overflow-auto rounded-lg border border-slate-200">
              <table className="w-full border-collapse text-[13px]">
                <thead className="sticky -top-px z-10 bg-white">
                  <tr className="h-9 border-b border-slate-300">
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
                <tbody className="divide-y divide-slate-200 border-b border-slate-200">
                  {[...overridesByMonth].map(([month, items]) => {
                    const open = monthsOpen[month] ?? month >= thisMonth;
                    return (
                      <React.Fragment key={month}>
                        <tr>
                          {/* Stays under the column names (h-9) while its month scrolls; tucked 1px under them, so no row shows between. */}
                          <th scope="rowgroup" colSpan={6} className="sticky top-[calc(2.25rem-2px)] z-[5] bg-indigo-50 p-0 text-left">
                            <button
                              type="button"
                              aria-expanded={open}
                              onClick={() => setMonthsOpen((prev) => ({ ...prev, [month]: !open }))}
                              className="flex w-full cursor-pointer items-center gap-1.5 px-3.5 py-1.5 text-[12.5px] font-semibold text-indigo-800 hover:bg-indigo-100 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-indigo-500"
                            >
                              <ChevronRight size={14} className={`shrink-0 transition-transform ${open ? "rotate-90" : ""}`} />
                              {dayjs(`${month}-01`).format("MMMM YYYY")} <span className="font-normal">{items.length}</span>
                            </button>
                          </th>
                        </tr>
                        {open && items.map((it) => (
                          <tr key={`${it.resourceGroup}-${it.gate}-${it.date}-${it.shift}`} className="group hover:bg-indigo-50">
                            <td className="whitespace-nowrap py-2.5 pl-4 pr-3 font-medium text-slate-900">
                              {dayjs(it.date).format("DD MMM")} <span className="font-normal text-slate-600">{dayjs(it.date).format("ddd")}</span>
                            </td>
                            <td className="whitespace-nowrap px-3 py-2.5">
                              <span className="font-semibold text-slate-900">{it.gate}</span>
                              <span className="ml-1.5 text-[12px] text-slate-600">{RESOURCE_GROUP_LABEL[it.resourceGroup]}</span>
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
                              {it.capacity}
                            </td>
                            <td className="whitespace-nowrap py-2.5 pl-3 pr-4 text-right">
                              <div className="inline-flex items-center gap-1">
                                <button
                                  type="button"
                                  onClick={() => openOnCalendar(it)}
                                  className="rounded px-2 py-1 text-[12.5px] font-medium text-indigo-700 hover:bg-indigo-100 cursor-pointer"
                                >
                                  Edit
                                </button>
                                <button
                                  type="button"
                                  onClick={() => clearSingleOverride(it)}
                                  title="Remove this special date"
                                  className="rounded px-2 py-1 text-[12.5px] font-medium text-slate-700 hover:bg-rose-50 hover:text-rose-700 cursor-pointer"
                                >
                                  Remove
                                </button>
                              </div>
                            </td>
                          </tr>
                        ))}
                      </React.Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>
          ))}
      </div>
    );
  };

  const gatesCardInfo = activeTab === "special" && gatesCard ? gatesMixOn(gatesCard.date) : null;

  return (
    <div
      className={`planning-summary-gate leveling-theme fixed inset-0 z-50 flex items-center justify-center bg-slate-950/40 p-3 sm:p-6 ${closing ? "cap-backdrop-out" : "cap-backdrop-in"}`}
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
            {tabs.map(({ id, label, Icon }) => {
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
            {/* Resets the gate chosen in the Every day tab, so it shows there only. */}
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

      {gatesCard && gatesCardInfo && (
        <GatesCard
          key={gatesCard.date}
          anchor={gatesCard.anchor}
          date={gatesCard.date}
          info={gatesCardInfo}
          changes={machineChangesOn(gatesCard.date)?.details ?? []}
          holidays={SHIFTS.filter((s) => !calendarShiftOpen(factoryCalendar, gatesCard.date, s))}
        />
      )}

      <AdjustmentDialogs model={adjust} unsaved={isDirty} />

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
                  Day and Night: {activeStandard}, {fixedShiftMin ? `${fixedShiftMin.normal} min a line` : `${resetGateToStandard(gateCfg).shifts.day.minPerShift} min shift, breaks 10 + 10 + lunch 45 min`}, OT closed.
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
                <span className="font-medium text-slate-600">{activePeople === null ? "Capacity per day" : "People per day"}</span>
                <span>
                  <span className="text-slate-400">{dayCapacityText(gateCfg)}</span>
                  <span className="mx-1.5 text-slate-300">→</span>
                  <span className="font-semibold text-indigo-600">{dayCapacityText(resetGateToStandard(gateCfg))}</span>
                </span>
              </div>
            )}

            <div className="text-[12px] text-slate-500">
              What is set by date stays as it is. Nothing is stored until you press Save; Cancel discards it.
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
      {mcText(gate, shift)}
      {types && <span className="ml-1 text-[11.5px] font-normal text-slate-600">({types})</span>}
    </>
  );
};

/** Manpower of a shift in the All Gates table: bold where capacity counts it (MANPOWER_GATES, MANPOWER_ONLY_GATES), muted
 *  where it is for information only. */
const Manpower: React.FC<{ gate: string; shift: ShiftConfig }> = ({ gate, shift }) => {
  if (shift.manpower === null) return null;
  // AT-FIN (LINE_MP_GATES) counts its people as the limit on the lines a shift opens.
  return MANPOWER_GATES.has(gate) || MANPOWER_ONLY_GATES.has(gate) || Object.prototype.hasOwnProperty.call(LINE_MP_GATES, gate) ? (
    <span className="font-semibold text-slate-900">{shift.manpower}</span>
  ) : (
    <span className="text-slate-600">{shift.manpower}</span>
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
          onChange={(e) => onChange(e.target.value)}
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

const GATES_CARD_WIDTH = 288;
/** What the chosen gates have set on one date, beside that date's tile. It only shows: the pointer passes through it. */
const GatesCard: React.FC<{ anchor: DOMRect; date: string; info: GatesOnDate; changes: string[]; holidays: Shift[] }> = ({ anchor, date, info, changes, holidays }) => {
  const ref = useRef<HTMLDivElement>(null);
  // Level with the tile, moved up where the card would pass the bottom of the window.
  useLayoutEffect(() => {
    const card = ref.current;
    if (card) card.style.top = `${Math.max(8, Math.min(anchor.top, window.innerHeight - card.offsetHeight - 8))}px`;
  });
  const fitsRight = anchor.right + GATES_CARD_WIDTH + 16 <= window.innerWidth;
  const left = fitsRight ? anchor.right + 8 : Math.max(8, anchor.left - GATES_CARD_WIDTH - 8);
  const holidayText = holidays.length === SHIFTS.length ? "Holiday" : holidays.map((s) => `${SHIFT_NAME[s]} holiday`).join(", ");

  return (
    <div
      ref={ref}
      data-gates-card
      aria-hidden
      style={{ left, width: GATES_CARD_WIDTH }}
      className="cap-card-in pointer-events-none fixed z-[60] rounded-xl border border-slate-200 bg-white px-4 py-3 text-[13px] text-slate-800 shadow-xl"
    >
      <div className="flex items-baseline justify-between gap-3">
        <span className="text-[14px] font-semibold text-slate-900">{dayjs(date).format("ddd D MMM")}</span>
        {holidayText && <span className="text-[12px] font-medium text-rose-600">{holidayText}</span>}
      </div>
      <div className="mt-0.5 text-[12px] text-slate-600">{info.text} changed from standard</div>
      <ul className="mt-2.5 space-y-2 border-t border-slate-100 pt-2.5">
        {info.set.map(({ gate, values }) => (
          <li key={gate} className="flex items-start justify-between gap-3">
            <span className="shrink-0 font-medium leading-6 text-slate-900">{gate}</span>
            <span className="flex flex-col items-end gap-1">
              {values.map(({ shifts, text, status }) => (
                <span key={text} className="inline-flex h-6 items-center gap-1.5 text-[12px] text-slate-600">
                  {shifts.includes("day") && <Sun size={13} className="shrink-0 text-amber-500" />}
                  {shifts.includes("night") && <Moon size={13} className="shrink-0 text-indigo-500" />}
                  {shifts.map((s) => SHIFT_NAME[s]).join(" + ")}
                  <span className={`rounded-md px-1.5 py-0.5 font-medium leading-4 ${STATUS_STYLE[status ?? "mix"].pill}`}>{text}</span>
                </span>
              ))}
            </span>
          </li>
        ))}
      </ul>
      {info.standardCount > 0 && (
        <div className="mt-2.5 border-t border-slate-100 pt-2.5 text-[12px] text-slate-600">Other gates ({info.standardCount}): standard</div>
      )}
      {changes.length > 0 && (
        <ul className="mt-2.5 space-y-1 border-t border-slate-100 pt-2.5 text-[12px] text-slate-600">
          {changes.map((change) => <li key={change}>{change}</li>)}
        </ul>
      )}
    </div>
  );
};

/** One Custom MC count: a label, and the number between − and + buttons. Its error shows under the row. */
const McStepper: React.FC<{ label: string; ariaLabel: string; value: number; limit: McLimit | null; onChange: (value: number) => void }> = ({ label, ariaLabel, value, limit, onChange }) => {
  const errorId = useId();
  const error = customMcError(value, limit);
  const atLimit = limit !== null && value >= limit.count;
  const stepBtn =
    "inline-flex h-full w-8 shrink-0 items-center justify-center text-slate-600 transition-colors hover:bg-indigo-50 hover:text-indigo-700 disabled:cursor-not-allowed disabled:opacity-40 cursor-pointer";
  return (
    <div>
      <div className="flex items-center justify-between gap-2">
        <span className="text-[12.5px] font-medium text-slate-700">
          {label}
          {limit && <span className="font-normal text-slate-500"> (max {limit.count})</span>}
        </span>
        <span
          className={`inline-flex h-8 w-[128px] items-center overflow-hidden rounded-lg border bg-white focus-within:ring-2 ${
            error ? "border-red-600 focus-within:ring-red-600/20" : "border-slate-300 focus-within:border-indigo-500 focus-within:ring-indigo-500/20"
          }`}
        >
          <button type="button" aria-label={`${ariaLabel}: one less`} disabled={value <= 0} onClick={() => onChange(Math.max(0, Math.ceil(value) - 1))} className={stepBtn}>
            <Minus size={14} />
          </button>
          <input
            type="number"
            min={0}
            max={limit?.count}
            aria-label={ariaLabel}
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? errorId : undefined}
            value={value}
            onChange={(e) => {
              const n = Number(e.target.value);
              if (Number.isFinite(n)) onChange(n);
            }}
            className="h-full w-full min-w-0 border-x border-slate-200 bg-transparent text-center text-[14px] font-semibold text-slate-900 outline-none [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
          />
          <button type="button" aria-label={`${ariaLabel}: one more`} disabled={atLimit} title={atLimit ? mcLimitText(limit) : undefined} onClick={() => onChange(Math.max(0, Math.floor(value) + 1))} className={stepBtn}>
            <Plus size={14} />
          </button>
        </span>
      </div>
      {error && (
        <p id={errorId} role="alert" className={`mt-1 text-right text-[11px] font-medium leading-tight ${ERROR_TEXT}`}>
          {error}
        </p>
      )}
    </div>
  );
};

/** Minutes shown (not edited) in the settings table; edited in the Shift time note. Red with its error. */
const MinutesValue: React.FC<{ on: boolean; minutes: number; error: string | null }> = ({ on, minutes, error }) => (
  <span className="inline-flex flex-col">
    <span className={error ? `font-medium ${ERROR_TEXT}` : on ? "font-medium text-slate-900" : "text-slate-400"}>{minutes} min</span>
    {error && <span className={`text-[11px] font-medium leading-tight ${ERROR_TEXT}`}>{error} Edit in Shift time.</span>}
  </span>
);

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
