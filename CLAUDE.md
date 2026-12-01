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

**Capacity Leveling domain (the most complex module):**
- The leveled gates are `LEVELING_GATES` in `capacityLeveling.js`: FPC gates FVAC, FADL, FIN and SMT gates MMOT, MBLK, MFIN. Capacity comes from `planning.capacity_setting`: normal rows plus special-day overrides per gate, shift and resource group, with breaks, OT and efficiency applied.
- Work rows come from `planning.planning_summary_gate` through `ROUTED_SUMMARY_GATE_SQL` (`routedGates.js`). That SQL drops gates outside the product's routing before it links previous and next gates.
- Saved plans are immutable versions. Each version has a header row in `planning.work_plan` with a `baseline_snapshot`, plus `work_plan_lot_card` and `work_plan_gate_item` rows. `PLAN_METHOD` tags a plan as arrival-based; plans with legacy methods must not be reused.
- `/load` stays on the active plan's locked baseline until a sync (`/source-check`, then `/load?sync=true`, then a save with `syncFromSource`). Tests assert this behaviour, so ask before changing it.
- Planning In Gate builds its queue and "finished vs plan" views from the saved plan (`/plans/active`). Changes to the plan's shape therefore affect `inGateFinished.js`, `inGateMonthly.js`, `inGateOrderRouter.js` and the frontend `Planning_In_Gate/savedPlan.ts`.

## Working with smartfactory (Django commands)

Run the commands from the smartfactory root with `python manage.py <command>`. The scheduled commands accept `--once` to run a single pass, and `gate_output_log` also accepts `--dry-run` and `--setup-only`. In production, smartfactory's `docker-compose.planning.yml` runs each scheduled command as its own long-running container.

**Scheduled jobs that build the tables this backend reads.** Unless noted, each run replaces the whole table (DELETE + INSERT), so rows can disappear and come back between reads. Never point a foreign key at these tables or cache their row IDs.

| Command | Runs | Writes `planning.*` | Read here by |
|---|---|---|---|
| `wip_in_process` | every 5 min | `wip_in_process` | Planning Summary, Planning In Gate |
| `so_balance` | every 30 min | `so_balance`; also upserts `so_balance_history_so_no` | SO Balance, Planning Overview |
| `prd_routing_master` | hourly | `prd_routing_master`; seeds `gate_lead_time_master` | `routedGates.js` (Summary Gate, Capacity Leveling), Planning In Gate |
| `planning_summary` | every 5 min | `planning_summary` (lots allocated FIFO to SO due dates, honouring `planning_lot_skip`) | Planning Summary |
| `planning_summary_gate` | every 5 min | `planning_summary_gate` (`arrive_by`/`must_out` counted backward from the SO due date in working days) | Summary Gate, Capacity Leveling |
| `gate_output_log` | every 60 s (`--interval`) | `gate_output_log` (upsert); backfills `work_plan_lot_card` | Planning In Gate (`inGateFinished.js`, `inGateMonthly.js`) |
| `forecast` | hourly | `forecast` | Forecast |
| `so_price` | 20th of each month, 08:30 | `so_price` | SO Balance |
| `machines_smt` | weekly | `machines_smt` (from MariaDB) | nothing yet (Machine Loading) |

**Setup commands.** These run once and are safe to re-run: they hold the DDL, and existing rows are kept. To add a table or column, edit the matching command using `IF NOT EXISTS` / `ADD COLUMN IF NOT EXISTS`, then run it.
- `Capacity_Leveling`: `capacity_setting` (seeds defaults for each gate and shift), `work_plan`, `work_plan_gate_item`, `work_plan_lot_card` (with a backfill), `capacity_leveling_presence`, `capacity_leveling_lot_note`.
- `planning_in_gate_order`: `in_gate_queue_order`, `in_gate_queue_order_history`, `in_gate_queue_order_move`.
- `planning_lot_skip`, `currency_exchange` (`exchange_rate_monthly`), `prd_category_lead_time` (config table that planners edit with UPDATE), and `so_amount` (view `v_so_amount`).
- The old `planning_in_gate_test` setup command no longer exists. If you see it mentioned anywhere, the replacement is `Capacity_Leveling`.

**Logic that lives in both repos. Change both sides together:**
- **Leveled gates:** `LEVELING_GATES` is hard-coded in Node `capacityLeveling.js` and again in Django `Capacity_Leveling.py` and `gate_output_log.py`.
- **Saved-plan format:** Django reads plans written by Node.
  - `gate_output_log.py` and the `Capacity_Leveling.py` backfill select plans by `calculation_method = 'gate_arrival_max_target_v1'`, Node's `PLAN_METHOD`, with `deleted_at IS NULL`.
  - They read the cards from `work_plan.baseline_snapshot -> 'viewSnapshot' -> 'data' -> 'cards'`, using the fields `kind`, `lotNo`, `gate`, `prdName`, `nextGate`, `processGroup`, `plannedDate`, `qty`, `sheets` and `allocations[0].pcs_per_sheet`.
  - If you rename `PLAN_METHOD` or change the snapshot shape, Planning In Gate's actual-output evidence silently stops updating.
- **Plan lot cards:** Node inserts `work_plan_lot_card` rows when it saves a plan, inside a savepoint so a missing table is tolerated. Django backfills plans that have no rows, and both sides rely on the `(plan_id, lot_no, gate_name, planned_date)` conflict key.
- **WIP-to-due-date allocation:** `reallocateProductWithSkips` in `Planning Summary.js` recomputes one product straight away after Skip/Unskip/Assign. It copies the FIFO rules in `planning_summary.py`, and the next 5-minute Django run overwrites its result. `planning_lot_assign` is applied only by Node, as an overlay when the table is read; Django does not read it.
- **Working-day calendar:** Django `working_calendar.py` (a helper module, not a command) and Node `WorkingDayCalendar/workingCalendar.js` both read MariaDB `tbl_date`, where `w_date` is `dd/mm/yyyy`. Both need to agree on what counts as a working day.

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
