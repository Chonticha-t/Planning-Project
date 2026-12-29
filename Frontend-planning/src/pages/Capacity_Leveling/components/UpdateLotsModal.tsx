import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { AnimatePresence, motion } from "motion/react";
import dayjs from "dayjs";
import {
  ArrowLeft,
  ArrowLeftRight,
  ArrowUpRight,
  Bell,
  Calendar,
  Check,
  ChevronDown,
  ChevronRight,
  Clock,
  MoreHorizontal,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  X,
} from "lucide-react";
import {
  fetchRemovedNeedWipDetails,
  fetchRemovedWipDetails,
  type PlanUpdateAction,
  type PlanUpdateBadgeTone,
  type PlanUpdateCategory,
  type PlanUpdateItem,
  type RemovedNeedWipDetail,
  type RemovedWipLotDetail,
} from "../hooks/api";
import { groupRemovedNeedMoves } from "../utils/removedNeedMoves";
import { buildActionSummary, buildSelectionFromItems, type UpdateLotsSelection } from "../utils/updateSelection";

export interface PlanUpdatesInitialFocus {
  category: PlanUpdateCategory;
  gate?: string;
  search?: string;
  nonce: number;
}

interface PlanUpdatesPopoverProps {
  isOpen: boolean;
  onOpenChange: (open: boolean) => void;
  busy: boolean;
  updates: PlanUpdateItem[];
  dateRangeText?: string;
  draftChangesCount: number;
  gates: readonly string[];
  currentGate: string;
  initialFocus?: PlanUpdatesInitialFocus | null;
  onJumpToBoardLot?: (item: PlanUpdateItem) => void;
  onConfirm: (selection: UpdateLotsSelection) => void;
}

interface PlanUpdatesPanelProps {
  busy: boolean;
  updates: readonly PlanUpdateItem[];
  draftChangesCount: number;
  gates: readonly string[];
  /** The gate shown first; empty shows every gate. */
  currentGate: string;
  initialFocus?: PlanUpdatesInitialFocus | null;
  onJumpToBoardLot?: (item: PlanUpdateItem) => void;
  onConfirm: (selection: UpdateLotsSelection) => void;
  /** Closes the list, also on Escape. A list that is part of a page has none. */
  onClose?: () => void;
  /** Set when the list is about one card ("this lot"): no search, gate filter or refresh of a whole gate. */
  onlyFor?: string;
  /** Takes the place of the gate filter in a list about one card. */
  headerAside?: React.ReactNode;
  /** The list is being read again, so an empty one does not mean up to date. */
  checking?: boolean;
}

type PopoverView = "overview" | "detail";

type UpdateGroupId = "removed_lots" | "new_lots" | "input_wip" | "plan_date" | "so_due";

const UPDATE_GROUP_ORDER: readonly UpdateGroupId[] = [
  "removed_lots",
  "new_lots",
  "input_wip",
  "plan_date",
  "so_due",
];

// Band colour of each category when overview search results are grouped (literal for Tailwind).
const SEARCH_GROUP_BAR_CLASS: Record<UpdateGroupId, string> = {
  removed_lots: "shadow-[inset_4px_0_0_#e11d48] text-rose-700",
  new_lots: "shadow-[inset_4px_0_0_#059669] text-emerald-700",
  input_wip: "shadow-[inset_4px_0_0_#4f46e5] text-[#4338ca]",
  plan_date: "shadow-[inset_4px_0_0_#d97706] text-amber-800",
  so_due: "shadow-[inset_4px_0_0_#2563eb] text-blue-700",
};

const CATEGORY_TO_GROUP: Record<PlanUpdateCategory, UpdateGroupId> = {
  removed_wip: "removed_lots",
  not_in_routing: "removed_lots",
  new_lot: "new_lots",
  need_to_lot: "input_wip",
  need_changed: "input_wip",
  date_changed: "plan_date",
  due_changed: "so_due",
};

interface CategoryMeta {
  id: UpdateGroupId;
  title: string;
  desc: string;
  actionLabel: PlanUpdateAction;
  Icon: React.FC<{ size?: number; strokeWidth?: number }>;
}

const GROUP_META: Record<UpdateGroupId, CategoryMeta> = {
  removed_lots: {
    id: "removed_lots",
    title: "Removed Lots",
    desc: "Not in WIP or routing no longer visits this gate",
    actionLabel: "Remove",
    Icon: Trash2,
  },
  new_lots: {
    id: "new_lots",
    title: "New Lots",
    desc: "New real WIP lots waiting in Summary Gate",
    actionLabel: "Add",
    Icon: Plus,
  },
  input_wip: {
    id: "input_wip",
    title: "Input WIP Updated",
    desc: "Replaced by real lot, removed, date or qty updated",
    actionLabel: "Update",
    Icon: ArrowLeftRight,
  },
  plan_date: {
    id: "plan_date",
    title: "Plan Date Updated",
    desc: "Gate arrival date shifted earlier or later",
    actionLabel: "Update",
    Icon: Calendar,
  },
  so_due: {
    id: "so_due",
    title: "SO Due Updated",
    desc: "Customer due date updated",
    actionLabel: "Update",
    Icon: Clock,
  },
};

const BADGE_TEXT_CLASS: Record<PlanUpdateBadgeTone, string> = {
  red: "text-rose-600",
  slate: "text-slate-500",
  emerald: "text-emerald-700",
  indigo: "text-indigo-600",
  amber: "text-amber-700",
};

const GATE_GROUP_SECTIONS: { label: string; gates: readonly string[] }[] = [
  { label: "FPC-GEN", gates: ["FVAC", "FADL", "FIN"] },
  { label: "FPC-AUTO", gates: ["AT-FVAC", "AT-FADL", "AT-FIN"] },
  { label: "FPC-NON", gates: ["NON-FADL", "NON-FBLK", "NON-FIN"] },
  { label: "SMT", gates: ["MMOT", "MBLK", "MFIN"] },
];

// Text colour per production line, so a gate column can be scanned by line.
const GATE_LINE_TEXT_CLASS: Record<string, string> = {
  "FPC-GEN": "text-blue-700",
  "FPC-AUTO": "text-violet-700",
  "FPC-NON": "text-amber-700",
  SMT: "text-teal-700",
};

const gateTextClass = (gate: string): string => {
  const section = GATE_GROUP_SECTIONS.find((s) => s.gates.includes(gate));
  return (section && GATE_LINE_TEXT_CLASS[section.label]) || "text-slate-600";
};

// "6.1 Scrap" -> "Scrap (6.1)", so the words come first.
const fmtPendingReason = (raw: string): string => {
  const text = raw.trim();
  const m = text.match(/^(\d+(?:\.\d+)*)\s*[-.:]?\s+(.+)$/);
  return m ? `${m[2]} (${m[1]})` : text;
};

// "PENDING" -> "Pending"
const fmtLotStatus = (raw: string): string => {
  const text = raw.trim();
  return text ? text.charAt(0).toUpperCase() + text.slice(1).toLowerCase() : text;
};

const INITIAL_RENDER_LIMIT = 120;

const fmtPlanDate = (iso: string | undefined): string => {
  if (!iso) return "—";
  const parsed = dayjs(iso);
  return parsed.isValid() ? parsed.format("DD/MM/YY") : iso;
};

// Comparable YYYY-MM-DD key from an ISO date or a DD/MM/YY(YY) label.
const toDueDayKey = (value: string | undefined | null): string | null => {
  if (!value) return null;
  const text = value.trim();
  const iso = text.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (iso) return `${iso[1]}-${iso[2]}-${iso[3]}`;
  const dmy = text.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})$/);
  if (dmy) {
    const year = dmy[3].length === 2 ? `20${dmy[3]}` : dmy[3];
    return `${year}-${dmy[2].padStart(2, "0")}-${dmy[1].padStart(2, "0")}`;
  }
  return null;
};

// True when the due date moved closer (the new due is before the old one).
const isDuePulledIn = (
  fromDue: string | undefined | null,
  toDue: string | undefined | null
): boolean => {
  const from = toDueDayKey(fromDue);
  const to = toDueDayKey(toDue);
  return Boolean(from && to && to < from);
};

const PULLED_IN_DUE_CLASS = "text-rose-600";

const fmtWholePcs = (value: number | undefined): string =>
  Math.round(Number(value) || 0).toLocaleString("en-US");

const fmtDeltaPcs = (delta: number): string =>
  `${delta > 0 ? "+" : ""}${Math.round(delta).toLocaleString("en-US")} pcs`;

const formatRemovedNeedReason = (
  detail: RemovedNeedWipDetail
): { label: string; cls: string; dotCls: string } => {
  switch (detail.reasonCode) {
    case "covered_wip":
    case "covered_fg":
      return {
        label: "WIP / FG enough",
        cls: "text-emerald-700",
        dotCls: "bg-emerald-500",
      };
    case "due_moved": {
      const targets = detail.movedToDates.slice(0, 2).map(fmtPlanDate).join(", ");
      const extra = detail.movedToDates.length > 2 ? ` +${detail.movedToDates.length - 2}` : "";
      return {
        label: targets ? `Due moved to ${targets}${extra}` : "Due moved",
        cls: "text-blue-700",
        dotCls: "bg-[#4f46e5]",
      };
    }
    case "not_in_routing":
      return {
        label: "Not in Routing",
        cls: "text-slate-500",
        dotCls: "bg-slate-400",
      };
    case "so_closed":
      return {
        label: "No PO Balance",
        cls: "text-rose-600",
        dotCls: "bg-rose-500",
      };
    default:
      return {
        label: "No Shortage",
        cls: "text-slate-500",
        dotCls: "bg-slate-400",
      };
  }
};

/**
 * The list of plan updates: categories, then the items of one with their checkboxes, then Apply. The bell shows it
 * for the board and the Updates tab of the lot details for one card, so both work the same way. It renders its
 * header, body and footer straight into the parent, a flex column that sets --panel-x (the side padding).
 */
