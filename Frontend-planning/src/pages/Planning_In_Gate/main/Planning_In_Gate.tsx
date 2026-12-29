import { Fragment, useEffect, useMemo, useRef, useState, useTransition } from "react";
import dayjs from "dayjs";
import toast from "react-hot-toast";
import { History, Maximize2, Minimize2, RotateCcw, SlidersHorizontal } from "lucide-react";
import "../../Planning_Summary_Gate/gateTheme.css";
import { useAuth } from "@/context/AuthContext";
import { ConfirmReorderModal } from "../../Capacity_Leveling/components/ConfirmReorderModal";
import { dayAdjustment, peopleGateReason } from "../../Capacity_Leveling/utils/capacityChanges";
import usePlanningInGate, { type StagedReorder } from "../hooks/usePlanningInGate";
import { useInGateOrderHistory } from "../hooks/useInGateOrderHistory";
import { InGateHeader } from "../components/InGateHeader";
import { ApiMonthlySummary } from "../components/ApiMonthlySummary";
import { HistoryPanel } from "../components/HistoryPanel";
import { PlannedDateDropdown } from "../components/PlannedDateDropdown";
import { ResetInGateOrderModal } from "../components/ResetInGateOrderModal";
import { useDebouncedValue } from "../hooks/useDebouncedValue";
import { gateRevisionLabel, gateRevisionOf } from "../utils/savedPlan";
import { SavedPlanSkeleton } from "../components/SavedPlanSkeleton";
import { LineBoard, type PlaceByHand } from "../components/LineBoard";
import { useExtraMachines } from "../hooks/useExtraMachines";
import { useGateMachines } from "../hooks/useGateMachines";
import { useLineBoard } from "../hooks/useLineBoard";
import { shiftOff } from "../../Capacity_Leveling/utils/shiftCalendar";
import { LineSummary } from "../components/LineSummary";
import { OutputSection } from "../components/OutputSection";
import { AdjustCapacityDialog, UndoChangeDialog, type DialogDay } from "../components/AdjustCapacityDialog";
import { ConfirmMoveDialog } from "../components/ConfirmMoveDialog";
import { boardChangeEffect, boardUndoEffect, dayText } from "../utils/changeEffect";
import { SHIFT_START, startChoices } from "../utils/extraLines";
import { removePin } from "../utils/lotPins";

type DropArgs = Parameters<PlaceByHand["onPlace"]>;
/** A dialog or dropdown that is open: Escape closes that first. */
const OPEN_LAYER = '[role="dialog"], [role="alertdialog"], [aria-haspopup="listbox"][aria-expanded="true"]';
interface Drop { lotId: DropArgs[0]; spot: DropArgs[1]; target: DropArgs[2] }

