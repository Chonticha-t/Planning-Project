import React, { useEffect, useRef, useState } from "react";
import dayjs from "dayjs";
import toast from "react-hot-toast";
import { useAuth } from "@/context/AuthContext";
import { fetchLotNote, saveLotNote, toApiFailure } from "../hooks/api";
import type { LotNoteEntry } from "../types";

// Matches the server limit and the CHECK on planning.capacity_leveling_lot_note.note.
const NOTE_MAX_LENGTH = 1000;

interface LotNoteBoxProps {
  /** Trimmed lot number; null for Need WIP / unidentified cards, which have no lot to note. */
  lotNo: string | null;
  /** Viewing an older plan version: show the lot's current note without editing. */
  readOnly?: boolean;
  /** Latest note pushed via live SSE so an open drawer updates without a manual refresh. */
  externalEntry?: LotNoteEntry | null;
  /** Notify parent immediately when a note is loaded, saved, cleared, or synced so board indicators stay live. */
  onNoteChange?: (lotNo: string, entry: LotNoteEntry | null) => void;
  /** Flat style for borderless inspector sections. */
  flat?: boolean;
}

/** One note per lot, shared by all of its gate cards. Saves immediately, outside Save Plan. */
export const LotNoteBox: React.FC<LotNoteBoxProps> = ({ lotNo, readOnly = false, externalEntry, onNoteChange, flat = false }) => {
  const { requirePlanner } = useAuth();
  const [entry, setEntry] = useState<LotNoteEntry | null>(null);
  const [draft, setDraft] = useState("");
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  const [saving, setSaving] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    if (!lotNo) return;
    const controller = new AbortController();
    setStatus("loading");
    fetchLotNote(lotNo, controller.signal)
      .then((next) => {
        setEntry(next);
        setDraft(next?.note ?? "");
        setStatus("ready");
        onNoteChange?.(lotNo, next);
      })
      .catch(() => {
        if (!controller.signal.aborted) setStatus("error");
      });
    return () => controller.abort();
  }, [lotNo, reloadKey, onNoteChange]);

  // The server trims notes, so whitespace-only edits are not changes.
  const dirty = draft.trim() !== (entry?.note ?? "");
  const canSave = Boolean(lotNo) && !readOnly && status === "ready" && dirty && !saving;

  // Apply live SSE note updates while this drawer is open, without overwriting unsaved typing.
  const lastExternalRef = useRef<LotNoteEntry | null | undefined>(externalEntry);
  useEffect(() => {
    if (status !== "ready" || saving) return;
    if (externalEntry === lastExternalRef.current) return;
    lastExternalRef.current = externalEntry;
    if (externalEntry === undefined) return;
    const same =
      (externalEntry === null && entry === null) ||
      (externalEntry !== null &&
        entry !== null &&
        externalEntry.revision === entry.revision &&
        externalEntry.note === entry.note);
    if (same) return;
    if (!dirty) {
      setEntry(externalEntry);
      setDraft(externalEntry?.note ?? "");
    }
  }, [externalEntry, status, saving, entry, dirty]);

  const handleSave = async () => {
    if (!lotNo || !canSave) return;
    const text = draft;
    const baseRevision = entry?.revision ?? 0;
    await requirePlanner(async () => {
      setSaving(true);
      try {
        const result = await saveLotNote(lotNo, text, baseRevision);
        if (result.status === "conflict") {
          setEntry(result.latest);
          setDraft(result.latest?.note ?? "");
          onNoteChange?.(lotNo, result.latest);
          toast.error(result.message);
          return;
        }
        setEntry(result.entry);
        setDraft(result.entry?.note ?? "");
        onNoteChange?.(lotNo, result.entry);
        toast.success(result.entry ? "Note saved" : "Note cleared");
      } catch (error) {
        toast.error(toApiFailure(error).message);
      } finally {
        setSaving(false);
      }
    });
  };

  const handleKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      void handleSave();
    } else if (event.key === "Escape" && dirty) {
      // Keep the drawer open so unsaved text is not lost; a second Escape closes it.
      event.stopPropagation();
      event.currentTarget.blur();
    }
  };

  return (
    <div className={flat ? "flex flex-col gap-2" : "rounded-xl border border-slate-200/90 p-3.5 bg-base-100 shadow-2xs flex flex-col gap-2"}>
      <div className="flex items-center justify-between">
        <span className={flat ? "text-[11px] font-semibold uppercase tracking-wider text-slate-500" : "font-bold text-base-content text-[12px]"}>
          Note
        </span>
        {lotNo && <span className="text-slate-500 text-[12px] font-normal">Shared across all gates</span>}
      </div>

      {!lotNo ? (
        <div className="text-slate-500 text-[12px] py-1">Notes are available for lot cards only.</div>
      ) : status === "error" ? (
        <div className="flex items-center justify-between text-[12px] py-1">
          <span className="text-rose-600 font-medium">Unable to load the note.</span>
          <button
            type="button"
            onClick={() => setReloadKey((key) => key + 1)}
            className="text-primary hover:underline font-medium cursor-pointer"
          >
            Retry
          </button>
        </div>
      ) : (
        <>
          <textarea
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={handleKeyDown}
            disabled={readOnly || status === "loading"}
            readOnly={saving}
            maxLength={NOTE_MAX_LENGTH}
            rows={2}
            aria-label="Lot note"
            placeholder={status === "loading" ? "Loading…" : readOnly ? "No note" : "Add a note for this lot…"}
            className="w-full resize-y rounded-lg border border-slate-300/80 bg-base-100 px-3 py-2 text-[13px] leading-relaxed text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-primary disabled:bg-base-200/60 disabled:text-slate-500"
          />
          <div className="flex items-center justify-between gap-2 text-[11.5px] text-slate-500 font-normal tabular-nums">
            <span className="truncate">
              {dirty ? (
                <span className="font-medium text-amber-700">Unsaved changes</span>
              ) : entry ? (
                `Last edited by ${entry.updatedBy} · ${dayjs(entry.updatedAt).format("DD/MM/YY HH:mm")}`
              ) : status === "ready" ? (
                "No note yet"
              ) : null}
            </span>
            <div className="flex items-center gap-2 shrink-0">
              <span>{draft.length}/{NOTE_MAX_LENGTH}</span>
              {!readOnly && (
                <button
                  type="button"
                  onClick={() => void handleSave()}
                  disabled={!canSave}
                  title="Save note (Ctrl+Enter)"
                  className="btn btn-xs h-7 px-2.5 rounded-lg bg-[#4f46e5] hover:bg-[#4338ca] disabled:bg-base-200 disabled:text-base-content/35 text-white border-none text-[11px] font-semibold cursor-pointer"
                >
                  {saving ? "Saving…" : "Save note"}
                </button>
              )}
            </div>
          </div>
        </>
      )}
    </div>
  );
};
