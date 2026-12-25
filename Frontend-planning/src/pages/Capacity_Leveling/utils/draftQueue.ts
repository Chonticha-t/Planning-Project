import type { SharedDraftOpPayload } from "../hooks/api";
import type { SharedGateDraft } from "./sharedDraft";

/** Waits between two tries while the server cannot be reached; the last one repeats. */
const RETRY_DELAYS_MS = [2_000, 4_000, 8_000, 15_000];

/** One board change on its way to the server (a move, a new order, Plan Updates, a reset or a discard). */
export interface PendingChange {
  id: number;
  gate: string;
  op: SharedDraftOpPayload;
  by: string | null;
  byName: string;
  /** updatedAt of the gate's shared draft on this screen when the change was made; null when it had none. */
  knownDraftAt: string | null;
  queuedAt: string;
}

/**
 * retry: the server could not be reached or failed, so the change is sent again.
 * sign-in: the login ended; it is sent again after the next sign-in.
 * conflict: someone saved the gate first. changed: someone changed the gate before a late reset or discard.
 * refused: the server will never take it. other-user: someone else signed in on this tab meanwhile.
 * unavailable: this database has no shared drafts; the change stays on this screen and Save still stores it.
 */
export type SendFailure = "retry" | "sign-in" | "conflict" | "changed" | "refused" | "unavailable";
export type RejectReason = "conflict" | "changed" | "refused" | "other-user";

export type DraftQueueEvent<Result> =
  | { type: "stored"; change: PendingChange; result: Result }
  | { type: "waiting"; reason: "connection" | "sign-in" }
  | { type: "recovered" }
  | { type: "rejected"; gate: string; changes: PendingChange[]; reason: RejectReason; message: string | null }
  | { type: "unavailable"; gate: string };

export interface DraftQueueStatus {
  /** Changes not stored yet; 0 while everything is on its way as usual. */
  count: number;
  waitingFor: "connection" | "sign-in" | null;
}

export class DraftChangedError extends Error {}

export const classifySendFailure = (error: unknown): { kind: SendFailure; message: string | null } => {
  if (error instanceof DraftChangedError) return { kind: "changed", message: null };
  const response = (error as { response?: { status?: number; data?: { code?: string; message?: string } } } | null)?.response;
  const status = response?.status;
  const message = response?.data?.message ?? null;
  if (response?.data?.code === "GATE_REVISION_CONFLICT") return { kind: "conflict", message };
  if (response?.data?.code === "SCHEMA_NOT_READY") return { kind: "unavailable", message };
  if (status === 401) return { kind: "sign-in", message };
  if (!status || status >= 500 || status === 408 || status === 429) return { kind: "retry", message };
  return { kind: "refused", message };
};

/** The gate's shared draft with one change on it; the same rules as applyOpToState in capacityLevelingSharedDraft.js. */
export const applyPendingChange = (draft: SharedGateDraft | null, change: PendingChange): SharedGateDraft | null => {
  const { op } = change;
  if (op.type === "discard") return null;
  const next: SharedGateDraft = {
    gate: change.gate,
    baseRevision: op.baseRevision,
    draftSeq: draft?.draftSeq ?? 0,
    draftMode: draft?.draftMode ?? "normal",
    moves: { ...draft?.moves },
    boardOrder: { ...draft?.boardOrder },
    nightOrder: { ...draft?.nightOrder },
    syncLots: [...(draft?.syncLots ?? [])],
    updatedBy: draft?.updatedBy ?? change.by ?? "",
    updatedByName: draft?.updatedByName ?? change.byName,
    updatedAt: draft?.updatedAt ?? change.queuedAt,
  };
  const nightOrder = next.nightOrder!;
  if (op.type === "move") {
    for (const move of op.moves) {
      if (move.plannedDate === null) delete next.moves[move.cardId];
      else {
        next.moves[move.cardId] = {
          plannedDate: move.plannedDate,
          fromDate: move.fromDate,
          lotLabel: move.lotLabel,
          product: move.product,
          changedAt: change.queuedAt,
          changedBy: `${change.byName} · Draft`,
          changedByUsername: change.by,
          note: move.note,
          eventId: move.eventId,
        };
      }
    }
  } else if (op.type === "reorder") {
    if (op.cardIds?.length) next.boardOrder[op.date] = op.cardIds;
    else delete next.boardOrder[op.date];
    if (op.nightCardIds?.length) nightOrder[op.date] = op.nightCardIds;
    else delete nightOrder[op.date];
  } else if (op.type === "sync") {
    if (next.draftMode !== "reset") {
      const incoming = op.syncLots ?? [];
      const everything = incoming.length === 0 || (next.draftMode === "sync" && next.syncLots.length === 0);
      next.syncLots = everything ? [] : [...new Set([...next.syncLots, ...incoming])].sort();
      next.draftMode = "sync";
    }
  } else {
    return { ...next, draftMode: "reset", moves: {}, boardOrder: {}, nightOrder: {}, syncLots: [] };
  }
  const empty = next.draftMode === "normal" && !Object.keys(next.moves).length &&
    !Object.keys(next.boardOrder).length && !Object.keys(nightOrder).length;
  return empty ? null : next;
};

