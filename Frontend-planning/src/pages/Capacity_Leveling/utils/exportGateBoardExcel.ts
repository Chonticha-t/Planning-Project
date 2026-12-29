import dayjs from "dayjs";
import type ExcelJS from "exceljs";
import type {
  BoardShiftAllocation,
  DayGateLoad,
  GateRevisionInfo,
  LevelingData,
  LoadStatus,
  LotItem,
  LotNoteEntry,
  MoveWarning,
  ProcessCategory,
  Shift,
  ShiftNoteEntry,
} from "../types.ts";
import {
  cellPct,
  formatPlanLabel,
  INPUT_WIP_LABEL,
  isMoved,
  isNeedWipLabel,
  loadStatus,
  lotKind,
  WARNING_TEXT,
} from "./levelingCalculations.ts";
import { countsPeople, isMpGate } from "./mpLines.ts";

export type BoardShiftBucket = "day" | "night" | "over" | "other";

export interface ExportGateBoardFilters {
  searchQuery?: string;
  gateStateFilter?: string;
  shiftFilter?: string;
  notesOnlyFilter?: boolean;
  newOnlyFilter?: boolean;
}

export interface ExportGateBoardInput {
  boardGate: string;
  category?: ProcessCategory;
  gateRevision?: GateRevisionInfo | null;
  isDraftModified?: boolean;
  data: Pick<LevelingData, "capacity">;
  boardDays: readonly DayGateLoad[];
  lotsByDate: ReadonlyMap<string, LotItem[]>;
  shiftAllocations: ReadonlyMap<string, BoardShiftAllocation>;
  warnings: ReadonlyMap<string, MoveWarning>;
  dayPositions?: ReadonlyMap<string, { position: number; total: number }>;
  lotNotes?: Readonly<Record<string, LotNoteEntry>>;
  shiftNotes?: Readonly<Record<string, ShiftNoteEntry>>;
  newLotKeys?: ReadonlySet<string>;
  filters?: ExportGateBoardFilters;
}

export interface BoardDetailExportRow {
  queuePos: number | "";
  gate: string;
  plannedDate: string;
  dayLabel: string;
  shiftBucket: BoardShiftBucket;
  shiftLabel: string;
  product: string;
  lotLabel: string;
  kindLabel: string;
  gateStateLabel: string;
  holdLabel: string;
  qty: number | "";
  sheets: number | "";
  loadMin: number | "";
  shiftMin: number | "";
  baseDate: string;
  movedLabel: string;
  isNew: boolean;
  warning: MoveWarning;
  warningText: string;
  dueDate: string;
  mustOut: string;
  currentGate: string;
  currentProc: string;
  lotNote: string;
  shiftNote: string;
}

export interface DailySummaryExportRow {
  date: string;
  dayLabel: string;
  displayDate: string;
  ot: boolean;
  pct: number | null;
  status: LoadStatus | null;
  loadMin: number;
  /** null when MC is not set, or on AT-FIN counted by people: its lines have no fixed minutes. */
  capacityMin: number | null;
  actualLotCount: number;
  needCount: number;
  dayLots: LotItem[];
  nightLots: LotItem[];
  overLots: LotItem[];
  otherLots: LotItem[];
  dayUsedMin: number;
  dayCapMin: number | null;
  nightUsedMin: number;
  nightCapMin: number | null;
  dayShiftNote: ShiftNoteEntry | undefined;
  nightShiftNote: ShiftNoteEntry | undefined;
}

const makeShiftNoteKey = (gate: string, date: string, shift: Shift) =>
  `${gate}|${date}|${shift}`;

const isLotNew = (lot: LotItem, newLotKeys?: ReadonlySet<string>): boolean => {
  if (!newLotKeys || newLotKeys.size === 0) return false;
  if (newLotKeys.has(`${lot.gate}|${lot.label.trim()}|${lot.baseDate}`)) return true;
  return Boolean(
    lot.allocations?.some(
      (row) =>
        row.lot_no?.trim() &&
        newLotKeys.has(`${row.gate_name}|${row.lot_no.trim()}|${row.arrive_by}`)
    )
  );
};

const SHIFT_LABEL: Record<BoardShiftBucket, string> = {
  day: "Day Shift",
  night: "Night Shift",
  over: "Overflow",
  other: "Input WIP / No Shift",
};

