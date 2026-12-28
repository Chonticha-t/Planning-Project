import React, { useState } from "react";
import { createPortal } from "react-dom";
import dayjs from "dayjs";
import { X } from "lucide-react";
import type { DayGateLoad, GateCell, GateInfo, GateMcTypeCell, PlanMode, LevelingKpiData, ProcessCategory } from "../types";
import { formatGateQuantity } from "../../Planning_Summary_Gate/utils/gateUnits";
import { LINE_MP_GATES, loadStatus, pctPillClass } from "../utils/levelingCalculations";
import { dailyGateTotals } from "../utils/dailyGateTotals";
import { mcTypesOf } from "../utils/mcTypes";
import { mpShiftGroups, mpShortText, type MpDay } from "../utils/mpLines";
import { MachineChangeLines } from "./MachineChangeLines";

interface HoverBreakdownTooltip {
  top: number;
  left: number;
  placeAbove: boolean;
  title: string;
  pctLabel: string | null;
  inGatePcs: number | null;
  inGateSheets: number | null;
  inGateLots: number | null;
  comingPcs: number | null;
  comingSheets: number | null;
  comingLots: number | null;
  needWipPcs: number | null;
  needWipSheets: number | null;
  needCount: number | null;
  totalPcs: number | null;
  totalSheets: number | null;
  totalLots: number | null;
  mcTypeDefs?: readonly { key: string; label: string }[] | null;
  mcTypeBreakdown?: Record<string, GateMcTypeCell>;
  unassignedMcType?: { loadMin: number; lotCount: number };
  /** Every machine type together (load ÷ all machines); the cell itself shows the fullest type. */
  allTypes?: { pct: number; loadMin: number; capacityMin: number | null };
  /** AT-FIN: lines and people each shift uses, per MP group, and the lots that fit in neither. */
  mpDay?: MpDay;
  /** Machines added or stopped on this date, already in the capacity. */
  machineChanges?: GateCell["machineChanges"];
}

export type GridUnitMode = "pct" | "piece" | "sheet" | "lot";

const UNIT_MODES: { mode: GridUnitMode; label: string }[] = [
  { mode: "pct", label: "Load %" },
  { mode: "piece", label: "Piece" },
  { mode: "sheet", label: "Sheet" },
  { mode: "lot", label: "Lot" },
];

interface GateLoadGridProps {
  gates: GateInfo[];
  category: ProcessCategory;
  gridData: DayGateLoad[];
  /** Source arrivals from Summary Gate, compared in required mode. */
  requiredGridData?: DayGateLoad[];
  /** AT-FIN's line plan per `gate|date` of the planned grid (mpLines.ts). */
  mpDays?: ReadonlyMap<string, MpDay>;
  planMode: PlanMode;
  onPlanModeChange: (mode: PlanMode) => void;
  kpis: LevelingKpiData;
  selectedGate?: string | null;
  /** Gate currently shown on the Gate Arrival Board */
  boardGate?: string | null;
  selectedDate?: string | null;
  onSelectCell?: (gateId: string | null, dateStr: string | null) => void;
}

