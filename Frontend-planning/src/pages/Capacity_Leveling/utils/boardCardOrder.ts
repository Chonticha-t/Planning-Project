import type { BoardCardOrderGroup, BoardShiftAllocation, LotItem, Shift } from "../types";

export type BoardCardOrder = ReadonlyMap<string, readonly string[]>;
export type BoardNightCardMap = ReadonlyMap<string, ReadonlySet<string>>;

const manualOrders = new WeakSet<readonly string[]>();

/** Mark a day's order as one a planner arranged, so `applyBoardCardOrder` keeps it as it is. */
export const markManualOrder = (ids: readonly string[]): readonly string[] => {
  manualOrders.add(ids);
  return ids;
};

const groupKey = (lot: LotItem): string => JSON.stringify([lot.gate, lot.plannedDate]);

const isShiftAssignableLot = (lot: LotItem): boolean =>
  !lot.passedGate && lot.kind !== "need" && lot.kind !== "unidentified";

const isActiveInGate = (lot: LotItem): boolean =>
  !lot.passedGate && lot.gateState === "in_gate";

export const sameNightSet = (a?: ReadonlySet<string>, b?: ReadonlySet<string>): boolean => {
  const sizeA = a?.size ?? 0;
  const sizeB = b?.size ?? 0;
  if (sizeA !== sizeB) return false;
  if (sizeA === 0) return true;
  for (const id of a!) {
    if (!b?.has(id)) return false;
  }
  return true;
};

export const readBoardCardOrder = (groups: BoardCardOrderGroup[] = []): BoardCardOrder =>
  new Map(groups.map((group) => [JSON.stringify([group.gate, group.date]), group.cardIds]));

export const readBoardNightCards = (groups: BoardCardOrderGroup[] = []): BoardNightCardMap => {
  const map = new Map<string, Set<string>>();
  for (const group of groups) {
    if (!Array.isArray(group.nightCardIds) || group.nightCardIds.length === 0) continue;
    const valid = new Set(group.cardIds);
    const ids = new Set(group.nightCardIds.filter((id) => valid.has(id)));
    if (ids.size > 0) map.set(JSON.stringify([group.gate, group.date]), ids);
  }
  return map;
};

export const flattenBoardNightCardIds = (nightCards?: BoardNightCardMap): Set<string> => {
  const all = new Set<string>();
  if (!nightCards) return all;
  for (const ids of nightCards.values()) {
    for (const id of ids) all.add(id);
  }
  return all;
};

/** The cards of the given gate/day keys, in the order they have in `lots`. */
export const lotsOnDays = (lots: LotItem[], keys: ReadonlySet<string>): LotItem[] => {
  const dates = new Set([...keys].map((key) => (JSON.parse(key) as [string, string])[1]));
  return lots.filter((lot) => dates.has(lot.plannedDate) && keys.has(groupKey(lot)));
};

/** Save current identities only, including cards hidden by the process filter. */
export const serializeBoardCardOrder = (
  lots: LotItem[],
  order: BoardCardOrder,
  today: string,
  nightCards?: BoardNightCardMap,
  manualOrderKeys?: ReadonlySet<string>,
): BoardCardOrderGroup[] => {
  const promotedGroups = new Set(
    lots.filter((lot) => lot.promotedToInGate && lot.plannedDate >= today).map(groupKey),
  );
  const groups = new Map<string, BoardCardOrderGroup>();
  for (const lot of applyBoardCardOrder(lots, order, manualOrderKeys)) {
    const key = groupKey(lot);
    const hasNight = Boolean(nightCards?.get(key)?.size);
    if ((!order.has(key) && !hasNight && !promotedGroups.has(key)) || lot.plannedDate < today) continue;
    const group = groups.get(key) ?? { gate: lot.gate, date: lot.plannedDate, cardIds: [] };
    group.cardIds.push(lot.id);
    groups.set(key, group);
  }
  if (nightCards && nightCards.size > 0) {
    for (const [key, group] of groups) {
      const nightSet = nightCards.get(key);
      if (!nightSet || nightSet.size === 0) continue;
      const nightCardIds = group.cardIds.filter((id) => nightSet.has(id));
      if (nightCardIds.length > 0) group.nightCardIds = nightCardIds;
    }
  }
  return [...groups.values()];
};

/**
 * Preserve source priority until a planner explicitly reorders a gate/day.
 * On a saved day order:
 * - Active `in_gate` lots that changed from coming -> in_gate (`promotedToInGate`) move to the end
 *   of the leading active `in_gate` block (ahead of `coming` / `need_wip`), unless the planner
 *   manually reordered that day in the active draft (`manualOrders` / `manualOrderKeys`) or saved
 *   that day's queue in Planning In Gate (`mergeInGateOrders`).
 * - Active `in_gate` lots not listed in the day's order (e.g. newly pulled via Update Lots or moved
 *   from another day) also insert at the end of the leading active `in_gate` block.
 * - Already-passed (`passedGate`) cards never push the insertion point past active `coming` cards,
 *   and saved `in_gate` cards intentionally kept below `coming` stay where the planner saved them.
 */
