# Machines opened or closed during the shift (Planning In Gate, Lines)

"Open machine" on the Lines board adds one machine, or one unnamed line on a gate without machines in
`planning.machines_classify`, to **today's** board from a start time to the end of D/S or N/S. "Close" in a line's head stops a running
machine the same way, and "Reopen" takes that back. Both are stored in `planning.in_gate_extra_machine` (`inGateExtraMachine.js`) and read only by Planning In
Gate: Capacity Configuration, Planning Leveling, other days and saved revisions do not see it.

- `GET /in_gate/extra_machine?date=` lists the machines opened or closed on a factory day (08:00-08:00). No login.
  `closeReady: false` means the table has no `action` column yet: opening works, closing is hidden.
- `POST /in_gate/extra_machine` `{ gate, date, mcNo, startTime, runUntil, action }` opens (`"open"`, the default) or
  closes (`"close"`) one (planner). Today only;
  FIN, NON-FIN and MFIN are refused because their capacity counts people, and AT-FIN because its lines
  follow its MP groups (`Capacity Leveling/mpLines.js`): its people and max lines change only in Capacity Configuration.
- `DELETE /in_gate/extra_machine/:id` takes the change back (planner): an opened machine leaves, a closed one
  runs again. The row stays; `closed_by` / `closed_at` say who took it back and when.
- A machine has at most one active change per day (409 `ALREADY_CHANGED`).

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

A table made before closing was added needs only:

```sql
ALTER TABLE planning.in_gate_extra_machine
  ADD COLUMN IF NOT EXISTS action varchar(5) NOT NULL DEFAULT 'open' CHECK (action IN ('open', 'close'));
```

smartfactory owns the schema: change it in `capacity_leveling_v2`. `planning_db_sync` copies the table (key
`extra_machine_id`), so a failover starts with the day's opened machines.

## How the board uses it

- Today, every line counts only the time left in the shift. The settings hold no clock times for breaks,
  so the time left is the shift's minutes × the share of its 12 hours still to come. A machine opened at
  14:00 therefore gets half of a full D/S.
- Lots already in D/S keep their line. The opened machine takes the next N/S and over-capacity lots in
  queue order, and over-capacity lots then fill the room left in N/S
  (frontend `Planning_In_Gate/utils/extraLines.ts`). Nothing stores which lot runs on which line.
- When a machine is closed, the lots share the time that is left again in queue order. Lots that keep their
  shift keep their line; the closed machine's lots go to the line with the least work.
- On AT-FVAC each machine type (Q, P) shares only its own machines' time today, so a Q lot never counts on a
  free P machine. Planning Leveling still counts the gate as a whole.