const GateLoadGridView: React.FC<GateLoadGridProps> = ({
  gates,
  category,
  gridData,
  requiredGridData,
  mpDays,
  planMode,
  onPlanModeChange,
  kpis,
  selectedGate = null,
  boardGate = null,
  selectedDate = null,
  onSelectCell,
}) => {
  const [unitMode, setUnitMode] = useState<GridUnitMode>("pct");
  const [hoverTooltip, setHoverTooltip] = useState<HoverBreakdownTooltip | null>(null);
  const isCompare = planMode === "required" && Boolean(requiredGridData);

  const openHoverTooltip = (
    el: HTMLElement,
    info: Omit<HoverBreakdownTooltip, "top" | "left" | "placeAbove">
  ) => {
    const rect = el.getBoundingClientRect();
    const tooltipWidth = 240;
    const tooltipHeight = 115;
    const placeAbove = rect.bottom + tooltipHeight + 12 > window.innerHeight && rect.top > tooltipHeight + 12;
    const top = placeAbove ? rect.top - 6 : rect.bottom + 6;
    const left = Math.max(
      10,
      Math.min(rect.left + rect.width / 2 - tooltipWidth / 2, window.innerWidth - tooltipWidth - 10)
    );
    setHoverTooltip({ ...info, top, left, placeAbove });
  };

  // Keep the two tables (Required / Planned) scrolled together horizontally
  const scrollRefs = React.useRef<(HTMLDivElement | null)[]>([]);
  const syncingRef = React.useRef(false);
  const handleScroll = (idx: number) => {
    setHoverTooltip(null);
    if (syncingRef.current) return;
    const src = scrollRefs.current[idx];
    if (!src) return;
    syncingRef.current = true;
    scrollRefs.current.forEach((el, i) => {
      if (el && i !== idx) el.scrollLeft = src.scrollLeft;
    });
    requestAnimationFrame(() => {
      syncingRef.current = false;
    });
  };

  const handleCellClick = (gateId: string | null, dateStr: string | null) => {
    if (!onSelectCell) return;
    // The tooltip would stay on top of the AT-FIN summary card.
    setHoverTooltip(null);
    if (selectedGate === gateId && selectedDate === dateStr) {
      onSelectCell(null, null);
    } else {
      onSelectCell(gateId, dateStr);
    }
  };

  // Gate column width follows what it shows: 72px fits FVAC/FADL/MMOT, AT- names need a little more,
  // NON- names a little more again, and the "default" badge adds its own width, so no gate name wraps.
  const gateColumnPx = (data: DayGateLoad[]) => {
    const longest = Math.max(0, ...gates.map((g) => g.gate.length));
    const anyDefault = gates.some((g) => data.some((col) => Boolean(col.gates[g.gate]?.isDefaultMc)));
    return (longest > 7 ? 96 : longest > 5 ? 88 : 72) + (anyDefault ? 52 : 0);
  };

  // One Gate Load table (used once in Planned mode, twice in Required mode)
  const renderTable = (data: DayGateLoad[], idx: number, allowPreview: boolean, gateColumn = gateColumnPx(data)) => (
      <div
        ref={(el) => {
          scrollRefs.current[idx] = el;
        }}
        onScroll={() => handleScroll(idx)}
        className="overflow-x-auto pb-1"
      >
        <table
          className="w-full table-fixed text-center border-collapse select-none"
          style={{ minWidth: `${gateColumn + data.length * 88}px` }}
        >
          <colgroup>
            <col style={{ width: `${gateColumn}px` }} />
            {data.map((col) => (
              <col key={col.date} style={{ width: "88px" }} />
            ))}
          </colgroup>
          <thead>
            <tr>
              <th className="text-left font-bold text-[11px] text-slate-400 tracking-wider px-2.5 py-1.5 sticky left-0 bg-base-100 z-10">
                GATE
              </th>
              {data.map((col) => {
                const isToday = col.isToday;
                const isSun = col.isOff;
                const isDaySelected = selectedDate === col.date;
                return (
                  <th key={col.date} className="p-[3px] font-medium">
                    <button
                      type="button"
                      disabled={isSun}
                      onClick={() => handleCellClick(null, col.date)}
                      className={`w-full rounded-[7px] py-1.5 px-1.5 transition-all ${
                        isSun
                          ? "cursor-default"
                          : "cursor-pointer hover:bg-base-200/70"
                      } ${
                        isDaySelected
                          ? "ring-2 ring-[#4f46e5] bg-[#eef2ff] text-[#4f46e5]"
                          : isToday
                          ? "bg-[#eef2ff] text-[#4f46e5]"
                          : ""
                      }`}
                    >
                      <div
                        className={`text-[10px] uppercase font-bold leading-tight ${
                          isToday || isDaySelected
                            ? "text-[#4f46e5]"
                            : isSun
                            ? "text-rose-500"
                            : "text-slate-400"
                        }`}
                      >
                        {isToday ? "TODAY" : col.dayLabel}
                      </div>
                      <div
                        className={`text-[11.5px] font-bold tabular-nums leading-tight mt-0.5 ${
                          isToday || isDaySelected
                            ? "text-[#4f46e5]"
                            : "text-slate-600"
                        }`}
                      >
                        {col.displayDate}
                      </div>
                    </button>
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {gates.map((gateInfo, gateIdx) => {
              const gate = { id: gateInfo.gate, name: gateInfo.gate };
              const groupKeyOf = (name: string) =>
                name.startsWith("AT-")
                  ? "AUTO"
                  : name.startsWith("NON-")
                  ? "NON"
                  : name.startsWith("M")
                  ? "SMT"
                  : "GEN";
              const isNewGroup =
                category === "ALL" &&
                gateIdx > 0 &&
                groupKeyOf(gates[gateIdx - 1].gate) !== groupKeyOf(gateInfo.gate);
              const isGateSelected =
                selectedGate === gate.id && !selectedDate;
              const isGateDefaultMc = data.some((col) => Boolean(col.gates[gate.id]?.isDefaultMc));
              const typeDefs = mcTypesOf(gate.id);
              return (
                <tr key={gate.id} className={isNewGroup ? "border-t border-slate-200/90" : undefined}>
                  <td className="text-left text-xs px-2.5 py-1.5 sticky left-0 bg-base-100 z-10">
                    <button
                      type="button"
                      onClick={() => handleCellClick(gate.id, null)}
                      title={`Show ${gate.name} on the Gate Arrival Board`}
                      className={`font-bold cursor-pointer transition-colors inline-flex items-center whitespace-nowrap ${
                        selectedGate === gate.id || boardGate === gate.id
                          ? "text-[#4f46e5]"
                          : "text-base-content hover:text-[#4f46e5]"
                      }`}
                    >
                      <span>{gate.name}</span>
                      {isGateDefaultMc && (
                        <span className="ml-1.5 shrink-0 px-1.5 py-0.5 rounded text-[10px] leading-none font-semibold bg-amber-100 text-amber-800 border border-amber-300">
                          default
                        </span>
                      )}
                    </button>
                  </td>
                  {data.map((col) => {
                    const gInfo = col.gates[gate.id];
                    // The Required grid has no line plan: it shows the arrivals before leveling.
                    const mpDay = data === requiredGridData ? undefined : mpDays?.get(`${gate.id}|${col.date}`);

                    const displayBreakdown =
                      allowPreview && gInfo?.previewMcTypeBreakdown
                        ? gInfo.previewMcTypeBreakdown
                        : gInfo?.mcTypeBreakdown;

                    const showCellBreakdown = (el: HTMLElement, pctLabel: string | null) => {
                      // The selected AT-FIN cell already shows its summary card.
                      if (selectedGate === gate.id && selectedDate === col.date && Object.prototype.hasOwnProperty.call(LINE_MP_GATES, gate.id)) return;
                      openHoverTooltip(el, {
                        title: `${gate.name} · ${dayjs(col.date).format("DD/MM/YYYY")}`,
                        pctLabel,
                        inGatePcs: gInfo?.quantities?.in_gate.piece ?? 0,
                        inGateSheets: gInfo?.quantities?.in_gate.sheet ?? 0,
                        inGateLots: gInfo?.quantities?.in_gate.lot ?? 0,
                        comingPcs: gInfo?.quantities?.coming.piece ?? 0,
                        comingSheets: gInfo?.quantities?.coming.sheet ?? 0,
                        comingLots: gInfo?.quantities?.coming.lot ?? 0,
                        needWipPcs: gInfo?.quantities?.need_wip.piece ?? 0,
                        needWipSheets: gInfo?.quantities?.need_wip.sheet ?? 0,
                        needCount: gInfo?.needCount ?? 0,
                        totalPcs: gInfo?.totalPcs ?? 0,
                        totalSheets: gInfo?.totalSheets ?? 0,
                        totalLots: gInfo?.lotCount ?? 0,
                        mcTypeDefs: typeDefs,
                        mcTypeBreakdown: displayBreakdown,
                        unassignedMcType: gInfo?.unassignedMcType,
                        allTypes: gInfo?.totalPct !== undefined
                          ? { pct: gInfo.totalPct, loadMin: gInfo.loadMin, capacityMin: gInfo.capacityMin }
                          : undefined,
                        mpDay,
                        machineChanges: gInfo?.machineChanges,
                      });
                    };

                    if (!gInfo || gInfo.off || gInfo.capacityMin === 0) {
                      // A holiday is not clickable (hover still lists any lots left on it); an open day with no capacity is.
                      const isOff = !gInfo || gInfo.off;
                      const Cell = isOff ? "div" : "button";
                      return (
                        <td key={col.date} className="p-[3px] align-middle">
                          <Cell
                            {...(isOff ? {} : { type: "button" as const, onClick: () => handleCellClick(gate.id, col.date) })}
                            onMouseEnter={(e: React.MouseEvent<HTMLElement>) => {
                              if (gInfo && (gInfo.lotCount > 0 || gInfo.needCount > 0)) {
                                showCellBreakdown(e.currentTarget, isOff ? "OFF" : "No capacity");
                              }
                            }}
                            onMouseLeave={() => setHoverTooltip(null)}
                            className={`w-full h-[54px] min-h-[54px] rounded-[8px] border border-dashed flex flex-col items-center justify-center text-[10.5px] font-bold ${isOff ? "cursor-default" : "cursor-pointer"} ${
                              gInfo && gInfo.lotCount > 0
                                ? "border-rose-300 bg-rose-50 text-rose-700"
                                : "border-slate-300/55 bg-slate-50/80 text-slate-400"
                            }`}
                          >
                            <span>{isOff ? "OFF" : "No capacity"}</span>
                            {gInfo && gInfo.lotCount > 0 && (
                              <span className="text-[9px] font-semibold">{gInfo.lotCount} lots</span>
                            )}
                            {Boolean(gInfo?.needCount) && <span className="text-[9px]">{gInfo.needCount} Input WIP</span>}
                          </Cell>
                        </td>
                      );
                    }

                    const { totalPcs: pcs, totalSheets: sheets, lotCount: lots } = gInfo;
                    const isCellSelected =
                      (selectedGate === gate.id && selectedDate === col.date) ||
                      (selectedGate === null && selectedDate === col.date) ||
                      isGateSelected;

                    // MC is not entered yet: show the work, never a 0% that looks like free capacity.
                    if (!gInfo.configured || gInfo.missingPlanning > 0) {
                      return (
                        <td key={col.date} className="p-[3px] align-middle">
                          <button
                            type="button"
                            aria-pressed={isCellSelected}
                            onClick={() => handleCellClick(gate.id, col.date)}
                            onMouseEnter={(e) =>
                              showCellBreakdown(
                                e.currentTarget,
                                gInfo.missingPlanning > 0 ? "Check plan" : "Set MC"
                              )
                            }
                            onMouseLeave={() => setHoverTooltip(null)}
                            className={`w-full h-[54px] min-h-[54px] rounded-[8px] border border-dashed border-amber-300 bg-amber-50/60 text-amber-800 flex flex-col items-center justify-center gap-1 py-1 px-1.5 cursor-pointer tabular-nums ${
                              isCellSelected ? "ring-2 ring-[#4f46e5] shadow-xs" : ""
                            }`}
                          >
                            <span className="text-[11px] font-extrabold leading-none whitespace-nowrap">{gInfo.missingPlanning > 0 ? "Check plan" : "Set MC"}</span>
                            <span className="text-[9px] opacity-75 leading-none whitespace-nowrap">{lots} lots</span>
                            {gInfo.needCount > 0 && <span className="text-[9px] leading-none">{gInfo.needCount} Input WIP</span>}
                          </button>
                        </td>
                      );
                    }

                    const hasPreview =
                      allowPreview &&
                      gInfo.previewPct !== undefined &&
                      gInfo.previewPct !== gInfo.pct;

                    const displayPct = hasPreview
                      ? gInfo.previewPct!
                      : gInfo.pct;

                    const originalPct = gInfo.pct;
                    const status = loadStatus(displayPct);
                    const pillStyle = status === "red"
                      ? "bg-[#fee2e2] text-[#991b1b] border border-rose-300/45 font-bold"
                      : status === "yellow"
                      ? "bg-[#fef3c7] text-[#92400e] border border-amber-300/45 font-bold"
                      : "bg-[#d1fae5] text-[#065f46] border border-emerald-300/45 font-semibold";
                    // A gate with machine types (AT-FVAC): one tile per type, because a lot runs only on its own type.
                    const typedPct = unitMode === "pct" && typeDefs && displayBreakdown ? typeDefs : null;
                    const cellStyle = typedPct
                      ? `text-slate-600 border ${status === "red" ? "bg-[#fee2e2] border-rose-300/45" : status === "yellow" ? "bg-[#fef3c7] border-amber-300/45" : "bg-[#d1fae5] border-emerald-300/45"}`
                      : pillStyle;

                    return (
                      <td key={col.date} className="p-[3px] align-middle">
                        <button
                          type="button"
                          aria-pressed={isCellSelected}
                          onClick={() => handleCellClick(gate.id, col.date)}
                          onMouseEnter={(e) => showCellBreakdown(e.currentTarget, `${displayPct}%`)}
                          onMouseLeave={() => setHoverTooltip(null)}
                          className={`w-full h-[54px] min-h-[54px] rounded-[8px] flex flex-col items-center justify-center ${typedPct ? "gap-[5px] py-1 px-2" : "gap-1 py-1 px-1.5"} transition-all cursor-pointer tabular-nums hover:brightness-95 focus-visible:outline-2 focus-visible:outline-primary ${cellStyle} ${
                            isCellSelected
                              ? "ring-2 ring-[#4f46e5] shadow-xs"
                              : hasPreview
                              ? "border-[1.5px] border-dashed border-[#4f46e5] ring-1 ring-[#4f46e5]/20"
                              : ""
                          }`}
                        >
                          {typedPct ? (
                            <>
                              <div className="flex flex-col items-stretch gap-[4px]">
                                {typedPct.map(({ key, label }) => {
                                  const info = displayBreakdown![key];
                                  const noCapOver = !!info && info.capacityMin === 0 && info.loadMin > 0;
                                  const st = noCapOver ? "red" : info && info.pct !== null ? loadStatus(info.pct) : null;
                                  const num = st === "red" ? "text-rose-700" : st === "yellow" ? "text-amber-700" : st === "green" ? "text-emerald-700" : "text-slate-400";
                                  return (
                                    <div key={key} title={label} className="flex items-baseline justify-between gap-2 leading-none">
                                      <span className="text-[9.5px] font-bold text-slate-600">{key}</span>
                                      <span className={`text-[12px] font-extrabold whitespace-nowrap ${num}`}>
                                        {noCapOver ? "No cap" : info && info.pct !== null ? `${info.pct}%` : "—"}
                                      </span>
                                    </div>
                                  );
                                })}
                              </div>
                              <span className="text-[9px] font-medium leading-none whitespace-nowrap text-slate-500">
                                {lots} lots
                                {gInfo.needCount > 0 ? ` · ${gInfo.needCount} WIP` : ""}
                                {gInfo.unidentifiedCount > 0 ? ` · ${gInfo.unidentifiedCount} no ID` : ""}
                              </span>
                            </>
                          ) : unitMode === "pct" &&
                            (hasPreview ? (
                              <>
                                <div className="flex items-baseline gap-1 leading-none whitespace-nowrap">
                                  <span className="text-[12px] font-extrabold leading-none">
                                    {displayPct}%
                                  </span>
                                  <span className="text-[9.5px] line-through opacity-70 font-medium leading-none">
                                    {originalPct}%
                                  </span>
                                </div>
                                <span className="text-[9.5px] font-medium opacity-80 leading-none whitespace-nowrap">
                                  {lots} lots
                                </span>
                              </>
                            ) : (
                              <>
                                <span className="text-[12.5px] font-extrabold leading-none whitespace-nowrap">
                                  {displayPct}%
                                </span>
                                <span className="text-[9.5px] font-medium opacity-80 leading-none whitespace-nowrap">
                                  {lots} lots
                                </span>
                              </>
                            ))}

                          {unitMode === "piece" && (
                            <>
                              <span className="text-[12px] font-extrabold leading-none whitespace-nowrap">
                                {formatGateQuantity(pcs, "piece")}
                              </span>
                              <span className="text-[9.5px] font-medium opacity-80 leading-none whitespace-nowrap">
                                pcs · {lots} lots
                              </span>
                            </>
                          )}

                          {unitMode === "sheet" && (
                            <>
                              <span className="text-[12px] font-extrabold leading-none whitespace-nowrap">
                                {formatGateQuantity(sheets, "sheet")}
                              </span>
                              <span className="text-[9.5px] font-medium opacity-80 leading-none whitespace-nowrap">
                                sheets · {lots} lots
                              </span>
                            </>
                          )}

                          {unitMode === "lot" && (
                            <>
                              <span className="text-[12.5px] font-extrabold leading-none whitespace-nowrap">
                                {lots}
                              </span>
                              <span className="text-[9.5px] font-medium opacity-80 leading-none whitespace-nowrap">
                                lots
                              </span>
                            </>
                          )}
                          {!typedPct && (gInfo.needCount > 0 || gInfo.unidentifiedCount > 0) && (
                            <span className="text-[9px] opacity-80 leading-none whitespace-nowrap">
                              {gInfo.needCount > 0 ? `${gInfo.needCount} Input WIP` : ""}
                              {gInfo.unidentifiedCount > 0 ? ` ${gInfo.unidentifiedCount} no lot ID` : ""}
                            </span>
                          )}
                        </button>
                      </td>
                    );
                  })}
                </tr>
              );
            })}
          </tbody>
          {gates.length > 0 && (
            <tfoot>
              <tr className="border-t-2 border-indigo-100">
                <th scope="row"
                  title="Combined workload across the displayed gates. The same lot can be counted again at another gate."
                  className="sticky left-0 z-10 bg-base-100 px-2.5 py-2 text-left">
                  <div className="text-[11px] font-extrabold tracking-wide text-base-content">TOTAL</div>
                </th>
                {data.map((col) => {
                  const total = dailyGateTotals(col, gates);
                  const loadLabel = total.pct !== null ? `${total.pct}%`
                    : total.off && total.loadMin === 0 ? "OFF"
                    : total.capacityMin === 0 && total.incompleteGates === 0 ? "No capacity" : "N/A";
                  // With AT-FIN (people) next to gates counted in minutes there is no common %: only the lots, without a load color.
                  const lotsOnly = total.mixed && loadLabel !== "OFF";
                  const mainValue = unitMode === "pct" && !lotsOnly ? loadLabel
                    : unitMode === "piece" ? formatGateQuantity(total.totalPcs, "piece")
                    : unitMode === "sheet" ? formatGateQuantity(total.totalSheets, "sheet")
                    : formatGateQuantity(total.lotCount, "lot");
                  const preview = allowPreview && gates.some(({ gate }) => col.gates[gate]?.previewPct !== undefined);
                  const isZero = total.lotCount === 0 && total.totalPcs === 0;
                  const totalStyle = isZero
                    ? "bg-slate-50/80 text-slate-400"
                    : lotsOnly
                    ? "bg-base-200 text-base-content"
                    : total.pct !== null
                    ? pctPillClass(total.pct)
                    : total.incompleteGates > 0
                    ? "bg-amber-50/60 text-amber-800"
                    : total.overloadGates > 0
                    ? "bg-rose-50 text-rose-700"
                    : "bg-slate-50/80 text-slate-400";
                  const totalStatus = total.pct !== null ? loadStatus(total.pct) : null;
                  const totalBorder = preview
                    ? "border-dashed border-[#4f46e5]"
                    : isZero
                    ? "border-dashed border-slate-300/55"
                    : lotsOnly
                    ? "border-slate-300/55"
                    : totalStatus === "red"
                    ? "border-rose-300/45"
                    : totalStatus === "yellow"
                    ? "border-amber-300/45"
                    : totalStatus === "green"
                    ? "border-emerald-300/45"
                    : total.incompleteGates > 0
                    ? "border-dashed border-amber-300"
                    : total.overloadGates > 0
                    ? "border-dashed border-rose-300"
                    : "border-dashed border-slate-300/55";
                  return (
                    <td key={col.date} className="p-[3px] align-top">
                      <div
                        data-daily-total={col.date}
                        data-total-unit={unitMode}
                        data-preview={preview || undefined}
                        onMouseEnter={(e) =>
                          openHoverTooltip(e.currentTarget, {
                            title: `TOTAL · ${dayjs(col.date).format("DD/MM/YYYY")}`,
                            pctLabel: lotsOnly ? null : loadLabel,
                            inGatePcs: total.inGatePcs,
                            inGateSheets: total.inGateSheets,
                            inGateLots: total.inGateLots,
                            comingPcs: total.comingPcs,
                            comingSheets: total.comingSheets,
                            comingLots: total.comingLots,
                            needWipPcs: total.needWipPcs,
                            needWipSheets: total.needWipSheets,
                            needCount: total.needCount,
                            totalPcs: total.totalPcs,
                            totalSheets: total.totalSheets,
                            totalLots: total.lotCount,
                          })
                        }
                        onMouseLeave={() => setHoverTooltip(null)}
                        className={`flex h-[54px] min-h-[54px] w-full flex-col items-center justify-center gap-1 rounded-[8px] border px-1 py-1 tabular-nums ${totalStyle} ${totalBorder}`}>
                        <span className="max-w-full shrink-0 truncate text-[12px] font-extrabold leading-none">{mainValue}</span>
                        {!(loadLabel === "OFF" && total.lotCount === 0 && total.totalPcs === 0) && (
                          <span className="max-w-full shrink-0 truncate text-[9.5px] font-medium leading-none opacity-80">
                            {unitMode === "pct" && !lotsOnly
                              ? `${formatGateQuantity(total.lotCount, "lot")} lots`
                              : unitMode === "piece"
                              ? `pcs · ${formatGateQuantity(total.lotCount, "lot")} lots`
                              : unitMode === "sheet"
                              ? `sheets · ${formatGateQuantity(total.lotCount, "lot")} lots`
                              : "lots"}
                          </span>
                        )}
                        {Boolean(total.needCount || total.unidentifiedCount) && (
                          <span className="max-w-full shrink-0 truncate text-[9px] leading-none opacity-80">
                            {total.needCount ? `${total.needCount} Input WIP` : ""}{total.unidentifiedCount ? ` ${total.unidentifiedCount} no ID` : ""}
                          </span>
                        )}
                      </div>
                    </td>
                  );
                })}
              </tr>
            </tfoot>
          )}
        </table>
      </div>
  );

  return (
    <div className="flex flex-col gap-2.5 p-4 rounded-2xl bg-base-100 border border-base-content/9 shadow-xs">
      {/* Header Row with Unit Switcher & Compact Summary Badges */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2.5">
          <h3 className="font-bold text-sm tracking-wide text-base-content uppercase">
            Gate Load by Day
          </h3>

          {/* Display Units Switcher matching GateMatrixTable (Load % | Piece | Sheet | Lot) */}
          <div
            role="group"
            aria-label="Display units"
            className="inline-flex shrink-0 items-center gap-0.5 rounded-lg border border-base-content/9 bg-base-100 p-0.5"
          >
            {UNIT_MODES.map(({ mode, label }) => (
              <button
                key={mode}
                type="button"
                aria-pressed={unitMode === mode}
                onClick={() => setUnitMode(mode)}
                className={`rounded-md px-2.5 py-1 text-[11px] font-medium transition-colors cursor-pointer focus-visible:outline-2 focus-visible:outline-primary ${
                  unitMode === mode
                    ? "bg-primary text-primary-content shadow-xs"
                    : "text-base-content/70 hover:bg-base-200"
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          {/* Redesigned Status Summary Chips (Clean & Scannable) */}
          <div className="inline-flex flex-wrap items-center gap-1.5 tabular-nums">
            {/* 1. Overload Cells */}
            <div
              title={kpis.overloadDetail}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-base-100 border border-base-content/9 text-xs"
            >
              <span className="text-base-content/60 font-medium">Overload</span>
              <span className="font-bold text-base-content">
                {kpis.overloadCells}
              </span>
              {kpis.overloadCellsRequired !== kpis.overloadCells && (
                <span className="text-[10.5px] text-base-content/40">
                  (was {kpis.overloadCellsRequired})
                </span>
              )}
            </div>

            {/* 2. Late / At Risk Lots */}
            <div
              title={`${kpis.lateDetail}${kpis.orderCards ? ` · ${kpis.orderCards} with impossible gate order` : ""}`}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-base-100 border border-base-content/9 text-xs"
            >
              <span className="text-base-content/60 font-medium">
                After must-out
              </span>
              <span className="font-bold text-base-content">
                {kpis.lateCards}
              </span>
            </div>

            {/* 3. Moved Lots */}
            <div
              title={`${kpis.movedEarlier} earlier · ${kpis.movedLater} delay`}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-base-100 border border-base-content/9 text-xs"
            >
              <span className="text-base-content/60 font-medium">Moved</span>
              <span className="font-bold text-base-content">
                {kpis.movedCount}
                <span className="text-base-content/40 font-normal">
                  /{kpis.totalCount}
                </span>
              </span>
            </div>
          </div>

          {/* Active Selection Pill */}
          {(selectedGate || selectedDate) && (
            <button
              type="button"
              onClick={() => onSelectCell?.(null, null)}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-[#eef2ff] border border-indigo-200 text-xs font-semibold text-[#4f46e5] hover:bg-indigo-100/80 transition-colors cursor-pointer tabular-nums"
              title="Click to clear selection"
            >
              <span>
                {[
                  selectedGate,
                  selectedDate ? dayjs(selectedDate).format("DD/MM/YYYY") : null,
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </span>
              <X size={12} />
            </button>
          )}
        </div>

        {/* Required / Planned Toggle matching GateMatrixTable */}
        <div
          role="group"
          aria-label="Plan mode"
          className="inline-flex shrink-0 items-center gap-0.5 rounded-lg border border-base-content/9 bg-base-100 p-0.5"
        >
          <button
            type="button"
            onClick={() => onPlanModeChange("planned")}
            className={`rounded-md px-3 py-1 text-xs font-medium transition-colors cursor-pointer ${
              planMode === "planned"
                ? "bg-primary text-primary-content shadow-xs"
                : "text-base-content/70 hover:bg-base-200"
            }`}
          >
            Planned
          </button>
          <button
            type="button"
            onClick={() => onPlanModeChange("required")}
            className={`rounded-md px-3 py-1 text-xs font-medium transition-colors cursor-pointer ${
              planMode === "required"
                ? "bg-primary text-primary-content shadow-xs"
                : "text-base-content/70 hover:bg-base-200"
            }`}
          >
            Required
          </button>
        </div>
      </div>

      {isCompare ? (
        <div className="flex flex-col gap-3">
          <div>
            <div className="mb-1 flex items-center gap-2 text-xs font-bold tracking-wide text-base-content/70">
              <span className="h-2 w-2 rounded-full bg-base-content/40" />
              REQUIRED
              <span className="font-normal text-base-content/50">· arrival dates from Summary Gate · before OT</span>
            </div>
            {/* Both tables scroll together, so they share one gate column width. */}
            {renderTable(requiredGridData ?? [], 0, false, gateColumnPx([...(requiredGridData ?? []), ...gridData]))}
          </div>
          <div>
            <div className="mb-1 flex items-center gap-2 text-xs font-bold tracking-wide text-[#4f46e5]">
              <span className="h-2 w-2 rounded-full bg-[#4f46e5]" />
              PLANNED
              <span className="font-normal text-base-content/50">· after leveling</span>
            </div>
            {renderTable(gridData, 1, false, gateColumnPx([...(requiredGridData ?? []), ...gridData]))}
          </div>
        </div>
      ) : (
        renderTable(gridData, 0, true)
      )}

      {hoverTooltip &&
        typeof document !== "undefined" &&
        createPortal(
          <div
            style={{
              top: hoverTooltip.top,
              left: hoverTooltip.left,
              transform: hoverTooltip.placeAbove ? "translateY(-100%)" : undefined,
              backgroundColor: "var(--color-base-100, #fff)",
            }}
            className="planning-summary-gate leveling-theme pointer-events-none fixed z-[150] min-w-[210px] max-w-[280px] rounded-lg border border-base-300 bg-base-100 px-2.5 py-1.5 text-[11px] leading-snug shadow-lg flex flex-col gap-0.5"
          >
            <div className="flex items-center justify-between gap-2 font-bold text-base-content pb-0.5 border-b border-base-200">
              <span>{hoverTooltip.title}</span>
              {hoverTooltip.pctLabel && (
                <span className="font-extrabold text-base-content/80 tabular-nums">
                  {hoverTooltip.pctLabel}
                </span>
              )}
            </div>
            {(() => {
              const formatRowVal = (
                pcs: number | null,
                sheets: number | null,
                lots: number | null,
                isNeed = false
              ) => {
                if (unitMode === "sheet") {
                  return `${formatGateQuantity(sheets, "sheet")} sheets (${lots ?? 0} ${isNeed ? "Input WIP" : "lots"})`;
                }
                if (unitMode === "lot") {
                  return `${lots ?? 0} ${isNeed ? "Input WIP" : "lots"}`;
                }
                return `${formatGateQuantity(pcs, "piece")} pcs (${lots ?? 0} ${isNeed ? "Input WIP" : "lots"})`;
              };
              const formatTotalVal = (
                pcs: number | null,
                sheets: number | null,
                lots: number | null
              ) => {
                if (unitMode === "sheet") {
                  return `${formatGateQuantity(sheets, "sheet")} sheets`;
                }
                if (unitMode === "lot") {
                  return `${formatGateQuantity(lots, "lot")} lots`;
                }
                return `${formatGateQuantity(pcs, "piece")} pcs`;
              };
              return (
                <>
                  <div className="flex items-center justify-between gap-2 whitespace-nowrap text-blue-600">
                    <span>In Gate:</span>
                    <span className="font-semibold tabular-nums">
                      {formatRowVal(hoverTooltip.inGatePcs, hoverTooltip.inGateSheets, hoverTooltip.inGateLots)}
                    </span>
                  </div>
                  <div className="flex items-center justify-between gap-2 whitespace-nowrap text-cyan-600">
                    <span>Coming:</span>
                    <span className="font-semibold tabular-nums">
                      {formatRowVal(hoverTooltip.comingPcs, hoverTooltip.comingSheets, hoverTooltip.comingLots)}
                    </span>
                  </div>
                  <div className="flex items-center justify-between gap-2 whitespace-nowrap text-orange-600">
                    <span>Input WIP:</span>
                    <span className="font-semibold tabular-nums">
                      {formatRowVal(hoverTooltip.needWipPcs, hoverTooltip.needWipSheets, hoverTooltip.needCount, true)}
                    </span>
                  </div>
                  <div className="flex items-center justify-between gap-2 whitespace-nowrap font-bold pt-0.5 border-t border-base-200 text-base-content">
                    <span>Total:</span>
                    <span className="font-black tabular-nums">
                      {formatTotalVal(hoverTooltip.totalPcs, hoverTooltip.totalSheets, hoverTooltip.totalLots)}
                    </span>
                  </div>
                  {hoverTooltip.mcTypeDefs && hoverTooltip.mcTypeBreakdown && (
                    <div className="pt-1 mt-0.5 border-t border-base-200 flex flex-col gap-0.5">
                      {hoverTooltip.mcTypeDefs.map(({ key, label }) => {
                        const info = hoverTooltip.mcTypeBreakdown?.[key];
                        if (!info) return null;
                        const noCapOver = info.capacityMin === 0 && info.loadMin > 0;
                        const st = noCapOver ? "red" : info.pct !== null ? loadStatus(info.pct) : null;
                        const textCls =
                          st === "red"
                            ? "text-rose-600"
                            : st === "yellow"
                            ? "text-amber-700"
                            : "text-slate-700";
                        return (
                          <div key={key} className={`flex items-center justify-between gap-2 whitespace-nowrap ${textCls}`}>
                            <span className="font-semibold">{label}:</span>
                            <span className="font-bold tabular-nums">
                              {noCapOver ? "No cap" : info.pct !== null ? `${info.pct}%` : "—"}
                              <span className="font-normal text-slate-500 ml-1">
                                ({Math.round(info.loadMin).toLocaleString()}
                                {info.capacityMin !== null ? `/${Math.round(info.capacityMin).toLocaleString()}` : ""}m · {info.lotCount})
                              </span>
                            </span>
                          </div>
                        );
                      })}
                      {hoverTooltip.allTypes && (
                        <div
                          className="flex items-center justify-between gap-2 whitespace-nowrap text-slate-500"
                          title="Every machine together. The cell shows the fullest type, because a lot runs only on its own type."
                        >
                          <span>All types:</span>
                          <span className="tabular-nums">
                            {hoverTooltip.allTypes.pct}%
                            <span className="ml-1">
                              ({Math.round(hoverTooltip.allTypes.loadMin).toLocaleString()}
                              {hoverTooltip.allTypes.capacityMin !== null ? `/${Math.round(hoverTooltip.allTypes.capacityMin).toLocaleString()}` : ""}m)
                            </span>
                          </span>
                        </div>
                      )}
                      {hoverTooltip.unassignedMcType && hoverTooltip.unassignedMcType.lotCount > 0 && (
                        <div className="flex items-center justify-between gap-2 whitespace-nowrap text-amber-700">
                          <span>No type:</span>
                          <span className="font-semibold tabular-nums">
                            {Math.round(hoverTooltip.unassignedMcType.loadMin).toLocaleString()}m ({hoverTooltip.unassignedMcType.lotCount} lots)
                          </span>
                        </div>
                      )}
                    </div>
                  )}
                  {hoverTooltip.mpDay && (
                    <div className="pt-1 mt-0.5 border-t border-base-200 flex flex-col gap-0.5 tabular-nums">
                      {(["day", "night"] as const).map((code) => {
                        const shift = hoverTooltip.mpDay!.plan.shifts[code];
                        if (!shift.open) return null;
                        return (
                          <div key={code} className="flex flex-col">
                            <div className="flex items-center justify-between gap-2 whitespace-nowrap">
                              <span className="font-semibold">{code === "day" ? "D/S" : "N/S"}:</span>
                              <span className="font-bold">{shift.linesUsed}{shift.lines === null ? "" : `/${shift.lines}`} {shift.linesUsed === 1 && shift.lines === null ? "line" : "lines"} · People {shift.peopleUsed}/{shift.people ?? "–"}</span>
                            </div>
                            {shift.lineList.length > 0 && (
                              <span className="text-right text-slate-500">
                                {mpShiftGroups(shift).map((group) => `MP ${group.mp} × ${group.lines} ${group.pct}%`).join(" · ")}
                              </span>
                            )}
                          </div>
                        );
                      })}
                      {mpShortText(hoverTooltip.mpDay) && <span className="font-bold text-rose-600">{mpShortText(hoverTooltip.mpDay)}</span>}
                      {hoverTooltip.mpDay.plan.over.length > 0 && (
                        <span className="font-bold text-rose-600">
                          {hoverTooltip.mpDay.plan.over.length} lot{hoverTooltip.mpDay.plan.over.length === 1 ? "" : "s"} over capacity. Click for what to change.
                        </span>
                      )}
                    </div>
                  )}
                  {hoverTooltip.machineChanges && (
                    <div className="pt-1 mt-0.5 border-t border-base-200">
                      <MachineChangeLines changes={hoverTooltip.machineChanges} />
                    </div>
                  )}
                </>
              );
            })()}
          </div>,
          document.body
        )}
    </div>
  );
};

export const GateLoadGrid = React.memo(GateLoadGridView);
