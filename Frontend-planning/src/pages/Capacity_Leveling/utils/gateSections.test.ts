import test from "node:test";
import assert from "node:assert/strict";
import { gateSections } from "./gateSections.ts";

test("gateSections lists the gates by line, keeps their order and leaves out empty lines", () => {
  assert.deepEqual(
    gateSections(["FVAC", "AT-FVAC", "FADL", "NON-FBLK", "AT-FIN", "MMOT", "MFIN"]).map(({ label, gates }) => [label, gates]),
    [["FPC-GEN", ["FVAC", "FADL"]], ["FPC-AUTO", ["AT-FVAC", "AT-FIN"]], ["FPC-NON", ["NON-FBLK"]], ["SMT", ["MMOT", "MFIN"]]]
  );
  assert.deepEqual(gateSections(["AT-FADL"]).map(({ id }) => id), ["EFPC_AUTO"]);
  assert.deepEqual(gateSections([]), []);
});
