import React, { useEffect, useRef, useState } from "react";
import dayjs from "dayjs";
import toast from "react-hot-toast";
import { FileText, Pencil, Plus } from "lucide-react";
import { useAuth } from "@/context/AuthContext";
import { saveShiftNote, toApiFailure } from "../hooks/api";
import type { Shift, ShiftNoteEntry } from "../types";

// Matches the server limit and CHECK constraint on planning.capacity_leveling_shift_note.note.
const NOTE_MAX_LENGTH = 1000;

interface ShiftNoteSlotProps {
  gate: string;
  date: string;
  shift: Shift;
  entry?: ShiftNoteEntry;
  readOnly?: boolean;
  isEditMode?: boolean;
  onNoteChange?: (gate: string, date: string, shift: Shift, entry: ShiftNoteEntry | null) => void;
}

const ShiftNoteSlotView: React.FC<ShiftNoteSlotProps> = ({
  gate,
  date,
  shift,
  entry,
  readOnly = false,
  isEditMode = false,
  onNoteChange,
}) => {
  const { requirePlanner } = useAuth();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const [saving, setSaving] = useState(false);
  const editorRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const editingBaseRef = useRef<{ revision: number; note: string }>({
    revision: entry?.revision ?? 0,
    note: entry?.note ?? "",
  });

  // Close inline editor if gate/date changes or edit-select mode starts.
  useEffect(() => {
    setEditing(false);
  }, [gate, date, shift, isEditMode]);

  useEffect(() => {
    if (!editing) return;
    const el = textareaRef.current;
    if (el) {
      el.focus();
      el.setSelectionRange(el.value.length, el.value.length);
    }
  }, [editing]);

  const canEdit = !readOnly && !isEditMode;
  const trimmedDraft = draft.trim();
  const dirty = trimmedDraft !== editingBaseRef.current.note;
  const canSave = canEdit && dirty && !saving;

  // If a peer updates this shift note while the editor is open with no unsaved typing, sync it live.
  useEffect(() => {
    if (!editing || saving || dirty) return;
    const nextRev = entry?.revision ?? 0;
    const nextNote = entry?.note ?? "";
    if (nextRev === editingBaseRef.current.revision && nextNote === editingBaseRef.current.note) return;
    editingBaseRef.current = { revision: nextRev, note: nextNote };
    setDraft(nextNote);
  }, [editing, saving, dirty, entry]);

  // Auto-close the editor on outside click when nothing has been typed/changed.
  useEffect(() => {
    if (!editing || saving || dirty) return;
    const handleMouseDown = (event: MouseEvent) => {
      const target = event.target as Node | null;
      if (target && editorRef.current?.contains(target)) return;
      setEditing(false);
    };
    document.addEventListener("mousedown", handleMouseDown);
    return () => document.removeEventListener("mousedown", handleMouseDown);
  }, [editing, saving, dirty]);

  const openEditor = () => {
    if (!canEdit) return;
    editingBaseRef.current = { revision: entry?.revision ?? 0, note: entry?.note ?? "" };
    setDraft(entry?.note ?? "");
    setEditing(true);
  };

  const commitSave = async (nextText: string) => {
    if (!canEdit || saving) return;
    const baseRevision = editingBaseRef.current.revision;
    await requirePlanner(async () => {
      setSaving(true);
      try {
        const result = await saveShiftNote(gate, date, shift, nextText, baseRevision);
        if (result.status === "conflict") {
          editingBaseRef.current = { revision: result.latest?.revision ?? 0, note: result.latest?.note ?? "" };
          onNoteChange?.(gate, date, shift, result.latest);
          setDraft(result.latest?.note ?? "");
          toast.error(result.message);
          return;
        }
        onNoteChange?.(gate, date, shift, result.entry);
        setEditing(false);
        toast.success(result.entry ? "Shift note saved" : "Shift note cleared");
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
      if (canSave) void commitSave(draft);
    } else if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      if (!saving) setEditing(false);
    }
  };

  // The slot is a row of the board's table: one line under it, its icon in the lot rows' queue-number
  // column and its text in line with their product names.

  // Inline editor: a row holding the text box (a real border, so overflow-y-auto never clips it)
  if (editing) {
    return (
      <div
        ref={editorRef}
        data-shift-note
        onClick={(e) => e.stopPropagation()}
        onMouseDown={(e) => e.stopPropagation()}
        className="flex flex-col gap-1.5 border-b border-slate-100 border-l-2 border-l-sky-300 bg-sky-50/60 pl-2.5 pr-3 py-2"
      >
        <textarea
          ref={textareaRef}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={handleKeyDown}
          readOnly={saving}
          maxLength={NOTE_MAX_LENGTH}
          rows={3}
          aria-label={`${shift === "day" ? "Day" : "Night"} shift note for ${date}`}
          placeholder={shift === "day" ? "Add day shift note…" : "Add night shift note…"}
          className="w-full resize-y rounded-md border border-slate-300 bg-base-100 px-2 py-1.5 text-[12px] leading-[1.45] text-slate-900 placeholder:text-slate-400 transition-colors focus:border-[#4f46e5] focus:outline-none"
        />
        <div className="flex items-center justify-between gap-1">
          {entry ? (
            <button
              type="button"
              disabled={saving}
              onClick={() => void commitSave("")}
              className="text-[11px] font-medium text-slate-500 hover:text-rose-600 disabled:opacity-40 transition-colors cursor-pointer"
            >
              Clear
            </button>
          ) : (
            <span className="text-[10.5px] text-slate-500">Ctrl+Enter</span>
          )}
          <div className="flex items-center gap-1">
            <button
              type="button"
              disabled={saving}
              onClick={() => setEditing(false)}
              className="px-1.5 py-0.5 rounded text-[11px] font-medium text-slate-600 hover:text-slate-900 hover:bg-slate-100 disabled:opacity-40 transition-colors cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={!canSave}
              onClick={() => void commitSave(draft)}
              className="px-2 py-0.5 rounded bg-[#4f46e5] hover:bg-[#4338ca] disabled:bg-slate-200 disabled:text-slate-400 text-white text-[11px] font-semibold transition-colors cursor-pointer"
            >
              {saving ? "…" : "Save"}
            </button>
          </div>
        </div>
      </div>
    );
  }

  // Saved note: a faint sky row with a soft sky edge, apart from the lots and the grey shift headers without outshining them
  if (entry) {
    return (
      <div
        data-shift-note
        role={canEdit ? "button" : undefined}
        tabIndex={canEdit ? 0 : undefined}
        onClick={(e) => {
          e.stopPropagation();
          if (canEdit) openEditor();
        }}
        onKeyDown={(e) => {
          if (canEdit && (e.key === "Enter" || e.key === " ")) {
            e.preventDefault();
            openEditor();
          }
        }}
        title={
          canEdit
            ? `${entry.note}\n— ${entry.updatedBy} · ${dayjs(entry.updatedAt).format("DD/MM/YY HH:mm")} (click to edit)`
            : `${entry.note}\n— ${entry.updatedBy} · ${dayjs(entry.updatedAt).format("DD/MM/YY HH:mm")}`
        }
        className={`group/snote flex items-start gap-2 border-b border-slate-100 border-l-2 border-l-sky-300 bg-sky-50/60 pl-2.5 pr-3 py-[7px] text-left transition-colors ${
          canEdit ? "hover:bg-sky-100/60 cursor-pointer" : ""
        }`}
      >
        <span className="flex w-4 shrink-0 justify-center pt-px">
          <FileText size={12} className="text-blue-500" aria-hidden="true" />
        </span>
        <div className="min-w-0 flex-1">
          <div className="text-[11.5px] leading-snug text-slate-700 whitespace-pre-wrap break-words">
            {entry.note}
          </div>
          <div className="mt-0.5 flex items-center justify-between gap-1.5 text-[10.5px] text-slate-500 tabular-nums">
            <span className="truncate">
              {entry.updatedBy} · {dayjs(entry.updatedAt).format("DD/MM HH:mm")}
            </span>
            {canEdit && (
              <Pencil
                size={10}
                className="shrink-0 opacity-0 group-hover/snote:opacity-100 text-slate-600 transition-opacity"
              />
            )}
          </div>
        </div>
      </div>
    );
  }

  // Empty state — quiet borderless text trigger
  if (!canEdit) return null;

  return (
    <button
      type="button"
      data-shift-note
      onClick={(e) => {
        e.stopPropagation();
        openEditor();
      }}
      className="w-full border-b border-slate-100 border-l-2 border-l-transparent pl-2.5 pr-3 py-1.5 text-[10.5px] font-medium text-slate-500 hover:text-slate-800 hover:bg-slate-50 inline-flex items-center gap-2 transition-colors cursor-pointer"
    >
      <span className="flex w-4 shrink-0 justify-center">
        <Plus size={10} />
      </span>
      <span>Note</span>
    </button>
  );
};

export const ShiftNoteSlot = React.memo(ShiftNoteSlotView);
