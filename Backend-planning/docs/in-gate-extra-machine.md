# Machines added or stopped on one date (Adjust capacity)

"Adjust capacity" adds one more machine, or one unnamed line on a gate without machines in
`planning.machines_classify`, on **one factory day**, today or up to 90 days ahead, from a start time to the end of
D/S or N/S (20:00 and 08:00; FPC-AUTO by its own shift hours, below); or it stops a running machine the same way. The pages always say **add** / **stop** / **undo**; the
table and the API keep the values `open` / `close`. The changes are stored in `planning.in_gate_extra_machine` (`inGateExtraMachine.js`) as one list that two pages share:

- **Planning In Gate**, Lines: the button above the board and "Stop" or "Undo" in a line's head, for the date shown.
- **Planning Leveling**, Capacity Configuration > By date > Some hours: choose the gate, then click a date. The list of
  every gate from today on is under All Gates > Added / stopped. A change is stored at once; the dialog's Save changes
  button has nothing to do with it.

A date's capacity is built in three steps: Every day (the standard), By date > Whole shift (Custom MC, OT, day off) and
By date > Some hours (these changes). Planning Leveling then counts the load % with it and Planning In Gate shows the
lines.

Both pages read the list again every 30 seconds and when the window gets the focus. The capacity settings
(`capacity_setting`, `capacity_special_day`) and saved revisions do not change.

- `GET /in_gate/extra_machine?date=` (one day) or `?from=&to=` (at most 400 days) lists the machines added or stopped
  on those factory days (08:00-08:00), and in `undone` the changes someone took back in the last 7 days, with who and
  when. No login.
  `closeReady: false` means the table has no `action` column yet: adding works, stopping is hidden.
- `POST /in_gate/extra_machine` `{ gate, date, mcNo, startTime, runUntil, action }` adds (`"open"`, the default) or
  stops (`"close"`) one (planner). Today or up to 90 days ahead; today the shift must not be over.
  FIN, NON-FIN and MFIN are refused because their capacity counts people, and AT-FIN because its lines
  follow its MP groups (`Capacity Leveling/mpLines.js`): its people and max lines change only in Capacity Configuration.
- `DELETE /in_gate/extra_machine/:id` undoes the change (planner): an added machine leaves, a stopped one
  runs again. The row stays; `closed_by` / `closed_at` say who took it back and when.
- A machine has at most one active change per day (409 `ALREADY_CHANGED`, which names who made it).
- A change has no end time of its own, so it cannot be ended partway: undo takes all of its hours back, also the ones
  already worked, and the dialog warns about it. Ending one early needs a new column in smartfactory.

## The dialog

`AdjustCapacityDialog.tsx` is the same on both pages and works everything out from the date's capacity, its changes and
the gate's machines:

- The summary under the times has two lines: the lines before and after with the minutes gained or lost, then what happens
  to the lots and which other page is updated too. Each page adds what only it knows: Planning Leveling the load %,
  Planning In Gate the lots. A Daily MC on that date is named, because it stays as it is.
- One list holds what can be added and what can be stopped, each under its heading; the times and the summary appear once
  something is chosen. Nothing is chosen for the planner, so when someone else has just added Line 7 the dialog asks
  again instead of moving on to Line 8.