export const PlanUpdatesPanel: React.FC<PlanUpdatesPanelProps> = ({
  busy,
  updates,
  draftChangesCount,
  gates,
  currentGate,
  initialFocus = null,
  onJumpToBoardLot,
  onConfirm,
  onClose,
  onlyFor,
  headerAside,
  checking = false,
}) => {
  const gateMenuRef = useRef<HTMLDivElement>(null);
  const selectAllRef = useRef<HTMLInputElement>(null);

  const [view, setView] = useState<PopoverView>("overview");
  const [activeCategory, setActiveCategory] = useState<UpdateGroupId | "ALL">("ALL");
  const [selectedGate, setSelectedGate] = useState<string>(currentGate || "ALL");
  const [gateMenuOpen, setGateMenuOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [selectedIds, setSelectedIds] = useState<ReadonlySet<string>>(new Set());
  const [renderLimit, setRenderLimit] = useState(INITIAL_RENDER_LIMIT);
  const [openRowMenu, setOpenRowMenu] = useState<UpdateGroupId | null>(null);
  const [dateGroupMode, setDateGroupMode] = useState<"product" | "flat">("flat");
  // Plan Date Updated: show only delayed or only earlier rows.
  const [dateShiftFilter, setDateShiftFilter] = useState<"all" | "later" | "earlier">("all");
  const [expandedProducts, setExpandedProducts] = useState<ReadonlySet<string>>(new Set());
  const [expandedLotLists, setExpandedLotLists] = useState<ReadonlySet<string>>(new Set());
  const [removedDetailsByLot, setRemovedDetailsByLot] = useState<
    Record<string, RemovedWipLotDetail | null>
  >({});
  const [loadingRemovedDetails, setLoadingRemovedDetails] = useState(false);
  const [removedNeedDetailsByKey, setRemovedNeedDetailsByKey] = useState<
    Record<string, RemovedNeedWipDetail | null>
  >({});
  const [loadingRemovedNeedDetails, setLoadingRemovedNeedDetails] = useState(false);

  useEffect(() => {
    setGateMenuOpen(false);
    setRenderLimit(INITIAL_RENDER_LIMIT);
    setOpenRowMenu(null);
    setDateGroupMode("flat");
    setDateShiftFilter("all");
    setExpandedProducts(new Set());
    setExpandedLotLists(new Set());
    setRemovedDetailsByLot({});
    setRemovedNeedDetailsByKey({});
    if (initialFocus) {
      const targetGroup = CATEGORY_TO_GROUP[initialFocus.category];
      const targetGate = initialFocus.gate || currentGate || "ALL";
      const targetSearch = initialFocus.search?.trim() ?? "";
      const q = targetSearch.toLowerCase();
      const matching = updates.filter((item) => {
        if (targetGate !== "ALL" && item.gate !== targetGate) return false;
        if (CATEGORY_TO_GROUP[item.category] !== targetGroup) return false;
        if (!q) return true;
        return (
          item.lotNo.toLowerCase().includes(q) ||
          Boolean(item.lotNos?.some((ln) => ln.toLowerCase().includes(q))) ||
          item.prdName.toLowerCase().includes(q)
        );
      });
      setView("detail");
      setActiveCategory(targetGroup);
      setSelectedGate(targetGate);
      setSearch(targetSearch);
      setSelectedIds(new Set(matching.map((item) => item.id)));
    } else {
      setView("overview");
      setActiveCategory("ALL");
      setSelectedGate(currentGate || "ALL");
      setSearch("");
      setSelectedIds(new Set());
    }
  }, [currentGate, initialFocus]);

  useEffect(() => {
    if (!gateMenuOpen) return;
    const handleOutside = (event: MouseEvent) => {
      if (gateMenuRef.current && !gateMenuRef.current.contains(event.target as Node)) {
        setGateMenuOpen(false);
      }
    };
    document.addEventListener("mousedown", handleOutside);
    return () => document.removeEventListener("mousedown", handleOutside);
  }, [gateMenuOpen]);

  useEffect(() => {
    if (!onClose) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !busy) {
        if (gateMenuOpen) {
          setGateMenuOpen(false);
        } else if (openRowMenu) {
          setOpenRowMenu(null);
        } else if (view === "detail") {
          setView("overview");
          setSelectedIds(new Set());
        } else {
          onClose();
        }
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [busy, gateMenuOpen, openRowMenu, view, onClose]);

  const countByGate = useMemo(() => {
    const map = new Map<string, number>();
    for (const item of updates) {
      map.set(item.gate, (map.get(item.gate) ?? 0) + 1);
    }
    return map;
  }, [updates]);

  const groupedGateOptions = useMemo(() => {
    const available = new Set([...gates, ...countByGate.keys()]);
    const used = new Set<string>();
    const sections = GATE_GROUP_SECTIONS.map((section) => {
      const items = section.gates.filter((gate) => available.has(gate));
      for (const gate of items) used.add(gate);
      return { label: section.label, gates: items };
    }).filter((section) => section.gates.length > 0);
    const others = [...available].filter((gate) => !used.has(gate)).sort();
    if (others.length > 0) sections.push({ label: "Other", gates: others });
    return sections;
  }, [gates, countByGate]);

  const scopedItems = useMemo(
    () =>
      selectedGate === "ALL"
        ? updates
        : updates.filter((item) => item.gate === selectedGate),
    [updates, selectedGate]
  );

  // The list about one card stays open after an Apply; with nothing left in the category it goes back to the
  // overview, before the empty category is painted.
  const rechecking = checking && scopedItems.length === 0;
  const categoryDone =
    Boolean(onlyFor) &&
    !rechecking &&
    view === "detail" &&
    !scopedItems.some((item) => activeCategory === "ALL" || CATEGORY_TO_GROUP[item.category] === activeCategory);
  useLayoutEffect(() => {
    if (!categoryDone) return;
    setView("overview");
    setActiveCategory("ALL");
    setSelectedIds(new Set());
  }, [categoryDone]);

  const allCategoryGroups = useMemo(() => {
    const byGroup = new Map<UpdateGroupId, PlanUpdateItem[]>();
    for (const item of scopedItems) {
      const gid = CATEGORY_TO_GROUP[item.category];
      const list = byGroup.get(gid);
      if (list) list.push(item);
      else byGroup.set(gid, [item]);
    }
    return UPDATE_GROUP_ORDER.map((id) => ({
      meta: GROUP_META[id],
      items: byGroup.get(id) ?? [],
    })).filter((group) => group.items.length > 0);
  }, [scopedItems]);

  const isOverviewSearching = view === "overview" && search.trim().length > 0;
  const showingItemList = view === "detail" || isOverviewSearching;

  // Fetch lot_status, pending_reason, lot_problem from smart.smart_pln_wip_process_product on demand for Removed Lots.
  const removedLotsInScope = useMemo(() => {
    if (!showingItemList) return [];
    const lotSet = new Set<string>();
    for (const item of scopedItems) {
      if (item.category !== "removed_wip") continue;
      if (view === "detail" && activeCategory !== "ALL" && activeCategory !== "removed_lots") continue;
      const lot = item.lotNo?.trim();
      if (lot) lotSet.add(lot);
    }
    return [...lotSet];
  }, [showingItemList, scopedItems, view, activeCategory]);

  useEffect(() => {
    const missing = removedLotsInScope.filter((lot) => !(lot in removedDetailsByLot));
    if (missing.length === 0) return;
    const controller = new AbortController();
    setLoadingRemovedDetails(true);
    fetchRemovedWipDetails(missing, controller.signal)
      .then((fetched) => {
        if (controller.signal.aborted) return;
        setRemovedDetailsByLot((prev) => {
          const next = { ...prev };
          for (const lot of missing) {
            next[lot] = fetched[lot] ?? null;
          }
          return next;
        });
      })
      .catch(() => {
        // Best-effort lookup; keep existing display if table is unavailable.
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoadingRemovedDetails(false);
      });
    return () => controller.abort();
  }, [removedLotsInScope, removedDetailsByLot]);

  // Fetch exact removal reason for Removed Input WIP items on demand when viewing Input WIP Updated.
  const removedNeedsInScope = useMemo(() => {
    if (!showingItemList) return [];
    const byKey = new Map<string, { gate: string; prdName: string; dueDate: string }>();
    for (const item of scopedItems) {
      if (item.category !== "need_changed") continue;
      if (item.needChangeKind !== "removed" && item.badge !== "Removed") continue;
      if (view === "detail" && activeCategory !== "ALL" && activeCategory !== "input_wip") continue;
      const prdName = item.prdName?.trim();
      if (!item.gate || !prdName || !item.dueDate) continue;
      const key = `${item.gate}|${prdName}|${item.dueDate}`;
      if (!byKey.has(key)) byKey.set(key, { gate: item.gate, prdName, dueDate: item.dueDate });
    }
    return [...byKey.entries()];
  }, [showingItemList, scopedItems, view, activeCategory]);

  useEffect(() => {
    const missing = removedNeedsInScope.filter(([key]) => !(key in removedNeedDetailsByKey));
    if (missing.length === 0) return;
    const controller = new AbortController();
    setLoadingRemovedNeedDetails(true);
    fetchRemovedNeedWipDetails(
      missing.map(([, payload]) => payload),
      controller.signal
    )
      .then((fetched) => {
        if (controller.signal.aborted) return;
        setRemovedNeedDetailsByKey((prev) => {
          const next = { ...prev };
          for (const [key] of missing) {
            next[key] = fetched[key] ?? null;
          }
          return next;
        });
      })
      .catch(() => {
        // Best-effort lookup; keep existing display if query fails.
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoadingRemovedNeedDetails(false);
      });
    return () => controller.abort();
  }, [removedNeedsInScope, removedNeedDetailsByKey]);

  const searchedDetailItems = useMemo(() => {
    const q = search.trim().toLowerCase();
    return scopedItems.filter((item) => {
      if (
        view === "detail" &&
        activeCategory !== "ALL" &&
        CATEGORY_TO_GROUP[item.category] !== activeCategory
      ) {
        return false;
      }
      if (!q) return true;
      const detail = item.category === "removed_wip" ? removedDetailsByLot[item.lotNo] : null;
      const needReason =
        item.category === "need_changed" && (item.needChangeKind === "removed" || item.badge === "Removed")
          ? removedNeedDetailsByKey[`${item.gate}|${item.prdName.trim()}|${item.dueDate}`]
          : null;
      return (
        item.prdName.toLowerCase().includes(q) ||
        item.lotNo.toLowerCase().includes(q) ||
        Boolean(item.lotNos?.some((ln) => ln.toLowerCase().includes(q))) ||
        item.gate.toLowerCase().includes(q) ||
        item.badge.toLowerCase().includes(q) ||
        item.oldText.toLowerCase().includes(q) ||
        item.newText.toLowerCase().includes(q) ||
        Boolean(detail?.lotStatus?.toLowerCase().includes(q)) ||
        Boolean(detail?.pendingReason?.toLowerCase().includes(q)) ||
        Boolean(detail?.lotProblem?.toLowerCase().includes(q)) ||
        Boolean(needReason && formatRemovedNeedReason(needReason).label.toLowerCase().includes(q))
      );
    });
  }, [scopedItems, view, activeCategory, search, removedDetailsByLot, removedNeedDetailsByKey]);

  const visibleDetailItems = useMemo(() => {
    if (view === "overview" && search.trim()) {
      // Overview search shows one band per category: keep that order so Show more continues it.
      const rank = (item: PlanUpdateItem) => UPDATE_GROUP_ORDER.indexOf(CATEGORY_TO_GROUP[item.category]);
      return [...searchedDetailItems].sort((a, b) => rank(a) - rank(b));
    }
    if (view === "detail" && activeCategory === "so_due") {
      // Pulled-in due dates first, so the first rendered page follows the band order.
      const rank = (item: PlanUpdateItem) => (isDuePulledIn(item.oldDueDate, item.dueDate) ? 0 : 1);
      return [...searchedDetailItems].sort((a, b) => rank(a) - rank(b));
    }
    if (view !== "detail" || activeCategory !== "plan_date") {
      return searchedDetailItems;
    }
    if (dateShiftFilter === "all") {
      // Earlier first, then Delay, then the rest, so the first rendered page
      // (and Show more) follows the band order.
      const rank = (item: PlanUpdateItem) =>
        item.shiftDirection === "earlier" ? 0 : item.shiftDirection === "later" ? 1 : 2;
      return [...searchedDetailItems].sort((a, b) => rank(a) - rank(b));
    }
    return searchedDetailItems.filter((item) => item.shiftDirection === dateShiftFilter);
  }, [searchedDetailItems, view, activeCategory, dateShiftFilter, search]);

  const selectedVisibleCount = useMemo(
    () => visibleDetailItems.filter((item) => selectedIds.has(item.id)).length,
    [visibleDetailItems, selectedIds]
  );
  const allVisibleSelected =
    visibleDetailItems.length > 0 && selectedVisibleCount === visibleDetailItems.length;
  const someVisibleSelected =
    selectedVisibleCount > 0 && selectedVisibleCount < visibleDetailItems.length;

  useEffect(() => {
    if (selectAllRef.current) {
      selectAllRef.current.indeterminate = someVisibleSelected;
    }
  }, [someVisibleSelected]);

  const selectedScopedItems = useMemo(
    () => scopedItems.filter((item) => selectedIds.has(item.id)),
    [scopedItems, selectedIds]
  );

  const selectedSummary = useMemo(
    () => buildActionSummary(selectedScopedItems),
    [selectedScopedItems]
  );

  const handleOpenCategory = (cat: UpdateGroupId | "ALL") => {
    const matching =
      cat === "ALL"
        ? scopedItems
        : scopedItems.filter((item) => CATEGORY_TO_GROUP[item.category] === cat);
    setActiveCategory(cat);
    setDateShiftFilter("all");
    setView("detail");
    setSearch("");
    setRenderLimit(INITIAL_RENDER_LIMIT);
    setOpenRowMenu(null);
    setExpandedProducts(new Set());
    setExpandedLotLists(new Set());
    setSelectedIds(new Set(matching.map((item) => item.id)));
  };

  const handleBack = () => {
    setView("overview");
    setActiveCategory("ALL");
    setSearch("");
    setSelectedIds(new Set());
    setOpenRowMenu(null);
  };

  const handleSelectGate = (nextGate: string) => {
    setSelectedGate(nextGate);
    setGateMenuOpen(false);
    setRenderLimit(INITIAL_RENDER_LIMIT);
    setOpenRowMenu(null);
    setExpandedProducts(new Set());
    setExpandedLotLists(new Set());
    const nextScoped =
      nextGate === "ALL"
        ? updates
        : updates.filter((item) => item.gate === nextGate);
    if (view === "detail") {
      const matching =
        activeCategory === "ALL"
          ? nextScoped
          : nextScoped.filter((item) => CATEGORY_TO_GROUP[item.category] === activeCategory);
      setSelectedIds(new Set(matching.map((item) => item.id)));
    } else {
      const validIds = new Set(nextScoped.map((item) => item.id));
      setSelectedIds((prev) => new Set([...prev].filter((id) => validIds.has(id))));
    }
  };

  const toggleItem = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleAllVisible = () => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (allVisibleSelected) {
        for (const item of visibleDetailItems) next.delete(item.id);
      } else {
        for (const item of visibleDetailItems) next.add(item.id);
      }
      return next;
    });
  };

  const toggleGroupItems = (groupItems: readonly PlanUpdateItem[], select: boolean) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      for (const item of groupItems) {
        if (select) next.add(item.id);
        else next.delete(item.id);
      }
      return next;
    });
  };

  const handleApplyCategory = (items: readonly PlanUpdateItem[]) => {
    if (busy || items.length === 0) return;
    setOpenRowMenu(null);
    onConfirm(buildSelectionFromItems(items, gates));
  };

  const handleApplyAll = () => {
    if (busy) return;
    if (scopedItems.length === 0) {
      const refreshGate = selectedGate !== "ALL" ? selectedGate : currentGate;
      if (!refreshGate) return;
      onConfirm({
        gates: [refreshGate],
        syncLotsByGate: {},
        selectedCount: 0,
        addedLotKeys: [],
        pastDateByGate: {},
        summaryText: `Refresh ${refreshGate}`,
      });
      return;
    }
    onConfirm(buildSelectionFromItems(scopedItems, gates));
  };

  const handleApplySelected = () => {
    if (busy || selectedScopedItems.length === 0) return;
    onConfirm(buildSelectionFromItems(selectedScopedItems, gates));
  };

  const totalCount = updates.length;
  const refreshTargetGate = selectedGate !== "ALL" ? selectedGate : currentGate;
  const activeCatMeta = activeCategory !== "ALL" ? GROUP_META[activeCategory] : null;
  const isDateChangedDetail = view === "detail" && activeCategory === "plan_date";
  const isNeedChangedDetail = view === "detail" && activeCategory === "input_wip";
  const isNewLotsDetail = view === "detail" && activeCategory === "new_lots";
  const isRemovedLotsDetail = view === "detail" && activeCategory === "removed_lots";
  const isSoDueDetail = view === "detail" && activeCategory === "so_due";

  // One line for a removed lot: why it left (most important), its status, then the plan.
  const renderRemovedWipSummary = (item: PlanUpdateItem) => {
    const planLabel = item.newText.match(/^Plan (\S+)/)?.[1];
    const hasLoaded = item.lotNo in removedDetailsByLot;
    const detail = removedDetailsByLot[item.lotNo];
    const sep = <span className="text-slate-300">·</span>;
    let lead: React.ReactNode;
    if (!hasLoaded && loadingRemovedDetails) {
      lead = <span className="text-slate-400">Checking WIP status...</span>;
    } else if (!hasLoaded) {
      lead = null;
    } else if (!detail) {
      lead = (
        <span className="font-semibold text-slate-700">
          Not in WIP <span className="font-normal text-slate-500">(Finished / Scrapped / Cancelled)</span>
        </span>
      );
    } else {
      const parts: React.ReactNode[] = [];
      if (detail.pendingReason) {
        parts.push(
          <span key="reason" className="font-bold text-rose-700">
            {fmtPendingReason(detail.pendingReason)}
          </span>
        );
      }
      if (detail.lotStatus) {
        parts.push(
          <span key="status" className="text-slate-500">
            Status:{" "}
            <span
              className={`font-semibold ${
                detail.lotStatus.trim().toUpperCase() === "PENDING" ? "text-amber-600" : "text-slate-700"
              }`}
            >
              {fmtLotStatus(detail.lotStatus)}
            </span>
          </span>
        );
      }
      if (parts.length === 0) {
        parts.push(
          <span key="none" className="text-slate-400">
            {detail.procDisp ? `Now at ${detail.procDisp} · No reason recorded` : "No reason recorded"}
          </span>
        );
      }
      lead = parts.map((part, idx) => (
        <React.Fragment key={idx}>
          {idx > 0 && sep}
          {part}
        </React.Fragment>
      ));
    }
    return (
      <span className="inline-flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5">
        {lead}
        {lead && planLabel && sep}
        {planLabel && (
          <span className="text-slate-500">
            Plan <span className="font-mono font-medium text-slate-700">{planLabel}</span>
          </span>
        )}
      </span>
    );
  };
  const renderedItems = visibleDetailItems.slice(0, renderLimit);
  const hiddenCount = Math.max(0, visibleDetailItems.length - renderedItems.length);

  const toggleProductExpanded = (groupKey: string) => {
    setExpandedProducts((prev) => {
      const next = new Set(prev);
      if (next.has(groupKey)) next.delete(groupKey);
      else next.add(groupKey);
      return next;
    });
  };

  const toggleLotListExpanded = (itemId: string) => {
    setExpandedLotLists((prev) => {
      const next = new Set(prev);
      if (next.has(itemId)) next.delete(itemId);
      else next.add(itemId);
      return next;
    });
  };

  // Split Arrival Date Changed items into Earlier first (most urgent), then Late (Delay), then Other.
  const dateChangedBands = useMemo(() => {
    if (!isDateChangedDetail) return [];
    const gateRank = new Map(gates.map((g, idx) => [g, idx]));
    const buildProductGroups = (
      bandKey: "later" | "earlier" | "changed",
      items: PlanUpdateItem[]
    ) => {
      const byPrd = new Map<string, PlanUpdateItem[]>();
      for (const item of items) {
        const prd = item.prdName?.trim() || "—";
        const list = byPrd.get(prd);
        if (list) list.push(item);
        else byPrd.set(prd, [item]);
      }
      return [...byPrd.entries()]
        .map(([prdName, groupItems]) => {
          const sortedItems = [...groupItems].sort(
            (a, b) =>
              (a.currentPlanDate || a.sortDate).localeCompare(b.currentPlanDate || b.sortDate) ||
              (gateRank.get(a.gate) ?? 999) - (gateRank.get(b.gate) ?? 999) ||
              a.gate.localeCompare(b.gate) ||
              a.lotNo.localeCompare(b.lotNo)
          );
          const distinctLots = new Set(sortedItems.map((i) => i.lotNo)).size;
          const uniqueGates = [...new Set(sortedItems.map((i) => i.gate))].sort(
            (a, b) => (gateRank.get(a) ?? 999) - (gateRank.get(b) ?? 999) || a.localeCompare(b)
          );
          const shiftDaysList = sortedItems
            .map((i) => i.shiftDays)
            .filter((d): d is number => typeof d === "number" && d > 0);
          const maxShift = shiftDaysList.length > 0 ? Math.max(...shiftDaysList) : 0;
          return {
            key: `${bandKey}|${prdName}`,
            prdName,
            items: sortedItems,
            distinctLotCount: distinctLots,
            gates: uniqueGates,
            maxShiftDays: maxShift,
          };
        })
        .sort(
          (a, b) =>
            b.items.length - a.items.length ||
            b.maxShiftDays - a.maxShiftDays ||
            a.prdName.localeCompare(b.prdName)
        );
    };

    const lateAll = visibleDetailItems.filter((item) => item.shiftDirection === "later");
    const earlierAll = visibleDetailItems.filter((item) => item.shiftDirection === "earlier");
    const otherAll = visibleDetailItems.filter(
      (item) => item.shiftDirection !== "later" && item.shiftDirection !== "earlier"
    );
    const lateShown = renderedItems.filter((item) => item.shiftDirection === "later");
    const earlierShown = renderedItems.filter((item) => item.shiftDirection === "earlier");
    const otherShown = renderedItems.filter(
      (item) => item.shiftDirection !== "later" && item.shiftDirection !== "earlier"
    );
    return [
      {
        key: "earlier" as const,
        label: "Earlier",
        allItems: earlierAll,
        shownItems: earlierShown,
        productGroups: buildProductGroups("earlier", earlierAll),
        bandCls: "bg-rose-50/60 text-rose-700",
        barCls: "shadow-[inset_4px_0_0_#e11d48] text-rose-700",
        // Moved closer: red, same as a due date pulled in.
        newDateCls: "text-rose-600",
        deltaPrefix: "-",
      },
      {
        key: "later" as const,
        label: "Late (Delay)",
        allItems: lateAll,
        shownItems: lateShown,
        productGroups: buildProductGroups("later", lateAll),
        bandCls: "bg-amber-50/80 text-amber-800",
        barCls: "shadow-[inset_4px_0_0_#d97706] text-amber-800",
        newDateCls: "text-amber-700",
        deltaPrefix: "+",
      },
      {
        key: "changed" as const,
        label: "Updated",
        allItems: otherAll,
        shownItems: otherShown,
        productGroups: buildProductGroups("changed", otherAll),
        bandCls: "bg-slate-50 text-slate-700",
        barCls: "shadow-[inset_4px_0_0_#64748b] text-slate-700",
        newDateCls: "text-slate-800",
        deltaPrefix: "",
      },
    ].filter((band) =>
      dateGroupMode === "product" ? band.allItems.length > 0 : band.shownItems.length > 0
    );
  }, [isDateChangedDetail, visibleDetailItems, renderedItems, gates, dateGroupMode]);

  const totalDateProductGroups = useMemo(
    () => dateChangedBands.reduce((sum, band) => sum + band.productGroups.length, 0),
    [dateChangedBands]
  );

  // Split Input WIP Updated items into 5 clear action bands:
  // Replaced by Real Lot -> Removed -> Date Updated -> Qty Adjusted -> New Input WIP.
  const needChangedBands = useMemo(() => {
    if (!isNeedChangedDetail) return [];
    const kindOf = (item: PlanUpdateItem): "replaced" | "removed" | "date" | "qty" | "new" => {
      if (item.category === "need_to_lot") return "replaced";
      if (item.needChangeKind) return item.needChangeKind;
      if (item.badge === "Removed") return "removed";
      if (item.badge === "New Need" || item.badge === "New Input WIP") return "new";
      if (item.badge === "Date updated" || item.badge === "Date changed") return "date";
      return "qty";
    };

    const defs: Array<{
      key: "replaced" | "removed" | "date" | "qty" | "new";
      label: string;
      bandCls: string;
      accentCls: string;
      /** Left bar + title colour of the pinned band header (white background). */
      barCls: string;
      colRightLabel: string;
    }> = [
      {
        key: "replaced",
        label: "Replaced by Real Lot",
        bandCls: "bg-emerald-50/80 text-emerald-800",
        accentCls: "text-emerald-700",
        barCls: "shadow-[inset_4px_0_0_#059669] text-emerald-800",
        colRightLabel: "Plan",
      },
      {
        key: "removed",
        label: "Removed",
        bandCls: "bg-rose-50/80 text-rose-700",
        accentCls: "text-rose-600",
        barCls: "shadow-[inset_4px_0_0_#e11d48] text-rose-700",
        colRightLabel: "Reason",
      },
      {
        key: "date",
        label: "Date Updated",
        bandCls: "bg-amber-50/80 text-amber-800",
        accentCls: "text-amber-700",
        barCls: "shadow-[inset_4px_0_0_#d97706] text-amber-800",
        colRightLabel: "New plan",
      },
      {
        key: "qty",
        label: "Qty adjusted",
        bandCls: "bg-orange-50/75 text-orange-800",
        accentCls: "text-amber-700",
        barCls: "shadow-[inset_4px_0_0_#ea580c] text-orange-800",
        colRightLabel: "Qty change",
      },
      {
        key: "new",
        label: "New Input WIP",
        bandCls: "bg-indigo-50/60 text-[#4f46e5]",
        accentCls: "text-[#4f46e5]",
        barCls: "shadow-[inset_4px_0_0_#4f46e5] text-[#4338ca]",
        colRightLabel: "Added qty",
      },
    ];

    return defs
      .map((def) => {
        const allItems = visibleDetailItems.filter((item) => kindOf(item) === def.key);
        const shownItems = renderedItems.filter((item) => kindOf(item) === def.key);
        return {
          ...def,
          allItems,
          shownItems,
        };
      })
      .filter((band) => band.shownItems.length > 0);
  }, [isNeedChangedDetail, visibleDetailItems, renderedItems]);

  return (
    <>
            {/* Header */}
            <div className="flex items-center justify-between gap-2 px-(--panel-x) pt-5 pb-3">
              <div className="flex items-center gap-2 min-w-0">
                {view === "detail" && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={handleBack}
                    aria-label="Back to overview"
                    className="-ml-1 inline-flex h-8 w-8 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 hover:text-slate-900 transition-colors cursor-pointer shrink-0"
                  >
                    <ArrowLeft size={16} />
                  </button>
                )}
                <h3 className="truncate text-[16px] font-bold tracking-tight text-slate-900">
                  {view === "overview"
                    ? "Plan Updates"
                    : activeCatMeta
                      ? activeCatMeta.title
                      : "All Updates"}
                </h3>
                {view === "detail" && !rechecking && (
                  <span className="text-[13px] font-medium text-slate-400">
                    {visibleDetailItems.length}
                  </span>
                )}
              </div>

              <div className="flex items-center gap-1.5 shrink-0">
                {/* Unmistakable Gate Filter Dropdown */}
                {onlyFor ? headerAside : <div className="relative" ref={gateMenuRef}>
                  <button
                    type="button"
                    disabled={busy}
                    aria-expanded={gateMenuOpen}
                    aria-haspopup="listbox"
                    onClick={() => setGateMenuOpen((prev) => !prev)}
                    className={`inline-flex h-8 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-semibold transition-colors cursor-pointer ${
                      gateMenuOpen
                        ? "border-[#4f46e5] bg-indigo-50 text-[#4f46e5]"
                        : "border-slate-200 bg-white text-slate-700 hover:border-[#4f46e5]/50 hover:bg-indigo-50/40 hover:text-[#4f46e5]"
                    }`}
                  >
                    <span>
                      {selectedGate === "ALL" ? "All gates" : selectedGate}
                    </span>
                    <span className="text-[11px] font-medium text-slate-400">
                      ({scopedItems.length.toLocaleString("en-US")})
                    </span>
                    <ChevronDown
                      size={13}
                      className={`text-slate-400 transition-transform ${gateMenuOpen ? "rotate-180 text-[#4f46e5]" : ""}`}
                    />
                  </button>

                  {gateMenuOpen && (
                    <div
                      role="listbox"
                      aria-label="Filter updates by gate"
                      className="absolute right-0 top-full z-30 mt-1.5 max-h-72 w-52 overflow-y-auto rounded-xl border border-slate-200 bg-white py-1 shadow-xl"
                    >
                      <button
                        type="button"
                        role="option"
                        aria-selected={selectedGate === "ALL"}
                        onClick={() => handleSelectGate("ALL")}
                        className={`flex w-full items-center justify-between gap-2 px-3 py-1.5 text-left text-xs transition-colors cursor-pointer ${
                          selectedGate === "ALL"
                            ? "bg-indigo-50 font-semibold text-[#4f46e5]"
                            : "font-medium text-slate-700 hover:bg-slate-50"
                        }`}
                      >
                        <span className="flex items-center gap-1.5">
                          <Check
                            size={12}
                            className={selectedGate === "ALL" ? "opacity-100" : "opacity-0"}
                          />
                          <span>All gates</span>
                        </span>
                        <span className="text-[11px] text-slate-400">
                          {totalCount.toLocaleString("en-US")}
                        </span>
                      </button>

                      <div className="my-1 border-t border-slate-100" />

                      {groupedGateOptions.map((section, sectionIdx) => (
                        <div key={section.label}>
                          <div
                            className={`px-3 pt-2 pb-1 text-[10px] font-semibold uppercase tracking-wider text-slate-400 ${
                              sectionIdx > 0 ? "mt-0.5 border-t border-slate-100" : ""
                            }`}
                          >
                            {section.label}
                          </div>
                          {section.gates.map((gate) => {
                            const count = countByGate.get(gate) ?? 0;
                            const active = selectedGate === gate;
                            return (
                              <button
                                key={gate}
                                type="button"
                                role="option"
                                aria-selected={active}
                                onClick={() => handleSelectGate(gate)}
                                className={`flex w-full items-center justify-between gap-2 px-3 py-1.5 text-left text-xs transition-colors cursor-pointer ${
                                  active
                                    ? "bg-indigo-50 font-semibold text-[#4f46e5]"
                                    : count > 0
                                      ? "font-medium text-slate-800 hover:bg-slate-50"
                                      : "font-normal text-slate-400 hover:bg-slate-50 hover:text-slate-600"
                                }`}
                              >
                                <span className="flex items-center gap-1.5">
                                  <Check
                                    size={12}
                                    className={active ? "opacity-100" : "opacity-0"}
                                  />
                                  <span>{gate}</span>
                                  {gate === currentGate && (
                                    <span className="rounded bg-slate-100 px-1 py-0.5 text-[9.5px] font-medium text-slate-500">
                                      Current
                                    </span>
                                  )}
                                </span>
                                <span
                                  className={`text-[11px] ${
                                    active
                                      ? "text-[#4f46e5]"
                                      : count > 0
                                        ? "font-semibold text-slate-600"
                                        : "text-slate-300"
                                  }`}
                                >
                                  {count.toLocaleString("en-US")}
                                </span>
                              </button>
                            );
                          })}
                        </div>
                      ))}
                    </div>
                  )}
                </div>}

                {onClose && <button
                  type="button"
                  disabled={busy}
                  onClick={onClose}
                  aria-label="Close Plan Updates"
                  className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-slate-400 hover:bg-slate-100 hover:text-slate-700 transition-colors cursor-pointer"
                >
                  <X size={17} />
                </button>}
              </div>
            </div>

            {/* Unified Search Bar (+ Select strip when viewing items or searching) */}
            <div className={`space-y-2 border-b border-slate-100 px-(--panel-x) ${onlyFor && (rechecking || !showingItemList) ? "" : "pt-0.5 pb-2.5"}`}>
              {!onlyFor && <div className="relative flex items-center">
                <Search
                  size={13}
                  className="pointer-events-none absolute left-2.5 text-slate-400"
                />
                <input
                  type="text"
                  value={search}
                  onChange={(e) => {
                    setSearch(e.target.value);
                    setRenderLimit(INITIAL_RENDER_LIMIT);
                    setOpenRowMenu(null);
                  }}
                  placeholder={
                    view === "overview"
                      ? "Search product or lot..."
                      : "Search product, lot, gate..."
                  }
                  className="h-8 w-full rounded-lg border border-slate-200 bg-slate-50/70 pl-8 pr-7 text-xs text-slate-900 placeholder:text-slate-400 focus:border-[#4f46e5] focus:bg-white focus:outline-none"
                />
                {search && (
                  <button
                    type="button"
                    aria-label="Clear search"
                    onClick={() => {
                      setSearch("");
                      setRenderLimit(INITIAL_RENDER_LIMIT);
                      if (view === "overview") setSelectedIds(new Set());
                    }}
                    className="absolute right-1.5 inline-flex h-5 w-5 items-center justify-center rounded text-slate-400 hover:bg-slate-200/70 hover:text-slate-700 cursor-pointer"
                  >
                    <X size={12} />
                  </button>
                )}
              </div>}

              {showingItemList && !rechecking && (
                isDateChangedDetail && searchedDetailItems.length > 0 ? (() => {
                  const delayItems = searchedDetailItems.filter((item) => item.shiftDirection === "later");
                  const earlierItems = searchedDetailItems.filter((item) => item.shiftDirection === "earlier");
                  // Filter the list, and select exactly what is shown so Apply never
                  // includes rows the planner cannot see.
                  const applyShiftFilter = (
                    next: "all" | "later" | "earlier",
                    items: readonly PlanUpdateItem[]
                  ) => {
                    setDateShiftFilter(next);
                    setRenderLimit(INITIAL_RENDER_LIMIT);
                    const searchedIds = new Set(searchedDetailItems.map((item) => item.id));
                    setSelectedIds((prev) => {
                      const kept = [...prev].filter((id) => !searchedIds.has(id));
                      return new Set([...kept, ...items.map((item) => item.id)]);
                    });
                  };
                  const isAll = dateShiftFilter === "all";
                  const isDelayOnly = dateShiftFilter === "later";
                  const isEarlierOnly = dateShiftFilter === "earlier";
                  return (
                    <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5 text-xs">
                      <div className="inline-flex items-center gap-2">
                        <div
                          role="group"
                          aria-label="Filter plan date updates"
                          className="inline-flex items-center rounded-md border border-slate-200 bg-slate-100/80 p-0.5 text-[11px] tabular-nums"
                        >
                          <button
                            type="button"
                            disabled={busy}
                            aria-pressed={isAll}
                            onClick={() => applyShiftFilter("all", searchedDetailItems)}
                            className={`inline-flex items-center gap-1 rounded px-2 py-0.5 font-semibold transition-colors cursor-pointer ${
                              isAll
                                ? "bg-white text-slate-900 shadow-2xs"
                                : "text-slate-500 hover:text-slate-800"
                            }`}
                          >
                            <span>All</span>
                            <span className={isAll ? "text-slate-500" : "text-slate-400"}>
                              {searchedDetailItems.length}
                            </span>
                          </button>
                          {earlierItems.length > 0 && (
                            <button
                              type="button"
                              disabled={busy}
                              aria-pressed={isEarlierOnly}
                              onClick={() => applyShiftFilter("earlier", earlierItems)}
                              className={`inline-flex items-center gap-1 rounded px-2 py-0.5 font-semibold transition-colors cursor-pointer ${
                                isEarlierOnly
                                  ? "bg-white text-rose-600 shadow-2xs"
                                  : "text-slate-500 hover:text-rose-600"
                              }`}
                            >
                              <span>Earlier</span>
                              <span className={isEarlierOnly ? "text-rose-500" : "text-slate-400"}>
                                {earlierItems.length}
                              </span>
                            </button>
                          )}
                          {delayItems.length > 0 && (
                            <button
                              type="button"
                              disabled={busy}
                              aria-pressed={isDelayOnly}
                              onClick={() => applyShiftFilter("later", delayItems)}
                              className={`inline-flex items-center gap-1 rounded px-2 py-0.5 font-semibold transition-colors cursor-pointer ${
                                isDelayOnly
                                  ? "bg-white text-amber-700 shadow-2xs"
                                  : "text-slate-500 hover:text-amber-700"
                              }`}
                            >
                              <span>Delay</span>
                              <span className={isDelayOnly ? "text-amber-600" : "text-slate-400"}>
                                {delayItems.length}
                              </span>
                            </button>
                          )}
                        </div>
                        {selectedScopedItems.length > 0 && (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => setSelectedIds(new Set())}
                            className="text-[11px] font-medium text-slate-400 hover:text-slate-700 transition-colors cursor-pointer"
                          >
                            Clear
                          </button>
                        )}
                      </div>

                      {!onlyFor && <div
                        role="tablist"
                        aria-label="Group plan date changes"
                        className="inline-flex items-center rounded-md border border-slate-200 bg-slate-100/80 p-0.5 text-[11px]"
                      >
                        <button
                          type="button"
                          role="tab"
                          aria-selected={dateGroupMode === "flat"}
                          onClick={() => setDateGroupMode("flat")}
                          className={`rounded px-2 py-0.5 font-semibold transition-colors cursor-pointer ${
                            dateGroupMode === "flat"
                              ? "bg-white text-slate-900 shadow-2xs"
                              : "text-slate-500 hover:text-slate-700"
                          }`}
                        >
                          All lots
                        </button>
                        <button
                          type="button"
                          role="tab"
                          aria-selected={dateGroupMode === "product"}
                          onClick={() => setDateGroupMode("product")}
                          className={`rounded px-2 py-0.5 font-semibold transition-colors cursor-pointer ${
                            dateGroupMode === "product"
                              ? "bg-white text-slate-900 shadow-2xs"
                              : "text-slate-500 hover:text-slate-700"
                          }`}
                        >
                          By Product
                        </button>
                      </div>}
                    </div>
                  );
                })() : (
                  <div className="flex items-center justify-between text-xs text-slate-500">
                    <label className="inline-flex items-center gap-2 font-medium text-slate-700 cursor-pointer">
                      <input
                        ref={selectAllRef}
                        type="checkbox"
                        disabled={busy || visibleDetailItems.length === 0}
                        checked={allVisibleSelected}
                        onChange={toggleAllVisible}
                        className="h-4 w-4 rounded accent-[#4f46e5] cursor-pointer"
                      />
                      <span>Select all ({visibleDetailItems.length})</span>
                    </label>
                    <div className="flex items-center gap-2.5">
                      <span>{selectedScopedItems.length} selected</span>
                      {selectedScopedItems.length > 0 && (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => setSelectedIds(new Set())}
                          className="font-medium text-slate-600 hover:text-slate-900 cursor-pointer"
                        >
                          Clear
                        </button>
                      )}
                    </div>
                  </div>
                )
              )}
            </div>

            {/* Scrollable Body */}
            <div className={`min-h-0 flex-1 overflow-y-auto divide-y divide-slate-100 ${onlyFor ? "thin-scrollbar" : "max-h-[520px]"}`}>
              {rechecking ? (
                <div className="px-6 py-14 text-center text-xs text-slate-500">Checking for updates…</div>
              ) : !showingItemList ? (
                allCategoryGroups.length === 0 ? (
                  <div className="px-6 py-14 text-center">
                    <div className="mx-auto mb-3 inline-flex h-10 w-10 items-center justify-center rounded-full bg-indigo-50 text-[#4f46e5]">
                      <Check size={18} />
                    </div>
                    <div className="text-sm font-semibold text-slate-900">
                      All caught up
                    </div>
                    <p className="mt-1 text-xs text-slate-500">
                      No pending updates for {onlyFor ?? (selectedGate === "ALL" ? "any gate" : selectedGate)}.
                    </p>
                  </div>
                ) : (
                  allCategoryGroups.map(({ meta, items }) => {
                    const IconComponent = meta.Icon;
                    const affectedGates = [...new Set(items.map((i) => i.gate))];
                    const gateText =
                      affectedGates.length <= 4
                        ? affectedGates.join(", ")
                        : `${affectedGates.slice(0, 4).join(", ")} +${affectedGates.length - 4}`;
                    const menuOpen = openRowMenu === meta.id;
                    const pastDateCount = items.filter((i) => i.pastDate).length;

                    return (
                      <div
                        key={meta.id}
                        onClick={() => {
                          if (!busy) handleOpenCategory(meta.id);
                        }}
                        className="group relative flex items-start gap-3.5 px-(--panel-x) py-4 hover:bg-slate-50/90 transition-colors cursor-pointer"
                      >
                        {/* Soft purple-tinted circular icon matching app theme */}
                        <div className="mt-0.5 inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-indigo-50 text-[#4f46e5]">
                          <IconComponent size={16} strokeWidth={1.9} />
                        </div>

                        {/* Content */}
                        <div className="min-w-0 flex-1 pr-7">
                          <div className="flex items-baseline gap-1.5">
                            <span className="text-[14px] font-semibold text-slate-900">
                              {meta.title}
                            </span>
                            <span className="text-[12.5px] text-slate-300">·</span>
                            <span className="text-[13px] font-bold tabular-nums text-[#4f46e5]">
                              {items.length.toLocaleString("en-US")}
                            </span>
                          </div>
                          <p className="mt-0.5 text-[12.5px] leading-snug text-slate-500">
                            {meta.desc}{" "}
                            <span className="text-slate-600">({gateText})</span>
                          </p>
                          {pastDateCount > 0 && (
                            <p className="mt-0.5 text-[12px] font-semibold text-rose-600">
                              {pastDateCount} {onlyFor || meta.id === "input_wip" ? "item" : "lot"}{pastDateCount === 1 ? "" : "s"} will {meta.id === "plan_date" ? "move to" : "be added on"} a past date
                            </p>
                          )}
                          <div className="mt-2.5 flex items-center gap-2">
                            <button
                              type="button"
                              disabled={busy}
                              onClick={(e) => {
                                e.stopPropagation();
                                handleOpenCategory(meta.id);
                              }}
                              className="h-7 rounded-md bg-[#4f46e5] px-3 text-xs font-medium text-white hover:bg-[#4338ca] transition-colors cursor-pointer"
                            >
                              View Detail
                            </button>
                            <button
                              type="button"
                              disabled={busy}
                              onClick={(e) => {
                                e.stopPropagation();
                                handleApplyCategory(items);
                              }}
                              className="h-7 rounded-md px-2.5 text-xs font-medium text-slate-600 hover:bg-indigo-50 hover:text-[#4f46e5] transition-colors cursor-pointer"
                            >
                              {meta.actionLabel} all
                            </button>
                          </div>
                        </div>

                        {/* Quick ··· menu (matches clean notification popover pattern) */}
                        <div
                          className="absolute right-4 top-3.5"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <button
                            type="button"
                            disabled={busy}
                            aria-label={`More actions for ${meta.title}`}
                            onClick={() => setOpenRowMenu(menuOpen ? null : meta.id)}
                            className={`inline-flex h-7 w-7 items-center justify-center rounded-lg text-slate-400 transition-colors cursor-pointer ${
                              menuOpen
                                ? "bg-slate-200/80 text-slate-800"
                                : "opacity-0 group-hover:opacity-100 focus:opacity-100 hover:bg-slate-200/70 hover:text-slate-700"
                            }`}
                          >
                            <MoreHorizontal size={15} />
                          </button>

                          {menuOpen && (
                            <div className="absolute right-0 top-full z-20 mt-1 w-44 rounded-xl border border-slate-200 bg-white py-1 shadow-lg">
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => handleOpenCategory(meta.id)}
                                className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs font-medium text-slate-700 hover:bg-slate-100 cursor-pointer"
                              >
                                <Search size={13} className="text-slate-400" />
                                <span>View Detail ({items.length})</span>
                              </button>
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => handleApplyCategory(items)}
                                className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs font-medium text-slate-900 hover:bg-slate-100 cursor-pointer"
                              >
                                <Check size={13} className="text-slate-500" />
                                <span>
                                  {meta.actionLabel} all ({items.length})
                                </span>
                              </button>
                            </div>
                          )}
                        </div>
                      </div>
                    );
                  })
                )
              ) : visibleDetailItems.length === 0 ? (
                <div className="px-6 py-10 text-center">
                  <div className="text-[13px] font-semibold text-slate-900">
                    No matching items
                  </div>
                  <p className="mt-0.5 text-xs text-slate-500">
                    Try clearing your search or switching gate scope.
                  </p>
                </div>
              ) : isNeedChangedDetail ? (
                <div>
                  {needChangedBands.map((band) => {
                    const selectedInBand = band.allItems.filter((item) => selectedIds.has(item.id)).length;
                    const allInBand = band.allItems.length > 0 && selectedInBand === band.allItems.length;
                    const someInBand = selectedInBand > 0 && selectedInBand < band.allItems.length;
                    const showGateCol = selectedGate === "ALL";
                    const hasRightCol = band.key !== "replaced" && band.key !== "removed";
                    // Literal class names so Tailwind can see them.
                    const gridCls = hasRightCol
                      ? showGateCol
                        ? "grid-cols-[18px_minmax(0,1fr)_52px_76px_92px]"
                        : "grid-cols-[18px_minmax(0,1fr)_76px_92px]"
                      : showGateCol
                        ? "grid-cols-[18px_minmax(0,1fr)_52px_76px]"
                        : "grid-cols-[18px_minmax(0,1fr)_76px]";
                    const planDateOf = (item: PlanUpdateItem): string | undefined => {
                      switch (band.key) {
                        case "date":
                          return item.currentPlanDate;
                        case "new":
                          return item.newPlanDate ?? item.arriveBy;
                        case "replaced":
                          return item.arriveBy;
                        default:
                          return item.currentPlanDate ?? item.arriveBy;
                      }
                    };
                    const renderRightCell = (item: PlanUpdateItem) => {
                      const delta = (item.newQty ?? 0) - (item.oldQty ?? 0);
                      if (band.key === "date") {
                        return (
                          <div className="text-right leading-tight">
                            <div className={`font-mono text-[12px] font-semibold ${item.pastDate ? "text-rose-600" : band.accentCls}`}>
                              {fmtPlanDate(item.newPlanDate ?? item.arriveBy)}
                            </div>
                            {item.pastDate && <div className="text-[10.5px] font-semibold text-rose-600">past date</div>}
                            {delta !== 0 && (
                              <div className="font-mono text-[10.5px] text-slate-400">
                                {fmtDeltaPcs(delta)}
                              </div>
                            )}
                          </div>
                        );
                      }
                      if (band.key === "qty") {
                        return (
                          <div className="text-right leading-tight">
                            <div className={`font-mono text-[12px] font-semibold ${delta < 0 ? "text-rose-600" : "text-emerald-700"}`}>
                              {fmtDeltaPcs(delta)}
                            </div>
                            <div className="font-mono text-[10.5px] text-slate-400">
                              {fmtWholePcs(item.oldQty)} → {fmtWholePcs(item.newQty)}
                            </div>
                          </div>
                        );
                      }
                      return (
                        <span className="text-right font-mono text-[12px] font-semibold text-[#4f46e5]">
                          +{fmtWholePcs(item.newQty)} pcs
                        </span>
                      );
                    };
                    const renderRemovedReason = (item: PlanUpdateItem) => {
                      const k = `${item.gate}|${item.prdName.trim()}|${item.dueDate}`;
                      const hasLoaded = k in removedNeedDetailsByKey;
                      const d = removedNeedDetailsByKey[k];
                      if (!hasLoaded && loadingRemovedNeedDetails) {
                        return <span className="text-[11px] text-slate-400">Checking reason...</span>;
                      }
                      if (!d) {
                        return <span className="text-[11px] text-slate-400">Reason not available</span>;
                      }
                      const info = formatRemovedNeedReason(d);
                      const label = <span className="font-normal text-slate-500">Reason:</span>;
                      if (d.reasonCode === "due_moved" && d.movedToDates.length > 0) {
                        // Where the due was, then one row per SO / PO with all of its destination
                        // due dates (and qty) on the right (pulled-in dates are red).
                        const groupedRows = groupRemovedNeedMoves(d.moves, d.movedToDates);
                        return (
                          <div className="text-[11.5px] leading-snug">
                            <div className={`font-semibold ${info.cls}`}>
                              {label} Due moved{" "}
                              <span className="font-normal text-slate-500">from</span>{" "}
                              <span className="font-mono font-medium text-slate-600">{fmtPlanDate(item.dueDate)}</span>
                            </div>
                            <div className="mt-1 grid w-fit grid-cols-[auto_auto_minmax(0,1fr)] items-baseline gap-x-2 gap-y-0.5 border-l-2 border-slate-200 pl-2">
                              {groupedRows.map((row, idx) => (
                                <React.Fragment key={`${row.soNo}-${row.poNo}-${idx}`}>
                                  <span className="font-mono whitespace-nowrap text-slate-700">
                                    {row.soNo ? (
                                      <>
                                        SO {row.soNo}
                                        {row.poNo && <span className="text-slate-500"> · PO {row.poNo}</span>}
                                      </>
                                    ) : (
                                      "To"
                                    )}
                                  </span>
                                  <span className="text-slate-400" aria-hidden>→</span>
                                  <span className="font-mono">
                                    {row.targets.map((target, tIdx) => (
                                      <React.Fragment key={`${target.dueDate}-${tIdx}`}>
                                        {tIdx > 0 && <span className="text-slate-400">, </span>}
                                        <span className="whitespace-nowrap">
                                          <span
                                            className={`font-bold ${
                                              isDuePulledIn(item.dueDate, target.dueDate)
                                                ? PULLED_IN_DUE_CLASS
                                                : "text-blue-700"
                                            }`}
                                          >
                                            {fmtPlanDate(target.dueDate)}
                                          </span>
                                          {target.poBal !== undefined && (
                                            <span className="font-normal text-slate-500">
                                              {" "}({fmtWholePcs(target.poBal)})
                                            </span>
                                          )}
                                        </span>
                                      </React.Fragment>
                                    ))}
                                  </span>
                                </React.Fragment>
                              ))}
                            </div>
                          </div>
                        );
                      }
                      return (
                        <span className={`inline-flex items-center gap-1 text-[11.5px] font-semibold ${info.cls}`}>
                          {label}
                          {info.label}
                        </span>
                      );
                    };

                    return (
                      <div key={band.key}>
                        {/* Band Header + column header stay pinned together while scrolling */}
                        <div className="sticky top-0 z-10 bg-white">
                          <div className={`flex items-center justify-between border-y border-slate-200 bg-white px-(--panel-x) py-2 text-[12px] font-bold ${band.barCls}`}>
                            <label className="inline-flex items-center gap-2 cursor-pointer">
                              <input
                                type="checkbox"
                                disabled={busy}
                                checked={allInBand}
                                ref={(el) => {
                                  if (el) el.indeterminate = someInBand;
                                }}
                                onChange={() => toggleGroupItems(band.allItems, !allInBand)}
                                className="h-3.5 w-3.5 rounded accent-[#4f46e5] cursor-pointer"
                              />
                              <span>
                                {band.label} · {band.allItems.length}
                              </span>
                            </label>
                            <span className="text-[10.5px] font-medium text-slate-500">
                              {selectedInBand}/{band.allItems.length} selected
                            </span>
                          </div>
                          <div
                            className={`grid ${gridCls} items-center gap-x-2 border-b border-slate-100 bg-slate-50 px-(--panel-x) py-1 text-[10px] font-semibold uppercase tracking-wide text-slate-500`}
                          >
                            <span />
                            <span>Product / Plan</span>
                            {showGateCol && <span>Gate</span>}
                            <span>Due</span>
                            {hasRightCol && <span className="text-right">{band.colRightLabel}</span>}
                          </div>
                        </div>

                        <div className="divide-y divide-slate-100">
                          {band.shownItems.map((item) => {
                            const checked = selectedIds.has(item.id);
                            const lotNos = item.lotNos && item.lotNos.length > 0 ? item.lotNos : [item.lotNo];
                            const isLotsExpanded = expandedLotLists.has(item.id);
                            const visibleLots = isLotsExpanded ? lotNos : lotNos.slice(0, 4);
                            const hiddenLots = Math.max(0, lotNos.length - 4);
                            return (
                              <div
                                key={item.id}
                                onClick={() => {
                                  if (!busy) toggleItem(item.id);
                                }}
                                className={`grid ${gridCls} items-center gap-x-2 gap-y-1 px-(--panel-x) py-2.5 transition-colors cursor-pointer ${
                                  checked
                                    ? "bg-slate-50/90 hover:bg-slate-100/70"
                                    : "bg-white hover:bg-slate-50/70"
                                }`}
                              >
                                <input
                                  type="checkbox"
                                  disabled={busy}
                                  checked={checked}
                                  onChange={() => toggleItem(item.id)}
                                  onClick={(e) => e.stopPropagation()}
                                  aria-label={`Select ${item.prdName} Due ${item.dueDate} on ${item.gate}`}
                                  className="h-3.5 w-3.5 rounded accent-[#4f46e5] cursor-pointer"
                                />
                                <div className="flex min-w-0 items-baseline gap-1.5">
                                  {band.key === "removed" && onJumpToBoardLot ? (
                                    <button
                                      type="button"
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        onJumpToBoardLot(item);
                                      }}
                                      title="View this Input WIP card on Gate Arrival Board"
                                      className="group/link inline-flex min-w-0 items-center gap-0.5 text-[12.5px] font-semibold text-[#4f46e5] hover:text-[#3730a3] hover:underline cursor-pointer"
                                    >
                                      <span className="truncate">{item.prdName || "—"}</span>
                                      <ArrowUpRight
                                        size={11}
                                        className="shrink-0 opacity-75 transition-transform group-hover/link:translate-x-0.5 group-hover/link:-translate-y-0.5"
                                      />
                                    </button>
                                  ) : (
                                    <div className="min-w-0 truncate text-[12.5px] font-semibold text-slate-900" title={item.prdName}>
                                      {item.prdName || "—"}
                                    </div>
                                  )}
                                  {item.pastDate && band.key !== "date" ? (
                                    <span className="shrink-0 whitespace-nowrap text-[11.5px] font-semibold text-rose-600">
                                      · Plan <span className="font-mono">{fmtPlanDate(planDateOf(item))}</span> · past date
                                    </span>
                                  ) : (
                                    <span className="shrink-0 whitespace-nowrap text-[11.5px] text-slate-500">
                                      · {band.key === "date" ? "Current plan" : "Plan"}{" "}
                                      <span className="font-mono font-medium text-slate-700">{fmtPlanDate(planDateOf(item))}</span>
                                    </span>
                                  )}
                                </div>
                                {showGateCol && (
                                  <span className={`text-[11px] font-semibold ${gateTextClass(item.gate)}`}>
                                    {item.gate}
                                  </span>
                                )}
                                <span
                                  className="font-mono text-[12.5px] font-bold text-slate-900"
                                >
                                  {fmtPlanDate(item.dueDate)}
                                </span>
                                {hasRightCol && renderRightCell(item)}

                                {band.key === "removed" && (
                                  <div className="col-[2/-1] flex min-w-0 items-start gap-1 leading-snug">
                                    {renderRemovedReason(item)}
                                  </div>
                                )}
                                {band.key === "replaced" && (
                                  <div className="col-[2/-1] flex min-w-0 items-start gap-1 leading-snug">
                                    <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 font-mono text-[12px] font-medium text-[#4338ca]">
                                      <span>{visibleLots.join(", ")}</span>
                                      {hiddenLots > 0 && (
                                        <button
                                          type="button"
                                          onClick={(e) => {
                                            e.stopPropagation();
                                            toggleLotListExpanded(item.id);
                                          }}
                                          className="font-sans text-[10.5px] font-semibold text-[#4f46e5] hover:text-[#3730a3] hover:underline cursor-pointer"
                                        >
                                          {isLotsExpanded
                                            ? "Show less"
                                            : `+${hiddenLots} more ${hiddenLots === 1 ? "lot" : "lots"}`}
                                        </button>
                                      )}
                                    </div>
                                  </div>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    );
                  })}

                  {hiddenCount > 0 && (
                    <div className="border-t border-slate-100 px-6 py-3 text-center">
                      <button
                        type="button"
                        onClick={() => setRenderLimit((prev) => prev + 150)}
                        className="text-xs font-medium text-slate-600 hover:text-[#4f46e5] cursor-pointer"
                      >
                        Show more ({hiddenCount} remaining)
                      </button>
                    </div>
                  )}
                </div>
              ) : isDateChangedDetail && dateGroupMode === "product" ? (
                <div>
                  {dateChangedBands.map((band) => {
                    const selectedInBand = band.allItems.filter((item) => selectedIds.has(item.id)).length;
                    const allInBand = band.allItems.length > 0 && selectedInBand === band.allItems.length;
                    const someInBand = selectedInBand > 0 && selectedInBand < band.allItems.length;
                    const showGateCol = selectedGate === "ALL";
                    const autoExpandSearch = search.trim().length > 0 && totalDateProductGroups <= 5;
                    return (
                      <div key={band.key}>
                        {/* Band Header (Late first, then Earlier) */}
                        <div className={`sticky top-0 z-10 flex items-center justify-between border-y border-slate-200 bg-white px-(--panel-x) py-2 text-[12px] font-bold ${band.barCls}`}>
                          <label className="inline-flex items-center gap-2 cursor-pointer">
                            <input
                              type="checkbox"
                              disabled={busy}
                              checked={allInBand}
                              ref={(el) => {
                                if (el) el.indeterminate = someInBand;
                              }}
                              onChange={() => toggleGroupItems(band.allItems, !allInBand)}
                              className="h-3.5 w-3.5 rounded accent-[#4f46e5] cursor-pointer"
                            />
                            <span>
                              {band.label} · {band.productGroups.length}{" "}
                              {band.productGroups.length === 1 ? "product" : "products"}
                              <span className="font-normal opacity-75">
                                {" "}({band.allItems.length})
                              </span>
                            </span>
                          </label>
                          <span className="text-[10.5px] font-medium opacity-75">
                            {selectedInBand}/{band.allItems.length} selected
                          </span>
                        </div>

                        <div className="divide-y divide-slate-100">
                          {band.productGroups.map((group) => {
                            const selectedInGroup = group.items.filter((item) =>
                              selectedIds.has(item.id)
                            ).length;
                            const allInGroup =
                              group.items.length > 0 && selectedInGroup === group.items.length;
                            const someInGroup =
                              selectedInGroup > 0 && selectedInGroup < group.items.length;
                            const isExpanded = autoExpandSearch || expandedProducts.has(group.key);
                            const gateSummary =
                              group.gates.length <= 4
                                ? group.gates.join(", ")
                                : `${group.gates.slice(0, 4).join(", ")} +${group.gates.length - 4}`;
                            const countText =
                              group.distinctLotCount < group.items.length
                                ? `${group.distinctLotCount} ${group.distinctLotCount === 1 ? "lot" : "lots"} (${group.items.length})`
                                : `${group.items.length} ${group.items.length === 1 ? "lot" : "lots"}`;

                            return (
                              <div key={group.key}>
                                {/* Product Accordion Summary Row */}
                                <div
                                  onClick={() => toggleProductExpanded(group.key)}
                                  className={`flex items-center justify-between gap-2.5 px-(--panel-x) py-2.5 transition-colors cursor-pointer ${
                                    isExpanded
                                      ? "bg-slate-50/90 hover:bg-slate-100/70"
                                      : allInGroup
                                        ? "bg-slate-50/50 hover:bg-slate-100/60"
                                        : "bg-white hover:bg-slate-50/80"
                                  }`}
                                >
                                  <div className="flex items-center gap-2 min-w-0 flex-1">
                                    <input
                                      type="checkbox"
                                      disabled={busy}
                                      checked={allInGroup}
                                      ref={(el) => {
                                        if (el) el.indeterminate = someInGroup;
                                      }}
                                      onChange={() => toggleGroupItems(group.items, !allInGroup)}
                                      onClick={(e) => e.stopPropagation()}
                                      aria-label={`Select all ${group.prdName} (${group.items.length})`}
                                      className="h-3.5 w-3.5 shrink-0 rounded accent-[#4f46e5] cursor-pointer"
                                    />
                                    <ChevronRight
                                      size={14}
                                      className={`shrink-0 text-slate-400 transition-transform duration-150 ${
                                        isExpanded ? "rotate-90 text-slate-600" : ""
                                      }`}
                                    />
                                    <div className="min-w-0 flex-1">
                                      <div className="truncate text-[12.5px] font-semibold text-slate-900">
                                        {group.prdName}
                                      </div>
                                      <div className="truncate text-[11px] text-slate-500">
                                        <span>{countText}</span>
                                        {showGateCol && gateSummary && (
                                          <span> · {gateSummary}</span>
                                        )}
                                        {someInGroup && (
                                          <span className="text-[#4f46e5] font-medium">
                                            {" "}· {selectedInGroup}/{group.items.length} selected
                                          </span>
                                        )}
                                      </div>
                                    </div>
                                  </div>
                                </div>

                                {/* Expanded Lots Inside This Product */}
                                {isExpanded && (
                                  <div className="border-t border-slate-100 bg-slate-50/50">
                                    <div
                                      className={`grid ${
                                        showGateCol
                                          ? "grid-cols-[18px_minmax(0,1fr)_60px_76px_100px_72px]"
                                          : "grid-cols-[18px_minmax(0,1fr)_76px_100px_72px]"
                                      } items-center gap-x-2 border-b border-slate-100 pl-12 pr-(--panel-x) py-1 text-[10px] font-semibold uppercase tracking-wide text-slate-500`}
                                    >
                                      <span />
                                      <span>Lot</span>
                                      {showGateCol && <span>Gate</span>}
                                      <span>Due</span>
                                      <span>Current plan</span>
                              <span>New plan</span>
                                    </div>
                                    <div className="divide-y divide-slate-100/80">
                                      {group.items.map((item) => {
                                        const checked = selectedIds.has(item.id);
                                        return (
                                          <div
                                            key={item.id}
                                            onClick={() => {
                                              if (!busy) toggleItem(item.id);
                                            }}
                                            className={`grid ${
                                              showGateCol
                                                ? "grid-cols-[18px_minmax(0,1fr)_60px_76px_100px_72px]"
                                                : "grid-cols-[18px_minmax(0,1fr)_76px_100px_72px]"
                                            } items-center gap-x-2 pl-12 pr-(--panel-x) py-1.5 transition-colors cursor-pointer ${
                                              checked
                                                ? "bg-indigo-50/35 hover:bg-indigo-50/60"
                                                : "bg-slate-50/30 hover:bg-slate-100/60"
                                            }`}
                                          >
                                            <input
                                              type="checkbox"
                                              disabled={busy}
                                              checked={checked}
                                              onChange={() => toggleItem(item.id)}
                                              onClick={(e) => e.stopPropagation()}
                                              aria-label={`Select ${item.prdName} ${item.lotNo} on ${item.gate}`}
                                              className="h-3.5 w-3.5 rounded accent-[#4f46e5] cursor-pointer"
                                            />
                                            <div className="min-w-0 truncate font-mono text-[11.5px] font-medium text-[#4338ca]">
                                              {item.lotNo}
                                            </div>
                                            {showGateCol && (
                                              <span className={`whitespace-nowrap text-[11px] font-semibold ${gateTextClass(item.gate)}`}>
                                                {item.gate}
                                              </span>
                                            )}
                                            <span className="font-mono text-[12px] font-bold text-slate-900">
                                              {fmtPlanDate(item.dueDate)}
                                            </span>
                                            <span className="font-mono text-[11.5px] text-slate-500">
                                              {fmtPlanDate(item.currentPlanDate)}
                                            </span>
                                            <div className="leading-tight">
                                              <div className={`font-mono text-[11.5px] font-bold ${item.pastDate ? "text-rose-600" : band.newDateCls}`}>
                                                {fmtPlanDate(item.newPlanDate ?? item.arriveBy)}
                                              </div>
                                              {item.pastDate && <div className="text-[10.5px] font-semibold text-rose-600">past date</div>}
                                            </div>
                                          </div>
                                        );
                                      })}
                                    </div>
                                  </div>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    );
                  })}
                </div>
              ) : isDateChangedDetail ? (
                <div>
                  {(() => {
                    const showGateCol = selectedGate === "ALL";
                    // Literal class names so Tailwind can see them.
                    const gridCls = showGateCol
                      ? "grid-cols-[18px_minmax(0,1fr)_60px_76px_100px_72px]"
                      : "grid-cols-[18px_minmax(0,1fr)_76px_100px_72px]";
                    return dateChangedBands.map((band) => {
                      const selectedInBand = band.allItems.filter((item) => selectedIds.has(item.id)).length;
                      const allInBand = band.allItems.length > 0 && selectedInBand === band.allItems.length;
                      const someInBand = selectedInBand > 0 && selectedInBand < band.allItems.length;
                      return (
                        <div key={band.key}>
                          {/* Band header + column header stay pinned together while scrolling */}
                          <div className="sticky top-0 z-10 bg-white">
                            <div className={`flex items-center justify-between border-y border-slate-200 bg-white px-(--panel-x) py-2 text-[12px] font-bold ${band.barCls}`}>
                              <label className="inline-flex items-center gap-2 cursor-pointer">
                                <input
                                  type="checkbox"
                                  disabled={busy}
                                  checked={allInBand}
                                  ref={(el) => {
                                    if (el) el.indeterminate = someInBand;
                                  }}
                                  onChange={() => toggleGroupItems(band.allItems, !allInBand)}
                                  className="h-3.5 w-3.5 rounded accent-[#4f46e5] cursor-pointer"
                                />
                                <span>
                                  {band.label} · {band.allItems.length}
                                </span>
                              </label>
                              <span className="text-[10.5px] font-medium text-slate-500">
                                {selectedInBand}/{band.allItems.length} selected
                              </span>
                            </div>
                            <div
                              className={`grid ${gridCls} items-center gap-x-2 border-b border-slate-100 bg-slate-50 px-(--panel-x) py-1 text-[10px] font-semibold uppercase tracking-wide text-slate-500`}
                            >
                              <span />
                              <span>Product / Lot</span>
                              {showGateCol && <span>Gate</span>}
                              <span>Due</span>
                              <span>Current plan</span>
                              <span>New plan</span>
                            </div>
                          </div>

                          <div className="divide-y divide-slate-100">
                            {band.shownItems.map((item) => {
                              const checked = selectedIds.has(item.id);
                              return (
                                <div
                                  key={item.id}
                                  onClick={() => {
                                    if (!busy) toggleItem(item.id);
                                  }}
                                  className={`grid ${gridCls} items-center gap-x-2 px-(--panel-x) py-2 transition-colors cursor-pointer ${
                                    checked
                                      ? "bg-slate-50/90 hover:bg-slate-100/70"
                                      : "bg-white hover:bg-slate-50/70"
                                  }`}
                                >
                                  <input
                                    type="checkbox"
                                    disabled={busy}
                                    checked={checked}
                                    onChange={() => toggleItem(item.id)}
                                    onClick={(e) => e.stopPropagation()}
                                    aria-label={`Select ${item.prdName} ${item.lotNo} on ${item.gate}`}
                                    className="h-3.5 w-3.5 rounded accent-[#4f46e5] cursor-pointer"
                                  />
                                  <div className="min-w-0 leading-tight">
                                    <div className="truncate text-[12.5px] font-semibold text-slate-900" title={item.prdName}>
                                      {item.prdName || "—"}
                                    </div>
                                    <div className="mt-0.5 truncate font-mono text-[11.5px] font-medium text-[#4338ca]">
                                      {item.lotNo}
                                    </div>
                                  </div>
                                  {showGateCol && (
                                    <span className={`whitespace-nowrap text-[11px] font-semibold ${gateTextClass(item.gate)}`}>
                                      {item.gate}
                                    </span>
                                  )}
                                  <span className="font-mono text-[12.5px] font-bold text-slate-900">
                                    {fmtPlanDate(item.dueDate)}
                                  </span>
                                  <span className="font-mono text-[12px] text-slate-500">
                                    {fmtPlanDate(item.currentPlanDate)}
                                  </span>
                                  <div className="leading-tight">
                                    <div className={`font-mono text-[12px] font-bold ${item.pastDate ? "text-rose-600" : band.newDateCls}`}>
                                      {fmtPlanDate(item.newPlanDate ?? item.arriveBy)}
                                    </div>
                                    {item.pastDate && <div className="text-[10.5px] font-semibold text-rose-600">past date</div>}
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        </div>
                      );
                    });
                  })()}

                  {hiddenCount > 0 && (
                    <div className="border-t border-slate-100 px-6 py-3 text-center">
                      <button
                        type="button"
                        onClick={() => setRenderLimit((prev) => prev + 150)}
                        className="text-xs font-medium text-slate-600 hover:text-[#4f46e5] cursor-pointer"
                      >
                        Show more ({hiddenCount} remaining)
                      </button>
                    </div>
                  )}
                </div>
              ) : isNewLotsDetail ? (
                <div>
                  {(() => {
                    const showGateCol = selectedGate === "ALL";
                    // Literal class names so Tailwind can see them.
                    const gridCls = showGateCol
                      ? "grid-cols-[18px_minmax(0,1fr)_88px_52px_76px]"
                      : "grid-cols-[18px_minmax(0,1fr)_88px_76px]";
                    return (
                      <>
                        <div
                          className={`sticky top-0 z-10 grid ${gridCls} items-center gap-x-2 border-b border-slate-200 bg-slate-50 px-(--panel-x) py-1.5 text-[10px] font-semibold uppercase tracking-wide text-slate-500`}
                        >
                          <span />
                          <span>Product / Plan</span>
                          <span>Lot</span>
                          {showGateCol && <span>Gate</span>}
                          <span className="text-right">Due</span>
                        </div>
                        <div className="divide-y divide-slate-100">
                          {renderedItems.map((item) => {
                            const checked = selectedIds.has(item.id);
                            return (
                              <div
                                key={item.id}
                                onClick={() => {
                                  if (!busy) toggleItem(item.id);
                                }}
                                className={`grid ${gridCls} items-center gap-x-2 px-(--panel-x) py-2 transition-colors cursor-pointer ${
                                  checked
                                    ? "bg-slate-50/90 hover:bg-slate-100/70"
                                    : "bg-white hover:bg-slate-50/70"
                                }`}
                              >
                                <input
                                  type="checkbox"
                                  disabled={busy}
                                  checked={checked}
                                  onChange={() => toggleItem(item.id)}
                                  onClick={(e) => e.stopPropagation()}
                                  aria-label={`Select ${item.prdName} ${item.lotNo} on ${item.gate}`}
                                  className="h-3.5 w-3.5 rounded accent-[#4f46e5] cursor-pointer"
                                />
                                <div className="min-w-0 leading-tight">
                                  <div className="truncate text-[12.5px] font-semibold text-slate-900" title={item.prdName}>
                                    {item.prdName || "—"}
                                  </div>
                                  <div className={`mt-0.5 text-[11.5px] ${item.pastDate ? "font-semibold text-rose-600" : "text-slate-500"}`}>
                                    Plan{" "}
                                    <span className={`font-mono ${item.pastDate ? "" : "font-medium text-slate-700"}`}>{fmtPlanDate(item.arriveBy)}</span>
                                    {item.pastDate && " · past date"}
                                  </div>
                                </div>
                                <span className="truncate font-mono text-[12.5px] font-medium text-[#4338ca]" title={item.lotNo}>
                                  {item.lotNo}
                                </span>
                                {showGateCol && (
                                  <span className={`text-[11px] font-semibold ${gateTextClass(item.gate)}`}>
                                    {item.gate}
                                  </span>
                                )}
                                <span
                                  className="text-right font-mono text-[12.5px] font-bold text-slate-900"
                                >
                                  {fmtPlanDate(item.dueDate)}
                                </span>
                              </div>
                            );
                          })}
                        </div>
                      </>
                    );
                  })()}
                  {hiddenCount > 0 && (
                    <div className="border-t border-slate-100 px-6 py-3 text-center">
                      <button
                        type="button"
                        onClick={() => setRenderLimit((prev) => prev + 150)}
                        className="text-xs font-medium text-slate-600 hover:text-[#4f46e5] cursor-pointer"
                      >
                        Show more ({hiddenCount} remaining)
                      </button>
                    </div>
                  )}
                </div>
              ) : isSoDueDetail ? (
                <div>
                  {(() => {
                    const showGateCol = selectedGate === "ALL";
                    // Literal class names so Tailwind can see them.
                    const gridCls = showGateCol
                      ? "grid-cols-[18px_minmax(0,1fr)_60px_76px_100px_72px]"
                      : "grid-cols-[18px_minmax(0,1fr)_76px_100px_72px]";
                    const pulledIn = (item: PlanUpdateItem) => isDuePulledIn(item.oldDueDate, item.dueDate);
                    const bands = [
                      {
                        key: "earlier",
                        label: "Earlier",
                        allItems: visibleDetailItems.filter(pulledIn),
                        shownItems: renderedItems.filter(pulledIn),
                        barCls: "shadow-[inset_4px_0_0_#e11d48] text-rose-700",
                        newDueCls: PULLED_IN_DUE_CLASS,
                      },
                      {
                        key: "later",
                        label: "Later",
                        allItems: visibleDetailItems.filter((item) => !pulledIn(item)),
                        shownItems: renderedItems.filter((item) => !pulledIn(item)),
                        barCls: "shadow-[inset_4px_0_0_#2563eb] text-blue-700",
                        newDueCls: "text-[#2563eb]",
                      },
                    ].filter((band) => band.shownItems.length > 0);
                    return bands.map((band) => {
                      const selectedInBand = band.allItems.filter((item) => selectedIds.has(item.id)).length;
                      const allInBand = band.allItems.length > 0 && selectedInBand === band.allItems.length;
                      const someInBand = selectedInBand > 0 && selectedInBand < band.allItems.length;
                      return (
                        <div key={band.key}>
                          {/* Band header + column header stay pinned together while scrolling */}
                          <div className="sticky top-0 z-10 bg-white">
                            <div className={`flex items-center justify-between border-y border-slate-200 bg-white px-(--panel-x) py-2 text-[12px] font-bold ${band.barCls}`}>
                              <label className="inline-flex items-center gap-2 cursor-pointer">
                                <input
                                  type="checkbox"
                                  disabled={busy}
                                  checked={allInBand}
                                  ref={(el) => {
                                    if (el) el.indeterminate = someInBand;
                                  }}
                                  onChange={() => toggleGroupItems(band.allItems, !allInBand)}
                                  className="h-3.5 w-3.5 rounded accent-[#4f46e5] cursor-pointer"
                                />
                                <span>
                                  {band.label} · {band.allItems.length}
                                </span>
                              </label>
                              <span className="text-[10.5px] font-medium text-slate-500">
                                {selectedInBand}/{band.allItems.length} selected
                              </span>
                            </div>
                            <div
                              className={`grid ${gridCls} items-center gap-x-2 border-b border-slate-100 bg-slate-50 px-(--panel-x) py-1 text-[10px] font-semibold uppercase tracking-wide text-slate-500`}
                            >
                              <span />
                              <span>Product / Lot</span>
                              {showGateCol && <span>Gate</span>}
                              <span>Plan</span>
                              <span>Current due</span>
                              <span>New due</span>
                            </div>
                          </div>

                          <div className="divide-y divide-slate-100">
                            {band.shownItems.map((item) => {
                              const checked = selectedIds.has(item.id);
                              return (
                                <div
                                  key={item.id}
                                  onClick={() => {
                                    if (!busy) toggleItem(item.id);
                                  }}
                                  className={`grid ${gridCls} items-center gap-x-2 px-(--panel-x) py-2 transition-colors cursor-pointer ${
                                    checked
                                      ? "bg-slate-50/90 hover:bg-slate-100/70"
                                      : "bg-white hover:bg-slate-50/70"
                                  }`}
                                >
                                  <input
                                    type="checkbox"
                                    disabled={busy}
                                    checked={checked}
                                    onChange={() => toggleItem(item.id)}
                                    onClick={(e) => e.stopPropagation()}
                                    aria-label={`Select ${item.prdName} ${item.lotNo} on ${item.gate}`}
                                    className="h-3.5 w-3.5 rounded accent-[#4f46e5] cursor-pointer"
                                  />
                                  <div className="min-w-0 leading-tight">
                                    <div className="truncate text-[12.5px] font-semibold text-slate-900" title={item.prdName}>
                                      {item.prdName || "—"}
                                    </div>
                                    <div className="mt-0.5 truncate font-mono text-[11.5px] font-medium text-[#4338ca]">
                                      {item.lotNo}
                                    </div>
                                  </div>
                                  {showGateCol && (
                                    <span className={`whitespace-nowrap text-[11px] font-semibold ${gateTextClass(item.gate)}`}>
                                      {item.gate}
                                    </span>
                                  )}
                                  <span className="font-mono text-[12px] text-slate-500">
                                    {fmtPlanDate(item.arriveBy)}
                                  </span>
                                  <span className="font-mono text-[12px] text-slate-500">
                                    {fmtPlanDate(item.oldDueDate)}
                                  </span>
                                  <span className={`font-mono text-[12.5px] font-bold ${band.newDueCls}`}>
                                    {fmtPlanDate(item.dueDate)}
                                  </span>
                                </div>
                              );
                            })}
                          </div>
                        </div>
                      );
                    });
                  })()}

                  {hiddenCount > 0 && (
                    <div className="border-t border-slate-100 px-6 py-3 text-center">
                      <button
                        type="button"
                        onClick={() => setRenderLimit((prev) => prev + 150)}
                        className="text-xs font-medium text-slate-600 hover:text-[#4f46e5] cursor-pointer"
                      >
                        Show more ({hiddenCount} remaining)
                      </button>
                    </div>
                  )}
                </div>
              ) : (
                <>
                  {(() => {
                    const renderGenericItem = (item: PlanUpdateItem) => {
                    const checked = selectedIds.has(item.id);
                    return (
                      <div
                        key={item.id}
                        onClick={() => {
                          if (!busy) toggleItem(item.id);
                        }}
                        className={`flex items-start gap-3 px-(--panel-x) py-3 transition-colors cursor-pointer ${
                          checked
                            ? "bg-slate-50/90 hover:bg-slate-100/70"
                            : "bg-white hover:bg-slate-50/70"
                        }`}
                      >
                        <input
                          type="checkbox"
                          disabled={busy}
                          checked={checked}
                          onChange={() => toggleItem(item.id)}
                          onClick={(e) => e.stopPropagation()}
                          aria-label={`Select ${item.prdName} ${item.lotNo} on ${item.gate}`}
                          className="mt-1 h-4 w-4 shrink-0 rounded accent-[#4f46e5] cursor-pointer"
                        />
                        <div className="min-w-0 flex-1">
                          {(() => {
                            const multiLotNos =
                              item.category === "need_to_lot" && item.lotNos && item.lotNos.length > 1
                                ? item.lotNos
                                : null;
                            const isLotListExpanded = Boolean(multiLotNos && expandedLotLists.has(item.id));
                            const visibleLotNos = multiLotNos
                              ? isLotListExpanded
                                ? multiLotNos
                                : multiLotNos.slice(0, 4)
                              : null;
                            const hiddenLotCount = multiLotNos ? Math.max(0, multiLotNos.length - 4) : 0;
                            return (
                              <>
                                <div className="flex items-center justify-between gap-2">
                                  <div className="flex items-center gap-2 min-w-0">
                                    <span className="truncate text-[13px] font-semibold text-slate-900">
                                      {item.prdName || "—"}
                                    </span>
                                    {!multiLotNos && (
                                      item.category === "removed_wip" && onJumpToBoardLot ? (
                                        <button
                                          type="button"
                                          onClick={(e) => {
                                            e.stopPropagation();
                                            onJumpToBoardLot(item);
                                          }}
                                          title="View this lot on Gate Arrival Board"
                                          className="group/link inline-flex shrink-0 items-center gap-0.5 font-mono text-xs font-medium text-[#4f46e5] hover:text-[#3730a3] hover:underline cursor-pointer"
                                        >
                                          <span>{item.lotNo}</span>
                                          <ArrowUpRight
                                            size={11}
                                            className="shrink-0 opacity-75 transition-transform group-hover/link:translate-x-0.5 group-hover/link:-translate-y-0.5"
                                          />
                                        </button>
                                      ) : (
                                        <span className="shrink-0 font-mono text-xs text-slate-500">
                                          {item.lotNo}
                                        </span>
                                      )
                                    )}
                                  </div>
                                  {isRemovedLotsDetail ? (
                                    selectedGate === "ALL" && (
                                      <span className={`shrink-0 text-[11px] font-semibold ${gateTextClass(item.gate)}`}>
                                        {item.gate}
                                      </span>
                                    )
                                  ) : (
                                    <span
                                      className={`shrink-0 text-[11.5px] font-semibold ${BADGE_TEXT_CLASS[item.badgeTone]}`}
                                    >
                                      {item.badge}
                                    </span>
                                  )}
                                </div>
                                {multiLotNos && visibleLotNos && (
                                  <div className="mt-0.5 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 font-mono text-[11.5px] text-slate-600 leading-snug">
                                    <span>{visibleLotNos.join(", ")}</span>
                                    {hiddenLotCount > 0 && (
                                      <button
                                        type="button"
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          toggleLotListExpanded(item.id);
                                        }}
                                        className="font-sans text-[11px] font-semibold text-[#4f46e5] hover:text-[#3730a3] hover:underline cursor-pointer"
                                      >
                                        {isLotListExpanded
                                          ? "Show less"
                                          : `+${hiddenLotCount} more ${hiddenLotCount === 1 ? "lot" : "lots"}`}
                                      </button>
                                    )}
                                  </div>
                                )}
                              </>
                            );
                          })()}
                          <div className="mt-0.5 flex items-center justify-between gap-2 text-[11px]">
                            <div className={item.category === "removed_wip" ? "min-w-0 text-[11.5px]" : "truncate text-slate-500"}>
                              {item.category === "removed_wip" ? (
                                renderRemovedWipSummary(item)
                              ) : item.category === "due_changed" ? (() => {
                                const parsed = !item.oldDueDate
                                  ? item.newText.match(/^Due (?:updated|changed) from (.+?) to (.+)$/)
                                  : null;
                                const fromLabel = item.oldDueDate
                                  ? fmtPlanDate(item.oldDueDate)
                                  : parsed?.[1];
                                const toLabel = item.oldDueDate && item.dueDate
                                  ? fmtPlanDate(item.dueDate)
                                  : parsed?.[2];
                                if (fromLabel && toLabel) {
                                  const pulledIn = item.oldDueDate && item.dueDate
                                    ? isDuePulledIn(item.oldDueDate, item.dueDate)
                                    : isDuePulledIn(parsed?.[1], parsed?.[2]);
                                  return (
                                    <span className="font-normal text-slate-600">
                                      Due updated from{" "}
                                      <span className="text-slate-500">{fromLabel}</span>{" "}
                                      to{" "}
                                      <strong
                                        className={`font-bold ${pulledIn ? PULLED_IN_DUE_CLASS : "text-[#2563eb]"}`}
                                      >
                                        {toLabel}
                                      </strong>
                                    </span>
                                  );
                                }
                                return (
                                  <span className="font-normal text-slate-600">
                                    {item.newText}
                                  </span>
                                );
                              })() : (
                                <>
                                  {item.oldText && (
                                    <>
                                      <span className="text-slate-400 line-through">
                                        {item.oldText}
                                      </span>{" "}
                                      <span className="text-slate-400">→</span>{" "}
                                    </>
                                  )}
                                  <span className={item.pastDate ? "font-semibold text-rose-600" : "font-normal text-slate-600"}>
                                    {item.newText}{item.pastDate && " · past date"}
                                  </span>
                                </>
                              )}
                            </div>
                            {selectedGate === "ALL" && !isRemovedLotsDetail && (
                              <span className="shrink-0 text-[10.5px] font-medium text-slate-400">
                                {item.gate}
                              </span>
                            )}
                          </div>
                          {item.category === "removed_wip" && (() => {
                            const problem = removedDetailsByLot[item.lotNo]?.lotProblem?.trim();
                            if (!problem) return null;
                            return (
                              <div className="mt-1.5 border-l-2 border-slate-200 pl-2 text-[11px] leading-snug text-slate-500">
                                <p>
                                  <span className="font-semibold text-slate-600">Problem:</span> {problem}
                                </p>
                              </div>
                            );
                          })()}
                        </div>
                      </div>
                    );
                    };
                    if (!isOverviewSearching) return renderedItems.map(renderGenericItem);
                    // Search from the overview: one band per category, in the overview's order.
                    return UPDATE_GROUP_ORDER.map((groupId) => {
                      const shown = renderedItems.filter((item) => CATEGORY_TO_GROUP[item.category] === groupId);
                      if (shown.length === 0) return null;
                      const all = visibleDetailItems.filter((item) => CATEGORY_TO_GROUP[item.category] === groupId);
                      const selectedInGroup = all.filter((item) => selectedIds.has(item.id)).length;
                      const allInGroup = all.length > 0 && selectedInGroup === all.length;
                      const someInGroup = selectedInGroup > 0 && selectedInGroup < all.length;
                      return (
                        <div key={groupId}>
                          <div
                            className={`sticky top-0 z-10 flex items-center justify-between border-y border-slate-200 bg-white px-(--panel-x) py-2 text-[12px] font-bold ${SEARCH_GROUP_BAR_CLASS[groupId]}`}
                          >
                            <label className="inline-flex items-center gap-2 cursor-pointer">
                              <input
                                type="checkbox"
                                disabled={busy}
                                checked={allInGroup}
                                ref={(el) => {
                                  if (el) el.indeterminate = someInGroup;
                                }}
                                onChange={() => toggleGroupItems(all, !allInGroup)}
                                className="h-3.5 w-3.5 rounded accent-[#4f46e5] cursor-pointer"
                              />
                              <span>
                                {GROUP_META[groupId].title} · {all.length}
                              </span>
                            </label>
                            <span className="text-[10.5px] font-medium text-slate-500">
                              {selectedInGroup}/{all.length} selected
                            </span>
                          </div>
                          <div className="divide-y divide-slate-100">{shown.map(renderGenericItem)}</div>
                        </div>
                      );
                    });
                  })()}
                  {hiddenCount > 0 && (
                    <div className="px-6 py-3 text-center">
                      <button
                        type="button"
                        onClick={() => setRenderLimit((prev) => prev + 150)}
                        className="text-xs font-medium text-slate-600 hover:text-slate-900 cursor-pointer"
                      >
                        Show more ({hiddenCount} remaining)
                      </button>
                    </div>
                  )}
                </>
              )}
            </div>

            {/* Clean Minimal Footer */}
            {!(onlyFor && scopedItems.length === 0) && <div className="flex items-center justify-between gap-2 border-t border-slate-100 bg-white px-(--panel-x) py-3.5">
              {!showingItemList ? (
                <>
                  {scopedItems.length > 0 ? (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => handleOpenCategory("ALL")}
                      className="text-[12.5px] font-medium text-slate-500 hover:text-[#4f46e5] transition-colors cursor-pointer"
                    >
                      Browse all {scopedItems.length}
                    </button>
                  ) : (
                    <span className="text-xs text-slate-400">
                      {draftChangesCount > 0
                        ? `${draftChangesCount} draft change(s) kept`
                        : "Qty & WIP sync auto"}
                    </span>
                  )}

                  {scopedItems.length > 0 ? (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={handleApplyAll}
                      className="h-9 rounded-lg bg-[#4f46e5] px-4 text-xs font-semibold text-white hover:bg-[#4338ca] disabled:bg-slate-200 disabled:text-slate-400 transition-colors cursor-pointer"
                    >
                      {busy ? "Updating..." : `Update all (${scopedItems.length})`}
                    </button>
                  ) : refreshTargetGate ? (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={handleApplyAll}
                      className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3.5 text-xs font-medium text-slate-700 hover:border-[#4f46e5]/40 hover:bg-indigo-50 hover:text-[#4f46e5] transition-colors cursor-pointer"
                    >
                      <RefreshCw size={12} />
                      <span>{busy ? "Refreshing..." : `Refresh ${refreshTargetGate}`}</span>
                    </button>
                  ) : null}
                </>
              ) : (
                <>
                  <span className="truncate text-xs text-slate-500">
                    {selectedSummary || "Select items to apply"}
                  </span>
                  <button
                    type="button"
                    disabled={busy || selectedScopedItems.length === 0}
                    onClick={handleApplySelected}
                    className="h-9 shrink-0 rounded-lg bg-[#4f46e5] px-4 text-xs font-semibold text-white hover:bg-[#4338ca] disabled:bg-slate-200 disabled:text-slate-400 transition-colors cursor-pointer"
                  >
                    {busy ? "Applying..." : `Apply (${selectedScopedItems.length})`}
                  </button>
                </>
              )}
            </div>}
    </>
  );
};

export const PlanUpdatesPopover: React.FC<PlanUpdatesPopoverProps> = ({
  isOpen,
  onOpenChange,
  busy,
  updates,
  draftChangesCount,
  gates,
  currentGate,
  initialFocus = null,
  onJumpToBoardLot,
  onConfirm,
}) => {
  const triggerRef = useRef<HTMLButtonElement>(null);
  const [anchorPos, setAnchorPos] = useState<{ top: number; right: number } | null>(null);

  const updateAnchorPos = useCallback(() => {
    const rect = triggerRef.current?.getBoundingClientRect();
    if (!rect || typeof window === "undefined") return;
    const isTriggerOffscreen = rect.bottom < 12 || rect.top > window.innerHeight;
    const top = isTriggerOffscreen
      ? 64
      : Math.max(12, Math.min(Math.round(rect.bottom + 8), window.innerHeight - 180));
    const right = isTriggerOffscreen
      ? 20
      : Math.max(12, Math.round(window.innerWidth - rect.right));
    setAnchorPos({ top, right });
  }, []);

  useEffect(() => {
    if (!isOpen) return;
    updateAnchorPos();
    if (initialFocus) {
      const triggerEl = triggerRef.current;
      if (triggerEl && typeof window !== "undefined") {
        const rect = triggerEl.getBoundingClientRect();
        if (rect.top < 60 || rect.bottom > window.innerHeight) {
          let parent: HTMLElement | null = triggerEl.parentElement;
          while (parent) {
            const style = window.getComputedStyle(parent);
            if (
              (style.overflowY === "auto" || style.overflowY === "scroll") &&
              parent.scrollTop > 0
            ) {
              parent.scrollTo({ top: 0, behavior: "smooth" });
            }
            parent = parent.parentElement;
          }
          if (window.scrollY > 0) {
            window.scrollTo({ top: 0, behavior: "smooth" });
          }
          window.setTimeout(updateAnchorPos, 180);
          window.setTimeout(updateAnchorPos, 420);
        }
      }
    }
  }, [isOpen, initialFocus, updateAnchorPos]);

  useEffect(() => {
    if (!isOpen) return;
    window.addEventListener("resize", updateAnchorPos);
    window.addEventListener("scroll", updateAnchorPos, true);
    return () => {
      window.removeEventListener("resize", updateAnchorPos);
      window.removeEventListener("scroll", updateAnchorPos, true);
    };
  }, [isOpen, updateAnchorPos]);

  const handleClose = useCallback(() => onOpenChange(false), [onOpenChange]);

  const totalCount = updates.length;
  const currentGateCount = updates.filter((item) => item.gate === currentGate).length;
  const badgeLabel = totalCount.toLocaleString("en-US");

  return (
    <div className="relative">
      {/* Clean Notification Bell Trigger */}
      <button
        ref={triggerRef}
        type="button"
        onClick={() => {
          if (!isOpen) updateAnchorPos();
          onOpenChange(!isOpen);
        }}
        disabled={busy && !isOpen}
        aria-label={totalCount > 0 ? `Plan updates (${totalCount})` : "Plan updates"}
        aria-expanded={isOpen}
        aria-haspopup="dialog"
        title={
          totalCount > 0
            ? currentGate
              ? `All gates: ${totalCount} update(s) · ${currentGate}: ${currentGateCount}`
              : `${totalCount} plan update(s) detected against live Summary Gate & WIP`
            : "Plan updates (up to date)"
        }
        className={`relative inline-flex h-8 w-8 items-center justify-center rounded-lg border transition-colors cursor-pointer shadow-2xs ${
          isOpen
            ? "border-[#4f46e5] bg-indigo-50 text-[#4f46e5]"
            : "border-base-content/15 bg-base-100 text-base-content/80 hover:border-[#4f46e5]/40 hover:bg-indigo-50/50 hover:text-[#4f46e5]"
        }`}
      >
        <Bell size={15} strokeWidth={2} />
        {totalCount > 0 && (
          <span className="pointer-events-none absolute -top-1.5 -right-1.5 inline-flex h-[17px] min-w-[17px] items-center justify-center whitespace-nowrap rounded-full bg-rose-600 px-1.5 text-[10px] font-bold leading-none text-white ring-2 ring-white tabular-nums">
            {badgeLabel}
          </span>
        )}
      </button>

      {/* Plain gray backdrop + floating popover via portal */}
      {typeof document !== "undefined" &&
        createPortal(
          <AnimatePresence>
            {isOpen && (
              <div className="planning-summary-gate leveling-theme fixed inset-0 z-[120]">
                <motion.div
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1 }}
                  exit={{ opacity: 0 }}
                  transition={{ duration: 0.16 }}
                  onClick={() => {
                    if (!busy) onOpenChange(false);
                  }}
                  className="fixed inset-0 bg-slate-900/45"
                />

                <motion.div
                  role="dialog"
                  aria-modal="true"
                  aria-label="Plan Updates"
                  aria-busy={busy}
                  initial={{ opacity: 0, y: -6, scale: 0.96 }}
                  animate={{ opacity: 1, y: 0, scale: 1 }}
                  exit={{ opacity: 0, y: -4, scale: 0.97 }}
                  transition={{ type: "spring", stiffness: 420, damping: 32, mass: 0.8 }}
                  style={
                    anchorPos
                      ? { top: anchorPos.top, right: anchorPos.right }
                      : { top: 68, right: 20 }
                  }
                  className="fixed z-10 origin-top-right flex [--panel-x:1.75rem] w-[560px] max-w-[calc(100vw-1.5rem)] max-h-[calc(100vh-5.5rem)] flex-col overflow-hidden rounded-2xl border border-slate-200/90 bg-white text-slate-900 shadow-2xl tabular-nums"
                >
                  <PlanUpdatesPanel
                    busy={busy}
                    updates={updates}
                    draftChangesCount={draftChangesCount}
                    gates={gates}
                    currentGate={currentGate}
                    initialFocus={initialFocus}
                    onJumpToBoardLot={onJumpToBoardLot}
                    onConfirm={onConfirm}
                    onClose={handleClose}
                  />
                </motion.div>
              </div>
            )}
          </AnimatePresence>,
          document.body
        )}
    </div>
  );
};
