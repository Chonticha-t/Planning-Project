import assert from "node:assert/strict";
import { test } from "node:test";
import type { LotItem } from "../types";
import { boardSearchOptions, filteredCountLabel, matchesBoardSearch } from "./boardSearch.ts";

const lot = (label: string, product: string, plannedDate: string, extra: Partial<LotItem> = {}): LotItem =>
  ({ id: `${label}|AT-FIN`, gate: "AT-FIN", label, product, item: null, kind: "lot", plannedDate, ...extra }) as unknown as LotItem;

const today = [lot("260642865", "ABC-100", "2026-12-28"), lot("260642868", "TDS-009W-1C", "2026-12-29")];
const past = [lot("260828861", "TDS-009W-1C", "2026-12-25")];

test("a lot that sits only in the Past rail is offered and marked past", () => {
  const { matchingLots } = boardSearchOptions(today, past, " 260828861 ");
  assert.deepEqual(matchingLots.map(({ lot: item, past: isPast }) => [item.label, isPast]), [["260828861", true]]);
});

test("lots on the board come before the ones in Past", () => {
  assert.deepEqual(boardSearchOptions(today, past, "260").matchingLots.map((item) => item.past), [false, false, true]);
});

test("products count their past cards, and one found only in Past is listed", () => {
  assert.deepEqual(boardSearchOptions(today, past, "tds").products, [{ product: "TDS-009W-1C", count: 2 }]);
  assert.deepEqual(boardSearchOptions([], past, "").products, [{ product: "TDS-009W-1C", count: 1 }]);
});

test("an empty search offers no lots, and Need WIP is never offered as a lot", () => {
  assert.deepEqual(boardSearchOptions(today, past, "  ").matchingLots, []);
  const need = lot("NEED WIP", "ABC-100", "2026-12-25", { kind: "need" });
  assert.deepEqual(boardSearchOptions([], [need], "need").matchingLots, []);
});

test("a card matches by lot no., product or item, in any case", () => {
  const card = lot("260828861", "TDS-009W-1C", "2026-12-25", { item: "94TDS009W1C" });
  for (const query of ["", "  ", "8861", "tds-009w", "94tds"]) assert.equal(matchesBoardSearch(card, query), true, query);
  assert.equal(matchesBoardSearch(card, "999"), false);
  assert.equal(matchesBoardSearch(lot("1", "A", "2026-12-25"), "94"), false);
});

test("the count includes Past and says how many", () => {
  assert.equal(filteredCountLabel(0, 1), "1 card (1 past)");
  assert.equal(filteredCountLabel(4, 2), "6 cards (2 past)");
  assert.equal(filteredCountLabel(1, 0), "1 card");
  assert.equal(filteredCountLabel(0, 0), "0 cards");
});