const Planning_In_Gate = () => {
  const { requirePlanner } = useAuth();
  const {
    today, category, view, date, setDate, month, setMonth, unit, setUnit, search, setSearch,
    workMode, setWorkMode, outputScope, setOutputScope, exporting,
    saved, loading, error, reload, finished, monthly,
    gates, gate, setSelectedGate, gateRows, dayPlanLots, scheduledDates, stepDate, visible,
    allocations, monthAllocations, planNightCardIds, activeQueueLots, output, dayCapacity, factoryNow,
    changeCategory, changeView, countText, refresh, exportPlan,
    hasUnsavedChanges, saving, currentOrder, hasSavedCurrentOrder, isCurrentScopeReset, canResetOrder,
    pendingDiff, historyRefreshToken,
    stageReorderById, confirmReorder, undoOrder, resetCurrentOrder, saveOrder,
    pins, dayIds, pinReady, stagePins, pinClashes,
  } = usePlanningInGate();
  const [historyOpen, setHistoryOpen] = useState(false);
  const [resetModalOpen, setResetModalOpen] = useState(false);
  const [pendingReorder, setPendingReorder] = useState<StagedReorder | null>(null);
  // A lot dropped on a line, asked before it moves.
  const [pendingDrop, setPendingDrop] = useState<Drop | null>(null);
  // The Adjust capacity dialog: { stopping: "F-49-35" } stops that line, {} adds or stops any.
  const [machineChange, setMachineChange] = useState<{ stopping?: string } | null>(null);
  // The stored change to undo, asked first.
  const [undoId, setUndoId] = useState<string | null>(null);
  const [justAdded, setJustAdded] = useState<{ mcNo: string } | null>(null);
  const outputRef = useRef<HTMLDetailsElement>(null);
  const showOutput = () => {
    if (!outputRef.current) return;
    outputRef.current.open = true;
    outputRef.current.scrollIntoView({ behavior: "smooth", block: "nearest" });
  };
  const showLines = view === "day" && Boolean(saved && gate);
  const [fullView, setFullView] = useState(false);
  const full = fullView && showLines;
  // Esc leaves the full view, as on the Planning Leveling board. Capture: an open dialog is still there to be seen.
  useEffect(() => {
    if (!full) return;
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape" && !document.querySelector(OPEN_LAYER)) setFullView(false); };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [full]);
  const gateMachines = useGateMachines(showLines);
  const extraMachines = useExtraMachines(date, date, view === "day");
  // A later date shares its full shifts over the lines again only once a machine is, or is about to be, changed on it.
  const later = date > today;
  const boardNow = factoryNow ?? (later && (machineChange || extraMachines.machines.some((item) => item.gate === gate)) ? SHIFT_START.day : null);
  const fullCapacity = saved?.snapshot.capacity?.[gate]?.[date];
  const shiftsOff = useMemo(() => {
    const offOf = (shift: "day" | "night") => (saved ? shiftOff(saved.snapshot, fullCapacity, date, shift) : null);
    return { day: offOf("day"), night: offOf("night") };
  }, [saved, fullCapacity, date]);
  const lineBoard = useLineBoard({
    gate, date, lots: activeQueueLots, capacity: dayCapacity, fullCapacity, gateDays: saved?.snapshot.capacity?.[gate],
    requiredCapacity: saved?.snapshot.requiredCapacity?.[gate]?.[date],
    machines: gateMachines, allocations, extras: extraMachines.machines, now: boardNow, nightCardIds: planNightCardIds,
    pins, dayIds,
  });
  const previewDrop = (drop: Drop) => lineBoard.previewDrop(drop.lotId, drop.spot.lineKey, drop.spot.shift, drop.target);
  // Worked out on the board shown now, which can change while the dialog is open.
  const move = pendingDrop && previewDrop(pendingDrop);
  const dropGone = Boolean(pendingDrop && !move);
  useEffect(() => {
    if (!dropGone) return;
    setPendingDrop(null);
    toast.error("The board changed, so this move no longer fits. Check the lot and drag it again.");
  }, [dropGone]);
  const placeByHand: PlaceByHand | undefined = pinReady ? {
    onPlace: (lotId, spot, target) => void requirePlanner(() => {
      if (previewDrop({ lotId, spot, target })) setPendingDrop({ lotId, spot, target });
    }),
    onGiveBack: (lotId) => void requirePlanner(() => stagePins(removePin(pins, lotId))),
  } : undefined;
  const dialogDay: DialogDay = useMemo(() => ({
    gate, date, today, day: fullCapacity, clock: lineBoard.clock, now: factoryNow,
    changes: extraMachines.machines.filter((item) => item.gate === gate && item.date === date), machines: gateMachines.filter((machine) => machine.gate === gate),
  }), [gate, date, today, fullCapacity, lineBoard.clock, factoryNow, extraMachines.machines, gateMachines]);
  const timeLeft = factoryNow === null || startChoices(factoryNow, lineBoard.runs, { schedule: lineBoard.schedule, otOn: lineBoard.otOn }).length > 0;
  // Why the gate's machines cannot be added or stopped on this date.
  const gateBlocked = peopleGateReason(gate)
    ?? (extraMachines.schemaMissing ? "Not set up yet: database table missing"
    : !extraMachines.ready ? extraMachines.error ?? "Loading…"
    : !lineBoard.runs.day && !lineBoard.runs.night ? "The gate is closed on this date"
    : !timeLeft ? "Today's shifts have ended" : null);
  const canChange = date >= today;
  const canClose = canChange && !gateBlocked && extraMachines.closeReady;
  const choices = useMemo(() => dayAdjustment(dialogDay.day, dialogDay.changes, dialogDay.machines, dialogDay.clock, dialogDay.now), [dialogDay]);
  const adjustBlocked = gateBlocked ?? (choices.open.length || (canClose && choices.close.length) ? null
    : lineBoard.stopped.length ? "No other machine to add. Undo a stop on its line instead."
    : `All ${lineBoard.lines.length} machines already run`);
  const undoing = extraMachines.machines.find((item) => item.id === undoId);
  const undoEffect = undoId ? lineBoard.previewUndo(undoId) : null;
  const refreshAll = () => { refresh(); extraMachines.reload(); };
  const orderHistory = useInGateOrderHistory(gate, date, historyOpen, historyRefreshToken);
  // The queue follows the Capacity Leveling revision of the chosen gate (FVAC r3).
  const gateRevision = gateRevisionOf(saved, gate);
  const planLabel = gateRevisionLabel(saved, gate);

  const handleDragReorder = (movingLotId: string, targetLotId: string, position: "before" | "after") => {
    void requirePlanner(() => {
      const staged = stageReorderById(movingLotId, targetLotId, position);
      if (staged) {
        setPendingReorder(staged);
      }
    });
  };
  // Tables filter after typing pauses, so each keystroke does not re-filter or re-query routing.
  // Search is not part of the table keys: a key change would remount the table and refetch routing.
  const tableSearch = useDebouncedValue(search, 250);

  const lotsPerScheduledDate = useMemo(() => {
    const map: Record<string, number> = {};
    for (const row of gateRows) {
      if (row.plannedDate) {
        map[row.plannedDate] = (map[row.plannedDate] || 0) + 1;
      }
    }
    return map;
  }, [gateRows]);

  // Switching gate re-renders a large monthly table: the tab moves at once and the content follows as a transition.
  const [gateSwitching, startGateSwitch] = useTransition();
  const [clickedGate, setClickedGate] = useState<string | null>(null);
  const shownGate = gateSwitching && clickedGate ? clickedGate : gate;
  // Gates in line order (FPC-GEN, FPC-AUTO, FPC-NON, SMT), split by a divider in the gate bar.
  const gateGroups = useMemo(() => {
    const groupOf = (name: string) => name.startsWith("AT-") ? "FPC-AUTO" : name.startsWith("NON-") ? "FPC-NON"
      : ["MMOT", "MBLK", "MFIN"].includes(name) ? "SMT" : "FPC-GEN";
    return ["FPC-GEN", "FPC-AUTO", "FPC-NON", "SMT"]
      .map(title => ({ title, gates: gates.filter(item => groupOf(item.gate) === title) }))
      .filter(group => group.gates.length > 0);
  }, [gates]);
  const switchGate = (next: string) => {
    setClickedGate(next);
    startGateSwitch(() => setSelectedGate(next));
  };
  return <div className="planning-summary-gate flex flex-col gap-2.5 w-full">
    <InGateHeader snapshotOnly busy={loading || exporting || (finished.loading && !finished.ready) || monthly.loading} exportDisabled={!saved || Boolean(error) || !visible.length}
      monthStatus={monthly.loading ? "Loading observed output…" : monthly.error ? (monthly.data ? "Showing last checked output" : "Observed output unavailable") : undefined}
      view={view} onViewChange={changeView} month={month} thisMonth={today.slice(0, 7)} onMonthChange={setMonth}
      unit={unit} onUnitChange={setUnit} category={category} onCategoryChange={changeCategory}
      date={date} todayStr={today} onDateChange={setDate} prevDate={stepDate(date, -1)} nextDate={stepDate(date, 1)} orderBy="plan" onOrderByChange={() => {}}
      search={search} onSearchChange={setSearch}
      searchLots={view === "month" ? gateRows.filter(row => row.plannedDate.startsWith(`${month}-`)) : dayPlanLots} onExcel={() => void exportPlan()} onRefresh={refreshAll}
      workMode={workMode} onWorkModeChange={setWorkMode} />
    {saved && error && <div role="alert" className="rounded-xl border border-warning/30 bg-warning/10 p-3 text-sm">
      {error} Showing the last loaded plan. <button type="button" className="btn btn-xs ml-2" onClick={reload}>Retry plan</button>
    </div>}
    {!saved && loading && view === "day" ? <SavedPlanSkeleton />
      : !saved && error && view === "day" ? <div role="alert" className="rounded-xl border border-error/30 bg-error/10 p-5">
        <p>{error}</p><button type="button" className="btn btn-sm mt-3" onClick={reload}>Retry</button>
      </div>
      : !saved && view === "day" ? <div role="status" className="rounded-xl bg-base-100 border border-base-300 p-8 text-center">
        No saved plan yet. Save a plan in Planning Leveling, then refresh this page.
      </div>
      : <>
        {view === "month" && !saved && <div role={error ? "alert" : "status"} className="rounded-xl border border-base-300 bg-base-100 p-3 text-sm">
          {loading ? "Loading saved arrivals…" : error ? "Saved arrivals are unavailable. Observed output can still be viewed." : "No saved plan available. Showing observed output only."}
          {error && <button type="button" className="btn btn-xs ml-2" onClick={reload}>Retry plan</button>}
        </div>}
        {/* The gate name only; the plan revision and order revision are on hover and in History. */}
        {showLines && saved && <LineSummary board={lineBoard} gate={gate} shiftsOff={shiftsOff} output={output} onShowOutput={showOutput} title={[
          gateRevision
            ? `${planLabel} · saved ${dayjs(gateRevision.savedAt).isValid() ? dayjs(gateRevision.savedAt).format("DD/MM HH:mm") : gateRevision.savedAt} · ${gateRevision.savedByName}\nLot status as at this save`
            : `${planLabel} · follows Summary Gate live`,
          hasSavedCurrentOrder && currentOrder && !isCurrentScopeReset
            ? `In Gate order Version ${currentOrder.revision} · saved by ${currentOrder.updatedBy} · ${dayjs(currentOrder.updatedAt).format("DD/MM HH:mm")}`
            : null,
        ].filter(Boolean).join("\n")} />}
        <div className={full ? "fixed inset-0 z-[100] overflow-auto overscroll-contain bg-base-100" : "rounded-2xl bg-base-100 border border-base-300 shadow-xs overflow-visible"}>
          {(gates.length > 0 || (view === "day" && saved && gate)) && <div className={`flex flex-wrap items-center justify-between gap-3 px-4 sm:px-5 ${full ? "sticky top-0 z-30 border-b border-base-300 bg-base-100 py-3" : "pt-4 sm:pt-5"}`}>
            {gates.length > 0 && <div role="group" aria-label="Gate" className="inline-flex h-8 max-w-full items-center gap-0.5 overflow-x-auto rounded-lg border border-base-300 bg-base-100 p-0.5">
              {gateGroups.map((group, groupIndex) => <Fragment key={group.title}>
                {groupIndex > 0 && <span aria-hidden className="mx-0.5 h-4 w-px shrink-0 bg-base-300" />}
                {group.gates.map(item => <button key={item.gate} type="button" aria-pressed={shownGate === item.gate}
                  onClick={() => switchGate(item.gate)} title={`${item.gate} · ${countText(item.gate)}`}
                  className={`h-full shrink-0 cursor-pointer rounded-md px-2.5 text-xs font-bold transition-colors ${shownGate === item.gate ? "bg-[#316be8] text-white shadow-xs" : "text-base-content/70 hover:bg-base-200 hover:text-base-content"}`}>
                  {item.gate}
                </button>)}
              </Fragment>)}
            </div>}
            {view === "day" && saved && gate && <div className="flex flex-wrap items-center gap-2">
              {scheduledDates.length > 0 && (
                <PlannedDateDropdown
                  date={date}
                  todayStr={today}
                  scheduledDates={scheduledDates}
                  lotsPerDate={lotsPerScheduledDate}
                  onDateChange={setDate}
                />
              )}
              <button
                type="button"
                onClick={() => setHistoryOpen(true)}
                className="btn btn-xs h-8 rounded-lg border border-base-300 bg-base-100 px-3 text-xs font-bold text-base-content/80 flex items-center gap-1.5 hover:bg-base-200 transition-colors cursor-pointer"
              >
                <History size={13} />
                History
              </button>
              {canChange && <>
                {adjustBlocked && <span id="adjust-capacity-blocked" className="text-xs font-medium text-base-content/65">{adjustBlocked}</span>}
                <button
                  type="button"
                  aria-describedby={adjustBlocked ? "adjust-capacity-blocked" : undefined}
                  disabled={Boolean(adjustBlocked)}
                  onClick={() => void requirePlanner(() => setMachineChange({}))}
                  className="btn btn-xs btn-primary h-8 rounded-lg px-3 text-xs font-bold shadow-xs"
                >
                  <SlidersHorizontal size={13} />
                  Adjust capacity
                </button>
              </>}
              {workMode === "edit" && (
                <>
                  <button
                    type="button"
                    disabled={!canResetOrder}
                    onClick={() => void requirePlanner(() => setResetModalOpen(true))}
                    title={
                      canResetOrder
                        ? `Reset ${gate} (${date}) queue order back to ${planLabel}`
                        : isCurrentScopeReset
                          ? "Reset draft pending — click Save order to apply"
                          : `Queue order already matches ${planLabel}`
                    }
                    className="btn btn-xs h-8 rounded-lg border border-rose-200 bg-base-100 px-3 text-xs font-bold text-rose-600 flex items-center gap-1.5 hover:bg-rose-50 hover:border-rose-300 transition-colors disabled:border-base-300 disabled:text-base-content/40 disabled:opacity-35 cursor-pointer"
                  >
                    <RotateCcw size={13} />
                    Reset
                  </button>
                  <button
                    type="button"
                    disabled={!hasUnsavedChanges || saving}
                    onClick={() => void requirePlanner(() => undoOrder())}
                    title={hasUnsavedChanges ? "Undo every move not saved yet" : "No changes to undo"}
                    className="btn btn-xs h-8 rounded-lg border border-base-300 bg-base-100 px-3 text-xs font-bold text-base-content/80 hover:bg-base-200 transition-colors disabled:opacity-30 cursor-pointer"
                  >
                    Undo
                  </button>
                  <button
                    type="button"
                    disabled={!hasUnsavedChanges || saving}
                    onClick={() => void requirePlanner(() => void saveOrder())}
                    title={hasUnsavedChanges ? "Save the moves for Planning In Gate. Planning Leveling does not change." : "No changes to save"}
                    className="btn btn-xs h-8 rounded-lg btn-primary px-4 text-xs font-bold shadow-xs hover:opacity-90 transition-opacity disabled:opacity-30 cursor-pointer flex items-center gap-1.5"
                  >
                    {saving && <span className="loading loading-spinner loading-xs" />}
                    {saving ? "Saving…" : "Save order"}
                  </button>
                </>
              )}
              <button
                type="button"
                aria-pressed={full}
                onClick={() => setFullView((value) => !value)}
                title={full ? "Exit full view (Esc)" : "Expand the table to full view"}
                className={`btn btn-xs h-8 rounded-lg border px-3 text-xs font-bold flex items-center gap-1.5 transition-colors cursor-pointer ${full ? "border-primary bg-primary text-primary-content" : "border-base-300 bg-base-100 text-base-content/80 hover:bg-base-200"}`}
              >
                {full ? <Minimize2 size={13} /> : <Maximize2 size={13} />}
                {full ? "Exit" : "Full"}
              </button>
            </div>}
          </div>}
          {/* Only gates saved in Capacity Leveling are listed; this category has none yet. */}
          {saved && !gate ? <div role="status" className="p-8 text-center text-sm">
            No gate in this category has been saved in Planning Leveling yet. Save the gate there, then refresh this page.
            <div className="mt-2 text-xs text-base-content/60">
              Saved gates: {saved.revisions.map(revision => `${revision.gate} Version ${revision.revision}`).join(", ")}
            </div>
          </div>
          : view === "month" ? <div aria-busy={gateSwitching || undefined} className={`transition-opacity ${gateSwitching ? "opacity-50" : ""}`}><ApiMonthlySummary key={JSON.stringify([gateRevision?.revision ?? 0, category, gate, month])} rows={gateRows} snapshot={saved?.snapshot} month={month} today={today} unit={unit} search={tableSearch} planName={gateRevision ? planLabel : undefined} planScope={saved ? "current" : undefined} gate={gate} category={category} output={monthly} outputScope={outputScope} onOutputScopeChange={setOutputScope} allocations={monthAllocations} /></div> : saved ?
            <div className="p-4 sm:p-5 flex flex-col gap-3">
              {isCurrentScopeReset && workMode === "edit" && (
                <div role="status" className="rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs font-medium text-amber-950">
                  Reset to {planLabel} · Draft not saved. Queue order for <strong>{gate}</strong> ({date}) was restored to Planning Leveling order. Click <strong>Save order</strong> to apply or <strong>Undo</strong> to cancel.
                </div>
              )}
              {pinClashes.length > 0 && (
                <div role="status" className="rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs font-medium text-amber-950">
                  Another planner also moved <strong>{pinClashes.join(", ")}</strong> and saved. <strong>Save order</strong> puts {pinClashes.length === 1 ? "it" : "them"} where you see {pinClashes.length === 1 ? "it" : "them"} now; <strong>Undo</strong> takes the other planner's place.
                </div>
              )}
              {(saved.snapshot.undatedArrivalCount > 0 || saved.snapshot.orphanMoves.length > 0) && <p className="text-xs text-warning">Some arrivals have missing dates or unmatched overrides. Review this plan in Planning Leveling.</p>}
              {finished.error && <div role="alert" className="text-xs text-amber-700">
                {finished.error}{" "}
                <button type="button" className="link font-semibold" onClick={finished.reload}>Retry</button>
              </div>}
              <LineBoard
                key={JSON.stringify([gate, date])}
                board={lineBoard}
                shiftsOff={shiftsOff}
                search={tableSearch}
                activeQueueLots={activeQueueLots}
                canEdit={workMode === "edit"}
                onDragReorder={handleDragReorder}
                placeByHand={placeByHand}
                onStopMachine={canClose ? (mcNo) => void requirePlanner(() => setMachineChange({ stopping: mcNo })) : undefined}
                onUndoChange={canChange ? (change) => void requirePlanner(() => setUndoId(change.id)) : undefined}
                saving={extraMachines.busy}
                justOpened={justAdded}
              />
              {output && output.length > 0 && <OutputSection key={JSON.stringify(["output", gate, date])} ref={outputRef} output={output} gate={gate} search={tableSearch} now={factoryNow} />}
            </div> : null}
        </div>
        {saved && (
          <HistoryPanel
            isOpen={historyOpen}
            onClose={() => setHistoryOpen(false)}
            title={`${gate} · ${date}`}
            entries={orderHistory.entries}
            pending={pendingDiff}
            undone={extraMachines.undone.filter((item) => item.gate === gate && item.date === date)}
            clock={lineBoard.clock}
            loading={orderHistory.loading}
            error={orderHistory.error}
            snapshotLots={dayPlanLots}
            plan={gateRevision ? {
              label: planLabel,
              savedAt: gateRevision.savedAt,
              savedBy: gateRevision.savedByName,
              reason: gateRevision.note ?? undefined,
              sourceCategory: category,
            } : undefined}
          />
        )}
        {machineChange && canChange && (machineChange.stopping ? canClose : !adjustBlocked) && (
          <AdjustCapacityDialog info={dialogDay} stopping={machineChange.stopping} closeReady={extraMachines.closeReady} busy={extraMachines.busy}
            effectOf={(draft) => boardChangeEffect(lineBoard, gate, draft, factoryNow)}
            onCancel={() => setMachineChange(null)}
            onConfirm={async (draft) => {
              if (!await extraMachines.change(gate, date, draft)) return;
              setMachineChange(null);
              if (draft.action === "open") setJustAdded({ mcNo: draft.mcNo });
            }} />
        )}
        {/* Gone once the change is, for example when another planner took it back first. */}
        {undoing && undoEffect && canChange && (
          <UndoChangeDialog info={dialogDay} change={undoing} effect={boardUndoEffect(lineBoard, undoEffect)} busy={extraMachines.busy}
            onCancel={() => setUndoId(null)}
            onConfirm={async () => { if (await extraMachines.undo(undoing)) setUndoId(null); }} />
        )}
        {resetModalOpen && saved && (
          <ResetInGateOrderModal
            gate={gate}
            date={date}
            planLabel={planLabel}
            hasSavedOrder={hasSavedCurrentOrder}
            busy={saving}
            onCancel={() => setResetModalOpen(false)}
            onConfirm={() => {
              resetCurrentOrder();
              setResetModalOpen(false);
            }}
          />
        )}
        {move && (
          <ConfirmMoveDialog move={move} gate={gate} day={dayText(date, today)}
            onCancel={() => setPendingDrop(null)}
            onConfirm={() => { stagePins(move.pins); setPendingDrop(null); }} />
        )}
        {pendingReorder && (
          <ConfirmReorderModal
            data={saved?.snapshot}
            before={pendingReorder.before}
            after={pendingReorder.after}
            beforeNightCardIds={planNightCardIds}
            afterNightCardIds={planNightCardIds}
            beforePositions={pendingReorder.beforePositions}
            afterPositions={pendingReorder.afterPositions}
            movingIds={pendingReorder.movingIds}
            onConfirm={() => {
              confirmReorder(pendingReorder.nextOrder, pendingReorder.scopeKey);
              setPendingReorder(null);
            }}
            onCancel={() => setPendingReorder(null)}
          />
        )}
      </>}
  </div>;
};

export default Planning_In_Gate;