const formatOtherSectionLabel = (lots: readonly LotItem[]): string => {
  const hasInputWip = lots.some((lot) => lotKind(lot) === "need");
  const hasNoShift = lots.some((lot) => lotKind(lot) !== "need");
  if (hasInputWip && hasNoShift) return "Input WIP / No Shift";
  return hasInputWip ? INPUT_WIP_LABEL : "No Shift";
};

const formatCategoryLabel = (category?: ProcessCategory): string => {
  if (category === "EFPC_GEN") return "FPC-GEN";
  if (category === "EFPC_AUTO") return "FPC-AUTO";
  if (category === "EFPC_NON") return "FPC-NON";
  if (category === "SMT") return "SMT";
  return "ALL";
};

const formatGateStateLabel = (gateState: string): string => {
  if (gateState === "in_gate") return "In Gate";
  if (gateState === "coming") return "Coming";
  if (gateState === "need_wip") return INPUT_WIP_LABEL;
  if (gateState === "passed") return "Passed Gate";
  return gateState || "";
};

const formatKindLabel = (lot: LotItem): string => {
  const kind = lotKind(lot);
  if (kind === "need") return INPUT_WIP_LABEL;
  if (kind === "unidentified") return "No ID";
  return "Lot";
};

const formatExportLotLabel = (lot: LotItem): string => {
  if (lotKind(lot) === "need" || isNeedWipLabel(lot.label)) return INPUT_WIP_LABEL;
  return lot.label?.trim() || INPUT_WIP_LABEL;
};

export const formatFilterSummary = (filters?: ExportGateBoardFilters, boardGate = "gate"): string => {
  if (!filters) return "";
  const parts: string[] = [];
  if (filters.searchQuery?.trim()) {
    parts.push(`Search: "${filters.searchQuery.trim()}"`);
  }
  if (filters.gateStateFilter && filters.gateStateFilter !== "ALL") {
    parts.push(`Status: ${filters.gateStateFilter === "at_process" ? `At ${boardGate}` : formatGateStateLabel(filters.gateStateFilter)}`);
  }
  if (filters.shiftFilter && filters.shiftFilter !== "ALL") {
    parts.push(
      `Shift: ${
        filters.shiftFilter === "day"
          ? "D/S"
          : filters.shiftFilter === "night"
          ? "N/S"
          : filters.shiftFilter === "over"
          ? "Over"
          : filters.shiftFilter
      }`
    );
  }
  if (filters.notesOnlyFilter) parts.push("Notes only");
  if (filters.newOnlyFilter) parts.push("New only");
  return parts.join(" · ");
};

export const buildGateBoardExportFileName = (
  boardGate: string,
  gateRevision?: GateRevisionInfo | null,
  isDraftModified = false,
  timestamp = Date.now()
): string => {
  const revTag = isDraftModified
    ? gateRevision
      ? `Version_${gateRevision.revision}_draft`
      : "draft"
    : gateRevision
    ? `Version_${gateRevision.revision}`
    : "unsaved";
  const safeGate = boardGate.replace(/[^a-zA-Z0-9_-]/g, "_");
  const stamp = dayjs(timestamp).format("YYYY-MM-DD_HH-mm-ss");
  return `GateArrivalBoard_${safeGate}_${revTag}_${stamp}.xlsx`;
};

export interface GateBoardExportDataset {
  dailyColumns: DailySummaryExportRow[];
  detailRows: BoardDetailExportRow[];
  planLabel: string;
  filterSummary: string;
  categoryLabel: string;
}