export const applyBoardCardOrder = (
  lots: LotItem[],
  order: BoardCardOrder,
  manualOrderKeys?: ReadonlySet<string>,
): LotItem[] => {
  const keys = lots.map(groupKey);
  const groups = new Map<string, LotItem[]>();
  lots.forEach((lot, index) => {
    const group = groups.get(keys[index]) ?? [];
    group.push(lot);
    groups.set(keys[index], group);
  });
  for (const [key, group] of groups) {
    const ids = order.get(key);
    if (!ids) continue;
    const ranks = new Map(ids.map((id, index) => [id, index]));
    const isManual = manualOrders.has(ids) || Boolean(manualOrderKeys?.has(key));
    const shouldPromote = (lot: LotItem): boolean => {
      if (!isActiveInGate(lot)) return false;
      if (!ranks.has(lot.id)) return true;
      return !isManual && Boolean(lot.promotedToInGate);
    };
    if (!group.some(shouldPromote)) {
      group.sort((a, b) => (ranks.get(a.id) ?? ids.length) - (ranks.get(b.id) ?? ids.length));
    } else {
      const promoted = group.filter(shouldPromote);
      const unchanged = group
        .filter((lot) => !shouldPromote(lot))
        .sort((a, b) => (ranks.get(a.id) ?? ids.length) - (ranks.get(b.id) ?? ids.length));
      let insertAt = 0;
      for (let i = 0; i < unchanged.length; i++) {
        if (unchanged[i].passedGate) {
          insertAt = i + 1;
          continue;
        }
        if (unchanged[i].gateState === "in_gate") {
          insertAt = i + 1;
        } else {
          break;
        }
      }
      unchanged.splice(insertAt, 0, ...promoted);
      group.splice(0, group.length, ...unchanged);
    }
  }
  const offsets = new Map<string, number>();
  return keys.map((key) => {
    const index = offsets.get(key) ?? 0;
    offsets.set(key, index + 1);
    return groups.get(key)![index];
  });
};

/** Move a selection as a stable block, strictly inside its existing gate/day. */
export const reorderBoardCards = (
  lots: LotItem[],
  order: BoardCardOrder,
  movingIds: readonly string[],
  targetId: string,
  position: "before" | "after",
  manualOrderKeys?: ReadonlySet<string>,
): BoardCardOrder => {
  const target = lots.find((lot) => lot.id === targetId);
  const ids = new Set(movingIds);
  if (!target || ids.size === 0 || ids.has(targetId)) return order;
  const ordered = applyBoardCardOrder(lots, order, manualOrderKeys);
  const moving = ordered.filter((lot) => ids.has(lot.id));
  const key = groupKey(target);
  if (moving.length !== ids.size || moving.some((lot) => groupKey(lot) !== key)) return order;
  const group = ordered.filter((lot) => groupKey(lot) === key);
  const remaining = group.filter((lot) => !ids.has(lot.id));
  const index = remaining.findIndex((lot) => lot.id === targetId) + (position === "after" ? 1 : 0);
  remaining.splice(index, 0, ...moving);
  if (remaining.every((lot, i) => lot.id === group[i].id)) return order;
  const next = new Map(order);
  const remainingIds = remaining.map((lot) => lot.id);
  manualOrders.add(remainingIds);
  next.set(key, remainingIds);
  return next;
};

export interface DayPlacementResult {
  order: BoardCardOrder;
  nightCards: BoardNightCardMap;
  changed: boolean;
}

/**
 * Reorder cards around a target card within the same gate/day, updating manual Night Shift
 * placement to match the target card's shift when `targetShift` is "day" or "night".
 */