const dayMonth = (date: string) => `${date.slice(8, 10)}/${date.slice(5, 7)}`;

/** What the changes were, for a message: lot numbers first, then new orders and whole-gate actions. */
export const describeChanges = (changes: readonly PendingChange[]): string => {
  const names = new Set<string>();
  for (const { op } of changes) {
    if (op.type === "move") {
      for (const move of op.moves) {
        const label = move.lotLabel?.trim();
        // Input WIP has no lot number of its own: name its product.
        names.add(label && /\d/.test(label) ? label : [move.product?.trim(), label].filter(Boolean).join(" ") || "a lot");
      }
    } else if (op.type === "reorder") names.add(`queue order of ${dayMonth(op.date)}`);
    else names.add(op.type === "sync" ? "plan updates" : op.type === "reset" ? "reset to Required" : "discard");
  }
  const list = [...names];
  return list.length <= 4 ? list.join(", ") : `${list.slice(0, 4).join(", ")} +${list.length - 4} more`;
};

export const rejectedMessage = (event: {
  gate: string; changes: readonly PendingChange[]; reason: RejectReason; message: string | null;
}): string => {
  const what = `Not stored on ${event.gate}: ${describeChanges(event.changes)}.`;
  if (event.reason === "conflict") return `${what} Someone saved ${event.gate} first. The board shows the saved plan, please do it again.`;
  if (event.reason === "changed") return `${what} Someone changed ${event.gate} in the meantime. Check the board, then do it again.`;
  if (event.reason === "other-user") return `${what} It was made under another login.`;
  return `${what} ${event.message ? `${event.message} ` : ""}The board shows what is stored.`;
};

interface DraftQueueOptions<Result> {
  send: (change: PendingChange) => Promise<Result>;
  onEvent: (event: DraftQueueEvent<Result>) => void;
  setTimer?: (callback: () => void, ms: number) => unknown;
  clearTimer?: (timer: unknown) => void;
  now?: () => string;
}

/**
 * Sends board changes one at a time per gate, in the order they were made. A change that could not be sent
 * stays first in its gate's line and is sent again, so nothing is lost and nothing overtakes it.
 */
