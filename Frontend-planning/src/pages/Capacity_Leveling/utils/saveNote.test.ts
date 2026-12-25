/// <reference types="node" />
// Run with: npm test  (Node's built-in runner; no browser needed)
import test from "node:test";
import assert from "node:assert/strict";
import { SAVE_NOTE_MAX, saveNoteError } from "./saveNote.ts";

test("a required note must say something; an optional one may stay empty", () => {
  assert.equal(saveNoteError("", true)?.kind, "missing");
  assert.equal(saveNoteError("  \n ", true)?.kind, "missing");
  assert.equal(saveNoteError("Open OT on weekend", true), null);
  assert.equal(saveNoteError("", false), null);
});

test("a note longer than the server keeps is refused, required or not", () => {
  const full = "x".repeat(SAVE_NOTE_MAX);
  assert.equal(saveNoteError(` ${full} `, true), null);
  assert.deepEqual(saveNoteError(`${full}yz`, false), { kind: "too_long", text: "Shorten the note to 500 characters (now 502)." });
  assert.equal(saveNoteError(`${full}y`, true)?.kind, "too_long");
});
