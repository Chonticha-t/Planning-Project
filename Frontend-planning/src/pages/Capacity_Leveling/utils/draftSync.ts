import toast from "react-hot-toast";
import { applySharedDraftOp, fetchSharedDrafts } from "../hooks/api";
import { createDraftQueue, DraftChangedError, rejectedMessage, type DraftQueueEvent, type PendingChange } from "./draftQueue";

type SendResult = Awaited<ReturnType<typeof applySharedDraftOp>>;
export type DraftSyncEvent = DraftQueueEvent<SendResult>;

const TOAST_ID = "shared-draft-error";
const LATE_MS = 1_500;

/** The open board, so it can follow what was stored or refused; messages are shown without it too. */
let board: ((event: DraftSyncEvent) => void) | null = null;

const send = async (change: PendingChange) => {
  const { gate, op } = change;
  // Sent late, a reset or a discard would also throw away what a colleague changed since: look first.
  if ((op.type === "reset" || op.type === "discard") && Date.now() - Date.parse(change.queuedAt) > LATE_MS) {
    const current = (await fetchSharedDrafts()).drafts[gate];
    if (current && current.updatedBy !== change.by && current.updatedAt !== change.knownDraftAt) throw new DraftChangedError();
  }
  return applySharedDraftOp(gate, op);
};

/**
 * One queue for the tab, not for the page: a change that is still waiting is sent even after the planner
 * opened another page, and it is on the board again when they come back.
 */
export const draftSync = createDraftQueue<SendResult>({
  send,
  onEvent: (event) => {
    if (event.type === "waiting") {
      toast.error(
        event.reason === "sign-in"
          ? "Not stored yet. Sign in again and it will be sent"
          : "Not stored yet, trying again. Please do not refresh this page",
        { id: TOAST_ID, duration: 6000 }
      );
    } else if (event.type === "recovered") {
      toast.success("All changes are stored now", { id: TOAST_ID, duration: 3500 });
    } else if (event.type === "rejected") {
      toast.error(rejectedMessage(event), { id: `shared-draft-rejected-${event.gate}`, duration: 12000, style: { maxWidth: 460 } });
    } else if (event.type === "unavailable") {
      toast.error("Unsaved changes cannot be stored on this database. Press Save to keep them", { id: TOAST_ID, duration: 6000 });
    }
    board?.(event);
  },
});

export const followDraftSync = (listener: (event: DraftSyncEvent) => void) => {
  board = listener;
  return () => { if (board === listener) board = null; };
};

if (typeof window !== "undefined") {
  window.addEventListener("online", () => draftSync.retryNow());
}
