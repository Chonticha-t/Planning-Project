import { Fragment, useMemo, useState, useTransition } from "react";
import dayjs from "dayjs";
import { History, RotateCcw } from "lucide-react";
import "../../Planning_Summary_Gate/gateTheme.css";
import { useAuth } from "@/context/AuthContext";
import { ConfirmReorderModal } from "../../Capacity_Leveling/components/ConfirmReorderModal";
import type { LotItem } from "../../Capacity_Leveling/types";
import { MANPOWER_ONLY_GATES } from "../../Capacity_Leveling/utils/levelingCalculations";
import usePlanningInGate, { type StagedReorder } from "../hooks/usePlanningInGate";
import { useInGateOrderHistory } from "../hooks/useInGateOrderHistory";
import { InGateHeader } from "../components/InGateHeader";
import { ApiWorkListTable } from "../components/ApiWorkListTable";
import { ApiMonthlySummary } from "../components/ApiMonthlySummary";
import { HistoryPanel } from "../components/HistoryPanel";
import { PlannedDateDropdown } from "../components/PlannedDateDropdown";
import { ResetInGateOrderModal } from "../components/ResetInGateOrderModal";
import { useDebouncedValue } from "../hooks/useDebouncedValue";
import { gateRevisionLabel, gateRevisionOf } from "../utils/savedPlan";
import { SavedPlanSkeleton } from "../components/SavedPlanSkeleton";
import { LineBoard } from "../components/LineBoard";
import { useExtraMachines } from "../hooks/useExtraMachines";
import { useGateMachines } from "../hooks/useGateMachines";
import { useLineBoard } from "../hooks/useLineBoard";
import { LineSummary } from "../components/LineSummary";
import { isMpGate } from "../../Capacity_Leveling/utils/mpLines";
import { MachineChangeModal } from "../components/MachineChangeModal";

