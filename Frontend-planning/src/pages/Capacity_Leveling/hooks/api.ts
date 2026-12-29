import axios from "axios";
import { getApiBaseUrl } from "@/utils/apiConfig";
import type {
  BoardCardOrderGroup, CapacityResourceGroup, CurrentPlanDetail, ExcludedNeedWipItem, GateHistoryPage, GateRevisionDetail, GateShiftConfig,
  LevelingData, LotNoteEntry, LotStatus, Shift, ShiftNoteEntry,
} from "../types";
import type { DraftVersions, SharedGateDraft } from "../utils/sharedDraft";
import { parseFactoryCalendar } from "../utils/capacityCalendar";
import type { CapacityMachine } from "../utils/mcNos";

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

export type {
  PlanUpdateAction,
  PlanUpdateBadgeTone,
  PlanUpdateCategory,
  PlanUpdateItem,
} from "../utils/levelingCalculations";
import type { SourceNeedWipInput } from "../utils/levelingCalculations";

export interface SourceCheckLot {
  key: string;
  gate: string;
  lotNo: string;
  prdName: string;
  dueDate: string;
  mustOut?: string;
  processGroup: string | null;
  prdCategory: string | null;
  arriveBy: string;
  gateState: string | null;
}

export interface SourceCheckData {
  lotKeys: string[];
  lots?: SourceCheckLot[];
  totalLots: number;
  needWips?: SourceNeedWipInput[];
  wipLots?: string[];
  routedGatesByPrd?: Record<string, string[]>;
  passedGateLotKeys?: string[];
  excludedNeedWipKeys?: string[];
}

export const fetchSourceCheck = async (signal?: AbortSignal) => {
  const { data } = await axios.get<{ data: SourceCheckData }>(`${BASE}/source-check`, { signal });
  return data.data;
};

/** Gates loaded on live Summary Gate rows instead of their saved revision: after Update Lots or Reset to Required. */
export interface LiveGates {
  sync?: readonly string[];
  /** Optional per-gate list of trimmed lot numbers to pull selectively instead of syncing the entire gate. */
  syncLots?: Readonly<Record<string, readonly string[]>>;
  reset?: readonly string[];
}

const isIsoDate = (value: unknown): value is string =>
  typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value);

const hydrateGroupedCapacity = (
  grid: LevelingData["capacity"] | undefined
): LevelingData["capacityByGroup"] =>
  grid
    ? {
        EFPC_GEN: grid,
        EFPC_AUTO: grid,
        EFPC_NON: grid,
        SMT: grid,
      }
    : undefined;

const hydrateCompactCapacity = <
  T extends Pick<LevelingData, "capacity" | "requiredCapacity" | "capacityByGroup" | "requiredCapacityByGroup">
>(
  data: T
): T => {
  const needsCap = !data.capacityByGroup && Boolean(data.capacity);
  const needsReq = !data.requiredCapacityByGroup && Boolean(data.requiredCapacity);
  if (!needsCap && !needsReq) return data;
  return {
    ...data,
    ...(needsCap ? { capacityByGroup: hydrateGroupedCapacity(data.capacity) } : {}),
    ...(needsReq ? { requiredCapacityByGroup: hydrateGroupedCapacity(data.requiredCapacity) } : {}),
  };
};

const hydrateCardAllocations = (data: LevelingData): LevelingData => {
  const withCap = hydrateCompactCapacity(data);
  if (!withCap.cards.some((card) => !Array.isArray(card.allocations))) return withCap;
  const byCardId = new Map<string, LevelingData["arrivalRows"]>();
  for (const row of withCap.arrivalRows) {
    if (row.gate_state === "passed" || !isIsoDate(row.arrive_by)) continue;
    const cardId = `${row.workKey}|${row.gate_name}`;
    let list = byCardId.get(cardId);
    if (!list) {
      list = [];
      byCardId.set(cardId, list);
    }
    list.push(row);
  }
  return {
    ...withCap,
    cards: withCap.cards.map((card) =>
      Array.isArray(card.allocations)
        ? card
        : { ...card, allocations: byCardId.get(card.id) ?? [] }
    ),
  };
};