export const reorderBoardCardsWithShift = (
  lots: LotItem[],
  order: BoardCardOrder,
  nightCards: BoardNightCardMap,
  movingIds: readonly string[],
  targetId: string,
  position: "before" | "after",
  targetShift: Shift | null = null,
  manualOrderKeys?: ReadonlySet<string>,
): DayPlacementResult => {
  const target = lots.find((lot) => lot.id === targetId);
  const ids = new Set(movingIds);
  if (!target || ids.size === 0 || ids.has(targetId)) {
    return { order, nightCards, changed: false };
  }
  const ordered = applyBoardCardOrder(lots, order, manualOrderKeys);
  const moving = ordered.filter((lot) => ids.has(lot.id));
  const key = groupKey(target);
  if (moving.length !== ids.size || moving.some((lot) => groupKey(lot) !== key)) {
    return { order, nightCards, changed: false };
  }
  const group = ordered.filter((lot) => groupKey(lot) === key);
  const groupIdSet = new Set(group.map((lot) => lot.id));
  const remaining = group.filter((lot) => !ids.has(lot.id));
  const index = remaining.findIndex((lot) => lot.id === targetId) + (position === "after" ? 1 : 0);
  remaining.splice(index, 0, ...moving);

  const prevNight = new Set([...(nightCards.get(key) ?? [])].filter((id) => groupIdSet.has(id)));
  const nextNight = new Set(prevNight);
  if (targetShift === "night") {
    for (const lot of moving) {
      if (isShiftAssignableLot(lot)) nextNight.add(lot.id);
    }
  } else if (targetShift === "day") {
    for (const lot of moving) {
      nextNight.delete(lot.id);
    }
  }

  const orderChanged = !remaining.every((lot, i) => lot.id === group[i].id);
  const nightChanged = !sameNightSet(prevNight, nextNight);
  if (!orderChanged && !nightChanged) {
    return { order, nightCards, changed: false };
  }

  const nextOrder = new Map(order);
  const remainingIds = remaining.map((lot) => lot.id);
  manualOrders.add(remainingIds);
  nextOrder.set(key, remainingIds);

  const nextNightMap = new Map(nightCards);
  if (nextNight.size > 0) nextNightMap.set(key, nextNight);
  else nextNightMap.delete(key);

  return { order: nextOrder, nightCards: nextNightMap, changed: true };
};

/**
 * Move cards directly into the Day Shift or Night Shift section of their current gate/day,
 * placing them at the end of that shift's queue and updating Night Shift placement.
 */
export const moveBoardCardsToShift = (
  lots: LotItem[],
  order: BoardCardOrder,
  nightCards: BoardNightCardMap,
  movingIds: readonly string[],
  targetShift: Shift,
  currentShifts: ReadonlyMap<string, BoardShiftAllocation>,
  manualOrderKeys?: ReadonlySet<string>,
): DayPlacementResult => {
  const ids = new Set(movingIds);
  if (ids.size === 0) return { order, nightCards, changed: false };
  const ordered = applyBoardCardOrder(lots, order, manualOrderKeys);
  const moving = ordered.filter((lot) => ids.has(lot.id));
  if (moving.length !== ids.size || moving.some((lot) => !isShiftAssignableLot(lot))) {
    return { order, nightCards, changed: false };
  }
  const key = groupKey(moving[0]);
  if (moving.some((lot) => groupKey(lot) !== key)) {
    return { order, nightCards, changed: false };
  }

  const statusOf = (lot: LotItem) => currentShifts.get(lot.sourceIds?.[0] ?? lot.id)?.status;
  const group = ordered.filter((lot) => groupKey(lot) === key);
  const groupIdSet = new Set(group.map((lot) => lot.id));
  const remaining = group.filter((lot) => !ids.has(lot.id));

  // Machine types (AT-FVAC) queue apart: behind another type's Day lots, the card could sit after one of its own
  // type in Night, which has closed Day for it. Lots without a type, so every other gate, match each other.
  const types = new Set(moving.map((lot) => lot.mcType ?? null));
  let insertAt = 0;
  for (let i = 0; i < remaining.length; i++) {
    if (!types.has(remaining[i].mcType ?? null)) continue;
    const st = statusOf(remaining[i]);
    if (st === "day" || (st === "night" && targetShift === "night")) insertAt = i + 1;
  }
  remaining.splice(insertAt, 0, ...moving);

  const orderChanged = !remaining.every((lot, i) => lot.id === group[i].id);
  const allAlreadyInTargetShift = moving.every((lot) => statusOf(lot) === targetShift);
  if (allAlreadyInTargetShift && !orderChanged) {
    return { order, nightCards, changed: false };
  }

  const prevNight = new Set([...(nightCards.get(key) ?? [])].filter((id) => groupIdSet.has(id)));
  const nextNight = new Set(prevNight);
  if (targetShift === "night") {
    for (const lot of moving) nextNight.add(lot.id);
  } else {
    for (const lot of moving) nextNight.delete(lot.id);
  }

  const nightChanged = !sameNightSet(prevNight, nextNight);
  if (!orderChanged && !nightChanged) {
    return { order, nightCards, changed: false };
  }

  const nextOrder = new Map(order);
  const remainingIds = remaining.map((lot) => lot.id);
  manualOrders.add(remainingIds);
  nextOrder.set(key, remainingIds);

  const nextNightMap = new Map(nightCards);
  if (nextNight.size > 0) nextNightMap.set(key, nextNight);
  else nextNightMap.delete(key);

  return { order: nextOrder, nightCards: nextNightMap, changed: true };
};
