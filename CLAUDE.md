# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Repository layout

Two independent npm projects. There is no root workspace, so run every command inside the project folder. The root `package.json` is a stray dependency list, not a workspace.

- `Backend-planning/`: Node.js + Express 4 (CommonJS), port 3001, API prefix `/api_p1/planning`. Talks to PostgreSQL DB `smart` (schema `planning`) on 10.17.87.244 through one `pg` pool, `pool_smart` (`routes/10.17.87.244/config.js`).
- `Frontend-planning/`: React 19 + TypeScript + Vite 7, served under base path `/planning/`. Uses Tailwind v4, DaisyUI, MUI (DataGrid), ECharts/Recharts and axios.

This repo works together with the Django management commands in `../smartfactory/apps/planning/management/commands/`, a separate git repo next to this one. Those commands own the `planning` schema and build the source tables this backend reads. See [Working with smartfactory](#working-with-smartfactory-django-commands) below.

The README is in Thai. Code comments mix Thai and English.

## Commands

Backend (`cd Backend-planning`):
```bash
npm start                                   # node ./bin/www on PORT (default 3001)
npm test                                    # node --test test/*.test.js
node --test test/capacityLeveling.test.js   # a single file
node --test --test-name-pattern="load colors" test/capacityLeveling.test.js   # a single test
node --test --experimental-test-isolation=none test/*.test.js  # where child processes are blocked
```
The tests use fake pools and synthetic rows, so they need no database. There is no migration script in this repo; the smartfactory setup commands create the schema.

Frontend (`cd Frontend-planning`):
```bash
npm run dev        # http://localhost:5173/planning/
npm run build      # tsc -b && vite build
npm run lint       # eslint .
npm test           # node --test "src/**/*.test.ts"
node --test src/pages/Capacity_Leveling/utils/levelingCalculations.test.ts
```
`tsconfig.app.json` sets `"noCheck": true`, so `npm run build` does **not** type-check. To type-check, run `npx tsc -p tsconfig.app.json --noCheck false --noEmit`. That command already reports existing errors, so read only the errors in the files you changed.

Env: the backend reads `Backend-planning/.env`; the README lists the `POSTGRES_*_10_17_87_244` keys. The frontend reads `VITE_API_BASE_URL`, or failing that `VITE_API_PORT` on the page's own host (`src/utils/apiConfig.ts`).

## Backend architecture

`app.js` mounts `Config/Main/planning/planning.js` at `/api_p1/planning`. That file mounts one module per page from `routes/10.17.87.244/Planning System/<Module>/`. These folder names contain spaces, so quote them in shell commands.

| Mount | Module |
|---|---|
| `/health` | `routes/10.17.87.244/databaseHealth.js`: `GET /health/db` (active database and reachability, no login) |
| `/auth` | `Auth/Auth.js`: login, `/me`, admin user creation |
| `/planning_summary` | `Planning Summary/Planning Summary.js` |
| `/planning_summary_gate` | `Planning Summary Gate/` |
| `/capacity_leveling` | `Capacity Leveling/capacityLevelingRouter.js`. Also mounts the presence and lot-note sub-routers, plus `/routing/*` from `Planning In Gate/inGateRouting.js` (finished today, monthly output, lot lookup) |
| `/in_gate` | `Planning In Gate/inGateOrderRouter.js` (queue order and history) |
| `/forecast`, `/planning_overview` | read-only modules |
| `/` | `SO Balance/SO Balance.js`. It is mounted last because it catches the root |

**Two router styles exist:**
- **Factory routers (use this style for new code):** `createXxxRouter({ pool, verifyPlanner, loadCalendar, ... })` lives in its own file. A thin wiring file such as `Capacity Leveling.js` or `Planning In Gate.js` injects `pool_smart` and the real dependencies. Tests build the router with a fake pool and call it over local HTTP. Pure logic sits in separate modules (`capacityLeveling.js`, `overviewCalc.js`, `capacityLevelingView.js`) and is unit-tested directly.
- **Legacy single-file routers:** SO Balance, Planning Summary, Summary Gate and Forecast `require` `pool_smart` at module scope. Their tests load the source with `vm.runInNewContext` and a stubbed `require`. If you change what such a file imports, update the stub map in the matching test.

**Conventions:**
- Responses use one envelope. Success is `{ status: "OK", data, ... }`. Errors are `{ status: "ERROR", code, message }`, and `app.js` also uses this shape for 404 and 500 under `/api_p1`.
- Auth is a home-grown HS256 JWT with a 1-hour TTL (`Auth.js`). The roles are `viewer`, `planner` and `admin`. Every write route takes `verifyPlanner`, including plan-history soft-delete (the README wrongly says admin only). `verifyAdmin` guards only user creation. `req.user.username` is the audit actor.
- Writes that must not interleave run in one transaction holding `pg_advisory_xact_lock(<module key>)`. Capacity settings and plan saves share `PLAN_LOCK_KEY`; in-gate order uses `IN_GATE_ORDER_LOCK_KEY`.
- Schema changes belong in the smartfactory setup commands (see below), not in Node. Some legacy modules still run `CREATE TABLE IF NOT EXISTS` on load (Auth, Planning Summary, presence); do not copy that pattern. The capacity router maps Postgres errors 42P01 and 42703 to `503 SCHEMA_NOT_READY`.
- Caches are process-local and bounded. `Planning Summary Gate/gateTableCache.js` is reused by the Capacity Leveling `/load` cache, and `WorkingDayCalendar/gateCalendarCache.js` caches calendars. `?refresh=true` bypasses a cache. A write invalidates the cache only **after COMMIT**. TTL and size come from `PLANNING_GATE_CACHE_*` and `PLANNING_CAPACITY_CACHE_*`, and diagnostics appear in the `X-Gate-Cache*` / `X-Capacity-Cache*` headers and the `[gate-table-perf]` / `[capacity-load-perf]` logs. Read `Backend-planning/docs/*.md` before you change cache keys or invalidation.
- Realtime: the SO Balance and Planning Summary `/stream` endpoints are SSE. A loop polls a DB fingerprint every `PLANNING_REALTIME_POLL_MS` and pushes on change; there is no LISTEN/NOTIFY. Capacity Leveling editing presence is SSE backed by the `planning.capacity_leveling_presence` table, so every backend process sees the same editors.
- Database failover: `pool_smart` (`config.js`) is a facade over two pools, 10.17.87.244 ("primary") and the copy on 10.17.88.61:9999 ("mirror"), built by `databaseFailover.js`. Every request goes to the role in the marker row `planning.db_failover_state` on 10.17.88.61, polled every `PLANNING_DB_MARKER_POLL_MS` (5 s). A missing marker means primary, and an unreadable marker keeps the last choice. Without `POSTGRES_HOST_NAME_10_17_88_61` there is only the primary pool. Never create a second `Pool` for planning data; use `pool_smart`. A switch clears every `gateTableCache`. The switch itself, the marker DDL and the copying belong to smartfactory (`planning_db_switch`, `planning_db_sync`, `_planning_db`).
- The two databases sort text differently: 244 uses `Thai_Thailand.874` (Windows) and 88.61 uses `en_US.UTF-8`, so for example `PO-26-034117` and `PO156662` come out in opposite order. A text `ORDER BY` may decide only display order. If the order affects logic (allocation, a cursor, a `LIMIT` cut, `MIN`/`MAX` of text, or comparing with a JS sort), write `COLLATE "C"` so both databases give the same result.

**Capacity Leveling domain (the most complex module):**
- The leveled gates are `LEVELING_GATES` in `capacityLeveling.js`: FPC-GEN gates FVAC, FADL, FIN, FPC-AUTO gates AT-FVAC, AT-FADL, AT-FIN, FPC-NON gates NON-FADL, NON-FBLK, NON-FIN, and SMT gates MMOT, MBLK, MFIN. The AT- gates are the automated line: Django `planning_summary_gate` names EFPC_AUTO work there (it computes with the standard names, then renames before ranking `pri`). The NON- gates are the FPC-NON line (`EFPC_NON`): products named NDB/NDN with item 94, no MFPC and no AT- process. MES has no marker for them, so Django `prd_routing_master` names their gates NON- (and makes FBLK a gate for them only, so FROL/PRS before it count toward NON-FBLK) and gives them routing case FPC_CASE_7 (FFPC -3- FADL -3- FBLK -1- FIN -1- W/H -2- SHIP); every reader downstream sees the NON- names as they are. GEN, AUTO and NON are planned, saved and tracked as separate gates. Only the SMT routing aliases (MMOT1, MBLK1) are still folded; `gateInCategory` in frontend `Planning_Summary_Gate/gateUnits.ts` decides which gates each Process Group filter shows. Capacity comes from two tables, and neither keeps history (a save changes rows in place). `planning.capacity_setting` has one row per gate and shift (`is_open`, `mc`, `shift_minutes`, breaks, OT, `efficiency`). `planning.capacity_special_day` has one row per gate, shift and date: a `day_type` (`off`/`ot`/`work`, a Special Day that can reopen a holiday) and/or an `mc` for that date only. A row with only `mc` keeps the calendar, so it never reopens a holiday, and a cleared date is deleted. Capacity is set per gate: there are no resource groups, and `capacityByGroup` gives every Process Group the same grid. Capacity per shift is MC × efficiency × minutes; only FPC-GEN FADL also multiplies by the shift's manpower (`MANPOWER_GATES`, in both `capacityLeveling.js` and frontend `levelingCalculations.ts`; no manpower entered means MC alone, and a Daily MC replaces MC, not manpower). On every other gate manpower is for information only. Breaks, OT and efficiency are applied, and a fixed 10 minutes is taken off every shift, Day and Night (`SHIFT_FIXED_MIN`, in both `capacityLeveling.js` and frontend `levelingCalculations.ts`; the page shows it as "fixed", with no reason given). Each shift also opens by its own `tbl_date` row (`w_w` `D/S` / `N/S`, through `calendar.shiftsOpen`): a shift marked Holiday has no capacity unless a special day reopens it. `N/S` of a date is the night that starts that evening, which is the board's night shift of that date. Capacity Configuration's Special Days & Daily MC calendar shows the same per-shift result (from `GET /planning_summary_gate/calendar`, which returns `shifts: { day, night }`, through `utils/capacityCalendar.ts`; it falls back to Sunday-only when the calendar cannot be loaded). Its Custom MC action always saves `work` (or `ot`) with the MC, so it reopens a holiday; a dot on the tile marks a holiday opened that way. Its Standard tab's **Reset to Standard** puts one gate (or every gate) back to the planners' Standard Machines, `STANDARD_MACHINES` in frontend `Capacity_Leveling/utils/capacityStandard.ts` (MC, FADL manpower, AT-FVAC Q/P), with every other field at the default shift; SMT gates have no standard yet. It changes only the draft (Special Days & Daily MC are kept) and is stored by the ordinary `PUT /capacity` Save.
- Work rows come from `planning.planning_summary_gate` through `ROUTED_SUMMARY_GATE_SQL` (`routedGates.js`). That SQL drops gates outside the product's routing before it links previous and next gates.
- Each gate is saved on its own; there is no plan that spans gates. One save of one gate is an immutable revision (`capacity_leveling_revision`, keyed by `(gate_name, revision_no)`: FVAC r1, r2, …) holding who/when/why, `save_mode` (`normal`, `sync`, `reset`, `restore`), every card (`capacity_leveling_revision_card`), the audit (`capacity_leveling_change`) and the Summary Gate rows it was planned on (`capacity_leveling_baseline_row`, kept under the revision that captured them on a first save, sync or reset; other revisions point to them through `baseline_revision_no`; view `v_capacity_leveling_baseline`). A gate's current plan is its newest revision; a gate that was never saved follows Summary Gate live. `POST /save` writes the chosen gates (each checked against its own `baseRevision`); `/gates/:gate/revisions` is the per-gate history and `.../restore` copies an older revision as a new one. The tables come from smartfactory `capacity_leveling_v2` (the old `work_plan*` tables are no longer read). `PLAN_METHOD` is still sent by the client and checked.
- `/load` keeps every saved gate on its revision's locked baseline until a sync of that gate (`/source-check`, then `/load?sync=FVAC,…` or `?reset=…`, then a `/save` entry with `mode: "sync"` / `"reset"`). Tests assert this behaviour, so ask before changing it. A sync or reset of a gate keeps the lots of its current revision that already passed the gate (the same evidence as `passedGate`, and no live row at the gate) and are planned on or after the 1st of the previous month, on their saved planned date (`keepPassedLockedRows`). A passed card's planned date always comes from the previous revision; `/save` ignores client moves for it.
- A saved card is marked passed (`passedGate`: the board's Output section, no load) only when its lot has no live Summary Gate row at that gate and either the lot sits at a later gate, Summary Gate keeps a `passed` row for it, or `gate_output_log` has a row for that lot and gate (`readPassedRows` in `capacityLevelingRouter.js`, used by `/load`, `/current` and `/save`). The output log is the only evidence once a lot has left WIP: it then has no Summary Gate row at all. A lot that only dropped out of the SO allocation, or left WIP before reaching the gate, is not passed.
- Planning In Gate builds its queue and "finished vs plan" views from every gate's current revision (`/current`); queue orders store the gate's revision (`in_gate_order.plan_revision_no`) and the monthly "In Plan only" filter takes `plan=current|YYYY-MM-DD`. Changes to the revision shape therefore affect `inGateFinished.js`, `inGateMonthly.js`, `inGateOrderRouter.js` and the frontend `Planning_In_Gate/savedPlan.ts`.

## Working with smartfactory (Django commands)

Run the commands from the smartfactory root with `python manage.py <command>`. The scheduled commands accept `--once` to run a single pass, and `gate_output_log` also accepts `--dry-run` and `--setup-only`. In production, smartfactory's `docker-compose.planning.yml` runs each scheduled command as its own long-running container.

**Scheduled jobs that build the tables this backend reads.** Unless noted, each run replaces the whole table (DELETE + INSERT), so rows can disappear and come back between reads. Never point a foreign key at these tables or cache their row IDs.

| Command | Runs | Writes `planning.*` | Read here by |
|---|---|---|---|
| `wip_in_process` | every 5 min | `wip_in_process` | Planning Summary, Planning In Gate |
| `so_balance` | every 5 min | `so_balance`; also upserts `so_balance_history_so_no`; creates (never writes) the planner table `so_balance_po_return` (renaming the older `so_balance_stock_skip` in place) | SO Balance, Planning Overview |
| `prd_routing_master` | hourly | `prd_routing_master`; seeds `gate_lead_time_master` | `routedGates.js` (Summary Gate, Capacity Leveling), Planning In Gate |
| `planning_summary` | every 5 min | `planning_summary` (lots allocated FIFO to SO due dates, honouring `planning_lot_skip` and `planning_lot_assign`) | Planning Summary |
| `planning_summary_gate` | every 5 min | `planning_summary_gate` (`arrive_by`/`must_out` counted backward from the SO due date in working days) | Summary Gate, Capacity Leveling |
| `gate_output_log` | every 60 s (`--interval`) | `gate_output_log` (upsert, rows never deleted), for lots of the 20 newest revisions of each gate; warns at 80% of its row limits, and a batch over a limit is skipped while the loop keeps running | Planning In Gate (`inGateFinished.js`, `inGateMonthly.js`); Capacity Leveling passed cards (`readPassedRows`) |
| `forecast` | hourly | `forecast` | Forecast |
| `so_price` | 20th of each month, 08:30 | `so_price` | SO Balance |
| `machines_smt` | weekly | `machines_smt` (from MariaDB) | nothing yet (Machine Loading) |
| `planning_db_sync` | every 30 s | copies the planner-written tables (settings, notes, shared drafts, excluded Need WIP, users, lot skip/assign, revisions, In Gate order) from the active database to the other one; a gate whose revisions diverged is skipped and logged | the failover copy |

Every job above except `planning_db_sync` rebuilds its tables on **both** 10.17.87.244 and 10.17.88.61 (`_planning_db.py`, primary first, each in its own transaction). `PLANNING_TARGET_ALIASES` limits the list.

**Setup commands.** These run once and are safe to re-run: they hold the DDL, and existing rows are kept. To add a table or column, edit the matching command using `IF NOT EXISTS` / `ADD COLUMN IF NOT EXISTS`, then run it.
- `capacity_leveling_v2`: `capacity_setting` (seeds defaults for each gate and shift) and `capacity_special_day`, both without history (the move from the old one-row-per-version `capacity_setting` ran on 2026-12-09 and its backup `capacity_setting_v1` was dropped; the move code left in the command does nothing on the new layout), `capacity_leveling_presence`, the lot and shift notes, `capacity_leveling_excluded_need_wip` (Need WIP removed from the board; Node no longer creates it, so a database without it answers exclude/restore with 503 `SCHEMA_NOT_READY`), the per-gate revision tables, their views and the `in_gate_order*` queue tables (queue moves are the view `v_in_gate_order_move`). It stops with a DROP list when it finds an earlier v2 layout.
- `planning_db_switch`: `--setup` creates the marker `db_failover_state` and `db_failover_history` on 10.17.88.61. `--status` shows the state. `--activate primary|mirror --reason ...` switches the active database: it first checks that the new database has caught up, then takes `planning_db_sync`'s lock there.
- `planning_lot_skip`, `currency_exchange` (`exchange_rate_monthly`), `prd_category_lead_time` (config table that planners edit with UPDATE), and `so_amount` (view `v_so_amount`).
- The old setup commands `Capacity_Leveling`, `planning_in_gate_order` and `planning_in_gate_test` no longer exist, and the tables they made (`work_plan*`, `in_gate_queue_order*`) are no longer read. If you see them mentioned anywhere, the replacement is `capacity_leveling_v2`.

**Logic that lives in both repos. Change both sides together:**
- **Leveled gates:** `LEVELING_GATES` is hard-coded in Node `capacityLeveling.js` and again in Django `capacity_leveling_v2.py` and `gate_output_log.py`. The AT- gate naming lives in Django `planning_summary_gate.py` (the `line` lateral in `scored`), and the routing aliases in Node `routedGates.js` / `inGateRouting.js` and Django `gate_output_log.py` must keep the AT- names.
- **FPC-NON (NDB/NDN):** the product rule and the NON- gate naming live in Django `prd_routing_master.py` (`is_non`); `planning_summary_gate.py` turns a routing with NON- gates into FPC_CASE_7 and `EFPC_NON`; `gate_output_log.py` takes the process group from the saved revision card instead of classifying the product again. The NON- gate set is repeated in Node `capacityLeveling.js` / `gateViewCalc.js` (`FPC_NON_GATES`) and frontend `gateUnits.ts`. Each `.py` command has a companion `.sql`; change them together.
- **Gate UPH (`uph_wc`):** a card's load is pcs_lot / UPH of the gate's own routing step (`rem_proc_in_gate = 1`). When that step has no `uph`, Django `prd_routing_master.py` fills `uph_wc` with the `uph` of the nearest earlier step in the same gate and wc, undivided, and names that step in `uph_wc_from` (e.g. `MINT1@45`). It skips the PRE_FFPC and AFTER_WH groups and a NULL wc. In practice this covers MFIN steps whose std time IE recorded as "MINT+MFIN" on the MINT row. Node `ROUTE_RUNTIME_SQL` in `capacityLevelingRouter.js` reads `COALESCE(NULLIF(uph, 0), uph_wc)`. If the column is missing or renamed, `/load` fails with 503 `SCHEMA_NOT_READY`, so deploy the Django change first. The old `uph_calc`, `runtime_per_hr` and `runtime_per_days` columns were dropped on 2026-12-10.
- **Saved revisions:** Django `gate_output_log.py` reads the revision cards Node writes (`capacity_leveling_revision_card`: `card_kind = 'lot'`, `lot_no`, `gate_name`, `next_gate`, `process_group`, `qty_pcs`, `qty_sheets`, `pcs_per_sheet`). Renaming those columns or the revision keys silently stops Planning In Gate's actual-output evidence. Node reads the result back: `OUTPUT_LOG_PASSED_SQL` in `capacityLevelingRouter.js` reads `gate_output_log` (`lot_no`, `gate_name`, `prd_name`, `next_gate`) to mark saved lots passed, so renaming those columns also stops the board's Output section for lots that left WIP.
- **WIP-to-due-date allocation:** `reallocateProductWithSkips` in `Planning Summary.js` recomputes one product straight away after Skip/Unskip/Assign. It copies the FIFO rules in `planning_summary.py`, and the next 5-minute Django run overwrites its result. Both sides apply Skip Due (`planning_lot_skip`) and Assign Due (`planning_lot_assign`) the same way: an assigned lot counts only at its target due date, where it is cut before the FIFO lots and its skip does not apply. Change the rules on both sides together; Django's `planning_summary.sql` is a companion copy of the command's SQL.
- **Planning Summary write lock:** Node's Skip/Assign routes and its conflict poll rewrite one product's `planning_summary` rows while Django `planning_summary.py` rebuilds the whole table. Both take advisory lock `0x504C4E53554D4D59` (`SUMMARY_WRITE_LOCK_KEY`; Node sends it as the string `5786085741084626265` because it is past `Number.MAX_SAFE_INTEGER`). Django takes it as a session lock before its REPEATABLE READ transaction starts, so its snapshot includes Node's last write. The Node routes wait up to 30 s, then answer 503 `SUMMARY_BUSY`, and the poll only tries the lock. Change the key on both sides together.
- **SO Return (2Z):** Django `so_balance.py` leaves SO lines whose `UPPER(TRIM(so_no)) LIKE '2Z%'` out of `so_bal` and sums them into `so_return_bal`, so they cut no stock and add no net required; a due date with only 2Z lines keeps a row with `so_bal = 0` and status `so return`. Every reader of `so_bal` (Planning Summary, Summary Gate, `v_so_amount`, Planning Overview) inherits this. The same prefix rule is `isSoReturn` in frontend `SO_Balance/utils.ts`, which splits 2Z lines out of the history modal's total. Change both together.
- **Skip Stock (OPR):** planners skip a due date of a product whose name starts with `OPR` (`POST`/`DELETE /stock_skip` in `SO Balance.js`, table `planning.so_balance_po_return`, formerly `so_balance_stock_skip`, copied by `planning_db_sync`). Django `so_balance.py` then cuts no stock for it (stock flows to later due dates), sets net required 0 and status `skipped`; status order is `so return` > `skipped` > `ready`/`production plan`. Planning Overview computes its own FIFO and leaves `skipped` rows out. The OPR prefix rule is in `so_balance.py`, `SO Balance.js` (`isOprProduct`) and frontend `SO_Balance/utils.ts`; change them together. A skip is refused while `planning_lot_assign` has lots on that due date. On the page this action is called **PO Return** (tag OPR) and the 2Z status is PO Return (tag 2Z) too: frontend `STATUS_LABEL` in `SO_Balance/utils.ts` gives the labels, and the one status filter `po return` covers `so return`, `skipped` and due dates that mix regular SO with 2Z lines (`so_return_bal > 0`), the same due dates the PO Return summary card counts (`STATUS_FILTER_GROUPS` in `SO Balance.js`). The routes, the table columns and the `skipped` value keep the Skip Stock names.
- **Working-day calendar:** Django `working_calendar.py` (a helper module, not a command) and Node `WorkingDayCalendar/workingCalendar.js` both read MariaDB `tbl_date`, where `w_date` is `dd/mm/yyyy`. Both need to agree on what counts as a working day: a day is a working day when either shift is, and lead times count whole days. Only Node's shift capacity reads each shift on its own; that rule needs no Django change.

## Frontend architecture

- `src/routes/config.tsx` registers routes (lazy page imports) and also builds the drawer menu. `routes_capacity` and `routes_planning` appear in the menu, `routes_hidden` holds aliases and in-page routes, and `isDefault` marks the landing page (SO Balance). `/planning_overview` renders `SO_Balance` with `defaultTab="overview"`.
- Each page lives in `src/pages/<Page>/` with `main/<Page>.tsx`, `components/`, `hooks/` (axios calls, usually `hooks/api.ts`), `types.ts`, and pure-logic `.ts` files next to their `*.test.ts`.
- API URLs are built from `getApiBaseUrl()` plus a module prefix. `src/context/AuthContext.tsx` stores the session in localStorage and installs the `Authorization: Bearer` header on the **global axios instance**, together with 401 interceptors. Use the global `axios`; a separate instance would send requests unauthenticated.
- `vite-plugin-pwa` runs with `autoUpdate` and is **also enabled in dev** (`dev-dist/`). If the browser shows stale code, a service worker may be serving it.
- Path alias: `@/` maps to `src/`.

**Frontend test constraint:** tests run under Node's built-in runner with native TypeScript type stripping (Node 24), not under Vite. Any module a test imports, directly or through other imports, must:
- use relative imports with an explicit `.ts` extension (e.g. `./moveHistory.ts`), never the `@/` alias;
- use `import type` for imports that are only types;
- use only erasable TS syntax: no `enum`, `namespace` or constructor parameter properties, and no JSX.

For that reason, testable logic goes in plain `.ts` util files, such as `Capacity_Leveling/utils/levelingCalculations.ts` (shared with Planning In Gate) and `Planning_Summary_Gate/gateUnits.ts`.