export const fetchLevelingData = async (
  startdate?: string,
  stopdate?: string,
  signal?: AbortSignal,
  refresh = false,
  live: LiveGates & { days?: number } = {}
) => {
  const syncLotsEntries = Object.entries(live.syncLots ?? {})
    .map(([gate, lots]) => [gate, [...new Set(lots.map((l) => l.trim()).filter(Boolean))].sort()] as const)
    .filter(([, lots]) => lots.length > 0)
    .sort(([a], [b]) => a.localeCompare(b));
  const syncLotsObject = syncLotsEntries.length ? Object.fromEntries(syncLotsEntries) : undefined;
  const syncLotsParam = syncLotsObject ? JSON.stringify(syncLotsObject) : undefined;
  const fullSyncGates = (live.sync ?? []).filter((gate) => !live.syncLots?.[gate]?.length);
  // Large selective Update Lots selections can exceed Node's 16 KB HTTP URL/header limit; send via POST body.
  const usePostBody = Boolean(syncLotsParam && syncLotsParam.length > 2000);
  const { data } = usePostBody
    ? await axios.post<{ data: LevelingData }>(
        `${BASE}/load`,
        {
          ...(startdate ? { startdate } : {}),
          ...(stopdate ? { stopdate } : {}),
          ...(live.days ? { days: live.days } : {}),
          refresh,
          compact: true,
          ...(fullSyncGates.length ? { sync: [...fullSyncGates].sort() } : {}),
          ...(syncLotsObject ? { syncLots: syncLotsObject } : {}),
          ...(live.reset?.length ? { reset: [...live.reset].sort() } : {}),
        },
        { signal }
      )
    : await axios.get<{ data: LevelingData }>(`${BASE}/load`, {
        params: {
          ...(startdate ? { startdate } : {}),
          ...(stopdate ? { stopdate } : {}),
          ...(live.days ? { days: live.days } : {}),
          refresh,
          compact: true,
          ...(fullSyncGates.length ? { sync: [...fullSyncGates].sort().join(",") } : {}),
          ...(syncLotsParam ? { syncLots: syncLotsParam } : {}),
          ...(live.reset?.length ? { reset: [...live.reset].sort().join(",") } : {}),
        },
        signal,
      });
  const next = data?.data;
  if (!next || next.calculationMethod !== "gate_arrival_max_target_v1" ||
    next.loadBasis !== "summary_gate_arrivals_v1" || !Array.isArray(next.arrivalRows) || !Array.isArray(next.revisions) ||
    !Array.isArray(next.gates) || next.gates.some((gate) => !gate.standardShiftMin) ||
    !Array.isArray(next.calendarDays) || !Array.isArray(next.cards) || !Array.isArray(next.boardCardOrder)) {
    const error = new Error("Arrival planning data is unavailable. Reload after the planning server is updated.");
    error.name = "PlanningDataError";
    throw error;
  }
  return hydrateCardAllocations(next);
};

export const fetchCapacity = async (signal?: AbortSignal, resourceGroup?: CapacityResourceGroup | "ALL") => {
  const { data } = await axios.get<{ data: { gates: GateShiftConfig[]; revision: string; resourceGroup?: string } }>(`${BASE}/capacity`, {
    params: resourceGroup ? { resourceGroup } : undefined,
    signal,
  });
  return data.data;
};

/** The machines of each leveled gate (planning.machines_classify); gates without any are left out. */
export const fetchCapacityMachines = async (signal?: AbortSignal) => {
  const { data } = await axios.get<{ data: { machines: CapacityMachine[] } }>(`${BASE}/capacity/machines`, { signal });
  return Array.isArray(data?.data?.machines) ? data.data.machines : [];
};

