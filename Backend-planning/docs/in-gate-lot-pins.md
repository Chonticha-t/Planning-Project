# Lots moved by hand (Planning In Gate, Lines)

In Planning mode a planner drags a lot to any line and shift of the board, an empty or a full one too. The lot stays
where it was dropped. Every other lot stays where the board places it: the board still counts the moved lot at the place
it would have given it, so nothing else moves because of a drop.

Because the line is an order to the shop floor, a drop is asked first (`ConfirmMoveDialog`): the lot, the line, shift and
position it leaves and gets, and the load of both shifts before and after (`describeMove`). Cancel leaves the lot where it
was. The dialog follows the board while it is open; when the lot can no longer go there, it closes and says so.

A full line never refuses a lot. The shop floor may finish sooner than the plan says, so the dialog only says by how many
minutes the line will be over, and the line then shows its % in red.

A drop is refused only for what the machine cannot do (`pinBlocked` in frontend `utils/lotPins.ts`), and the page says why:

- the line does not run in that shift, is stopped there, or the shift has ended;
- the machine is of another type (Q, P on AT-FVAC);
- the product is fixed to other machines, while one of those runs in that shift.

The line is an order to the shop floor, so a lot put in D/S that is not finished when D/S ends goes on in N/S on the same
line (`applyPins`). Only when that line does not run in N/S does the board place it, with the note below.

The API does not check these rules. A lot whose line stops running later goes back to the board's own place with the note
"Moved by hand, not used: …", and returns to the chosen line when that line runs again.

A card standing where it was put has no tag; the × of the "not used" note gives that lot back to the board. Undo drops every move not saved yet, Reset gives
every lot of the day back. "Save order" stores the moves with the queue. The Planning Leveling plan does not change, so the
two pages can show another shift for such a lot. AT-FIN is left out, because its lines follow its MP groups: there a drag
still reorders the queue.

## Screens left open and two planners

A visible page asks for the queue orders every 30 seconds and when it gets the focus (`useAutoRefresh`), and for the
version of the plan with them: `GET /capacity_leveling/current/version` names what `/current` would answer (each gate's
revision, the capacity, the excluded Need WIP, the date). The plan itself takes seconds, so it is loaded again only when
that version is not the one shown. The finished lots are not asked again this way.

Moves not saved yet are never dropped by this. They are kept as a draft with the saved list they were made on
(`PinDraft`) and laid over whatever is saved now (`mergePins`): the lots this planner changed stand where the draft has
them, every other lot where the saved list has it. When both moved the same lot, the page names it and where the other
planner put it; the last save wins and the history shows both. A save that comes before the page has read the other one
still gets 409 `ORDER_VERSION_CONFLICT`; the draft is then laid over the list that comes back, and Save order works again.

A queue reorder (AT-FIN) and a reset replace the whole queue, so they are not merged: they are saved against the revision
they were started on and get the 409 whenever someone saved since. Saving a second time replaces the other order.

## Storage

One jsonb list per gate and day, saved with the queue order (`inGateOrderRouter.js`), and what each save changed in its
history. They need two columns, on **both** databases (10.17.87.244 and 10.17.88.61). smartfactory's
`capacity_leveling_v2` creates them and `planning_db_sync` copies them; it copies a history row only once, so a move saved
while 10.17.88.61 lacks the column is missing from the history there.

```sql
ALTER TABLE planning.in_gate_order         ADD COLUMN IF NOT EXISTS lot_pins    jsonb;
ALTER TABLE planning.in_gate_order_history ADD COLUMN IF NOT EXISTS pin_changes jsonb;
```

Both are empty for the rows already there. Until both exist, `GET /in_gate/order` answers `pinReady: false` and the page
works as before (a drag reorders the queue, with its dialog), so the code can be deployed before the columns.

- `lot_pins`: `[{ cardId, line, shift, after }]`. `line` is the machine (`mc_no`) or "Line 3", `shift` is `day` / `night`.
  `after` is the card of the day's queue the lot runs behind (null: first). It only marks a place in the queue, so a
  finished lot still marks it; when that card left the day, the lot goes to the end of the line. Pins behind the same card
  run in the order of the list.
- `pin_changes`: `[{ cardId, lotId, product, from, to }]` with `{ line, shift }`; `from` is null when the board had placed
  the lot, `to` is null when it was given back.

`PUT /in_gate/order` takes the whole list of the day in `pins`. A save without `pins` keeps the stored list, except a reset,
which empties it. A save that only moves lots by hand stores no queue order, so a queue that followed the plan goes on
following it. A card is known by gate, planned date and lot, so a lot moved to another date in Planning Leveling is no longer
pinned.
