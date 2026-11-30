import axios from "axios";
import { getApiBaseUrl } from "@/utils/apiConfig";
import type { BoardCardOrderGroup, CapacityResourceGroup, GateShiftConfig, LevelingData, LotNoteEntry, PlanInfo, PlanHistoryPage, PlanHistoryDetail } from "../types";

const BASE = `${getApiBaseUrl()}/capacity_leveling`;

export interface ApiFailure {
  code: string;
  message: string;
}

/** Turns any request failure into the server's code and message. */
export const toApiFailure = (error: unknown): ApiFailure => {
  if (error instanceof Error && error.name === "PlanningDataError") {
    return { code: "MAX_TARGET_UNAVAILABLE", message: error.message };
  }
  if (axios.isAxiosError(error)) {
    const body = error.response?.data as { code?: string; message?: string } | undefined;
    return {
      code: body?.code || (error.response ? "UNAVAILABLE" : "NETWORK"),
      message: body?.message || "Unable to reach the planning server. Please try again.",
    };
  }
  return { code: "UNKNOWN", message: "Something went wrong. Please try again." };
};

export type PendingLotChangeType = "new_lot" | "date_changed";
export type DateShiftDirection = "earlier" | "later" | "changed";

export interface SourceCheckLot {
  key: string;
  gate: string;
  lotNo: string;
  prdName: string;
  dueDate: string;
  processGroup: string | null;
  prdCategory: string | null;
  arriveBy: string;
  gateState: string | null;
}

export interface PendingSourceLot extends SourceCheckLot {
  changeType: PendingLotChangeType;
  oldArriveBy: string | null;
  shiftDirection: DateShiftDirection | null;
}

export interface SourceCheckData {
  lotKeys: string[];
  lots?: SourceCheckLot[];
  totalLots: number;
  latestPlanVersion: number;
  latestPlanSavedAt: string | null;
}

export const fetchSourceCheck = async (signal?: AbortSignal) => {
  const { data } = await axios.get<{ data: SourceCheckData }>(`${BASE}/source-check`, { signal });
  return data.data;
};

export type LoadSourceMode = "locked" | "sync" | "reset";

export const fetchLevelingData = async (
  startdate: string,
  stopdate: string,
  signal?: AbortSignal,
  refresh = false,
  sourceMode: LoadSourceMode = "locked"
) => {
  const { data } = await axios.get<{ data: LevelingData }>(`${BASE}/load`, {
    params: {
      startdate,
      stopdate,
      refresh,
      ...(sourceMode === "reset" ? { reset: true } : sourceMode === "sync" ? { sync: true } : {}),
    },
    signal,
  });
  const next = data?.data;
  if (!next || next.calculationMethod !== "gate_arrival_max_target_v1" ||
    next.loadBasis !== "summary_gate_arrivals_v1" || !Array.isArray(next.arrivalRows) ||
    !Array.isArray(next.gates) || next.gates.some((gate) => !gate.standardShiftMin) ||
    !Array.isArray(next.calendarDays) || !Array.isArray(next.cards) || !Array.isArray(next.boardCardOrder)) {
    const error = new Error("Arrival planning data is unavailable. Reload after the planning server is updated.");
    error.name = "PlanningDataError";
    throw error;
  }
  return next;
};

export const fetchCapacity = async (signal?: AbortSignal, resourceGroup?: CapacityResourceGroup | "ALL") => {
  const { data } = await axios.get<{ data: { gates: GateShiftConfig[]; revision: string; resourceGroup?: string } }>(`${BASE}/capacity`, {
    params: resourceGroup ? { resourceGroup } : undefined,
    signal,
  });
  return data.data;
};

export const saveCapacity = async (
  gates: GateShiftConfig[],
  baseRevision: string,
  resourceGroup?: CapacityResourceGroup | "ALL"
) => {
  const { data } = await axios.put<{ data: { gates: GateShiftConfig[] } }>(`${BASE}/capacity`, {
    gates,
    baseRevision,
    ...(resourceGroup ? { resourceGroup } : {}),
  });
  return data.data.gates;
};

export interface PlanMove {
  workKey: string;
  gate: string;
  plannedDate: string;
}

export const savePlan = async (
  baseVersion: number,
  moves: PlanMove[],
  note: string,
  boardCardOrder: BoardCardOrderGroup[],
  resetToRequired = false,
  syncFromSource = false
) => {
  const { data } = await axios.post<{ data: { plan: PlanInfo; movedCount: number; orderedGroupCount: number } }>(`${BASE}/plan`, {
    calculationMethod: "gate_arrival_max_target_v1",
    baseVersion,
    moves,
    note,
    boardCardOrder,
    ...(resetToRequired ? { resetToRequired: true } : {}),
    ...(syncFromSource ? { syncFromSource: true } : {}),
  });
  return data.data;
};

export const fetchPlanHistory = async (before?: number, signal?: AbortSignal) => {
  const { data } = await axios.get<{ data: PlanHistoryPage }>(`${BASE}/plans`, {
    params: { before }, signal,
  });
  return data.data;
};

export const fetchPlanHistoryDetail = async (planId: string, signal?: AbortSignal, live = false, refresh = false) => {
  const { data } = await axios.get<{ data: PlanHistoryDetail }>(`${BASE}/plans/${encodeURIComponent(planId)}`, {
    ...(live ? { params: { live: true, ...(refresh ? { refresh: true } : {}) } } : {}),
    signal,
  });
  return data.data;
};

export const fetchActivePlanDetail = async (signal?: AbortSignal, live = true, refresh = false, compact = true) => {
  const { data } = await axios.get<{ data: PlanHistoryDetail | null }>(`${BASE}/plans/active`, {
    params: {
      ...(live ? { live: true } : {}),
      ...(refresh ? { refresh: true } : {}),
      ...(compact ? { compact: true } : {}),
    },
    signal,
  });
  return data.data;
};

export const fetchLotNote = async (lotNo: string, signal?: AbortSignal) => {
  const { data } = await axios.get<{ data: LotNoteEntry | null }>(`${BASE}/lot-note`, { params: { lotNo }, signal });
  return data.data;
};

export type SaveLotNoteResult =
  | { status: "saved"; entry: LotNoteEntry | null }
  | { status: "conflict"; latest: LotNoteEntry | null; message: string };

/** Saves immediately (no Save Plan). An empty note clears it. A stale baseRevision returns the latest note instead. */
export const saveLotNote = async (lotNo: string, note: string, baseRevision: number): Promise<SaveLotNoteResult> => {
  try {
    const { data } = await axios.put<{ data: LotNoteEntry | null }>(`${BASE}/lot-note`, { lotNo, note, baseRevision });
    return { status: "saved", entry: data.data };
  } catch (error) {
    const body = axios.isAxiosError(error)
      ? (error.response?.data as { code?: string; message?: string; data?: LotNoteEntry | null } | undefined)
      : undefined;
    if (body?.code === "NOTE_CONFLICT") {
      return { status: "conflict", latest: body.data ?? null, message: body.message || "Someone else changed this note." };
    }
    throw error;
  }
};

export const deletePlanVersion = async (planId: string) => {
  await axios.delete(`${BASE}/plans/${encodeURIComponent(planId)}`);
};
