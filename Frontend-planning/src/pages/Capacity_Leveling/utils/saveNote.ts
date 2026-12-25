/** The server keeps this many characters of a plan's note and drops the rest. */
export const SAVE_NOTE_MAX = 500;

export interface SaveNoteError {
  kind: "missing" | "too_long";
  text: string;
}

/** What is wrong with the note of a Save, or null. Overloaded days and late lots make it required. */
export const saveNoteError = (note: string, required: boolean): SaveNoteError | null => {
  const { length } = note.trim();
  if (required && length === 0) return { kind: "missing", text: "A reason is required to save this plan." };
  if (length > SAVE_NOTE_MAX) {
    return { kind: "too_long", text: `Shorten the note to ${SAVE_NOTE_MAX} characters (now ${length}).` };
  }
  return null;
};