export const buildGateBoardExportDataset = (
  input: ExportGateBoardInput
): GateBoardExportDataset => {
  const {
    boardGate,
    category,
    gateRevision,
    isDraftModified = false,
    data,
    boardDays,
    lotsByDate,
    shiftAllocations,
    warnings,
    dayPositions,
    lotNotes,
    shiftNotes,
    newLotKeys,
    filters,
  } = input;

  const dailyColumns: DailySummaryExportRow[] = [];
  const detailRows: BoardDetailExportRow[] = [];

  for (const col of boardDays) {
    const colLots = lotsByDate.get(col.date) ?? [];
    const cell = col.gates[boardGate];
    const colPct = cellPct(cell);
    const colCap = data.capacity?.[boardGate]?.[col.date];
    const byPeople = countsPeople(boardGate, colCap);
    const colHasOt = Boolean(colCap?.hasOt);

    const dayLots: LotItem[] = [];
    const nightLots: LotItem[] = [];
    const overLots: LotItem[] = [];
    const otherLots: LotItem[] = [];

    let dayUsedMin = 0;
    let nightUsedMin = 0;

    for (const lot of colLots) {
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

    const dayCapMin = byPeople ? null : colCap?.shifts?.day?.open
      ? colCap.shifts.day.capacityMin
      : 0;
    const nightCapMin = byPeople ? null : colCap?.shifts?.night?.open
      ? colCap.shifts.night.capacityMin
      : 0;

    const dayShiftNote = shiftNotes?.[makeShiftNoteKey(boardGate, col.date, "day")];
    const nightShiftNote = shiftNotes?.[makeShiftNoteKey(boardGate, col.date, "night")];

    const actualLotCount = colLots.filter((lot) => lotKind(lot) === "lot").length;
    const needCount = colLots.filter((lot) => lotKind(lot) === "need").length;

    dailyColumns.push({
      date: col.date,
      dayLabel: col.dayLabel,
      displayDate: col.displayDate,
      ot: colHasOt,
      pct: colPct,
      status: colPct !== null ? loadStatus(colPct) : null,
      loadMin: Math.round(cell?.loadMin ?? 0),
      capacityMin:
        !byPeople && cell?.capacityMin !== null && cell?.capacityMin !== undefined
          ? Math.round(cell.capacityMin)
          : null,
      actualLotCount,
      needCount,
      dayLots,
      nightLots,
      overLots,
      otherLots,
      dayUsedMin: Math.round(dayUsedMin),
      dayCapMin: dayCapMin !== null ? Math.round(dayCapMin) : null,
      nightUsedMin: Math.round(nightUsedMin),
      nightCapMin: nightCapMin !== null ? Math.round(nightCapMin) : null,
      dayShiftNote,
      nightShiftNote,
    });

    const appendLots = (bucket: BoardShiftBucket, bucketLots: LotItem[]) => {
      for (const lot of bucketLots) {
        const alloc = shiftAllocations.get(lot.sourceIds?.[0] ?? lot.id);
        const warning = warnings.get(lot.id) ?? "none";
        const queuePos = dayPositions?.get(lot.id)?.position;
        const lotNoteEntry =
          lotKind(lot) === "lot" ? lotNotes?.[lot.label.trim()] : undefined;
        const shiftNoteEntry =
          bucket === "day"
            ? dayShiftNote
            : bucket === "night"
            ? nightShiftNote
            : undefined;
        const shiftMinValue =
          bucket === "day"
            ? alloc?.dayMin ?? 0
            : bucket === "night"
            ? alloc?.nightMin ?? 0
            : bucket === "over"
            ? alloc?.overflowMin ?? 0
            : "";

        detailRows.push({
          queuePos: queuePos ?? "",
          gate: boardGate,
          plannedDate: lot.plannedDate,
          dayLabel: col.dayLabel,
          shiftBucket: bucket,
          shiftLabel:
            bucket === "other"
              ? lotKind(lot) === "need"
                ? INPUT_WIP_LABEL
                : "No Shift"
              : SHIFT_LABEL[bucket],
          product: lot.product,
          lotLabel: formatExportLotLabel(lot),
          kindLabel: formatKindLabel(lot),
          gateStateLabel: formatGateStateLabel(lot.gateState),
          holdLabel: lot.isHold ? "Hold" : "",
          qty: lot.qty !== null && lot.qty !== undefined ? lot.qty : "",
          sheets:
            lot.sheets !== null && lot.sheets !== undefined
              ? Math.ceil(lot.sheets)
              : "",
          loadMin:
            lot.loadMin !== null && lot.loadMin !== undefined
              ? Math.round(lot.loadMin * 100) / 100
              : "",
          shiftMin:
            typeof shiftMinValue === "number"
              ? Math.round(shiftMinValue * 100) / 100
              : "",
          baseDate: lot.baseDate,
          movedLabel: isMoved(lot) ? "Moved" : "",
          isNew: isLotNew(lot, newLotKeys),
          warning,
          warningText: warning === "none" ? "" : WARNING_TEXT[warning],
          dueDate: lot.dueDate || "",
          mustOut: lot.mustOut || "",
          currentGate: lot.currentGate || "",
          currentProc: lot.currentProc || "",
          lotNote: lotNoteEntry?.note ?? "",
          shiftNote: shiftNoteEntry?.note ?? "",
        });
      }
    };

    appendLots("day", dayLots);
    appendLots("night", nightLots);
    appendLots("over", overLots);
    appendLots("other", otherLots);
  }

  const planLabel = isDraftModified
    ? gateRevision
      ? `${boardGate} Version ${gateRevision.revision} + Unsaved Draft`
      : `${boardGate} · Unsaved Draft`
    : gateRevision
    ? `${boardGate} Version ${gateRevision.revision} · ${formatPlanLabel(gateRevision.savedAt)}`
    : `${boardGate} · Not saved`;

  return {
    dailyColumns,
    detailRows,
    planLabel,
    filterSummary: formatFilterSummary(filters, boardGate),
    categoryLabel: formatCategoryLabel(category),
  };
};

const THIN_BORDER: Partial<ExcelJS.Borders> = {
  top: { style: "thin", color: { argb: "FFCBD5E1" } },
  bottom: { style: "thin", color: { argb: "FFCBD5E1" } },
  left: { style: "thin", color: { argb: "FFCBD5E1" } },
  right: { style: "thin", color: { argb: "FFCBD5E1" } },
};

const CARD_BORDER: Partial<ExcelJS.Borders> = {
  top: { style: "thin", color: { argb: "FF94A3B8" } },
  bottom: { style: "thin", color: { argb: "FF94A3B8" } },
  left: { style: "thin", color: { argb: "FF94A3B8" } },
  right: { style: "thin", color: { argb: "FF94A3B8" } },
};

const formatCardCellText = (
  lot: LotItem,
  dayPositions?: ReadonlyMap<string, { position: number; total: number }>,
  lotNotes?: Readonly<Record<string, LotNoteEntry>>,
  newLotKeys?: ReadonlySet<string>,
  warnings?: ReadonlyMap<string, MoveWarning>
): string => {
  const pos = dayPositions?.get(lot.id)?.position;
  const prefix = pos !== undefined ? `#${pos} ` : "";
  const tags: string[] = [];
  if (isLotNew(lot, newLotKeys)) tags.push("NEW");
  if (isMoved(lot)) {
    const w = warnings?.get(lot.id) ?? "none";
    tags.push(w === "late" || w === "order" ? "MOVED-LATE" : w === "early" ? "MOVED-EARLY" : "MOVED");
  }
  const hasNote = lotKind(lot) === "lot" && Boolean(lotNotes?.[lot.label.trim()]);
  if (hasNote) tags.push("NOTE");
  const tagText = tags.length > 0 ? ` [${tags.join(", ")}]` : "";
  const qtyText = lot.qty !== null && lot.qty !== undefined ? ` · ${lot.qty.toLocaleString()} pcs` : "";
  return `${prefix}${lot.product}${tagText}\n${formatExportLotLabel(lot)}${qtyText}`;
};

export const exportGateBoardExcel = async (
  input: ExportGateBoardInput
): Promise<string> => {
  const dataset = buildGateBoardExportDataset(input);
  const { default: ExcelJSRuntime } = await import("exceljs");
  const workbook = new ExcelJSRuntime.Workbook();
  workbook.creator = "Planning System";
  workbook.created = new Date();

  const exportedAt = dayjs().format("YYYY-MM-DD HH:mm:ss");
  const colCount = Math.max(dataset.dailyColumns.length, 1);

  // ── Sheet 1: Gate Arrival Board (Visual column-by-day layout) ──
  const boardSheet = workbook.addWorksheet("Gate Arrival Board", {
    views: [{ state: "frozen", ySplit: 6 }],
  });

  boardSheet.getCell(1, 1).value = `Gate Arrival Board — ${input.boardGate}${
    dataset.filterSummary ? " (Filtered)" : ""
  }`;
  boardSheet.getCell(1, 1).font = {
    size: 14,
    bold: true,
    color: { argb: "FF0F172A" },
  };
  boardSheet.getRow(1).height = 24;

  const metaParts = [
    `Process: ${dataset.categoryLabel}`,
    `Plan: ${dataset.planLabel}`,
    `Exported: ${exportedAt}`,
    dataset.filterSummary ? `Filters: ${dataset.filterSummary}` : null,
  ].filter(Boolean);
  boardSheet.getCell(2, 1).value = metaParts.join("   |   ");
  boardSheet.getCell(2, 1).font = {
    size: 10,
    color: { argb: "FF475569" },
  };
  boardSheet.getRow(2).height = 18;
  boardSheet.getRow(3).height = 8;

  if (dataset.dailyColumns.length === 0) {
    boardSheet.getCell(4, 1).value = "No board columns to display.";
  } else {
    boardSheet.getRow(4).height = 22;
    boardSheet.getRow(5).height = 20;
    boardSheet.getRow(6).height = 18;

    dataset.dailyColumns.forEach((day, idx) => {
      const colIdx = idx + 1;
      boardSheet.getColumn(colIdx).width = 28;

      // Row 4: Date + OT header
      const headerCell = boardSheet.getCell(4, colIdx);
      headerCell.value = `${day.dayLabel} ${day.displayDate}${day.ot ? " (OT)" : ""}`;
      headerCell.font = { bold: true, size: 11, color: { argb: "FFFFFFFF" } };
      headerCell.fill = {
        type: "pattern",
        pattern: "solid",
        fgColor: { argb: "FF312E81" },
      };
      headerCell.alignment = { vertical: "middle", horizontal: "center" };
      headerCell.border = THIN_BORDER;

      // Row 5: Utilization % + minutes
      const { status } = day;
      const pctBg =
        status === "red"
          ? "FFFEE2E2"
          : status === "yellow"
          ? "FFFEF3C7"
          : status === "green"
          ? "FFD1FAE5"
          : "FFF1F5F9";
      const pctFg =
        status === "red"
          ? "FF991B1B"
          : status === "yellow"
          ? "FF92400E"
          : status === "green"
          ? "FF065F46"
          : "FF475569";

      const pctCell = boardSheet.getCell(5, colIdx);
      const capText = isMpGate(input.boardGate) && day.capacityMin === null ? ""
        : ` / ${day.capacityMin !== null ? day.capacityMin.toLocaleString() : "Set MC"}`;
      pctCell.value = `${day.pct === null ? "—" : `${day.pct}%`} · ${day.loadMin.toLocaleString()}${capText} min`;
      pctCell.font = { bold: true, size: 9.5, color: { argb: pctFg } };
      pctCell.fill = {
        type: "pattern",
        pattern: "solid",
        fgColor: { argb: pctBg },
      };
      pctCell.alignment = { vertical: "middle", horizontal: "center" };
      pctCell.border = THIN_BORDER;

      // Row 6: Lot / Input WIP counts
      const countCell = boardSheet.getCell(6, colIdx);
      countCell.value = `${day.actualLotCount} lot${day.needCount ? ` · ${day.needCount} Input WIP` : ""}`;
      countCell.font = { size: 9.5, color: { argb: "FF475569" } };
      countCell.fill = {
        type: "pattern",
        pattern: "solid",
        fgColor: { argb: "FFF8FAFC" },
      };
      countCell.alignment = { vertical: "middle", horizontal: "center" };
      countCell.border = THIN_BORDER;

      // Body rows starting at Row 7
      let r = 7;

      const writeSectionHeader = (
        label: string,
        fgArgb: string,
        bgArgb: string
      ) => {
        const cell = boardSheet.getCell(r, colIdx);
        cell.value = label;
        cell.font = { bold: true, size: 9.5, color: { argb: fgArgb } };
        cell.fill = {
          type: "pattern",
          pattern: "solid",
          fgColor: { argb: bgArgb },
        };
        cell.alignment = { vertical: "middle", horizontal: "left" };
        cell.border = THIN_BORDER;
        boardSheet.getRow(r).height = Math.max(boardSheet.getRow(r).height || 0, 19);
        r++;
      };

      const writeLotCard = (lot: LotItem, accentArgb: string) => {
        const cell = boardSheet.getCell(r, colIdx);
        cell.value = formatCardCellText(
          lot,
          input.dayPositions,
          input.lotNotes,
          input.newLotKeys,
          input.warnings
        );
        const hasNote =
          lotKind(lot) === "lot" && Boolean(input.lotNotes?.[lot.label.trim()]);
        const isNew = isLotNew(lot, input.newLotKeys);
        cell.font = { size: 9.5, color: { argb: "FF0F172A" } };
        cell.fill = {
          type: "pattern",
          pattern: "solid",
          fgColor: {
            argb: isNew ? "FFEEF2FF" : hasNote ? "FFEFF6FF" : "FFFFFFFF",
          },
        };
        cell.alignment = {
          vertical: "middle",
          horizontal: "left",
          wrapText: true,
        };
        cell.border = {
          ...CARD_BORDER,
          left: { style: "thick", color: { argb: accentArgb } },
        };
        boardSheet.getRow(r).height = Math.max(boardSheet.getRow(r).height || 0, 30);
        r++;
      };

      const writeShiftNote = (entry?: ShiftNoteEntry) => {
        if (!entry) return;
        const cell = boardSheet.getCell(r, colIdx);
        cell.value = `Note: ${entry.note}\n— ${entry.updatedBy}`;
        cell.font = { italic: true, size: 9, color: { argb: "FF334155" } };
        cell.fill = {
          type: "pattern",
          pattern: "solid",
          fgColor: { argb: "FFF1F5F9" },
        };
        cell.alignment = {
          vertical: "top",
          horizontal: "left",
          wrapText: true,
        };
        cell.border = THIN_BORDER;
        const lines = Math.max(2, entry.note.split("\n").length + 1);
        boardSheet.getRow(r).height = Math.max(
          boardSheet.getRow(r).height || 0,
          Math.min(90, lines * 14)
        );
        r++;
      };

      // Day Shift
      writeSectionHeader(
        `Day Shift (${day.dayLots.length})`,
        "FF92400E",
        "FFFEF3C7"
      );
      for (const lot of day.dayLots) writeLotCard(lot, "FFF59E0B");
      writeShiftNote(day.dayShiftNote);

      // Night Shift
      writeSectionHeader(
        `Night Shift (${day.nightLots.length})`,
        "FF3730A3",
        "FFE0E7FF"
      );
      for (const lot of day.nightLots) writeLotCard(lot, "FF6366F1");
      writeShiftNote(day.nightShiftNote);

      // Overflow
      if (day.overLots.length > 0) {
        writeSectionHeader(
          `Overflow (${day.overLots.length})`,
          "FF9F1239",
          "FFFFE4E6"
        );
        for (const lot of day.overLots) writeLotCard(lot, "FFF43F5E");
      }

      // Input WIP / No Shift
      if (day.otherLots.length > 0) {
        writeSectionHeader(
          `${formatOtherSectionLabel(day.otherLots)} (${day.otherLots.length})`,
          "FF334155",
          "FFF1F5F9"
        );
        for (const lot of day.otherLots) writeLotCard(lot, "FF64748B");
      }
    });

    if (colCount > 1) {
      boardSheet.mergeCells(1, 1, 1, Math.min(colCount, 6));
      boardSheet.mergeCells(2, 1, 2, Math.min(colCount, 8));
    }
  }

  // ── Sheet 2: Arrival Detail (Structured table for filtering & analysis) ──
  const detailSheet = workbook.addWorksheet("Arrival Detail", {
    views: [{ state: "frozen", ySplit: 1 }],
  });

  const detailColumns: {
    header: string;
    key: keyof BoardDetailExportRow;
    width: number;
    align?: "left" | "center" | "right";
    numFmt?: string;
  }[] = [
    { header: "#", key: "queuePos", width: 7, align: "center", numFmt: "#,##0" },
    { header: "Gate", key: "gate", width: 11, align: "center" },
    { header: "Planned Date", key: "plannedDate", width: 14, align: "center" },
    { header: "Day", key: "dayLabel", width: 8, align: "center" },
    { header: "Shift", key: "shiftLabel", width: 18, align: "center" },
    { header: "Product", key: "product", width: 24, align: "left" },
    { header: "Lot No / Label", key: "lotLabel", width: 22, align: "left" },
    { header: "Type", key: "kindLabel", width: 11, align: "center" },
    { header: "Gate State", key: "gateStateLabel", width: 12, align: "center" },
    { header: "Hold", key: "holdLabel", width: 9, align: "center" },
    { header: "Qty (Pcs)", key: "qty", width: 12, align: "right", numFmt: "#,##0" },
    { header: "Sheets", key: "sheets", width: 10, align: "right", numFmt: "#,##0" },
    { header: "Load (min)", key: "loadMin", width: 12, align: "right", numFmt: "#,##0.##" },
    { header: "Shift Min", key: "shiftMin", width: 12, align: "right", numFmt: "#,##0.##" },
    { header: "Original Arrival", key: "baseDate", width: 15, align: "center" },
    { header: "Moved", key: "movedLabel", width: 10, align: "center" },
    { header: "Warning", key: "warningText", width: 32, align: "left" },
    { header: "Due Date", key: "dueDate", width: 13, align: "center" },
    { header: "Must Out", key: "mustOut", width: 13, align: "center" },
    { header: "Current Gate", key: "currentGate", width: 13, align: "center" },
    { header: "Current Proc", key: "currentProc", width: 16, align: "left" },
    { header: "Lot Note", key: "lotNote", width: 28, align: "left" },
    { header: "Shift Note", key: "shiftNote", width: 28, align: "left" },
  ];

  detailSheet.columns = detailColumns.map((c) => ({
    header: c.header,
    key: c.key,
    width: c.width,
  }));

  const detailHeaderRow = detailSheet.getRow(1);
  detailHeaderRow.height = 24;
  detailColumns.forEach((_, idx) => {
    const cell = detailHeaderRow.getCell(idx + 1);
    cell.font = { bold: true, size: 10, color: { argb: "FFFFFFFF" } };
    cell.fill = {
      type: "pattern",
      pattern: "solid",
      fgColor: { argb: "FF1E293B" },
    };
    cell.alignment = { vertical: "middle", horizontal: "center" };
    cell.border = THIN_BORDER;
  });

  dataset.detailRows.forEach((rowData, rowIdx) => {
    const excelRow = detailSheet.getRow(rowIdx + 2);
    detailColumns.forEach((col, colIdx) => {
      const cell = excelRow.getCell(colIdx + 1);
      const val = rowData[col.key];
      cell.value = val !== undefined && val !== null ? (val as string | number) : "";
      cell.font = { size: 10, color: { argb: "FF0F172A" } };
      cell.alignment = {
        vertical: "middle",
        horizontal: col.align ?? "left",
        wrapText: col.key === "lotNote" || col.key === "shiftNote",
      };
      if (col.numFmt && typeof val === "number") {
        cell.numFmt = col.numFmt;
      }
      cell.border = THIN_BORDER;
      if (rowIdx % 2 === 1) {
        cell.fill = {
          type: "pattern",
          pattern: "solid",
          fgColor: { argb: "FFF8FAFC" },
        };
      }
    });

    // Shift color highlight on Shift column (index 5 = col 5)
    const shiftCell = excelRow.getCell(5);
    if (rowData.shiftBucket === "day") {
      shiftCell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFFEF3C7" } };
      shiftCell.font = { bold: true, size: 10, color: { argb: "FF92400E" } };
    } else if (rowData.shiftBucket === "night") {
      shiftCell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFE0E7FF" } };
      shiftCell.font = { bold: true, size: 10, color: { argb: "FF3730A3" } };
    } else if (rowData.shiftBucket === "over") {
      shiftCell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFFFE4E6" } };
      shiftCell.font = { bold: true, size: 10, color: { argb: "FF9F1239" } };
    }

    // Warning highlight on Warning column (col 17)
    if (rowData.warning !== "none") {
      const warnCell = excelRow.getCell(17);
      const isDanger = rowData.warning === "late" || rowData.warning === "order";
      warnCell.fill = {
        type: "pattern",
        pattern: "solid",
        fgColor: { argb: isDanger ? "FFFEE2E2" : "FFFEF3C7" },
      };
      warnCell.font = {
        bold: true,
        size: 10,
        color: { argb: isDanger ? "FF991B1B" : "FF92400E" },
      };
    }
  });

  if (dataset.detailRows.length > 0) {
    detailSheet.autoFilter = {
      from: { row: 1, column: 1 },
      to: { row: dataset.detailRows.length + 1, column: detailColumns.length },
    };
  }

  // ── Sheet 3: Daily Summary (Capacity & Shift Load per day) ──
  const summarySheet = workbook.addWorksheet("Daily Summary", {
    views: [{ state: "frozen", ySplit: 1 }],
  });

  const summaryHeaders = [
    { header: "Date", width: 13, align: "center" as const },
    { header: "Day", width: 8, align: "center" as const },
    { header: "OT", width: 7, align: "center" as const },
    { header: "Load %", width: 10, align: "right" as const },
    { header: "Load (min)", width: 13, align: "right" as const },
    { header: "Capacity (min)", width: 15, align: "right" as const },
    { header: "Actual Lots", width: 12, align: "right" as const },
    { header: "Input WIP", width: 11, align: "right" as const },
    { header: "Day Shift Lots", width: 14, align: "right" as const },
    { header: "Day Used (min)", width: 15, align: "right" as const },
    { header: "Day Cap (min)", width: 14, align: "right" as const },
    { header: "Night Shift Lots", width: 15, align: "right" as const },
    { header: "Night Used (min)", width: 16, align: "right" as const },
    { header: "Night Cap (min)", width: 15, align: "right" as const },
    { header: "Overflow Lots", width: 14, align: "right" as const },
    { header: "Input WIP / No Shift Lots", width: 24, align: "right" as const },
    { header: "Day Shift Note", width: 30, align: "left" as const },
    { header: "Night Shift Note", width: 30, align: "left" as const },
  ];

  summaryHeaders.forEach((h, i) => {
    summarySheet.getColumn(i + 1).width = h.width;
    const cell = summarySheet.getCell(1, i + 1);
    cell.value = h.header;
    cell.font = { bold: true, size: 10, color: { argb: "FFFFFFFF" } };
    cell.fill = {
      type: "pattern",
      pattern: "solid",
      fgColor: { argb: "FF1E293B" },
    };
    cell.alignment = { vertical: "middle", horizontal: "center" };
    cell.border = THIN_BORDER;
  });
  summarySheet.getRow(1).height = 24;

  dataset.dailyColumns.forEach((day, idx) => {
    const r = idx + 2;
    const values: (string | number)[] = [
      day.date,
      day.dayLabel,
      day.ot ? "OT" : "",
      day.pct !== null ? day.pct : "",
      day.loadMin,
      day.capacityMin !== null ? day.capacityMin : "",
      day.actualLotCount,
      day.needCount,
      day.dayLots.length,
      day.dayUsedMin,
      day.dayCapMin !== null ? day.dayCapMin : "",
      day.nightLots.length,
      day.nightUsedMin,
      day.nightCapMin !== null ? day.nightCapMin : "",
      day.overLots.length,
      day.otherLots.length,
      day.dayShiftNote?.note ?? "",
      day.nightShiftNote?.note ?? "",
    ];

    const row = summarySheet.getRow(r);
    values.forEach((val, cIdx) => {
      const cell = row.getCell(cIdx + 1);
      cell.value = val;
      cell.font = { size: 10, color: { argb: "FF0F172A" } };
      cell.alignment = {
        vertical: "middle",
        horizontal: summaryHeaders[cIdx].align,
        wrapText: cIdx >= 16,
      };
      if (typeof val === "number") {
        cell.numFmt = cIdx === 3 ? '0"%"' : "#,##0";
      }
      cell.border = THIN_BORDER;
      if (idx % 2 === 1) {
        cell.fill = {
          type: "pattern",
          pattern: "solid",
          fgColor: { argb: "FFF8FAFC" },
        };
      }
    });

    if (day.pct !== null) {
      const pctCell = row.getCell(4);
      const { status } = day;
      pctCell.fill = {
        type: "pattern",
        pattern: "solid",
        fgColor: {
          argb:
            status === "red"
              ? "FFFEE2E2"
              : status === "yellow"
              ? "FFFEF3C7"
              : "FFD1FAE5",
        },
      };
      pctCell.font = {
        bold: true,
        size: 10,
        color: {
          argb:
            status === "red"
              ? "FF991B1B"
              : status === "yellow"
              ? "FF92400E"
              : "FF065F46",
        },
      };
    }
  });

  if (dataset.dailyColumns.length > 0) {
    summarySheet.autoFilter = {
      from: { row: 1, column: 1 },
      to: { row: dataset.dailyColumns.length + 1, column: summaryHeaders.length },
    };
  }

  const fileName = buildGateBoardExportFileName(
    input.boardGate,
    input.gateRevision,
    input.isDraftModified
  );
  const buffer = await workbook.xlsx.writeBuffer();
  const blob = new Blob([buffer], {
    type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  });
  const url = window.URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = fileName;
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  window.URL.revokeObjectURL(url);

  return fileName;
};