/** The factory calendar (tbl_date) per shift for up to 32 days, read through Summary Gate's calendar route. */
export const fetchFactoryCalendar = async (start: string, end: string, signal?: AbortSignal) => {
  const { data } = await axios.get<{ data: unknown }>(`${getApiBaseUrl()}/planning_summary_gate/calendar`, {
    params: { startdate: start, stopdate: end },
    signal,
  });
  return parseFactoryCalendar(data.data);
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

/** How a gate is saved: on its saved baseline, after Update Lots, or after Reset to Required. */
export type GateSaveModeInput = "normal" | "sync" | "reset";

export interface GateSaveEntry {
  gate: string;
  /** The gate revision this board was edited from (0 = never saved). */
  baseRevision: number;
  /** Number of the last shared draft change on this board (0 = none); the server refuses the save when it has a newer one. */
  draftSeq?: number;
  mode: GateSaveModeInput;
  /** Optional trimmed lot numbers synced selectively when mode === "sync". */
  syncLots?: string[];
  /** Optional cutoff date (YYYY-MM-DD) for Planning In Gate visibility; null = all dates. */
  releasedThroughDate?: string | null;
  moves: PlanMove[];
  boardCardOrder: BoardCardOrderGroup[];
}

export interface GateSaveResult {
  saved: { gate: string; revision: number }[];
  /** Gates sent without any change: they stay on their revision. */
  unchanged: string[];
  /** Moves not applied because the lot passed the gate before the save, with the date each kept. */
  passedKept?: { gate: string; lotNo: string | null; plannedDate: string }[];
}

/** Save the chosen gates. Each gate is checked on its own; a stale gate rejects the whole request. */
export const saveGates = async (gates: GateSaveEntry[], note: string) => {
  const { data } = await axios.post<{ data: GateSaveResult }>(`${BASE}/save`, {
    calculationMethod: "gate_arrival_max_target_v1",
    note,
    gates,
  });
  return data.data;
};

export const fetchGateHistory = async (gate: string, before?: number, signal?: AbortSignal) => {
  const { data } = await axios.get<{ data: GateHistoryPage }>(`${BASE}/gates/${encodeURIComponent(gate)}/revisions`, {
    params: { before }, signal,
  });
  return data.data;
};

export const fetchGateRevision = async (gate: string, revision: number, signal?: AbortSignal) => {
  const { data } = await axios.get<{ data: GateRevisionDetail }>(
    `${BASE}/gates/${encodeURIComponent(gate)}/revisions/${revision}`, { signal });
  return data.data;
};

/** Save a new revision of the gate that copies an older one. */
export const restoreGateRevision = async (gate: string, revision: number, baseRevision: number, note = "") => {
  const { data } = await axios.post<{ data: { gate: string; revision: number; restoredFrom: number } }>(
    `${BASE}/gates/${encodeURIComponent(gate)}/revisions/${revision}/restore`, { baseRevision, note });
  return data.data;
};

/** Every gate's current plan on one live board, for Planning In Gate (null before any gate is saved). */
export const fetchCurrentPlan = async (signal?: AbortSignal, refresh = false, compact = true) => {
  const { data } = await axios.get<{ data: CurrentPlanDetail | null }>(`${BASE}/current`, {
    params: {
      ...(refresh ? { refresh: true } : {}),
      ...(compact ? { compact: true } : {}),
    },
    signal,
  });
  const detail = data.data;
  if (!detail?.snapshot) return detail;
  return {
    ...detail,
    snapshot: hydrateCompactCapacity(detail.snapshot),
  };
};

/** The `version` fetchCurrentPlan would answer now, without loading the plan; null before any gate is saved. */
export const fetchCurrentPlanVersion = async () => {
  const { data } = await axios.get<{ data: { version: string | null } }>(`${BASE}/current/version`, { timeout: 15000 });
  return data.data.version;
};

export const fetchAllLotNotes = async (signal?: AbortSignal) => {
  const { data } = await axios.get<{ data: Record<string, LotNoteEntry> }>(`${BASE}/lot-notes`, { signal });
  return data.data ?? {};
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

export const shiftNoteKey = (gate: string, date: string, shift: Shift) => `${gate}|${date}|${shift}`;

export const fetchShiftNotes = async (startDate?: string, stopDate?: string, signal?: AbortSignal) => {
  const { data } = await axios.get<{ data: Record<string, ShiftNoteEntry> }>(`${BASE}/shift-notes`, {
    params: {
      ...(startDate ? { startdate: startDate } : {}),
      ...(stopDate ? { stopdate: stopDate } : {}),
    },
    signal,
  });
  return data.data ?? {};
};

export type SaveShiftNoteResult =
  | { status: "saved"; entry: ShiftNoteEntry | null }
  | { status: "conflict"; latest: ShiftNoteEntry | null; message: string };

/** Saves a per-gate/day/shift note immediately. Empty text clears it; stale baseRevision returns the latest note. */
export const saveShiftNote = async (
  gate: string,
  date: string,
  shift: Shift,
  note: string,
  baseRevision: number,
): Promise<SaveShiftNoteResult> => {
  try {
    const { data } = await axios.put<{ data: ShiftNoteEntry | null }>(`${BASE}/shift-note`, {
      gate,
      date,
      shift,
      note,
      baseRevision,
    });
    return { status: "saved", entry: data.data };
  } catch (error) {
    const body = axios.isAxiosError(error)
      ? (error.response?.data as { code?: string; message?: string; data?: ShiftNoteEntry | null } | undefined)
      : undefined;
    if (body?.code === "NOTE_CONFLICT") {
      return {
        status: "conflict",
        latest: body.data ?? null,
        message: body.message || "Someone else changed this shift note.",
      };
    }
    throw error;
  }
};

export interface SharedDraftMoveOpItem {
  cardId: string;
  plannedDate: string | null;
  fromDate?: string | null;
  lotLabel?: string | null;
  product?: string | null;
  note?: string | null;
  eventId?: string | null;
}

export type SharedDraftOpPayload =
  | { type: "move"; baseRevision: number; tabId?: string | null; summary?: string; moves: SharedDraftMoveOpItem[] }
  | {
      type: "reorder";
      baseRevision: number;
      tabId?: string | null;
      summary?: string;
      date: string;
      cardIds: string[] | null;
      nightCardIds?: string[] | null;
    }
  | { type: "sync"; baseRevision: number; tabId?: string | null; summary?: string; syncLots?: string[] }
  | { type: "reset"; baseRevision: number; tabId?: string | null; summary?: string }
  | { type: "discard"; tabId?: string | null; summary?: string };

/** Every gate's unsaved changes, and the draft number of every gate that ever had some. */
export const fetchSharedDrafts = async (signal?: AbortSignal) => {
  const { data } = await axios.get<{ data: Record<string, SharedGateDraft>; versions?: DraftVersions }>(`${BASE}/drafts`, { signal });
  return { drafts: data.data ?? {}, versions: data.versions ?? {} };
};

export const applySharedDraftOp = async (gate: string, payload: SharedDraftOpPayload) => {
  const { data } = await axios.post<{
    data: { gate: string; draft: SharedGateDraft | null; draftSeq: number };
  }>(`${BASE}/drafts/${encodeURIComponent(gate)}/op`, payload, { timeout: 15_000 });
  return data.data;
};

export interface ProductWipRoutingLot {
  lot: string;
  qty: number | null;
  status: string | null;
}

export interface ProductWipRoutingRow {
  seq: number;
  procDisp: string;
  factoryDesc: string;
  gateName: string;
  lotCount: number;
  isCurrentLot: boolean;
  lots: ProductWipRoutingLot[];
}

export interface ProductWipRoutingData {
  prdName: string;
  lotNo: string | null;
  totalLots: number;
  currentSeq: number | null;
  rows: ProductWipRoutingRow[];
}

const WIP_ROUTING_CACHE_TTL_MS = 30_000;
const WIP_ROUTING_CACHE_MAX = 40;

const wipRoutingCache = new Map<string, { data: ProductWipRoutingData; fetchedAt: number }>();
const wipRoutingInflight = new Map<string, Promise<ProductWipRoutingData>>();

const projectWipRoutingForLot = (
  base: ProductWipRoutingData,
  lotNo?: string | null
): ProductWipRoutingData => {
  const trimmedLot = lotNo?.trim() || "";
  if (!trimmedLot) {
    if (base.lotNo === null && base.currentSeq === null) return base;
    return {
      ...base,
      lotNo: null,
      currentSeq: null,
      rows: base.rows.map((row) => (row.isCurrentLot ? { ...row, isCurrentLot: false } : row)),
    };
  }
  if (base.lotNo === trimmedLot) return base;
  let currentSeq: number | null = null;
  const rows = base.rows.map((row) => {
    const match = (row.lots ?? []).some((item) => item.lot.trim() === trimmedLot);
    if (match && currentSeq === null) currentSeq = row.seq;
    return row.isCurrentLot === match ? row : { ...row, isCurrentLot: match };
  });
  return { ...base, lotNo: trimmedLot, currentSeq, rows };
};

export const getCachedProductWipRouting = (
  prdName: string,
  lotNo?: string | null
): ProductWipRoutingData | null => {
  const key = prdName.trim();
  if (!key) return null;
  const cached = wipRoutingCache.get(key);
  if (!cached) return null;
  if (Date.now() - cached.fetchedAt > WIP_ROUTING_CACHE_TTL_MS) {
    wipRoutingCache.delete(key);
    return null;
  }
  return projectWipRoutingForLot(cached.data, lotNo);
};

export const fetchProductWipRouting = async (
  prdName: string,
  lotNo?: string | null,
  signal?: AbortSignal
): Promise<ProductWipRoutingData> => {
  const key = prdName.trim();
  const cached = getCachedProductWipRouting(key, lotNo);
  if (cached) return cached;

  let inflight = wipRoutingInflight.get(key);
  if (!inflight) {
    inflight = axios
      .get<{ data: ProductWipRoutingData }>(`${BASE}/product-wip-routing`, {
        params: {
          prd_name: key,
          ...(lotNo ? { lot_no: lotNo } : {}),
        },
      })
      .then(({ data }) => {
        const result = data.data;
        wipRoutingCache.delete(key);
        wipRoutingCache.set(key, { data: result, fetchedAt: Date.now() });
        while (wipRoutingCache.size > WIP_ROUTING_CACHE_MAX) {
          const oldest = wipRoutingCache.keys().next().value;
          if (oldest !== undefined) wipRoutingCache.delete(oldest);
          else break;
        }
        return result;
      })
      .finally(() => {
        if (wipRoutingInflight.get(key) === inflight) {
          wipRoutingInflight.delete(key);
        }
      });
    wipRoutingInflight.set(key, inflight);
  }

  if (!signal) {
    return projectWipRoutingForLot(await inflight, lotNo);
  }
  if (signal.aborted) {
    throw new DOMException("Aborted", "AbortError");
  }
  const base = await new Promise<ProductWipRoutingData>((resolve, reject) => {
    const onAbort = () => reject(new DOMException("Aborted", "AbortError"));
    signal.addEventListener("abort", onAbort, { once: true });
    inflight!.then(
      (res) => {
        signal.removeEventListener("abort", onAbort);
        resolve(res);
      },
      (err) => {
        signal.removeEventListener("abort", onAbort);
        reject(err);
      }
    );
  });
  return projectWipRoutingForLot(base, lotNo);
};

export const prefetchProductWipRouting = (prdName: string, lotNo?: string | null): void => {
  const key = prdName.trim();
  if (!key || getCachedProductWipRouting(key, lotNo) || wipRoutingInflight.has(key)) return;
  void fetchProductWipRouting(key, lotNo).catch(() => {});
};

export const excludeNeedWip = async (payload: {
  gate: string;
  prdName: string;
  dueDate: string;
  arriveBy?: string | null;
  qty?: number | null;
}): Promise<ExcludedNeedWipItem | null> => {
  const { data } = await axios.post<{ data: { item: ExcludedNeedWipItem | null } }>(
    `${BASE}/excluded-need-wip`,
    payload
  );
  return data.data?.item ?? null;
};

export const restoreExcludedNeedWip = async (payload: {
  gate: string;
  prdName?: string;
  dueDate?: string;
  restoreAll?: boolean;
}): Promise<void> => {
  await axios.delete(`${BASE}/excluded-need-wip`, { data: payload });
};

/** Where a lot is now, and whether an SO due still needs it. */
export const fetchLotStatus = async (
  lot: { lotNo: string; product: string; dueDate: string },
  signal?: AbortSignal
): Promise<LotStatus> => {
  const { data } = await axios.get<{ data: LotStatus }>(`${BASE}/lot-status`, {
    params: { lot_no: lot.lotNo, prd_name: lot.product, ...(lot.dueDate ? { due_date: lot.dueDate } : {}) },
    signal,
  });
  return data.data;
};

export interface RemovedWipLotDetail {
  lotStatus: string | null;
  pendingReason: string | null;
  lotProblem: string | null;
  procDisp: string | null;
}

export const fetchRemovedWipDetails = async (
  lots: readonly string[],
  signal?: AbortSignal
): Promise<Record<string, RemovedWipLotDetail>> => {
  if (lots.length === 0) return {};
  const { data } = await axios.post<{
    data: { detailsByLot?: Record<string, RemovedWipLotDetail> };
  }>(`${BASE}/removed-wip-details`, { lots }, { signal });
  return data.data?.detailsByLot ?? {};
};

export type RemovedNeedWipReasonCode =
  | "not_in_routing"
  | "covered_wip"
  | "covered_fg"
  | "due_moved"
  | "so_closed"
  | "no_shortage";

export interface RemovedNeedWipMove {
  soNo: string;
  poNo?: string;
  dueDate: string;
  poBal?: number;
}

export interface RemovedNeedWipDetail {
  reasonCode: RemovedNeedWipReasonCode;
  lotCount: number;
  movedToDates: string[];
  /** due_moved only: each SO / PO of the old due date and the due date (plus qty) it currently has. */
  moves?: RemovedNeedWipMove[];
}

export const fetchRemovedNeedWipDetails = async (
  items: readonly { gate: string; prdName: string; dueDate: string }[],
  signal?: AbortSignal
): Promise<Record<string, RemovedNeedWipDetail>> => {
  if (items.length === 0) return {};
  const { data } = await axios.post<{
    data: { detailsByKey?: Record<string, RemovedNeedWipDetail> };
  }>(`${BASE}/removed-need-wip-details`, { items }, { signal });
  return data.data?.detailsByKey ?? {};
};