- A machine that is not free at any hour left on the date is not offered, and the dialog says why ("All 5 machines already
  run on this date."). One that is free for some hours gets only those. The API does not check this, so two planners who
  add at the same moment can both be stored; only the first counts.
- What is already changed on the date is listed on top, with "not counted" when it changes nothing. In Capacity Configuration each row there has Undo, which asks first
  and then goes back to the date; in Planning In Gate, Undo is in the line's head.
- The gate and the date are chosen on the page behind it, not in the dialog. Times after midnight carry their calendar
  date.
- It warns when no line is left running and, in Capacity Configuration, when that page has unsaved edits.
- `/load` does not return every date's capacity, for example the running night's (which from 00:00 to 08:00 belongs to
  the day before). Capacity Configuration reads such a date on its own (`useAdjustments.ts`) and the dialog says
  "Loading this date…" until it is there.
- Some hours is off, with the reason under it, for the gates that count people; choosing such a gate goes back to
  Custom MC. Dates that
  have passed or are more than 90 days ahead are dimmed.

## Where the changes show

- Planning In Gate: the line's column and the banner above the board.
- Planning Leveling: the date's capacity and load %, the load grid's tooltip and the board's day header.
- Capacity Configuration: the By date calendar names them on their date, from today on ("Line 7 added", "3 changes"), for
  the gate chosen there and, under Whole shift, the shift chosen there. The MC on the tile stays the setting, because a
  change covers only some hours. All Gates > Added / stopped lists them with Undo.
- What was undone in the last 7 days: under the list in All Gates > Added / stopped (folded, at most 5) and in the
  History panel of the gate and date in Planning In Gate, not on the board. Each machine of a date is named once, the last time, and not while it is added or
  stopped again (`latestUndone`); the table keeps every row.

## Table

smartfactory's `capacity_leveling_v2` creates it on both databases (10.17.87.244 and 10.17.88.61). Until it exists the board works as before and the
button is disabled.

```sql
CREATE TABLE IF NOT EXISTS planning.in_gate_extra_machine (
  extra_machine_id uuid PRIMARY KEY,
  gate_name        varchar(50)  NOT NULL,
  work_date        date         NOT NULL,
  mc_no            varchar(100) NOT NULL,
  start_time       time         NOT NULL,
  run_until        varchar(5)   NOT NULL CHECK (run_until IN ('day', 'night')),
  opened_by        varchar(150) NOT NULL,
  opened_by_name   varchar(150) NOT NULL,
  opened_at        timestamptz  NOT NULL DEFAULT CURRENT_TIMESTAMP,
  closed_by        varchar(150),
  closed_by_name   varchar(150),
  closed_at        timestamptz,
  action           varchar(5)   NOT NULL DEFAULT 'open' CHECK (action IN ('open', 'close'))
);
CREATE UNIQUE INDEX IF NOT EXISTS in_gate_extra_machine_open_uq
  ON planning.in_gate_extra_machine (gate_name, work_date, mc_no) WHERE closed_at IS NULL;
```

A table made before stopping was possible needs only:

```sql
ALTER TABLE planning.in_gate_extra_machine
  ADD COLUMN IF NOT EXISTS action varchar(5) NOT NULL DEFAULT 'open' CHECK (action IN ('open', 'close'));
```

smartfactory owns the schema: change it in `capacity_leveling_v2`. `planning_db_sync` copies the table (key
`extra_machine_id`), so a failover starts with the day's changes.

## How Planning Leveling counts it

`Capacity_Leveling/utils/capacityChanges.ts` lays the changes over the capacity `/load` returns, in the browser:

- An added machine adds one line's minutes × the share of the shift's 12 hours from its start time. FVAC with 6 lines
  of 445 min has 5,340 min a day; Line 7 from 12:00 to 20:00 adds 445 × 8/12, so 5,637 min. A stopped one takes the same
  share away. On AT-FVAC only the machine's own type (Q, P) changes.
- FPC-AUTO gates run by the shop floor's hours (`AUTO_SHIFT_SCHEDULE` in `extraLines.ts`): D/S 08:00-16:45 and OT
  17:25-19:55, N/S 20:00-04:45 and OT 05:35-07:55. The normal minutes are spread over the normal hours and the OT minutes
  over the OT hours, and no start is offered in the break between them. A machine added on AT-FVAC from 17:25 gets exactly
  the 165 min of OT. Both pages take these hours from `shiftClockOf`, so they show the same times and minutes. The table
  still stores only `day` or `night`; the API does not know these hours and checks 20:00 and 08:00.
- The whole shift counts, also today: the date's % does not shrink as the day goes on.
- A gate with machines in `machines_classify` never counts more of them than it has (on AT-FVAC, of each type). A Custom MC
  keeps only the count, not which machines run, so an added machine counts only in the hours when fewer lines run than
  the gate has machines: its hours are cut to those, or it counts nothing (`countedChanges`). The order does not matter:
  the same holds when the Custom MC is set after the machine was added. Stopping a line makes one free from then on.
- A change counts nothing when the setting already runs (or no longer runs) that machine, or the date or shift is closed.
- The Required view and saved versions keep the capacity without changes.
- `/load` and `/current` never include the changes. Planning In Gate lays them on its lines itself, so adding them on
  the server would count them twice.

## How the Lines board uses it

- Today, every line counts only the time left in the shift. The settings hold no clock times for breaks,
  so the time left is the shift's minutes × the share of its 12 hours still to come (FPC-AUTO: of its own hours, above). A machine added at
  14:00 therefore gets half of a full D/S. A later date with changes counts its full shifts.
- Lots already in D/S keep their line. The added machine takes the next N/S and over-capacity lots in
  queue order, and over-capacity lots then fill the room left in N/S
  (frontend `Planning_In_Gate/utils/extraLines.ts`). Nothing stores which lot runs on which line.
- When a machine is stopped, the lots share the time that is left again in queue order. Lots that keep their
  shift keep their line; the stopped machine's lots join the line that runs their product, or else the line
  with the least work (`settleLots` in `Planning_In_Gate/utils/lineBoard.ts`, the rules of the whole board).
- On AT-FVAC each machine type (Q, P) shares only its own machines' time, today and on every other date, so a Q lot
  never counts on a free P machine. A lot of no type takes what any machine has left.