export function createDraftQueue<Result>({
  send,
  onEvent,
  setTimer = (callback, ms) => setTimeout(callback, ms),
  clearTimer = (timer) => clearTimeout(timer as ReturnType<typeof setTimeout>),
  now = () => new Date().toISOString(),
}: DraftQueueOptions<Result>) {
  const lines = new Map<string, PendingChange[]>();
  const sending = new Map<string, PendingChange>();
  const requests = new Map<string, Promise<Result>>();
  const held = new Set<string>();
  const watchers = new Set<(status: DraftQueueStatus) => void>();
  let waitingFor: DraftQueueStatus["waitingFor"] = null;
  let timer: unknown = null;
  let failures = 0;
  let lastId = 0;

  const total = () => [...lines.values()].reduce((sum, line) => sum + line.length, 0);
  const status = (): DraftQueueStatus => ({ count: waitingFor ? total() : 0, waitingFor });
  let published = status();
  const publish = () => {
    const next = status();
    if (next.count === published.count && next.waitingFor === published.waitingFor) return;
    published = next;
    for (const watcher of watchers) watcher(next);
  };
  const stopTimer = () => {
    if (timer !== null) clearTimer(timer);
    timer = null;
  };
  const remove = (gate: string, gone: (change: PendingChange) => boolean) => {
    const line = lines.get(gate) ?? [];
    const kept = line.filter((change) => !gone(change));
    if (kept.length) lines.set(gate, kept);
    else lines.delete(gate);
    return line.filter(gone);
  };
  /** Ends the waiting once nothing is left; true when it ended now. */
  const settle = () => {
    const ended = waitingFor !== null && total() === 0;
    if (ended) {
      waitingFor = null;
      stopTimer();
    }
    if (ended || !waitingFor) failures = 0;
    publish();
    return ended;
  };
  const wait = (reason: "connection" | "sign-in") => {
    const isNew = waitingFor !== reason;
    waitingFor = reason;
    if (reason === "sign-in") stopTimer();
    else if (timer === null) {
      timer = setTimer(() => {
        timer = null;
        pumpAll();
      }, RETRY_DELAYS_MS[Math.min(failures, RETRY_DELAYS_MS.length - 1)]);
      failures += 1;
    }
    publish();
    if (isNew) onEvent({ type: "waiting", reason });
  };

  const pump = (gate: string) => {
    const change = lines.get(gate)?.[0];
    if (!change || sending.has(gate) || held.has(gate)) return;
    sending.set(gate, change);
    const stillQueued = () => (lines.get(gate) ?? []).includes(change);
    const request = send(change);
    requests.set(gate, request);
    void request.then(
      (result) => {
        sending.delete(gate);
        requests.delete(gate);
        // Dropped meanwhile (its gate was saved or restored): the answer no longer matters.
        if (!stillQueued()) return pump(gate);
        remove(gate, (item) => item === change);
        onEvent({ type: "stored", change, result });
        const recovered = settle();
        if (recovered) onEvent({ type: "recovered" });
        else if (waitingFor) pumpAll();
        else pump(gate);
      },
      (error: unknown) => {
        sending.delete(gate);
        requests.delete(gate);
        if (!stillQueued()) return pump(gate);
        const { kind, message } = classifySendFailure(error);
        if (kind === "retry") return wait("connection");
        if (kind === "sign-in") return wait("sign-in");
        // A Save of this gate is running and holds the same change; it decides what happens to it.
        if (held.has(gate)) return;
        if (kind === "unavailable") {
          remove(gate, (item) => item === change);
          onEvent({ type: "unavailable", gate });
        } else {
          // On a newer version every later change of this gate was made on the old one too.
          const changes = remove(gate, (item) => kind === "conflict" || item === change);
          onEvent({ type: "rejected", gate, changes, reason: kind, message });
        }
        settle();
        pump(gate);
      }
    );
  };
  const pumpAll = () => { for (const gate of [...lines.keys()]) pump(gate); };

  return {
    status,
    watch: (watcher: (status: DraftQueueStatus) => void) => {
      watchers.add(watcher);
      watcher(status());
      return () => { watchers.delete(watcher); };
    },
    push: (gate: string, op: SharedDraftOpPayload, by: Pick<PendingChange, "by" | "byName" | "knownDraftAt">) => {
      // A reset or a discard throws away what was changed before it, so that need not be sent any more.
      if (op.type === "reset" || op.type === "discard") remove(gate, (change) => change !== sending.get(gate));
      lines.set(gate, [...(lines.get(gate) ?? []), { id: ++lastId, gate, op, ...by, queuedAt: now() }]);
      if (waitingFor) publish();
      pump(gate);
    },
    /** Try again now: the network is back, or the planner asked for it. */
    retryNow: pumpAll,
    /** A planner signed in: send what waited for it, but never another person's changes under this name. */
    signedIn: (username: string) => {
      for (const gate of [...lines.keys()]) {
        const changes = remove(gate, (change) => change.by !== null && change.by !== username);
        if (changes.length) onEvent({ type: "rejected", gate, changes, reason: "other-user", message: null });
      }
      if (waitingFor === "sign-in") waitingFor = "connection";
      settle();
      pumpAll();
    },
    /**
     * While these gates are being saved nothing of them is sent: the save already carries what is on screen.
     * Waits for the change of each gate that is already on its way, and gives the answers to those that were stored.
     */
    hold: async (gates: Iterable<string>): Promise<Map<string, Result>> => {
      const answers = new Map<string, Result>();
      const onTheirWay: Promise<void>[] = [];
      for (const gate of gates) {
        held.add(gate);
        const request = requests.get(gate);
        if (request) onTheirWay.push(request.then((result) => { answers.set(gate, result); }, () => undefined));
      }
      await Promise.all(onTheirWay);
      return answers;
    },
    /** The save of these gates ended; the saved ones need none of their changes any more. */
    release: (gates: Iterable<string>, stored: Iterable<string> = []) => {
      for (const gate of stored) lines.delete(gate);
      for (const gate of gates) held.delete(gate);
      settle();
      pumpAll();
    },
    drop: (gate: string) => {
      lines.delete(gate);
      settle();
    },
    /** Someone saved these gates, which cleared their draft: a late discard would throw away the next one. */
    dropDiscards: (gates: Iterable<string>) => {
      for (const gate of gates) remove(gate, (change) => change.op.type === "discard" && change !== sending.get(gate));
      settle();
    },
    /** The gate's draft as this screen should show it: what the server has, with the changes still on their way. */
    overlay: (gate: string, draft: SharedGateDraft | null, revision: number): SharedGateDraft | null => {
      const changes = (lines.get(gate) ?? []).filter(({ op }) => op.type === "discard" || op.baseRevision === revision);
      if (!changes.length) return draft;
      return changes.reduce(applyPendingChange, draft && draft.baseRevision === revision ? draft : null);
    },
    pendingGates: () => [...lines.keys()],
    /** True while a change of this gate waits or is on its way, or the gate is being saved. */
    isBusy: (gate: string) => lines.has(gate) || held.has(gate),
  };
}