const Planning_In_Gate = () => {
  const { requirePlanner } = useAuth();
  const {
    today, category, view, date, setDate, month, setMonth, unit, setUnit, search, setSearch,
    workMode, setWorkMode, outputScope, setOutputScope, exporting,
    saved, loading, error, reload, finished, monthly,
    gates, gate, setSelectedGate, gateRows, dayPlanLots, savedPlanLots, scheduledDates, stepDate, visible,
    allocations, monthAllocations, planNightCardIds, finishedRows, activeQueueLots, dayCapacity, factoryNow,
    changeCategory, changeView, countText, refresh, exportPlan,
    hasUnsavedChanges, saving, currentOrder, hasSavedCurrentOrder, isCurrentScopeReset, canResetOrder,
    pendingDiff, historyRefreshToken,
    stageMoveLot, stageReorderById, confirmReorder, undoOrder, resetCurrentOrder, saveOrder,
  } = usePlanningInGate();
  const [historyOpen, setHistoryOpen] = useState(false);
  const [resetModalOpen, setResetModalOpen] = useState(false);
  const [pendingReorder, setPendingReorder] = useState<StagedReorder | null>(null);
  const [queueLayout, setQueueLayout] = useState<"list" | "lines">("lines");
  // The machine dialog: { closing: "F-49-35" } closes that line, {} opens one more.
  const [machineChange, setMachineChange] = useState<{ closing?: string } | null>(null);
  const [justOpened, setJustOpened] = useState<{ mcNo: string } | null>(null);
  const showLines = view === "day" && Boolean(saved && gate);
  const gateMachines = useGateMachines(showLines);
  const extraMachines = useExtraMachines(date, view === "day");
  const lineBoard = useLineBoard({
    gate, date, lots: activeQueueLots, capacity: dayCapacity, fullCapacity: saved?.snapshot.capacity?.[gate]?.[date],
    machines: gateMachines, allocations, extras: extraMachines.machines, now: factoryNow, nightCardIds: planNightCardIds,
  });
  // Why the gate's machines cannot be opened or closed here at all; `openBlocked` adds what only stops opening one more.
  const changeBlocked = MANPOWER_ONLY_GATES.has(gate) ? `${gate} counts people, not machines`
    : isMpGate(gate) ? `${gate} lines follow its MP groups. Change max lines or people in Capacity Configuration.`
    : extraMachines.schemaMissing ? "Not set up yet: database table missing"
    : !extraMachines.ready ? extraMachines.error ?? "Loading…"
    : !lineBoard.runs.day && !lineBoard.runs.night ? "The gate is closed today" : null;
  const openBlocked = changeBlocked ?? (lineBoard.choices.length ? null
    : lineBoard.stopped.length ? "No other machine to open. Reopen a closed one on its line."
    : `All ${lineBoard.lines.length} machines are already open`);
  const canClose = factoryNow !== null && !changeBlocked && extraMachines.closeReady;
  const refreshAll = () => { refresh(); extraMachines.reload(); };
  const orderHistory = useInGateOrderHistory(gate, date, historyOpen, historyRefreshToken);
  // The queue follows the Capacity Leveling revision of the chosen gate (FVAC r3).
  const gateRevision = gateRevisionOf(saved, gate);
  const planLabel = gateRevisionLabel(saved, gate);

  const handleStageMove = (lot: LotItem, direction: "up" | "down" | "top", filter: "queue" | "all") => {
    void requirePlanner(() => {
      const staged = stageMoveLot(lot, direction, filter);
      if (staged) {
        setPendingReorder(staged);
      }
    });
  };

  const handleDragReorder = (movingLotId: string, targetLotId: string, position: "before" | "after", filter: "queue" | "all") => {
    void requirePlanner(() => {
      const staged = stageReorderById(movingLotId, targetLotId, position, filter);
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
    <InGateHeader snapshotOnly busy={loading || exporting || finished.loading || monthly.loading} exportDisabled={!saved || Boolean(error) || !visible.length}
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
        {showLines && saved && <LineSummary board={lineBoard} gate={gate}
          onOpenMachine={factoryNow === null ? undefined : () => void requirePlanner(() => setMachineChange({}))}
          openBlocked={openBlocked} title={[
          gateRevision
            ? `${planLabel} · saved ${dayjs(gateRevision.savedAt).isValid() ? dayjs(gateRevision.savedAt).format("DD/MM HH:mm") : gateRevision.savedAt} · ${gateRevision.savedByName}\nLot status as at this save`
            : `${planLabel} · follows Summary Gate live`,
          hasSavedCurrentOrder && currentOrder && !isCurrentScopeReset
            ? `In Gate order Version ${currentOrder.revision} · saved by ${currentOrder.updatedBy} · ${dayjs(currentOrder.updatedAt).format("DD/MM HH:mm")}`
            : null,
        ].filter(Boolean).join("\n")} />}
        <div className="rounded-2xl bg-base-100 border border-base-300 shadow-xs overflow-visible">
          {(gates.length > 0 || (view === "day" && saved && gate)) && <div className="flex flex-wrap items-center justify-between gap-3 px-4 pt-4 sm:px-5 sm:pt-5">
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
              <div role="group" aria-label="Queue layout" className="inline-flex h-8 items-center gap-0.5 rounded-lg border border-base-300 bg-base-200/80 p-0.5">
                {(["list", "lines"] as const).map(layout => <button key={layout} type="button" aria-pressed={queueLayout === layout}
                  onClick={() => setQueueLayout(layout)}
                  className={`h-full cursor-pointer rounded-md px-3 text-xs font-bold transition-all ${queueLayout === layout ? "bg-[#316be8] text-white shadow-xs" : "text-base-content/60 hover:text-base-content"}`}>
                  {layout === "list" ? "List" : "Lines"}
                </button>)}
              </div>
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
                    title={hasUnsavedChanges ? "Revert uncommitted reorders" : "No changes to undo"}
                    className="btn btn-xs h-8 rounded-lg border border-base-300 bg-base-100 px-3 text-xs font-bold text-base-content/80 hover:bg-base-200 transition-colors disabled:opacity-30 cursor-pointer"
                  >
                    Undo
                  </button>
                  <button
                    type="button"
                    disabled={!hasUnsavedChanges || saving}
                    onClick={() => void requirePlanner(() => void saveOrder())}
                    title={hasUnsavedChanges ? "Save queue order for Planning In Gate (independent of Planning Leveling)" : "No changes to save"}
                    className="btn btn-xs h-8 rounded-lg btn-primary px-4 text-xs font-bold shadow-xs hover:opacity-90 transition-opacity disabled:opacity-30 cursor-pointer flex items-center gap-1.5"
                  >
                    {saving && <span className="loading loading-spinner loading-xs" />}
                    {saving ? "Saving…" : "Save order"}
                  </button>
                </>
              )}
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
              {(saved.snapshot.undatedArrivalCount > 0 || saved.snapshot.orphanMoves.length > 0) && <p className="text-xs text-warning">Some arrivals have missing dates or unmatched overrides. Review this plan in Planning Leveling.</p>}
              {queueLayout === "lines" ? <LineBoard
                key={JSON.stringify([gate, date])}
                board={lineBoard}
                search={tableSearch}
                activeQueueLots={activeQueueLots}
                canEdit={workMode === "edit"}
                onDragReorder={(movingLotId, targetLotId, position) => handleDragReorder(movingLotId, targetLotId, position, "queue")}
                onCloseMachine={canClose ? (mcNo) => void requirePlanner(() => setMachineChange({ closing: mcNo })) : undefined}
                onUndoChange={factoryNow === null ? undefined : (change) => void requirePlanner(() => void extraMachines.undo(change))}
                saving={extraMachines.busy}
                justOpened={justOpened}
              /> : <ApiWorkListTable
                key={JSON.stringify([gateRevision?.revision ?? 0, category, gate, date])}
                planOrder={dayPlanLots}
                savedPlanLots={savedPlanLots}
                search={tableSearch}
                allocations={lineBoard.allocations}
                capacity={saved.snapshot.capacity?.[gate]?.[date]}
                nightCardIds={planNightCardIds}
                date={date}
                isToday={date === today}
                finished={{
                  ...finished,
                  rows: finishedRows,
                  unresolved: finished.unresolved + (
                    category === "EFPC_GEN" || category === "EFPC_AUTO" || category === "EFPC_NON"
                      ? finished.rows.filter(row => row.gate === gate && row.processGroup === null).length
                      : 0
                  ),
                }}
                canEdit={workMode === "edit"}
                onMoveUp={(lot, filter) => handleStageMove(lot, "up", filter)}
                onMoveDown={(lot, filter) => handleStageMove(lot, "down", filter)}
                onMoveToTop={(lot, filter) => handleStageMove(lot, "top", filter)}
                onDragReorder={handleDragReorder}
              />}
            </div> : null}
        </div>
        {saved && (
          <HistoryPanel
            isOpen={historyOpen}
            onClose={() => setHistoryOpen(false)}
            title={`${gate} · ${date}`}
            entries={orderHistory.entries}
            pending={pendingDiff}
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
        {machineChange && factoryNow !== null && (machineChange.closing ? canClose : !openBlocked) && (
          <MachineChangeModal gate={gate} board={lineBoard} closing={machineChange.closing} now={factoryNow} busy={extraMachines.busy}
            onCancel={() => setMachineChange(null)}
            onConfirm={async (draft) => {
              if (!await extraMachines.change(gate, draft)) return;
              setMachineChange(null);
              if (draft.action === "open") setJustOpened({ mcNo: draft.mcNo });
            }} />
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
