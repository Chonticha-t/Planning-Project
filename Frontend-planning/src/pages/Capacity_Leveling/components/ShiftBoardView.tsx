import React, { useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { AnimatePresence, motion } from "motion/react";
import dayjs from "dayjs";
import { Info, Moon, MoreVertical, PackagePlus, Redo2, Sun, Trash2, Undo2, X } from "lucide-react";
import type {
  BoardShiftAllocation,
  DayGateLoad,
  LevelingData,
  LotItem,
  LotNoteEntry,
  MoveWarning,
  Shift,
  ShiftNoteEntry,
} from "../types";
import {
  cellPct,
  formatMinutes,
  isMoved,
  loadStatus,
  lotKind,
} from "../utils/levelingCalculations";
import { countsPeople, mpShiftPeople } from "../utils/mpLines";
import { shiftOff, type ShiftOff } from "../utils/shiftCalendar";
import { mcTypesOf } from "../utils/mcTypes";
import { checkFixedMachineStatus } from "../utils/fixedMachines";
import { shiftNoteKey } from "../hooks/api";
import {
  cardPresenceKey,
  peerColorForUser,
  shortPeerName,
  type GatePeerActivityIndex,
  type LivePeerActivity,
} from "../utils/editingPresence";
import { ShiftNoteSlot } from "./ShiftNoteSlot";

interface ShiftBoardViewProps {
  data: LevelingData;
  boardGate: string;
  boardDays: DayGateLoad[];
  today?: string;
  leadingRail?: React.ReactNode;
  lotsByDate: Map<string, LotItem[]>;
  shiftAllocations: ReadonlyMap<string, BoardShiftAllocation>;
  warnings: Map<string, MoveWarning>;
  selectedLot: LotItem | null;
  onSelectLot: (lot: LotItem) => void;
  isEditMode: boolean;
  selectedLotIds: ReadonlySet<string>;
  onToggleSelection: (id: string) => void;
  onSelectionChange: (ids: string[]) => void;
  dayPositions?: ReadonlyMap<string, { position: number; total: number }>;
  readOnly?: boolean;
  isFullscreen: boolean;
  focusedDate: string | null;
  newLotKeys?: ReadonlySet<string>;
  lotNotes?: Readonly<Record<string, LotNoteEntry>>;
  shiftNotes?: Readonly<Record<string, ShiftNoteEntry>>;
  onShiftNoteChange?: (gate: string, date: string, shift: Shift, entry: ShiftNoteEntry | null) => void;
  scrollContainerRef: React.RefObject<HTMLDivElement | null>;
  draggedLot: LotItem | null;
  activeMovingLots: LotItem[];
  movingIds: ReadonlySet<string>;
  currentTargetDate: string | null;
  afterMustStartDates: ReadonlySet<string>;
  onDragStart: (e: React.DragEvent<HTMLElement>, lot: LotItem) => void;
  onDragEnd: () => void;
  onCardDragOver: (e: React.DragEvent<HTMLElement>, target: LotItem) => void;
  onCardDrop: (e: React.DragEvent<HTMLElement>, target: LotItem) => void;
  renderReorderIndicator: (lot: LotItem) => React.ReactNode;
  shiftDropTarget?: { date: string; shift: Shift } | null;
  onShiftDragOver?: (e: React.DragEvent<HTMLElement>, dayDate: string, targetShift: Shift, isShiftOpen: boolean) => void;
  onShiftDrop?: (e: React.DragEvent<HTMLElement>, dayDate: string, targetShift: Shift, isShiftOpen: boolean) => void;
  onColDragOver: (e: React.DragEvent<HTMLElement>, dayDate: string) => void;
  onColDrop: (e: React.DragEvent<HTMLElement>, dayDate: string) => void;
  onMoveLots: (lots: LotItem[], targetDate: string) => void;
  isDraftModified?: boolean;
  canUndo?: boolean;
  canRedo?: boolean;
  undoLabel?: string | null;
  redoLabel?: string | null;
  onUndo?: () => void;
  onRedo?: () => void;
  onFocusedLotChange?: (hasFocused: boolean) => void;
  onFocusedLotItemChange?: (lot: LotItem | null) => void;
  peerIndex?: GatePeerActivityIndex;
  onRequestExcludeNeedWip?: (lot: LotItem) => void;
  removedWipLotKeys?: ReadonlySet<string>;
  onOpenRemovedWipNotice?: (lot: LotItem) => void;
  pendingLots?: Readonly<Record<string, string | null>>;
  focusedJumpLot?: { gate: string; lotId: string; product: string; nonce: number } | null;
}

const EMPTY_LOTS: LotItem[] = [];
const EMPTY_PEERS: LivePeerActivity[] = [];
const EMPTY_REORDERS: Array<{ peer: LivePeerActivity; position: "before" | "after" }> = [];

const GroupCheckbox: React.FC<{
  lots: LotItem[];
  selectedLotIds: ReadonlySet<string>;
  onToggle: (lots: LotItem[]) => void;
  ariaLabel: string;
}> = ({ lots, selectedLotIds, onToggle, ariaLabel }) => {
  const allSelected =
    lots.length > 0 && lots.every((lot) => selectedLotIds.has(lot.id));

  return (
    <input
      type="checkbox"
      aria-label={ariaLabel}
      checked={allSelected}
      onClick={(e) => e.stopPropagation()}
      onChange={() => onToggle(lots)}
      className="w-3.5 h-3.5 rounded border border-base-300 text-[#4f46e5] accent-[#4f46e5] shrink-0 cursor-pointer"
    />
  );
};

// A closed shift takes no work: say so on its header instead of leaving an empty section.
const ShiftOffBadge: React.FC<{ off: ShiftOff }> = ({ off }) => (
  <span
    title={off.reason}
    className="rounded border border-slate-300 bg-slate-100 px-1 text-[10px] font-semibold leading-4 text-slate-500"
  >
    {off.label}
  </span>
);

// The empty, hatched row under a closed shift that holds no lots.
const ClosedShiftRow: React.FC = () => (
  <div
    aria-hidden="true"
    className="h-7 shrink-0 border-b border-slate-100 bg-[repeating-linear-gradient(-45deg,#ffffff,#ffffff_6px,#f1f5f9_6px,#f1f5f9_12px)]"
  />
);

const ShiftBoardViewComponent: React.FC<ShiftBoardViewProps> = ({
  data,
  boardGate,
  boardDays,
  today,
  leadingRail,
  lotsByDate,
  shiftAllocations,
  warnings,
  selectedLot,
  onSelectLot,
  isEditMode,
  selectedLotIds,
  onToggleSelection,
  onSelectionChange,
  dayPositions,
  readOnly = false,
  isFullscreen,
  focusedDate,
  newLotKeys,
  lotNotes,
  shiftNotes,
  onShiftNoteChange,
  scrollContainerRef,
  draggedLot,
  activeMovingLots,
  movingIds,
  currentTargetDate,
  afterMustStartDates,
  onDragStart,
  onDragEnd,
  onCardDragOver,
  onCardDrop,
  renderReorderIndicator,
  shiftDropTarget = null,
  onShiftDragOver,
  onShiftDrop,
  onColDragOver,
  onColDrop,
  onMoveLots,
  isDraftModified = false,
  canUndo = false,
  canRedo = false,
  undoLabel = null,
  redoLabel = null,
  onUndo,
  onRedo,
  onFocusedLotChange,
  onFocusedLotItemChange,
  peerIndex,
  onRequestExcludeNeedWip,
  removedWipLotKeys,
  onOpenRemovedWipNotice,
  pendingLots,
  focusedJumpLot = null,
}) => {
  const [focusedLot, setFocusedLot] = useState<{ id: string; product: string } | null>(null);
  const [needMenu, setNeedMenu] = useState<{ lot: LotItem; top: number; left: number } | null>(null);

  useEffect(() => {
    if (!needMenu) return;
    const close = () => setNeedMenu(null);
    const onMouseDown = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (target?.closest("[data-need-wip-menu]")) return;
      setNeedMenu(null);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setNeedMenu(null);
    };
    document.addEventListener("mousedown", onMouseDown);
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("scroll", close, true);
    window.addEventListener("resize", close);
    return () => {
      document.removeEventListener("mousedown", onMouseDown);
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("scroll", close, true);
      window.removeEventListener("resize", close);
    };
  }, [needMenu]);

  // Keep product highlight synced whenever a lot is opened in the detail drawer so closing the drawer keeps it highlighted.
  useEffect(() => {
    if (selectedLot) {
      setFocusedLot({ id: selectedLot.id, product: selectedLot.product });
    }
  }, [selectedLot]);

  // Clear highlight when switching gates or entering Edit mode.
  useEffect(() => {
    setFocusedLot(null);
  }, [boardGate, isEditMode]);

  // Focus the exact card when jumping to a lot from Plan Updates (runs after boardGate reset).
  useEffect(() => {
    if (!focusedJumpLot || focusedJumpLot.gate !== boardGate) return;
    setFocusedLot({ id: focusedJumpLot.lotId, product: focusedJumpLot.product });
  }, [focusedJumpLot, boardGate]);

  // Clear highlight on Escape or clicking blank space (when detail panel is closed).
  useEffect(() => {
    if (!focusedLot || selectedLot) return;
    const handleMouseDown = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (!target) return;
      if (target.closest("[data-lot-id], [data-shift-note], button, a, input, select, textarea, [role='dialog']")) {
        return;
      }
      // Do not clear highlight when grabbing a horizontal or vertical scrollbar.
      const rect = target.getBoundingClientRect();
      const onHorizontalScrollbar =
        target.scrollWidth > target.clientWidth &&
        e.clientY >= rect.top + target.clientTop + target.clientHeight;
      const onVerticalScrollbar =
        target.scrollHeight > target.clientHeight &&
        e.clientX >= rect.left + target.clientLeft + target.clientWidth;
      if (onHorizontalScrollbar || onVerticalScrollbar) {
        return;
      }
      setFocusedLot(null);
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setFocusedLot(null);
    };
    document.addEventListener("mousedown", handleMouseDown);
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handleMouseDown);
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [focusedLot, selectedLot]);

  const highlightedProduct = isEditMode ? null : (selectedLot?.product ?? focusedLot?.product ?? null);
  const activeCardId = isEditMode ? null : (selectedLot?.id ?? focusedLot?.id ?? null);

  const focusedLotItem = useMemo(() => {
    if (isEditMode || !focusedLot || selectedLot) return null;
    for (const dayLots of lotsByDate.values()) {
      for (const lot of dayLots) {
        if (lot.id === focusedLot.id) return lot;
      }
    }
    return null;
  }, [isEditMode, focusedLot, selectedLot, lotsByDate]);

  useEffect(() => {
    onFocusedLotChange?.(Boolean(focusedLotItem));
    onFocusedLotItemChange?.(focusedLotItem);
  }, [focusedLotItem, onFocusedLotChange, onFocusedLotItemChange]);
  useEffect(
    () => () => {
      onFocusedLotChange?.(false);
      onFocusedLotItemChange?.(null);
    },
    [onFocusedLotChange, onFocusedLotItemChange]
  );

  const toggleGroupSelection = (groupLots: LotItem[]) => {
    if (groupLots.length === 0) return;
    const allSelected = groupLots.every((lot) => selectedLotIds.has(lot.id));
    const next = new Set(selectedLotIds);
    if (allSelected) {
      for (const lot of groupLots) next.delete(lot.id);
    } else {
      for (const lot of groupLots) next.add(lot.id);
    }
    onSelectionChange([...next]);
  };

  const renderLotRow = (
    lot: LotItem,
    variant: "day" | "night" | "over" | "other" | "passed"
  ) => {
    // The lot already passed this gate: shown for reference only (no drag, no selection, no load).
    const passed = variant === "passed";
    const isExactSelected = activeCardId === lot.id;
    const isSameProduct =
      highlightedProduct !== null && lot.product === highlightedProduct;
    const isBatchSelected = selectedLotIds.has(lot.id);
    const moved = isMoved(lot);
    const warning = warnings.get(lot.id) ?? "none";
    const isLate = warning === "late" || warning === "order";
    const isEarly = warning === "early";
    const isDragging = Boolean(draggedLot) && movingIds.has(lot.id);
    const alloc = shiftAllocations.get(lot.sourceIds?.[0] ?? lot.id);
    const queuePos = dayPositions?.get(lot.id)?.position;
    const isNew = Boolean(
      newLotKeys &&
      newLotKeys.size > 0 &&
      (newLotKeys.has(`${lot.gate}|${lot.label.trim()}|${lot.baseDate}`) ||
        lot.allocations?.some((row) =>
          row.lot_no?.trim() && newLotKeys.has(`${row.gate_name}|${row.lot_no.trim()}|${row.arrive_by}`)
        ))
    );
    const isRemovedWip =
      !passed &&
      lotKind(lot) === "lot" &&
      Boolean(removedWipLotKeys?.has(`${lot.gate}|${lot.label.trim()}`));
    const isPendingLot =
      !passed &&
      lotKind(lot) === "lot" &&
      Boolean(pendingLots && Object.prototype.hasOwnProperty.call(pendingLots, lot.label.trim()));
    const pendingReason = isPendingLot ? pendingLots?.[lot.label.trim()] ?? null : null;
    const gateTypeDefs = mcTypesOf(lot.gate);
    const mcTypeDef = gateTypeDefs?.find((t) => t.key === lot.mcType) ?? null;
    const lotDayCap = data.capacity?.[lot.gate]?.[lot.plannedDate];
    const fixedStatus = !passed ? checkFixedMachineStatus(lot.fixedMcNos, lotDayCap, alloc?.status) : null;

    const isNeedCard = !passed && lotKind(lot) === "need";

    const shiftLeftBorder = isNew
      ? "border-l-[3.5px] border-l-[#4f46e5]"
      : variant === "day"
      ? "border-l-2 border-l-amber-400"
      : variant === "night"
      ? "border-l-2 border-l-indigo-500"
      : variant === "over"
      ? "border-l-2 border-l-rose-500"
      : isNeedCard
      ? "border-l-2 border-l-orange-400"
      : "border-l-2 border-l-slate-500";

    const lotNote = lotKind(lot) === "lot" ? lotNotes?.[lot.label.trim()] : undefined;
    const presenceKey = cardPresenceKey(lot);
    const cardPeers = peerIndex?.byCardKey.get(presenceKey) ?? EMPTY_PEERS;
    const primaryPeer = cardPeers[0] ?? null;
    const peerColor = primaryPeer ? peerColorForUser(primaryPeer.username) : null;
    const isPeerDragging = primaryPeer?.action === "dragging";
    const isPeerFilled = Boolean(peerColor) && !isExactSelected && !isSameProduct;
    const isDarkCard = isExactSelected || isSameProduct || isPeerFilled;
    const peerReorders = peerIndex?.byReorderCardKey.get(presenceKey) ?? EMPTY_REORDERS;

    // Each card is a row of the board's table: one line under it and the shift colour on its left edge.
    // The selected and highlighted states keep the same borders so the rows never change height.
    let cardStyle = isNew
      ? `border-b border-slate-100 ${shiftLeftBorder} bg-[#eef2ff] text-base-content hover:bg-[#e0e7ff]/80`
      : isNeedCard
      ? `border-b border-orange-100/90 ${shiftLeftBorder} bg-orange-50/25 text-base-content hover:bg-orange-50/70`
      : `border-b border-slate-100 ${shiftLeftBorder} bg-base-100 text-base-content hover:bg-slate-50`;
    if (isExactSelected) {
      cardStyle =
        "border-b border-[#1e1b4b] border-l-2 border-l-[#1e1b4b] bg-[#4f46e5] text-white ring-2 ring-inset ring-[#1e1b4b]";
    } else if (isSameProduct) {
      cardStyle =
        "border-b border-slate-100 border-l-2 border-l-[#1e1b4b] bg-[#4f46e5] text-white";
    } else if (isPeerFilled) {
      cardStyle = isPeerDragging
        ? "border-b border-l-2 text-white opacity-90"
        : "border-b border-l-2 text-white";
    } else if (isBatchSelected) {
      cardStyle =
        "border-b border-slate-100 border-l-2 border-l-[#4f46e5] bg-[#eef2ff] text-base-content";
    } else if (passed) {
      // No shift colour: the check mark says the lot is done here.
      cardStyle =
        "border-b border-slate-100 border-l-2 border-l-transparent bg-base-100 text-slate-600 hover:bg-slate-50";
    }
    const passedText = passed
      ? `PASSED ${lot.gate}${lot.currentGate ? ` · now at ${lot.currentGate}${lot.currentProc ? ` (${lot.currentProc})` : ""}` : ""}`
      : null;

    const peerTagText = primaryPeer
      ? (() => {
          const name = shortPeerName(primaryPeer.fullName, primaryPeer.username);
          const extra = cardPeers.length > 1 ? ` +${cardPeers.length - 1}` : "";
          if (primaryPeer.action === "dragging") {
            const dest = primaryPeer.targetDate
              ? ` → ${dayjs(primaryPeer.targetDate).format("DD/MM")}`
              : primaryPeer.reorderCardKey
              ? " · reorder"
              : "";
            return `${name}${extra} · dragging${dest}`;
          }
          return `${name}${extra}`;
        })()
      : null;

    // Outlines sit inside the row: the column clips anything drawn past its edges.
    const peerInlineStyle: React.CSSProperties | undefined =
      isPeerFilled && peerColor
        ? isPeerDragging
          ? {
              backgroundColor: peerColor.solid,
              borderColor: peerColor.solid,
              outline: "2px dashed rgba(255,255,255,0.85)",
              outlineOffset: "-4px",
            }
          : {
              backgroundColor: peerColor.solid,
              borderColor: peerColor.solid,
            }
        : peerColor
        ? {
            outline: `2px ${isPeerDragging ? "dashed" : "solid"} ${peerColor.solid}`,
            outlineOffset: "-2px",
          }
        : undefined;

    const tooltipParts = [
      primaryPeer
        ? cardPeers
            .map((peer) => {
              const verb = peer.action === "dragging" ? "Dragging" : "Selecting";
              const dest =
                peer.action === "dragging" && peer.targetDate
                  ? ` → ${dayjs(peer.targetDate).format("DD/MM/YYYY")}`
                  : "";
              return `${peer.fullName}: ${verb}${dest}`;
            })
            .join(" · ")
        : null,
      passedText,
      gateTypeDefs
        ? mcTypeDef
          ? `Type: ${mcTypeDef.label}`
          : "No type (not in prd_process_resource)"
        : null,
      fixedStatus ? fixedStatus.detail : null,
      lot.hasTf2 ? "TF-2" : null,
      lot.hasAtTf2 ? "AT-TF-2" : null,
      isPendingLot ? (pendingReason ? `PENDING (${pendingReason})` : "PENDING") : null,
      isNew ? "NEW (Just pulled from Summary Gate)" : null,
      `${lot.product} · ${lot.label}`,
      (() => {
        const dues = [
          ...new Set(
            (lot.allocations ?? [])
              .map((row) => row.due_date)
              .filter((d): d is string => Boolean(d))
          ),
        ].sort();
        return dues.length > 1
          ? `Combined SO Dues (${dues.length}): ${dues.map((d) => dayjs(d).format("DD/MM")).join(", ")}`
          : null;
      })(),
      lotKind(lot) === "need"
        ? "No load counted"
        : lot.loadMin !== null && !passed
        ? `Load: ${formatMinutes(lot.loadMin)}`
        : null,
      alloc?.reason ? alloc.reason : null,
      moved
        ? `Moved from ${dayjs(lot.baseDate).format("DD/MM/YYYY")}`
        : null,
      lotNote ? `Note (${lotNote.updatedBy}): ${lotNote.note}` : null,
      passed
        ? isEditMode
          ? "Already passed this gate · cannot be moved"
          : "No load counted · Double-click for details"
        : isEditMode
        ? "Click to select / deselect"
        : "Click to highlight · Double-click for details",
    ].filter(Boolean);

    const hasTopBadges = Boolean(lot.hasTf2 || lot.hasAtTf2 || isRemovedWip || isPendingLot);

    return (
      <div
        key={lot.id}
        className={`relative shrink-0 ${primaryPeer ? "mt-3.5" : hasTopBadges ? "mt-3" : ""}`}
        onDragOver={(e) => onCardDragOver(e, lot)}
        onDrop={(e) => onCardDrop(e, lot)}
      >
        {renderReorderIndicator(lot)}
        {peerReorders.map(({ peer, position }) => {
          const lineColor = peerColorForUser(peer.username);
          return (
            <div
              key={`${peer.username}-${position}`}
              aria-hidden="true"
              className={`pointer-events-none absolute inset-x-0 z-20 flex items-center ${
                position === "before" ? "-top-1" : "-bottom-1"
              }`}
            >
              <div
                className="h-0.5 flex-1 rounded-full"
                style={{ backgroundColor: lineColor.solid }}
              />
              <span
                className="ml-1 rounded px-1 py-0 text-[8.5px] font-bold leading-tight text-white shadow-xs"
                style={{ backgroundColor: lineColor.solid }}
              >
                {shortPeerName(peer.fullName, peer.username)}
              </span>
            </div>
          );
        })}
        {primaryPeer && peerColor && peerTagText && (
          <div
            aria-label={`${primaryPeer.fullName} is ${primaryPeer.action} this card`}
            style={{ backgroundColor: peerColor.solid }}
            className="pointer-events-none absolute -top-[14px] left-0 z-20 inline-flex max-w-[198px] items-center gap-1 rounded-t-md px-1.5 pt-[1px] pb-[2px] text-[9.5px] font-bold leading-tight text-white"
          >
            {isPeerDragging && (
              <span className="size-1.5 shrink-0 rounded-full bg-white animate-pulse" />
            )}
            <span className="truncate">{peerTagText}</span>
          </div>
        )}
        {hasTopBadges && (
          <div className="absolute -top-[11px] right-0 z-10 inline-flex items-center gap-0.5">
            {isRemovedWip && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onOpenRemovedWipNotice?.(lot);
                }}
                onDoubleClick={(e) => e.stopPropagation()}
                title="Removed from WIP — click to open in Plan Updates"
                aria-label={`${lot.label} removed from WIP — open Plan Updates`}
                className="inline-flex items-center rounded-t bg-rose-600 hover:bg-rose-700 px-1 py-[1.5px] text-[8px] font-bold leading-none tracking-tight text-white transition-colors cursor-pointer"
              >
                REMOVED
              </button>
            )}
            {isPendingLot && (
              <div
                title={pendingReason ? `Pending: ${pendingReason}` : "Pending lot"}
                aria-label={pendingReason ? `Pending: ${pendingReason}` : "Pending lot"}
                className="inline-flex items-center rounded-t bg-[#d97706] px-1 py-[1.5px] text-[8px] font-bold leading-none tracking-tight text-white"
              >
                PENDING
              </div>
            )}
            {lot.hasTf2 && (
              <div
                aria-label="Routing includes TF-2"
                className="pointer-events-none inline-flex items-center rounded-t bg-[#0284c7] px-1 py-[1.5px] text-[8px] font-bold leading-none tracking-tight text-white"
              >
                TF-2
              </div>
            )}
            {lot.hasAtTf2 && (
              <div
                aria-label="Routing includes AT-TF-2"
                className="pointer-events-none inline-flex items-center rounded-t bg-[#0284c7] px-1 py-[1.5px] text-[8px] font-bold leading-none tracking-tight text-white"
              >
                AT-TF-2
              </div>
            )}
          </div>
        )}
        <div
          data-lot-id={lot.id}
          data-planned-shift={alloc?.status}
          data-passed-gate={passed ? "true" : undefined}
          draggable={!readOnly && !passed}
          onDragStart={(e) => onDragStart(e, lot)}
          onDragEnd={onDragEnd}
          onClick={() => {
            if (isEditMode) {
              if (!passed) onToggleSelection(lot.id);
              return;
            }
            if (selectedLot) {
              setFocusedLot({ id: lot.id, product: lot.product });
              if (selectedLot.id !== lot.id) {
                onSelectLot(lot);
              }
              return;
            }
            setFocusedLot((prev) =>
              prev?.id === lot.id ? null : { id: lot.id, product: lot.product }
            );
          }}
          onDoubleClick={() => {
            if (isEditMode) return;
            setFocusedLot({ id: lot.id, product: lot.product });
            onSelectLot(lot);
          }}
          title={tooltipParts.join(" | ")}
          style={peerInlineStyle}
          className={`relative group flex items-center justify-between gap-2 ${
            gateTypeDefs
              ? "pl-2.5 pr-[22px] py-[7px]"
              : isNeedCard ? "pl-2.5 pr-2 py-[7px]" : "pl-2.5 pr-3 py-[7px]"
          } text-xs transition-colors select-none ${
            readOnly || passed ? "cursor-pointer" : "cursor-grab active:cursor-grabbing"
          } ${isDragging ? "opacity-45 border-dashed" : ""} ${cardStyle}`}
        >
          {isNeedCard ? (
            <>
              <div className="flex items-center gap-2 min-w-0 flex-1">
                {isEditMode && (
                  <input
                    type="checkbox"
                    aria-label={`Select ${lot.product} ${lot.label}`}
                    checked={isBatchSelected}
                    onClick={(e) => e.stopPropagation()}
                    onChange={() => onToggleSelection(lot.id)}
                    className="w-3.5 h-3.5 rounded border border-base-300 text-[#4f46e5] accent-[#4f46e5] shrink-0 cursor-pointer"
                  />
                )}
                {queuePos !== undefined && (
                  <span
                    className={`w-4 text-center text-[10px] font-mono font-semibold tabular-nums shrink-0 ${
                      isDarkCard ? "text-white/80" : "text-orange-600/60"
                    }`}
                  >
                    {queuePos}
                  </span>
                )}
                {moved && (
                  <span
                    aria-label={isLate ? "Moved (Late)" : isEarly ? "Moved (Early · Coming)" : "Moved (On time)"}
                    title={`Moved from ${dayjs(lot.baseDate).format("DD/MM/YYYY")}${
                      isLate ? " · Late" : isEarly ? " · Early (Coming)" : " · On time"
                    }`}
                    className={`h-2 w-2 rounded-full shrink-0 ${
                      isLate ? "bg-rose-500" : isEarly ? "bg-amber-400" : "bg-emerald-500"
                    } ${isDarkCard ? "ring-1 ring-white/85" : ""}`}
                  />
                )}
                {isNew && (
                  <span
                    style={isPeerFilled && peerColor ? { color: peerColor.solid } : undefined}
                    className={`inline-flex shrink-0 items-center rounded px-1.5 py-0.5 text-[9.5px] font-extrabold uppercase tracking-wide leading-none ${
                      isDarkCard
                        ? "bg-white text-[#4f46e5]"
                        : "bg-[#4f46e5] text-white"
                    }`}
                  >
                    NEW
                  </span>
                )}
                <span className="font-semibold text-[11.5px] leading-tight truncate">
                  {lot.product}
                </span>
              </div>
              {!readOnly && onRequestExcludeNeedWip && (
                <button
                  type="button"
                  data-need-wip-menu="trigger"
                  aria-label={`More actions for ${lot.product} Input WIP`}
                  aria-expanded={needMenu?.lot.id === lot.id}
                  aria-haspopup="menu"
                  title="Options"
                  onClick={(e) => {
                    e.stopPropagation();
                    if (needMenu?.lot.id === lot.id) {
                      setNeedMenu(null);
                      return;
                    }
                    const rect = e.currentTarget.getBoundingClientRect();
                    const menuWidth = 176;
                    const left = Math.max(
                      8,
                      Math.min(rect.right - menuWidth, window.innerWidth - menuWidth - 8)
                    );
                    const top = Math.min(rect.bottom + 4, window.innerHeight - 56);
                    setNeedMenu({ lot, top, left });
                  }}
                  onDoubleClick={(e) => e.stopPropagation()}
                  className={`inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-md transition-colors cursor-pointer ${
                    isDarkCard
                      ? "text-white/80 hover:bg-white/20 hover:text-white"
                      : needMenu?.lot.id === lot.id
                      ? "bg-orange-200/80 text-orange-900"
                      : "text-orange-400/90 hover:bg-orange-100 hover:text-orange-700"
                  }`}
                >
                  <MoreVertical size={13} />
                </button>
              )}
            </>
          ) : (
            <>
              <div className="flex items-center gap-2 min-w-0">
                {isEditMode && !passed && (
                  <input
                    type="checkbox"
                    aria-label={`Select ${lot.product} ${lot.label}`}
                    checked={isBatchSelected}
                    onClick={(e) => e.stopPropagation()}
                    onChange={() => onToggleSelection(lot.id)}
                    className="w-3.5 h-3.5 rounded border border-base-300 text-[#4f46e5] accent-[#4f46e5] shrink-0 cursor-pointer"
                  />
                )}
                {queuePos !== undefined && (
                  <span
                    className={`w-4 text-center text-[10px] font-mono font-semibold tabular-nums shrink-0 ${
                      isDarkCard
                        ? "text-white/80"
                        : "text-base-content/40"
                    }`}
                  >
                    {queuePos}
                  </span>
                )}
                {passed && (
                  <svg
                    width="13"
                    height="13"
                    viewBox="0 0 24 24"
                    role="img"
                    aria-label={passedText ?? undefined}
                    className="shrink-0 mx-[1.5px]"
                  >
                    <circle cx="12" cy="12" r="11" fill={isDarkCard ? "#ffffff" : "#059669"} />
                    <path
                      d="m7.5 12.5 3 3 6-6"
                      fill="none"
                      stroke={isDarkCard ? "#059669" : "#ffffff"}
                      strokeWidth="2.6"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  </svg>
                )}
                {moved && !passed && (
                  <span
                    aria-label={isLate ? "Moved (Late)" : isEarly ? "Moved (Early · Coming)" : "Moved (On time)"}
                    title={`Moved from ${dayjs(lot.baseDate).format("DD/MM/YYYY")}${
                      isLate ? " · Late" : isEarly ? " · Early (Coming)" : " · On time"
                    }`}
                    className={`h-2 w-2 rounded-full shrink-0 ${
                      isLate ? "bg-rose-500" : isEarly ? "bg-amber-400" : "bg-emerald-500"
                    } ${isDarkCard ? "ring-1 ring-white/85" : ""}`}
                  />
                )}
                {isNew && (
                  <span
                    style={isPeerFilled && peerColor ? { color: peerColor.solid } : undefined}
                    className={`inline-flex shrink-0 items-center rounded px-1.5 py-0.5 text-[9.5px] font-extrabold uppercase tracking-wide leading-none ${
                      isDarkCard
                        ? "bg-white text-[#4f46e5]"
                        : "bg-[#4f46e5] text-white"
                    }`}
                  >
                    NEW
                  </span>
                )}
                <span className={`${passed ? "font-medium" : "font-semibold"} text-[11.5px] leading-tight truncate`}>
                  {lot.product}
                </span>
              </div>
              <div className="flex items-center gap-1 shrink-0">
                {lotNote && (
                  <span
                    aria-label={`Has note: ${lotNote.note}`}
                    title={`Note (${lotNote.updatedBy}): ${lotNote.note}`}
                    className="pointer-events-none inline-flex items-center justify-center"
                  >
                    <svg width="12" height="13" viewBox="0 0 14 16" fill="none" aria-hidden="true">
                      <path
                        d="M2.5 1.5H8.8L12.5 5.2V13.5C12.5 14.05 12.05 14.5 11.5 14.5H2.5C1.95 14.5 1.5 14.05 1.5 13.5V2.5C1.5 1.95 1.95 1.5 2.5 1.5Z"
                        fill={isDarkCard ? "#dbeafe" : "#2563eb"}
                        stroke={isDarkCard ? "#1e3a8a" : "#1d4ed8"}
                        strokeWidth="1.2"
                        strokeLinejoin="round"
                      />
                      <path
                        d="M8.8 1.5V5.2H12.5"
                        fill="#93c5fd"
                        stroke={isDarkCard ? "#1e3a8a" : "#1d4ed8"}
                        strokeWidth="1.1"
                        strokeLinejoin="round"
                      />
                      <path
                        d="M4 7.8H10M4 10.2H10M4 12.4H7.6"
                        stroke={isDarkCard ? "#1d4ed8" : "#ffffff"}
                        strokeWidth="1.15"
                        strokeLinecap="round"
                      />
                    </svg>
                  </span>
                )}
                <span
                  className={`text-[10.5px] font-mono tabular-nums ${
                    isExactSelected || isPeerFilled
                      ? "text-white font-semibold"
                      : isSameProduct
                      ? "text-white/85"
                      : variant === "other"
                      ? "text-base-content/75 font-medium"
                      : passed
                      ? "text-slate-600"
                      : "text-base-content/60"
                  }`}
                >
                  {lot.label}
                </span>
              </div>
            </>
          )}
          {gateTypeDefs && (
            // Machine type tab on the card's tail (AT-FVAC: Q / P); grey "–" when the product has no type.
            <span
              aria-label={mcTypeDef ? `Type: ${mcTypeDef.label}` : "No type"}
              className={`pointer-events-none absolute inset-y-0 right-0 flex w-[14px] items-center justify-center text-[9px] font-extrabold leading-none ${
                !mcTypeDef
                  ? "bg-slate-300 text-slate-600"
                  : mcTypeDef.key === "Q"
                  ? "bg-[#8b80c4] text-white"
                  : "bg-[#5e9e96] text-white"
              } ${passed ? "opacity-50" : ""}`}
            >
              {mcTypeDef ? mcTypeDef.key : "–"}
            </span>
          )}
        </div>
      </div>
    );
  };

  // The board is one table: a single outer border, one line between date columns and one under each row.
  return (
    <div
      ref={scrollContainerRef}
      className={`flex w-fit max-w-full overflow-x-auto rounded-[10px] border border-slate-300 bg-base-100 min-h-[480px] ${
        draggedLot ? "" : "scroll-smooth"
      } ${isFullscreen ? "flex-1 min-h-0" : ""}`}
    >
      {leadingRail}
      {boardDays.map((col, colIndex) => {
        const colLots = lotsByDate.get(col.date) ?? EMPTY_LOTS;
        const cell = col.gates[boardGate];
        const colPct = cellPct(cell);
        const colCap = data.capacity?.[boardGate]?.[col.date];
        const colHasOt = Boolean(colCap?.hasOt);

        const status = colPct !== null ? loadStatus(colPct) : null;
        // AT-FIN counted by people: its lines have no fixed minutes, so the shifts show people used, not minutes.
        const byPeople = countsPeople(boardGate, colCap);
        const capText = (capMin: number) => (byPeople ? "" : ` / ${Math.round(capMin).toLocaleString()}`);

        const isTargetCol =
          activeMovingLots.some((lot) => lot.plannedDate !== col.date) &&
          currentTargetDate === col.date &&
          activeMovingLots.length > 0;
        const colTargetPeers = peerIndex?.byTargetDate.get(col.date) ?? EMPTY_PEERS;
        const primaryTargetPeer = colTargetPeers[0] ?? null;
        const primaryTargetColor = primaryTargetPeer
          ? peerColorForUser(primaryTargetPeer.username)
          : null;
        const isAfterMustStart = afterMustStartDates.has(col.date);
        const isFocusedCol = focusedDate === col.date;

        const dayLots: LotItem[] = [];
        const nightLots: LotItem[] = [];
        const overLots: LotItem[] = [];
        const otherLots: LotItem[] = [];
        // Passed cards have no shift (they take no capacity); they get their own section.
        const passedLots: LotItem[] = [];
        const activeColLots: LotItem[] = [];

        let dayUsedMin = 0;
        let nightUsedMin = 0;

        for (const lot of colLots) {
          if (lot.passedGate) {
            passedLots.push(lot);
            continue;
          }
          activeColLots.push(lot);
          const alloc = shiftAllocations.get(lot.sourceIds?.[0] ?? lot.id);
          const shiftStatus = alloc?.status ?? "unassigned";
          if (shiftStatus === "day") {
            dayLots.push(lot);
            dayUsedMin += alloc?.dayMin ?? 0;
          } else if (shiftStatus === "night") {
            nightLots.push(lot);
            nightUsedMin += alloc?.nightMin ?? 0;
          } else if (shiftStatus === "over") {
            overLots.push(lot);
          } else {
            otherLots.push(lot);
          }
        }

        const hasInputWip = otherLots.some((lot) => lotKind(lot) === "need");
        const hasNoShift = otherLots.some((lot) => lotKind(lot) !== "need");
        const otherSectionLabel =
          hasInputWip && hasNoShift
            ? "Input WIP / No Shift"
            : hasInputWip
              ? "Input WIP"
              : "No Shift";

        const dayCapMin = colCap?.shifts?.day?.open
          ? colCap.shifts.day.capacityMin
          : 0;
        const nightCapMin = colCap?.shifts?.night?.open
          ? colCap.shifts.night.capacityMin
          : 0;
        const dayOff = shiftOff(data, colCap, col.date, "day");
        const nightOff = shiftOff(data, colCap, col.date, "night");
        const isPastCol = Boolean(today && col.date < today);
        const isDayOpen = !dayOff && Boolean(colCap?.shifts?.day?.open && !colCap?.off);
        const isNightOpen = !nightOff && Boolean(colCap?.shifts?.night?.open && !colCap?.off);
        const peoplePct = (shift: Shift, lots: LotItem[]) => {
          const people = colCap?.shifts[shift].manpower;
          const used = mpShiftPeople(lots.map((lot) => shiftAllocations.get(lot.sourceIds?.[0] ?? lot.id)), shift);
          return people ? Math.round((used / people) * 100) : null;
        };
        const dayPct = byPeople ? (isDayOpen ? peoplePct("day", dayLots) : null) :
          isDayOpen && dayCapMin !== null && dayCapMin > 0
            ? Math.round((dayUsedMin / dayCapMin) * 100)
            : null;
        const nightPct = byPeople ? (isNightOpen ? peoplePct("night", nightLots) : null) :
          isNightOpen && nightCapMin !== null && nightCapMin > 0
            ? Math.round((nightUsedMin / nightCapMin) * 100)
            : null;
        const shiftPctClass = (pct: number | null, usedMin: number) => {
          if (pct === null) return "text-base-content/40";
          if (usedMin <= 0) return "text-base-content/45";
          const st = loadStatus(pct);
          return st === "red"
            ? "text-rose-600"
            : st === "yellow"
            ? "text-amber-600"
            : "text-emerald-600";
        };
        const isSameDayActiveDrag =
          !readOnly &&
          Boolean(draggedLot) &&
          activeMovingLots.length > 0 &&
          activeMovingLots.every(
            (lot) =>
              lot.gate === boardGate &&
              lot.plannedDate === col.date &&
              !lot.passedGate
          );
        const movingHasNonLot =
          isSameDayActiveDrag && activeMovingLots.some((lot) => lotKind(lot) !== "lot");
        const isSameDayLotDrag = isSameDayActiveDrag && !movingHasNonLot;
        const movingHasNonDay =
          isSameDayLotDrag &&
          activeMovingLots.some(
            (lot) => shiftAllocations.get(lot.sourceIds?.[0] ?? lot.id)?.status !== "day"
          );
        const movingHasNonNight =
          isSameDayLotDrag &&
          activeMovingLots.some(
            (lot) => shiftAllocations.get(lot.sourceIds?.[0] ?? lot.id)?.status !== "night"
          );
        const movingAllOver =
          isSameDayLotDrag &&
          activeMovingLots.every(
            (lot) => shiftAllocations.get(lot.sourceIds?.[0] ?? lot.id)?.status === "over"
          );
        const isDayDropHover = shiftDropTarget?.date === col.date && shiftDropTarget.shift === "day";
        const isNightDropHover = shiftDropTarget?.date === col.date && shiftDropTarget.shift === "night";
        const movingToDayMin = movingHasNonDay
          ? activeMovingLots.reduce(
              (sum, lot) =>
                shiftAllocations.get(lot.sourceIds?.[0] ?? lot.id)?.status !== "day"
                  ? sum + (lot.loadMin ?? 0)
                  : sum,
              0
            )
          : 0;
        const movingToNightMin = movingHasNonNight
          ? activeMovingLots.reduce(
              (sum, lot) =>
                shiftAllocations.get(lot.sourceIds?.[0] ?? lot.id)?.status !== "night"
                  ? sum + (lot.loadMin ?? 0)
                  : sum,
              0
            )
          : 0;
        const dayRemainingMin = dayCapMin !== null ? Math.max(0, dayCapMin - dayUsedMin) : null;
        const nightRemainingMin = nightCapMin !== null ? Math.max(0, nightCapMin - nightUsedMin) : null;
        const dayExceedMin =
          !byPeople && isDayOpen && dayRemainingMin !== null && movingToDayMin > dayRemainingMin + 0.01
            ? Math.ceil(movingToDayMin - dayRemainingMin)
            : 0;
        const nightExceedMin =
          !byPeople && isNightOpen && nightRemainingMin !== null && movingToNightMin > nightRemainingMin + 0.01
            ? Math.ceil(movingToNightMin - nightRemainingMin)
            : 0;
        const projectedDayPct =
          !byPeople && isDayOpen && dayCapMin !== null && dayCapMin > 0
            ? Math.round(((dayUsedMin + movingToDayMin) / dayCapMin) * 100)
            : null;
        const projectedNightPct =
          !byPeople && isNightOpen && nightCapMin !== null && nightCapMin > 0
            ? Math.round(((nightUsedMin + movingToNightMin) / nightCapMin) * 100)
            : null;

        const actualLotCount = activeColLots.filter(
          (lot) => lotKind(lot) === "lot"
        ).length;
        const loadMinText = Math.round(cell?.loadMin ?? 0).toLocaleString();
        const capMinText =
          cell?.capacityMin !== null && cell?.capacityMin !== undefined
            ? Math.round(cell.capacityMin).toLocaleString()
            : "Set MC";

        const pctColorClass =
          colPct === null
            ? "text-base-content/40"
            : status === "red"
            ? "text-rose-600"
            : status === "yellow"
            ? "text-amber-600"
            : "text-emerald-600";

        const barColorClass =
          colPct === null
            ? "bg-base-300"
            : status === "red"
            ? "bg-rose-500"
            : status === "yellow"
            ? "bg-amber-500"
            : "bg-emerald-500";

        return (
          <div
            key={col.date}
            data-day-col={col.date}
            onDragOver={(e) => onColDragOver(e, col.date)}
            onDrop={(e) => onColDrop(e, col.date)}
            className={`relative w-[228px] shrink-0 flex flex-col transition-colors ${
              colIndex < boardDays.length - 1 ? "border-r border-slate-200" : ""
            } ${isFullscreen ? "h-full" : "max-h-[680px]"} ${
              isTargetCol
                ? "bg-[#eef2ff]/30"
                : isFocusedCol
                ? "bg-[#eef2ff]/20"
                : isAfterMustStart
                ? "bg-[repeating-linear-gradient(-45deg,#fff8f8,#fff8f8_7px,#fee2e2_7px,#fee2e2_14px)]"
                : "bg-base-100"
            }`}
          >
            {/* Target / focus frame, drawn over the rows so the column's single line stays put */}
            {(isTargetCol || isFocusedCol || primaryTargetColor) && (
              <div
                aria-hidden="true"
                style={
                  !isTargetCol && primaryTargetColor
                    ? { borderColor: primaryTargetColor.solid, borderStyle: "dashed" }
                    : undefined
                }
                className={`pointer-events-none absolute inset-0 z-30 border-2 ${
                  isTargetCol ? "border-dashed border-[#4f46e5]" : "border-[#4f46e5]"
                }`}
              />
            )}

            {/* Column Header */}
            <div className="px-3 py-2.5 bg-slate-50 border-b border-slate-200 shrink-0">
              <div className="flex items-center justify-between gap-1">
                <div
                  className={`flex items-center gap-1.5 min-w-0 ${
                    isEditMode && activeColLots.length > 0 ? "cursor-pointer select-none" : ""
                  }`}
                  onClick={() => {
                    if (isEditMode && activeColLots.length > 0) toggleGroupSelection(activeColLots);
                  }}
                  title={
                    isEditMode && activeColLots.length > 0
                      ? `Select all lots on ${col.dayLabel} ${col.displayDate}`
                      : undefined
                  }
                >
                  {isEditMode && activeColLots.length > 0 && (
                    <GroupCheckbox
                      lots={activeColLots}
                      selectedLotIds={selectedLotIds}
                      onToggle={toggleGroupSelection}
                      ariaLabel={`Select all lots on ${col.dayLabel} ${col.displayDate}`}
                    />
                  )}
                  <span className="text-xs font-bold text-base-content tabular-nums">
                    {col.dayLabel} {col.displayDate}
                  </span>
                  {(col.isToday || (today && col.date === today)) && (
                    <span className="px-1.5 py-0.5 rounded bg-[#4f46e5] text-white text-[9px] font-bold leading-none">
                      Today
                    </span>
                  )}
                  {today && col.date < today && (
                    <span
                      title="Unfinished lots from an earlier date"
                      className="px-1.5 py-0.5 rounded bg-slate-700 text-white text-[9px] font-bold leading-none"
                    >
                      PAST
                    </span>
                  )}
                  {colHasOt && (
                    <span
                      title="Overtime active"
                      className="px-1 py-0.5 rounded border border-slate-300 bg-base-200/90 text-[9.5px] font-bold text-base-content/75 leading-none"
                    >
                      OT
                    </span>
                  )}
                </div>
                {/* A gate with machine types (AT-FVAC) shows only each type's %, below. */}
                {!(mcTypesOf(boardGate) && cell?.mcTypeBreakdown) && !(today && col.date < today && colPct === null) && (
                  <span
                    className={`shrink-0 text-xs font-bold tabular-nums ${pctColorClass}`}
                  >
                    {colPct === null ? "—" : `${colPct}%`}
                  </span>
                )}
              </div>

              {/* Capacity Progress Bar (none on a gate with machine types: each type has its own) */}
              {!(mcTypesOf(boardGate) && cell?.mcTypeBreakdown) && <div className="h-[3px] w-full rounded-full bg-base-200 overflow-hidden mt-1.5">
                <div
                  className={`h-full rounded-full transition-all duration-300 ${barColorClass}`}
                  style={{
                    width: `${colPct === null ? 0 : Math.min(100, Math.max(0, colPct))}%`,
                  }}
                />
              </div>}

              {/* Lot Count & Minutes Summary */}
              <div className="text-[11px] text-base-content/55 tabular-nums mt-1.5 truncate">
                {actualLotCount} Lot · {loadMinText}{byPeople ? "" : ` / ${capMinText}`} min
              </div>

              {/* Per-machine-type breakdown (e.g. AT-FVAC: Q-Cure / P Type) */}
              {(() => {
                const typeDefs = mcTypesOf(boardGate);
                const breakdown = cell?.mcTypeBreakdown;
                if (!typeDefs || !breakdown) return null;
                return (
                  <div className="mt-2 pt-1.5 border-t border-slate-200/80 tabular-nums">
                    <div className="grid grid-cols-2 gap-2.5">
                      {typeDefs.map(({ key, label }) => {
                        const info = breakdown[key];
                        if (!info) return null;
                        const noCapOver = info.capacityMin === 0 && info.loadMin > 0;
                        const st = noCapOver ? "red" : info.pct !== null ? loadStatus(info.pct) : null;
                        const pctTextCls =
                          st === "red"
                            ? "text-rose-600"
                            : st === "yellow"
                            ? "text-amber-600"
                            : info.loadMin > 0
                            ? "text-emerald-600"
                            : "text-base-content/40";
                        const barCls =
                          st === "red"
                            ? "bg-rose-500"
                            : st === "yellow"
                            ? "bg-amber-500"
                            : info.loadMin > 0
                            ? "bg-emerald-500"
                            : "bg-base-300";
                        const fillPct = noCapOver ? 100 : info.pct === null ? 0 : Math.min(100, Math.max(0, info.pct));
                        return (
                          <div
                            key={key}
                            title={`${label}: ${Math.round(info.loadMin).toLocaleString()} / ${
                              info.capacityMin !== null ? Math.round(info.capacityMin).toLocaleString() : "—"
                            } min · ${info.lotCount} lot`}
                            className="min-w-0"
                          >
                            <div className="flex items-baseline justify-between gap-1 text-[10.5px] leading-none">
                              <span className="font-semibold text-base-content/70 truncate">
                                {label}
                              </span>
                              <span className={`font-bold shrink-0 ${pctTextCls}`}>
                                {noCapOver ? "No cap" : info.pct !== null ? `${info.pct}%` : "—"}
                              </span>
                            </div>
                            <div className="mt-1 h-[2px] w-full rounded-full bg-base-200 overflow-hidden">
                              <div
                                className={`h-full rounded-full transition-all duration-300 ${barCls}`}
                                style={{ width: `${fillPct}%` }}
                              />
                            </div>
                          </div>
                        );
                      })}
                    </div>
                    {cell?.unassignedMcType && cell.unassignedMcType.lotCount > 0 && (
                      <div
                        title="These lots have no machine type (mc_type) in prd_process_resource, so their load is in neither type's %. Fill mc_type to place them."
                        className="mt-2 min-w-0"
                      >
                        <div className="flex items-baseline justify-between gap-1 text-[10.5px] leading-none">
                          <span className="flex items-center gap-1 font-semibold text-amber-700 truncate">
                            <span aria-hidden className="h-1.5 w-1.5 shrink-0 rounded-full bg-amber-500" />
                            No type
                          </span>
                          <span className="font-bold shrink-0 text-amber-700">
                            {cell.unassignedMcType.lotCount} lot
                            <span className="ml-1 font-medium text-amber-700/70">
                              {Math.round(cell.unassignedMcType.loadMin).toLocaleString()}m
                            </span>
                          </span>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })()}

              {colTargetPeers.length > 0 && (
                <div className="mt-1.5 flex flex-wrap gap-1">
                  {colTargetPeers.map((peer) => {
                    const color = peerColorForUser(peer.username);
                    return (
                      <span
                        key={`${peer.username}-${peer.tabId}`}
                        style={{ backgroundColor: color.solid }}
                        className="inline-flex max-w-full items-center gap-1 rounded-full px-1.5 py-0.5 text-[9.5px] font-bold leading-none text-white shadow-2xs"
                        title={`${peer.fullName} is dragging ${peer.primaryLabel || `${peer.cardKeys.length} card(s)`} to ${col.displayDate}`}
                      >
                        <span className="size-1.5 shrink-0 rounded-full bg-white animate-pulse" />
                        <span className="truncate">
                          {shortPeerName(peer.fullName, peer.username)} → here
                        </span>
                      </span>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Scrollable Shift Sections */}
            <div
              data-day-scroll-body={col.date}
              className="flex-1 flex flex-col overflow-y-auto pb-2 min-h-0 thin-scrollbar"
            >
              {/* Day Shift Section */}
              <div
                data-shift-section={`${col.date}:day`}
                onDragOver={(e) => onShiftDragOver?.(e, col.date, "day", isDayOpen)}
                onDrop={(e) => onShiftDrop?.(e, col.date, "day", isDayOpen)}
                className={`flex flex-col transition-colors ${
                  isDayDropHover
                    ? movingHasNonLot
                      ? "bg-orange-50/50 ring-2 ring-inset ring-orange-400/80"
                      : isPastCol || !isDayOpen || dayExceedMin > 0
                      ? "bg-rose-50/50 ring-2 ring-inset ring-rose-400/80"
                      : "bg-amber-50/60 ring-2 ring-inset ring-amber-400/80"
                    : ""
                }`}
              >
                <div
                  onClick={() => {
                    if (isEditMode && dayLots.length > 0) toggleGroupSelection(dayLots);
                  }}
                  className={`flex items-center justify-between text-[11px] px-3 py-1.5 bg-slate-50/80 border-b border-slate-200 text-base-content/75 ${
                    isEditMode && dayLots.length > 0
                      ? "cursor-pointer select-none hover:bg-slate-100"
                      : ""
                  }`}
                  title={
                    isEditMode && dayLots.length > 0
                      ? `Select all Day Shift lots (${dayLots.length})`
                      : dayOff
                      ? dayOff.reason
                      : dayCapMin !== null
                      ? `Day Shift: ${Math.round(dayUsedMin).toLocaleString()}${capText(dayCapMin)} min${dayPct !== null ? ` (${dayPct}%)` : ""}`
                      : "Day Shift capacity not set"
                  }
                >
                  <span className="inline-flex items-center gap-1.5 font-semibold min-w-0">
                    {isEditMode && dayLots.length > 0 && (
                      <GroupCheckbox
                        lots={dayLots}
                        selectedLotIds={selectedLotIds}
                        onToggle={toggleGroupSelection}
                        ariaLabel={`Select all Day Shift lots on ${col.displayDate}`}
                      />
                    )}
                    <Sun size={11} className="text-amber-500 shrink-0" />
                    <span className="truncate">Day Shift</span>
                    {dayOff && <ShiftOffBadge off={dayOff} />}
                  </span>
                  <span className="inline-flex items-center gap-1 font-semibold tabular-nums text-base-content/55 shrink-0">
                    <span>{dayLots.length} lot</span>
                    {dayPct !== null && (
                      <>
                        <span className="text-base-content/30">·</span>
                        <span className={`font-bold ${shiftPctClass(dayPct, dayUsedMin)}`}>
                          {dayPct}%
                        </span>
                      </>
                    )}
                  </span>
                </div>
                {dayLots.map((lot) => renderLotRow(lot, "day"))}
                {!isPastCol && isDayOpen && movingHasNonDay && (dayLots.length === 0 || isDayDropHover) && (
                  <div
                    className={`mx-2 my-1.5 rounded-lg border border-dashed px-2 py-2 text-center text-[11px] font-semibold leading-snug transition-colors ${
                      isDayDropHover
                        ? dayExceedMin > 0
                          ? "border-rose-400 bg-rose-50/95 text-rose-700"
                          : "border-amber-500 bg-amber-100/80 text-amber-900"
                        : "border-amber-300/90 bg-amber-50/50 text-amber-700/80"
                    }`}
                  >
                    {dayExceedMin > 0 ? (
                      <>
                        <div>Exceeds Day Shift (+{dayExceedMin.toLocaleString()}m)</div>
                        <div className="text-[10px] font-medium text-rose-600/90 mt-0.5">
                          Drop above a Day card to swap
                        </div>
                      </>
                    ) : (
                      <div>
                        Drop for Day Shift{projectedDayPct !== null ? ` · ${projectedDayPct}%` : ""}
                      </div>
                    )}
                  </div>
                )}
                {movingHasNonLot && isDayDropHover && (
                  <div className="mx-2 my-1.5 rounded-lg border border-dashed border-orange-400 bg-orange-50/95 px-2 py-2 text-center text-[11px] font-semibold leading-snug text-orange-800">
                    Input WIP has no shift load
                  </div>
                )}
                {!movingHasNonLot && isPastCol && isDayDropHover && isSameDayLotDrag && (
                  <div className="mx-2 my-1.5 rounded-lg border border-dashed border-rose-400 bg-rose-50/95 px-2 py-2 text-center text-[11px] font-semibold leading-snug text-rose-700">
                    Past days cannot be reordered
                  </div>
                )}
                {!isPastCol && !isDayOpen && isDayDropHover && movingHasNonDay && (
                  <div className="mx-2 my-1.5 rounded-lg border border-dashed border-rose-400 bg-rose-50/95 px-2 py-2 text-center text-[11px] font-semibold leading-snug text-rose-700">
                    Day Shift is closed{dayOff?.label ? ` (${dayOff.label})` : ""}
                  </div>
                )}
                {dayOff && dayLots.length === 0 && !isDayDropHover && <ClosedShiftRow />}
                <ShiftNoteSlot
                  gate={boardGate}
                  date={col.date}
                  shift="day"
                  entry={shiftNotes?.[shiftNoteKey(boardGate, col.date, "day")]}
                  readOnly={readOnly}
                  isEditMode={isEditMode}
                  onNoteChange={onShiftNoteChange}
                />
              </div>

              {/* Night Shift Section */}
              <div
                data-shift-section={`${col.date}:night`}
                onDragOver={(e) => onShiftDragOver?.(e, col.date, "night", isNightOpen)}
                onDrop={(e) => onShiftDrop?.(e, col.date, "night", isNightOpen)}
                className={`flex flex-col transition-colors ${
                  isNightDropHover
                    ? movingHasNonLot
                      ? "bg-orange-50/50 ring-2 ring-inset ring-orange-400/80"
                      : isPastCol || !isNightOpen || nightExceedMin > 0
                      ? "bg-rose-50/50 ring-2 ring-inset ring-rose-400/80"
                      : "bg-indigo-50/60 ring-2 ring-inset ring-indigo-500/80"
                    : ""
                }`}
              >
                <div
                  onClick={() => {
                    if (isEditMode && nightLots.length > 0) toggleGroupSelection(nightLots);
                  }}
                  className={`flex items-center justify-between text-[11px] px-3 py-1.5 bg-slate-50/80 border-b border-slate-200 text-base-content/75 ${
                    isEditMode && nightLots.length > 0
                      ? "cursor-pointer select-none hover:bg-slate-100"
                      : ""
                  }`}
                  title={
                    isEditMode && nightLots.length > 0
                      ? `Select all Night Shift lots (${nightLots.length})`
                      : nightOff
                      ? nightOff.reason
                      : nightCapMin !== null
                      ? `Night Shift: ${Math.round(nightUsedMin).toLocaleString()}${capText(nightCapMin)} min${nightPct !== null ? ` (${nightPct}%)` : ""}`
                      : "Night Shift capacity not set"
                  }
                >
                  <span className="inline-flex items-center gap-1.5 font-semibold min-w-0">
                    {isEditMode && nightLots.length > 0 && (
                      <GroupCheckbox
                        lots={nightLots}
                        selectedLotIds={selectedLotIds}
                        onToggle={toggleGroupSelection}
                        ariaLabel={`Select all Night Shift lots on ${col.displayDate}`}
                      />
                    )}
                    <Moon size={11} className="text-indigo-500 shrink-0" />
                    <span className="truncate">Night Shift</span>
                    {nightOff && <ShiftOffBadge off={nightOff} />}
                  </span>
                  <span className="inline-flex items-center gap-1 font-semibold tabular-nums text-base-content/55 shrink-0">
                    <span>{nightLots.length} lot</span>
                    {nightPct !== null && (
                      <>
                        <span className="text-base-content/30">·</span>
                        <span className={`font-bold ${shiftPctClass(nightPct, nightUsedMin)}`}>
                          {nightPct}%
                        </span>
                      </>
                    )}
                  </span>
                </div>
                {nightLots.map((lot) => renderLotRow(lot, "night"))}
                {!isPastCol && isNightOpen && movingHasNonNight && (nightLots.length === 0 || isNightDropHover) && (
                  <div
                    className={`mx-2 my-1.5 rounded-lg border border-dashed px-2 py-2 text-center text-[11px] font-semibold leading-snug transition-colors ${
                      isNightDropHover
                        ? nightExceedMin > 0
                          ? "border-rose-400 bg-rose-50/95 text-rose-700"
                          : "border-indigo-500 bg-indigo-100/85 text-indigo-900"
                        : "border-indigo-300/90 bg-indigo-50/50 text-indigo-700/80"
                    }`}
                  >
                    {nightExceedMin > 0 ? (
                      <>
                        <div>Exceeds Night Shift (+{nightExceedMin.toLocaleString()}m)</div>
                        <div className="text-[10px] font-medium text-rose-600/90 mt-0.5">
                          {movingAllOver ? "Drop above a Night card to swap" : "Will spill to Overflow"}
                        </div>
                      </>
                    ) : (
                      <div>
                        Drop for Night Shift{projectedNightPct !== null ? ` · ${projectedNightPct}%` : ""}
                      </div>
                    )}
                  </div>
                )}
                {movingHasNonLot && isNightDropHover && (
                  <div className="mx-2 my-1.5 rounded-lg border border-dashed border-orange-400 bg-orange-50/95 px-2 py-2 text-center text-[11px] font-semibold leading-snug text-orange-800">
                    Input WIP has no shift load
                  </div>
                )}
                {!movingHasNonLot && isPastCol && isNightDropHover && isSameDayLotDrag && (
                  <div className="mx-2 my-1.5 rounded-lg border border-dashed border-rose-400 bg-rose-50/95 px-2 py-2 text-center text-[11px] font-semibold leading-snug text-rose-700">
                    Past days cannot be reordered
                  </div>
                )}
                {!isPastCol && !isNightOpen && isNightDropHover && movingHasNonNight && (
                  <div className="mx-2 my-1.5 rounded-lg border border-dashed border-rose-400 bg-rose-50/95 px-2 py-2 text-center text-[11px] font-semibold leading-snug text-rose-700">
                    Night Shift is closed{nightOff?.label ? ` (${nightOff.label})` : ""}
                  </div>
                )}
                {nightOff && nightLots.length === 0 && !isNightDropHover && <ClosedShiftRow />}
                <ShiftNoteSlot
                  gate={boardGate}
                  date={col.date}
                  shift="night"
                  entry={shiftNotes?.[shiftNoteKey(boardGate, col.date, "night")]}
                  readOnly={readOnly}
                  isEditMode={isEditMode}
                  onNoteChange={onShiftNoteChange}
                />
              </div>

              {/* Overflow Section */}
              {overLots.length > 0 && (
                <div className="flex flex-col">
                  <div
                    onClick={() => {
                      if (isEditMode) toggleGroupSelection(overLots);
                    }}
                    className={`flex items-center justify-between text-[11px] px-3 py-1.5 bg-base-100 border-b border-slate-200 text-rose-600 ${
                      isEditMode
                        ? "cursor-pointer select-none hover:bg-slate-50"
                        : ""
                    }`}
                    title={
                      isEditMode
                        ? `Select all Overflow lots (${overLots.length})`
                        : undefined
                    }
                  >
                    <span className="inline-flex items-center gap-1.5 font-semibold">
                      {isEditMode && (
                        <GroupCheckbox
                          lots={overLots}
                          selectedLotIds={selectedLotIds}
                          onToggle={toggleGroupSelection}
                          ariaLabel={`Select all Overflow lots on ${col.displayDate}`}
                        />
                      )}
                      <span>Overflow</span>
                    </span>
                    <span className="font-semibold tabular-nums">
                      {overLots.length} lot
                    </span>
                  </div>
                  {overLots.map((lot) => renderLotRow(lot, "over"))}
                </div>
              )}

              {/* Input WIP / No Shift Section */}
              {otherLots.length > 0 && (
                <div className="flex flex-col">
                  <div
                    onClick={() => {
                      if (isEditMode) toggleGroupSelection(otherLots);
                    }}
                    className={`flex items-center justify-between text-[11px] px-3 py-1.5 border-b ${
                      hasInputWip
                        ? `bg-orange-50/75 border-orange-200/75 text-orange-800 ${
                            isEditMode
                              ? "cursor-pointer select-none hover:bg-orange-100/70"
                              : ""
                          }`
                        : `bg-slate-50/80 border-slate-200 text-base-content/75 ${
                            isEditMode
                              ? "cursor-pointer select-none hover:bg-slate-100"
                              : ""
                          }`
                    }`}
                    title={
                      isEditMode
                        ? `Select all ${otherSectionLabel} lots (${otherLots.length})`
                        : hasInputWip && !hasNoShift
                        ? "Planned Input WIP (not counted in load)"
                        : undefined
                    }
                  >
                    <span className="inline-flex items-center gap-1.5 font-semibold">
                      {isEditMode && (
                        <GroupCheckbox
                          lots={otherLots}
                          selectedLotIds={selectedLotIds}
                          onToggle={toggleGroupSelection}
                          ariaLabel={`Select all ${otherSectionLabel} lots on ${col.displayDate}`}
                        />
                      )}
                      {hasInputWip && (
                        <PackagePlus size={11} className="text-orange-500 shrink-0" />
                      )}
                      <span>{otherSectionLabel}</span>
                    </span>
                    <span
                      className={`font-semibold tabular-nums ${
                        hasInputWip ? "text-orange-700/75" : "text-base-content/55"
                      }`}
                    >
                      {hasInputWip && !hasNoShift
                        ? `${otherLots.length} · no load`
                        : otherLots.length}
                    </span>
                  </div>
                  {otherLots.map((lot) => renderLotRow(lot, "other"))}
                </div>
              )}

              {/* Passed Gate Section: lots of the saved plan that already passed this gate */}
              {passedLots.length > 0 && (
                <div className="flex flex-col">
                  <div
                    className="flex items-center justify-between text-[11px] px-3 py-1.5 bg-slate-50/80 border-b border-slate-200 text-slate-600"
                    title={`Lots in the saved plan that already passed ${boardGate}. They take no capacity and cannot be moved.`}
                  >
                    <span className="font-semibold">Output {boardGate}</span>
                    <span className="font-semibold tabular-nums text-slate-500">
                      {passedLots.length} lot · no load
                    </span>
                  </div>
                  {passedLots.map((lot) => renderLotRow(lot, "passed"))}
                </div>
              )}

              {/* Live Peer Drag Preview Banner */}
              {colTargetPeers.map((peer) => {
                const color = peerColorForUser(peer.username);
                const what =
                  peer.primaryLabel ||
                  (peer.cardKeys.length > 1 ? `${peer.cardKeys.length} cards` : "1 card");
                return (
                  <div
                    key={`preview-${peer.username}-${peer.tabId}`}
                    style={{
                      borderColor: color.solid,
                      backgroundColor: color.softBg,
                      "--peer": color.text,
                    } as React.CSSProperties}
                    className="text-(--peer) pointer-events-none mx-2 mt-2 rounded-lg border-[1.5px] border-dashed px-2 py-2 text-center text-[11px] font-semibold leading-snug shrink-0"
                  >
                    <div className="inline-flex items-center justify-center gap-1.5 max-w-full">
                      <span
                        className="size-1.5 shrink-0 rounded-full animate-pulse"
                        style={{ backgroundColor: color.solid }}
                      />
                      <span className="truncate">
                        {shortPeerName(peer.fullName, peer.username)} dragging here
                      </span>
                    </div>
                    <div className="truncate text-[10.5px] opacity-85 mt-0.5">{what}</div>
                  </div>
                );
              })}

              {/* Drop Zone Placeholder */}
              {isTargetCol && (
                <button
                  type="button"
                  onClick={() => onMoveLots(activeMovingLots, col.date)}
                  className="mx-2 mt-2 rounded-lg border-[1.5px] border-dashed border-[#4f46e5] bg-[#eef2ff] px-2 py-2.5 text-center text-xs font-semibold text-[#4f46e5] leading-snug cursor-pointer hover:bg-indigo-100/80 transition-colors shrink-0"
                >
                  <div>Move {activeMovingLots.length} card(s) here</div>
                  <div className="tabular-nums mt-0.5">
                    {dayjs(col.date).format("DD/MM/YYYY")}
                  </div>
                </button>
              )}

              {/* After Must Out Warning */}
              {isAfterMustStart && (
                <div className="mt-1.5 px-2.5 text-center text-[11px] font-semibold text-rose-700 leading-snug shrink-0">
                  Projected completion is after must-out or overlaps another gate
                </div>
              )}
            </div>
          </div>
        );
      })}

      {/* Floating action bar when a card is highlighted (makes "View Details" immediately obvious) */}
      {focusedLotItem && (
        <div
          role="region"
          aria-label="Highlighted lot actions"
          className="fixed bottom-5 left-1/2 -translate-x-1/2 z-[110] flex items-center gap-2.5 rounded-full border border-slate-300 bg-base-100/95 backdrop-blur-sm pl-3.5 pr-2 py-1.5 shadow-xl text-xs"
        >
          <span className="inline-block h-2 w-2 rounded-full bg-[#4f46e5] shrink-0" />
          <div className="flex items-center gap-2 min-w-0">
            <span className="font-bold text-base-content truncate max-w-[180px]">
              {focusedLotItem.product}
            </span>
            <span className="rounded-md border border-slate-300 bg-base-200/80 px-2 py-0.5 font-mono text-xs font-bold tracking-wide text-base-content tabular-nums shrink-0">
              {focusedLotItem.label}
            </span>
          </div>
          <div className="h-4 w-px bg-base-300 shrink-0" />
          <button
            type="button"
            onClick={() => onSelectLot(focusedLotItem)}
            className="inline-flex items-center gap-1 rounded-full bg-[#4f46e5] hover:bg-[#4338ca] px-3 py-1 text-[11.5px] font-semibold text-white shadow-2xs transition-colors cursor-pointer shrink-0"
          >
            <Info size={12} />
            <span>View Details</span>
          </button>
          {!readOnly && isDraftModified && (canUndo || canRedo) && (
            <>
              <div className="h-4 w-px bg-base-300 shrink-0" />
              <div className="inline-flex items-center gap-0.5 shrink-0">
                <button
                  type="button"
                  disabled={!canUndo}
                  onClick={() => onUndo?.()}
                  title={undoLabel ? `Undo: ${undoLabel} (Ctrl+Z)` : "Undo (Ctrl+Z)"}
                  aria-label="Undo"
                  className="inline-flex h-6 w-6 items-center justify-center rounded-full hover:bg-base-200 text-base-content disabled:opacity-30 disabled:pointer-events-none transition-colors cursor-pointer"
                >
                  <Undo2 size={13} />
                </button>
                <button
                  type="button"
                  disabled={!canRedo}
                  onClick={() => onRedo?.()}
                  title={redoLabel ? `Redo: ${redoLabel} (Ctrl+Y)` : "Redo (Ctrl+Y)"}
                  aria-label="Redo"
                  className="inline-flex h-6 w-6 items-center justify-center rounded-full hover:bg-base-200 text-base-content disabled:opacity-30 disabled:pointer-events-none transition-colors cursor-pointer"
                >
                  <Redo2 size={13} />
                </button>
              </div>
            </>
          )}
          <button
            type="button"
            onClick={() => setFocusedLot(null)}
            title="Clear highlight (Esc)"
            aria-label="Clear highlight"
            className="inline-flex h-6 w-6 items-center justify-center rounded-full text-base-content/50 hover:text-base-content hover:bg-base-200 transition-colors cursor-pointer shrink-0"
          >
            <X size={13} />
          </button>
        </div>
      )}
      {typeof document !== "undefined" &&
        createPortal(
          <AnimatePresence>
            {needMenu && (
              <motion.div
                key={needMenu.lot.id}
                role="menu"
                data-need-wip-menu="popover"
                initial={{ opacity: 0, scale: 0.94, y: -4 }}
                animate={{ opacity: 1, scale: 1, y: 0 }}
                exit={{ opacity: 0, scale: 0.96, y: -2 }}
                transition={{ duration: 0.12, ease: "easeOut" }}
                style={{ top: needMenu.top, left: needMenu.left, transformOrigin: "top right" }}
                className="planning-summary-gate leveling-theme fixed z-[115] w-44 rounded-xl border border-slate-200 bg-white py-1 shadow-xl"
              >
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    const target = needMenu.lot;
                    setNeedMenu(null);
                    onRequestExcludeNeedWip?.(target);
                  }}
                  className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs font-medium text-rose-600 hover:bg-rose-50 transition-colors cursor-pointer"
                >
                  <Trash2 size={13} className="shrink-0" />
                  <span>Remove from board</span>
                </button>
              </motion.div>
            )}
          </AnimatePresence>,
          document.body
        )}
    </div>
  );
};

export const ShiftBoardView = React.memo(ShiftBoardViewComponent);
